// Operator override: scoped, expiring, audited, revocable; operator-only routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { home, TOKEN, tick, copilotBody, makeWorld, boot, dispatchCopilot, callRoute } from './copilot-harness.mjs';
import { createOverrideStore, MAX_GRANT_MS, grantCovers } from '../override.js';

const OVERRIDE = join(home, '.dsh', 'quota-guardian-override.json');
const AUDIT = join(home, '.dsh', 'quota-guardian-audit.jsonl');
const auditLines = () => (existsSync(AUDIT) ? readFileSync(AUDIT, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const mode = (p) => statSync(p).mode & 0o777;

const HOST = '127.0.0.1:4501';
const operator = { host: HOST, origin: `http://${HOST}`, 'x-quota-guardian-operator': '1' };
const post = (ctx, body) => callRoute(ctx, '/api/quota-guardian/override', { method: 'POST', headers: operator, body });

async function pausedCtx(world = makeWorld()) {
  writeFileSync(OVERRIDE, JSON.stringify({ version: 1, grants: [] }));
  world.body = copilotBody({ entitlement: 300, remaining: 0 });
  const ctx = await boot(world);
  await ctx._provided.get('quotaGuardian').checkNow();
  return { ctx, world, svc: ctx._provided.get('quotaGuardian') };
}

// ── store ────────────────────────────────────────────────────────────────────

test('store: grant/revoke/expire write 0600 files and audit lines without secrets', async () => {
  let now = 1_000_000_000_000;
  const store = createOverrideStore({ clock: () => now });
  const a = await store.grant({ bucket: 'github-copilot', scope: { kind: 'hours', hours: 2 } });
  assert.equal(a.ok, true);
  assert.equal(a.grant.expiresAt, now + 2 * 3_600_000);
  assert.equal(mode(OVERRIDE), 0o600);
  assert.equal(mode(AUDIT), 0o600);
  assert.equal(JSON.parse(readFileSync(OVERRIDE, 'utf8')).version, 1);
  const b = await store.grant({ bucket: 'github-copilot', scope: { kind: 'session', sessionId: 's-1' } });
  assert.equal((await store.list()).length, 2);
  assert.deepEqual(await store.revoke(b.grant.id), { ok: true });
  assert.deepEqual(await store.revoke(b.grant.id), { ok: false, reason: 'not-found' });
  now += 3 * 3_600_000;
  assert.deepEqual(await store.list(), [], 'expired grant pruned');
  assert.equal(JSON.parse(readFileSync(OVERRIDE, 'utf8')).grants.length, 0);
  const events = auditLines().map((l) => l.event);
  assert.deepEqual(events.slice(-4), ['grant', 'grant', 'revoke', 'expire']);
  assert.equal(readFileSync(AUDIT, 'utf8').includes(TOKEN), false);
});

test('store: hard 24h cap on hours, until-reset capped to min(reset, 24h), bad input refused', async () => {
  const now = 2_000_000_000_000;
  const store = createOverrideStore({ clock: () => now });
  const h = await store.grant({ bucket: 'github-copilot', scope: { kind: 'hours', hours: 999 } });
  assert.equal(h.grant.expiresAt - now, MAX_GRANT_MS);
  const soon = await store.grant({ bucket: 'github-copilot', scope: { kind: 'until-reset' }, resetAt: now + 3_600_000 });
  assert.equal(soon.grant.expiresAt, now + 3_600_000);
  const far = await store.grant({ bucket: 'github-copilot', scope: { kind: 'until-reset' }, resetAt: now + 30 * 86_400_000 });
  assert.equal(far.grant.expiresAt - now, MAX_GRANT_MS);
  const unknown = await store.grant({ bucket: 'github-copilot', scope: { kind: 'until-reset' } });
  assert.equal(unknown.grant.expiresAt - now, MAX_GRANT_MS);
  assert.equal((await store.grant({ bucket: 'github-copilot', scope: { kind: 'hours', hours: -1 } })).reason, 'bad-hours');
  assert.equal((await store.grant({ bucket: 'github-copilot', scope: { kind: 'forever' } })).reason, 'bad-scope');
  assert.equal((await store.grant({ bucket: '../etc', scope: { kind: 'hours', hours: 1 } })).reason, 'bad-bucket');
  assert.equal((await store.grant({ bucket: 'github-copilot', scope: { kind: 'session' } })).reason, 'bad-session');
});

test('store: a hand-edited file cannot extend a grant past 24h; garbage file => no grants', async () => {
  const now = 3_000_000_000_000;
  const store = createOverrideStore({ clock: () => now });
  writeFileSync(OVERRIDE, JSON.stringify({ version: 1, grants: [{ id: 'x', bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 }, grantedAt: now, expiresAt: now + 10 * MAX_GRANT_MS }] }));
  assert.equal((await store.list())[0].expiresAt, now + MAX_GRANT_MS);
  writeFileSync(OVERRIDE, '{nope');
  assert.deepEqual(await store.list(), []);
  writeFileSync(OVERRIDE, JSON.stringify({ version: 1, grants: [] }));
});

test('grantCovers: session scope applies only to that session', () => {
  const g = [{ id: '1', bucket: 'github-copilot', scope: { kind: 'session', sessionId: 'A' }, grantedAt: 0, expiresAt: 10 }];
  assert.equal(grantCovers(g, 'github-copilot', 'A', 5), true);
  assert.equal(grantCovers(g, 'github-copilot', 'B', 5), false);
  assert.equal(grantCovers(g, 'github-copilot', null, 5), false);
  assert.equal(grantCovers(g, 'github-copilot', 'A', 10), false);
});

// ── routes ───────────────────────────────────────────────────────────────────

test('routes: missing Origin, cross-origin, and a missing operator header are all rejected', async () => {
  const { ctx } = await pausedCtx();
  const body = { bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } };
  const noOrigin = await callRoute(ctx, '/api/quota-guardian/override', { method: 'POST', headers: { host: HOST, 'x-quota-guardian-operator': '1' }, body });
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.json.reason, 'missing-origin');
  const cross = await callRoute(ctx, '/api/quota-guardian/override', { method: 'POST', headers: { ...operator, origin: 'https://evil.example' }, body });
  assert.equal(cross.status, 403);
  assert.equal(cross.json.reason, 'cross-origin');
  const noHeader = await callRoute(ctx, '/api/quota-guardian/override', { method: 'POST', headers: { host: HOST, origin: `http://${HOST}` }, body });
  assert.equal(noHeader.status, 403);
  assert.equal(noHeader.json.reason, 'missing-operator-header');
  const del = await callRoute(ctx, '/api/quota-guardian/override?id=x', { method: 'DELETE', url: '/api/quota-guardian/override?id=x', headers: { host: HOST } });
  assert.equal(del.status, 403);
  // nothing was granted
  const list = await callRoute(ctx, '/api/quota-guardian/override', { method: 'GET', headers: {} });
  assert.deepEqual(list.json.grants, []);
  await ctx.dispose();
});

