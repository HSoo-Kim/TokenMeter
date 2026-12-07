// Read-only quota access via the official Antigravity CLI (`agy usage --json`).
// Never reads CLI settings/credentials, inspects processes, or sends model prompts.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const i18n = require('./i18n');

const DEFAULT_TIMEOUT_MS = 15000;
const CLOSE_GRACE_MS = 3000;
const TASKKILL_TIMEOUT_MS = 3000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const activeChildren = new Set();
const activeControllers = new Map();
let inFlightRun = null;

const text = value => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const fraction = value => (typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null);

function resetTime(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const seconds = Number(value);
  const time = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

function defaultCliCandidates(env = process.env, platform = process.platform, homedir = os.homedir()) {
  const pathMod = platform === 'win32' ? path.win32 : path.posix;
  const names = platform === 'win32' ? ['agy.exe'] : ['agy'];
  const pathDirs = (env.PATH || env.Path || '').split(pathMod.delimiter).filter(Boolean);
  const extraDirs = platform === 'win32'
    ? [
        pathMod.join(env.LOCALAPPDATA || pathMod.join(homedir, 'AppData', 'Local'), 'agy', 'bin'),
        pathMod.join(env.ProgramFiles || 'C:\\Program Files', 'agy', 'bin'),
      ]
    : [
        pathMod.join(homedir, '.local', 'bin'),
        pathMod.join(homedir, '.local', 'agy', 'bin'),
        pathMod.join(homedir, '.agy', 'bin'),
        ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : []),
      ];
  const seen = new Set();
  const candidates = [];
  for (const dir of [...pathDirs, ...extraDirs]) {
    for (const name of names) {
      const full = pathMod.join(dir, name);
      const key = platform === 'win32' ? full.toLowerCase() : full;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push(full);
    }
  }
  return candidates;
}

function findCli({ env = process.env, platform = process.platform, homedir = os.homedir(), existsSync = fs.existsSync } = {}) {
  for (const candidate of defaultCliCandidates(env, platform, homedir)) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch { /* ignore inaccessible path entries */ }
  }
  return null;
}

function shortGroupName(name) {
  const cleaned = text(name);
  if (!cleaned) return undefined;
  return cleaned
    .replace(/\s+models$/i, '')
    .replace(/\s+and\s+/gi, '/')
    .trim() || cleaned;
}

function windowLabel(bucket, t) {
  const id = text(bucket.id) || text(bucket.bucketId);
  const name = text(bucket.displayName) || text(bucket.name) || id;
  const raw = (text(bucket.window) || name || '').toLowerCase().replace(/_/g, '-');
  if (/^(session|5h|5-hour|five-hour|five hour)\b/.test(raw)) return t.fiveHour;
  if (/^(weekly|7d|week)\b/.test(raw)) return t.weekly;
  return name;
}

function parseBucket(bucket, groupName, t) {
  if (!bucket || typeof bucket !== 'object' || bucket.disabled) return null;
  const remaining = fraction(bucket.remaining_fraction ?? bucket.remainingFraction);
  if (remaining === null) return null;
  const id = text(bucket.id) || text(bucket.bucketId);
  const rawName = text(bucket.displayName) || text(bucket.name);
  if (!id && !rawName) return null;
  const cadence = windowLabel(bucket, t);
  const label = [shortGroupName(groupName), cadence].filter(Boolean).join(' ');
  if (!label) return null;
  return {
    label,
    usedPct: 100 * (1 - remaining),
    resetsAt: resetTime(bucket.reset_time ?? bucket.resetTime),
  };
}

function classifyErrorMessage(rawMessage, t) {
  const message = String(rawMessage || '');
  if (/unknown (command|subcommand|flag)|unrecognized (command|subcommand|flag)|flag provided but not defined|no such command/i.test(message)) {
    return t.antigravityUpdateCli;
  }
  if (/sign[\s-]?in|log[\s-]?in|unauthenticated|unauthorized|not authenticated|authenticate|login required|credentials/i.test(message)) {
    return t.antigravityNotSignedIn;
  }
  return t.antigravityUnavailable;
}

