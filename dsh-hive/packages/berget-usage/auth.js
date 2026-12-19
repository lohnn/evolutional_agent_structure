/**
 * dsh-berget-usage — Berget login flow (WI-126).
 *
 * Implements the OpenCode @bergetai/opencode-auth OAuth/PKCE protocol for the
 * web surface, with the SAME constants and behavior as the reference plugin
 * (Keycloak realm `berget`, client `berget-code`, S256 PKCE, redirect
 * `http://localhost:8787/callback`, scope `openid email profile offline_access`).
 * The token persist/refresh ownership stays with dsh-berget-refresh: this
 * module NEVER writes credential state directly — it hands minted tokens to
 * the `bergetAuth` service (provided by dsh-berget-refresh) and asks it for
 * status/revoke. If that service is not composed, flows answer truthfully
 * that auth persistence is unavailable rather than writing a competing store.
 *
 * Secrets discipline: the code verifier lives only in this module's pending
 * store (memory, TTL-bound); no token, verifier, code, or authorization
 * header is ever returned by a route, logged, or included in an error message.
 *
 * The login shape is the reference's "code" method: the operator completes
 * sign-in in their browser; Keycloak redirects to localhost:8787 (dead on the
 * operator machine, by design); the operator pastes the redirect URL (or just
 * the code) back into the Usage page, which finishes the exchange here.
 */

import * as crypto from 'node:crypto';

const API_URL = process.env.BERGET_API_URL || 'https://api.berget.ai';

// Keycloak constants — mirror opencode-berget-auth src/constants.ts exactly.
export const KEYCLOAK_CLIENT_ID = 'berget-code';
export const KEYCLOAK_REALM = 'berget';
export const PKCE_CALLBACK_PORT = 8787;
export const PKCE_SCOPE = 'openid email profile offline_access';

/** Stage context (localhost dev or a stage API URL) uses the stage Keycloak. */
export function keycloakOrigin(apiUrl = API_URL) {
  if (apiUrl.includes('localhost') || apiUrl.includes('127.0.0.1')) {
    return 'https://keycloak.stage.berget.ai';
  }
  if (apiUrl.includes('stage')) return 'https://keycloak.stage.berget.ai';
  return 'https://keycloak.berget.ai';
}

export const redirectUri = () => `http://localhost:${PKCE_CALLBACK_PORT}/callback`;

export function authorizeEndpoint(apiUrl = API_URL) {
  return `${keycloakOrigin(apiUrl)}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/auth`;
}

export function tokenEndpoint(apiUrl = API_URL) {
  return `${keycloakOrigin(apiUrl)}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/token`;
}

export function revokeEndpoint(apiUrl = API_URL) {
  return `${keycloakOrigin(apiUrl)}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/revoke`;
}

/** RFC 7636 code_verifier: 32 random bytes, base64url (43+ chars). */
export function generateCodeVerifier() {
  const bytes = new Uint8Array(32);
  crypto.webcrypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64url');
}

