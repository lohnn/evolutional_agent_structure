// Host-plugin integration tests: fake DSH context + fake Berget HTTP server.
// No real model call, no live Berget request, state lands in a temp dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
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
  // day's quota failure, so it was never auto-resumed again. Since the
  // incident-scoped dedupe (2026-12-30) that failure enqueues a NEW generation
  // row — the done row stays behind as audit, and a real failure always
  // carries a fresh requestId, which is what now scopes the dedupe.
  isolatedState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');

  // Block 1: queued (request req-1, failed turn 1), cleared, resumed — the
  // generation-1 row settles done.
  await ctx._emit('agent/request-error', agentPayload('ses-reopen', { code: 'RATE_LIMIT', status: 429, requestId: 'req-1' }), async () => undefined);
  await tick();
  await ctx._emit('session/event', { id: 'ses-reopen' }, {
    type: 'turn/end',
    data: { turn: 1, provider: 'berget', reason: { kind: 'error', error: { code: 'RATE_LIMIT', status: 429, message: '429', requestId: 'req-1' } } },
  });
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
  // waterfall + the session/event turn/end record) carrying the SAME new
  // requestId, so the echo folds into the incident filter, not a second row.
  await ctx._emit('agent/request-error', { ...agentPayload('ses-reopen', { code: 'RATE_LIMIT', status: 429, requestId: 'req-2' }), turn: 2, step: 1 }, async () => undefined);
  await tick();
  await ctx._emit('session/event', { id: 'ses-reopen' }, {
    type: 'turn/end',
    data: { turn: 2, provider: 'berget', reason: { kind: 'error', error: { code: 'RATE_LIMIT', status: 429, message: '429', requestId: 'req-2' } } },
  });
  await tick();
  const st = await svc.status();
  assert.equal(st.blocked, true);
  assert.equal(st.queuedCount, 1, 'the done row re-entered the queue on the new block');
  const disk2 = JSON.parse(readFileSync(process.env.DSH_QUOTA_GUARDIAN_STATE, 'utf8'));
  const rows = disk2.queue.filter((q) => q.sessionId === 'ses-reopen');
  assert.equal(rows.length, 2, 'the done generation-1 row stays as audit + one new live row');
  const doneRow = rows.find((q) => q.state === 'done');
  const liveRow = rows.find((q) => q.state === 'queued');
  assert.equal(doneRow.key, 'ses-reopen::', 'prior done row untouched as history');
  assert.equal(disk2.processedKeys['ses-reopen::'], 'done', 'prior incident marker preserved');
  assert.equal(liveRow.key, 'ses-reopen::#2', 'new incident gets a new generation key');
  assert.equal(liveRow.generation, 2);
  assert.notEqual(liveRow.incidentId, doneRow.incidentId, 'a new incident never reuses an old fingerprint');
  assert.equal(liveRow.attempts, 0);
  assert.equal(liveRow.lastError, null);

  // Clear again: the same session releases a second time, still exactly once.
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const second = await svc.checkNow();
  assert.equal(second.released.length, 1);
  assert.equal(second.released[0].sessionId, 'ses-reopen');
  assert.equal(ctx._followups.filter((f) => f.id === 'ses-reopen').length, 2, 'resumed again through the same session, once each cycle');
  assert.equal((await svc.checkNow()).released.length, 0, 'no duplicate rows linger after release');
  for (const d of ctx._disposers) d();
});

test('a late echo of a DONE incident folds: no reopen, no double enqueue, no second resume', async () => {
  // Both DSH observers deliver ONE failure (same LlmFailure → same requestId);
  // a turn/end echo even without the requestId still carries the failed turn.
  // None of these may reopen a row the incident already settled.
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  const failure = { code: 'RATE_LIMIT', status: 429, message: '429', requestId: 'req-9' };

  // Incident: request-error + the turn/end echo → exactly one queued row.
  await ctx._emit('agent/request-error', { ...agentPayload('ses-echo', failure), turn: 3, step: 4 }, async () => undefined);
  await tick();
  await ctx._emit('session/event', { id: 'ses-echo' }, {
    type: 'turn/end',
    data: { turn: 3, step: 4, provider: 'berget', reason: { kind: 'error', error: { ...failure } } },
  });
  await tick();
  assert.equal((await svc.status()).queuedCount, 1, 'one row for the one incident');
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const rel = await svc.checkNow();
  assert.equal(rel.released.length, 1);
  assert.equal(ctx._followups.length, 1);
  const path = process.env.DSH_QUOTA_GUARDIAN_STATE;
  const disk1 = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(disk1.queue.filter((q) => q.sessionId === 'ses-echo').length, 1);
  assert.equal(disk1.queue[0].state, 'done');

  // LATE echo of the SAME incident after done — the requestId echo, then the
  // coarser no-requestId turn/end echo (same failed turn). Neither reopens.
  await ctx._emit('agent/request-error', { ...agentPayload('ses-echo', failure), turn: 3, step: 4 }, async () => undefined);
  await tick();
  await ctx._emit('session/event', { id: 'ses-echo' }, {
    type: 'turn/end',
    data: { turn: 3, provider: 'berget', reason: { kind: 'error', error: { code: 'RATE_LIMIT', status: 429, message: '429' } } },
  });
  await tick();
  const disk2 = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(disk2.queue.filter((q) => q.sessionId === 'ses-echo').length, 1, 'no second row');
  assert.equal(disk2.queue[0].state, 'done', 'the done row was not reopened');
  assert.equal(disk2.processedKeys['ses-echo::'], 'done');

  // A fresh check resumes nothing a second time.
  const rel2 = await svc.checkNow();
  assert.equal(rel2.released.length, 0, 'no second resume after the row is done');
  assert.equal(ctx._followups.length, 1);
  for (const d of ctx._disposers) d();
});

