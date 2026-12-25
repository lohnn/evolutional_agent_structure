import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fetchBudgets, sanitizeBudgets, sanitizeErrorForLog } from '../budgets.js';

// A live-shaped budgets payload (trimmed, matching the real /v1/seats/budgets
// response shape observed 2026-12-25: daily/weekly/monthly + per-model maps).
function sampleBudgets(over = {}) {
  const daily = { usedPercent: 14, resetInSeconds: 86089, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 15 } };
  const weekly = { usedPercent: 37, resetInSeconds: 427302, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 61 } };
  const monthly = { usedPercent: 44, resetInSeconds: 1394536, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 23 } };
  return {
    modelLimits: {},
    seats: [{
      dailyResets: { limit: 5, remaining: 4, resetInSeconds: 427302, used: 1 },
      seatId: 50,
      periods: { daily, weekly, monthly },
      tier: 'berget_code',
      shadowMode: false,
      ...over,
    }],
  };
}

test('sanitizeBudgets maps the live budgets shape', () => {
  const s = sanitizeBudgets(sampleBudgets());
  assert.equal(s.seatId, 50);
  assert.equal(s.tier, 'berget_code');
  assert.equal(s.windows.daily.usedPercent, 14);
  assert.equal(s.windows.weekly.resetInSeconds, 427302);
  assert.equal(s.windows.monthly.usedPercent, 44);
  assert.equal(s.dailyResets.remaining, 4);
  assert.equal(s.modelLimits, null);
});

test('sanitizeBudgets returns null on bad payloads', () => {
  assert.equal(sanitizeBudgets(null), null);
  assert.equal(sanitizeBudgets({ seats: [] }), null);
  assert.equal(sanitizeBudgets({ seats: [{}] }), null);
});

test('sanitizeErrorForLog strips bearer tokens and JWTs', () => {
  const out = sanitizeErrorForLog('Authorization: Bearer abc.def-ghi eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig');
  assert.equal(out.includes('abc.def-ghi'), false);
  assert.equal(out.includes('eyJhbGciOiJIUzI1NiJ9'), false);
});

async function withServer(handler, fn) {
  const srv = http.createServer(handler);
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((r) => srv.close(r));
  }
}

test('fetchBudgets: 200 -> sanitized windows; token never appears in the result', async () => {
  const TOKEN = 'secret-token-value-that-must-not-leak';
  let seenAuth = null;
  await withServer((req, res) => {
    seenAuth = req.headers.authorization;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(sampleBudgets()));
  }, async (base) => {
    const r = await fetchBudgets({ tokenProvider: async () => TOKEN, apiBase: base });
    assert.equal(r.ok, true);
    assert.equal(seenAuth, `Bearer ${TOKEN}`);
    assert.equal(JSON.stringify(r).includes(TOKEN), false);
    assert.equal(r.windows.daily.resetInSeconds, 86089);
  });
});

test('fetchBudgets: 401/403 auth, 404 not-found, 429 rate-limit with retry-after, 500 http-500', async () => {
  const cases = [
    [401, {}, 'auth'],
    [403, {}, 'auth'],
    [404, {}, 'not-found'],
    [429, { 'retry-after': '120' }, 'rate-limit'],
    [500, {}, 'http-500'],
  ];
  for (const [status, headers, expected] of cases) {
    await withServer((req, res) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify({ error: 'x' }));
    }, async (base) => {
      const r = await fetchBudgets({ tokenProvider: async () => 'token-long-enough-value-12345', apiBase: base });
      assert.equal(r.ok, false);
      assert.equal(r.errorCategory, expected, `status ${status}`);
      if (status === 429) assert.equal(r.retryAfterMs, 120_000);
    });
  }
});

test('fetchBudgets: no token -> no-token, a throwing tokenProvider -> token-error (never leaks)', async () => {
  const r1 = await fetchBudgets({ tokenProvider: async () => null });
  assert.deepEqual(r1, { ok: false, errorCategory: 'no-token' });
  const r2 = await fetchBudgets({ tokenProvider: async () => { throw new Error('Bearer secret-token'); } });
  assert.deepEqual(r2, { ok: false, errorCategory: 'token-error' });
});

test('fetchBudgets: network failure and bad JSON are classified, not thrown', async () => {
  // Closed port -> network
  const closed = await fetchBudgets({ tokenProvider: async () => 'token-long-enough-value-12345', apiBase: 'http://127.0.0.1:1', timeoutMs: 1500 });
  assert.equal(closed.errorCategory, 'network');
  await withServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{not json');
  }, async (base) => {
    const r = await fetchBudgets({ tokenProvider: async () => 'token-long-enough-value-12345', apiBase: base });
    assert.equal(r.errorCategory, 'bad-payload');
  });
});
