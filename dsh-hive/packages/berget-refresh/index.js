/**
 * dsh-berget-refresh — mini-refresh credential plugin (WI-040, hardened WI-126).
 *
 * Scope: the OAuth refresh call ONLY (browser PKCE lives in dsh-berget-usage's
 * login flow, which hands its freshly minted tokens here through the
 * `bergetAuth` service provided below — this plugin stays the SINGLE writer
 * of Berget credential state).
 *
 * Keeps the BERGET_API_KEY credential reference fed with a live Berget access
 * token so the hand-declared `llm-pi-ai.providers.berget` route (apiKeyEnv:
 * BERGET_API_KEY) always resolves a fresh key. dsh-llm-pi-ai re-resolves the
 * reference on EVERY request (resolveApiKey → ctx.credentials.resolve), so a
 * value written here reaches the next request with no restart.
 *
 * Flow:
 *   - Source the OAuth refresh token from OpenCode's auth.json (same place the
 *     @bergetai/opencode-auth plugin reads it).
 *   - POST https://api.berget.ai/v1/auth/refresh { refresh_token } →
 *     { token, expires_in, refresh_token? }.
 *   - The refresh token ROTATES per call — persist the rotated token back to
 *     our own credential file (and best-effort mirror to auth.json) or the next
 *     refresh fails.
 *   - Write the fresh access token into the credential seam via
 *     ctx.credentials.set(credentialRef("BERGET_API_KEY"), token).
 *   - Refresh proactively before the 900s expiry (safety margin) and once on
 *     boot (survives dsh restarts).
 *
 * Single-writer protocol (WI-126): any dsh process that composes this plugin
 * can fight over the rotating refresh token (a web boot + a headless dsh run,
 * for instance). Every network refresh therefore runs under a lock file,
 * re-reads the persisted token under the lock, and only persists a rotation
 * while the disk still holds the token this pass actually used (
 * compare-and-set). A loser adopt-or-discard outcome can never clobber a
 * rotation the other process already banked, so `invalid_grant` never becomes
 * a permanent logout.
 *
 * IMPORTANT: run dsh with BERGET_API_KEY UNSET in the process environment —
 * the inherited env layer wins over the managed store and set() rejects while
 * a process-env var shadows the reference.
 */

import { readFile, writeFile, mkdir, rename, unlink, stat } from 'node:fs/promises';
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync, openSync, writeSync, closeSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';

// credentialRef is a brand + a POSIX-identifier check; inlining it keeps this
// plugin dependency-free (a link: dep cannot resolve @deepseek-ai/* from the
// store). The reference IS just the env-var name string at runtime.
const credentialRef = (value) => {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new TypeError(`invalid credential reference name: ${value}`);
  }
  return value;
};

export const name = 'dsh-berget-refresh';
export const inject = ['credentials'];

const REFRESH_ENDPOINT =
  (process.env.BERGET_API_URL || 'https://api.berget.ai') + '/v1/auth/refresh';

// Keycloak constants — mirror opencode-berget-auth src/constants.ts (and
// dsh-berget-usage/auth.js) exactly; logout revokes the refresh token at the
// same authorization server that issued it. Stage API URLs use stage Keycloak.
const KEYCLOAK_CLIENT_ID = 'berget-code';
const apiBase = process.env.BERGET_API_URL || 'https://api.berget.ai';
const KEYCLOAK_ORIGIN =
  apiBase.includes('localhost') || apiBase.includes('127.0.0.1') || apiBase.includes('stage')
    ? 'https://keycloak.stage.berget.ai'
    : 'https://keycloak.berget.ai';
const revokeEndpoint = () => `${KEYCLOAK_ORIGIN}/realms/berget/protocol/openid-connect/revoke`;

const REF_NAME = 'BERGET_API_KEY';
const AUTH_JSON = join(homedir(), '.local', 'share', 'opencode', 'auth.json');
const STATE_FILE = join(homedir(), '.dsh', 'berget-credentials.json');

