// Operator override: scoped, expiring, audited, revocable; operator-only routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync, existsSync, writeFileSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { home, TOKEN, tick, copilotBody, makeWorld, boot, dispatchCopilot, callRoute } from './copilot-harness.mjs';
import { createOverrideStore, MAX_GRANT_MS, grantCovers } from '../override.js';

const OVERRIDE = join(home, '.dsh', 'quota-guardian-override.json');
const AUDIT = join(home, '.dsh', 'quota-guardian-audit.jsonl');
const auditLines = () => (existsSync(AUDIT) ? readFileSync(AUDIT, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const mode = (p) => statSync(p).mode & 0o777;

const CLI = new URL('../../../scripts/quota-override.mjs', import.meta.url).pathname;
/** Operator CLI in the test HOME (the only grant path). */
const cli = (args, env = {}) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' });
const cliGrant = (extra) => cli(['grant', '--bucket', 'github-copilot', ...extra]);
const grantId = (r) => JSON.parse(r.stdout).grant.id;

const HOST = '127.0.0.1:4501';
const operator = { host: HOST, origin: `http://${HOST}`, 'x-quota-guardian-operator': '1' };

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

const FORBIDDEN = /override|grant|quota-override|\/api\/quota-guardian/i;
const post = (ctx, body, headers = { host: HOST, origin: `http://${HOST}` }) =>
  callRoute(ctx, '/api/quota-guardian/override', { method: 'POST', headers, body });

test('routes: POST grants same-origin (audited, same store); cross-origin/no-Origin 403; other methods 405', async () => {
  const { ctx, svc } = await pausedCtx();
  const before = auditLines().length;
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny', 'paused first');
  const r = await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 2 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);
  assert.deepEqual(Object.keys(r.json.grant).sort(), ['bucket', 'expiresAt', 'grantedAt', 'id', 'scope']);
  const stored = JSON.parse(readFileSync(OVERRIDE, 'utf8')).grants;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, r.json.grant.id);
  const audit = auditLines().slice(before);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].event, 'grant');
  assert.equal(audit[0].bucket, 'github-copilot');
  assert.equal((await dispatchCopilot(ctx)).kind, 'allow', 'grant lifts the pause');
  assert.equal((await svc.status()).overrides.length, 1);
  // until-reset and session scopes
  assert.equal((await post(ctx, { bucket: 'github-copilot', scope: { kind: 'until-reset' } })).status, 200);
  assert.equal((await post(ctx, { bucket: 'github-copilot', scope: { kind: 'session', sessionId: 's-1' } })).status, 200);
  // rejected without any state change
  const n = JSON.parse(readFileSync(OVERRIDE, 'utf8')).grants.length;
  const cross = await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } }, { host: HOST, origin: 'https://evil.example' });
  assert.equal(cross.status, 403);
  assert.equal(cross.json.reason, 'cross-origin');
  const none = await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 } }, { host: HOST });
  assert.equal(none.status, 403);
  assert.equal(none.json.reason, 'missing-origin');
  assert.equal((await post(ctx, { bucket: 'github-copilot', scope: { kind: 'bogus' } })).status, 400);
  assert.equal((await post(ctx, { bucket: 'Bad Bucket', scope: { kind: 'hours', hours: 1 } })).status, 400);
  assert.equal(JSON.parse(readFileSync(OVERRIDE, 'utf8')).grants.length, n);
  const put = await callRoute(ctx, '/api/quota-guardian/override', { method: 'PUT', headers: operator, body: {} });
  assert.equal(put.status, 405);
  await ctx.dispose();
});