/** S256 code_challenge from a verifier. */
export function generateCodeChallenge(verifier) {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

/** 16 random bytes, hex — same shape as the reference's state. */
export function generateState() {
  const bytes = new Uint8Array(16);
  crypto.webcrypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('hex');
}

export function buildAuthorizeUrl({ state, codeChallenge, apiUrl = API_URL, redirect = redirectUri() }) {
  const url = new URL(authorizeEndpoint(apiUrl));
  url.searchParams.set('client_id', KEYCLOAK_CLIENT_ID);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', redirect);
  url.searchParams.set('scope', PKCE_SCOPE);
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

/**
 * Extract { code, state } from what the operator pasted back: the full
 * redirect URL or a bare code. state presence is PASSED THROUGH (null when
 * the operator pasted only a code) — the caller owns state validation.
 * Anything that looks like a URL is parsed as one (so a redirect URL lacking
 * `code=` surfaces a clean no-code error instead of being sent to Keycloak
 * verbatim); otherwise the input is treated as a bare code, matching the
 * reference's extractCodeFromInput semantics.
 */
export function parsePastedCode(input) {
  const trimmed = String(input ?? '').trim();
  if (trimmed.length === 0) return null;
  const urlLike = trimmed.startsWith('http://') || trimmed.startsWith('https://');
  if (urlLike || trimmed.includes('code=')) {
    try {
      const parsed = new URL(urlLike ? trimmed : `http://localhost${trimmed}`);
      const code = parsed.searchParams.get('code');
      const state = parsed.searchParams.get('state');
      if (code !== null || state !== null) return { code, state };
    } catch {
      // Not a valid URL after all — fall through to bare-code handling.
    }
  }
  if (trimmed.includes(' ') || trimmed.includes('\n')) return null;
  return { code: trimmed, state: null };
}

/**
 * Validate one Keycloak authorization-code token response. Returns
 * { access, refresh, expiresIn, expiresAt } or an error object — Neither the
 * access nor refresh token is ever copied into the error value.
 */
export function validateTokenResponse(data) {
  if (!data || typeof data !== 'object') {
    return { error: 'Invalid token response from authorization server' };
  }
  if (typeof data.access_token !== 'string' || data.access_token.length < 10) {
    return { error: 'Invalid token response from authorization server' };
  }
  if (typeof data.refresh_token !== 'string' || data.refresh_token.length < 10) {
    return { error: 'No refresh token in authorization response' };
  }
  if (typeof data.expires_in !== 'number' || !isFinite(data.expires_in) || data.expires_in <= 0) {
    return { error: 'Invalid expiry in authorization response' };
  }
  return {
    access: data.access_token,
    refresh: data.refresh_token,
    expiresIn: data.expires_in,
  };
}

/**
 * Best-effort OAuth error fields off a token/revoke endpoint failure body —
 * only short `error`/`error_description` strings survive; anything else is
 * dropped (error bodies carry no secrets, but keep the surface narrow anyway).
 */
export function parseOAuthError(text) {
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    const out = {};
    if (typeof parsed?.error === 'string') out.error = parsed.error.slice(0, 120);
    if (typeof parsed?.error_description === 'string') out.error_description = parsed.error_description.slice(0, 200);
    return out;
  } catch {
    return { error: `HTTP body not recognized (${text.slice(0, 60)})` };
  }
}

/** Origin check for state-changing POST routes (CSRF fence in depth). */
export function isAllowedPostOrigin(originHeader, hostHeader) {
  if (!originHeader) return true; // non-browser clients (no CORS to bypass)
  let origin;
  try {
    origin = new URL(originHeader);
  } catch {
    return false;
  }
  const originHost = (origin.host || '').toLowerCase();
  const host = String(hostHeader ?? '').toLowerCase();
  if (originHost.length > 0 && originHost === host) return true;
  // This deployment's known-local browsing origins (loopback forms and the
  // tailnet name used by the relay). Anything else is a cross-site POST.
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(originHost)) return true;
  if (originHost.endsWith('.ts.net')) return true;
  return false;
}

export async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) return { error: 'body-too-large' };
    chunks.push(chunk);
  }
  if (total === 0) return { body: {} };
  try {
    return { body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { error: 'invalid-json' };
  }
}

const PENDING_TTL_MS = 10 * 60 * 1000;
// Curated default model for the Usage page's post-login proof call. Any
// model id may be passed per request; WI-125 owns the catalog inventory.
export const DEFAULT_TEST_MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1214';

/**
 * Wire the login/logout/status routes onto a webServer registration sink.
 *
 * deps:
 *   bergetAuth()     -> the dsh-berget-refresh service ({status,ingest,refresh,revoke}) or falsy
 *   resolveToken()   -> { token, source } | null  (credential seam read for model-test)
 *   apiBase          -> Berget API base (default https://api.berget.ai)
 *   fetchImpl()      -> injectable fetch (tests); default globalThis.fetch
 *   now()            -> injectable clock (tests)
 */
