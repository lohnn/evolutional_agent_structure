// Multi-process concurrency replay: two plugin instances share one state file
// and receive duplicate failure events at the same moment. The durable state
// must converge to ONE queue row and one resume for that session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'quota-guardian-conc-'));
process.env.HOME = home;
mkdirSync(join(home, '.dsh'), { recursive: true, mode: 0o700 });
const statePath = join(home, '.dsh', 'quota-guardian-shared.json');
process.env.DSH_QUOTA_GUARDIAN_STATE = statePath;

function budgets(ok) {
  return {
    seats: [{
      seatId: 50, tier: 'berget_code', shadowMode: false,
      periods: {
        daily: { usedPercent: ok ? 0 : 100, resetInSeconds: 1000, models: {} },
        weekly: { usedPercent: ok ? 0 : 100, resetInSeconds: 5000, models: {} },
        monthly: { usedPercent: ok ? 0 : 100, resetInSeconds: 50000, models: {} },
      },
    }],
  };
}
let ok = false;
const srv = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(budgets(ok)));
});
await new Promise((r) => srv.listen(0, '127.0.0.1', r));
process.env.BERGET_API_URL = `http://127.0.0.1:${srv.address().port}`;

const plugin = await import('../index.js');

function fakeCtx(resumes, followups) {
  const provided = new Map();
  const listeners = new Map();
  return {
    logger: { info() {}, warn() {}, error() {} },
    on(event, fn) { const l = listeners.get(event) || []; l.push(fn); listeners.set(event, l); return () => {}; },
    get(svc) {
      if (svc === 'credentials') return { resolve: async () => ({ value: 'concurrency-token-long-enough-123' }) };
      if (svc === 'agents') {
        return {
          get: () => undefined,
          resume: async (o) => {
            resumes.push(o.resumeSessionId);
            const agent = { id: o.resumeSessionId, followup: () => followups.push(o.resumeSessionId) };
            return { agent, dispose: async () => {} };
          },
        };
      }
      return undefined;
    },
    effect(fn) { fn(); return () => {}; },
    provide(n, v) { provided.set(n, v); return () => provided.delete(n); },
    _provided: provided,
    _listeners: listeners,
    _emit(event, payload) { for (const fn of listeners.get(event) || []) fn(payload, async () => undefined); },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 40));

test('two concurrent plugin instances: one shared queue row, one resume', async () => {
  const resumesA = [], followupsA = [];
  const resumesB = [], followupsB = [];
  const a = fakeCtx(resumesA, followupsA);
  const b = fakeCtx(resumesB, followupsB);
  plugin.apply(a);
  plugin.apply(b);
  await tick();
  const payload = {
    agent: { id: 'ses-shared', session: { id: 'ses-shared' } }, turn: 1, step: 1, provider: 'berget',
    failure: { code: 'RATE_LIMIT', status: 429, message: '429' }, signal: new AbortController().signal,
  };
  a._emit('agent/request-error', payload);
  b._emit('agent/request-error', payload);
  await tick();
  const disk = JSON.parse(readFileSync(statePath, 'utf8'));
  const rows = disk.queue.filter((q) => q.sessionId === 'ses-shared');
  assert.equal(rows.length, 1, 'duplicate events across two instances converge to one row');

  // Operator resets quota; both instances check now at the same moment.
  ok = true;
  const [ra, rb] = await Promise.all([
    a._provided.get('quotaGuardian').checkNow(),
    b._provided.get('quotaGuardian').checkNow(),
  ]);
  await tick();
  const totalResumes = resumesA.length + resumesB.length;
  const totalFollowups = followupsA.length + followupsB.length;
  // Each resume is one resume() call plus one followup() on the resumed agent.
  assert.equal(totalResumes, 1, `exactly one resume() across both instances (resumes=${totalResumes})`);
  assert.equal(totalFollowups, 1, `exactly one followup() across both instances (followups=${totalFollowups})`);
  const final = JSON.parse(readFileSync(statePath, 'utf8'));
  assert.equal(final.queue.filter((q) => q.sessionId === 'ses-shared').length, 1);
});

test.after(() => { srv.close(); });
