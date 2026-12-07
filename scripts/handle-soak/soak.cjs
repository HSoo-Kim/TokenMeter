'use strict';

// Handle-leak soak harness for TokenMeter (Electron) on Windows.
// Runs the real main.js against local fake backends (mock HTTP server + compiled fake agy.exe),
// drives accelerated polling + panel toggles + renderer refresh + powerMonitor events,
// and records Windows kernel handles (handle64.exe), GDI/USER objects, and Node active resources.

const { app, BrowserWindow, powerMonitor, net } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

// ---- configuration ---------------------------------------------------------
function envNumber(name, fallback, { min = 0, integer = false } = {}) {
  const raw = process.env[name];
  if (raw == null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || (integer && !Number.isInteger(n))) {
    throw new Error(`Invalid env ${name}=${JSON.stringify(raw)}`);
  }
  return n;
}

const PHASES = envNumber('SOAK_PHASES', 8, { min: 1, integer: true });
const PHASE_SECONDS = envNumber('SOAK_PHASE_SECONDS', 30, { min: 1 });
const POLL_SECONDS = envNumber('SOAK_POLL_SECONDS', 0.25, { min: 0.05 });
const TOGGLE_MS = envNumber('SOAK_TOGGLE_MS', 1500, { min: 400, integer: true });
const APP_DIR = path.resolve(process.env.TM_APP_DIR || path.resolve(__dirname, '..', '..'));
const MAIN_JS = path.join(APP_DIR, 'main.js');
const HANDLE_EXE = process.env.HANDLE_EXE || 'handle64.exe';
const CSC_EXE = process.env.CSC_EXE || 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
const FAKE_AGY_CS = path.join(__dirname, 'fake-agy.cs');
const MOCK_SERVER_CJS = path.join(__dirname, 'mock-server.cjs');

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const SOAK_OUT = path.resolve(
  process.env.SOAK_OUT || path.join(os.tmpdir(), `tokenmeter-handle-soak-${stamp}.json`),
);

const ALLOWED_EXTERNAL_HOSTS = new Set([
  'chatgpt.com',
  'auth.openai.com',
  'api.anthropic.com',
  'console.anthropic.com',
]);

// ---- helpers ---------------------------------------------------------------
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function makeJwt(ttlSec, sub) {
  const now = Math.floor(Date.now() / 1000);
  return `${b64url({ alg: 'RS256', typ: 'JWT' })}.${b64url({
    sub,
    email: `${sub}@example.test`,
    iat: now,
    exp: now + ttlSec,
  })}.mock-signature`;
}

function countSorted(items) {
  const counts = {};
  for (const item of items) {
    counts[item] = (counts[item] || 0) + 1;
  }
  const sorted = {};
  for (const key of Object.keys(counts).sort()) {
    sorted[key] = counts[key];
  }
  return sorted;
}

function diffMaps(current, base) {
  const keys = new Set([...Object.keys(current || {}), ...Object.keys(base || {})]);
  const delta = {};
  for (const key of [...keys].sort()) {
    const diff = (current?.[key] || 0) - (base?.[key] || 0);
    if (diff !== 0) delta[key] = diff;
  }
  return delta;
}

function countLines(filePath) {
  if (!fs.existsSync(filePath)) return 0;
  const content = fs.readFileSync(filePath, 'utf8');
  if (!content) return 0;
  return content.split(/\r?\n/).filter(Boolean).length;
}

// ---- cleanup / error handling ----------------------------------------------
let workDir = null;
let binDir = null;
let homesDir = null;
let userDataDir = null;
let counterFile = null;
let mockProc = null;
let mockBaseUrl = null;
let failed = false;
let cleanedUp = false;

function stopMockServerSync() {
  if (mockProc && mockProc.exitCode == null) {
    try { mockProc.kill(); } catch { /* already gone */ }
  }
}

async function stopMockServer() {
  if (!mockProc || mockProc.exitCode != null) return;
  if (mockBaseUrl) {
    try {
      await origFetch(`${mockBaseUrl}/__shutdown`, {
        method: 'POST',
        signal: AbortSignal.timeout(1500),
      });
    } catch { /* fallback to kill */ }
  }
  const deadline = Date.now() + 1500;
  while (mockProc.exitCode == null && Date.now() < deadline) {
    await sleep(50);
  }
  stopMockServerSync();
}

