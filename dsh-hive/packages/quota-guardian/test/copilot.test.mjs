// Copilot adapter + personal-allowance pause policy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { home, TOKEN, plugin, tick, copilotBody, makeWorld, boot, dispatchCopilot } from './copilot-harness.mjs';
import { copilotAdapter, normalizeCopilotAllowance } from '../adapters.js';
import { createState, getBucket, applyAllowance, allowanceState, isPaused, allowanceReserve, canRelease, enqueueResume, normalizeState } from '../core.js';
import { createOverrideStore } from '../override.js';

const POLICY = join(home, '.dsh', 'quota-guardian-policy.json');
const snapOf = (o) => ({ ok: true, allowance: normalizeCopilotAllowance(copilotBody(o)) });
const stateWith = () => { const st = createState(1000); return { st, b: getBucket(st, 'github-copilot') }; };

// ── adapter ──────────────────────────────────────────────────────────────────

test('adapter: 200 normalizes to numbers only; token is never in the result', async () => {
  const w = makeWorld();
  const r = await copilotAdapter.poll({ tokenProvider: async () => [TOKEN], fetchImpl: w.fetch });
  assert.equal(r.ok, true);
  assert.equal(r.allowance.entitlement, 300);
  assert.equal(r.allowance.remaining, 120);
  assert.equal(r.allowance.used, 180);
  assert.equal(r.allowance.resetAt, Date.parse('2027-01-01T00:00:00.000Z'));
  assert.equal(JSON.stringify(r).includes(TOKEN), false);
  assert.equal(w.auths[0], `Bearer ${TOKEN}`);
});

test('adapter: 401 falls through to the next candidate; all 401 -> auth', async () => {
  const seen = [];
  const f = async (u, init) => { seen.push(init.headers.Authorization); return seen.length === 1 ? { status: 401, headers: new Map(), json: async () => ({}) } : { status: 200, headers: new Map(), json: async () => copilotBody() }; };
  const r = await copilotAdapter.poll({ tokenProvider: async () => ['ghu_first_token_value', 'ghu_second_token_value'], fetchImpl: f });
  assert.equal(r.ok, true);
  assert.equal(seen.length, 2);
  const w = makeWorld(); w.mode = 401;
  assert.deepEqual(await copilotAdapter.poll({ tokenProvider: async () => [TOKEN], fetchImpl: w.fetch }), { ok: false, errorCategory: 'auth' });
});

test('adapter: no token / network / 429 / bad shape are categorized, never leak', async () => {
  assert.deepEqual(await copilotAdapter.poll({ tokenProvider: async () => [] }), { ok: false, errorCategory: 'no-token' });
  assert.deepEqual(await copilotAdapter.poll({ tokenProvider: async () => { throw new Error(TOKEN); } }), { ok: false, errorCategory: 'token-error' });
  const w = makeWorld(); w.mode = 'throw';
  const net = await copilotAdapter.poll({ tokenProvider: async () => [TOKEN], fetchImpl: w.fetch });
  assert.deepEqual(net, { ok: false, errorCategory: 'network' });
  w.mode = 429;
  const rl = await copilotAdapter.poll({ tokenProvider: async () => [TOKEN], fetchImpl: w.fetch });
  assert.equal(rl.errorCategory, 'rate-limit');
  assert.equal(rl.retryAfterMs, 120000);
  w.mode = 'ok'; w.body = { quota_snapshots: {} };
  assert.equal((await copilotAdapter.poll({ tokenProvider: async () => [TOKEN], fetchImpl: w.fetch })).errorCategory, 'bad-shape');
});

// ── pure policy ──────────────────────────────────────────────────────────────

test('policy: pause when remaining <= reserve; no pause with headroom', () => {
  assert.equal(allowanceReserve(300), 3);
  let { st, b } = stateWith();
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 4 }), 2000);
  assert.equal(isPaused(b), false);
  assert.equal(allowanceState(b), 'ok');
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 3 }), 3000);
  assert.equal(isPaused(b), true);
  assert.equal(b.allowance.reason, 'allowance-spent');
  assert.equal(b.blocked, false, 'paused is distinct from a 429 block');
  assert.deepEqual([b.allowance.entitlement, b.allowance.used, b.allowance.remaining], [300, 297, 3]);
});

test('policy: custom reserveFraction pauses at the custom reserve', () => {
  const { st, b } = stateWith();
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 30 }), 2000, { reserveFraction: 0.1 });
  assert.equal(isPaused(b), true);
});

