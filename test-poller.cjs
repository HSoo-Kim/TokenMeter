const test = require('node:test');
const assert = require('node:assert/strict');
const { createPoller } = require('./poller');
const i18n = require('./i18n');

function makeHarness({ accounts, providers, clock = () => 1_700_000_000_000 }) {
  let lang = 'en';
  const updates = [];
  const poller = createPoller({
    providers: { expand: p => p.replace(/^~/, '/home/fixture'), ...providers },
    getAccounts: () => accounts,
    getLang: () => lang,
    i18n,
    now: clock,
    onUpdate: () => updates.push(structuredClone(poller.state)),
  });
  return { poller, updates, setLang: l => { lang = l; } };
}

test('periodic and startup polls never invoke onDemand Antigravity provider while polling others', async () => {
  let agCalls = 0;
  let codexCalls = 0;
  const accounts = [
    { id: 'codex-1', type: 'codex', home: '~/.codex' },
    { id: 'antigravity-1', type: 'antigravity', home: '~/.gemini/antigravity' },
  ];
  const { poller } = makeHarness({
    accounts,
    providers: {
      codex: { fetch: async () => { codexCalls++; return { loggedIn: true, windows: [{ label: 'Weekly', usedPct: 20 }] }; } },
      antigravity: { onDemand: true, fetch: async () => { agCalls++; return { loggedIn: true, windows: [{ label: 'Gemini 5-hour', usedPct: 10 }] }; } },
    },
  });

  await poller.poll({ force: true, onDemand: false });
  await poller.poll({ force: false, onDemand: false });
  await poller.poll(false);
  assert.equal(codexCalls, 3);
  assert.equal(agCalls, 0);
  assert.equal(poller.state['antigravity-1'], undefined);

  await poller.poll({ force: true, onDemand: true });
  assert.equal(agCalls, 1);
  assert.equal(poller.state['antigravity-1'].loggedIn, true);
  assert.equal(poller.state['antigravity-1'].windows[0].usedPct, 10);
});

test('panel-open onDemand refresh starts even while background poll is in flight and coalesces duplicates', async () => {
  let codexCalls = 0;
  let agCalls = 0;
  let releaseCodex;
  let releaseAg;
  const codexGate = new Promise(resolve => { releaseCodex = resolve; });
  const agGate = new Promise(resolve => { releaseAg = resolve; });

  const accounts = [
    { id: 'codex-1', type: 'codex', home: '~/.codex' },
    { id: 'antigravity-1', type: 'antigravity' },
  ];
  const { poller } = makeHarness({
    accounts,
    providers: {
      codex: { fetch: async () => { codexCalls++; await codexGate; return { loggedIn: true, windows: [] }; } },
      antigravity: { onDemand: true, fetch: async () => { agCalls++; await agGate; return { loggedIn: true, windows: [{ label: 'Gemini Weekly', usedPct: 7 }] }; } },
    },
  });

  const bgPoll = poller.poll({ force: false, onDemand: false });
  assert.equal(codexCalls, 1);
  assert.equal(agCalls, 0);

  // User opens panel by hotkey and immediately clicks refresh while background codex poll is still running
  const open1 = poller.poll({ force: true, onDemand: true });
  const open2 = poller.poll({ force: true, onDemand: true });
  assert.equal(codexCalls, 1, 'in-flight codex poll is coalesced');
  assert.equal(agCalls, 1, 'simultaneous on-demand refreshes coalesce to one CLI launch');
  assert.equal(poller.state['antigravity-1'].loading, true);

  releaseCodex();
  releaseAg();
  await Promise.all([bgPoll, open1, open2]);
  assert.equal(poller.state['antigravity-1'].loading, false);
  assert.equal(poller.state['antigravity-1'].windows[0].usedPct, 7);
});