function schedulePostExitCleanup(dir) {
  if (!dir || !fs.existsSync(dir)) return;
  try {
    // Runs after Electron exits and releases Windows Chromium locks inside userData.
    const script = [
      'const fs = require("node:fs");',
      'const dir = process.argv[1];',
      'const deadline = Date.now() + 10000;',
      '(function tryRm() {',
      '  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}',
      '  if (fs.existsSync(dir) && Date.now() < deadline) setTimeout(tryRm, 150);',
      '})();',
    ].join(' ');
    const helper = spawn(process.execPath, ['-e', script, dir], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    helper.unref();
  } catch { /* ignore */ }
}

function cleanupTempDirs({ scheduleFallback = false } = {}) {
  if (cleanedUp || !workDir) return;
  cleanedUp = true;
  // Remove unlocked temp subdirs first, then userData/workDir.
  for (const dir of [binDir, homesDir]) {
    if (dir) {
      try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch { /* ignore */ }
    }
  }
  if (counterFile) {
    try { fs.rmSync(counterFile, { force: true }); } catch { /* ignore */ }
  }
  try {
    fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  } catch {
    cleanedUp = false;
  }
  if (scheduleFallback && fs.existsSync(workDir)) {
    schedulePostExitCleanup(workDir);
  }
}

function fail(err) {
  if (failed) return;
  failed = true;
  const msg = err && err.stack ? err.stack : String(err);
  process.stderr.write(`[soak] FATAL: ${msg}\n`);
  stopMockServerSync();
  cleanupTempDirs({ scheduleFallback: true });
  app.exit(1);
}

process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);

// ---- preflight & synchronous setup (MUST happen before app is ready) -------
if (!fs.existsSync(MAIN_JS)) {
  fail(new Error(`main.js not found at ${MAIN_JS}`));
}
if (!fs.existsSync(HANDLE_EXE)) {
  fail(new Error(`handle64.exe not found at ${HANDLE_EXE} (override with HANDLE_EXE)`));
}
if (!fs.existsSync(CSC_EXE)) {
  fail(new Error(`csc.exe not found at ${CSC_EXE} (override with CSC_EXE)`));
}

workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenmeter-handle-soak-work-'));
userDataDir = path.join(workDir, 'userData');
binDir = path.join(workDir, 'bin');
homesDir = path.join(workDir, 'homes');
counterFile = path.join(workDir, 'fake-agy-counter.log');

fs.mkdirSync(userDataDir, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(homesDir, { recursive: true });

// 1. Compile fake-agy.cs -> <binDir>\agy.exe and prepend binDir to PATH.
const agyExe = path.join(binDir, 'agy.exe');
const cscRes = spawnSync(CSC_EXE, ['/nologo', '/optimize+', `/out:${agyExe}`, FAKE_AGY_CS], {
  encoding: 'utf8',
  windowsHide: true,
  timeout: 30000,
});
if (cscRes.error || cscRes.status !== 0 || !fs.existsSync(agyExe)) {
  fail(new Error(
    `Failed to compile fake-agy.cs (status=${cscRes.status}): ` +
    `${cscRes.error ? cscRes.error.message : ''} ${(cscRes.stdout || '').trim()} ${(cscRes.stderr || '').trim()}`,
  ));
}

process.env.FAKE_AGY_COUNTER = counterFile;
const currentPath = process.env.PATH || process.env.Path || '';
process.env.PATH = `${binDir}${path.delimiter}${currentPath}`;
delete process.env.TOKENMETER_DEMO;
delete process.env.TOKENMETER_SHOT;

// 2. Write fake credentials and config.json into temp userData before requiring main.js.
const accounts = [];
for (let i = 1; i <= 3; i++) {
  const id = `codex-${i}`;
  const home = path.join(homesDir, id);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, 'auth.json'),
    JSON.stringify({
      tokens: {
        access_token: makeJwt(3600, id),
        refresh_token: `mock-codex-refresh-init-${i}`,
        id_token: makeJwt(3600, id),
        account_id: id,
      },
    }, null, 2),
  );
  accounts.push({ id, type: 'codex', home });
}