test('policy: overage with headroom left is NOT a pause; a paused bucket releases via canary', () => {
  const { st, b } = stateWith();
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 200, overage: 2 }), 2000);
  assert.equal(isPaused(b), false, 'remaining is authoritative when present');
  assert.equal(allowanceState(b), 'ok');
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 0 }), 3000);
  assert.equal(isPaused(b), true);
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 150, overage: 2 }), 4000);
  assert.equal(isPaused(b), false);
  assert.equal(b.canaryPending, true, 'release goes through the canary path');
});

test('policy: overage with remaining absent pauses (the only spent signal left)', () => {
  const { st, b } = stateWith();
  const body = { quota_snapshots: { premium_interactions: { entitlement: 300, overage_count: 4, unlimited: false } } };
  const snap = { ok: true, allowance: normalizeCopilotAllowance(body) };
  assert.equal(snap.allowance.remaining, null);
  applyAllowance(st, b, snap, 2000);
  assert.equal(isPaused(b), true);
  assert.equal(b.allowance.reason, 'allowance-spent');
  assert.equal(b.allowance.known, true);
  // no overage and no remaining is still uninterpretable, i.e. unreadable
  const bare = { quota_snapshots: { premium_interactions: { entitlement: 300, unlimited: false } } };
  assert.equal(normalizeCopilotAllowance(bare), null);
});

test('policy: unreadable 29 min does not pause; 31 min pauses with allowance-unknown', () => {
  const { st, b } = stateWith();
  applyAllowance(st, b, { ok: false, errorCategory: 'network' }, 10_000);
  applyAllowance(st, b, { ok: false, errorCategory: 'network' }, 10_000 + 29 * 60_000);
  assert.equal(isPaused(b), false);
  assert.equal(allowanceState(b), 'allowance-unknown');
  assert.equal(b.allowance.firstUnreadableAt, 10_000);
  applyAllowance(st, b, { ok: false, errorCategory: 'network' }, 10_000 + 31 * 60_000);
  assert.equal(isPaused(b), true);
  assert.equal(b.allowance.reason, 'allowance-unknown');
  assert.equal(allowanceState(b), 'paused');
  assert.equal(b.allowance.firstUnreadableAt, 10_000, 'the run keeps its start');
});

test('policy: a successful read resets the unreadable run and releases an unknown pause at headroom', () => {
  const { st, b } = stateWith();
  applyAllowance(st, b, { ok: false, errorCategory: 'auth' }, 10_000);
  applyAllowance(st, b, { ok: false, errorCategory: 'auth' }, 10_000 + 31 * 60_000);
  assert.equal(isPaused(b), true);
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 0 }), 50_000 + 31 * 60_000);
  assert.equal(isPaused(b), true, 'read succeeds but still spent: stays paused');
  assert.equal(b.allowance.reason, 'allowance-spent');
  assert.equal(b.allowance.firstUnreadableAt, null);
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 200 }), 60_000 + 31 * 60_000);
  assert.equal(isPaused(b), false);
  assert.equal(b.canaryPending, true);
  // a fresh unreadable run restarts the 30-minute clock from its own first failure
  applyAllowance(st, b, { ok: false, errorCategory: 'auth' }, 100_000 + 31 * 60_000);
  assert.equal(isPaused(b), false, 'new run: no pause yet');
  assert.equal(b.allowance.firstUnreadableAt, 100_000 + 31 * 60_000);
});

test('policy: firstUnreadableAt survives a persisted round trip (restart)', () => {
  const { st, b } = stateWith();
  applyAllowance(st, b, { ok: false, errorCategory: 'network' }, 10_000);
  const back = normalizeState(JSON.parse(JSON.stringify(st)), 99_000);
  const b2 = getBucket(back, 'github-copilot');
  assert.equal(b2.allowance.firstUnreadableAt, 10_000);
  applyAllowance(back, b2, { ok: false, errorCategory: 'network' }, 10_000 + 31 * 60_000);
  assert.equal(isPaused(b2), true, 'the run started before the restart still counts');
});

test('policy: raised entitlement or reset lifts the pause and arms a canary', () => {
  const { st, b } = stateWith();
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 0 }), 2000);
  assert.equal(isPaused(b), true);
  applyAllowance(st, b, snapOf({ entitlement: 600, remaining: 300 }), 3000);
  assert.equal(isPaused(b), false);
  assert.equal(b.canaryPending, true);
  applyAllowance(st, b, snapOf({ entitlement: 600, remaining: 0 }), 4000);
  assert.equal(isPaused(b), true);
  assert.equal(b.canaryPending, false);
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 300 }), 5000);
  assert.equal(isPaused(b), false);
});

