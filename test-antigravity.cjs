const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const provider = require('./antigravity');
const i18n = require('./i18n');

const {
  defaultCliCandidates,
  findCli,
  parseUsageJson,
  runUsageCli,
  terminateChild,
  mapCliError,
  fetchQuota,
  cleanup,
  activeChildren,
} = provider._test;

const officialFixture = {
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t93%\t2026-12-08T06:58:10Z\n',
  duration_seconds: 0,
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      description: 'Quota summary',
      groups: [
        {
          name: 'Gemini Models',
          buckets: [
            { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.93, reset_time: '2026-12-08T06:58:10Z' },
            { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.95, reset_time: '2026-12-03T15:08:21Z' },
          ],
        },
        {
          name: 'Claude and GPT models',
          buckets: [
            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.5, reset_time: '2026-12-09T04:16:15Z' },
            { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '2026-12-03T15:57:04Z' },
          ],
        },
      ],
    },
  },
};

test('parses official agy usage --json envelope with localized window labels', () => {
  const en = parseUsageJson(JSON.stringify(officialFixture), 'en');
  assert.equal(en.loggedIn, true);
  assert.equal(en.error, undefined);
  assert.deepEqual(en.windows.map(w => ({ label: w.label, usedPct: Math.round(w.usedPct), resetsAt: w.resetsAt })), [
    { label: 'Gemini Weekly', usedPct: 7, resetsAt: Date.parse('2026-12-08T06:58:10Z') },
    { label: 'Gemini 5-hour', usedPct: 5, resetsAt: Date.parse('2026-12-03T15:08:21Z') },
    { label: 'Claude/GPT Weekly', usedPct: 50, resetsAt: Date.parse('2026-12-09T04:16:15Z') },
    { label: 'Claude/GPT 5-hour', usedPct: 0, resetsAt: Date.parse('2026-12-03T15:57:04Z') },
  ]);

  const ko = parseUsageJson(JSON.stringify(officialFixture), 'ko');
  assert.deepEqual(ko.windows.map(w => w.label), [
    'Gemini 주간',
    'Gemini 5시간',
    'Claude/GPT 주간',
    'Claude/GPT 5시간',
  ]);

  const zh = parseUsageJson(JSON.stringify(officialFixture), 'zh');
  assert.deepEqual(zh.windows.map(w => w.label), [
    'Gemini 每周',
    'Gemini 5 小时',
    'Claude/GPT 每周',
    'Claude/GPT 5 小时',
  ]);
});

test('skips disabled and invalid buckets while preserving valid 0, 1, and clamped fractions', () => {
  const payload = {
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [{
          name: 'Gemini Models',
          buckets: [
            { id: 'disabled', name: 'Weekly', window: 'weekly', remaining_fraction: 0, disabled: true },
            { id: 'missing', name: 'Weekly', window: 'weekly' },
            { id: 'null-val', name: 'Weekly', window: 'weekly', remaining_fraction: null },
            { id: 'str-val', name: 'Weekly', window: 'weekly', remaining_fraction: '0.5' },
            { remaining_fraction: 0.5 },
            { id: 'empty', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0, reset_time: 'not-a-date' },
            { id: 'over', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1.5, reset_time: '1792756800' },
            { id: 'under', name: 'Burst', remaining_fraction: -0.2 },
          ],
        }],
      },
    },
  };
  const result = parseUsageJson(payload, 'en');
  assert.deepEqual(result.windows, [
    { label: 'Gemini 5-hour', usedPct: 100, resetsAt: null },
    { label: 'Gemini Weekly', usedPct: 0, resetsAt: 1792756800000 },
    { label: 'Gemini Burst', usedPct: 100, resetsAt: null },
  ]);
});

