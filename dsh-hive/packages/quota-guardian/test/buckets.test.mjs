// Per-bucket quota state: provider isolation, target routing of the gate,
// failure attribution, generic/stub adapters, migration and rehydrate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'quota-guardian-buckets-'));
process.env.HOME = home;
mkdirSync(join(home, '.dsh'), { recursive: true, mode: 0o700 });

let budgetHits = 0;
const srv = http.createServer((req, res) => {
  if (req.url === '/v1/seats/budgets') budgetHits += 1;
  res.writeHead(404);
  res.end('{}');
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.BERGET_API_URL = `http://127.0.0.1:${srv.address().port}`;

const plugin = await import('../index.js');
const core = await import('../core.js');
const adapters = await import('../adapters.js');

let seq = 0;
function freshState() {
  seq += 1;
  process.env.DSH_QUOTA_GUARDIAN_STATE = join(home, '.dsh', `buckets-${seq}.json`);
  return process.env.DSH_QUOTA_GUARDIAN_STATE;
}

function makeCtx(opts = {}) {
  const listeners = new Map();
  const provided = new Map();
  const resumes = [];
  const followups = [];
  const live = new Map(opts.live || []);
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) {
      const l = listeners.get(event) || [];
      l.push(fn);
      listeners.set(event, l);
      return () => {};
    },
    get(service) {
      if (service === 'credentials') return { resolve: async () => ({ value: 'test-access-token-long-enough-123456' }) };
      if (service === 'agents') {
        return {
          get: (id) => live.get(id),
          resume: async (o) => {
            resumes.push(o.resumeSessionId);
            if (opts.resumeThrows) throw opts.resumeThrows;
            const agent = { id: o.resumeSessionId, followup: (msg) => followups.push({ id: o.resumeSessionId, msg }) };
            live.set(o.resumeSessionId, agent);
            return { agent, dispose: async () => {} };
          },
        };
      }
      return undefined;
    },
    effect(fn) { fn(); return () => {}; },
    provide(n, v) { provided.set(n, v); return () => provided.delete(n); },
    _provided: provided,
    _resumes: resumes,
    _followups: followups,
    _live: live,
    _waterfall: async (event, payload, next) => {
      const l = listeners.get(event) || [];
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

const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const rate429 = { code: 'RATE_LIMIT', status: 429 };
const failPayload = (sessionId, provider, failure = rate429, extra = {}) => ({
  agent: { id: sessionId, session: { id: sessionId } }, turn: 1, step: 1, provider, failure,
  signal: new AbortController().signal, ...extra,
});
const agentOn = (id, provider) => ({ id, session: { id }, model: { current: () => ({ provider }) } });
const pre = (ctx, name, args, agent) =>
  ctx._waterfall('tools/pre-execute', { name, arguments: args, agent }, async () => ({ kind: 'allow' }));

async function bergetBlocked(ctx) {
  await ctx._waterfall('agent/request-error', failPayload('ses-berget', 'berget'), async () => undefined);
  await tick();
}

test('a Berget block does not gate Copilot-targeted work, but gates Berget-targeted work', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await bergetBlocked(ctx);
  const copilotCaller = agentOn('cop-1', 'github-copilot');
  const bergetCaller = agentOn('ber-1', 'berget');

  // explicit model routes
  assert.equal((await pre(ctx, 'helm_crew_dispatch', { model: 'github-copilot/claude-haiku-5.5' }, bergetCaller)).kind, 'allow');
  assert.equal((await pre(ctx, 'helm_crew_dispatch', { model: 'berget/zai-org/GLM-5.3-Flash' }, copilotCaller)).kind, 'deny');
  // inherited route follows the calling session's provider
  assert.equal((await pre(ctx, 'helm_dispatch', { intent: 'x' }, copilotCaller)).kind, 'allow');
  assert.equal((await pre(ctx, 'helm_dispatch', { intent: 'x' }, bergetCaller)).kind, 'deny');
  assert.equal((await pre(ctx, 'hive_peer_spawn', { name: 'p' }, copilotCaller)).kind, 'allow');
  // coordinators[].model: one blocked target gates the whole call
  const coords = [{ title: 'a', model: 'github-copilot/x' }, { title: 'b', model: 'berget/y' }];
  assert.equal((await pre(ctx, 'helm_dispatch', { intent: 'x', coordinators: JSON.stringify(coords) }, copilotCaller)).kind, 'deny');
  assert.equal((await pre(ctx, 'helm_dispatch', { intent: 'x', coordinators: JSON.stringify([coords[0]]) }, bergetCaller)).kind, 'allow');
});

test('send/prompt/resume/peer_message/signal are gated by the TARGET session bucket', async () => {
  freshState();
  const ctx = makeCtx({ live: [['cop-session', agentOn('cop-session', 'github-copilot')], ['ber-session', agentOn('ber-session', 'berget')]] });
  plugin.apply(ctx);
  await tick();
  await bergetBlocked(ctx);
  const caller = agentOn('lead', 'github-copilot');
  const cases = [
    ['helm_crew_send', 'session'], ['hive_send', 'session'], ['helm_prompt', 'childId'],
    ['helm_resume', 'childId'], ['helm_peer_message', 'peer'], ['hive_peer_message', 'peer'],
  ];
  for (const [name, arg] of cases) {
    assert.equal((await pre(ctx, name, { [arg]: 'cop-session', message: 'x' }, caller)).kind, 'allow', `${name} to a Copilot session`);
    assert.equal((await pre(ctx, name, { [arg]: 'ber-session', message: 'x' }, caller)).kind, 'deny', `${name} to a Berget session`);
  }
  // unresolvable target falls back to the caller's provider
  assert.equal((await pre(ctx, 'helm_peer_message', { peer: 'wi9-bosun', message: 'x' }, caller)).kind, 'allow');
  assert.equal((await pre(ctx, 'helm_peer_message', { peer: 'wi9-bosun', message: 'x' }, agentOn('b', 'berget'))).kind, 'deny');
  // mail: only a session recipient, by its bucket; a capability name is never gated
  for (const name of ['hive_signal', 'helm_comms_signal']) {
    assert.equal((await pre(ctx, name, { recipient: 'cop-session', type: 'info', content: 'x' }, caller)).kind, 'allow');
    assert.equal((await pre(ctx, name, { recipient: 'ber-session', type: 'info', content: 'x' }, caller)).kind, 'deny');
    assert.equal((await pre(ctx, name, { recipient: 'dsh-core-dev', type: 'info', content: 'x' }, agentOn('b', 'berget'))).kind, 'allow');
    assert.equal((await pre(ctx, name, { type: 'info', content: 'x' }, agentOn('b', 'berget'))).kind, 'allow');
  }
});

test('coordination tools are never gated by a provider block', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await bergetBlocked(ctx);
  for (const name of ['helm_status', 'helm_collect', 'helm_cancel', 'helm_crew_children', 'hive_children', 'hive_peers',
    'hive_listen', 'helm_comms_listen', 'hive_board_list', 'hive_board_create', 'hive_hat_list', 'read', 'bash']) {
    assert.equal((await pre(ctx, name, {}, agentOn('ber-1', 'berget'))).kind, 'allow', name);
  }
});

test('a gated call parks a pointer in the TARGET bucket and never stores prompt text', async () => {
  const path = freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await bergetBlocked(ctx);
  const d = await pre(ctx, 'helm_dispatch', { intent: 'top secret prompt', model: 'berget/zai-org/GLM-5.3-Flash' }, agentOn('cop-9', 'github-copilot'));
  assert.equal(d.kind, 'deny');
  const disk = JSON.parse(readFileSync(path, 'utf8'));
  const row = disk.queue.find((q) => q.sessionId === 'cop-9');
  assert.equal(row.bucket, 'berget');
  assert.equal(JSON.stringify(disk).includes('secret'), false);
});

test('failure attribution: a Berget 429 does not block Copilot, a Copilot 429 does not touch Berget', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await bergetBlocked(ctx);
  const svc = ctx._provided.get('quotaGuardian');
  let st = await svc.status();
  assert.equal(st.buckets.berget.blocked, true);
  assert.equal(st.buckets['github-copilot'], undefined);

  let nextCalled = 0;
  const veto = await ctx._waterfall('agent/request-error', failPayload('cop-s', 'github-copilot'), async () => { nextCalled += 1; });
  await tick();
  assert.equal(veto, undefined, 'confirmed copilot block vetoes native retry');
  assert.equal(nextCalled, 0);
  st = await svc.status();
  assert.equal(st.buckets['github-copilot'].blocked, true);
  assert.equal(st.buckets['github-copilot'].queuedCount, 1);
  assert.equal(st.buckets.berget.queuedCount, 1);
  assert.equal(st.queuedCount, 2);
});

