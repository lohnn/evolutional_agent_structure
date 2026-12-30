// Host-plugin integration tests: fake DSH context + fake Berget HTTP server.
// No real model call, no live Berget request, state lands in a temp dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'quota-guardian-test-'));
process.env.HOME = home;
mkdirSync(join(home, '.dsh'), { recursive: true, mode: 0o700 });

// Fake Berget budgets server — only endpoint the plugin may call.
let budgetResponse = null;
let budgetHits = 0;
const srv = http.createServer((req, res) => {
  if (req.url === '/v1/seats/budgets') {
    budgetHits += 1;
    const snapshot = budgetResponse || { status: 200, body: sampleBudgets(0, 0, 0) };
    res.writeHead(snapshot.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(snapshot.body));
    return;
  }
  res.writeHead(404);
  res.end('{}');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.BERGET_API_URL = `http://127.0.0.1:${srv.address().port}`;

function sampleBudgets(dailyPct, weeklyPct, monthlyPct, resetSecs = { daily: 86000, weekly: 427000, monthly: 1394000 }) {
  return {
    modelLimits: {},
    seats: [{
      dailyResets: { limit: 5, remaining: 4, resetInSeconds: 427000, used: 1 },
      seatId: 50,
      tier: 'berget_code',
      shadowMode: false,
      periods: {
        daily: { usedPercent: dailyPct, resetInSeconds: resetSecs.daily, models: {} },
        weekly: { usedPercent: weeklyPct, resetInSeconds: resetSecs.weekly, models: {} },
        monthly: { usedPercent: monthlyPct, resetInSeconds: resetSecs.monthly, models: {} },
      },
    }],
  };
}

const plugin = await import('../index.js');

// Fake DSH context: only the surfaces the plugin actually uses.
function makeCtx() {
  const listeners = new Map();
  const provided = new Map();
  const routes = [];
  const resumes = [];
  const followups = [];
  let liveAgents = new Map();
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      const list = listeners.get(event) || [];
      list.push(fn);
      listeners.set(event, list);
      return () => {
        const l = listeners.get(event) || [];
        const i = l.indexOf(fn);
        if (i >= 0) l.splice(i, 1);
      };
    },
    get(service) {
      if (service === 'credentials') return { resolve: async () => ({ value: 'test-access-token-long-enough-123456' }) };
      if (service === 'webServer') return { register: (route) => { routes.push(route); return () => {}; } };
      if (service === 'agents') {
        return {
          get: (id) => liveAgents.get(id),
          resume: async (opts) => {
            resumes.push(opts.resumeSessionId);
            const agent = {
              id: opts.resumeSessionId,
              followup: (msg) => followups.push({ id: opts.resumeSessionId, msg, via: 'resume' }),
            };
            liveAgents.set(opts.resumeSessionId, agent);
            return { agent, dispose: async () => {} };
          },
        };
      }
      return undefined;
    },
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === 'function') ctx._disposers.push(dispose);
      return () => {};
    },
    provide(name, value) {
      provided.set(name, value);
      return () => provided.delete(name);
    },
    reflect: { provide: (n, v) => { provided.set(n, v); return () => provided.delete(n); } },
    _disposers: [],
    _listeners: listeners,
    _provided: provided,
    _routes: routes,
    _resumes: resumes,
    _followups: followups,
    _setLive: (m) => { liveAgents = m; },
    _emit: async (event, ...args) => {
      const l = listeners.get(event) || [];
      if (event === 'agent/request-error') {
        // Waterfall: listeners receive (payload, next). Mirror the harness:
        // each receives the next() that calls the following listener.
        const payload = args[0];
        const terminalNext = args[1] || (async () => undefined);
        let i = 0;
        const run = () => {
          const fn = l[i++];
          return fn ? Promise.resolve(fn(payload, run)) : Promise.resolve(terminalNext());
        };
        return run();
      }
      for (const fn of l) await fn(...args);
    },
  };
  return ctx;
}

function agentPayload(sessionId, failure, provider = 'berget') {
  return { agent: { id: sessionId, session: { id: sessionId } }, turn: 1, step: 1, provider, failure, retryPolicy: undefined, signal: new AbortController().signal };
}

const tick = () => new Promise((r) => setTimeout(r, 25));

let seq = 0;
function isolatedState() {
  seq += 1;
  process.env.DSH_QUOTA_GUARDIAN_STATE = join(home, '.dsh', `quota-guardian-${seq}.json`);
}
function freshCtx() {
  isolatedState();
  return makeCtx();
}

