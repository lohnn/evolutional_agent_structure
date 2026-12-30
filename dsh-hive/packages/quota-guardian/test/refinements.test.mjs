// Refinement tests requested by the Helmsman (WI-135 acceptance refinements):
// 1) pre-flight gate queues automated work without spending a 429 per session
//    + quota retry suppression while blocked (non-quota retry untouched)
// 2) single-leader polling across processes (lease)
// 3) budgets adapter isolation: fail conservative, unknown != available,
//    percent rounding around 100, per-model constraint, daily reset alone must
//    not release a still-blocked week/month
// 4) canary = first existing queued session; resume text tells it to inspect
//    saved state; canary quota failure re-blocks, other failure is normal
// 5) queue metadata (session/turn/step/work ref/idempotency key, no prompt)
//    + same-origin protection on the state-changing route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'quota-guardian-refinements-'));
process.env.HOME = home;
mkdirSync(join(home, '.dsh'), { recursive: true, mode: 0o700 });

let budgetsBody = null;
let budgetsStatus = 200;
let budgetsHits = 0;
const srv = http.createServer((req, res) => {
  if (req.url === '/v1/seats/budgets') {
    budgetsHits += 1;
    res.writeHead(budgetsStatus, { 'content-type': 'application/json' });
    res.end(JSON.stringify(budgetsBody));
    return;
  }
  res.writeHead(404); res.end('{}');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.BERGET_API_URL = `http://127.0.0.1:${srv.address().port}`;

const plugin = await import('../index.js');
const core = await import('../core.js');

const TOKEN = 'refinement-token-long-enough-1234567';
function budgets(daily, weekly, monthly, extra = {}) {
  return {
    modelLimits: extra.modelLimits || {},
    seats: [{
      seatId: 50, tier: 'berget_code', shadowMode: false,
      periods: {
        daily: { usedPercent: daily, resetInSeconds: extra.dailyReset ?? 86000, models: extra.dailyModels || {} },
        weekly: { usedPercent: weekly, resetInSeconds: extra.weeklyReset ?? 427000, models: extra.weeklyModels || {} },
        monthly: { usedPercent: monthly, resetInSeconds: extra.monthlyReset ?? 1394000, models: extra.monthlyModels || {} },
      },
    }],
  };
}
budgetsBody = budgets(100, 100, 100);

let seq = 0;
function freshState() {
  seq += 1;
  process.env.DSH_QUOTA_GUARDIAN_STATE = join(home, '.dsh', `refinement-${seq}.json`);
  return process.env.DSH_QUOTA_GUARDIAN_STATE;
}

function makeCtx(opts = {}) {
  const listeners = new Map();
  const provided = new Map();
  const routes = [];
  const resumes = [];
  const followups = [];
  const toolDecisions = [];
  let liveAgents = new Map(opts.live || []);
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      const l = listeners.get(event) || [];
      l.push(fn);
      listeners.set(event, l);
      return () => { const a = listeners.get(event) || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); };
    },
    get(service) {
      if (service === 'credentials') return { resolve: async () => (opts.noToken ? null : { value: TOKEN }) };
      if (service === 'webServer') return { register: (route) => { routes.push(route); return () => {}; } };
      if (service === 'agents') {
        return {
          get: (id) => liveAgents.get(id),
          resume: async (o) => {
            resumes.push(o.resumeSessionId);
            if (opts.resumeThrows) throw opts.resumeThrows;
            const agent = { id: o.resumeSessionId, followup: (msg) => followups.push({ id: o.resumeSessionId, msg, via: 'resume' }) };
            liveAgents.set(o.resumeSessionId, agent);
            return { agent, dispose: async () => {} };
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
    _listeners: listeners,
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

const payload = (sessionId, failure, extra = {}) => ({
  agent: { id: sessionId, session: { id: sessionId } }, turn: 2, step: 3, provider: 'berget', failure,
  signal: new AbortController().signal, ...extra,
});

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

// ── 1) pre-flight gate ───────────────────────────────────────────────────────

test('1a: tools/pre-execute gate denies automated dispatch while blocked and returns a QUEUED receipt', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emitWaterfall('agent/request-error', payload('ses-gate', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  assert.equal((await svc.status()).blocked, true);

  // Real registered names (both spellings) that start/continue automated work:
  // hive_dispatch/helm_crew_dispatch, hive_peer_spawn/helm_peer_spawn,
  // hive_send/helm_crew_send, hive_peer_message/helm_peer_message, hive_signal,
  // helm_dispatch, helm_prompt, helm_resume, subagent, schedule_run.
  for (const name of [
    'helm_dispatch', 'hive_dispatch', 'helm_crew_dispatch',
    'hive_peer_spawn', 'helm_peer_spawn',
    'hive_send', 'helm_crew_send', 'helm_prompt', 'helm_resume',
    'hive_peer_message', 'helm_peer_message',
    'subagent', 'subagent_spawn', 'schedule_run',
    // hive_signal / helm_comms_signal (mail) are gated only by a SESSION recipient's
    // bucket — see buckets.test.mjs.
  ]) {
    let nextCalled = 0;
    const decision = await ctx._emitWaterfall('tools/pre-execute', {
      name, arguments: { intent: 'do a thing', prompt: 'secret prompt body', taskBrief: 'secret' }, agent: { id: 'caller-1', session: { id: 'caller-1' } },
    }, async () => { nextCalled += 1; return { kind: 'allow' }; });
    assert.equal(decision.kind, 'deny', `${name} is gated`);
    assert.match(decision.reason, /^queued:/, `${name} returns a queued receipt`);
    assert.equal(decision.info?.code, 'QUOTA_GUARD_QUEUED');
    assert.equal(nextCalled, 0, `${name} body must not run (no spawn, no 429)`);
  }

  const st = await svc.status();
  assert.ok(st.queuedCount >= 15, 'gated work queued as pointers beside the model-failure session');
  const disk = JSON.parse(readFileSync(process.env.DSH_QUOTA_GUARDIAN_STATE, 'utf8'));
  assert.equal(JSON.stringify(disk).includes('secret'), false, 'no prompt payload in queue state');

  // User controls / memory / board / inspection stay live.
  for (const name of ['helm_status', 'helm_collect', 'helm_cancel', 'hive_children', 'hive_peers', 'hive_listen',
    'board_create', 'read', 'bash', 'schedule_list', 'schedule_view', 'schedule_edit', 'hive_hat_list', 'hive_dream_list']) {
    const d = await ctx._emitWaterfall('tools/pre-execute', { name, arguments: {}, agent: { id: 'caller-1', session: { id: 'caller-1' } } }, async () => ({ kind: 'allow' }));
    assert.equal(d.kind, 'allow', `${name} is not gated`);
  }
});

test('1b: quota retry is suppressed while blocked; non-quota retry is preserved', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  // non-quota: next() retry decision passes through unchanged
  const nonQuota = await ctx._emitWaterfall('agent/request-error', payload('ses-nq', { code: 'SERVER', status: 503 }), async () => ({ kind: 'retry' }));
  assert.deepEqual(nonQuota, { kind: 'retry' });
  // quota: downstream retry is swallowed once the breaker is open
  const quota = await ctx._emitWaterfall('agent/request-error', payload('ses-q', { code: 'RATE_LIMIT', status: 429 }), async () => ({ kind: 'retry' }));
  assert.equal(quota, undefined);
});

test('1c: gate does not deny when the breaker is closed', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const d = await ctx._emitWaterfall('tools/pre-execute', { name: 'helm_dispatch', arguments: { intent: 'x' }, agent: { id: 'c', session: { id: 'c' } } }, async () => ({ kind: 'allow' }));
  assert.equal(d.kind, 'allow');
});

// ── 2) single-leader polling lease ───────────────────────────────────────────

test('2a: only one instance holds the polling lease; a second does not poll', async () => {
  freshState();
  const a = makeCtx();
  const b = makeCtx();
  plugin.apply(a);
  plugin.apply(b);
  await tick();
  await a._emitWaterfall('agent/request-error', payload('ses-l1', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  const before = budgetsHits;
  // Both check now: only the lease holder may hit the endpoint.
  const ra = await a._provided.get('quotaGuardian').checkNow();
  const rb = await b._provided.get('quotaGuardian').checkNow();
  const leaders = [ra, rb].filter((r) => r.leader === true).length;
  assert.equal(leaders, 1, `exactly one leader (a=${ra.leader}, b=${rb.leader})`);
  assert.equal(budgetsHits - before, 1, 'one status poll across both processes');
  const nonLeader = ra.leader ? rb : ra;
  assert.equal(nonLeader.leader, false);
});
// Lease takeover after expiry is covered at the core level in 2b (deterministic).

test('2b: expired lease is taken over; live lease is respected', () => {
  const s = core.createState(0);
  const first = core.acquireLeader(s, 'proc-a', 1000, 60_000);
  assert.equal(first.leader, true);
  assert.equal(core.acquireLeader(s, 'proc-b', 2000, 60_000).leader, false);
  assert.equal(core.isLeader(s, 'proc-a', 2000), true);
  // after expiry proc-b takes over
  const takeover = core.acquireLeader(s, 'proc-b', 61_001, 60_000);
  assert.equal(takeover.leader, true);
  assert.equal(takeover.reason, 'lease-expired');
  assert.equal(core.isLeader(s, 'proc-a', 61_001), false);
  assert.equal(core.releaseLeader(s, 'proc-b', 61_002), true);
  assert.equal(s.leader, null);
});

// ── 3) budgets adapter isolation + strict availability ───────────────────────

test('3a: daily reset alone must NOT release a still-blocked week/month', () => {
  const s = core.createState(0);
  core.applyFailure(s, { code: 'RATE_LIMIT', status: 429 }, 0, { jitter: () => 0.5 });
  const r = core.applyStatus(s, {
    ok: true,
    windows: {
      daily: { usedPercent: 0, resetInSeconds: 86000 },
      weekly: { usedPercent: 100, resetInSeconds: 400000 },
      monthly: { usedPercent: 44, resetInSeconds: 1300000 },
    },
    jitter: () => 0.5,
  }, 1000);
  assert.deepEqual(r.cleared.sort(), ['daily', 'monthly']);
  assert.deepEqual(r.stillBlocked, ['weekly']);
  assert.equal(s.blocked, true);
  assert.equal(core.canRelease(s, 1000, { statusFreshMs: Infinity }).ok, false);
});

test('3b: unknown/missing percent is never quota-available; rounding at 100 stays blocked', () => {
  const s = core.createState(0);
  // A hinted failure (knows it is the daily window) blocks only daily.
  core.applyFailure(s, { code: 'RATE_LIMIT', status: 429, message: 'daily quota exceeded' }, 0, { jitter: () => 0.5, windowHint: core.windowHintFromError({ message: 'daily quota exceeded' }) });
  assert.equal(s.windows.daily.blocked, true);
  assert.equal(s.windows.weekly.blocked, false);
  // missing window percent -> stays blocked (unknown is not room)
  core.applyStatus(s, { ok: true, windows: { daily: { resetInSeconds: 100 }, weekly: { usedPercent: 50 }, monthly: { usedPercent: 20 } }, jitter: () => 0.5 }, 1000);
  assert.equal(s.windows.daily.blocked, true);
  // 99.6 rounds to 100 for display: still blocked
  core.applyStatus(s, { ok: true, windows: { daily: { usedPercent: 99.6, resetInSeconds: 100 }, weekly: { usedPercent: 50 }, monthly: { usedPercent: 20 } }, jitter: () => 0.5 }, 2000);
  assert.equal(s.windows.daily.blocked, true);
  assert.equal(core.windowHasRoom({ usedPercent: 99.6 }), false);
  assert.equal(core.windowHasRoom({ usedPercent: 100 }), false);
  assert.equal(core.windowHasRoom({ usedPercent: 99 }), true);
  assert.equal(core.windowHasRoom({}), false);
  assert.equal(core.windowHasRoom(null), false);
});

test('3c: per-model constraint blocks until that model reports room in every window', () => {
  const s = core.createState(0);
  core.applyFailure(s, { code: 'QUOTA', status: 429, message: 'quota exceeded' }, 0, { model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214', jitter: () => 0.5 });
  assert.equal(s.modelConstraints['deepseek-ai/DeepSeek-V4.1-Flash-1214'].blocked, true);
  // windows clear but the model is still 100 in weekly -> model remains blocked
  let r = core.applyStatus(s, {
    ok: true,
    windows: {
      daily: { usedPercent: 0, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 0 } },
      weekly: { usedPercent: 0, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 100 } },
      monthly: { usedPercent: 0, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 10 } },
    },
    jitter: () => 0.5,
  }, 1000);
  assert.equal(s.blocked, true, 'per-model limit still blocks release');
  // all windows report the model below the ceiling -> clears
  r = core.applyStatus(s, {
    ok: true,
    windows: {
      daily: { usedPercent: 0, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 0 } },
      weekly: { usedPercent: 0, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 40 } },
      monthly: { usedPercent: 0, resetInSeconds: 100, models: { 'deepseek-ai/DeepSeek-V4.1-Flash-1214': 10 } },
    },
    jitter: () => 0.5,
  }, 2000);
  assert.equal(s.blocked, false);
  assert.equal(r.modelCleared.length, 1);
});

test('3d: budgets adapter feature-detect / schema drift fails conservative', async () => {
  const before = { status: budgetsStatus, body: budgetsBody };
  budgetsStatus = 404; budgetsBody = { error: 'gone' };
  const r404 = await plugin.fetchBudgets({ tokenProvider: async () => TOKEN });
  assert.equal(r404.ok, false);
  assert.equal(r404.errorCategory, 'not-found');

  budgetsStatus = 200; budgetsBody = { seats: [{ unexpected: 'shape' }] };
  const rDrift = await plugin.fetchBudgets({ tokenProvider: async () => TOKEN });
  assert.equal(rDrift.ok, false);
  assert.equal(rDrift.errorCategory, 'bad-payload');

  budgetsStatus = 200; budgetsBody = { seats: [{ seatId: 50, tier: 'berget_code' }] };
  const rNoPeriods = await plugin.fetchBudgets({ tokenProvider: async () => TOKEN });
  assert.equal(rNoPeriods.ok, false, 'missing periods is a bad payload, not available');

  budgetsStatus = before.status; budgetsBody = before.body;
});

test('3e: rate-limit reset header is honored in the poll schedule', () => {
  const s = core.createState(0);
  core.applyFailure(s, { code: 'RATE_LIMIT', status: 429 }, 0, { jitter: () => 0.5 });
  const now = 1000;
  core.applyStatus(s, { ok: true, rateLimit: { limit: 100, remaining: 0, resetInSeconds: 900 }, windows: { daily: { usedPercent: 100 }, weekly: { usedPercent: 100 }, monthly: { usedPercent: 100 } }, jitter: () => 0.5 }, now);
  const delay = s.nextCheckAt - now;
  assert.ok(delay >= 60_000 && delay <= 30 * 60_000, `clamped to the band, got ${delay}`);
  // 2 x 15 min = 30 min cap; 900s=15min honored
  assert.equal(delay, 15 * 60_000);
});

// ── 4) canary = first existing queued session, resume text, failure classes ───

test('4a: canary is the first existing queued session (not a new agent) and carries saved-state instructions', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  for (const id of ['ses-first', 'ses-second']) {
    await ctx._emitWaterfall('agent/request-error', payload(id, { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  }
  await tick();
  budgetsStatus = 200; budgetsBody = budgets(0, 10, 20);
  const res = await svc.checkNow();
  assert.equal(res.released.length, 1);
  assert.equal(res.released[0].sessionId, 'ses-first', 'canary = first existing queued session');
  assert.equal(ctx._resumes.length, 1, 'no new agent created for the canary');
  const text = ctx._followups[0].msg.content[0].text;
  assert.match(text, /saved state/i);
  assert.match(text, /before repeating|do not repeat|already succeeded/i);
});

test('4b: canary failure classified quota re-blocks and backs off; other failure is normal (stays queued)', async () => {
  freshState();
  const quotaErr = Object.assign(new Error('429 Too Many Requests'), { code: 'RATE_LIMIT', status: 429 });
  let throwErr = quotaErr;
  const ctx = makeCtx({ get resumeThrows() { return throwErr; } });
  // rework ctx agent resume to throw the current error
  const origGet = ctx.get;
  ctx.get = (svc) => {
    if (svc !== 'agents') return origGet(svc);
    return {
      get: () => undefined,
      resume: async (o) => { ctx._resumes.push(o.resumeSessionId); throw throwErr; },
    };
  };
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emitWaterfall('agent/request-error', payload('ses-c1', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  budgetsStatus = 200; budgetsBody = budgets(0, 0, 0);
  const res = await svc.checkNow();
  const st = res.status;
  assert.equal(st.blocked, true, 'quota on the canary re-blocks');
  assert.ok(st.next > Date.now(), 'poll backed off');
  assert.equal(st.queuedCount, 1, 'session stays queued for retry');

  // non-quota failure: normal handling — stays queued, attempts increment
  freshState();
  const ctx2 = makeCtx();
  const orig2 = ctx2.get;
  ctx2.get = (svcName) => {
    if (svcName !== 'agents') return orig2(svcName);
    return { get: () => undefined, resume: async (o) => { ctx2._resumes.push(o.resumeSessionId); throw new Error('session not found'); } };
  };
  plugin.apply(ctx2);
  await tick();
  const svc2 = ctx2._provided.get('quotaGuardian');
  await ctx2._emitWaterfall('agent/request-error', payload('ses-c2', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  budgetsStatus = 200; budgetsBody = budgets(0, 10, 20);
  const res2 = await svc2.checkNow();
  assert.equal(res2.status.blocked, false, 'non-quota resume failure does not re-block');
  assert.equal(res2.status.queuedCount, 1);
  const disk2 = JSON.parse(readFileSync(process.env.DSH_QUOTA_GUARDIAN_STATE, 'utf8'));
  const row = disk2.queue.find((q) => q.sessionId === 'ses-c2');
  assert.equal(row.attempts, 1);
  assert.equal(row.lastError, 'resume-session-missing');
});

// ── 5) queue metadata + origin fence ─────────────────────────────────────────

test('5a: queue entries carry session + turn/step/work ref/idempotency key, never a prompt', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await ctx._emitWaterfall('agent/request-error', payload('ses-meta', { code: 'RATE_LIMIT', status: 429, message: '429 secret prompt body here' }), async () => undefined);
  await tick();
  const disk = JSON.parse(readFileSync(process.env.DSH_QUOTA_GUARDIAN_STATE, 'utf8'));
  const row = disk.queue.find((q) => q.sessionId === 'ses-meta');
  assert.equal(row.sessionId, 'ses-meta');
  assert.equal(row.turn, 2);
  assert.equal(row.step, 3);
  assert.equal(typeof row.idempotencyKey, 'string');
  assert.equal(row.idempotencyKey, row.key);
  const text = JSON.stringify(disk);
  assert.equal(text.includes('secret prompt body'), false);
  assert.equal(text.includes(TOKEN), false);
});

test('5b: check route is POST-only and same-origin fenced', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const route = ctx._routes.find((r) => r.path === '/api/quota-guardian/check');
  const call = async (req) => {
    const res = { statusCode: 0, body: '', writeHead(c, h) { this.statusCode = c; this.headers = h; }, end(b) { this.body = b; } };
    await route.handler(req, res);
    return res;
  };
  const getRes = await call({ method: 'GET', headers: { host: '127.0.0.1:4501' } });
  assert.equal(getRes.statusCode, 405);
  const cross = await call({ method: 'POST', headers: { host: '127.0.0.1:4501', origin: 'https://evil.example' } });
  assert.equal(cross.statusCode, 403);
  assert.equal(JSON.parse(cross.body).reason, 'cross-origin-post');
  // same-origin loopback allowed
  const ok = await call({ method: 'POST', headers: { host: '127.0.0.1:4501', origin: 'http://127.0.0.1:4501' } });
  assert.equal(ok.statusCode, 200);
  assert.equal(JSON.parse(ok.body).ok, true);
});

test.after(() => { srv.close(); });
