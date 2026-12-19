// dsh-berget-usage — auth flow unit tests (WI-126).
//
// Covers the PKCE protocol surface (same constants as the
// @bergetai/opencode-auth reference), the paste-back code handling, the
// Keycloak token-response validation, the POST origin fence, and the flow
// state machine (start → finish → ingest through the bergetAuth service).
// Credential material must never appear in any error, status or route payload.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import {
  KEYCLOAK_CLIENT_ID,
  KEYCLOAK_REALM,
  PKCE_CALLBACK_PORT,
  PKCE_SCOPE,
  DEFAULT_TEST_MODEL,
  authorizeEndpoint,
  tokenEndpoint,
  revokeEndpoint,
  keycloakOrigin,
  generateCodeVerifier,
  generateCodeChallenge,
  generateState,
  buildAuthorizeUrl,
  parsePastedCode,
  validateTokenResponse,
  parseOAuthError,
  isAllowedPostOrigin,
  createAuthRoutes,
} from '../auth.js';

const B64URL = /^[A-Za-z0-9_-]+$/;

test('keycloak endpoints mirror the reference implementation', () => {
  assert.equal(keycloakOrigin(), 'https://keycloak.berget.ai');
  assert.equal(
    authorizeEndpoint(),
    'https://keycloak.berget.ai/realms/berget/protocol/openid-connect/auth',
  );
  assert.equal(
    tokenEndpoint(),
    'https://keycloak.berget.ai/realms/berget/protocol/openid-connect/token',
  );
  assert.equal(
    revokeEndpoint(),
    'https://keycloak.berget.ai/realms/berget/protocol/openid-connect/revoke',
  );
  assert.equal(keycloakOrigin('https://api.stage.berget.ai'), 'https://keycloak.stage.berget.ai');
  assert.equal(keycloakOrigin('http://localhost:2111'), 'https://keycloak.stage.berget.ai');
});

test('PKCE material has the RFC 7636 shapes (verifier, S256 challenge, state)', () => {
  const verifier = generateCodeVerifier();
  assert.ok(verifier.length >= 43, `verifier too short: ${verifier.length}`);
  assert.match(verifier, B64URL);
  const challenge = generateCodeChallenge(verifier);
  assert.match(challenge, B64URL);
  assert.equal(
    challenge,
    createHash('sha256').update(verifier).digest('base64url'),
    'challenge must be base64url(sha256(verifier))',
  );
  const state = generateState();
  assert.equal(state.length, 32);
  assert.match(state, /^[0-9a-f]{32}$/);
});

test('authorize URL carries the exact reference parameters', () => {
  const url = new URL(buildAuthorizeUrl({ state: 'st-123', codeChallenge: 'ch-456' }));
  assert.equal(url.origin + url.pathname, authorizeEndpoint());
  assert.equal(url.searchParams.get('client_id'), KEYCLOAK_CLIENT_ID);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('redirect_uri'), `http://localhost:${PKCE_CALLBACK_PORT}/callback`);
  assert.equal(url.searchParams.get('scope'), PKCE_SCOPE);
  assert.equal(url.searchParams.get('state'), 'st-123');
  assert.equal(url.searchParams.get('code_challenge'), 'ch-456');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
});

test('parsePastedCode handles URL, schemeless URL, bare code, and rejects junk', () => {
  const full = parsePastedCode(`http://localhost:8787/callback?code=abc-def&state=st-9`);
  assert.deepEqual(full, { code: 'abc-def', state: 'st-9' });
  const schemeless = parsePastedCode('/callback?code=xyz&state=st-8');
  assert.deepEqual(schemeless, { code: 'xyz', state: 'st-8' });
  const bare = parsePastedCode('  raw-code-value  ');
  assert.deepEqual(bare, { code: 'raw-code-value', state: null });
  assert.equal(parsePastedCode(''), null);
  assert.equal(parsePastedCode(undefined), null);
  assert.equal(parsePastedCode('two words'), null);
  // URL without a code param → code null (caller turns that into an error)
  const nocode = parsePastedCode('http://localhost:8787/callback?state=st-1');
  assert.deepEqual(nocode, { code: null, state: 'st-1' });
});

