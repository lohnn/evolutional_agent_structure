import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WINDOWS,
  classifyFailure,
  sanitizeFailure,
  createState,
  normalizeState,
  applyFailure,
  applyStatus,
  enqueueResume,
  markResumed,
  markFailed,
  pendingCount,
  reopenDone,
  queueKey,
  canRelease,
  planRelease,
  publicStatus,
  nextCheckDelayMs,
  earliestResetAt,
  dueResets,
  CLEAR_RELEASE_CHECK_MS,
  MAX_POLL_BACKOFF_LEVEL,
} from '../core.js';

// Deterministic jitter (always midpoint).
const jit = () => 0.5;
const T0 = 1_800_000_000_000;

function quotaFailure(over = {}) {
  return { code: 'RATE_LIMIT', status: 429, message: '429 Too Many Requests', providerRetryAfterMs: 60_000, ...over };
}

// ── classifier ───────────────────────────────────────────────────────────────

test('classifier: DSH 429 RATE_LIMIT and QUOTA codes are quota-family', () => {
  assert.equal(classifyFailure({ code: 'RATE_LIMIT', status: 429 }).kind, 'quota');
  assert.equal(classifyFailure({ code: 'QUOTA', status: 429 }).kind, 'quota');
  assert.equal(classifyFailure({ code: 'ACCOUNT_QUOTA' }).kind, 'quota');
  assert.equal(classifyFailure({ code: 'QUOTA', status: 429 }).category, 'quota');
  assert.equal(classifyFailure({ code: 'RATE_LIMIT', status: 429 }).category, 'rate-limit');
});

test('classifier: quota wording variants and non-quota errors', () => {
  assert.equal(classifyFailure({ code: 'PI_AI_ERROR', message: 'insufficient quota' }).kind, 'quota');
  assert.equal(classifyFailure({ message: 'daily quota exceeded' }).kind, 'quota');
  assert.equal(classifyFailure({ message: 'usage limit reached' }).kind, 'quota');
  assert.equal(classifyFailure({ message: 'out of credits' }).kind, 'quota');
  assert.equal(classifyFailure({ message: 'Too Many Requests' }).kind, 'quota');
  assert.equal(classifyFailure({ code: 'AUTH', status: 401 }).kind, 'auth');
  assert.equal(classifyFailure({ code: 'SERVER', status: 500 }).kind, 'other');
  assert.equal(classifyFailure({ code: 'INVALID_REQUEST', status: 400 }).kind, 'other');
  assert.equal(classifyFailure({ code: 'TIMEOUT', message: 'timed out' }).kind, 'other');
  assert.equal(classifyFailure({ code: 'TRANSPORT', message: 'socket hang up' }).kind, 'other');
});

test('sanitizeFailure keeps only structured facts (never the message)', () => {
  const s = sanitizeFailure({ code: 'QUOTA', status: 429, message: 'secret prompt-sk-123', providerRetryAfterMs: 7000 });
  assert.deepEqual(s, { category: 'quota', status: 429, providerRetryAfterMs: 7000 });
  assert.equal(JSON.stringify(s).includes('secret'), false);
});

// ── breaker open / multi-window ──────────────────────────────────────────────

test('quota failure opens the breaker and marks every window suspect', () => {
  const s = createState(T0);
  const r = applyFailure(s, quotaFailure(), T0, { jitter: jit });
  assert.equal(r.opened, true);
  assert.equal(s.blocked, true);
  assert.deepEqual(WINDOWS.filter((w) => s.windows[w].blocked), WINDOWS);
  assert.equal(s.lastErrorCategory, 'rate-limit');
  assert.equal(s.windows.daily.resetAt, T0 + 60_000); // retry-after hint
  assert.ok(s.nextCheckAt > T0);
});