test('a Copilot-only 429 leaves Berget (legacy top-level fields) untouched', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await ctx._waterfall('agent/request-error', failPayload('cop-s', 'github-copilot'), async () => undefined);
  await tick();
  const st = await ctx._provided.get('quotaGuardian').status();
  assert.equal(st.blocked, false);
  assert.deepEqual(st.blockedWindows, []);
  assert.equal(st.provider, 'berget');
  assert.equal(st.anyBlocked, true);
  assert.equal(st.buckets['github-copilot'].recovery, 'canary');
  // a Berget-targeted dispatch is still allowed
  assert.equal((await pre(ctx, 'helm_crew_dispatch', { model: 'berget/x' }, agentOn('a', 'berget'))).kind, 'allow');
});

test('generic provider: no network, hint-driven, only a canary resume clears it', async () => {
  const path = freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  const hits0 = budgetHits;
  await ctx._waterfall('agent/request-error',
    failPayload('acme-s', 'acme', { ...rate429, providerRetryAfterMs: 90_000 }), async () => undefined);
  await tick();
  const svc = ctx._provided.get('quotaGuardian');
  let st = await svc.status();
  assert.equal(st.buckets.acme.blocked, true);
  assert.equal(st.buckets.acme.recovery, 'canary');
  assert.equal(st.blocked, false, 'berget untouched');

  // not due yet: a check neither polls a status endpoint nor releases
  await svc.checkNow();
  // a forced check polls the primary (berget) once; the acme bucket adds none
  assert.equal(budgetHits, hits0 + 1, 'no status call for a provider without an endpoint');
  assert.deepEqual(ctx._resumes, []);
  st = await svc.status();
  assert.equal(st.buckets.acme.blocked, true, 'time/unknown never means available');
  assert.equal(st.buckets.acme.statusErrorCategory, 'no-status-endpoint');

  // due: exactly one existing session is the canary, and success clears the bucket
  const disk = JSON.parse(readFileSync(path, 'utf8'));
  disk.buckets.acme.nextCheckAt = Date.now() - 1000;
  writeFileSync(path, JSON.stringify(disk));
  await ctx._waterfall('agent/request-error', failPayload('acme-t', 'acme'), async () => undefined);
  await tick();
  const d2 = JSON.parse(readFileSync(path, 'utf8'));
  d2.buckets.acme.nextCheckAt = Date.now() - 1000;
  writeFileSync(path, JSON.stringify(d2));
  const res = await svc.checkNow();
  assert.equal(ctx._resumes.length, 1, 'single-flight canary: one session');
  assert.equal(res.status.buckets.acme.blocked, false);
  assert.equal(res.status.buckets.acme.doneCount, 1);
  assert.equal(budgetHits, hits0 + 2, 'only the forced primary polls');
});