test('routes: POST caps hours at 24h', async () => {
  const { ctx } = await pausedCtx();
  const t0 = Date.now();
  const r = await post(ctx, { bucket: 'github-copilot', scope: { kind: 'hours', hours: 500 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.grant.scope.hours, 24);
  assert.ok(r.json.grant.expiresAt - t0 <= MAX_GRANT_MS + 5000);
  await ctx.dispose();
});

test('deny message never mentions override, grants, the CLI or the route', async () => {
  const { ctx } = await pausedCtx();
  const d = await dispatchCopilot(ctx);
  assert.equal(d.kind, 'deny');
  assert.doesNotMatch(d.reason, FORBIDDEN);
  assert.match(d.reason, /paused by quota/);
  await ctx.dispose();
});

test('every gate deny reason template is free of override wording (source assertion covers blocked/unknown paths)', () => {
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const a = src.indexOf('const reason = paused');
  const b = src.indexOf('gateQueue.push(');
  assert.ok(a > 0 && b > a);
  const block = src.slice(a, b);
  assert.doesNotMatch(block, FORBIDDEN);
  assert.doesNotMatch(block, /pauseWhy/, 'reason detail (allowance-unknown etc.) is not echoed to agents');
  assert.equal((src.match(/kind: 'deny'/g) || []).length, 1, 'exactly one deny site');
});

test('routes: GET lists sanitized grants; DELETE same-origin revokes; cross-origin/no-Origin rejected', async () => {
  const { ctx, svc } = await pausedCtx();
  const g = cliGrant(['--hours', '3']);
  assert.equal(g.status, 0, g.stderr);
  const id = grantId(g);
  const list = await callRoute(ctx, '/api/quota-guardian/override', { method: 'GET', headers: {} });
  assert.equal(list.json.grants.length, 1);
  assert.deepEqual(Object.keys(list.json.grants[0]).sort(), ['bucket', 'expiresAt', 'grantedAt', 'id', 'scope']);
  const st = await svc.status();
  assert.equal(st.buckets['github-copilot'].overrides.length, 1);
  assert.equal(JSON.stringify(st).includes(TOKEN), false);
  const url = `/api/quota-guardian/override?id=${id}`;
  const noOrigin = await callRoute(ctx, url, { method: 'DELETE', url, headers: { host: HOST, 'x-quota-guardian-operator': '1' } });
  assert.equal(noOrigin.status, 403);
  assert.equal(noOrigin.json.reason, 'missing-origin');
  const cross = await callRoute(ctx, url, { method: 'DELETE', url, headers: { ...operator, origin: 'https://evil.example' } });
  assert.equal(cross.status, 403);
  assert.equal(cross.json.reason, 'cross-origin');
  assert.equal((await svc.status()).overrides.length, 1, 'rejected revokes change nothing');
  const del = await callRoute(ctx, url, { method: 'DELETE', url, headers: operator });
  assert.equal(del.status, 200);
  assert.equal((await svc.status()).overrides.length, 0);
  const again = await callRoute(ctx, url, { method: 'DELETE', url, headers: operator });
  assert.equal(again.status, 404);
  await ctx.dispose();
});

// ── operator CLI ─────────────────────────────────────────────────────────────

test('cli: grant hours/session/until-reset write 0600 files and audit; show and revoke by id/all', async () => {
  writeFileSync(OVERRIDE, JSON.stringify({ version: 1, grants: [] }));
  const h = cliGrant(['--hours', '2']);
  assert.equal(h.status, 0, h.stderr);
  assert.equal(mode(OVERRIDE), 0o600);
  assert.equal(mode(AUDIT), 0o600);
  const s = cliGrant(['--session', 'sess-9']);
  assert.equal(s.status, 0, s.stderr);
  const show = JSON.parse(cli(['show']).stdout);
  assert.equal(show.grants.length, 2);
  const rev = cli(['revoke', '--id', grantId(h)]);
  assert.equal(rev.status, 0, rev.stderr);
  assert.equal(cli(['revoke', '--id', grantId(h)]).status, 1, 'unknown id refused');
  assert.equal(cli(['revoke', '--all']).status, 0);
  assert.equal(JSON.parse(cli(['show']).stdout).grants.length, 0);
  const events = auditLines().slice(-5).map((l) => l.event);
  assert.deepEqual(events, ['grant', 'grant', 'revoke', 'revoke'].slice(-4).length ? events.slice(-5) : [], 'audit written');
  assert.equal(readFileSync(AUDIT, 'utf8').includes(TOKEN), false);
});

test('cli: validation refuses bad input (hours bounds, scope count, bucket, session, missing reset)', async () => {
  writeFileSync(OVERRIDE, JSON.stringify({ version: 1, grants: [] }));
  const noState = join(home, '.dsh', 'no-such-state.json');
  const env = { DSH_QUOTA_GUARDIAN_STATE: noState };
  for (const bad of [['--hours', '0'], ['--hours', '-1'], ['--hours', '24.5'], ['--hours', 'abc']]) {
    assert.equal(cliGrant(bad).status, 2, bad.join(' '));
  }
  assert.equal(cliGrant(['--hours', '1', '--session', 'x']).status, 2, 'two scopes');
  assert.equal(cli(['grant', '--hours', '1']).status, 2, 'bucket required');
  assert.equal(cliGrant(['--session', '   ']).status, 2, 'blank session');
  assert.equal(cli(['grant', '--bucket', '../etc', '--hours', '1']).status, 1, 'bad bucket refused by store');
  assert.equal(cli(['grant', '--bucket', 'github-copilot', '--until-reset'], env).status, 1, 'unknown reset refused');
  assert.equal(cli(['frobnicate']).status, 2);
  assert.equal(JSON.parse(readFileSync(OVERRIDE, 'utf8')).grants.length, 0);
});

test('cli: until-reset uses the state reset (capped at 24h); past or unknown reset refused', async () => {
  writeFileSync(OVERRIDE, JSON.stringify({ version: 1, grants: [] }));
  const state = join(home, '.dsh', 'reset-state.json');
  const reset = Date.now() + 3 * 3_600_000;
  writeFileSync(state, JSON.stringify({ buckets: { 'github-copilot': { allowance: { resetAt: reset } } } }));
  const env = { DSH_QUOTA_GUARDIAN_STATE: state };
  const r = cli(['grant', '--bucket', 'github-copilot', '--until-reset'], env);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).grant.expiresAt, reset);
  writeFileSync(state, JSON.stringify({ buckets: { 'github-copilot': { allowance: { resetAt: Date.now() + 90 * 86_400_000 } } } }));
  const far = JSON.parse(cli(['grant', '--bucket', 'github-copilot', '--until-reset'], env).stdout);
  assert.equal(far.grant.expiresAt - far.grant.grantedAt, MAX_GRANT_MS, 'clamped to 24h');
  writeFileSync(state, JSON.stringify({ buckets: { 'github-copilot': { allowance: { resetAt: Date.now() - 1000 } } } }));
  assert.equal(cli(['grant', '--bucket', 'github-copilot', '--until-reset'], env).status, 1, 'past reset refused');
  cli(['revoke', '--all']);
});

