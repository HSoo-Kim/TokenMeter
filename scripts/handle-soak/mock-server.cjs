'use strict';

// Local HTTP mock server for TokenMeter handle-leak soak harness.
// Runs in a separate process (ELECTRON_RUN_AS_NODE=1) so its sockets are not
// counted in the measured Electron main process.

const http = require('node:http');

const CODEX_USAGE_SEQ = [200, 200, 200, 200, 200, 200, 429, 500, 401];
const CLAUDE_USAGE_SEQ = [200, 200, 200, 429, 429, 500, 401];

const seqIndex = {
  codexUsage: 0,
  claudeUsage: 0,
  codexRefresh: 0,
  claudeRefresh: 0,
};

const stats = {
  total: 0,
  byEndpoint: {},
};

function recordStat(endpoint, status) {
  stats.total += 1;
  if (!stats.byEndpoint[endpoint]) stats.byEndpoint[endpoint] = {};
  const key = String(status);
  stats.byEndpoint[endpoint][key] = (stats.byEndpoint[endpoint][key] || 0) + 1;
}

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj), 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function makeJwt(ttlSec = 3600, sub = 'mock-codex-user') {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url({ alg: 'RS256', typ: 'JWT' });
  const payload = b64url({
    sub,
    email: `${sub}@example.test`,
    iat: now,
    exp: now + ttlSec,
  });
  return `${header}.${payload}.mock-signature`;
}

function sendJson(res, status, body, extraHeaders = {}) {
  const payload = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': String(payload.length),
    ...extraHeaders,
  });
  res.end(payload);
}

function handleRequest(req, res) {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  const pathname = url.pathname;

  // Drain any request body so HTTP keep-alive connections reuse cleanly.
  req.on('data', () => {});
  req.on('end', () => {
    if (pathname === '/__stats' && req.method === 'GET') {
      sendJson(res, 200, stats);
      return;
    }

    if (pathname === '/__shutdown' && req.method === 'POST') {
      sendJson(res, 200, { ok: true });
      setImmediate(() => {
        server.close(() => process.exit(0));
        setTimeout(() => process.exit(0), 1000).unref();
      });
      return;
    }

    const endpoint = pathname.replace(/^\//, '');

    if (pathname === '/chatgpt.com/backend-api/wham/usage' && req.method === 'GET') {
      const idx = seqIndex.codexUsage++;
      const status = CODEX_USAGE_SEQ[idx % CODEX_USAGE_SEQ.length];
      recordStat(endpoint, status);

      if (status === 429) {
        sendJson(res, 429, { error: 'rate_limited' }, { 'Retry-After': '1' });
        return;
      }
      if (status === 500) {
        sendJson(res, 500, { error: 'internal_server_error' });
        return;
      }
      if (status === 401) {
        sendJson(res, 401, { error: 'token_expired' });
        return;
      }

      const acctId = String(req.headers['chatgpt-account-id'] || 'codex-1');
      const nowSec = Math.floor(Date.now() / 1000);
      const pctPrimary = 20 + ((idx * 7) % 65);
      const pctSecondary = 15 + ((idx * 5) % 60);
      sendJson(res, 200, {
        email: `${acctId}@example.test`,
        plan_type: 'pro',
        rate_limit: {
          primary_window: {
            limit_window_seconds: 18000,
            used_percent: pctPrimary,
            reset_at: nowSec + 10800,
          },
          secondary_window: {
            limit_window_seconds: 604800,
            used_percent: pctSecondary,
            reset_at: nowSec + 345600,
          },
        },
      });
      return;
    }

    if (pathname === '/auth.openai.com/oauth/token' && req.method === 'POST') {
      const n = ++seqIndex.codexRefresh;
      recordStat(endpoint, 200);
      sendJson(res, 200, {
        access_token: makeJwt(3600, `codex-refreshed-${n}`),
        refresh_token: `mock-codex-refresh-${n}`,
        id_token: makeJwt(3600, `codex-refreshed-${n}`),
        token_type: 'Bearer',
        expires_in: 3600,
      });
      return;
    }

    if (pathname === '/api.anthropic.com/api/oauth/usage' && req.method === 'GET') {
      const idx = seqIndex.claudeUsage++;
      const status = CLAUDE_USAGE_SEQ[idx % CLAUDE_USAGE_SEQ.length];
      recordStat(endpoint, status);

      if (status === 429) {
        sendJson(res, 429, { error: { type: 'rate_limit_error', message: 'rate limited' } }, { 'Retry-After': '1' });
        return;
      }
      if (status === 500) {
        sendJson(res, 500, { error: { type: 'api_error', message: 'internal error' } });
        return;
      }
      if (status === 401) {
        sendJson(res, 401, { error: { type: 'authentication_error', message: 'token expired' } });
        return;
      }

      const nowMs = Date.now();
      const sessionPct = 25 + ((idx * 9) % 55);
      const weeklyPct = 10 + ((idx * 4) % 50);
      const opusPct = 30 + ((idx * 6) % 55);
      sendJson(res, 200, {
        limits: [
          {
            kind: 'session',
            percent: sessionPct,
            resets_at: new Date(nowMs + 3 * 3600 * 1000).toISOString(),
          },
          {
            kind: 'weekly_all',
            percent: weeklyPct,
            resets_at: new Date(nowMs + 4 * 86400 * 1000).toISOString(),
          },
          {
            kind: 'weekly_scoped',
            scope: { model: { display_name: 'Opus' } },
            percent: opusPct,
            resets_at: new Date(nowMs + 4 * 86400 * 1000).toISOString(),
          },
        ],
      });
      return;
    }

    if (pathname === '/api.anthropic.com/api/oauth/profile' && req.method === 'GET') {
      recordStat(endpoint, 200);
      sendJson(res, 200, {
        account: {
          email: 'claude-1@example.test',
          display_name: 'Claude Test',
        },
        organization: {
          name: 'Mock Org',
        },
      });
      return;
    }

    if (pathname === '/console.anthropic.com/v1/oauth/token' && req.method === 'POST') {
      const n = ++seqIndex.claudeRefresh;
      recordStat(endpoint, 200);
      sendJson(res, 200, {
        access_token: `mock-claude-access-${n}`,
        refresh_token: `mock-claude-refresh-${n}`,
        token_type: 'Bearer',
        expires_in: 3600,
      });
      return;
    }

    recordStat(endpoint || 'unknown', 404);
    sendJson(res, 404, { error: 'not_found', path: pathname });
  });
}

const server = http.createServer(handleRequest);
server.keepAliveTimeout = 60_000;

server.listen(0, '127.0.0.1', () => {
  const addr = server.address();
  process.stdout.write(JSON.stringify({ port: addr.port }) + '\n');
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}