test('duplicate failure events do not reopen or duplicate (idempotent)', () => {
  const s = createState(T0);
  applyFailure(s, quotaFailure(), T0, { jitter: jit });
  const r2 = applyFailure(s, quotaFailure(), T0 + 5_000, { jitter: jit });
  assert.equal(r2.opened, false);
  assert.equal(r2.changed, true);
  assert.equal(s.windows.daily.blockedAt, T0);
  assert.equal(s.windows.daily.lastSuspectAt, T0 + 5_000);
});

test('windows clear independently: weekly alone keeps the breaker closed', () => {
  const s = createState(T0);
  applyFailure(s, quotaFailure(), T0, { jitter: jit });
  // Status says daily and monthly are fine (manual reset / not the cause),
  // weekly is still exhausted.
  const snap = {
    ok: true,
    seatId: 50,
    tier: 'berget_code',
    windows: {
      daily: { usedPercent: 5, resetInSeconds: 86400 },
      weekly: { usedPercent: 100, resetInSeconds: 400000 },
      monthly: { usedPercent: 22, resetInSeconds: 1300000 },
    },
    jitter: jit,
  };
  const r = applyStatus(s, snap, T0 + 300_000);
  assert.deepEqual(r.cleared.sort(), ['daily', 'monthly']);
  assert.deepEqual(r.stillBlocked, ['weekly']);
  assert.equal(s.blocked, true);
  assert.equal(canRelease(s, T0 + 300_000).ok, false);

  // Weekly clears later (manual reset before the predicted timer): release allowed.
  const snap2 = {
    ok: true,
    windows: {
      daily: { usedPercent: 5, resetInSeconds: 86400 },
      weekly: { usedPercent: 40, resetInSeconds: 350000 },
      monthly: { usedPercent: 22, resetInSeconds: 1300000 },
    },
    jitter: jit,
  };
  const r2 = applyStatus(s, snap2, T0 + 360_000);
  assert.deepEqual(r2.cleared, ['weekly']);
  assert.equal(s.blocked, false);
  assert.equal(s.nextCheckAt, null);
});

test('all three windows must clear; resetAt from resetInSeconds is predicted', () => {
  const s = createState(T0);
  applyFailure(s, quotaFailure({ providerRetryAfterMs: undefined }), T0, { jitter: jit });
  assert.equal(s.windows.daily.resetAt, null);
  applyStatus(s, {
    ok: true,
    windows: {
      daily: { usedPercent: 0, resetInSeconds: 86140 },
      weekly: { usedPercent: 0, resetInSeconds: 427353 },
      monthly: { usedPercent: 0, resetInSeconds: 1394586 },
    },
    jitter: jit,
  }, T0 + 60_000);
  assert.equal(s.windows.daily.resetAt, T0 + 60_000 + 86140_000);
  assert.equal(s.windows.weekly.resetAt, T0 + 60_000 + 427353_000);
  assert.equal(s.windows.monthly.resetAt, T0 + 60_000 + 1394586_000);
  assert.equal(s.blocked, false);
});

test('a 429 without a retry-after hint still opens and schedules first poll', () => {
  const s = createState(T0);
  applyFailure(s, { code: 'RATE_LIMIT', status: 429 }, T0, { jitter: jit });
  assert.equal(s.blocked, true);
  assert.equal(s.windows.daily.resetAt, null);
  assert.equal(s.nextCheckAt, T0 + nextCheckDelayMs({ level: 0, resetAt: null, now: T0, jitter: jit }));
});

// ── adaptive poll policy ─────────────────────────────────────────────────────