test('rejects non-success, malformed, and unrecognized CLI payloads without echoing raw text', () => {
  const t = i18n('en');
  assert.throws(() => parseUsageJson('not json', 'en'), { message: t.antigravityUnavailable });
  assert.throws(() => parseUsageJson('[]', 'en'), { message: t.antigravityUnavailable });
  assert.throws(() => parseUsageJson({ status: 'ERROR', error: 'secret token xyz' }, 'en'), { message: t.antigravityUnavailable });
  assert.throws(() => parseUsageJson({ status: 'ERROR', error: 'Please sign in first' }, 'en'), { message: t.antigravityNotSignedIn });
  assert.throws(() => parseUsageJson({ status: 'SUCCESS', command: { name: 'other', data: { groups: [] } } }, 'en'), { message: t.antigravityUnavailable });
  assert.throws(() => parseUsageJson({ status: 'SUCCESS', command: { name: 'usage', data: {} } }, 'en'), { message: t.antigravityUnavailable });

  const empty = parseUsageJson({ status: 'SUCCESS', command: { name: 'usage', data: { groups: [] } } }, 'en');
  assert.equal(empty.loggedIn, true);
  assert.deepEqual(empty.windows, []);
  assert.equal(empty.error, t.antigravityNoQuota);
});

test('resolves agy CLI from PATH and standard Windows install dirs on any host OS without reading ~/.gemini/antigravity-cli', () => {
  const env = { PATH: 'C:\\tools;C:\\other', LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local', ProgramFiles: 'C:\\Program Files' };
  const candidates = defaultCliCandidates(env, 'win32', 'C:\\Users\\demo');
  assert.ok(candidates.includes(path.win32.join('C:\\tools', 'agy.exe')));
  assert.ok(candidates.includes(path.win32.join('C:\\other', 'agy.exe')));
  assert.ok(candidates.includes(path.win32.join('C:\\Users\\demo\\AppData\\Local', 'agy', 'bin', 'agy.exe')));
  assert.ok(candidates.includes(path.win32.join('C:\\Program Files', 'agy', 'bin', 'agy.exe')));
  assert.equal(candidates.some(c => c.toLowerCase().includes('antigravity-cli')), false);

  const expected = path.win32.join('C:\\Users\\demo\\AppData\\Local', 'agy', 'bin', 'agy.exe');
  assert.equal(findCli({ env, platform: 'win32', homedir: 'C:\\Users\\demo', existsSync: p => p === expected }), expected);
  assert.equal(findCli({ env, platform: 'win32', homedir: 'C:\\Users\\demo', existsSync: () => false }), null);
});

test('resolves agy CLI from PATH and macOS GUI standard user/Homebrew bin dirs on any host OS', () => {
  const env = { PATH: '/usr/bin:/bin' };
  const home = '/Users/demo';
  const candidates = defaultCliCandidates(env, 'darwin', home);
  for (const expected of [
    '/usr/bin/agy',
    '/Users/demo/.local/bin/agy',
    '/Users/demo/.local/agy/bin/agy',
    '/Users/demo/.agy/bin/agy',
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy',
  ]) {
    assert.ok(candidates.includes(expected), `expected ${expected} in macOS candidates`);
  }
  assert.equal(candidates.some(c => c.toLowerCase().includes('antigravity-cli')), false);

  for (const match of ['/Users/demo/.local/bin/agy', '/Users/demo/.local/agy/bin/agy', '/Users/demo/.agy/bin/agy']) {
    assert.equal(findCli({ env, platform: 'darwin', homedir: home, existsSync: p => p === match }), match);
  }
  assert.equal(findCli({ env, platform: 'darwin', homedir: home, existsSync: () => false }), null);
});

test('runs official agy usage --json with closed stdin, hidden window, and tmpdir cwd', async () => {
  let received;
  const fakeSpawn = (cmd, args, opts) => {
    received = { cmd, args, opts };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.emit('data', Buffer.from(JSON.stringify(officialFixture)));
      child.emit('close', 0, null);
    });
    return child;
  };
  const out = await runUsageCli('C:\\agy\\agy.exe', { spawnFn: fakeSpawn });
  assert.equal(received.cmd, 'C:\\agy\\agy.exe');
  assert.deepEqual(received.args, ['usage', '--json']);
  assert.deepEqual(received.opts.stdio, ['ignore', 'pipe', 'pipe']);
  assert.equal(received.opts.windowsHide, true);
  assert.equal(received.opts.env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  assert.notEqual(received.opts.env, process.env);
  assert.equal(received.opts.shell, false);
  assert.equal(received.opts.detached, false);
  assert.equal(received.opts.cwd, os.tmpdir());
  assert.equal(activeChildren.size, 0);
  assert.equal(parseUsageJson(out.stdout, 'en').windows.length, 4);
});