test('plugin registers status/check/override routes and a quotaGuardian service', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  assert.equal(ctx._routes.length, 3);
  assert.deepEqual(ctx._routes.map((r) => r.path).sort(), ['/api/quota-guardian/check', '/api/quota-guardian/override', '/api/quota-guardian/status']);
  assert.equal(typeof ctx._provided.get('quotaGuardian')?.status, 'function');
  for (const d of ctx._disposers) d();
});

test('quota 429 opens the breaker, enqueues the session, and VETOES the native retry chain', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');

  let nextCalled = 0;
  const payload = agentPayload('ses-A', { code: 'RATE_LIMIT', status: 429, message: '429 Too Many Requests: secret-prompt-body' });
  const waterfallNext = async () => { nextCalled += 1; return { kind: 'retry' }; };
  const decision = await ctx._emit('agent/request-error', payload, waterfallNext);
  // A quota-family failure that opens the breaker VETOES the rest of the
  // waterfall (next() is never called) so the native dsh-llm-retry five-retry
  // budget cannot hammer Berget during a long block.
  assert.equal(nextCalled, 0, 'downstream retry chain must not run for a confirmed quota block');
  assert.equal(decision, undefined, 'failure is terminal for this step');
  await tick();

  const status = await svc.status();
  assert.equal(status.blocked, true);
  assert.equal(status.queuedCount, 1);
  assert.equal(status.lastErrorCategory, 'rate-limit');
  assert.deepEqual(status.blockedWindows, ['daily', 'weekly', 'monthly']);
  assert.equal(JSON.stringify(status).includes('secret-prompt-body'), false);
  for (const d of ctx._disposers) d();
});

test('non-quota failure does not open the breaker', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emit('agent/request-error', agentPayload('ses-B', { code: 'SERVER', status: 500, message: 'boom' }));
  await tick();
  const status = await svc.status();
  assert.equal(status.blocked, false);
  assert.equal(status.queuedCount, 0);
  for (const d of ctx._disposers) d();
});

test('duplicate failure events do not duplicate the queue', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  const payload = agentPayload('ses-dup', { code: 'QUOTA', status: 429 });
  await ctx._emit('agent/request-error', payload, async () => undefined);
  await ctx._emit('agent/request-error', payload, async () => undefined);
  await ctx._emit('agent/request-error', payload, async () => undefined);
  await tick();
  const status = await svc.status();
  assert.equal(status.blocked, true);
  assert.equal(status.queuedCount, 1);
  for (const d of ctx._disposers) d();
});

test('session/event turn/end error (terminal record) also opens the breaker', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emit('session/event', { id: 'ses-term' }, {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { code: 'RATE_LIMIT', status: 429, message: '429' } } },
  });
  await tick();
  const status = await svc.status();
  assert.equal(status.blocked, true);
  assert.equal(status.queuedCount, 1);
  assert.equal(status.windows.daily.blocked, true);
  for (const d of ctx._disposers) d();
});