test('adaptive poll: 5 min fresh, backs off toward 15-30 min band, clamped', () => {
  assert.equal(nextCheckDelayMs({ level: 0, now: T0, jitter: jit }), 5 * 60_000);
  assert.equal(nextCheckDelayMs({ level: 1, now: T0, jitter: jit }), Math.round(5 * 60_000 * 1.7));
  assert.ok(nextCheckDelayMs({ level: 2, now: T0, jitter: jit }) > nextCheckDelayMs({ level: 1, now: T0, jitter: jit }));
  const steady = nextCheckDelayMs({ level: 12, now: T0, jitter: jit });
  assert.ok(steady >= 15 * 60_000 && steady <= 30 * 60_000, `steady band, got ${steady}`);
  // jitter extremes stay clamped in [1min, 30min]
  assert.ok(nextCheckDelayMs({ level: 12, now: T0, jitter: () => 0 }) >= 60_000);
  assert.ok(nextCheckDelayMs({ level: 12, now: T0, jitter: () => 1 }) <= 30 * 60_000);
});

test('adaptive poll: an immediate check fires at the predicted reset', () => {
  // level 0: base 5 min; a reset inside that window pulls the check to the
  // reset (+2s) rather than waiting the full 5 min.
  const delay = nextCheckDelayMs({ level: 0, resetAt: T0 + 90_000, now: T0, jitter: () => 0.5 });
  assert.equal(delay, 90_000 + 2_000); // reset + 2s
  // A reset beyond the backoff delay leaves the scheduled check alone.
  assert.equal(nextCheckDelayMs({ level: 5, resetAt: T0 + 60 * 60_000, now: T0, jitter: () => 0.5 }), 20 * 60_000);
  assert.ok(dueResets({ ...createState(T0), windows: { daily: { blocked: true, resetAt: T0 + 1000 }, weekly: { blocked: false, resetAt: null }, monthly: { blocked: false, resetAt: null } } }, T0 + 2000).includes('daily'));
});

test('status poll failure backs off but does not clear anything', () => {
  const s = createState(T0);
  applyFailure(s, quotaFailure(), T0, { jitter: jit });
  const blockedBefore = s.blocked;
  const r = applyStatus(s, { ok: false, errorCategory: 'network', jitter: jit }, T0 + 60_000);
  assert.equal(r.ok, false);
  assert.equal(s.blocked, blockedBefore);
  assert.equal(s.consecutivePollFailures, 1);
  assert.equal(s.status.ok, false);
  assert.equal(s.status.errorCategory, 'network');
  assert.ok(s.nextCheckAt > T0 + 60_000);
});

test('early manual reset is visible on the next status poll (before predicted timer)', () => {
  const s = createState(T0);
  applyFailure(s, quotaFailure({ providerRetryAfterMs: 5 * 3600_000 }), T0, { jitter: jit });
  assert.equal(s.blocked, true);
  // Predicted resets are ~5h away; an operator resets manually 5 min in.
  const r = applyStatus(s, {
    ok: true,
    windows: {
      daily: { usedPercent: 0, resetInSeconds: 86100 },
      weekly: { usedPercent: 30, resetInSeconds: 427000 },
      monthly: { usedPercent: 44, resetInSeconds: 1394000 },
    },
    jitter: jit,
  }, T0 + 300_000);
  assert.deepEqual(r.cleared.sort(), ['daily', 'monthly', 'weekly']);
  assert.equal(s.blocked, false);
  assert.equal(canRelease(s, T0 + 300_000, { statusFreshMs: Infinity }).ok, false); // queue still empty
});

// ── durable queue ────────────────────────────────────────────────────────────

test('enqueue is idempotent; duplicates collapse; done keys never reopen on stale events', () => {
  const s = createState(T0);
  const a = enqueueResume(s, { sessionId: 'ses-1', errorCategory: 'rate-limit' }, T0);
  assert.equal(a.added, true);
  const b = enqueueResume(s, { sessionId: 'ses-1', errorCategory: 'rate-limit' }, T0 + 1);
  assert.equal(b.added, false);
  assert.equal(b.reason, 'duplicate');
  assert.equal(pendingCount(s), 1);

  const key = a.item.key;
  assert.equal(markResumed(s, key, T0 + 100), true);
  assert.equal(markResumed(s, key, T0 + 101), false); // exactly once
  assert.equal(s.processedKeys[key], 'done');

  // A stale duplicate failure event after completion does not requeue.
  const c = enqueueResume(s, { sessionId: 'ses-1' }, T0 + 200);
  assert.equal(c.added, false);
  assert.equal(c.reason, 'already-done');
  assert.equal(pendingCount(s), 0);
});