// Refresh this far before the access token's expiry (15 min tokens → refresh
// at ~13.5 min). Also the floor for the next timer after any refresh.
const EXPIRY_MARGIN_MS = 90 * 1000;
// Poll cadence fallback / retry backoff.
const RETRY_MS = 60 * 1000;
const CATALOG_SYNC_MS = 24 * 60 * 60 * 1000;
// Backoff after a failed catalog sync (missing script, expired credential…).
const CATALOG_RETRY_MS = 60 * 60 * 1000;
const CATALOG_SYNC_STATE = join(homedir(), '.dsh', 'berget-catalog-sync.json');
// The catalog sync script SHIPS WITH THIS PLUGIN (scripts/, a prepack copy of
// the repo master dsh-hive/scripts/berget-models-sync.mjs committed next to
// the sources) — no install step may place it: a tarball install self-serves,
// a linked checkout resolves the checkout master directly. The fixed
// ~/.dsh/hive-kit path remains only as a legacy fallback for deployments that
// predate the bundling (their service pre-start's curl still maintains it).
// Resolution prefers the source-adjacent copies so dev iteration hits the
// master without repacking; on kit installs only the bundled copy exists.
const CHECKOUT_SYNC_SCRIPT = fileURLToPath(
  new URL('../../scripts/berget-models-sync.mjs', import.meta.url),
);
const BUNDLED_SYNC_SCRIPT = fileURLToPath(
  new URL('./scripts/berget-models-sync.mjs', import.meta.url),
);
const KIT_SYNC_SCRIPT = join(homedir(), '.dsh', 'hive-kit', 'berget-models-sync.mjs');
const CATALOG_SYNC_SCRIPT = [CHECKOUT_SYNC_SCRIPT, BUNDLED_SYNC_SCRIPT, KIT_SYNC_SCRIPT]
  .find((p) => existsSync(p)) ?? KIT_SYNC_SCRIPT;

// ── Single-writer lock (WI-126) ─────────────────────────────────────────────
// A plain 'wx' lockfile carries {pid, at, op}: crash-stale entries are stolen
// after LOCK_STALE_MS, and a releaser only unlinks a file that still holds its
// own pid (a late releaser cannot delete a thief's lock).
const LOCK_FILE = STATE_FILE + '.lock';
const LOCK_STALE_MS = 30 * 1000;
const LOCK_DEADLINE_MS = 8 * 1000;
const LOCK_RETRY_MS = 50;
const lockSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function acquireLock(lockFile, op = 'refresh', opts = {}) {
  const staleMs = opts.staleMs ?? LOCK_STALE_MS;
  const deadline = (opts.now ?? Date.now)() + (opts.deadlineMs ?? LOCK_DEADLINE_MS);
  const sleep = opts.sleep ?? lockSleep;
  for (;;) {
    const own = { pid: process.pid, at: Date.now(), op };
    let fd;
    try {
      fd = openSync(lockFile, 'wx');
      try {
        writeSync(fd, JSON.stringify(own));
      } finally {
        closeSync(fd);
      }
      return async function release() {
        try {
          const text = await readFile(lockFile, 'utf8');
          const holder = JSON.parse(text);
          if (holder?.pid !== own.pid || holder?.op !== op) return; // someone stole/followed us
        } catch {
          return; // already gone
        }
        try { await unlink(lockFile); } catch {}
      };
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      // Held (or stale). Steal plainly-stale entries; otherwise wait.
      let ageMs = 0;
      try {
        const st = await stat(lockFile);
        ageMs = Date.now() - st.mtimeMs;
      } catch {
        continue; // vanished between EEXIST and stat — retry immediately
      }
      if (ageMs > staleMs) {
        try { await unlink(lockFile); } catch {}
        continue;
      }
      if ((opts.now ?? Date.now)() >= deadline) return null;
      await sleep(Math.min(LOCK_RETRY_MS, Math.max(1, deadline - (opts.now ?? Date.now)())));
    }
  }
}