export function createAuthRoutes(deps = {}) {
  const fetchImpl = deps.fetchImpl ?? ((...a) => fetch(...a));
  const now = deps.now ?? (() => Date.now());
  const bergetAuth = deps.bergetAuth ?? (() => null);
  const resolveToken = deps.resolveToken ?? (() => null);
  const apiBase = deps.apiBase ?? API_URL;
  const log = deps.log ?? console;

  // Single pending PKCE attempt (verifier NEVER leaves this object; it is not
  // persisted and never placed in any route response). Replacing on start.
  let pending = null; // { state, verifier, redirect, createdAt }

  function pendingUsable() {
    return pending !== null && now() - pending.createdAt <= PENDING_TTL_MS ? pending : null;
  }

  async function startLogin() {
    const auth = bergetAuth();
    if (!auth) return { ok: false, reason: 'auth-service-unavailable' };
    pending = {
      state: generateState(),
      verifier: generateCodeVerifier(),
      redirect: redirectUri(),
      createdAt: now(),
    };
    const authorizeUrl = buildAuthorizeUrl({
      state: pending.state,
      codeChallenge: generateCodeChallenge(pending.verifier),
    });
    return {
      ok: true,
      authorizeUrl,
      redirectUri: pending.redirect,
      // 10 minutes from now, to the minute (no secret material).
      expiresAt: pending.createdAt + PENDING_TTL_MS,
    };
  }

  async function exchangeCode(code, verifier, redirect) {
    const res = await fetchImpl(tokenEndpoint(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: KEYCLOAK_CLIENT_ID,
        code,
        code_verifier: verifier,
        grant_type: 'authorization_code',
        redirect_uri: redirect,
      }).toString(),
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) {
      return { ok: false, httpStatus: res.status, ...parseOAuthError(text) };
    }
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, httpStatus: res.status, error: 'Invalid token response from authorization server' };
    }
    const tokens = validateTokenResponse(data);
    if (tokens.error) return { ok: false, httpStatus: res.status, error: tokens.error };
    return { ok: true, tokens };
  }

  async function finishLogin(payload) {
    const auth = bergetAuth();
    if (!auth) return { ok: false, reason: 'auth-service-unavailable' };
    const paste = parsePastedCode(payload?.paste);
    if (!paste || !paste.code) return { ok: false, reason: 'unparseable-input' };
    const active = pendingUsable();
    if (!active) return { ok: false, reason: 'login-not-started' };
    if (paste.state && paste.state !== active.state) return { ok: false, reason: 'state-mismatch' };

    pending = null; // one-shot: every finish consumes the pending attempt
    const exchange = await exchangeCode(paste.code, active.verifier, active.redirect);    log.info?.('[dsh-berget-usage] login/finish: %s (state matched: %s)',
      exchange.ok ? 'exchange ok' : `exchange failed ${exchange.httpStatus ?? ''}`.trim(),
      paste.state ? 'yes' : 'no-pasted-state');
    if (!exchange.ok) {
      return {
        ok: false,
        reason: 'exchange-failed',
        httpStatus: exchange.httpStatus ?? null,
        error: exchange.error ?? null,
        errorDescription: exchange.error_description ?? null,
      };
    }

    const { access, refresh, expiresIn } = exchange.tokens;
    const expiresAt = now() + expiresIn * 1000;
    try {
      const ingest = await auth.ingest({ access, refresh, expires: expiresAt, rotated: true, via: 'login' });
      if (!ingest || ingest.ok !== true) {
        return { ok: false, reason: 'persist-failed', error: (ingest && ingest.error) || null };
      }
    } catch (e) {
      // Never let a service exception echo credential content.
      return { ok: false, reason: 'persist-failed', error: String((e && e.message) || e).slice(0, 200) };
    }
    return { ok: true, state: (await auth.status()) };
  }

  async function logout() {
    const auth = bergetAuth();
    if (!auth) return { ok: false, reason: 'auth-service-unavailable' };
    try {
      return await auth.revoke();
    } catch (e) {
      return { ok: false, reason: 'revoke-failed', error: String((e && e.message) || e).slice(0, 200) };
    }
  }

  /** Minimal real model call through the Berget OpenAI-compatible route. */
  async function modelTest(payload) {
    const login = await resolveToken();
    if (!login) return { ok: false, reason: 'no-token' };
    const raw = payload?.model;
    const model = (typeof raw === 'string' && raw.trim().length > 0)
      ? raw.trim().slice(0, 200)
      : DEFAULT_TEST_MODEL;
    const t0 = now();
    let res;
    try {
      res = await fetchImpl(`${apiBase}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${login.token}`,
        },
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Reply with the single word: pong' }],
          max_tokens: 8,
          stream: false,
        }),
      });
    } catch (e) {
      return { ok: false, reason: 'network', model, error: String((e && e.message) || e).slice(0, 200) };
    }
    const latencyMs = now() - t0;
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      const oauthish = parseOAuthError(text);
      // Auth failures mean the access token is dead — say which, without
      // echoing anything secret.
      const authish = res.status === 401 || oauthish.error === 'invalid_token';
      return {
        ok: false,
        reason: authish ? 'auth-rejected' : 'http-error',
        httpStatus: res.status,
        model,
        latencyMs,
        error: oauthish.error ?? null,
      };
    }
    let data;
    try {
      data = JSON.parse(await res.text());
    } catch {
      return { ok: false, reason: 'bad-payload', model, latencyMs };
    }
    const finish = data?.choices?.[0]?.finish_reason;
    const usage = data?.usage && typeof data.usage === 'object' ? data.usage : null;
    return {
      ok: true,
      model,
      latencyMs,
      finishReason: typeof finish === 'string' ? finish : null,
      promptTokens: typeof usage?.prompt_tokens === 'number' ? usage.prompt_tokens : null,
      completionTokens: typeof usage?.completion_tokens === 'number' ? usage.completion_tokens : null,
    };
  }

  return {
    startLogin,
    finishLogin,
    logout,
    modelTest,
    /** Status truth: delegated to the single-writer service when composed. */
    async authStatus() {
      const auth = bergetAuth();
      if (!auth) return { composed: false, state: 'auth-unavailable' };
      return auth.status();
    },
    resetPendingForTests() {
      pending = null;
    },
  };
}

