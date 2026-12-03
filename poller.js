// Per-account quota poller with on-demand gating, in-flight coalescing, and stale-reading preservation.
function createPoller({ providers, getAccounts, getLang, i18n, onUpdate = () => {}, now = () => Date.now() }) {
  const state = {};
  const notBefore = {};
  const inFlight = new Map();

  function prune() {
    const active = new Set(getAccounts().map(a => a.id));
    for (const id of Object.keys(state)) {
      if (!active.has(id)) delete state[id];
    }
    for (const id of Object.keys(notBefore)) {
      if (!active.has(id)) delete notBefore[id];
    }
  }

  function pollAccount(a, { force = false, onDemand = false } = {}) {
    const provider = providers[a.type];
    if (!provider) return Promise.resolve();
    if (provider.onDemand && !onDemand) return Promise.resolve();
    if (!force && notBefore[a.id] > now()) return Promise.resolve();

    const existing = inFlight.get(a.id);
    if (existing) return existing;

    const lang = getLang();
    if (provider.onDemand) {
      state[a.id] = { ...a, ...(state[a.id] || {}), loading: true };
      onUpdate();
    }

    const job = (async () => {
      try {
        const home = a.home ? providers.expand(a.home) : '';
        const result = await provider.fetch(home, lang);
        if (!getAccounts().some(x => x.id === a.id)) return;
        state[a.id] = { ...a, ...result, loading: false, soft: false, updatedAt: now() };
      } catch (error) {
        if (!getAccounts().some(x => x.id === a.id)) return;
        if (error?.retryAfter) notBefore[a.id] = now() + error.retryAfter * 1000;
        const prev = state[a.id] || {};
        const hasStale = Boolean(prev.loggedIn && Array.isArray(prev.windows) && prev.windows.length);
        state[a.id] = {
          ...a,
          ...prev,
          loggedIn: provider.onDemand ? hasStale : true,
          loading: false,
          soft: !!error?.retryAfter,
          error: error?.retryAfter ? i18n(lang).rateLimited(error.retryAfter) : error.message,
        };
      } finally {
        inFlight.delete(a.id);
        prune();
        onUpdate();
      }
    })();

    inFlight.set(a.id, job);
    return job;
  }

  async function poll(options = false) {
    const opts = typeof options === 'boolean' ? { force: options, onDemand: false } : (options || {});
    const accounts = getAccounts();
    await Promise.all(accounts.map(a => pollAccount(a, opts)));
    prune();
    onUpdate();
  }

  function clearAccount(id) {
    delete state[id];
    delete notBefore[id];
  }

  return { state, notBefore, inFlight, poll, pollAccount, prune, clearAccount };
}

module.exports = { createPoller };