test('generic provider: a quota failure on the canary backs off and keeps the bucket blocked', async () => {
  const path = freshState();
  const ctx = makeCtx({ resumeThrows: Object.assign(new Error('429 Too Many Requests'), { code: 'RATE_LIMIT', status: 429 }) });
  plugin.apply(ctx);
  await tick();
  await ctx._waterfall('agent/request-error', failPayload('acme-s', 'acme'), async () => undefined);
  await tick();
  const disk = JSON.parse(readFileSync(path, 'utf8'));
  disk.buckets.acme.nextCheckAt = Date.now() - 1000;
  writeFileSync(path, JSON.stringify(disk));
  const svc = ctx._provided.get('quotaGuardian');
  const res = await svc.checkNow();
  const b = res.status.buckets.acme;
  assert.equal(ctx._resumes.length, 1);
  assert.equal(b.blocked, true);
  assert.ok(b.next > Date.now() + 60_000, 'conservative backoff');
  assert.equal(b.queuedCount, 1);
});

test('adapters: berget owns berget, copilot reads its allowance, everything else is generic', async () => {
  assert.equal(adapters.adapterFor('berget').id, 'berget');
  assert.equal(adapters.adapterFor('github-copilot').id, 'github-copilot');
  assert.equal(adapters.adapterFor('acme').id, 'generic');
  assert.deepEqual(await adapters.adapterFor('github-copilot').poll({}), { ok: false, errorCategory: 'no-token' });
  const g = await adapters.adapterFor('acme').poll({ bucket: { hints: { retryAfterMs: 5000 } } });
  assert.equal(g.ok, false);
  assert.equal(g.retryAfterMs, 5000);
  assert.equal(adapters.adapterFor('berget').canaryOnly, false);
  assert.equal(adapters.adapterFor('acme').canaryOnly, true);
});