test('timeout waits for confirmed closure before settling and removing activeChildren', async () => {
  let termCalls = 0;
  let childRef;
  const slowCloseSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    childRef = child;
    return child;
  };
  let settled = false;
  const promise = runUsageCli('ignored', {
    timeoutMs: 40,
    closeGraceMs: 2000,
    spawnFn: slowCloseSpawn,
    terminateFn: () => { termCalls++; },
  }).then(
    () => { settled = true; },
    err => { settled = true; throw err; },
  );

  await new Promise(r => setTimeout(r, 90));
  assert.equal(termCalls, 1, 'timeout should initiate termination');
  assert.equal(settled, false, 'must not settle before confirmed close');
  assert.equal(activeChildren.size, 1, 'child stays tracked until close confirms closure');

  childRef.emit('close', null, 'SIGTERM');
  await assert.rejects(promise, err => err.code === 'ETIMEDOUT' && err.timedOut === true);
  assert.equal(settled, true);
  assert.equal(activeChildren.size, 0);
});

test('overflow waits for confirmed closure and grace timer escalates stuck children', async () => {
  const calls = [];
  let destroyed = 0;
  const stuckSpawn = () => {
    const child = new EventEmitter();
    child.stdout = Object.assign(new EventEmitter(), { destroy: () => { destroyed++; } });
    child.stderr = Object.assign(new EventEmitter(), { destroy: () => { destroyed++; } });
    child.kill = () => {};
    process.nextTick(() => {
      child.stdout.emit('data', Buffer.alloc(2 * 1024 * 1024 + 16));
    });
    return child;
  };
  await assert.rejects(
    runUsageCli('ignored', {
      timeoutMs: 5000,
      closeGraceMs: 60,
      spawnFn: stuckSpawn,
      terminateFn: (_c, opts) => calls.push(opts),
    }),
    err => err.code === 'EOVERFLOW',
  );
  assert.equal(calls.length, 2, 'initial terminate plus grace-timeout forced escalation');
  assert.equal(calls[0].sync, false);
  assert.equal(calls[1].sync, true);
  assert.equal(calls[1].force, true);
  assert.equal(activeChildren.size, 0);
  assert.equal(destroyed, 2, 'settling without close releases both pipe ends');
});

test('terminateChild uses scoped PID-only Windows taskkill /T /F with windowsHide and preserves macOS kill', () => {
  const winSpawnCalls = [];
  const winSyncCalls = [];
  let directKills = 0;
  const fakeWinChild = { pid: 42424, exitCode: null, signalCode: null, kill: () => { directKills++; } };

  terminateChild(fakeWinChild, {
    sync: false,
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    spawnFn: (cmd, args, opts) => {
      winSpawnCalls.push({ cmd, args, opts });
      const killer = new EventEmitter();
      killer.unref = () => {};
      return killer;
    },
  });
  assert.equal(winSpawnCalls.length, 1);
  assert.equal(winSpawnCalls[0].cmd, 'C:\\Windows\\System32\\taskkill.exe');
  assert.deepEqual(winSpawnCalls[0].args, ['/PID', '42424', '/T', '/F']);
  assert.equal(winSpawnCalls[0].opts.windowsHide, true);
  assert.equal(winSpawnCalls[0].opts.stdio, 'ignore');
  assert.equal(winSpawnCalls[0].args.includes('/IM'), false, 'must never kill by image name');

  terminateChild(fakeWinChild, {
    sync: true,
    platform: 'win32',
    env: { SystemRoot: 'C:\\Windows' },
    spawnSyncFn: (cmd, args, opts) => {
      winSyncCalls.push({ cmd, args, opts });
      fakeWinChild.exitCode = 1;
      return { status: 0 };
    },
  });
  assert.equal(winSyncCalls.length, 1);
  assert.deepEqual(winSyncCalls[0].args, ['/PID', '42424', '/T', '/F']);
  assert.equal(winSyncCalls[0].opts.windowsHide, true);
  assert.equal(directKills, 0);

  const macSignals = [];
  const fakeMacChild = { pid: 51515, exitCode: null, signalCode: null, kill: sig => macSignals.push(sig) };
  terminateChild(fakeMacChild, { sync: false, platform: 'darwin' });
  terminateChild(fakeMacChild, { sync: true, platform: 'darwin' });
  assert.deepEqual(macSignals, ['SIGTERM', 'SIGKILL']);
});