test('validateTokenResponse: accepts a well-formed Keycloak body, rejects broken ones', () => {
  const ok = validateTokenResponse({
    access_token: 'at-1234567890',
    refresh_token: 'rt-1234567890',
    expires_in: 900,
    token_type: 'Bearer',
  });
  assert.equal(ok.ok, undefined);
  assert.equal(ok.access, 'at-1234567890');
  assert.equal(ok.refresh, 'rt-1234567890');
  assert.equal(ok.expiresIn, 900);

  for (const bad of [
    undefined,
    {},
    { access_token: 'x', refresh_token: 'rt-1234567890', expires_in: 1 },
    { access_token: 'at-1234567890', expires_in: 900 },
    { access_token: 'at-1234567890', refresh_token: 'rt-1234567890' },
    { access_token: 'at-1234567890', refresh_token: 'rt-1234567890', expires_in: '900' },
  ]) {
    const res = validateTokenResponse(bad);
    assert.ok(typeof res.error === 'string', `expected error for ${JSON.stringify(bad)}`);
    assert.ok(!JSON.stringify(res).includes('at-1234567890'), 'error must not carry the access token');
  }
});

test('parseOAuthError lifts only error fields, truncates junk', () => {
  assert.deepEqual(parseOAuthError('{"error":"invalid_grant","error_description":"bad"}'), {
    error: 'invalid_grant',
    error_description: 'bad',
  });
  assert.deepEqual(parseOAuthError('not json at all'), { error: 'HTTP body not recognized (not json at all)' });
  assert.deepEqual(parseOAuthError(''), {});
  const long = 'x'.repeat(500);
  const lifted = parseOAuthError(`{"error":"${long}","access_token":"leak-attempt"}`);
  assert.equal(lifted.error.length, 120);
  assert.equal(lifted.access_token, undefined);
});

test('POST origin fence: same host, loopback, and tailnet pass; foreign origins fail', () => {
  assert.equal(isAllowedPostOrigin(undefined, 'anything'), true, 'non-browser clients (no Origin) pass');
  assert.equal(isAllowedPostOrigin('http://127.0.0.1:4501', '127.0.0.1:4501'), true);
  assert.equal(isAllowedPostOrigin('http://localhost:4601', '127.0.0.1:3080'), true, 'ssh-tunnel origin on the loopback relay');
  assert.equal(isAllowedPostOrigin('https://studio.tailce8ca9.ts.net', '127.0.0.1:3080'), true);
  assert.equal(isAllowedPostOrigin('https://evil.example', '127.0.0.1:4501'), false);
  assert.equal(isAllowedPostOrigin('::garbage::', '127.0.0.1:4501'), false);
});

// ── flow state machine ─────────────────────────────────────────────────────

function makeDeps(overrides = {}) {
  const calls = { fetches: [], ingests: [], revokes: [] };
  let tokens = null;
  const deps = {
    bergetAuth: () =>
      tokens === null
        ? null
        : {
            status: async () => ({ composed: true, state: 'signed-in', source: 'state-file', expires: 1e12 }),
            ingest: async (payload) => {
              calls.ingests.push(payload);
              return { ok: true };
            },
            revoke: async () => {
              calls.revokes.push(payloadOf());
              return { ok: true, remote: 'revoked', remoteStatus: 200 };
            },
            refresh: async () => ({}),
          },
    resolveToken: async () => (tokens ? { token: tokens.access, source: 'credential-seam' } : null),
    apiBase: 'https://api.berget.ai',
    fetchImpl: async (url, opts) => {
      calls.fetches.push({ url, opts });
      return (overrides.fetchImpl ?? (() => { throw new Error('no fetch in this test'); }))(url, opts);
    },
    now: overrides.now ?? (() => 1_000_000),
    log: { info() {}, warn() {}, error() {} },
    ...overrides.deps,
  };
  function payloadOf() {
    return { tokens };
  }
  const routes = createAuthRoutes(deps);
  return { routes, calls, setTokens: (t) => { tokens = t; } };
}

test('flow: start requires the bergetAuth service (truthful unavailability)', async () => {
  const { routes } = makeDeps({ deps: { bergetAuth: () => null } });
  const res = await routes.startLogin();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'auth-service-unavailable');
  const st = await routes.authStatus();
  assert.equal(st.state, 'auth-unavailable');
});