test('routes: operator POST grants, GET lists sanitized, DELETE revokes; status shows grants', async () => {
  const { ctx, svc } = await pausedCtx();
  const g = await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 3 } });
  assert.equal(g.status, 200);
  assert.deepEqual(Object.keys(g.json.grant).sort(), ['bucket', 'expiresAt', 'grantedAt', 'id', 'scope']);
  const list = await callRoute(ctx, '/api/quota-guardian/override', { method: 'GET', headers: {} });
  assert.equal(list.json.grants.length, 1);
  const st = await svc.status();
  assert.equal(st.buckets['github-copilot'].overrides.length, 1);
  assert.equal(st.overrides[0].id, g.json.grant.id);
  assert.equal(JSON.stringify(st).includes(TOKEN), false);
  const id = g.json.grant.id;
  const del = await callRoute(ctx, `/api/quota-guardian/override?id=${id}`, { method: 'DELETE', url: `/api/quota-guardian/override?id=${id}`, headers: operator });
  assert.equal(del.status, 200);
  assert.equal((await svc.status()).overrides.length, 0);
  const again = await callRoute(ctx, `/api/quota-guardian/override?id=${id}`, { method: 'DELETE', url: `/api/quota-guardian/override?id=${id}`, headers: operator });
  assert.equal(again.status, 404);
  const bad = await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 0 } });
  assert.equal(bad.status, 400);
  await ctx.dispose();
});