test('Windows timeout and quit cleanup terminate detached descendant trees without touching sibling processes', {
  skip: process.platform !== 'win32',
}, async () => {
  const { spawn } = require('node:child_process');
  const isAlive = pid => {
    try { process.kill(pid, 0); return true; } catch { return false; }
  };

  // Start an unrelated sibling process (simulates another agy/Orca session).
  const sibling = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });

  const childScript = `
    const { spawn } = require('node:child_process');
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    grandchild.unref();
    process.stdout.write('GC=' + grandchild.pid + '\\n');
    setInterval(() => {}, 1000);
  `;

  let gcTimeoutPid = null;
  let gcQuitPid = null;
  try {
    // 1. Timeout path: both root and detached grandchild must be terminated; sibling stays alive.
    let rootTimeoutPid = null;
    const spawnTree = (_cli, _args, opts) => {
      const c = spawn(process.execPath, ['-e', childScript], opts);
      rootTimeoutPid = c.pid;
      c.stdout.on('data', d => {
        const m = /GC=(\d+)/.exec(d.toString());
        if (m) gcTimeoutPid = Number(m[1]);
      });
      return c;
    };
    await assert.rejects(
      runUsageCli('ignored', { timeoutMs: 450, spawnFn: spawnTree }),
      err => err.code === 'ETIMEDOUT' && err.timedOut === true,
    );
    assert.ok(gcTimeoutPid > 0, 'expected detached grandchild to start before timeout');
    assert.equal(activeChildren.size, 0);
    await new Promise(r => setTimeout(r, 150));
    assert.equal(isAlive(rootTimeoutPid), false, 'root must be dead after timeout');
    assert.equal(isAlive(gcTimeoutPid), false, 'detached grandchild must be dead after timeout');
    assert.equal(isAlive(sibling.pid), true, 'unrelated sibling session must stay alive');

    // 2. App quit cleanup() path: synchronous teardown kills root + detached grandchild; sibling stays alive.
    let rootQuitPid = null;
    let gcReady;
    const waitGc = new Promise(r => { gcReady = r; });
    const spawnTreeQuit = (_cli, _args, opts) => {
      const c = spawn(process.execPath, ['-e', childScript], opts);
      rootQuitPid = c.pid;
      c.stdout.on('data', d => {
        const m = /GC=(\d+)/.exec(d.toString());
        if (m) { gcQuitPid = Number(m[1]); gcReady(); }
      });
      return c;
    };
    const quitPromise = runUsageCli('ignored', { timeoutMs: 10000, spawnFn: spawnTreeQuit });
    await waitGc;
    assert.equal(isAlive(gcQuitPid), true);
    assert.equal(activeChildren.size, 1);
    cleanup();
    assert.equal(activeChildren.size, 0);
    await assert.rejects(quitPromise, err => err.code === 'ECANCELED');
    await new Promise(r => setTimeout(r, 150));
    assert.equal(isAlive(rootQuitPid), false, 'root must be dead after cleanup()');
    assert.equal(isAlive(gcQuitPid), false, 'detached grandchild must be dead after cleanup()');
    assert.equal(isAlive(sibling.pid), true, 'unrelated sibling session must stay alive after cleanup()');
  } finally {
    for (const pid of [gcTimeoutPid, gcQuitPid, sibling.pid]) {
      if (pid && isAlive(pid)) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* already exited */ }
      }
    }
  }
});

test('timeout terminates a hanging real subprocess and cleans activeChildren', async () => {
  const hangingSpawn = (_cli, _args, opts) => {
    const { spawn } = require('node:child_process');
    return spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], opts);
  };
  await assert.rejects(
    runUsageCli('ignored', { timeoutMs: 120, spawnFn: hangingSpawn }),
    err => err.code === 'ETIMEDOUT' && err.timedOut === true,
  );
  assert.equal(activeChildren.size, 0);
});

