// dsh-berget-refresh — single-writer + service tests (WI-126).
//
// HOME is redirected to a temp dir BEFORE the module import so STATE_FILE /
// AUTH_JSON / the lock file land in the sandbox; global fetch is stubbed so no
// test ever touches Berget. The catalog sync spawned at boot resolves the
// repo script, which refuses (no profile files under the temp home) — verify
// nothing leaked into the real $DSH_HOME at the end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'berget-refresh-test-'));
process.env.HOME = home;
const DSH = join(home, '.dsh');
mkdirSync(DSH, { recursive: true, mode: 0o700 });
mkdirSync(join(home, '.local', 'share', 'opencode'), { recursive: true });

const STATE_FILE = join(DSH, 'berget-credentials.json');
const AUTH_JSON = join(home, '.local', 'share', 'opencode', 'auth.json');
const LOCK_FILE = STATE_FILE + '.lock';

const plugin = await import('../index.js');
const { acquireLock } = plugin;

const DAY = 24 * 60 * 60 * 1000;
const ACCESS_NEW = 'access-token-value-long-enough-for-tests';
const ACCESS_NEWER = 'access-token-value-newer-still-for-tests';
const REFRESH_ONE = 'refresh-token-one-long-enough-for-tests';
const REFRESH_TWO = 'refresh-token-two-long-enough-for-tests';

function writeState(refresh, access, expires) {
  writeFileSync(STATE_FILE, JSON.stringify({ type: 'oauth', refresh, access, expires, updatedAt: new Date().toISOString() }), { mode: 0o600 });
}

function makeCtx(overrides = {}) {
  const ctx = {
    store: new Map(),
    setCalls: [],
    unsetCalls: [],
    provideCalls: [],
    errors: [],
    warns: [],
    infos: [],
    effects: [],
    logger: {
      info: (...a) => ctx.infos.push(a.join(' ')),
      warn: (...a) => ctx.warns.push(a.join(' ')),
      error: (...a) => ctx.errors.push(a.join(' ')),
    },
    get(name) {
      if (name === 'credentials') {
        return {
          set: async (ref, value) => {
            ctx.setCalls.push({ ref, value: value.slice(0, 4) + '…(' + value.length + ')' });
            ctx.store.set(ref, value);
          },
          unset: async (ref) => {
            ctx.unsetCalls.push(ref);
            ctx.store.delete(ref);
          },
          resolve: async (ref) => {
            const value = ctx.store.get(ref);
            return value === undefined ? undefined : { ref, value };
          },
        };
      }
      return overrides.services?.[name];
    },
    provide(name, value) {
      ctx.provideCalls.push({ name, value });
      return () => {};
    },
    effect(cb, label) {
      const dispose = cb();
      ctx.effects.push({ label, dispose });
      return cb;
    },
    inject(names, cb) {
      ctx.injectWaiters = ctx.injectWaiters ?? [];
      ctx.injectWaiters.push({ names, cb });
    },
    on(event, cb) {
      ctx.disposers = ctx.disposers ?? [];
      ctx.disposers.push(cb);
    },
    ...overrides.ctx,
  };
  return ctx;
}