function parseUsageJson(raw, lang = 'en') {
  const t = i18n(lang);
  let data;
  try {
    data = typeof raw === 'string' ? JSON.parse(raw.replace(/^\uFEFF/, '')) : raw;
  } catch {
    throw new Error(t.antigravityUnavailable);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(t.antigravityUnavailable);
  }
  if (data.status != null && !['success', 'ok'].includes(String(data.status).toLowerCase())) {
    const detail = [data.error, data.message, data.response].filter(v => typeof v === 'string').join(' ');
    throw new Error(classifyErrorMessage(detail, t));
  }
  if (data.error) {
    throw new Error(classifyErrorMessage(typeof data.error === 'string' ? data.error : data.error.message, t));
  }
  if (data.command != null) {
    if (typeof data.command !== 'object' || (data.command.name && data.command.name !== 'usage')) {
      throw new Error(t.antigravityUnavailable);
    }
  }
  const payload = data.command?.data ?? data.data ?? data;
  if (!payload || typeof payload !== 'object') {
    throw new Error(t.antigravityUnavailable);
  }

  const windows = [];
  if (Array.isArray(payload.groups)) {
    for (const group of payload.groups) {
      const groupName = text(group?.displayName) || text(group?.name);
      for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
        const entry = parseBucket(bucket, groupName, t);
        if (entry) windows.push(entry);
      }
    }
  } else if (Array.isArray(payload.buckets)) {
    for (const bucket of payload.buckets) {
      const entry = parseBucket(bucket, undefined, t);
      if (entry) windows.push(entry);
    }
  } else if (Array.isArray(payload.models)) {
    for (const model of payload.models) {
      const remaining = fraction(model?.remaining_fraction ?? model?.remainingFraction ?? model?.quotaInfo?.remainingFraction);
      const label = text(model?.label) || text(model?.name) || text(model?.model);
      if (remaining === null || !label) continue;
      windows.push({
        label,
        usedPct: 100 * (1 - remaining),
        resetsAt: resetTime(model.reset_time ?? model.resetTime ?? model.quotaInfo?.resetTime),
      });
    }
  } else {
    throw new Error(t.antigravityUnavailable);
  }

  const result = {
    loggedIn: true,
    name: text(payload.email) || text(payload.account?.email),
    plan: text(payload.plan) || text(payload.tier),
    windows,
  };
  if (!windows.length) result.error = t.antigravityNoQuota;
  return result;
}

function isRealChild(child) {
  return Boolean(child && Number.isInteger(child.pid) && child.pid > 0 && 'exitCode' in child);
}

function killDirect(child, signal) {
  try {
    if (signal) child.kill(signal);
    else child.kill();
  } catch { /* already exited */ }
}

function terminateChild(
  child,
  {
    sync = false,
    force = false,
    platform = process.platform,
    env = process.env,
    spawnFn = spawn,
    spawnSyncFn = spawnSync,
  } = {},
) {
  if (!child || child.exitCode != null || child.signalCode != null) return;
  if (platform === 'win32' && isRealChild(child)) {
    const taskkill = path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    const args = ['/PID', String(child.pid), '/T', '/F'];
    if (sync) {
      let ok = false;
      try {
        const res = spawnSyncFn(taskkill, args, {
          stdio: 'ignore',
          windowsHide: true,
          timeout: TASKKILL_TIMEOUT_MS,
        });
        ok = !res?.error && res?.status === 0;
      } catch { /* fall back to direct termination */ }
      if (!ok || (child.exitCode == null && child.signalCode == null)) {
        killDirect(child);
      }
      return;
    }
    try {
      const killer = spawnFn(taskkill, args, {
        stdio: 'ignore',
        windowsHide: true,
      });
      killer.on?.('error', () => killDirect(child));
      killer.on?.('close', code => {
        if (code !== 0 && child.exitCode == null && child.signalCode == null) {
          killDirect(child);
        }
      });
      killer.unref?.();
      return;
    } catch { /* fall back to direct termination */ }
  }
  killDirect(child, platform === 'win32' ? undefined : (sync || force ? 'SIGKILL' : 'SIGTERM'));
}

function runUsageCli(
  cliPath,
  {
    timeoutMs = DEFAULT_TIMEOUT_MS,
    closeGraceMs = CLOSE_GRACE_MS,
    spawnFn = spawn,
    terminateFn = terminateChild,
    cwd = os.tmpdir(),
  } = {},
) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      // Keep detached: false and shell: false with windowsHide: true on Windows so
      // libuv passes CREATE_NO_WINDOW + SW_HIDE and console-inheriting children stay headless.
      child = spawnFn(cliPath, ['usage', '--json'], {
        cwd,
        // A quota read must not start agy's detached self-updater (which can open its own console).
        // Only this child opts out; interactive CLI sessions retain their normal update behavior.
        env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
        detached: false,
      });
    } catch (error) {
      reject(error);
      return;
    }

    activeChildren.add(child);
    let settled = false;
    let pendingError = null;
    let closeGraceTimer = null;
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdoutLen = 0;
    let stderrLen = 0;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(closeGraceTimer);
      activeChildren.delete(child);
      activeControllers.delete(child);
      // The grace timer and cleanup settle without 'close': anything left of the killed tree may
      // still hold the far end, so release our pipe ends now instead of when that process exits.
      child.stdout?.destroy?.();
      child.stderr?.destroy?.();
      if (err) reject(err);
      else resolve(value);
    };

    const abortWith = (err, { sync = false } = {}) => {
      if (settled) return;
      if (!pendingError) pendingError = err;
      clearTimeout(timer);
      if (sync) {
        terminateFn(child, { sync: true, force: true });
        finish(pendingError);
        return;
      }
      if (!closeGraceTimer) {
        terminateFn(child, { sync: false });
        closeGraceTimer = setTimeout(() => {
          terminateFn(child, { sync: true, force: true });
          finish(pendingError);
        }, closeGraceMs);
        closeGraceTimer.unref?.();
      }
    };

    activeControllers.set(child, {
      cancelSync: () => abortWith(
        Object.assign(new Error('Antigravity CLI cancelled'), { code: 'ECANCELED' }),
        { sync: true },
      ),
    });

    const timer = setTimeout(() => {
      abortWith(Object.assign(new Error('Antigravity CLI timed out'), { code: 'ETIMEDOUT', timedOut: true }));
    }, timeoutMs);
    timer.unref?.();

    const collect = (chunks, getLen, setLen) => chunk => {
      if (pendingError || settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      const next = getLen() + buf.length;
      if (next > MAX_OUTPUT_BYTES) {
        abortWith(Object.assign(new Error('Antigravity CLI output too large'), { code: 'EOVERFLOW' }));
        return;
      }
      setLen(next);
      chunks.push(buf);
    };

    child.stdout?.on('data', collect(stdoutChunks, () => stdoutLen, n => { stdoutLen = n; }));
    child.stderr?.on('data', collect(stderrChunks, () => stderrLen, n => { stderrLen = n; }));

    child.on('error', error => {
      finish(pendingError || error);
    });

    child.on('close', (code, signal) => {
      if (pendingError) {
        finish(pendingError);
        return;
      }
      const stdout = Buffer.concat(stdoutChunks).toString('utf8');
      const stderr = Buffer.concat(stderrChunks).toString('utf8');
      if (code === 0) {
        finish(null, { stdout, stderr });
      } else {
        finish(Object.assign(new Error('Antigravity CLI exited with failure'), { code, signal, stdout, stderr }));
      }
    });
  });
}

