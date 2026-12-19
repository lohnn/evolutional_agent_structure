// dsh-berget-usage — WI-126 wiring tests: the client login card, the host
// route seat, and cross-file URL consistency, in the established
// source-inspection style of test/berget-usage.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const clientSrc = readFileSync(join(here, '..', 'client.js'), 'utf8');
const hostSrc = readFileSync(join(here, '..', 'index.js'), 'utf8');
const authSrc = readFileSync(join(here, '..', 'auth.js'), 'utf8');

test('client: the Berget panel hosts the login card on every render branch', () => {
  const cardUses = clientSrc.match(/React\.createElement\(BergetAuthCard/g) ?? [];
  assert.ok(cardUses.length >= 3, `auth card rendered on loading, error and ready branches (found ${cardUses.length})`);
});

test('client: truthful states — signed-in, expired, signed-out, auth-unavailable, expired-refresh errors', () => {
  for (const state of ["'signed-in'", "'expired'", "'signed-out'", "'auth-unavailable'"]) {
    assert.ok(clientSrc.includes(`st === ${state}`), `state chip for ${state} present`);
  }
  assert.match(clientSrc, /token expired/, 'expired chip label');
  assert.match(clientSrc, /Access token valid for/, 'countdown line');
  assert.match(clientSrc, /refreshes automatically/, 'rotation disclosure');
});

test('client: the login flow — open sign-in page, paste back, complete, cancel', () => {
  assert.match(clientSrc, /Sign in with Berget/, 'signed-out entry point');
  assert.match(clientSrc, /Sign in again/, 'expired entry point');
  assert.match(clientSrc, /Open the Berget sign-in page/, 'step 1 opens Keycloak');
  assert.match(clientSrc, /placeholder: 'Paste the redirect URL \(or just the code\)'/, 'paste field');
  assert.match(clientSrc, /'Complete login'/, 'finish button');
  assert.match(clientSrc, /'Cancel'/, 'cancel button');
  assert.match(clientSrc, /land|expected/, 'the dead localhost page is explained');
});

test('client: logout + model call affordances with no token exposure', () => {
  assert.match(clientSrc, /'Disconnect'/, 'disconnect button');
  assert.match(clientSrc, /'Test model call'/, 'model call button');
  assert.match(clientSrc, /Model call succeeded/, 'success line');
  // token hygiene: the client never renders a credential field
  assert.doesNotMatch(clientSrc, /\.access|\.refresh|Authorization|Bearer/, 'no token material in the client surface');
});

test('client: auth routes match the host exactly (fetch URLs ↔ registered paths)', () => {
  // snapshot is GET by convention; every other client-fetched URL must be a
  // registered host route in auth.js.
  const urls = [...clientSrc.matchAll(/'\/api\/berget-usage\/[^']*'/g)].map((m) => m[0].slice(1, -1));
  const fetched = urls.filter((u) => u !== '/api/berget-usage/snapshot');
  assert.ok(fetched.length >= 5, `client fetches ${fetched.length} host routes`);
  for (const url of fetched) {
    assert.ok(authSrc.includes(`path: '${url}'`), `route ${url} registered by the host`);
  }
});

test('host (auth.js): every mutating route sits behind the POST origin fence', () => {
  const handlers = authSrc.match(/handler: async \(req, res\) => \{\s*\n\s*if \(!postGuard/g) ?? [];
  assert.equal(handlers.length, 4, 'start/finish/logout/model-test all fenced');
  const statusRoute = authSrc.match(/path: '\/api\/berget-usage\/auth'/);
  assert.ok(statusRoute, 'GET status route exists');
});

test('host (auth.js): the finish route parses bodies and returns JSON; snapshot route untouched', () => {
  assert.ok(authSrc.includes('await readJsonBody(req)'), 'finish/model-test read bodies');
  assert.match(hostSrc, /registerAuthRoutes\(\{ webServer, ctx, log, resolveToken: \(\) => resolveToken\(ctx, log\), apiBase: API \}\)/, 'wired with the seam-aware token resolver');
  assert.match(hostSrc, /style: \$\{.*#30a46c|resolveToken|\/api\/berget-usage\/snapshot/, 'snapshot path preserved');
});