test('policy: unreadable => allowance-unknown, no new pause; an existing pause sticks', () => {
  const { st, b } = stateWith();
  applyAllowance(st, b, { ok: false, errorCategory: 'auth' }, 2000);
  assert.equal(allowanceState(b), 'allowance-unknown');
  assert.equal(isPaused(b), false);
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 0 }), 3000);
  applyAllowance(st, b, { ok: false, errorCategory: 'network' }, 4000);
  assert.equal(isPaused(b), true);
  assert.equal(allowanceState(b), 'paused');
  assert.equal(b.allowance.known, false);
  assert.equal(b.allowance.remaining, 0, 'last known numbers kept');
});

test('policy: a paused bucket never releases queued work', () => {
  const { st, b } = stateWith();
  enqueueResume(st, { sessionId: 's1', provider: 'github-copilot', bucket: b.key }, 1500);
  assert.equal(canRelease(st, 2000, { bucket: b, canaryOnly: true }).ok, true);
  applyAllowance(st, b, snapOf({ entitlement: 300, remaining: 0 }), 2000);
  assert.deepEqual(canRelease(st, 2000, { bucket: b, canaryOnly: true }), { ok: false, reason: 'allowance-spent' });
});

// ── plugin: pause, gate, release ─────────────────────────────────────────────

test('plugin: spent allowance pauses the bucket, gates automated work, leaves others alone', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 2 });
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  await svc.checkNow();
  const st = await svc.status();
  const b = st.buckets['github-copilot'];
  assert.equal(b.gate, 'paused');
  assert.equal(b.allowanceState, 'paused');
  assert.equal(b.blocked, false);
  assert.deepEqual([b.allowance.entitlement, b.allowance.used, b.allowance.remaining], [300, 298, 2]);
  assert.equal(b.allowance.resetAt, Date.parse('2027-01-01T00:00:00.000Z'));
  assert.deepEqual(b.policy, { state: 'paused', reserveFraction: 0.01 });
  assert.equal(JSON.stringify(st).includes(TOKEN), false, 'status carries no token');

  const d = await dispatchCopilot(ctx);
  assert.equal(d.kind, 'deny');
  assert.equal(d.info.code, 'QUOTA_GUARD_QUEUED');
  assert.match(d.reason, /paused by quota/);
  // another provider and a read-only tool are not affected
  const berget = await ctx._waterfall('tools/pre-execute', { name: 'hive_dispatch', arguments: { model: 'berget/x', prompt: 'p' }, agent: { id: 'c2', session: { id: 'c2' } } }, async () => ({ kind: 'allow' }));
  assert.notEqual(berget.kind, 'deny');
  const ro = await ctx._waterfall('tools/pre-execute', { name: 'hive_children', arguments: {}, agent: { id: 'c1', session: { id: 'c1' } } }, async () => ({ kind: 'allow' }));
  assert.notEqual(ro.kind, 'deny');
  const row = JSON.parse(readFileSync(process.env.DSH_QUOTA_GUARDIAN_STATE, 'utf8')).queue.find((q) => q.errorCategory === 'allowance-spent');
  assert.equal(row.bucket, 'github-copilot');
  await ctx.dispose();
});

test('plugin: headroom => no pause and dispatch passes', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 100 });
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  await svc.checkNow();
  const b = (await svc.status()).buckets['github-copilot'];
  assert.equal(b.gate, 'open');
  assert.equal(b.allowanceState, 'ok');
  assert.notEqual((await dispatchCopilot(ctx)).kind, 'deny');
  await ctx.dispose();
});

test('plugin: raised entitlement mid-pause releases the queue exactly once (canary, then gradual)', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 0 });
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  await svc.checkNow();
  await dispatchCopilot(ctx, 'sess-A');
  await dispatchCopilot(ctx, 'sess-B');
  assert.equal((await svc.status()).buckets['github-copilot'].queuedCount, 2);
  let r = await svc.checkNow();
  assert.deepEqual(r.released || [], [], 'still paused: nothing released');
  assert.equal(ctx._resumes.length, 0);

  w.body = copilotBody({ entitlement: 600, remaining: 300 });
  // the poll cadence is 5 min; checkNow is the forced poll
  r = await svc.checkNow();
  assert.equal(r.released.length, 1, 'canary: one session');
  assert.equal(ctx._resumes.length, 1);
  r = await svc.checkNow();
  assert.equal(r.released.length, 1, 'gradual: next one');
  r = await svc.checkNow();
  assert.equal((r.released || []).length, 0);
  assert.deepEqual([...ctx._resumes].sort(), ['sess-A', 'sess-B'], 'each session resumed exactly once');
  await ctx.dispose();
});