function mapCliError(error, t) {
  if (error?.code === 'ENOENT') return new Error(t.antigravityNotInstalled);
  if (error?.code === 'ETIMEDOUT' || error?.timedOut) return new Error(t.antigravityTimeout);
  let jsonDetail = '';
  if (typeof error?.stdout === 'string' && error.stdout.trim()) {
    try {
      const parsed = JSON.parse(error.stdout.replace(/^\uFEFF/, ''));
      jsonDetail = [parsed?.error, parsed?.message, parsed?.response].filter(v => typeof v === 'string').join(' ');
    } catch {
      jsonDetail = error.stdout;
    }
  }
  const combined = `${jsonDetail} ${error?.stderr || ''}`;
  return new Error(classifyErrorMessage(combined, t));
}

function cleanup() {
  for (const child of [...activeChildren]) {
    const controller = activeControllers.get(child);
    if (controller) {
      controller.cancelSync();
    } else {
      terminateChild(child, { sync: true, force: true });
      activeChildren.delete(child);
    }
  }
}

async function fetchQuota(lang = 'en', { find = findCli, run = runUsageCli, timeoutMs = DEFAULT_TIMEOUT_MS, coalesce = true } = {}) {
  const t = i18n(lang);
  const execute = async () => {
    const cliPath = find();
    if (!cliPath) throw Object.assign(new Error('Antigravity CLI not found'), { code: 'ENOENT' });
    return run(cliPath, { timeoutMs });
  };

  let promise;
  if (coalesce) {
    if (!inFlightRun) {
      inFlightRun = execute().finally(() => { inFlightRun = null; });
    }
    promise = inFlightRun;
  } else {
    promise = execute();
  }

  let output;
  try {
    output = await promise;
  } catch (error) {
    throw mapCliError(error, t);
  }
  const result = parseUsageJson(output.stdout, lang);
  // The Antigravity card and tray represent Gemini, not the shared third-party pool.
  const windows = result.windows.filter(w => /\bgemini\b/i.test(w.label) && !/\b(?:claude|gpt)\b/i.test(w.label));
  return windows.length ? { ...result, windows } : { ...result, windows, error: t.antigravityNoQuota };
}

const antigravity = {
  shared: true,
  onDemand: true,
  cleanup,
  async login(_home, lang = 'en') {
    const t = i18n(lang);
    const cli = findCli();
    if (!cli) throw new Error(t.antigravityNotInstalled);
    if (process.platform === 'darwin') {
      // Start the official interactive agy CLI in Terminal via a self-deleting script.
      // Never pass trust-granting flags or alter the user's CLI configuration.
      const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
      const file = path.join(os.tmpdir(), `tokenmeter-agy-login-${Date.now()}.command`);
      fs.writeFileSync(file, `#!/bin/sh\nrm -f "$0"\n${q(cli)}\n`, { mode: 0o700 });
      spawn('/usr/bin/open', ['-a', 'Terminal', file], { detached: true, stdio: 'ignore' }).unref();
      return;
    }
    if (process.platform !== 'win32') throw new Error(t.antigravityNotSignedIn);
    // Start the official interactive agy CLI in its own console window so the user can sign in.
    // Never pass trust-granting flags or alter the user's CLI configuration.
    spawn(cli, [], {
      cwd: os.homedir(),
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
    }).unref();
  },
  async fetch(_home, lang = 'en') {
    return fetchQuota(lang);
  },
};

module.exports = antigravity;
Object.defineProperty(module.exports, '_test', {
  value: {
    defaultCliCandidates,
    findCli,
    shortGroupName,
    parseUsageJson,
    runUsageCli,
    terminateChild,
    mapCliError,
    fetchQuota,
    cleanup,
    activeChildren,
  },
});