{
  const id = 'claude-1';
  const home = path.join(homesDir, id);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(
    path.join(home, '.credentials.json'),
    JSON.stringify({
      claudeAiOauth: {
        accessToken: 'mock-claude-access-init',
        refreshToken: 'mock-claude-refresh-init',
        expiresAt: Date.now() + 3600 * 1000,
        subscriptionType: 'default_claude_max_5x',
      },
    }, null, 2),
  );
  accounts.push({ id, type: 'claude', home });
}

accounts.push({ id: 'antigravity-1', type: 'antigravity' });

fs.writeFileSync(
  path.join(userDataDir, 'config.json'),
  JSON.stringify({
    hotkey: 'Ctrl+Alt+Shift+F10',
    lang: 'ko',
    theme: 'dark',
    checkForUpdates: false,
    pollSeconds: POLL_SECONDS,
    accounts,
  }, null, 2),
);

app.setPath('userData', userDataDir);

// 3. Start mock-server.cjs as a separate Node process.
const mockReady = new Promise((resolve, reject) => {
  mockProc = spawn(process.execPath, [MOCK_SERVER_CJS], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  let stdoutBuf = '';
  let stderrBuf = '';
  let settled = false;

  const timer = setTimeout(() => {
    if (settled) return;
    settled = true;
    reject(new Error(`Mock server did not report port within 10s. stderr=${stderrBuf}`));
  }, 10000);
  timer.unref?.();

  mockProc.stdout.on('data', chunk => {
    if (settled) return;
    stdoutBuf += chunk.toString('utf8');
    const nl = stdoutBuf.indexOf('\n');
    if (nl !== -1) {
      const line = stdoutBuf.slice(0, nl).trim();
      try {
        const parsed = JSON.parse(line);
        if (!Number.isInteger(parsed.port) || parsed.port <= 0) {
          throw new Error(`Invalid port payload: ${line}`);
        }
        settled = true;
        clearTimeout(timer);
        mockBaseUrl = `http://127.0.0.1:${parsed.port}`;
        resolve(mockBaseUrl);
      } catch (err) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    }
  });

  mockProc.stderr.on('data', chunk => {
    stderrBuf += chunk.toString('utf8');
  });

  mockProc.on('error', err => {
    if (!settled) {
      settled = true;
      clearTimeout(timer);
      reject(err);
    } else if (!failed) {
      fail(new Error(`Mock server error: ${err.message}`));
    }
  });

  mockProc.on('exit', (code, signal) => {
    if (!settled) {
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Mock server exited early (code=${code}, signal=${signal}): ${stderrBuf}`));
    }
  });
});

// 4. Wrap globalThis.fetch (and guard electron.net.fetch) before requiring main.js.
const origFetch = globalThis.fetch.bind(globalThis);

function extractUrlString(input) {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  if (input && typeof input === 'object' && typeof input.url === 'string') return input.url;
  return String(input);
}

globalThis.fetch = async function soakedFetch(input, init) {
  const raw = extractUrlString(input);
  let url;
  try {
    url = new URL(raw);
  } catch {
    const err = new Error(`Blocked invalid fetch URL: ${raw}`);
    fail(err);
    throw err;
  }

  if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
    return origFetch(input, init);
  }

  if (ALLOWED_EXTERNAL_HOSTS.has(url.hostname)) {
    const base = await mockReady;
    const rewritten = `${base}/${url.hostname}${url.pathname}${url.search}`;
    if (input && typeof input === 'object' && !(input instanceof URL) && typeof input.url === 'string') {
      return origFetch(new Request(rewritten, input), init);
    }
    return origFetch(rewritten, init);
  }

  const err = new Error(`Blocked unexpected external fetch: ${url.href}`);
  fail(err);
  throw err;
};

try {
  if (net && typeof net.fetch === 'function') {
    const origNetFetch = net.fetch.bind(net);
    net.fetch = function guardedNetFetch(input, init) {
      const raw = extractUrlString(input);
      let url;
      try { url = new URL(raw); } catch { url = null; }
      if (url && (url.hostname === '127.0.0.1' || url.hostname === 'localhost')) {
        return origNetFetch(input, init);
      }
      const err = new Error(`Blocked unexpected electron net.fetch: ${raw}`);
      fail(err);
      throw err;
    };
  }
} catch {
  // net.fetch may be non-configurable; checkForUpdates: false already prevents update checks.
}

// Packaged TokenMeter asks app.getLoginItemSettings() about its own exe, which has a HKCU Run entry
// once autostart is on; Electron's lookup only touches StartupApproved\Run when an entry matches.
// electron.exe has none, so look up the installed TokenMeter.exe instead (read-only), and never write.
const LOGIN_ITEM_EXE = process.env.SOAK_LOGIN_ITEM_EXE
  ?? path.join(process.env.LOCALAPPDATA || '', 'Programs', 'TokenMeter', 'TokenMeter.exe');
let loginItemQueries = 0;
if (LOGIN_ITEM_EXE && fs.existsSync(LOGIN_ITEM_EXE)) {
  const origGetLoginItemSettings = app.getLoginItemSettings.bind(app);
  app.getLoginItemSettings = options => {
    loginItemQueries += 1;
    return origGetLoginItemSettings({ ...options, path: LOGIN_ITEM_EXE, args: [] });
  };
}
app.setLoginItemSettings = () => {};

// 5. Require the real main.js.
require(MAIN_JS);

// Register exit cleanup AFTER main.js so main.js's exit logger runs first
// and does not recreate userData/lifecycle.log after workDir removal.
process.on('exit', () => {
  stopMockServerSync();
  if (workDir) {
    try { fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* ignore */ }
  }
});

// ---- measurement probes ----------------------------------------------------
function readHandlesOnce(pid) {
  const res = spawnSync(HANDLE_EXE, ['-accepteula', '-nobanner', '-s', '-p', String(pid)], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`handle64.exe failed (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
  }
  let total = null;
  let unknownLines = 0;
  const rawByType = {};
  for (const line of (res.stdout || '').split(/\r?\n/)) {
    const mTotal = /^Total handles:\s*(\d+)/i.exec(line.trim());
    if (mTotal) {
      total = Number(mTotal[1]);
      continue;
    }
    const mType = /^\s+(.+?)\s*:\s*(\d+)\s*$/.exec(line);
    if (mType) {
      const typeName = mType[1].trim();
      const count = Number(mType[2]);
      if (typeName === '<Unknown type>') unknownLines += 1;
      rawByType[typeName] = (rawByType[typeName] || 0) + count;
    }
  }
  if (total == null) {
    throw new Error(`Could not parse handle64.exe output:\n${res.stdout}`);
  }
  const byType = {};
  for (const key of Object.keys(rawByType).sort()) {
    byType[key] = rawByType[key];
  }
  return { total, byType, unknownLines };
}

async function readHandles(pid, maxAttempts = 3) {
  // Non-elevated handle64.exe intermittently fails to resolve standard type names
  // and emits multiple "<Unknown type>" lines. Retry a few times to get a clean breakdown.
  let best = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const sample = readHandlesOnce(pid);
    if (!best || sample.unknownLines < best.unknownLines) {
      best = sample;
    }
    if (best.unknownLines <= 1) break;
    await sleep(100);
  }
  return best;
}

function readGuiResources(pid) {
  const psScript = [
    'Add-Type -Namespace TM -Name Gui -MemberDefinition \'[DllImport("user32.dll")] public static extern uint GetGuiResources(IntPtr h, uint f); [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool b, int id); [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);\'',
    `$h = [TM.Gui]::OpenProcess(0x1000, $false, ${Number(pid)})`,
    'if ($h -eq [IntPtr]::Zero) { throw "OpenProcess failed" }',
    'try { Write-Output ("{0},{1}" -f [TM.Gui]::GetGuiResources($h, 0), [TM.Gui]::GetGuiResources($h, 1)) } finally { [void][TM.Gui]::CloseHandle($h) }',
  ].join('; ');
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

  let lastErr = null;
  for (const shellExe of ['pwsh', 'powershell.exe']) {
    const res = spawnSync(shellExe, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 20000,
    });
    if (res.error && res.error.code === 'ENOENT') {
      lastErr = res.error;
      continue;
    }
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error(`${shellExe} GetGuiResources failed (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
    }
    const m = /(\d+)\s*,\s*(\d+)/.exec((res.stdout || '').trim());
    if (!m) {
      throw new Error(`Unexpected GetGuiResources output from ${shellExe}: ${(res.stdout || '').trim()}`);
    }
    return { gdi: Number(m[1]), user: Number(m[2]) };
  }
  throw lastErr || new Error('Neither pwsh nor powershell.exe is available');
}

function readNodeResources() {
  if (typeof process.getActiveResourcesInfo !== 'function') return {};
  return countSorted(process.getActiveResourcesInfo());
}

async function takeSnapshot() {
  const handles = await readHandles(process.pid);
  const gui = readGuiResources(process.pid);
  const nodeResources = readNodeResources();
  const mem = process.memoryUsage();
  return {
    time: new Date().toISOString(),
    handles,
    gui,
    nodeResources,
    memoryMB: {
      rss: Number((mem.rss / (1024 * 1024)).toFixed(1)),
      heapUsed: Number((mem.heapUsed / (1024 * 1024)).toFixed(1)),
      external: Number((mem.external / (1024 * 1024)).toFixed(1)),
    },
  };
}

async function fetchStats(baseUrl) {
  const res = await origFetch(`${baseUrl}/__stats`, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`/__stats returned HTTP ${res.status}`);
  return res.json();
}

function formatTypeDeltas(deltaMap, maxItems = 5) {
  const entries = Object.entries(deltaMap || {})
    .filter(([, v]) => v !== 0)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  if (!entries.length) return '-';
  const shown = entries.slice(0, maxItems).map(([k, v]) => `${k}:${v > 0 ? '+' : ''}${v}`);
  if (entries.length > maxItems) shown.push(`+${entries.length - maxItems}more`);
  return shown.join(', ');
}

function printSummaryTable(records) {
  const cols = [
    ['Phase', 5, 'right'],
    ['Elapsed', 8, 'right'],
    ['Polls', 6, 'right'],
    ['Agy', 5, 'right'],
    ['Hnd(A)', 7, 'right'],
    ['Hnd(B)', 7, 'right'],
    ['dB', 6, 'right'],
    ['GDI(B)', 6, 'right'],
    ['USR(B)', 6, 'right'],
    ['Type Deltas (B vs base)', 0, 'left'],
  ];

  const pad = (val, width, align) => {
    const s = String(val);
    if (!width || s.length >= width) return s;
    return align === 'right' ? s.padStart(width) : s.padEnd(width);
  };

  const lines = [];
  lines.push('');
  lines.push(cols.map(([title, w, align]) => pad(title, w, align)).join(' | '));
  lines.push(cols.map(([title, w]) => '-'.repeat(Math.max(w, title.length))).join('-+-'));

  for (const r of records) {
    const dBStr = r.phase === 0 ? 'base' : (r.deltaTotalB >= 0 ? `+${r.deltaTotalB}` : String(r.deltaTotalB));
    const row = [
      r.phase === 0 ? 'base' : String(r.phase),
      `${r.elapsedSec.toFixed(1)}s`,
      String(r.pollTotal),
      String(r.fakeAgyRuns),
      String(r.handlesA),
      String(r.handlesB),
      dBStr,
      String(r.guiB.gdi),
      String(r.guiB.user),
      r.phase === 0 ? '-' : formatTypeDeltas(r.typeDeltaB),
    ];
    lines.push(cols.map(([, w, align], idx) => pad(row[idx], w, align)).join(' | '));
  }
  lines.push('');
  process.stdout.write(lines.join('\n') + '\n');
}

// ---- soak driver -----------------------------------------------------------
async function waitForMainWindow() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const wins = BrowserWindow.getAllWindows();
    if (wins.length > 0) return wins[0];
    await sleep(50);
  }
  throw new Error('Timed out waiting for main BrowserWindow');
}

function hideMainWindow() {
  const w = BrowserWindow.getAllWindows()[0];
  if (w && !w.isDestroyed()) w.hide();
}

async function capturePhasePair({
  phase,
  runStartMs,
  baseUrl,
  baselineRecord,
  toggles,
  rendererRefreshes,
  powerCycles,
}) {
  await sleep(1500);
  const snapA = await takeSnapshot();
  const gcExposed = typeof global.gc === 'function';
  if (gcExposed) {
    global.gc();
    global.gc();
  }
  await sleep(1000);
  const snapB = await takeSnapshot();

  const stats = await fetchStats(baseUrl);
  const fakeAgyRuns = countLines(counterFile);
  const elapsedSec = Number(((Date.now() - runStartMs) / 1000).toFixed(1));

  const deltaTotalA = baselineRecord ? snapA.handles.total - baselineRecord.full.snapA.handles.total : 0;
  const deltaTotalB = baselineRecord ? snapB.handles.total - baselineRecord.full.snapB.handles.total : 0;
  const typeDeltaB = baselineRecord ? diffMaps(snapB.handles.byType, baselineRecord.full.snapB.handles.byType) : {};

  const lineRecord = {
    phase,
    elapsedSec,
    toggles,
    rendererRefreshes,
    powerCycles,
    pollTotal: stats.total,
    pollStats: stats.byEndpoint,
    fakeAgyRuns,
    loginItemQueries,
    gcExposed,
    handlesA: snapA.handles.total,
    handlesB: snapB.handles.total,
    deltaTotalA,
    deltaTotalB,
    ...(snapB.handles.unknownLines > 1 ? { unresolvedTypeLinesB: snapB.handles.unknownLines } : {}),
    typeDeltaB,
    guiA: snapA.gui,
    guiB: snapB.gui,
    nodeResourcesA: snapA.nodeResources,
    nodeResourcesB: snapB.nodeResources,
  };

  process.stdout.write(JSON.stringify(lineRecord) + '\n');
  return { ...lineRecord, full: { snapA, snapB } };
}

const watchdogMs = (PHASES * (PHASE_SECONDS + 25) + 90) * 1000;
const watchdog = setTimeout(() => {
  fail(new Error(`Soak run exceeded watchdog timeout (${Math.round(watchdogMs / 1000)}s)`));
}, watchdogMs);
watchdog.unref?.();

app.whenReady().then(async () => {
  const baseUrl = await mockReady;
  const win = await waitForMainWindow();
  // Never put the panel on the user's screen or take focus: toggle() still runs its main-process
  // work (state push, place(), on-demand poll), but the native window stays hidden.
  win.setOpacity(0);
  win.show = () => {};
  win.focus = () => {};
  win.showInactive = () => {};
  if (win.webContents.isLoading()) {
    await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
  }

  const runStartMs = Date.now();
  let cumulativeToggles = 0;
  let cumulativeRendererRefreshes = 0;
  let cumulativePowerCycles = 0;

  const records = [];

  // Phase 0: baseline before driving toggles.
  const baseline = await capturePhasePair({
    phase: 0,
    runStartMs,
    baseUrl,
    baselineRecord: null,
    toggles: 0,
    rendererRefreshes: 0,
    powerCycles: 0,
  });
  records.push(baseline);

  // Drive SOAK_PHASES phases.
  for (let p = 1; p <= PHASES; p++) {
    const phaseStart = Date.now();
    const phaseEnd = phaseStart + PHASE_SECONDS * 1000;
    const powerAt = phaseStart + Math.floor((PHASE_SECONDS * 1000) / 2);
    let powerDone = false;

    while (Date.now() < phaseEnd) {
      const cycleStart = Date.now();
      cumulativeToggles += 1;

      app.emit('second-instance');

      if (cumulativeToggles % 5 === 0) {
        cumulativeRendererRefreshes += 1;
        const w = BrowserWindow.getAllWindows()[0];
        if (w && !w.isDestroyed()) {
          w.webContents.executeJavaScript('void (window.api && window.api.refresh())').catch(() => {});
        }
      }

      const hideWait = Math.min(300, Math.max(0, phaseEnd - Date.now()));
      if (hideWait > 0) await sleep(hideWait);
      hideMainWindow();

      if (!powerDone && Date.now() >= powerAt) {
        powerDone = true;
        powerMonitor.emit('suspend');
        await sleep(150);
        powerMonitor.emit('resume');
        cumulativePowerCycles += 1;
      }

      const nextCycleAt = cycleStart + TOGGLE_MS;
      const remaining = Math.min(nextCycleAt, phaseEnd) - Date.now();
      if (remaining > 0) await sleep(remaining);
    }

    if (!powerDone) {
      powerMonitor.emit('suspend');
      await sleep(150);
      powerMonitor.emit('resume');
      cumulativePowerCycles += 1;
    }

    hideMainWindow();

    const rec = await capturePhasePair({
      phase: p,
      runStartMs,
      baseUrl,
      baselineRecord: baseline,
      toggles: cumulativeToggles,
      rendererRefreshes: cumulativeRendererRefreshes,
      powerCycles: cumulativePowerCycles,
    });
    records.push(rec);
  }

  const last = records[records.length - 1];
  const soakDurationSec = Math.max(0.1, last.elapsedSec - baseline.elapsedSec);
  const report = {
    meta: {
      startedAt: new Date(runStartMs).toISOString(),
      finishedAt: new Date().toISOString(),
      pid: process.pid,
      electron: process.versions.electron,
      node: process.versions.node,
      appDir: APP_DIR,
      handleExe: HANDLE_EXE,
      fakeAgyMode: process.env.FAKE_AGY_MODE || 'ok',
      gcExposed: typeof global.gc === 'function',
      config: {
        phases: PHASES,
        phaseSeconds: PHASE_SECONDS,
        pollSeconds: POLL_SECONDS,
        toggleMs: TOGGLE_MS,
      },
    },
    summary: {
      baselineHandlesB: baseline.handlesB,
      finalHandlesB: last.handlesB,
      deltaHandlesB: last.deltaTotalB,
      elapsedBetweenBaseAndFinalSec: Number(soakDurationSec.toFixed(1)),
      handlesPerMinuteB: Number(((last.deltaTotalB / soakDurationSec) * 60).toFixed(2)),
      deltaTypeB: last.typeDeltaB,
      deltaGuiB: {
        gdi: last.guiB.gdi - baseline.guiB.gdi,
        user: last.guiB.user - baseline.guiB.user,
      },
      totalPolls: last.pollTotal,
      totalFakeAgyRuns: last.fakeAgyRuns,
      totalToggles: last.toggles,
      totalRendererRefreshes: last.rendererRefreshes,
      totalPowerCycles: last.powerCycles,
    },
    baseline: {
      ...baseline,
      handlesByTypeA: baseline.full.snapA.handles.byType,
      handlesByTypeB: baseline.full.snapB.handles.byType,
      memoryMB_A: baseline.full.snapA.memoryMB,
      memoryMB_B: baseline.full.snapB.memoryMB,
      full: undefined,
    },
    phases: records.slice(1).map(r => ({
      ...r,
      handlesByTypeA: r.full.snapA.handles.byType,
      handlesByTypeB: r.full.snapB.handles.byType,
      memoryMB_A: r.full.snapA.memoryMB,
      memoryMB_B: r.full.snapB.memoryMB,
      full: undefined,
    })),
  };

  fs.mkdirSync(path.dirname(SOAK_OUT), { recursive: true });
  fs.writeFileSync(SOAK_OUT, JSON.stringify(report, null, 2));

  printSummaryTable(records);
  process.stdout.write(
    `[soak] done: deltaB=${report.summary.deltaHandlesB >= 0 ? '+' : ''}${report.summary.deltaHandlesB} ` +
    `(${report.summary.handlesPerMinuteB}/min over ${report.summary.elapsedBetweenBaseAndFinalSec}s) ` +
    `out=${SOAK_OUT}\n`,
  );

  clearTimeout(watchdog);
  await stopMockServer();
  app.on('will-quit', () => {
    cleanupTempDirs({ scheduleFallback: true });
  });
  setTimeout(() => app.exit(0), 5000).unref();
  app.quit();
}).catch(fail);