test('flow: startLogin issues a pending attempt whose URL holds the verifier partner, never the verifier', async () => {
  const { routes, setTokens } = makeDeps();
  setTokens({ access: 'seed', refresh: 'seed' });
  const res = await routes.startLogin();
  assert.equal(res.ok, true);
  const url = new URL(res.authorizeUrl);
  assert.equal(url.searchParams.get('client_id'), KEYCLOAK_CLIENT_ID);
  assert.equal(res.redirectUri, 'http://localhost:8787/callback');
  // recompute: the challenge in the URL must match a verifier we cannot see —
  // but round-trip: startLogin must NOT include the verifier anywhere.
  assert.ok(!JSON.stringify(res).includes('verifier'));
});

test('flow: finish without a pending attempt refuses', async () => {
  const { routes, setTokens } = makeDeps();
  setTokens({ access: 'seed', refresh: 'seed' });
  const res = await routes.finishLogin({ paste: 'code-only' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'login-not-started');
});

test('flow: pasted state mismatch refuses without burning an exchange', async () => {
  const { routes, calls, setTokens } = makeDeps();
  setTokens({ access: 'seed', refresh: 'seed' });
  await routes.startLogin();
  const res = await routes.finishLogin({ paste: 'http://localhost:8787/callback?code=abc&state=wrong' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'state-mismatch');
  assert.equal(calls.fetches.length, 0, 'no token exchange on state mismatch');
});

test('flow: happy path posts the exact Keycloak form and ingests through the service', async () => {
  const { routes, calls, setTokens } = makeDeps({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ access_token: 'at-fresh-long-enough-token', refresh_token: 'rt-fresh-long-enough-token', expires_in: 900 }),
    }),
  });
  setTokens({ access: 'existing', refresh: 'existing' });
  const started = await routes.startLogin();
  assert.equal(started.ok, true);
  const res = await routes.finishLogin({
    paste: `http://localhost:8787/callback?code=the-code&state=${new URL(started.authorizeUrl).searchParams.get('state')}`,
  });
  assert.equal(res.ok, true);
  assert.equal(res.state.composed, true);

  const ex = calls.fetches[0];
  assert.equal(ex.url, tokenEndpoint());
  const form = new URLSearchParams(ex.opts.body);
  assert.equal(form.get('grant_type'), 'authorization_code');
  assert.equal(form.get('code'), 'the-code');
  assert.equal(form.get('client_id'), KEYCLOAK_CLIENT_ID);
  assert.equal(form.get('redirect_uri'), 'http://localhost:8787/callback');
  const verifier = form.get('code_verifier');
  assert.ok(verifier && verifier.length >= 43);
  assert.equal(
    generateCodeChallenge(verifier),
    new URL(started.authorizeUrl).searchParams.get('code_challenge'),
    'posted verifier pairs with the announced challenge',
  );

  assert.equal(calls.ingests.length, 1);
  assert.equal(calls.ingests[0].access, 'at-fresh-long-enough-token');
  assert.equal(calls.ingests[0].refresh, 'rt-fresh-long-enough-token');
  assert.ok(calls.ingests[0].expires > 1_000_000);

  // Pending is one-shot: a second finish with any paste refuses.
  const again = await routes.finishLogin({ paste: 'http://localhost:8787/callback?code=abc' });
  assert.equal(again.reason, 'login-not-started');
});

test('flow: bare-code paste (no state) is accepted like the reference does', async () => {
  const { routes, calls, setTokens } = makeDeps({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ access_token: 'at-two-long-enough-seeded', refresh_token: 'rt-two-long-enough', expires_in: 900 }),
    }),
  });
  setTokens({ access: 'x', refresh: 'x' });
  await routes.startLogin();
  const res = await routes.finishLogin({ paste: 'paste-raw-code' });
  assert.equal(res.ok, true);
  const form = new URLSearchParams(calls.fetches[0].opts.body);
  assert.equal(form.get('code'), 'paste-raw-code');
});

test('flow: exchange failure surfaces OAuth error fields, no token material', async () => {
  const { routes, setTokens } = makeDeps({
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ error: 'invalid_grant', error_description: 'code already used' }),
    }),
  });
  setTokens({ access: 'x', refresh: 'x' });
  await routes.startLogin();
  const res = await routes.finishLogin({ paste: 'http://localhost:8787/callback?code=used' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'exchange-failed');
  assert.equal(res.httpStatus, 400);
  assert.equal(res.error, 'invalid_grant');
  assert.equal(res.errorDescription, 'code already used');
});