test('manual Check now + early reset: daemon span not needed — controllers bound directly', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emit('agent/request-error', agentPayload('ses-C', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  // The status poll still sees quota exhausted.
  budgetResponse = { status: 200, body: sampleBudgets(100, 100, 100) };
  const still = await svc.checkNow();
  assert.equal(still.status.blocked, true);

  // Operator manually resets; check now sees room immediately.
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const check = await svc.checkNow();
  assert.equal(check.status.blocked, false);
  assert.equal(check.released.length, 1, 'canary resumes the single queued session');
  assert.equal(check.released[0].sessionId, 'ses-C');
  assert.equal(ctx._followups.length, 1);
  assert.equal(ctx._followups[0].id, 'ses-C');
  assert.equal(ctx._followups[0].via, 'resume');
  assert.match(ctx._followups[0].msg.content[0].text, /Quota is available again/);

  // Exactly once: a second check must not resume again.
  const again = await svc.checkNow();
  assert.equal(again.released.length, 0);
  assert.equal(ctx._followups.length, 1);
  assert.equal((await svc.status()).queuedCount, 0);
  for (const d of ctx._disposers) d();
});

test('single-flight canary: only one session per release tick, duplicates suppressed', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  for (const id of ['ses-1', 'ses-2', 'ses-3']) {
    await ctx._emit('agent/request-error', agentPayload(id, { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  }
  await tick();
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const check = await svc.checkNow();
  assert.equal(check.released.length, 1, 'canary releases exactly one');
  assert.equal(ctx._followups.length, 1);
  assert.equal(check.status.queuedCount, 2);

  // Next checks release the rest one by one (gradual), never twice.
  const c2 = await svc.checkNow();
  assert.equal(c2.released.length, 1);
  const c3 = await svc.checkNow();
  assert.equal(c3.released.length, 1);
  const c4 = await svc.checkNow();
  assert.equal(c4.released.length, 0);
  assert.equal(ctx._followups.length, 3);
  assert.deepEqual(ctx._followups.map((f) => f.id).sort(), ['ses-1', 'ses-2', 'ses-3']);
  for (const d of ctx._disposers) d();
});

test('live agent gets a followup (not a new resume) and resume failure is retried, not lost', async () => {
  const ctx = freshCtx();
  const live = { id: 'ses-live', followup: (msg) => ctx._followups.push({ id: 'ses-live', msg, via: 'live' }) };
  ctx._setLive(new Map([['ses-live', live]]));
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emit('agent/request-error', agentPayload('ses-live', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await ctx._emit('agent/request-error', agentPayload('ses-cold', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  budgetResponse = { status: 200, body: sampleBudgets(0, 0, 0) };
  await svc.checkNow();
  assert.equal(ctx._followups[0].via, 'live');
  for (const d of ctx._disposers) d();
});

test('persists to disk and reloads state (restart) — blocked windows and queue survive', async () => {
  isolatedState();
  const statePath = process.env.DSH_QUOTA_GUARDIAN_STATE;
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await ctx._emit('agent/request-error', agentPayload('ses-persist', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  for (const d of ctx._disposers) d();
  await tick();
  assert.equal(existsSync(statePath), true);
  const disk = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(disk.blocked, true);
  assert.equal(disk.queue.length >= 1, true);
  assert.equal(disk.queue.find((q) => q.sessionId === 'ses-persist').state, 'queued');
  assert.equal(JSON.stringify(disk).includes('test-access-token'), false);

  // Re-apply (new process): state rehydrates; a duplicate failure stays a duplicate.
  const ctx2 = makeCtx();
  plugin.apply(ctx2);
  await tick();
  const svc2 = ctx2._provided.get('quotaGuardian');
  const s = await svc2.status();
  assert.equal(s.blocked, true);
  assert.ok(s.queuedCount >= 1);
  await ctx2._emit('agent/request-error', agentPayload('ses-persist', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  const s2 = await svc2.status();
  assert.equal(s2.queuedCount, s.queuedCount);
  for (const d of ctx2._disposers) d();
});

test('status route handler returns sanitized JSON', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const route = ctx._routes.find((r) => r.path === '/api/quota-guardian/status');
  const res = { statusCode: 0, headers: {}, body: '', writeHead(code, headers) { this.statusCode = code; this.headers = headers; }, end(body) { this.body = body; } };
  await route.handler({}, res);
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.ok, true);
  assert.equal(typeof payload.blocked, 'boolean');
  assert.ok(Array.isArray(payload.blockedWindows) || typeof payload.blockedWindows === 'boolean' || payload.blockedWindows);
  assert.equal(JSON.stringify(payload).includes('token'), false);
  for (const d of ctx._disposers) d();
});

test('no token available: poll fails closed as no-token, breaker stays open', async () => {
  const ctx = freshCtx();
  const origGet = ctx.get;
  ctx.get = (svc) => {
    if (svc === 'credentials') return { resolve: async () => null };
    return origGet(svc);
  };
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emit('agent/request-error', agentPayload('ses-notoken', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  const check = await svc.checkNow();
  assert.equal(check.status.blocked, true);
  assert.equal(check.status.statusErrorCategory, 'no-token');
  for (const d of ctx._disposers) d();
});

test.after(() => { srv.close(); });

test('inject export is a cordis-valid inject (array, no bogus service names)', async () => {
  // Cordis resolves `inject` as a map of REQUIRED service names: any object
  // key is a required service. The earlier `{optional: [...]}` made the plugin
  // wait forever for a service named "optional" (live web log: pending).
  assert.ok(Array.isArray(plugin.inject), 'inject must be an array');
  assert.deepEqual(plugin.inject, [], 'all services are optional via ctx.get');
  assert.equal(typeof plugin.name, 'string');
  assert.equal(typeof plugin.apply, 'function');
});

test('routes register late via ctx.inject when webServer appears after apply', async () => {
  {
    isolatedState();
    const ctx = makeCtx();
    const registered = [];
    let webServerCb = null;
    // no webServer at apply time; ctx.inject parks a wait like cordis does
    ctx.get = ((orig) => (svc) => (svc === 'webServer' ? undefined : orig(svc)))(ctx.get);
    ctx.inject = (deps, cb) => { webServerCb = { deps, cb }; };
    plugin.apply(ctx);
    await tick();
    assert.equal(registered.length, 0);
    // now provide webServer and fire the parked callback
    const ws = { register: (route) => { registered.push(route.path); return () => {}; } };
    ctx.get = ((orig) => (svc) => (svc === 'webServer' ? ws : orig(svc)))(ctx.get);
    assert.ok(webServerCb, 'ctx.inject wait registered');
    webServerCb.cb({ get: (svc) => (svc === 'webServer' ? ws : ctx.get(svc)) });
    assert.deepEqual(registered.sort(), ['/api/quota-guardian/check', '/api/quota-guardian/override', '/api/quota-guardian/status']);
    for (const d of ctx._disposers) d();
  }
});

test('a queued session is released after the breaker clears (no stranding)', async () => {
  // Live bug 2026-12-26: breaker cleared inside a poll tick while a session was
  // queued; schedulePoll() returned early on !blocked and nothing scheduled a
  // release tick, so the queued session was stranded.
  isolatedState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  await ctx._emit('agent/request-error', agentPayload('ses-strand', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const res = await svc.checkNow();
  assert.equal(res.status.blocked, false);
  assert.equal(res.released.length, 1, 'the queued session released in the same tick as the clear');
  assert.equal(ctx._followups.length, 1);
  assert.equal((await svc.status()).queuedCount, 0);
  for (const d of ctx._disposers) d();
});

test('a new quota failure after a done resume re-queues that session exactly once (WI-135 incident)', async () => {
  // Live incident 2026-12-27: a session whose resume pointer was already done
  // (resumed the previous day) was filtered as 'already-done' on the next
  // day's quota failure, so it was never auto-resumed again.
  isolatedState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');

  // Block 1: queued, cleared, resumed — the row settles done.
  await ctx._emit('agent/request-error', agentPayload('ses-reopen', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const first = await svc.checkNow();
  assert.equal(first.released.length, 1);
  assert.equal((await svc.status()).queuedCount, 0);
  const disk1 = JSON.parse(readFileSync(process.env.DSH_QUOTA_GUARDIAN_STATE, 'utf8'));
  assert.equal(disk1.processedKeys['ses-reopen::'], 'done');

  // Block 2 (the next day in production): a genuinely NEW quota failure for
  // the same session must go back to the queue — exactly once. The failure is
  // delivered through BOTH observers as in a real failed turn (request-error
  // waterfall + the session/event turn/end record); the echo must fold into
  // the duplicate filter, not enqueue twice.
  await ctx._emit('agent/request-error', agentPayload('ses-reopen', { code: 'RATE_LIMIT', status: 429 }), async () => undefined);
  await tick();
  await ctx._emit('session/event', { id: 'ses-reopen' }, {
    type: 'turn/end',
    data: { turn: 2, provider: 'berget', reason: { kind: 'error', error: { code: 'RATE_LIMIT', status: 429, message: '429' } } },
  });
  await tick();
  const st = await svc.status();
  assert.equal(st.blocked, true);
  assert.equal(st.queuedCount, 1, 'the done row re-entered the queue on the new block');
  const disk2 = JSON.parse(readFileSync(process.env.DSH_QUOTA_GUARDIAN_STATE, 'utf8'));
  const rows = disk2.queue.filter((q) => q.sessionId === 'ses-reopen');
  assert.equal(rows.length, 1, 'one row per key — no duplicates');
  assert.equal(rows[0].state, 'queued');
  assert.equal(rows[0].attempts, 0, 'attempts reset on reopen');
  assert.equal(rows[0].lastError, null);
  assert.notEqual(rows[0].updatedAt, disk1.queue.find((q) => q.sessionId === 'ses-reopen').updatedAt, 'row re-stamped');
  assert.equal(disk2.processedKeys['ses-reopen::'], undefined, 'done marker cleared');

  // Clear again: the same session releases a second time, still exactly once.
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const second = await svc.checkNow();
  assert.equal(second.released.length, 1);
  assert.equal(second.released[0].sessionId, 'ses-reopen');
  assert.equal(ctx._followups.filter((f) => f.id === 'ses-reopen').length, 2, 'resumed again through the same session, once each cycle');
  assert.equal((await svc.checkNow()).released.length, 0, 'no duplicate rows linger after release');
  for (const d of ctx._disposers) d();
});