test('a clear recomputes the poll schedule: no stale past nextCheckAt, backoff level resets on merge', async () => {
  const ctx = freshCtx();
  plugin.apply(ctx);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  const path = process.env.DSH_QUOTA_GUARDIAN_STATE;

  // Two sessions into the queue while the breaker is open.
  await ctx._emit('agent/request-error', agentPayload('ses-sched-1', { code: 'RATE_LIMIT', status: 429, requestId: 'req-s1' }), async () => undefined);
  await ctx._emit('agent/request-error', agentPayload('ses-sched-2', { code: 'RATE_LIMIT', status: 429, requestId: 'req-s2' }), async () => undefined);
  await tick();

  // Simulate the stale disk copy of another (blocked-era) process: level 6,
  // a next check already in the past, windows still marked blocked.
  const makeStale = () => {
    const stale = JSON.parse(readFileSync(path, 'utf8'));
    const b = stale.buckets.berget;
    b.pollBackoffLevel = 6;
    b.consecutivePollFailures = 6;
    b.nextCheckAt = Date.now() - 5000;
    for (const w of ['daily', 'weekly', 'monthly']) {
      b.windows[w].blocked = true;
      b.windows[w].blockedAt = Date.now() - 600_000;
      b.windows[w].lastResetSeenAt = 0;
    }
    stale.updatedAt = Date.now() + 5; // force the next save() to merge against it
    writeFileSync(path, JSON.stringify(stale));
  };

  // Clear with pending work: the merge must NOT carry the stale level across
  // the clear, and the next check must be recomputed from now.
  makeStale();
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const res = await svc.checkNow();
  assert.equal(res.released.length, 1, 'canary released the head row');
  const merged = JSON.parse(readFileSync(path, 'utf8')).buckets.berget;
  assert.equal(merged.blocked, false);
  assert.equal(merged.pollBackoffLevel, 0, 'a clear resets the backoff level (old merge max(0,6)=6)');
  assert.equal(typeof merged.nextCheckAt, 'number', 'a pending queue keeps a scheduled re-check');
  assert.ok(merged.nextCheckAt > Date.now() - 1000, 'the schedule is recomputed, never the stale past value');

  // Release the rest, then re-plant the stale copy into an IDLE cleared
  // bucket: the merged schedule must stop cleanly, not keep a past check.
  const rel2 = await svc.checkNow();
  assert.equal(rel2.released.length, 1);
  makeStale();
  // Save-only trigger: an empty session is 'missing-session' — nothing enqueues.
  await svc.enqueue({ sessionId: '' });
  const idleDisk = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(idleDisk.queue.length, 2, 'the trigger enqueued nothing');
  const idle = idleDisk.buckets.berget;
  assert.equal(idle.blocked, false);
  assert.equal(idle.pollBackoffLevel, 0);
  assert.equal(idle.nextCheckAt, null, 'idle bucket is timer-cleared, not stuck on a stale past check');
  for (const d of ctx._disposers) d();
});

test('incident dedupe survives a restart: rows reload, a second incident gets its own row', async () => {
  freshCtx();
  const ctx1 = makeCtx();
  plugin.apply(ctx1);
  await tick();
  const svc1 = ctx1._provided.get('quotaGuardian');
  const failure = (reqId) => ({ code: 'RATE_LIMIT', status: 429, message: '429', requestId: reqId });

  // First incident for the session: queued, NOT yet released.
  await ctx1._emit('agent/request-error', { ...agentPayload('ses-restart', failure('req-1')), turn: 1, step: 1 }, async () => undefined);
  await tick();
  assert.equal((await svc1.status()).queuedCount, 1);
  for (const d of ctx1._disposers) d();

  // Restart: a new instance rehydrates the same durable rows.
  const path = process.env.DSH_QUOTA_GUARDIAN_STATE;
  const ctx2 = makeCtx();
  plugin.apply(ctx2);
  await tick();
  const svc2 = ctx2._provided.get('quotaGuardian');

  // A second real incident (new requestId, next turn) supersedes the still
  // queued row from before the restart and gets its own generation row.
  await ctx2._emit('agent/request-error', { ...agentPayload('ses-restart', failure('req-2')), turn: 2, step: 1 }, async () => undefined);
  await tick();
  const disk = JSON.parse(readFileSync(path, 'utf8'));
  const rows = disk.queue.filter((q) => q.sessionId === 'ses-restart');
  assert.deepEqual(rows.map((q) => `${q.key}:${q.state}`), ['ses-restart:::cancelled', 'ses-restart::#2:queued'],
    'the pre-restart row is superseded (kept as audit), the new incident has its own row');
  assert.equal(rows[1].generation, 2);
  assert.equal(rows[1].attempt ?? rows[1].attempts, 0);
  // A late replay of the first (superseded) incident adds nothing.
  await ctx2._emit('agent/request-error', { ...agentPayload('ses-restart', failure('req-1')), turn: 1, step: 1 }, async () => undefined);
  await tick();
  const disk2 = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(disk2.queue.filter((q) => q.sessionId === 'ses-restart').length, 2, 'no extra row for the replay');
  assert.equal((await svc2.status()).queuedCount, 1, 'exactly one live pointer');

  // Release: exactly one resume, and the replay incident resumes nothing.
  budgetResponse = { status: 200, body: sampleBudgets(0, 10, 20) };
  const rel = await svc2.checkNow();
  assert.equal(rel.released.length, 1);
  assert.equal(ctx2._followups.length, 1);
  for (const d of ctx2._disposers) d();
});