test('cleanup terminates any active in-flight subprocess', async () => {
  let killed = false;
  const hangingSpawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {
      killed = true;
      process.nextTick(() => child.emit('close', null, 'SIGTERM'));
    };
    return child;
  };
  const runPromise = runUsageCli('ignored', { timeoutMs: 5000, spawnFn: hangingSpawn });
  assert.equal(activeChildren.size, 1);
  cleanup();
  assert.equal(killed, true);
  assert.equal(activeChildren.size, 0);
  await assert.rejects(runPromise);
});

test('coalesces simultaneous fetchQuota calls into a single CLI run and exposes Gemini-only localized windows', async () => {
  let runs = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const run = async () => {
    runs++;
    await gate;
    return { stdout: JSON.stringify(officialFixture), stderr: '' };
  };

  const p1 = fetchQuota('en', { find: () => 'C:\\agy.exe', run });
  const p2 = fetchQuota('ko', { find: () => 'C:\\agy.exe', run });
  release();
  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(runs, 1);
  assert.deepEqual(r1.windows.map(w => w.label), ['Gemini Weekly', 'Gemini 5-hour']);
  assert.deepEqual(r2.windows.map(w => w.label), ['Gemini 주간', 'Gemini 5시간']);

  // Subsequent call after settlement runs a fresh invocation
  const r3 = await fetchQuota('en', { find: () => 'C:\\agy.exe', run: async () => { runs++; return { stdout: JSON.stringify(officialFixture), stderr: '' }; } });
  assert.equal(runs, 2);
  assert.deepEqual(r3.windows.map(w => w.label), ['Gemini Weekly', 'Gemini 5-hour']);
});

test('third-party-only quota is not exposed as Gemini quota to the panel or tray', async () => {
  const fixture = structuredClone(officialFixture);
  fixture.command.data.groups.shift();
  const result = await fetchQuota('ko', {
    find: () => 'agy.exe',
    run: async () => ({ stdout: JSON.stringify(fixture) }),
  });
  assert.deepEqual(result.windows, []);
  assert.equal(result.error, i18n('ko').antigravityNoQuota);
});

test('maps CLI error modes to localized actionable status across en, ko, zh', async () => {
  for (const lang of ['en', 'ko', 'zh']) {
    const t = i18n(lang);
    assert.equal(mapCliError({ code: 'ENOENT' }, t).message, t.antigravityNotInstalled);
    assert.equal(mapCliError({ code: 'ETIMEDOUT', timedOut: true }, t).message, t.antigravityTimeout);
    assert.equal(mapCliError({ code: 1, stderr: 'unknown subcommand "usage"' }, t).message, t.antigravityUpdateCli);
    assert.equal(mapCliError({ code: 1, stderr: 'Not authenticated. Please sign in.' }, t).message, t.antigravityNotSignedIn);
    assert.equal(mapCliError({ code: 1, stderr: 'internal failure' }, t).message, t.antigravityUnavailable);
  }

  await assert.rejects(
    fetchQuota('ko', { find: () => null, coalesce: false }),
    { message: i18n('ko').antigravityNotInstalled },
  );
});

test('provider contract enforces on-demand official CLI only with no private RPC or credential reads', () => {
  assert.equal(provider.shared, true);
  assert.equal(provider.onDemand, true);
  assert.equal(provider.logout, undefined);
  assert.equal(typeof provider.cleanup, 'function');

  const source = fs.readFileSync(path.join(__dirname, 'antigravity.js'), 'utf8');
  for (const forbidden of [
    'LanguageServerService',
    'RetrieveUserQuotaSummary',
    'GetUserStatus',
    'GetCommandModelConfigs',
    'X-Codeium-Csrf-Token',
    'csrf_token',
    'Win32_Process',
    'netstat',
    'lsof',
    '/bin/ps',
    'language_server',
    'antigravity-cli',
    'app_storage.json',
    'dangerously-skip-permissions',
    '--settings',
  ]) {
    assert.equal(source.includes(forbidden), false, `antigravity.js must not reference ${forbidden}`);
  }
});
