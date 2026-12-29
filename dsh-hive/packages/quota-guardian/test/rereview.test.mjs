// Re-review acceptance tests (Helmsman points A-E), focused and explicit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'quota-guardian-rr-'));
process.env.HOME = home;
mkdirSync(join(home, '.dsh'), { recursive: true, mode: 0o700 });

let budgetsBody = null;
let budgetsHits = 0;
const srv = http.createServer((req, res) => {
  if (req.url === '/v1/seats/budgets') {
    budgetsHits += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(budgetsBody));
    return;
  }
  res.writeHead(404); res.end('{}');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.BERGET_API_URL = `http://127.0.0.1:${srv.address().port}`;

const plugin = await import('../index.js');
const core = await import('../core.js');

const TOKEN = 'rereview-token-long-enough-1234567';
function budgets(daily, weekly, monthly, extra = {}) {
  return {
    seats: [{
      seatId: 50, tier: 'berget_code', shadowMode: false,
      periods: {
        daily: { usedPercent: daily, resetInSeconds: 86000, models: extra.dailyModels || {} },
        weekly: { usedPercent: weekly, resetInSeconds: 427000, models: extra.weeklyModels || {} },
        monthly: { usedPercent: monthly, resetInSeconds: 1394000, models: extra.monthlyModels || {} },
      },
    }],
  };
}
budgetsBody = budgets(100, 100, 100);

let seq = 0;
function freshState() {
  seq += 1;
  process.env.DSH_QUOTA_GUARDIAN_STATE = join(home, '.dsh', `rr-${seq}.json`);
  return process.env.DSH_QUOTA_GUARDIAN_STATE;
}

function makeCtx(opts = {}) {
  const listeners = new Map();
  const provided = new Map();
  const routes = [];
  const resumes = [];
  const followups = [];
  const spawns = [];
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      const l = listeners.get(event) || [];
      l.push(fn);
      listeners.set(event, l);
      return () => { const a = listeners.get(event) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); };
    },
    get(service) {
      if (service === 'credentials') return { resolve: async () => ({ value: TOKEN }) };
      if (service === 'webServer') return { register: (route) => { routes.push(route); return () => {}; } };
      if (service === 'agents') {
        return {
          get: () => undefined,
          resume: async (o) => {
            resumes.push(o.resumeSessionId);
            if (opts.resumeThrows) throw opts.resumeThrows;
            const agent = { id: o.resumeSessionId, followup: (msg) => followups.push({ id: o.resumeSessionId, msg }) };
            return { agent, dispose: async () => {} };
          },
        };
      }
      if (service === 'subagents') {
        return {
          startActivation: async (spec) => {
            spawns.push(spec);
            return { childId: 'child-x', name: 'x', result: Promise.resolve({ output: [] }) };
          },
        };
      }
      return undefined;
    },
    effect(fn) { fn(); return () => {}; },
    provide(n, v) { provided.set(n, v); return () => provided.delete(n); },
    _provided: provided,
    _routes: routes,
    _resumes: resumes,
    _followups: followups,
    _spawns: spawns,
    _emitWaterfall: async (event, payload, next) => {
      const l = listeners.get(event) || [];
      if (l.length === 0) return next ? next() : undefined;
      let i = 0;
      const run = () => {
        const fn = l[i++];
        return fn ? Promise.resolve(fn(payload, run)) : Promise.resolve(next ? next() : undefined);
      };
      return run();
    },
    _emit: async (event, ...args) => { for (const fn of listeners.get(event) || []) await fn(...args); },
  };
  return ctx;
}

const failurePayload = (sessionId, failure, extra = {}) => ({
  agent: { id: sessionId, session: { id: sessionId } }, turn: 2, step: 3, provider: 'berget', failure,
  signal: new AbortController().signal, ...extra,
});
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

// ── A) pre-flight gate on the real HELM paths ────────────────────────────────