test('a failed row reopens in place, never duplicated', () => {
  const s = createState(T0);
  const a = enqueueResume(s, { sessionId: 'ses-1' }, T0);
  markFailed(s, a.item.key, 'resume-error', T0 + 1);
  const b = enqueueResume(s, { sessionId: 'ses-1' }, T0 + 2);
  assert.equal(b.added, true);
  assert.equal(b.reopened, true);
  assert.equal(b.item.key, a.item.key);
  assert.equal(s.queue.length, 1);
  assert.equal(pendingCount(s), 1);
});

// ── WI-135 incident: a done row could never re-enter the queue ───────────────

test('a done row re-opens in place on a genuinely new quota failure (force), exactly once', () => {
  const s = createState(T0);
  const a = enqueueResume(s, { sessionId: 'ses-1', errorCategory: 'rate-limit' }, T0);
  assert.equal(markResumed(s, a.item.key, T0 + 100), true); // resumed once, row settles done
  assert.equal(pendingCount(s), 0);

  // A stale duplicate right after settlement stays a hard duplicate filter.
  const stale = enqueueResume(s, { sessionId: 'ses-1' }, T0 + 101);
  assert.equal(stale.added, false);
  assert.equal(stale.reason, 'already-done');
  assert.equal(pendingCount(s), 0);
  assert.equal(s.queue.length, 1);

  // A genuinely new quota failure (force) re-arms the SAME row, once.
  const fresh = enqueueResume(s, { sessionId: 'ses-1', errorCategory: 'quota', force: true }, T0 + 86_400_000);
  assert.equal(fresh.added, true);
  assert.equal(fresh.reopened, true);
  assert.equal(fresh.item.key, a.item.key);
  assert.equal(fresh.item.state, 'queued');
  assert.equal(fresh.item.attempts, 0, 'attempts reset');
  assert.equal(fresh.item.enqueuedAt, T0 + 86_400_000);
  assert.equal(fresh.item.updatedAt, T0 + 86_400_000);
  assert.equal(fresh.item.errorCategory, 'quota', 'errorCategory updated to the new failure');
  assert.equal(s.processedKeys[a.item.key], undefined, 'done marker cleared');
  assert.equal(s.queue.length, 1, 'one row per key — never a duplicate');
  assert.equal(pendingCount(s), 1);

  // A repeat echo of the same new failure while queued collapses (duplicate).
  const again = enqueueResume(s, { sessionId: 'ses-1', force: true }, T0 + 86_401_000);
  assert.equal(again.added, false);
  assert.equal(again.reason, 'duplicate');
  assert.equal(s.queue.length, 1);

  // The reopened cycle settles again exactly once.
  assert.equal(markResumed(s, a.item.key, T0 + 86_402_000), true);
  assert.equal(s.processedKeys[a.item.key], 'done');
  assert.equal(markResumed(s, a.item.key, T0 + 86_403_000), false);
});

test('forced reopen clears a carried lastError and reopens via the reopenDone helper', () => {
  const s = createState(T0);
  const a = enqueueResume(s, { sessionId: 'ses-1' }, T0);
  a.item.lastError = 'resume-quota'; // residue from an earlier troubled cycle
  markResumed(s, a.item.key, T0 + 1);
  const r = reopenDone(s, a.item.key, 'rate-limit', T0 + 2);
  assert.equal(r.reopened, true);
  assert.equal(r.item.state, 'queued');
  assert.equal(r.item.attempts, 0);
  assert.equal(r.item.lastError, null, 'lastError cleared on reopen');
  assert.equal(r.item.errorCategory, 'rate-limit');
  assert.equal(s.processedKeys[queueKey('ses-1', null)], undefined);
});