/**
 * Register the auth routes on a webServer. `getBergetAuth` is called per
 * request so service composition order can never strand stale references.
 * Route bodies never echo tokens.
 */
export function registerAuthRoutes({ webServer, ctx, log = console, resolveToken = null, apiBase = API_URL }) {
  const routes = createAuthRoutes({
    bergetAuth: () => ctx.get?.('bergetAuth') ?? null,
    resolveToken: resolveToken ?? (() => null),
    apiBase,
    log,
  });

  const json = (res, status, payload) => {
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify(payload));
  };

  const postGuard = (req, res) => {
    if (!isAllowedPostOrigin(req.headers?.origin, req.headers?.host)) {
      json(res, 403, { ok: false, reason: 'cross-origin-post' });
      return false;
    }
    return true;
  };

  const definitions = [
    {
      route: { kind: 'exact', path: '/api/berget-usage/auth' },
      handler: async (req, res) => {
        json(res, 200, await routes.authStatus());
      },
    },
    {
      route: { kind: 'exact', path: '/api/berget-usage/auth/login/start' },
      handler: async (req, res) => {
        if (!postGuard(req, res)) return;
        json(res, 200, await routes.startLogin());
      },
    },
    {
      route: { kind: 'exact', path: '/api/berget-usage/auth/login/finish' },
      handler: async (req, res) => {
        if (!postGuard(req, res)) return;
        const { body, error } = await readJsonBody(req);
        if (error) {
          json(res, 400, { ok: false, reason: error });
          return;
        }
        json(res, 200, await routes.finishLogin(body));
      },
    },
    {
      route: { kind: 'exact', path: '/api/berget-usage/auth/logout' },
      handler: async (req, res) => {
        if (!postGuard(req, res)) return;
        json(res, 200, await routes.logout());
      },
    },
    {
      route: { kind: 'exact', path: '/api/berget-usage/model-test' },
      handler: async (req, res) => {
        if (!postGuard(req, res)) return;
        const { body, error } = await readJsonBody(req);
        if (error) {
          json(res, 400, { ok: false, reason: error });
          return;
        }
        json(res, 200, await routes.modelTest(body));
      },
    },
  ];

  for (const { route, handler } of definitions) {
    ctx.effect(() => webServer.register({ ...route, handler }), `berget-usage auth route ${route.path}`);
  }
  return routes;
}