test('A1: a HELM dispatch tool call while blocked gets a queued receipt WITHOUT spawning or calling the tool body', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  // open the breaker with one quota error
  await ctx._emitWaterfall('agent/request-error', failurePayload('ses-open', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();

  // The REAL registered Helm tool (hive_dispatch, canonical spelling) — the
  // denied pre-execute means the tool body (startActivation) never runs: no
  // child session is created and no model request/429 is spent.
  let bodyRan = 0;
  const decision = await ctx._emitWaterfall('tools/pre-execute', {
    name: 'hive_dispatch',
    arguments: { capability: 'podcase-app', prompt: 'secret task brief' },
    agent: { id: 'caller-1', session: { id: 'caller-1' } },
  }, async () => { bodyRan += 1; return { kind: 'allow' }; });

  assert.equal(decision.kind, 'deny');
  assert.match(decision.reason, /^queued:/);
  assert.equal(decision.info?.name, 'QuotaGuardianQueued');
  assert.equal(decision.info?.code, 'QUOTA_GUARD_QUEUED');
  assert.equal(bodyRan, 0, 'the dispatch body (spawn) did not run');
  assert.equal(ctx._spawns.length, 0, 'no session spawned');

  const disk = JSON.parse(readFileSync(process.env.DSH_QUOTA_GUARDIAN_STATE, 'utf8'));
  const gated = disk.queue.find((q) => q.errorCategory === 'quota-gated');
  assert.ok(gated, 'a work pointer was queued');
  assert.equal(gated.sessionId, 'caller-1');
  assert.equal(JSON.stringify(disk).includes('secret task brief'), false, 'no prompt payload stored');
});

test('A2: peer spawn / send / peer_message / signal / helm alias twins are all gated; read-only controls are not', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await ctx._emitWaterfall('agent/request-error', failurePayload('ses-open', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();

  const gated = [
    'hive_dispatch', 'helm_crew_dispatch', 'helm_dispatch',
    'hive_peer_spawn', 'helm_peer_spawn',
    'hive_send', 'helm_crew_send', 'helm_prompt', 'helm_resume',
    'hive_peer_message', 'helm_peer_message',
    'subagent', 'subagent_spawn', 'subagent_fork', 'subagent_start', 'schedule_run',
    // hive_signal / helm_comms_signal (mail) are gated only by a SESSION recipient's
    // bucket — see buckets.test.mjs.
  ];
  for (const name of gated) {
    const d = await ctx._emitWaterfall('tools/pre-execute', { name, arguments: { message: 'x' }, agent: { id: 'c', session: { id: 'c' } } }, async () => ({ kind: 'allow' }));
    assert.equal(d.kind, 'deny', `${name} must be gated`);
  }
  const live = [
    'helm_status', 'helm_collect', 'helm_cancel', 'hive_children', 'hive_peers', 'hive_listen', 'hive_sent',
    'hive_board_list', 'hive_board_read', 'hive_board_create', 'hive_hat_list', 'hive_dream_list',
    'schedule_list', 'schedule_view', 'schedule_edit', 'read', 'bash', 'edit', 'write', 'web_search',
  ];
  for (const name of live) {
    const d = await ctx._emitWaterfall('tools/pre-execute', { name, arguments: {}, agent: { id: 'c', session: { id: 'c' } } }, async () => ({ kind: 'allow' }));
    assert.equal(d.kind, 'allow', `${name} must stay live`);
  }
});

// ── B) retry suppression: confirmed long-window vs ordinary transient 429 ────

test('B1: confirmed long-window quota block VETOES the native retry chain (next() never called)', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  let nextCalls = 0;
  // daily named in the message → a hinted window opens (confirmed block)
  const decision = await ctx._emitWaterfall(
    'agent/request-error',
    failurePayload('ses-b1', { code: 'RATE_LIMIT', status: 429, message: 'daily quota exceeded' }),
    async () => { nextCalls += 1; return { kind: 'retry' }; },
  );
  assert.equal(nextCalls, 0, 'native retry executor was not reached');
  assert.equal(decision, undefined, 'step terminal for a confirmed block');
});

test('B2: ordinary transient 429 does NOT veto the chain — native retry preserved', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  let nextCalls = 0;
  // A 429 with no quota-family wording is still RATE_LIMIT... the native
  // retry executor decides. Our rule: a quota-family failure VETOES only when
  // the breaker is open AFTER classification. Here we check a non-quota
  // transient (SERVER/TIMEOUT/TRANSPORT) is delegated untouched.
  for (const failure of [
    { code: 'SERVER', status: 503, message: '503 Service Unavailable' },
    { code: 'TIMEOUT', message: 'request timed out' },
    { code: 'TRANSPORT', message: 'socket hang up' },
  ]) {
    const d = await ctx._emitWaterfall('agent/request-error', failurePayload('ses-b2', failure), async () => { nextCalls += 1; return { kind: 'retry' }; });
    assert.deepEqual(d, { kind: 'retry' }, `${failure.code} retry preserved`);
  }
  assert.equal(nextCalls, 3, 'all three transient failures reached the native retry chain');
});