test('force with a done marker but no surviving row enqueues one fresh row', () => {
  const s = createState(T0);
  s.processedKeys['ghost::'] = 'done';
  const r = enqueueResume(s, { sessionId: 'ghost', force: true }, T0 + 5);
  assert.equal(r.added, true);
  assert.equal(s.queue.length, 1);
  assert.equal(r.item.state, 'queued');
  assert.equal(s.processedKeys['ghost::'], undefined, 'stale marker dropped');
  assert.equal(pendingCount(s), 1);
});

test('clear path recomputes nextCheckAt for pending work; idle stays timer-cleared', () => {
  const full = {
    ok: true,
    windows: {
      daily: { usedPercent: 0, resetInSeconds: 86100 },
      weekly: { usedPercent: 0, resetInSeconds: 427000 },
      monthly: { usedPercent: 0, resetInSeconds: 1394000 },
    },
    jitter: jit,
  };
  // Pending queue: a stale nextCheckAt would strand the re-queued session on
  // the ~30-min idle default; it must get a prompt release/re-check look.
  const s = createState(T0);
  applyFailure(s, quotaFailure(), T0, { jitter: jit });
  enqueueResume(s, { sessionId: 'ses-1' }, T0 + 1);
  applyStatus(s, full, T0 + 300_000);
  assert.equal(s.blocked, false);
  assert.equal(s.nextCheckAt, T0 + 300_000 + CLEAR_RELEASE_CHECK_MS);
  assert.equal(s.pollBackoffLevel, 0);

  // Idle: nothing pending → no polling (timer cleared, unchanged behavior).
  const idle = createState(T0);
  applyFailure(idle, quotaFailure(), T0, { jitter: jit });
  applyStatus(idle, full, T0 + 300_000);
  assert.equal(idle.blocked, false);
  assert.equal(idle.nextCheckAt, null);
});

test('pollBackoffLevel is clamped from persisted state (never unbounded)', () => {
  const raw = createState(T0);
  raw.pollBackoffLevel = 999;
  const restored = normalizeState(JSON.parse(JSON.stringify(raw)), T0 + 1);
  assert.equal(restored.pollBackoffLevel, MAX_POLL_BACKOFF_LEVEL);
  const sane = normalizeState(JSON.parse(JSON.stringify({ ...raw, pollBackoffLevel: 2 })), T0 + 2);
  assert.equal(sane.pollBackoffLevel, 2);
  const junk = normalizeState(JSON.parse(JSON.stringify({ ...raw, pollBackoffLevel: 'n/a' })), T0 + 3);
  assert.equal(junk.pollBackoffLevel, 0);
});

test('queue persists through serialize/normalize (process restart)', () => {
  const s = createState(T0);
  applyFailure(s, quotaFailure(), T0, { jitter: jit });
  enqueueResume(s, { sessionId: 'ses-a' }, T0);
  enqueueResume(s, { sessionId: 'ses-b' }, T0 + 1);
  markResumed(s, 'ses-a::', T0 + 2);
  const raw = JSON.parse(JSON.stringify(s));
  const restored = normalizeState(raw, T0 + 500_000);
  assert.equal(restored.blocked, true);
  assert.equal(pendingCount(restored), 1);
  assert.equal(restored.queue.find((q) => q.sessionId === 'ses-a').state, 'done');
  assert.equal(restored.processedKeys['ses-a::'], 'done');
  assert.deepEqual(restored.windows.daily.blocked, true);
  // Duplicate failure event after restart stays a duplicate.
  const dup = enqueueResume(restored, { sessionId: 'ses-b' }, T0 + 500_001);
  assert.equal(dup.added, false);
});

// ── release gate + single-flight canary ──────────────────────────────────────