test('plugin: reset (remaining restored) releases the queue', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 0 });
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  await svc.checkNow();
  await dispatchCopilot(ctx, 'sess-R');
  w.body = copilotBody({ entitlement: 300, remaining: 300, reset: '2027-02-01T00:00:00.000Z' });
  const r = await svc.checkNow();
  assert.equal(r.released.length, 1);
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'open');
  await ctx.dispose();
});

test('plugin: unreadable endpoint => allowance-unknown, no new pause, never claims headroom', async () => {
  const w = makeWorld(); w.mode = 401;
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  await svc.checkNow();
  const b = (await svc.status()).buckets['github-copilot'];
  assert.equal(b.allowanceState, 'allowance-unknown');
  assert.equal(b.policy.state, 'allowance-unknown');
  assert.equal(b.gate, 'open');
  assert.equal(b.allowance.entitlement, null);
  assert.notEqual((await dispatchCopilot(ctx)).kind, 'deny', 'existing flows are not paused by a read failure');
  await ctx.dispose();
});

test('plugin: an existing pause sticks through unreadable polls and a restart', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 0 });
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  await svc.checkNow();
  w.mode = 'throw';
  await svc.checkNow();
  let b = (await svc.status()).buckets['github-copilot'];
  assert.equal(b.gate, 'paused');
  assert.equal(b.allowance.known, false);
  await ctx.dispose();
  await tick(50);
  // restart on the same state file, endpoint still unreadable
  const ctx2 = (await import('./copilot-harness.mjs')).makeCtx(w);
  plugin.apply(ctx2);
  await tick(80);
  b = (await ctx2._provided.get('quotaGuardian').status()).buckets['github-copilot'];
  assert.equal(b.gate, 'paused', 'rehydrated pause');
  assert.equal((await dispatchCopilot(ctx2)).kind, 'deny');
  await ctx2.dispose();
});

test('plugin: a real Copilot 429 is a hard block (not paused), with Retry-After honored', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 200 });
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  await svc.checkNow();
  await svc.recordFailure({ code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: 90_000 }, { provider: 'github-copilot', sessionId: 'sess-429' });
  const b = (await svc.status()).buckets['github-copilot'];
  assert.equal(b.blocked, true);
  assert.equal(b.gate, 'blocked');
  assert.equal(b.recovery, 'canary');
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny');
  await ctx.dispose();
});

test('plugin: reserveFraction comes from the operator policy file; invalid file => defaults', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 20 });
  writeFileSync(POLICY, JSON.stringify({ version: 1, copilot: { reserveFraction: 0.1 } }));
  let ctx = await boot(w);
  await ctx._provided.get('quotaGuardian').checkNow();
  let b = (await ctx._provided.get('quotaGuardian').status()).buckets['github-copilot'];
  assert.equal(b.gate, 'paused');
  assert.equal(b.policy.reserveFraction, 0.1);
  assert.equal(b.allowance.reserve, 30);
  await ctx.dispose();
  writeFileSync(POLICY, '{not json');
  ctx = await boot(w);
  await ctx._provided.get('quotaGuardian').checkNow();
  b = (await ctx._provided.get('quotaGuardian').status()).buckets['github-copilot'];
  assert.equal(b.gate, 'open');
  assert.equal(b.policy.reserveFraction, 0.01);
  await ctx.dispose();
  writeFileSync(POLICY, JSON.stringify({ version: 2, copilot: { reserveFraction: 0.9 } }));
  ctx = await boot(w);
  await ctx._provided.get('quotaGuardian').checkNow();
  assert.equal((await ctx._provided.get('quotaGuardian').status()).buckets['github-copilot'].policy.reserveFraction, 0.01);
  await ctx.dispose();
  writeFileSync(POLICY, JSON.stringify({ version: 1, copilot: {} }));
});

// ── plugin: allowance-unknown (unreadable > 30 min) ─────────────────────────