test('acquireLock: exclusive, releasable, refuses under contention, steals stale locks', async () => {
  const file = join(DSH, 'probe.lock');
  const release = await acquireLock(file, 'refresh', { sleep: async () => {} });
  assert.equal(typeof release, 'function');
  const busy = await acquireLock(file, 'refresh', { deadlineMs: 60, sleep: async () => {} });
  assert.equal(busy, null, 'second contender must not enter');
  await release();
  assert.equal(existsSync(file), false, 'release removes the lock');
  const again = await acquireLock(file, 'refresh', { sleep: async () => {} });
  assert.ok(again, 're-acquire after release works');
  await again();

  // Stale: a lock file older than the steal window is taken over.
  writeFileSync(file, JSON.stringify({ pid: 999999, at: Date.now() - 60_000, op: 'ghost' }));
  utimesSync(file, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
  const stolen = await acquireLock(file, 'refresh', { sleep: async () => {} });
  assert.ok(stolen, 'stale lock is stolen');
  await stolen();
  assert.equal(existsSync(file), false);
});

test('boot with a valid persisted token seeds the credential without any network call', async () => {
  writeState(REFRESH_ONE, ACCESS_NEW, Date.now() + DAY);
  let networkTouched = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    networkTouched = true;
    throw new Error('network disabled in test');
  };
  try {
    const ctx = makeCtx();
    await plugin.apply(ctx);
    // async seed + boot tick both feed the seam from the valid state
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(networkTouched, false, 'valid state must refresh no token');
    assert.equal(ctx.store.get('BERGET_API_KEY'), ACCESS_NEW);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('boot with an expired token refreshes, rotates, persists, feeds', async () => {
  writeState(REFRESH_ONE, 'expired-access-value-x', Date.now() - 1000);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    json: async () => ({ token: ACCESS_NEW, refresh_token: REFRESH_TWO, expires_in: 900 }),
    text: async () => 'ok',
  });
  try {
    const ctx = makeCtx();
    await plugin.apply(ctx);
    const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    assert.equal(state.access, ACCESS_NEW);
    assert.equal(state.refresh, REFRESH_TWO, 'rotated refresh token persisted');
    assert.ok(state.expires > Date.now());
    assert.equal(ctx.store.get('BERGET_API_KEY'), ACCESS_NEW);
    const svc = ctx.provideCalls.find((c) => c.name === 'bergetAuth');
    assert.ok(svc, 'bergetAuth service provided');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('CAS: a rotation banked by another dsh process wins; ours is discarded', async () => {
  writeState(REFRESH_ONE, 'expired-access-value-y', Date.now() - 1000);
  const realFetch = globalThis.fetch;
  // The stub simulates the SECOND process: while we were waiting, it already
  // banked a fresh rotation; our in-flight result must be discarded.
  globalThis.fetch = async () => {
    writeState(REFRESH_TWO, ACCESS_NEWER, Date.now() + DAY);
    return {
      ok: true,
      json: async () => ({ token: ACCESS_NEW, refresh_token: 'our-rotation-refresh-xxxx', expires_in: 900 }),
      text: async () => 'ok',
    };
  };
  try {
    const ctx = makeCtx();
    await plugin.apply(ctx);
    const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    assert.equal(state.refresh, REFRESH_TWO, 'other process rotation stays on disk');
    assert.equal(state.access, ACCESS_NEWER);
    assert.equal(ctx.store.get('BERGET_API_KEY'), ACCESS_NEWER, 'the fresher banked token is fed');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('invalid_grant recovery: a newer valid disk state is adopted instead of declaring logout', async () => {
  writeState(REFRESH_ONE, 'expired-access-value-z', Date.now() - 1000);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    // Another process refreshed mid-flight; the server rejects OUR stale token.
    writeState(REFRESH_TWO, ACCESS_NEWER, Date.now() + DAY);
    return {
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: 'invalid_grant', error_description: 'token already rotated' }),
      json: async () => ({ error: 'invalid_grant' }),
    };
  };
  try {
    const ctx = makeCtx();
    await plugin.apply(ctx);
    const svc = ctx.provideCalls.find((c) => c.name === 'bergetAuth');
    const status = await svc.value.status();
    assert.equal(status.state, 'signed-in');
    assert.equal(status.lastError, null, 'adoption must clear the error');
    assert.equal(ctx.store.get('BERGET_API_KEY'), ACCESS_NEWER);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('bergetAuth.ingest: login tokens persist through the single writer and the seam is fed', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error('no network expected during ingest');
  };
  try {
    const ctx = makeCtx();
    await plugin.apply(ctx);
    ctx.store.delete('BERGET_API_KEY');
    const svc = ctx.provideCalls.find((c) => c.name === 'bergetAuth');
    const res = await svc.value.ingest({
      access: ACCESS_NEW,
      refresh: REFRESH_ONE,
      expires: Date.now() + 900_000,
    });
    assert.equal(res.ok, true);
    const state = JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    assert.equal(state.access, ACCESS_NEW);
    assert.equal(state.refresh, REFRESH_ONE);
    assert.equal(ctx.store.get('BERGET_API_KEY'), ACCESS_NEW);
    // truth surface: no token material in the status payload
    const status = JSON.stringify(await svc.value.status());
    assert.ok(!status.includes(ACCESS_NEW));
    assert.ok(!status.includes(REFRESH_ONE));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('bergetAuth.revoke: remote revoke attempted, every local trace cleared', async () => {
  writeState(REFRESH_TWO, ACCESS_NEWER, Date.now() + DAY);
  writeFileSync(AUTH_JSON, JSON.stringify({ berget: { type: 'oauth', refresh: REFRESH_TWO, access: ACCESS_NEWER }, other: { type: 'api' } }));
  const realFetch = globalThis.fetch;
  const revokeCalls = [];
  globalThis.fetch = async (url, opts) => {
    revokeCalls.push({ url, opts });
    return { ok: true, status: 200, text: async () => '', json: async () => ({}) };
  };
  try {
    const ctx = makeCtx();
    await plugin.apply(ctx);
    const svc = ctx.provideCalls.find((c) => c.name === 'bergetAuth');
    const res = await svc.value.revoke();

    assert.equal(res.ok, true);
    assert.equal(res.remote, 'revoked');
    assert.equal(existsSync(STATE_FILE), false, 'state file must not survive logout');
    const auth = JSON.parse(readFileSync(AUTH_JSON, 'utf8'));
    assert.equal(auth.berget, undefined, 'auth.json berget entry removed');
    assert.deepEqual(auth.other, { type: 'api' }, 'foreign auth.json entries preserved');
    assert.deepEqual(ctx.unsetCalls, ['BERGET_API_KEY'], 'credential ref unset');
    assert.equal(ctx.store.has('BERGET_API_KEY'), false);
    assert.equal(revokeCalls.length, 1);
    assert.ok(revokeCalls[0].url.endsWith('/realms/berget/protocol/openid-connect/revoke'));
    const form = new URLSearchParams(revokeCalls[0].opts.body);
    assert.equal(form.get('token'), REFRESH_TWO, 'the live refresh token is the revoked token');
    assert.equal(form.get('token_type_hint'), 'refresh_token');
    // post-logout truth
    const status = await svc.value.status();
    assert.equal(status.state, 'signed-out');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('apply without a credentials service refuses loudly and provides nothing', async () => {
  const ctx = makeCtx({ services: { credentials: undefined } });
  // intercept get() to return undefined for credentials regardless
  ctx.get = (name) => (name === 'credentials' ? undefined : undefined);
  await plugin.apply(ctx);
  assert.ok(ctx.errors.some((e) => e.includes('no ctx.credentials service mounted')));
  assert.equal(ctx.provideCalls.length, 0);
});

test.after?.(() => {
  rmSync(home, { recursive: true, force: true });
});