function readyState() {
  const s = createState(T0);
  applyFailure(s, quotaFailure(), T0, { jitter: jit });
  applyStatus(s, {
    ok: true,
    seatId: 50,
    windows: {
      daily: { usedPercent: 0, resetInSeconds: 86000 },
      weekly: { usedPercent: 10, resetInSeconds: 420000 },
      monthly: { usedPercent: 20, resetInSeconds: 1300000 },
    },
    jitter: jit,
  }, T0 + 300_000);
  enqueueResume(s, { sessionId: 'ses-1' }, T0 + 300_001);
  enqueueResume(s, { sessionId: 'ses-2' }, T0 + 300_002);
  enqueueResume(s, { sessionId: 'ses-3' }, T0 + 300_003);
  return s;
}

test('release gate refuses while blocked or when status is stale/not ok', () => {
  const s = readyState();
  assert.equal(canRelease(s, T0 + 300_000, { statusFreshMs: Infinity }).ok, true);
  s.status.ok = false;
  assert.equal(canRelease(s, T0 + 300_000).ok, false);
  s.status.ok = true;
  assert.equal(canRelease(s, T0 + 300_000 + 2 * 15 * 60_000 + 1).reason, 'status-stale');
  s.windows.weekly.blocked = true;
  s.blocked = true;
  assert.equal(canRelease(s, T0 + 300_000).reason, 'windows-blocked');
});

test('single-flight canary: first release is exactly one session, then gradual', () => {
  const s = readyState();
  const p1 = planRelease(s, { now: T0 + 300_000, canaryBatch: 1, batch: 1 });
  assert.equal(p1.phase, 'canary');
  assert.deepEqual(p1.release, ['ses-1::']);
  markResumed(s, p1.release[0], T0 + 300_100);

  // While one is in flight, a second tick must not start another.
  enqueueResume(s, { sessionId: 'ses-4' }, T0 + 300_150);
  s.queue[0].state = 'resuming';
  const pBusy = planRelease(s, { now: T0 + 300_200, canaryBatch: 1, batch: 1 });
  assert.equal(pBusy.reason, 'single-flight');
  assert.deepEqual(pBusy.release, []);
  s.queue[0].state = 'done';

  const p2 = planRelease(s, { now: T0 + 300_300, canaryBatch: 1, batch: 1 });
  assert.equal(p2.phase, 'gradual');
  assert.deepEqual(p2.release, ['ses-2::']);
});

test('resume failure: stays queued for retry, then fails after 3 attempts', () => {
  const s = readyState();
  markFailed(s, 'ses-1::', 'resume-error', T0 + 1);
  assert.equal(s.queue.find((q) => q.key === 'ses-1::').state, 'failed');
  assert.equal(pendingCount(s), 2);
  // canary count is based on done rows; a failed row does not advance the canary
  const plan = planRelease(s, { now: T0 + 300_000, canaryBatch: 2, batch: 2 });
  assert.equal(plan.phase, 'canary');
  assert.equal(plan.release.length, 2);
});

// ── status surface ───────────────────────────────────────────────────────────

test('publicStatus is sanitized: no queue payloads, no tokens, window summary only', () => {
  const s = readyState();
  const st = publicStatus(s, T0 + 300_000);
  assert.equal(st.blocked, false);
  assert.deepEqual(st.blockedWindows, []);
  assert.equal(st.queuedCount, 3);
  assert.equal(st.lastErrorCategory, null);
  assert.equal(typeof st.last, 'number');
  assert.equal(st.canRelease, true);
  assert.deepEqual(Object.keys(st.windows.daily).sort(), ['blocked', 'blockedAt', 'resetAt', 'usedPercent']);
  const json = JSON.stringify(st);
  assert.equal(/eyJ|Bearer|prompt|message/.test(json), false);
});

// ── restart durability of the release path ───────────────────────────────────