test('plugin: unreadable allowance pauses as allowance-unknown after 30 min, releases on a good read, rehydrates', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 200 });
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  // base the fake clock on real time: the leader lease and background timers use Date.now()
  const T = Date.now();
  w.now = T;
  await svc.checkNow();
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'open');
  await dispatchCopilot(ctx, 'sess-U');
  // the run starts at the first FAILED poll, one minute after the good read
  w.mode = 'throw';
  w.now = T + 60_000;
  await svc.checkNow();
  w.now = T + 30 * 60_000; // 29 min unreadable
  await svc.checkNow();
  let b = (await svc.status()).buckets['github-copilot'];
  assert.equal(b.gate, 'open', '29 min unreadable: no pause');
  assert.equal(b.allowanceState, 'allowance-unknown');
  w.now = T + 32 * 60_000; // 31 min unreadable
  await svc.checkNow();
  b = (await svc.status()).buckets['github-copilot'];
  assert.equal(b.gate, 'paused');
  assert.equal(b.allowanceReason, 'allowance-unknown');
  assert.equal(b.unreadableSinceMs, T + 60_000, 'start of the run is the first failed poll');
  const raw = JSON.stringify(await svc.status());
  assert.equal(raw.includes(TOKEN), false);
  // recovery on this live instance: the endpoint reads again with headroom
  w.mode = 'ok';
  w.now = T + 40 * 60_000;
  await svc.checkNow();
  b = (await svc.status()).buckets['github-copilot'];
  assert.equal(b.gate, 'open');
  assert.equal(b.unreadableSinceMs, null);
  assert.equal(b.allowanceReason, null);
  // a fresh unreadable run from here must not pause before its own 30 min
  w.mode = 'throw';
  w.now = T + 41 * 60_000;
  await svc.checkNow();
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'open');
  w.now = T + 72 * 60_000;
  await svc.checkNow();
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'paused');
  w.mode = 'ok';
  w.now = T + 73 * 60_000;
  await svc.checkNow();
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'open');
  // a new unreadable run starts at its first failed poll (T+74m); it is 36 min old at T+110m
  w.mode = 'throw';
  w.now = T + 74 * 60_000;
  await svc.checkNow();
  w.now = T + 110 * 60_000;
  await svc.checkNow();
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'paused');
  await ctx.dispose();
  // the lease is released by the old instance on dispose; let that write land first
  await tick(300);
  const ctx2 = (await import('./copilot-harness.mjs')).makeCtx(w);
  plugin.apply(ctx2);
  await tick(80);
  const svc2 = ctx2._provided.get('quotaGuardian');
  b = (await svc2.status()).buckets['github-copilot'];
  assert.equal(b.gate, 'paused', 'rehydrated allowance-unknown pause');
  assert.equal(b.unreadableSinceMs, T + 74 * 60_000, 'firstUnreadableAt kept across restart');
  assert.equal((await dispatchCopilot(ctx2, 'sess-U2')).kind, 'deny');
  await ctx2.dispose();
});

test('plugin: an operator bucket grant passes the allowance-unknown pause; a session grant passes one session', async () => {
  const w = makeWorld(); w.body = copilotBody({ entitlement: 300, remaining: 200 });
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  const T2 = Date.now();
  w.now = T2;
  await svc.checkNow();
  w.mode = 'throw';
  w.now = T2 + 60_000;
  await svc.checkNow();
  w.now = T2 + 32 * 60_000;
  await svc.checkNow();
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'paused');
  const store = createOverrideStore({ clock: () => w.now });
  await store.grant({ bucket: 'github-copilot', scope: { kind: 'session', sessionId: 'sess-G' } });
  assert.notEqual((await dispatchCopilot(ctx, 'sess-G')).kind, 'deny', 'session grant passes');
  assert.equal((await dispatchCopilot(ctx, 'sess-other')).kind, 'deny', 'other sessions still gated');
  await store.grant({ bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } });
  assert.notEqual((await dispatchCopilot(ctx, 'sess-other')).kind, 'deny', 'bucket grant passes everyone');
  await ctx.dispose();
});

test('plugin: overage_count with remaining absent pauses; with remaining present it does not', async () => {
  const w = makeWorld();
  w.body = { quota_snapshots: { premium_interactions: { entitlement: 300, overage_count: 3, unlimited: false } } };
  const ctx = await boot(w);
  const svc = ctx._provided.get('quotaGuardian');
  await svc.checkNow();
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'paused');
  await ctx.dispose();
  const w2 = makeWorld(); w2.body = copilotBody({ entitlement: 300, remaining: 250, overage: 3 });
  const ctx2 = await boot(w2);
  await ctx2._provided.get('quotaGuardian').checkNow();
  assert.equal((await ctx2._provided.get('quotaGuardian').status()).buckets['github-copilot'].gate, 'open');
  await ctx2.dispose();
});