export async function apply(ctx) {
  const log = ctx.logger ?? console;
  const credentials = ctx.get('credentials');
  if (!credentials) {
    log.error?.(
      '[dsh-berget-refresh] no ctx.credentials service mounted — cannot feed BERGET_API_KEY; mount dsh-credentials-local',
    );
    return;
  }

  let stopped = false;
  let timer = null;
  let inFlight = null;
  let catalogTimer = null;
  //bergetAuth service state (WI-126): fed/track outcome for the Usage page.
  let credentialFed = null; // true|false|null (null = not attempted yet)
  let lastAuthError = null;
  let loggedOutQuiet = false; // after an explicit logout: no periodic error spam

  // Synchronous seed at apply()-time: if the persisted state file still holds a
  // valid access token, push it into the credential store BEFORE any request
  // can resolve BERGET_API_KEY. This closes the stale-credential race that a
  // one-shot headless dsh hits on restart with an expired token — the model's
  // first resolve() then finds a live key, while the async boot refresh (below)
  // rotates in a fresh one for the next window.
  try {
    const raw = readFileSync(STATE_FILE, 'utf8');
    const state = JSON.parse(raw);
    if (
      typeof state?.access === 'string' &&
      typeof state?.expires === 'number' &&
      state.expires - EXPIRY_MARGIN_MS > Date.now()
    ) {
      const ref = credentialRef(REF_NAME);
      // set() returns a promise; the file write is atomic and lands well before
      // the (also-async) model resolution reaches resolve(), so we do not block
      // plugin load on it — but we do surface a failure loudly.
      Promise.resolve(credentials.set(ref, state.access)).catch((e) =>
        log.warn?.('[dsh-berget-refresh] seed set failed: %s', e?.message ?? e),
      );
      log.info?.('[dsh-berget-refresh] seeded %s from persisted state (valid ~%ds)', REF_NAME, Math.round((state.expires - Date.now()) / 1000));
    }
  } catch {
    // No usable persisted state — cold start; the async boot refresh seeds it.
  }

  const schedule = (delayMs) => {
    if (stopped) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      tick().catch((e) => log.warn?.('[dsh-berget-refresh] tick failed: %s', e?.message ?? e));
    }, Math.max(1000, delayMs));
    timer.unref?.();
  };

  async function readJson(path) {
    try {
      return JSON.parse(await readFile(path, 'utf8'));
    } catch {
      return undefined;
    }
  }

  async function writeJsonAtomic(path, obj) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = path + '.tmp.' + process.pid;
    await writeFile(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
    await rename(tmp, path);
  }

  /** Load the current refresh token: our state file wins, else auth.json. */
  async function loadRefreshToken() {
    const state = await readJson(STATE_FILE);
    if (typeof state?.refresh === 'string' && state.refresh.length > 0) {
      return { refresh: state.refresh, expires: state.expires };
    }
    const auth = await readJson(AUTH_JSON);
    const b = auth?.berget;
    if (b?.type === 'oauth' && typeof b.refresh === 'string' && b.refresh.length > 0) {
      return { refresh: b.refresh, expires: b.expires };
    }
    return undefined;
  }

  /** Persist the (possibly rotated) refresh token so the next refresh works. */
  async function persistRefreshToken(refresh, access, expires) {
    // Our own store — authoritative for the next refresh.
    await writeJsonAtomic(STATE_FILE, {
      type: 'oauth',
      refresh,
      access,
      expires,
      updatedAt: new Date().toISOString(),
    });
    // Best-effort mirror back into auth.json so OpenCode stays in sync and a
    // cold start (no state file) still has a valid refresh token. Never throws.
    try {
      const auth = (await readJson(AUTH_JSON)) ?? {};
      auth.berget = { type: 'oauth', refresh, access, expires };
      await writeJsonAtomic(AUTH_JSON, auth);
    } catch (e) {
      log.warn?.('[dsh-berget-refresh] auth.json mirror failed (non-fatal): %s', e?.message ?? e);
    }
  }

  /** Feed the fresh access token into the credential seam. */
  async function feedCredential(accessToken) {
    const ref = credentialRef(REF_NAME);
    await credentials.set(ref, accessToken);
    credentialFed = true;
    lastAuthError = null;
    loggedOutQuiet = false;
    log.info?.('[dsh-berget-refresh] fed fresh %s into credential seam', REF_NAME);
  }

  /** Access token still comfortably valid (expiry minus margin). */
  const accessAcceptable = (expires) =>
    typeof expires === 'number' && expires - EXPIRY_MARGIN_MS > Date.now();

  /**
   * One refresh pass under the single-writer lock (WI-126). Returns ms until
   * the next scheduled refresh. `force` skips the still-valid fast path (used
   * by the bergetAuth.service refresh() used by the Usage page after login).
   */
  async function refreshOnce({ force = false } = {}) {
    let current = await loadRefreshToken();
    if (!current) {
      if (!loggedOutQuiet) {
        // Fail LOUDLY (W-022): no silent no-op into 15-min-later 401s.
        log.error?.(
          '[dsh-berget-refresh] no Berget refresh token found (checked %s and %s). Sign in from the dsh web Usage page (Berget tab) or run `opencode auth login` for berget.',
          STATE_FILE,
          AUTH_JSON,
        );
      }
      lastAuthError = 'No Berget refresh token stored — sign in from the Usage page.';
      return RETRY_MS;
    }

    const preState = await readJson(STATE_FILE);
    // Skip the network call if the stored access token is still comfortably valid.
    if (!force && accessAcceptable(current.expires)) {
      if (typeof preState?.access === 'string') {
        await feedCredential(preState.access);
        return current.expires - EXPIRY_MARGIN_MS - Date.now();
      }
    }

    const release = await acquireLock(LOCK_FILE, 'refresh');
    if (!release) {
      log.warn?.('[dsh-berget-refresh] refresh lock busy (another dsh process?) — retrying shortly');
      return RETRY_MS;
    }
    try {
      // Re-read under the lock: another process may have rotated while we
      // waited — its (possibly fresher) state wins without a second call.
      const diskState = await readJson(STATE_FILE);
      if (
        typeof diskState?.refresh === 'string' &&
        diskState.refresh !== current.refresh
      ) {
        if (accessAcceptable(diskState.expires) && typeof diskState.access === 'string') {
          await feedCredential(diskState.access);
          log.info?.('[dsh-berget-refresh] adopted fresh state written by another dsh process');
          return diskState.expires - EXPIRY_MARGIN_MS - Date.now();
        }
        current = diskState; // continuing refresh with the other process's (newer) token
      }

      log.info?.('[dsh-berget-refresh] refreshing Berget access token');
      const res = await fetch(REFRESH_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: current.refresh }),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        lastAuthError = `Refresh failed: HTTP ${res.status}`;
        log.error?.('[dsh-berget-refresh] refresh failed: HTTP %d %s', res.status, text.slice(0, 200));
        if (res.status === 400 || res.status === 401) {
          // Rotated away by another writer between our POST and the server's
          // view, or genuinely revoked — check the disk once more before
          // declaring the credential dead: if some other process banked a
          // rotation meanwhile, adopt it instead.
          const nowState = await readJson(STATE_FILE);
          if (
            typeof nowState?.refresh === 'string' &&
            nowState.refresh !== current.refresh &&
            accessAcceptable(nowState.expires) &&
            typeof nowState.access === 'string'
          ) {
            await feedCredential(nowState.access);
            log.info?.('[dsh-berget-refresh] refresh rejected but a newer rotation exists on disk — adopted it');
            return nowState.expires - EXPIRY_MARGIN_MS - Date.now();
          }
          lastAuthError = 'Refresh token rejected (revoked or rotated). Sign in again from the Usage page.';
        }
        // Retry soon; a transient 5xx or another-process race may clear.
        return RETRY_MS;
      }

      const data = await res.json();
      if (typeof data?.token !== 'string' || typeof data?.expires_in !== 'number') {
        lastAuthError = 'Refresh endpoint returned a malformed body';
        log.error?.('[dsh-berget-refresh] refresh returned malformed body');
        return RETRY_MS;
      }

      const access = data.token;
      const rotated = typeof data.refresh_token === 'string' ? data.refresh_token : current.refresh;
      const expires = Date.now() + data.expires_in * 1000;

      // Compare-and-set: persist only while the disk still holds the token
      // this pass used. If another writer banked a rotation meanwhile, our
      // result is discarded (their state is authoritative; our rotated token
      // would otherwise overwrite theirs and strand the NEXT refresh).
      const casState = await readJson(STATE_FILE);
      if (typeof casState?.refresh === 'string' && casState.refresh !== current.refresh) {
        log.info?.('[dsh-berget-refresh] discarded own rotation — another dsh process refreshed concurrently');
        if (typeof casState.access === 'string' && accessAcceptable(casState.expires)) {
          await feedCredential(casState.access);
          return casState.expires - EXPIRY_MARGIN_MS - Date.now();
        }
        return RETRY_MS;
      }

      await persistRefreshToken(rotated, access, expires);
      await feedCredential(access);
      credentialFed = true;
      lastAuthError = null;

      log.info?.('[dsh-berget-refresh] refreshed; expires_in=%ds (rotated=%s)', data.expires_in, rotated !== current.refresh);
      return data.expires_in * 1000 - EXPIRY_MARGIN_MS;
    } finally {
      await release();
    }
  }

  async function tick({ force = false } = {}) {
    if (stopped) return;
    if (inFlight) return inFlight; // dedupe concurrent refreshes
    inFlight = (async () => {
      try {
        const nextIn = await refreshOnce({ force });
        schedule(nextIn);
      } catch (e) {
        log.warn?.('[dsh-berget-refresh] refresh error: %s', e?.message ?? e);
        schedule(RETRY_MS);
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  // ── bergetAuth service (WI-126) ────────────────────────────────────────────
  // The single writer of Berget credential state. dsh-berget-usage's Usage-page
  // login flow hands freshly minted Keycloak tokens here (ingest), asks for
  // truth (status), an on-demand refresh (refresh), and revocation (revoke).
  // Every payload/response crossing this surface carries state names and
  // timestamps only — never tokens.

  /** Substitute freshly minted (browser-login) tokens for any stored state. */
  async function ingest({ access, refresh, expires } = {}) {
    if (typeof refresh !== 'string' || refresh.length < 10) {
      return { ok: false, error: 'Invalid refresh token payload' };
    }
    if (typeof access !== 'string' || access.length < 10) {
      return { ok: false, error: 'Invalid access token payload' };
    }
    if (typeof expires !== 'number' || !isFinite(expires) || expires <= Date.now()) {
      return { ok: false, error: 'Invalid expiry timestamp' };
    }
    const release = await acquireLock(LOCK_FILE, 'ingest');
    if (!release) return { ok: false, error: 'credential lock busy' };
    try {
      await persistRefreshToken(refresh, access, expires);
      await feedCredential(access);
      loggedOutQuiet = false;
      lastAuthError = null;
      schedule(expires - EXPIRY_MARGIN_MS - Date.now());
      log.info?.('[dsh-berget-refresh] ingested fresh login tokens from the Usage page flow');
      return { ok: true };
    } finally {
      await release();
    }
  }

  /** Logout: best-effort remote revoke, then clear every local trace. */
  async function revoke() {
    const current = await loadRefreshToken();
    let remote = null;
    let remoteStatus = null;
    let remoteError = null;
    if (current?.refresh) {
      try {
        const res = await fetch(revokeEndpoint(), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: KEYCLOAK_CLIENT_ID,
            token: current.refresh,
            token_type_hint: 'refresh_token',
          }).toString(),
        });
        remoteStatus = res.status;
        // RFC 7009: 200 clears it. 400 = already invalid → also fine.
        remote = res.ok || res.status === 400 ? 'revoked' : 'failed';
        if (remote === 'failed') remoteError = `Keycloak revocation answered HTTP ${res.status}`;
        log.info?.('[dsh-berget-refresh] remote revocation: %s (HTTP %s)', remote, res.status);
      } catch (e) {
        remote = 'failed';
        remoteError = String((e && e.message) || e).slice(0, 160);
        log.warn?.('[dsh-berget-refresh] remote revocation unreachable: %s', remoteError);
      }
    }
    loggedOutQuiet = true;
    lastAuthError = null;
    const release = await acquireLock(LOCK_FILE, 'revoke');
    if (!release) return { ok: false, reason: 'credential-lock-busy' };
    try {
      // The state file must go (a live refresh token must not survive logout).
      try { await unlink(STATE_FILE); } catch {}
      // And the auth.json mirror loses only the berget entry.
      try {
        const auth = await readJson(AUTH_JSON);
        if (auth && typeof auth === 'object' && auth.berget) {
          delete auth.berget;
          await writeJsonAtomic(AUTH_JSON, auth);
        }
      } catch (e) {
        log.warn?.('[dsh-berget-refresh] auth.json purge failed (non-fatal): %s', e?.message ?? e);
      }
      // Credential seam unset happens OUTSIDE the file lock (its own writer
      // lock); failures surface to the caller instead of vanishing.
      try {
        await credentials.unset(credentialRef(REF_NAME));
      } catch (e) {
        log.warn?.('[dsh-berget-refresh] credential unset failed: %s', e?.message ?? e);
      }
      credentialFed = false;
      schedule(RETRY_MS); // post-logout steady state: quiet no-token checks
      log.info?.('[dsh-berget-refresh] credentials purged (state file, auth.json entry, credential ref)');
      return {
        ok: true,
        remote,
        remoteStatus,
        remoteError,
        state: (await statusSnapshot()),
        envShadowed: typeof process.env[REF_NAME] === 'string' && process.env[REF_NAME].length > 0,
      };
    } finally {
      await release();
    }
  }

  /** Truth for the Usage page — state names and timestamps only, no tokens. */
  async function statusSnapshot() {
    const state = await readJson(STATE_FILE);
    const authEntry = (await readJson(AUTH_JSON))?.berget;
    const source = state?.refresh ? 'state-file' : (authEntry?.refresh ? 'auth-json' : null);
    const expires = state?.expires ?? authEntry?.expires ?? null;
    const refreshed = typeof expires === 'number' && expires > Date.now();
    return {
      composed: true,
      state: !source ? 'signed-out' : refreshed ? 'signed-in' : 'expired',
      source,
      expires,
      updatedAt: state?.updatedAt ?? null,
      credentialFed,
      lastError: lastAuthError,
      envShadowed: typeof process.env[REF_NAME] === 'string' && process.env[REF_NAME].length > 0,
    };
  }

  const bergetAuthService = {
    status: statusSnapshot,
    ingest,
    revoke,
    refresh: async () => {
      await tick({ force: true });
      return statusSnapshot();
    },
  };

  // `retryIn` is set after a failed run. Without it the delay is computed from
  // the last *successful* sync, which stays in the past while the script keeps
  // failing — a missing script then respawned node in a tight loop and pinned
  // a whole CPU core (observed 2026-10-20: ~/.dsh/hive-kit lacked the script
  // and the respawn storm cost ~1 core/harness until the restart).
  async function syncCatalog(retryIn) {
    if (stopped) return;
    let delay = retryIn;
    if (delay === undefined) {
      let lastSync = 0;
      try { lastSync = JSON.parse(await readFile(CATALOG_SYNC_STATE, 'utf8')).at ?? 0; } catch {}
      delay = Math.max(0, lastSync + CATALOG_SYNC_MS - Date.now());
    }
    catalogTimer = setTimeout(async () => {
      let nextRetry;
      try {
        await new Promise((resolve, reject) => {
          const child = spawn(process.execPath, [CATALOG_SYNC_SCRIPT], { stdio: 'ignore' });
          child.once('error', reject);
          child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`exit ${code}`)));
        });
        await writeJsonAtomic(CATALOG_SYNC_STATE, { at: Date.now() });
        log.info?.('[dsh-berget-refresh] refreshed Berget model catalog');
      } catch (e) {
        log.warn?.(
          '[dsh-berget-refresh] catalog refresh failed (%s): %s — retrying in 1h',
          CATALOG_SYNC_SCRIPT,
          e?.message ?? e,
        );
        nextRetry = CATALOG_RETRY_MS;
      } finally {
        syncCatalog(nextRetry);
      }
    }, delay);
    catalogTimer.unref?.();
  }

  // Provide the credential single-writer service for the Usage-page login
  // flow (dsh-berget-usage probes it per request via ctx.get('bergetAuth')).
  // Same provide-or-reflect fallback as the providerUsage registry service.
  ctx.effect?.(() => {
    const provide = typeof ctx.provide === 'function'
      ? (n, v) => ctx.provide(n, v)
      : ctx.reflect && typeof ctx.reflect.provide === 'function'
        ? (n, v) => ctx.reflect.provide(n, v)
        : null;
    if (!provide) {
      log.warn?.('[dsh-berget-refresh] no provide capability on ctx — bergetAuth service unavailable (Usage-page login will refuse to persist)');
      return () => {};
    }
    const dispose = provide('bergetAuth', bergetAuthService);
    return () => (typeof dispose === 'function' ? dispose() : undefined);
  }, 'bergetAuth credential service');

  ctx.on?.('dispose', () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(catalogTimer);
  });

  // Boot refresh: re-refresh-on-boot and seed the store BEFORE dsh proceeds to
  // any prompt. `apply` is async and cordis awaits its return value as plugin
  // startup, so awaiting this guarantees a fresh credential is committed before
  // the first request resolves BERGET_API_KEY — closing the stale-credential
  // race that made a one-shot headless dsh 401 on restart with an expired
  // token. A refresh failure is caught (never blocks boot); the 15-min expiry
  // window means steady-state boots take the fast no-network path in
  // refreshOnce().
  try {
    await tick();
  } catch (e) {
    log.warn?.('[dsh-berget-refresh] boot refresh failed (non-fatal): %s', e?.message ?? e);
  }

  syncCatalog();

  log.info?.('[dsh-berget-refresh] plugin applied (endpoint %s)', REFRESH_ENDPOINT);
}