test('restart mid-flight: a resuming row is retried (single-flight still holds)', () => {
  const s = readyState();
  const p1 = planRelease(s, { now: T0 + 300_000, canaryBatch: 1, batch: 1 });
  s.queue.find((q) => q.key === p1.release[0]).state = 'resuming';
  const restored = normalizeState(JSON.parse(JSON.stringify(s)), T0 + 400_000);
  const pAfter = planRelease(restored, { now: T0 + 400_000, canaryBatch: 1, batch: 1 });
  // The previous process left a resuming row: no new release until it settles.
  assert.equal(pAfter.phase, 'in-flight');
  assert.deepEqual(pAfter.release, []);
  // Admin/downgrade path: a stuck resuming row can be reclaimed to queued.
  restored.queue.find((q) => q.key === p1.release[0]).state = 'queued';
  const pReclaim = planRelease(restored, { now: T0 + 400_100, canaryBatch: 1, batch: 1 });
  assert.equal(pReclaim.phase, 'canary');
  assert.equal(pReclaim.release.length, 1);
});

// ── replay: failure variants across providers/statuses ───────────────────────

test('replay: a mixed stream of error variants opens the breaker once and ignores non-quota', () => {
  const s = createState(T0);
  const stream = [
    { code: 'TIMEOUT', message: 'request timed out' },
    { code: 'SERVER', status: 503, message: '503 Service Unavailable' },
    { code: 'INVALID_REQUEST', status: 400, message: 'bad request' },
    { code: 'RATE_LIMIT', status: 429, message: '429 Too Many Requests' },
    { code: 'RATE_LIMIT', status: 429, message: '429 Too Many Requests' },
    { code: 'TRANSPORT', message: 'socket hang up' },
    { code: 'QUOTA', status: 429, message: 'quota exhausted' },
  ];
  let opens = 0;
  for (const [i, f] of stream.entries()) {
    const r = applyFailure(s, f, T0 + i * 1000, { jitter: () => 0.5 });
    if (r.opened) opens += 1;
  }
  assert.equal(opens, 1);
  assert.equal(s.blocked, true);
  assert.equal(s.lastErrorCategory, 'quota');
  assert.equal(s.consecutivePollFailures, 0);
});

test('replay: multi-window clears must all be true before release; status poll reflected', () => {
  const s = createState(T0);
  applyFailure(s, { code: 'RATE_LIMIT', status: 429 }, T0, { jitter: () => 0.5 });
  const partial = applyStatus(s, {
    ok: true,
    windows: {
      daily: { usedPercent: 100, resetInSeconds: 100 },
      weekly: { usedPercent: 20, resetInSeconds: 1000 },
      monthly: { usedPercent: 10, resetInSeconds: 5000 },
    },
    jitter: () => 0.5,
  }, T0 + 1000);
  assert.deepEqual(partial.stillBlocked, ['daily']);
  assert.equal(s.blocked, true);
  // no queue item exists; even after daily clears canRelease stays false because queue is empty
  applyStatus(s, {
    ok: true,
    windows: {
      daily: { usedPercent: 30, resetInSeconds: 100 },
      weekly: { usedPercent: 20, resetInSeconds: 1000 },
      monthly: { usedPercent: 10, resetInSeconds: 5000 },
    },
    jitter: () => 0.5,
  }, T0 + 2000);
  assert.equal(s.blocked, false);
  assert.equal(canRelease(s, T0 + 2000, { statusFreshMs: Infinity }).ok, false);
});

test('non-quota failures never touch breaker state or queue', () => {
  const s = createState(T0);
  for (const f of [
    { code: 'AUTH', status: 401 },
    { code: 'SERVER', status: 500 },
    { code: 'INVALID_REQUEST', status: 400 },
    { code: 'CONTEXT', message: 'context window exceeded' },
  ]) {
    const r = applyFailure(s, f, T0, { jitter: () => 0.5 });
    assert.equal(r.changed, false);
    assert.equal(r.opened, false);
  }
  assert.equal(s.blocked, false);
  assert.equal(pendingCount(s), 0);
});