test('failure preserves stale Antigravity reading and original timestamp while attaching actionable error', async () => {
  let tNow = 1_700_000_100_000;
  let fail = false;
  const accounts = [{ id: 'antigravity-1', type: 'antigravity' }];
  const { poller } = makeHarness({
    accounts,
    clock: () => tNow,
    providers: {
      antigravity: {
        onDemand: true,
        fetch: async () => {
          if (fail) throw new Error(i18n('en').antigravityTimeout);
          return {
            loggedIn: true,
            name: 'dev@example.test',
            plan: 'Pro',
            windows: [{ label: 'Gemini 5-hour', usedPct: 12, resetsAt: 1_700_010_000_000 }],
          };
        },
      },
    },
  });

  await poller.poll({ force: true, onDemand: true });
  assert.equal(poller.state['antigravity-1'].updatedAt, 1_700_000_100_000);
  assert.equal(poller.state['antigravity-1'].error, undefined);

  // Advance clock and fail refresh
  tNow = 1_700_000_999_000;
  fail = true;
  await poller.poll({ force: true, onDemand: true });
  assert.equal(poller.state['antigravity-1'].loggedIn, true);
  assert.equal(poller.state['antigravity-1'].loading, false);
  assert.equal(poller.state['antigravity-1'].name, 'dev@example.test');
  assert.equal(poller.state['antigravity-1'].plan, 'Pro');
  assert.equal(poller.state['antigravity-1'].updatedAt, 1_700_000_100_000, 'stale timestamp must be preserved');
  assert.deepEqual(poller.state['antigravity-1'].windows, [{ label: 'Gemini 5-hour', usedPct: 12, resetsAt: 1_700_010_000_000 }]);
  assert.equal(poller.state['antigravity-1'].error, i18n('en').antigravityTimeout);

  // Recovery clears error and updates timestamp
  tNow = 1_700_001_500_000;
  fail = false;
  await poller.poll({ force: true, onDemand: true });
  assert.equal(poller.state['antigravity-1'].error, undefined);
  assert.equal(poller.state['antigravity-1'].updatedAt, 1_700_001_500_000);
});

test('initial onDemand failure with no prior reading stays logged out with no fabricated timestamp', async () => {
  const accounts = [{ id: 'antigravity-1', type: 'antigravity' }];
  const { poller } = makeHarness({
    accounts,
    providers: {
      antigravity: {
        onDemand: true,
        fetch: async () => { throw new Error(i18n('ko').antigravityNotInstalled); },
      },
    },
  });

  await poller.poll({ force: true, onDemand: true });
  assert.equal(poller.state['antigravity-1'].loggedIn, false);
  assert.equal(poller.state['antigravity-1'].loading, false);
  assert.equal(poller.state['antigravity-1'].updatedAt, undefined);
  assert.equal(poller.state['antigravity-1'].error, i18n('ko').antigravityNotInstalled);
});

test('supports old config entries, unknown provider types, removed cards, and rate-limit backoff', async () => {
  let tNow = 1_700_000_000_000;
  let codexCalls = 0;
  const accounts = [
    { id: 'codex-1', type: 'codex', home: '~/.codex' },
    { id: 'legacy-unknown', type: 'removed-provider', home: '~/.old' },
    { id: 'antigravity-1', type: 'antigravity' },
  ];
  const { poller } = makeHarness({
    accounts,
    clock: () => tNow,
    providers: {
      codex: {
        fetch: async () => {
          codexCalls++;
          throw Object.assign(new Error('rate limited'), { retryAfter: 30 });
        },
      },
      antigravity: {
        onDemand: true,
        fetch: async () => ({ loggedIn: true, windows: [{ label: 'Gemini Weekly', usedPct: 10 }] }),
      },
    },
  });

  await poller.poll({ force: false, onDemand: true });
  assert.equal(codexCalls, 1);
  assert.equal(poller.state['codex-1'].soft, true);
  assert.equal(poller.state['codex-1'].error, i18n('en').rateLimited(30));

  // Respects backoff when not forced
  tNow += 10_000;
  await poller.poll({ force: false, onDemand: false });
  assert.equal(codexCalls, 1);

  // Removing Antigravity prunes state and never auto-readds it
  accounts.splice(2, 1);
  poller.clearAccount('antigravity-1');
  await poller.poll({ force: true, onDemand: true });
  assert.equal(poller.state['antigravity-1'], undefined);
  assert.equal(accounts.some(a => a.type === 'antigravity'), false);
});