test('migration: a single-breaker state moves losslessly into bucket berget', () => {
  const T = 1_000_000;
  const old = {
    version: 1, account: null, provider: 'berget', blocked: true,
    windows: {
      daily: { blocked: true, usedPercent: 100, resetAt: T + 5000, blockedAt: T, lastSuspectAt: null, lastResetSeenAt: null },
      weekly: { blocked: false, usedPercent: 12, resetAt: T + 9000, blockedAt: null, lastSuspectAt: null, lastResetSeenAt: T - 5 },
      monthly: { blocked: false, usedPercent: 3, resetAt: null, blockedAt: null, lastSuspectAt: null, lastResetSeenAt: null },
    },
    lastErrorCategory: 'quota', lastBlockAt: T, lastClearAt: T - 100, lastCheckAt: T + 1, nextCheckAt: T + 777,
    consecutivePollFailures: 2, pollBackoffLevel: 3,
    status: { ok: true, errorCategory: null, observedAt: T, seatId: 50, tier: 'berget_code', dailyResets: { limit: 5 } },
    queue: [{ key: 'ses-a::', sessionId: 'ses-a', workRef: null, provider: 'berget', state: 'queued', enqueuedAt: T, updatedAt: T, attempts: 0 },
      { key: 'ses-b::', sessionId: 'ses-b', workRef: null, provider: 'acme', state: 'done', enqueuedAt: T, updatedAt: T, attempts: 1 }],
    processedKeys: { 'ses-b::': 'done' },
    modelConstraints: { 'glm-x': { blocked: true, blockedAt: T, lastSuspectAt: T } },
    inflight: { key: 'ses-a::', instanceId: 'i', claimedAt: T, expiresAt: T + 120000 },
    leader: { instanceId: 'i', expiresAt: T + 5, acquiredAt: T },
    createdAt: T - 9, updatedAt: T,
  };
  const s = core.normalizeState(JSON.parse(JSON.stringify(old)), T + 10);
  assert.equal(s.version, 2);
  assert.deepEqual(Object.keys(s.buckets), ['berget']);
  const b = s.buckets.berget;
  assert.equal(b.blocked, true);
  assert.deepEqual(b.windows, { ...old.windows, daily: { ...old.windows.daily } });
  assert.equal(b.pollBackoffLevel, 3);
  assert.equal(b.nextCheckAt, T + 777);
  assert.equal(b.status.seatId, 50);
  assert.equal(b.modelConstraints['glm-x'].blocked, true);
  assert.equal(b.lastErrorCategory, 'quota');
  assert.deepEqual(s.queue.map((q) => q.bucket), ['berget', 'berget'], 'every legacy row binds to the one legacy breaker');
  assert.equal(s.processedKeys['ses-b::'], 'done');
  assert.equal(s.inflight.key, 'ses-a::');
  assert.equal(s.leader.instanceId, 'i');
  assert.equal(s.createdAt, T - 9);
  // legacy accessors still read the primary bucket
  assert.equal(s.blocked, true);
  assert.equal(s.windows.daily.blocked, true);
  // idempotent: serialize + re-normalize keeps the same bucket
  const again = core.normalizeState(JSON.parse(JSON.stringify(s)), T + 20);
  assert.deepEqual(again.buckets, s.buckets);
  // no flat breaker fields leak into the persisted shape (derived `blocked` aside)
  const flat = JSON.parse(JSON.stringify(s));
  for (const k of ['windows', 'modelConstraints', 'status', 'nextCheckAt', 'pollBackoffLevel']) assert.equal(k in flat, false, k);
});

test('restart rehydrate: per-bucket blocks and rows survive; a v1 file on disk is migrated in place', async () => {
  const path = freshState();
  const ctx1 = makeCtx();
  plugin.apply(ctx1);
  await tick();
  await ctx1._waterfall('agent/request-error', failPayload('cop-s', 'github-copilot'), async () => undefined);
  await bergetBlocked(ctx1);
  const before = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(before.version, 2);
  assert.equal(before.buckets['github-copilot'].blocked, true);

  const ctx2 = makeCtx();
  plugin.apply(ctx2);
  await tick(80);
  const st = await ctx2._provided.get('quotaGuardian').status();
  assert.equal(st.buckets['github-copilot'].blocked, true);
  assert.equal(st.buckets.berget.blocked, true);
  assert.equal(st.buckets['github-copilot'].queuedCount, 1);
  assert.equal((await pre(ctx2, 'helm_dispatch', { intent: 'x' }, agentOn('c', 'github-copilot'))).kind, 'deny');
  assert.equal((await pre(ctx2, 'helm_dispatch', { intent: 'x', model: 'acme/m' }, agentOn('c', 'github-copilot'))).kind, 'allow');
});

test('status is sanitized per bucket: structured facts only', async () => {
  freshState();
  const ctx = makeCtx();
  plugin.apply(ctx);
  await tick();
  await ctx._waterfall('agent/request-error',
    failPayload('s1', 'acme', { ...rate429, message: 'Bearer abc.def.ghi secret prompt text' }, { account: 'Team A' }), async () => undefined);
  await tick();
  const st = await ctx._provided.get('quotaGuardian').status();
  const json = JSON.stringify(st);
  assert.equal(/secret|Bearer|abc\.def/.test(json), false);
  assert.ok(st.buckets['acme/team-a'], 'operator alias account is part of the bucket key');
  assert.equal(st.buckets['acme/team-a'].account, 'team-a');
});

test.after(() => { srv.close(); });