// ── gate behavior under a grant ──────────────────────────────────────────────

test('gate: a bucket grant lets the paused bucket pass; revoke re-gates; real 429 is never lifted', async () => {
  const { ctx, svc } = await pausedCtx();
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny');
  const g = await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } });
  assert.notEqual((await dispatchCopilot(ctx)).kind, 'deny', 'granted');
  const id = g.json.grant.id;
  await callRoute(ctx, `/api/quota-guardian/override?id=${id}`, { method: 'DELETE', url: `/api/quota-guardian/override?id=${id}`, headers: operator });
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny', 'revoked');
  await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } });
  assert.notEqual((await dispatchCopilot(ctx)).kind, 'deny');
  await svc.recordFailure({ code: 'RATE_LIMIT', status: 429 }, { provider: 'github-copilot', sessionId: 'x' });
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny', 'a real 429 block is not lifted by a grant');
  await ctx.dispose();
});

test('gate: a session-scoped grant lifts the pause for that session only', async () => {
  const { ctx } = await pausedCtx();
  await post(ctx, { bucket: 'github-copilot', scope: { kind: 'session', sessionId: 'sess-ok' } });
  assert.notEqual((await dispatchCopilot(ctx, 'sess-ok')).kind, 'deny');
  assert.equal((await dispatchCopilot(ctx, 'sess-other')).kind, 'deny');
  await ctx.dispose();
});

test('gate: grants expire automatically (gate + status evaluate the clock) and are audited', async () => {
  const { ctx, svc, world } = await pausedCtx();
  const before = auditLines().length;
  await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } });
  assert.notEqual((await dispatchCopilot(ctx)).kind, 'deny');
  world.now += 2 * 3_600_000;
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny', 'expired at the gate');
  assert.equal((await svc.status()).overrides.length, 0);
  const events = auditLines().slice(before).map((l) => l.event);
  assert.deepEqual(events, ['grant', 'expire']);
  // until-reset grant + status-side expiry
  world.now += 0;
  await post(ctx, { bucket: 'github-copilot', scope: { kind: 'until-reset' } });
  assert.equal((await svc.status()).overrides.length, 1);
  world.now += MAX_GRANT_MS + 1000;
  assert.equal((await svc.status()).overrides.length, 0, 'expired at status');
  await ctx.dispose();
});

test('release: a bucket-wide grant releases the paused queue; allowance stays paused', async () => {
  const { ctx, svc } = await pausedCtx();
  await dispatchCopilot(ctx, 'q-1');
  await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } });
  await tick(100);
  assert.deepEqual(ctx._resumes, ['q-1']);
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'paused');
  await ctx.dispose();
});

test('no agent tool: nothing in the plugin registers a tool or exposes override on the service', async () => {
  const { ctx, svc } = await pausedCtx();
  assert.deepEqual(ctx._tools, []);
  assert.deepEqual(Object.keys(svc).sort(), ['checkNow', 'enqueue', 'recordFailure', 'status']);
  for (const f of ['index.js', 'override.js']) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.equal(/registerTool|ctx\.tool\(|tools\.register|defineTool/.test(src), false, f);
  }
  await ctx.dispose();
});

test('restart: grants survive in the file and status rehydrates them', async () => {
  const { ctx } = await pausedCtx();
  await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 4 } });
  await ctx.dispose();
  const w2 = makeWorld(); w2.mode = 401;
  const ctx2 = await boot(w2);
  const st = await ctx2._provided.get('quotaGuardian').status();
  assert.equal(st.overrides.length >= 1, true);
  await ctx2.dispose();
});