test('flow: persist-failure when the service rejects the ingest', async () => {
  const { routes, setTokens } = makeDeps({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ access_token: 'at-three-long-enough', refresh_token: 'rt-three-long-enough', expires_in: 900 }),
    }),
    deps: {
      bergetAuth: () => ({
        status: async () => ({}),
        ingest: async () => ({ ok: false, error: 'credential lock busy' }),
        revoke: async () => ({ ok: true }),
      }),
    },
  });
  setTokens({ access: 'x', refresh: 'x' });
  await routes.startLogin();
  const res = await routes.finishLogin({ paste: 'code-1' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'persist-failed');
  assert.equal(res.error, 'credential lock busy');
});

test('flow: status resolves through the service (no leaked promise into the route body)', async () => {
  const { routes, setTokens } = makeDeps();
  setTokens({ access: 'x', refresh: 'x' });
  const status = await routes.authStatus();
  assert.equal(status.composed, true);
  assert.equal(status.state, 'signed-in');
  assert.equal(typeof status.expires, 'number');

  // The registered GET handler must also await it: fire the captured handler
  // with a stubbed response pair and parse the JSON body.
  const calls2 = [];
  const { registerAuthRoutes } = await import('../auth.js');
  const handlers = {};
  const ctx = {
    effect: (cb) => { cb(); return cb; },
    get: () => ({ status: async () => ({ composed: true, state: 'signed-in', expires: 123 }) }),
  };
  registerAuthRoutes({
    webServer: { register: (r) => { handlers[r.path] = r.handler; return () => {}; } },
    ctx,
    log: { info() {}, warn() {}, error() {} },
  });
  const res = {
    writeHead: (code, hdrs) => calls2.push(['head', code, hdrs]),
    end: (body) => calls2.push(['end', body]),
  };
  await handlers['/api/berget-usage/auth']({ headers: {} }, res);
  const body = JSON.parse(calls2.find((c) => c[0] === 'end')[1]);
  assert.equal(body.composed, true);
  assert.equal(body.state, 'signed-in');
});

test('flow: logout delegates to the service', async () => {
  const { routes, calls, setTokens } = makeDeps();
  setTokens({ access: 'x', refresh: 'x' });
  const res = await routes.logout();
  assert.equal(res.ok, true);
  assert.equal(res.remote, 'revoked');
  assert.equal(calls.revokes.length, 1);
});

// ── model test ──────────────────────────────────────────────────────────────

test('model-test: without a credential it reports no-token', async () => {
  const { routes } = makeDeps();
  const res = await routes.modelTest({});
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'no-token');
});

test('model-test: posts a minimal chat call with the credential, returns sanitized facts', async () => {
  const { routes, calls, setTokens } = makeDeps({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        choices: [{ finish_reason: 'stop' }],
        usage: { prompt_tokens: 12, completion_tokens: 3 },
      }),
    }),
  });
  setTokens({ access: 'secret-at-value', refresh: 'secret-rt-value' });
  const res = await routes.modelTest({ model: 'zai-org/GLM-5.3-Flash' });

  const req = calls.fetches[0];
  assert.equal(req.url, 'https://api.berget.ai/v1/chat/completions');
  assert.equal(req.opts.headers.Authorization, 'Bearer secret-at-value', 'internal call carries the credential');
  const body = JSON.parse(req.opts.body);
  assert.equal(body.model, 'zai-org/GLM-5.3-Flash');
  assert.equal(body.max_tokens, 8);
  assert.equal(body.stream, false);

  // Response: facts only — model, latency, finish — never the token.
  assert.equal(res.ok, true);
  assert.equal(res.model, 'zai-org/GLM-5.3-Flash');
  assert.equal(res.finishReason, 'stop');
  assert.equal(res.promptTokens, 12);
  assert.equal(res.completionTokens, 3);
  assert.ok(!JSON.stringify(res).includes('secret-at-value'));
  assert.ok(!JSON.stringify(res).includes('secret-rt-value'));
});

test('model-test: default model is the curated default; 401 maps to auth-rejected', async () => {
  const { routes, calls, setTokens } = makeDeps({
    fetchImpl: async () => ({
      ok: false,
      status: 401,
      text: async () => JSON.stringify({ error: 'invalid_token' }),
    }),
  });
  setTokens({ access: 'x', refresh: 'x' });
  const res = await routes.modelTest({});
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'auth-rejected');
  assert.equal(JSON.parse(calls.fetches[0].opts.body).model, DEFAULT_TEST_MODEL);
});