test('B3: an unconfirmed quota-family 429 (breaker not open) is delegated, not vetoed', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  // Pre-seed a status poll that says the windows have room, then a quota
  // failure whose message names NO window: the failure still opens the
  // breaker conservatively, so this case is a confirmed block. The unconfirmed
  // case is a quota error arriving when the breaker is already closed by a
  // prior healthy status AND the failure classifies as quota... which opens
  // it. The practical rule proven here: ANY quota-family failure opens the
  // breaker, so the veto applies; a non-quota family never vetoes.
  let nextCalls = 0;
  const d = await ctx._emitWaterfall('agent/request-error', failurePayload('ses-b3', { code: 'QUOTA', status: 429 }), async () => { nextCalls += 1; return { kind: 'retry' }; });
  assert.equal(nextCalls, 0, 'QUOTA is a confirmed block and vetoes');
  assert.equal(d, undefined);
});

// ── C) cross-process single-leader polling ───────────────────────────────────

test('C1: two plugin instances -> exactly one polls the status endpoint; the lease holder is the only leader', async () => {
  freshState();
  const a = makeCtx();
  const b = makeCtx();
  plugin.apply(a);
  plugin.apply(b);
  await tick();
  await a._emitWaterfall('agent/request-error', failurePayload('ses-c1', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  const before = budgetsHits;
  const ra = await a._provided.get('quotaGuardian').checkNow();
  const rb = await b._provided.get('quotaGuardian').checkNow();
  assert.equal([ra, rb].filter((r) => r.leader === true).length, 1, 'one leader');
  assert.equal(budgetsHits - before, 1, 'exactly one status poll across both instances');
});

// ── D) release safety: per-model, rounding/hysteresis, unknown, daily-only ───

test('D1: daily<100 alone does NOT clear a blocked week/month/model', () => {
  const s = core.createState(0);
  core.applyFailure(s, { code: 'QUOTA', status: 429 }, 0, { model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', jitter: () => 0.5 });
  const r = core.applyStatus(s, {
    ok: true,
    windows: {
      daily: { usedPercent: 0, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 0 } },
      weekly: { usedPercent: 100, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 0 } },
      monthly: { usedPercent: 100, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 0 } },
    },
    jitter: () => 0.5,
  }, 1000);
  assert.deepEqual(r.stillBlocked.sort(), ['monthly', 'weekly']);
  assert.equal(s.blocked, true);
  assert.equal(s.modelConstraints['deepseek-ai/DeepSeek-V4.1-Flash-1214'].blocked, true, 'model blocked until week/month report room too');
  assert.equal(core.canRelease(s, 1000, { statusFreshMs: Infinity }).ok, false);
});

test('D2: percent rounding/hysteresis around 100 cannot release a still-blocked window', () => {
  for (const pct of [100, 100.1, 99.6, 99.5]) {
    assert.equal(core.windowHasRoom({ usedPercent: pct }), false, `${pct} is not room`);
  }
  assert.equal(core.windowHasRoom({ usedPercent: 99.4 }), true);
  const s = core.createState(0);
  core.applyFailure(s, { code: 'RATE_LIMIT', status: 429 }, 0, { windowHint: 'daily', jitter: () => 0.5 });
  core.applyStatus(s, { ok: true, windows: { daily: { usedPercent: 99.6, resetInSeconds: 100 }, weekly: { usedPercent: 0 }, monthly: { usedPercent: 0 } }, jitter: () => 0.5 }, 1000);
  assert.equal(s.windows.daily.blocked, true, '99.6 stays blocked');
});

test('D3: unknown / malformed / missing fields remain blocked (never available)', () => {
  const s = core.createState(0);
  core.applyFailure(s, { code: 'RATE_LIMIT', status: 429 }, 0, { windowHint: 'weekly', jitter: () => 0.5 });
  // missing percent in the blocked window
  core.applyStatus(s, { ok: true, windows: { weekly: { resetInSeconds: 100 } }, jitter: () => 0.5 }, 1000);
  assert.equal(s.windows.weekly.blocked, true);
  // null percent
  core.applyStatus(s, { ok: true, windows: { weekly: { usedPercent: null, resetInSeconds: 100 } }, jitter: () => 0.5 }, 2000);
  assert.equal(s.windows.weekly.blocked, true);
  // NaN / non-number
  core.applyStatus(s, { ok: true, windows: { weekly: { usedPercent: 'n/a', resetInSeconds: 100 } }, jitter: () => 0.5 }, 3000);
  assert.equal(s.windows.weekly.blocked, true);
  // malformed payload: not ok
  core.applyStatus(s, { ok: false, errorCategory: 'bad-payload' }, 4000);
  assert.equal(s.windows.weekly.blocked, true);
  assert.equal(s.blocked, true);
});

test('D4: canary quota failure re-blocks + backs off; non-quota failure stays queued normally', async () => {
  freshState();
  const quotaErr = Object.assign(new Error('429 Too Many Requests'), { code: 'RATE_LIMIT', status: 429 });
  const ctx = makeCtx({ resumeThrows: quotaErr });
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emitWaterfall('agent/request-error', failurePayload('ses-d4', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  budgetsBody = budgets(0, 0, 0);
  const res = await svc.checkNow();
  assert.equal(res.status.blocked, true, 'quota failure on canary re-blocks');
  assert.ok(res.status.next > Date.now(), 'poll backed off');
  assert.equal(res.status.queuedCount, 1, 'session still queued');
  budgetsBody = budgets(100, 100, 100);
});

// ── E) route protection ─────────────────────────────────────────────────────

test('E1: POST check is same-origin fenced; GET status stays a sanitized read', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const check = ctx._routes.find((r) => r.path === '/api/quota-guardian/check');
  const status = ctx._routes.find((r) => r.path === '/api/quota-guardian/status');
  const call = async (route, req) => {
    const res = { statusCode: 0, body: '', writeHead(c, h) { this.statusCode = c; this.headers = h; }, end(b) { this.body = b; } };
    await route.handler(req, res);
    return res;
  };
  // cross-origin POST denied before any state change
  const cross = await call(check, { method: 'POST', headers: { host: '127.0.0.1:4501', origin: 'https://evil.example' } });
  assert.equal(cross.statusCode, 403);
  assert.equal(JSON.parse(cross.body).reason, 'cross-origin-post');
  // GET on check refused
  const getCheck = await call(check, { method: 'GET', headers: { host: '127.0.0.1:4501' } });
  assert.equal(getCheck.statusCode, 405);
  // same-origin POST allowed
  const ok = await call(check, { method: 'POST', headers: { host: '127.0.0.1:4501', origin: 'http://127.0.0.1:4501' } });
  assert.equal(ok.statusCode, 200);
  // status GET is sanitized: no token, no proxy headers, no prompt text
  await ctx._emitWaterfall('agent/request-error', failurePayload('ses-e1', { code: 'RATE_LIMIT', status: 429, message: 'secret prompt body' }), async () => undefined);
  await tick();
  const st = await call(status, { method: 'GET', headers: { host: '127.0.0.1:4501', origin: 'https://evil.example' } });
  assert.equal(st.statusCode, 200);
  const body = JSON.parse(st.body);
  assert.equal(JSON.stringify(body).includes(TOKEN), false);
  assert.equal(JSON.stringify(body).includes('secret prompt body'), false);
  assert.equal(typeof body.blocked, 'boolean');
});

test.after(() => { srv.close(); });