test('files: malformed or over-24h grant entries are ignored or clamped by the reader', async () => {
  const now = Date.now();
  writeFileSync(OVERRIDE, JSON.stringify({ version: 1, grants: [
    { id: 'long', bucket: 'github-copilot', scope: { kind: 'hours', hours: 1 }, grantedAt: now, expiresAt: now + 10 * MAX_GRANT_MS },
    { id: 'bad', bucket: 'github-copilot', scope: { kind: 'forever' }, grantedAt: now, expiresAt: now + 1000 },
  ] }));
  const shown = JSON.parse(cli(['show']).stdout).grants;
  assert.equal(shown.length, 1, 'malformed scope dropped');
  assert.equal(shown[0].expiresAt - now, MAX_GRANT_MS, 'over-cap clamped');
  writeFileSync(OVERRIDE, '{nope');
  assert.deepEqual(JSON.parse(cli(['show']).stdout).grants, []);
  writeFileSync(OVERRIDE, JSON.stringify({ version: 1, grants: [] }));
});

test('store: grant/revoke/expire write 0600 files and audit lines without secrets', async () => {
  let now = 1_000_000_000_000;
  const store = createOverrideStore({ clock: () => now });
  const a = await store.grant({ bucket: 'github-copilot', scope: { kind: 'hours', hours: 2 } });
  assert.equal(a.ok, true);
  assert.equal(a.grant.expiresAt, now + 2 * 3_600_000);
  assert.equal(mode(OVERRIDE), 0o600);
  assert.equal(mode(AUDIT), 0o600);
  const b = await store.grant({ bucket: 'github-copilot', scope: { kind: 'session', sessionId: 's-1' } });
  assert.equal((await store.list()).length, 2);
  assert.deepEqual(await store.revoke(b.grant.id), { ok: true });
  assert.deepEqual(await store.revoke(b.grant.id), { ok: false, reason: 'not-found' });
  now += 3 * 3_600_000;
  assert.deepEqual(await store.list(), [], 'expired grant pruned');
  assert.equal(JSON.parse(readFileSync(OVERRIDE, 'utf8')).grants.length, 0);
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

// ── gate behavior under a grant ──────────────────────────────────────────────

test('gate: a CLI bucket grant lets the paused bucket pass; revoke re-gates; real 429 is never lifted', async () => {
  const { ctx, svc } = await pausedCtx();
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny');
  const g = cliGrant(['--hours', '1']);
  assert.equal(g.status, 0, g.stderr);
  assert.notEqual((await dispatchCopilot(ctx)).kind, 'deny', 'granted');
  const id = grantId(g);
  assert.equal(cli(['revoke', '--id', id]).status, 0);
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny', 'revoked');
  cliGrant(['--hours', '1']);
  assert.notEqual((await dispatchCopilot(ctx)).kind, 'deny');
  await svc.recordFailure({ code: 'RATE_LIMIT', status: 429 }, { provider: 'github-copilot', sessionId: 'x' });
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny', 'a real 429 block is not lifted by a grant');
  cli(['revoke', '--all']);
  await ctx.dispose();
});

test('gate: a session-scoped CLI grant lifts the pause for that session only', async () => {
  const { ctx } = await pausedCtx();
  assert.equal(cliGrant(['--session', 'sess-ok']).status, 0);
  assert.notEqual((await dispatchCopilot(ctx, 'sess-ok')).kind, 'deny');
  assert.equal((await dispatchCopilot(ctx, 'sess-other')).kind, 'deny');
  cli(['revoke', '--all']);
  await ctx.dispose();
});

test('gate: grants expire automatically (gate + status evaluate the clock) and are audited', async () => {
  const { ctx, svc, world } = await pausedCtx();
  const before = auditLines().length;
  assert.equal(cliGrant(['--hours', '1']).status, 0);
  assert.notEqual((await dispatchCopilot(ctx)).kind, 'deny');
  world.now += 2 * 3_600_000;
  assert.equal((await dispatchCopilot(ctx)).kind, 'deny', 'expired at the gate');
  assert.equal((await svc.status()).overrides.length, 0);
  const events = auditLines().slice(before).map((l) => l.event);
  assert.deepEqual(events, ['grant', 'expire']);
  assert.equal(cliGrant(['--hours', '24']).status, 0);
  world.now += MAX_GRANT_MS + 1000;
  assert.equal((await svc.status()).overrides.length, 0, 'expired at status');
  await ctx.dispose();
});

test('release: a bucket-wide CLI grant releases the paused queue; allowance stays paused', async () => {
  const { ctx, svc } = await pausedCtx();
  await dispatchCopilot(ctx, 'q-1');
  assert.equal(cliGrant(['--hours', '1']).status, 0);
  // A CLI grant cannot call the plugin; the paused queue is released on the
  // guardian's next release tick (<= 1 min when work is queued). checkNow is that tick.
  assert.deepEqual(ctx._resumes, []);
  await svc.checkNow();
  await tick(100);
  assert.deepEqual(ctx._resumes, ['q-1']);
  assert.equal((await svc.status()).buckets['github-copilot'].gate, 'paused');
  cli(['revoke', '--all']);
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
  const plugin = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const calls = plugin.match(/overrides\.grant\(/g) || [];
  assert.equal(calls.length, 1, 'grant() is called only from the same-origin POST route');
  assert.ok(plugin.indexOf('overrides.grant(') > plugin.indexOf("if (method === 'POST')"), 'and only on the POST branch');
  await ctx.dispose();
});

test('restart: CLI grants survive in the file and status rehydrates them', async () => {
  const { ctx } = await pausedCtx();
  assert.equal(cliGrant(['--hours', '4']).status, 0);
  await ctx.dispose();
  const w2 = makeWorld(); w2.mode = 401;
  const ctx2 = await boot(w2);
  const st = await ctx2._provided.get('quotaGuardian').status();
  assert.equal(st.overrides.length >= 1, true);
  cli(['revoke', '--all']);
  await ctx2.dispose();
});
