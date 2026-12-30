/**
 * dsh-quota-guardian — quota-aware circuit breaker + durable resume queue
 * for provider quota exhaustion (Berget 429 / QUOTA, and the same shape for
 * any provider that exposes a budget status endpoint).
 *
 * Own-layer plugin (no upstream DSH edits). It:
 *   1. observes quota-family model failures through the public
 *      `agent/request-error` waterfall and `session/event` turn/end errors
 *      (the terminal failure the harness records when no retry owner
 *      remains); for quota-family failures while the breaker is open it
 *      suppresses the native retry decision (the poller owns recovery) and
 *      leaves ordinary non-quota retry behaviour untouched;
 *   1b. gates automated HELM dispatch/capability/scheduler tool calls through
 *      the public `tools/pre-execute` waterfall while the breaker is open:
 *      the call is queued as a work pointer and denied with a "queued" reason,
 *      so blocked work never spends a 429 per session; user controls, board,
 *      mail, timeline and inspection tools stay live;
 *   2. opens a per-account/provider breaker, marks the windows that must
 *      clear before automated work resumes (daily/weekly/monthly tracked
 *      independently), and enqueues a durable pointer for the affected
 *      session — never a duplicated prompt payload;
 *   3. polls the Berget seat-budget endpoint (/v1/seats/budgets, token-free,
 *      no refresh writing) on an adaptive schedule (5 min while waiting,
 *      exponential + jitter toward 15–30 min, an immediate check at a
 *      predicted reset, manual Check now);
 *   4. recovers through a single-flight canary — the FIRST existing queued
 *      session — and then a gradual release of the existing sessions exactly
 *      once, via ctx.agents.resume() for cold sessions or the live agent's
 *      followup() for still-live ones. The continuation tells the session to
 *      inspect its saved state and avoid repeating completed side effects.
 *      A canary failure classified quota re-blocks and backs off; other
 *      failures go to normal failure handling. A durable inflight lease makes
 *      the claim safe across processes;
 *   4b. polls as a single leader per account across processes (a 2-minute
 *      lease in the shared state file; non-leaders start no poll), while
 *      queue/resume stays local to the owning process;
 *   5. exposes a sanitized status surface:
 *        GET  /api/quota-guardian/status
 *        POST /api/quota-guardian/check     (manual Check now)
 *   6. rehydrates its durable state on boot (process restart tolerated) and
 *      treats duplicate failure events idempotently.
 *
 * Board / timeline / mail / manual control are not touched: the breaker only
 * gates automated model work the guardian owns (queued session resumes).
 * Non-quota errors are ignored. Credentials are read, never written — the
 * existing dsh-berget-refresh `bergetAuth` service remains the single writer.
 */

import { readFile, writeFile, mkdir, unlink, stat } from 'node:fs/promises';
import { openSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import {
  WINDOWS,
  createState,
  normalizeState,
  classifyFailure,
  sanitizeFailure,
  applyFailure,
  applyStatus,
  enqueueResume,
  queueKey,
  markResumed,
  markFailed,
  pendingCount,
  incidentFingerprint,
  MAX_POLL_BACKOFF_LEVEL,
  planRelease,
  canRelease,
  publicStatus,
  PRIMARY_BUCKET,
  bucketKeyFor,
  providerOfBucketKey,
  getBucket,
  rowBucket,
  backoffBucket,
  clearBucket,
  nextCheckDelayMs,
  soonestBlockedReset,
  windowHintFromError,
  acquireLeader,
  releaseLeader,
  LEADER_LEASE_MS,
  applyAllowance,
  allowanceDelayMs,
  isPaused,
  CLEAR_RELEASE_CHECK_MS,
  DEFAULT_RESERVE_FRACTION,
} from './core.js';
import { createOverrideStore, readPolicy, grantCovers, bucketWideGrant, publicGrant } from './override.js';
import { sanitizeErrorForLog } from './budgets.js';
import { adapterFor } from './adapters.js';

export const name = 'dsh-quota-guardian';
// Every service this plugin touches (credentials, webServer, agents, sessions)
// is probed through ctx.get() — all optional. Cordis inject is a map of
// REQUIRED service names in this DSH corridor; the earlier `{optional: [...]}`
// shape was read as a requirement for a service literally named "optional",
// leaving the plugin PENDING forever (observed in the live web log 2026-12-26).
export const inject = [];

const STATE_FILE = () => process.env.DSH_QUOTA_GUARDIAN_STATE || join(homedir(), '.dsh', 'quota-guardian.json');
const CRED_STATE_FILE = () => join(homedir(), '.dsh', 'berget-credentials.json');
const STATUS_ROUTE = '/api/quota-guardian/status';
const CHECK_ROUTE = '/api/quota-guardian/check';
const OVERRIDE_ROUTE = '/api/quota-guardian/override';

const CONTINUATION_TEXT =
  'Quota is available again. The previous attempt stopped because the model provider reported a quota/rate-limit error. ' +
  'Inspect your saved state and the conversation: check the outcome of any interrupted or completed work before repeating it ' +
  '(do not repeat completed side effects such as file writes, commits, sends, or external calls), ' +
  'and continue from where you stopped. If an action appears to have already succeeded, verify it before acting again.';

// Tools that dispatch automated model work and are gated pre-flight while
// blocked (capacity scheduled, no 429 spent per session). User controls,
// memory, board, mail, and inspection stay live.
// Tool names that START or CONTINUE automated model work. The real registrations
// live in the HELM packages and come in two spellings each (canonical hive_* +
// helm_* alias twin, P2 alias cycle) — BOTH must be gated or a caller on the
// alias spelling bypasses the gate. Verified against:
//   evolution/src/index.ts: hive_dispatch/helm_crew_dispatch (startActivation),
//     hive_send/helm_crew_send + hive_peer_message/helm_peer_message (sendMessage
//     → cold-resume/followup), hive_peer_spawn/helm_peer_spawn (spawns a peer session),
//     hive_signal/helm_comms_signal (delivers into a session = starts a turn)
//   helm/src/index.ts: helm_dispatch (startActivation), helm_prompt/helm_resume (sendMessage)
//   dsh-tool-subagent: subagent / subagent_*; schedule_run; dispatch tools.
// NOT gated (user controls / memory / read-only): helm_status, helm_collect,
// helm_cancel, hive_children, hive_peers, hive_listen, hive_board_*, hive_hat_*,
// hive_dream_* (except begin/complete which don't spend model tokens),
// schedule_list/view/edit, read/bash/edit/write/etc.
const GATED_TOOLS = new Set([
  // dispatch-capable (start a new child or peer = model spend)
  'helm_dispatch', 'helm_peer_spawn', 'helm_crew_dispatch', 'hive_dispatch',
  'hive_peer_spawn',
  // continue/resume to an existing session (idle session starts a turn = spend)
  'helm_prompt', 'helm_resume', 'helm_crew_send', 'hive_send',
  'helm_peer_message', 'hive_peer_message', 'hive_signal', 'helm_comms_signal',
  // subagent family (dsh-tool-subagent)
  'subagent', 'subagent_spawn', 'subagent_fork', 'subagent_start',
  'spawn_agent', 'agent_spawn', 'dispatch', 'capability_dispatch',
  // scheduler tools that start automated work now
  'schedule_run',
]);

// One lease identity per plugin INSTANCE (a process can compose the plugin twice;
// two instances in the same process must not both lead).
let instanceCounter = 0;
function makeInstanceId() {
  instanceCounter += 1;
  return `${process.pid}-${instanceCounter}-${randomUUID().slice(0, 8)}`;
}

const messageOf = (e) => sanitizeErrorForLog(String((e && e.message) || e));

// ── durable I/O (atomic rename; no temp file is left behind) ─────────────────

async function readJson(path) {
  try {
    const text = await readFile(path, 'utf8');
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function writeJsonAtomic(path, value) {
  await mkdir(join(path, '..'), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  const { rename } = await import('node:fs/promises');
  await rename(tmp, path);
}

// ── cross-process lock (shared state file, multiple dsh processes) ──────────
// A plain 'wx' lockfile carries {pid, at, op}: a crash-stale entry is stolen
// after LOCK_STALE_MS, and a releaser only unlinks a lock that still holds its
// own pid. Same protocol as dsh-berget-refresh's single-writer lock (WI-126).
const LOCK_STALE_MS = 30 * 1000;
const LOCK_DEADLINE_MS = 8 * 1000;
const LOCK_RETRY_MS = 25;
const lockSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withStateLock(path, op, fn) {
  const lockFile = `${path}.lock`;
  const deadline = Date.now() + LOCK_DEADLINE_MS;
  for (;;) {
    const own = { pid: process.pid, at: Date.now(), op, nonce: randomUUID().slice(0, 12) };
    let fd;
    try {
      fd = openSync(lockFile, 'wx');
      try { writeSync(fd, JSON.stringify(own)); } finally { closeSync(fd); }
      try {
        return await fn();
      } finally {
        try {
          const holder = JSON.parse(await readFile(lockFile, 'utf8'));
          if (holder && holder.nonce === own.nonce) {
            try { await unlink(lockFile); } catch {}
          }
        } catch {}
      }
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      let ageMs = 0;
      try { ageMs = Date.now() - (await stat(lockFile)).mtimeMs; } catch { continue; }
      if (ageMs > LOCK_STALE_MS) {
        try { await unlink(lockFile); } catch {}
        continue;
      }
      if (Date.now() >= deadline) throw new Error('quota-guardian state lock busy');
      await lockSleep(Math.min(LOCK_RETRY_MS, Math.max(1, deadline - Date.now())));
    }
  }
}

// ── apply ────────────────────────────────────────────────────────────────────

export function apply(ctx) {
  const log = ctx.logger ?? console;
  const INSTANCE_ID = makeInstanceId();
  const state = createState(Date.now());
  let loaded = false;
  let stopped = false;
  let pollTimer = null;
  let pollInFlight = null;      // single-flight promise for a status check
  let releaseInFlight = false;
  let lastPollJitter = 0.5;
  // Keys whose durable inflight lease THIS process settled (done/failed). A
  // merge must not resurrect that lease from the shared file.
  const settledInflightKeys = new Set();
  // Last known bucket of each session (learned from failures and tool calls).
  const sessionBuckets = new Map();
  // Optional injection seams (tests only; absent in production): { fetch, now, copilotTokens }.
  const seams = () => { try { return ctx.get('quotaGuardianSeams') || {}; } catch { return {}; } };
  const nowMs = () => { const n = seams().now; return typeof n === 'function' ? n() : Date.now(); };
  const overrides = createOverrideStore({ clock: nowMs, lock: (path, op, fn) => withStateLock(path, op, fn) });

  // ── pre-flight tool gate (public tools/pre-execute waterfall) ──────────────
  const offPreExecute = ctx.on?.('tools/pre-execute', async (exec, next) => {
    const decision = await gateToolExecution(exec);
    if (decision.kind === 'deny') return decision;
    return next();
  });

  // ── state persistence ──────────────────────────────────────────────────────

  /** Merge two normalized states: durable queue rows are unioned by key,
   *  terminal-done is sticky, and counters are max/most-recent. Used when a
   *  second process wrote the shared file since we loaded it. */
  /** Merge two copies of ONE bucket's breaker record. `pendingRows` counts the
   *  merged queue's live rows for this bucket and feeds the post-clear schedule. */
  function mergeBucket(disk, mine, pendingRows = 0) {
    const merged = { ...disk };
    merged.windows = {};
    const mineNewer = (mine.status?.observedAt ?? 0) >= (disk.status?.observedAt ?? 0);
    for (const w of WINDOWS) {
      const d = disk.windows[w], m = mine.windows[w];
      // A clear observation is the newest fact for that window: once either
      // process saw room, a stale copy from the other must not re-block it.
      const clearedLater = (m.lastResetSeenAt ?? 0) > (d.lastResetSeenAt ?? 0) ||
        (d.lastResetSeenAt ?? 0) > (m.lastResetSeenAt ?? 0);
      let winner = clearedLater
        ? ((m.lastResetSeenAt ?? 0) > (d.lastResetSeenAt ?? 0) ? m : d)
        : (mineNewer ? m : d);
      // A clear seen at or after the latest blockedAt is final: never re-block.
      const clearedAt = Math.max(m.lastResetSeenAt ?? 0, d.lastResetSeenAt ?? 0);
      const blockedAtLatest = Math.max(m.blockedAt ?? 0, d.blockedAt ?? 0);
      const isCleared = clearedAt > 0 && clearedAt >= blockedAtLatest;
      if (isCleared) winner = { ...winner, blocked: false };
      // blockedAt is per block EPOCH: a stamp older than the last observed
      // clear belongs to a block that already ended. Only stamps newer than the
      // last clear compete for the min.
      const epochStamps = [d.blockedAt, m.blockedAt].filter((t) => typeof t === 'number' && t > clearedAt);
      const mergedBlockedAt = epochStamps.length > 0
        ? Math.min(...epochStamps)
        : [d.blockedAt, m.blockedAt].filter((t) => typeof t === 'number').reduce((a, b) => Math.max(a, b), null);
      merged.windows[w] = {
        ...d,
        blocked: winner.blocked === true,
        usedPercent: m.usedPercent ?? d.usedPercent,
        resetAt: m.resetAt ?? d.resetAt,
        blockedAt: mergedBlockedAt,
        lastSuspectAt: Math.max(d.lastSuspectAt ?? 0, m.lastSuspectAt ?? 0) || null,
        lastResetSeenAt: Math.max(d.lastResetSeenAt ?? 0, m.lastResetSeenAt ?? 0) || null,
      };
    }
    merged.lastErrorCategory = mine.lastErrorCategory ?? disk.lastErrorCategory;
    merged.lastBlockAt = Math.max(disk.lastBlockAt ?? 0, mine.lastBlockAt ?? 0) || null;
    merged.lastClearAt = Math.max(disk.lastClearAt ?? 0, mine.lastClearAt ?? 0) || null;
    merged.lastCheckAt = Math.max(disk.lastCheckAt ?? 0, mine.lastCheckAt ?? 0) || null;
    merged.consecutivePollFailures = Math.max(disk.consecutivePollFailures ?? 0, mine.consecutivePollFailures ?? 0);
    merged.canaryFailures = Math.max(disk.canaryFailures ?? 0, mine.canaryFailures ?? 0);
    merged.hints = mine.hints ?? disk.hints;
    if (mine.allowance || disk.allowance) {
      const mineA = mine.allowance, diskA = disk.allowance;
      const useMine = mineA && (!diskA || (mineA.observedAt ?? 0) >= (diskA.observedAt ?? 0));
      merged.allowance = useMine ? mineA : diskA;
      merged.canaryPending = (useMine ? mine : disk).canaryPending === true;
    }
    merged.status = mine.status && mine.status.observedAt >= (disk.status?.observedAt ?? 0) ? mine.status : disk.status;
    // model constraints: union, newest clear wins (a clear seen after the
    // latest block clears the constraint)
    const models = { ...(disk.modelConstraints || {}) };
    for (const [m, mineMc] of Object.entries(mine.modelConstraints || {})) {
      const diskMc = models[m];
      if (!diskMc) { models[m] = mineMc; continue; }
      const cleared = Math.max(mineMc.lastResetSeenAt ?? 0, diskMc.lastResetSeenAt ?? 0);
      const blockedAt = Math.max(mineMc.blockedAt ?? 0, diskMc.blockedAt ?? 0);
      models[m] = {
        ...diskMc,
        ...mineMc,
        blocked: cleared > 0 && cleared >= blockedAt ? false : (mineMc.blocked === true || diskMc.blocked === true),
        lastResetSeenAt: cleared || null,
      };
    }
    merged.modelConstraints = models;
    // blocked is derived from the windows/models, never unioned.
    merged.blocked = WINDOWS.some((w) => merged.windows[w].blocked) ||
      Object.values(models).some((mc) => mc && mc.blocked === true);
    // Poll schedule (2026-12-30): merge it AGAINST the block verdict, never
    // blind-max/first-non-null. The old merge kept `mine.nextCheckAt ??
    // disk.nextCheckAt` and max(pollBackoffLevel) across a clear, so a cleared
    // bucket could carry a stale nextCheckAt already in the past and a
    // level-6 backoff from the block that just ended — the schedule for the
    // next poll became nonsense. Now:
    if (merged.blocked) {
      // Still blocked: keep the highest live backoff (capped) and the earliest
      // future check. A past value survives only when nothing is future — it
      // just means "poll now", and the poll rewrites a sane schedule.
      merged.pollBackoffLevel = Math.min(
        Math.max(disk.pollBackoffLevel ?? 0, mine.pollBackoffLevel ?? 0),
        MAX_POLL_BACKOFF_LEVEL,
      );
      const nowMs = Date.now();
      const future = [mine.nextCheckAt, disk.nextCheckAt].filter((v) => typeof v === 'number' && v >= nowMs);
      merged.nextCheckAt = future.length > 0 ? Math.min(...future) : (mine.nextCheckAt ?? disk.nextCheckAt ?? null);
    } else if (disk.blocked === true || mine.blocked === true) {
      // A CLEAR is the newest fact for the schedule: the backoff resets and
      // nextCheckAt is recomputed from now — pending work re-checks promptly
      // (CLEAR_RELEASE_CHECK_MS); an idle bucket stops polling entirely.
      merged.pollBackoffLevel = 0;
      merged.nextCheckAt = pendingRows > 0 ? Date.now() + CLEAR_RELEASE_CHECK_MS : null;
    } else {
      // Neither copy was ever blocked in this round: the legacy merge keeps
      // the poll-error backoff cadence (poll failures climb the level while
      // unblocked too) and the owner's own next appointment.
      merged.nextCheckAt = mine.nextCheckAt ?? disk.nextCheckAt;
      merged.pollBackoffLevel = Math.max(disk.pollBackoffLevel ?? 0, mine.pollBackoffLevel ?? 0);
    }
    return merged;
  }

  function mergeState(disk, mine) {
    const merged = { ...disk };
    // sticky terminal state + newest row wins for a shared key
    const byKey = new Map(disk.queue.map((q) => [q.key, q]));
    const reopenedKeys = new Set();
    for (const q of mine.queue) {
      const prev = byKey.get(q.key);
      if (!prev) { merged.queue.push(q); byKey.set(q.key, q); continue; }
      if (prev.state === 'done' && q.state !== 'done') {
        // Never regress a done row — except a REOPEN: a genuinely new quota
        // failure re-stamps the row (reopenDone) strictly after the disk's
        // settle. That newer epoch wins, and its stale done marker goes too.
        const newerEpoch = (q.enqueuedAt ?? 0) > (prev.enqueuedAt ?? 0) && (q.updatedAt ?? 0) > (prev.updatedAt ?? 0);
        if (!newerEpoch) continue;
        byKey.set(q.key, q);
        reopenedKeys.add(q.key);
        continue;
      }
      const rank = { cancelled: 0, done: 1, failed: 2, resuming: 3, queued: 4 };
      if ((rank[q.state] ?? 0) >= (rank[prev.state] ?? 0)) byKey.set(q.key, q);
      else if (prev.state === 'resuming' && q.state === 'done') byKey.set(q.key, q);
      else if (q.state === 'cancelled' && (q.updatedAt ?? 0) > (prev.updatedAt ?? 0)) byKey.set(q.key, q);
    }
    merged.queue = [...byKey.values()];
    merged.processedKeys = { ...disk.processedKeys, ...mine.processedKeys };
    for (const key of reopenedKeys) delete merged.processedKeys[key];
    // Breakers merge bucket by bucket: a clear in one process must survive the
    // merge, and one bucket's facts never touch another's.
    merged.buckets = {};
    for (const key of new Set([...Object.keys(disk.buckets || {}), ...Object.keys(mine.buckets || {})])) {
      const d = disk.buckets?.[key], m = mine.buckets?.[key];
      merged.buckets[key] = d && m ? mergeBucket(d, m, pendingCount(merged, key)) : (m ?? d);
    }
    merged.primaryProvider = mine.primaryProvider || disk.primaryProvider;
    // inflight: mine is the in-progress in-memory view. A null `mine.inflight`
    // after a settled claim is a DELIBERATE release: only keep disk.inflight
    // when it is a different, newer, still-live lease (another process claimed
    // after our load), never when it is the lease we just released.
    if (mine.inflight === null && disk.inflight) {
      const diskLive = typeof disk.inflight.expiresAt === 'number' && disk.inflight.expiresAt > Date.now();
      merged.inflight = diskLive && !settledInflightKeys.has(disk.inflight.key) ? disk.inflight : null;
    } else if (disk.inflight && mine.inflight) {
      merged.inflight = (mine.inflight.claimedAt ?? 0) >= (disk.inflight.claimedAt ?? 0) ? mine.inflight : disk.inflight;
    } else {
      merged.inflight = mine.inflight ?? disk.inflight ?? null;
    }
    // leader: the newest lease expiry wins
    if (disk.leader && mine.leader) {
      merged.leader = (mine.leader.expiresAt ?? 0) >= (disk.leader.expiresAt ?? 0) ? mine.leader : disk.leader;
    } else {
      merged.leader = mine.leader ?? disk.leader ?? null;
    }
    merged.updatedAt = Date.now();
    return merged;
  }

  async function load() {
    if (loaded) return;
    const raw = await readJson(STATE_FILE());
    if (raw) {
      const normalized = normalizeState(raw, Date.now());
      Object.assign(state, normalized);
    }
    loadedAt = Date.now();
    loaded = true;
  }

  /** Persist under the cross-process lock. If another process wrote the shared
   *  file since we loaded, its rows are merged in (union by key, done sticky)
   *  before our in-memory state is written, so neither process loses a queue
   *  row or double-resumes one session. */
  let saveChain = Promise.resolve();
  function save() {
    state.updatedAt = Date.now();
    saveChain = saveChain.then(() => withStateLock(STATE_FILE(), 'save', async () => {
      const disk = await readJson(STATE_FILE());
      if (disk && (disk.updatedAt ?? 0) >= (loadedAt ?? 0)) {
        const merged = mergeState(normalizeState(disk, Date.now()), state);
        Object.assign(state, merged);
        loadedAt = Date.now();
      }
      await writeJsonAtomic(STATE_FILE(), state);
    })).catch((e) => {
      log.warn?.('[dsh-quota-guardian] state save failed: %s', messageOf(e));
    });
    return saveChain;
  }
  let loadedAt = 0;

  // ── status polling ─────────────────────────────────────────────────────────

  /** Read the existing Berget access token without writing or refreshing it. */
  async function readToken() {
    try {
      const credentials = ctx.get('credentials');
      if (credentials && typeof credentials.resolve === 'function') {
        const credential = await credentials.resolve('BERGET_API_KEY');
        if (credential && typeof credential.value === 'string' && credential.value.length > 20) {
          return credential.value;
        }
      }
    } catch (e) {
      log.warn?.('[dsh-quota-guardian] credential seam resolve failed: %s', messageOf(e));
    }
    const st = await readJson(CRED_STATE_FILE());
    if (st && typeof st.access === 'string' && st.access.length > 20) return st.access;
    return null;
  }

  /** Copilot GitHub-scoped token candidates from the DSH credential record
   *  (read-only; never written/refreshed, never logged). `refresh` is the
   *  long-lived GitHub OAuth token; `access` is a proxy token api.github.com
   *  rejects, kept only as a last candidate. */
  async function readCopilotTokens() {
    const seam = seams().copilotTokens;
    if (typeof seam === 'function') return seam();
    try {
      const credentials = ctx.get('credentials');
      if (!credentials || typeof credentials.readRecord !== 'function') return [];
      const record = await credentials.readRecord('llm-pi-ai/github-copilot');
      const payload = record && record.kind === 'grant' && record.payload && typeof record.payload === 'object' ? record.payload : null;
      if (!payload) return [];
      return [payload.refresh, payload.access].filter((t, i, a) => typeof t === 'string' && t.length >= 10 && a.indexOf(t) === i);
    } catch (e) {
      log.warn?.('[dsh-quota-guardian] copilot credential read failed: %s', messageOf(e));
      return [];
    }
  }

  const hasAllowance = (b) => adapterFor(b.provider).allowance === true;

  /** The Copilot bucket exists once a Copilot credential is readable (so the
   *  pause is known before the first dispatch) or a call first targets it. */
  async function ensureAllowanceBuckets(force = false) {
    const key = bucketKeyFor('github-copilot');
    if (state.buckets[key]) return false;
    if (!force && (await readCopilotTokens()).length === 0) return false;
    getBucket(state, key);
    await save();
    return true;
  }

  /** Buckets worth looking at: blocked, or holding queued work. The primary
   *  bucket is always included on a forced check (manual Check now). */
  function activeBucketKeys({ force = false } = {}) {
    const keys = [];
    for (const [key, b] of Object.entries(state.buckets)) {
      if (b.blocked || pendingCount(state, key) > 0 || hasAllowance(b) || (force && key === PRIMARY_BUCKET)) keys.push(key);
    }
    return keys;
  }

  /** Poll ONE bucket through its provider adapter and apply the result to that
   *  bucket only. Canary-only adapters (no status endpoint) never invent
   *  availability: the poll only records a hint, recovery is the canary. */
  async function pollBucket(key) {
    let b = getBucket(state, key);
    const adapter = adapterFor(b.provider);
    const s = seams();
    const snap = await adapter.poll({
      bucket: b,
      tokenProvider: adapter.allowance ? readCopilotTokens : readToken,
      ...(s.fetch ? { fetchImpl: s.fetch } : {}),
      now: nowMs(),
    });
    const now = nowMs();
    // A concurrent save() may have swapped state.buckets: always re-read.
    b = getBucket(state, key);
    if (adapter.allowance) {
      const policy = (await readPolicy()).copilot;
      b = getBucket(state, key);
      const pendingBefore = isPaused(b);
      const applied = applyAllowance(state, b, snap, now, policy);
      b.status = { ...b.status, ok: snap?.ok === true, errorCategory: snap?.ok === true ? null : (snap?.errorCategory ?? 'poll-error'), observedAt: now };
      b.consecutivePollFailures = snap?.ok === true ? 0 : b.consecutivePollFailures + 1;
      if (typeof snap?.retryAfterMs === 'number' && snap.retryAfterMs > 0 && !b.blocked) b.hints.retryAfterMs = snap.retryAfterMs;
      // A real 429 block keeps its own canary timer; otherwise the allowance
      // cadence (5 min busy / 15 min idle) drives the next poll.
      if (!b.blocked) {
        b.nextCheckAt = now + allowanceDelayMs(state, b, now);
        if (pendingBefore && !applied.paused && pendingCount(state, key) > 0) b.nextCheckAt = now + CLEAR_RELEASE_CHECK_MS;
      }
      return { ok: snap?.ok === true, errorCategory: snap?.ok === true ? null : snap?.errorCategory, paused: applied.paused, stillBlocked: WINDOWS.filter((w) => b.windows[w].blocked), bucket: key };
    }
    if (adapter.canaryOnly) {
      b.lastCheckAt = now;
      b.status = { ...b.status, ok: false, errorCategory: snap?.errorCategory ?? 'no-status-endpoint', observedAt: now };
      if (typeof snap?.retryAfterMs === 'number' && snap.retryAfterMs > 0) b.hints.retryAfterMs = snap.retryAfterMs;
      return { ok: false, errorCategory: b.status.errorCategory, stillBlocked: WINDOWS.filter((w) => b.windows[w].blocked), bucket: key };
    }
    if (snap.ok) {
      const applied = applyStatus(state, { ...snap, jitter: lastPollJitter }, now, { bucket: b });
      return { ok: true, cleared: applied.cleared, stillBlocked: applied.stillBlocked, snapshot: snap, bucket: key };
    }
    const applied = applyStatus(state, { ok: false, errorCategory: snap.errorCategory, jitter: lastPollJitter }, now, { bucket: b });
    if (snap.retryAfterMs) {
      // Respect the status endpoint's own throttling, but never overshoot the cap.
      b.nextCheckAt = now + Math.min(Math.max(snap.retryAfterMs, 60_000), 30 * 60_000);
    }
    return { ok: false, errorCategory: snap.errorCategory, stillBlocked: applied.stillBlocked, bucket: key };
  }

  /**
   * Status check across the active buckets. Single-flight: concurrent callers
   * (timer, manual Check now, release path) share one pass. `dueOnly` (timer)
   * skips buckets whose own next check is still in the future. The returned
   * outcome is the primary bucket's (legacy shape) when it was polled.
   */
  function checkStatus({ force = false, dueOnly = false } = {}) {
    if (pollInFlight) return pollInFlight;
    pollInFlight = (async () => {
      await load();
      const outcomes = {};
      for (const key of activeBucketKeys({ force })) {
        const b = getBucket(state, key);
        if (dueOnly && key !== PRIMARY_BUCKET && typeof b.nextCheckAt === 'number' && b.nextCheckAt > Date.now() + 1000) continue;
        try {
          outcomes[key] = await pollBucket(key);
        } catch (e) {
          log.warn?.('[dsh-quota-guardian] bucket poll failed (%s): %s', key, messageOf(e));
        }
      }
      await save();
      return outcomes[PRIMARY_BUCKET] ?? { ok: false, errorCategory: 'not-polled', stillBlocked: [], buckets: outcomes };
    })().finally(() => {
      pollInFlight = null;
    });
    return pollInFlight;
  }

  /** Cross-process single-leader polling: take/renew the account lease in the
   *  shared state file under the state lock. Returns true when this process
   *  may poll. Non-leaders never hit the status endpoint; they re-check the
   *  lease periodically and when the leader's lease expires. */
  async function tryBecomeLeader() {
    await load();
    const result = await withStateLock(STATE_FILE(), 'leader', async () => {
      const disk = normalizeState(await readJson(STATE_FILE()), Date.now());
      const decision = acquireLeader(disk, INSTANCE_ID, Date.now(), LEADER_LEASE_MS);
      disk.updatedAt = Date.now();
      await writeJsonAtomic(STATE_FILE(), disk);
      // keep our in-memory copy in sync with the shared facts
      state.leader = disk.leader;
      return decision.leader === true;
    });
    return result;
  }

  /** The leader is the only process that polls. A non-leader with a block in
   *  force waits for the lease to lapse (leader crash) and takes it over in
   *  roughly this interval; it never duplicates a poll. */
  const LEADER_RETRY_MS = 20_000;

  function schedulePoll() {
    if (stopped) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    // Nothing to wait for when EVERY bucket is closed AND the queue is empty.
    // A queued session whose breaker has cleared must still get a release
    // tick — stranding it was a LIVE bug observed 2026-12-26 (a queued session
    // sat while the breaker was open-closed in the same poll tick).
    const now = Date.now();
    let due = null;
    for (const [key, b] of Object.entries(state.buckets)) {
      const pending = pendingCount(state, key) > 0;
      const alw = hasAllowance(b);
      if (!b.blocked && !pending && !alw) continue;
      let d = b.nextCheckAt;
      if ((d === null || d === undefined) && alw && !b.blocked) d = now + 1000;
      if (d === null || d === undefined) {
        d = b.blocked
          ? now + nextCheckDelayMs({ level: 0, resetAt: soonestBlockedReset(b, now), now, jitter: () => lastPollJitter })
          : now + Math.min(30 * 60_000, Math.max(60_000, nextCheckDelayMs({ level: 6, now, jitter: () => lastPollJitter })));
      }
      // A cleared bucket with a pending queue: refresh the status on the next
      // tick and release (the timer body calls checkStatus + attemptRelease).
      if (!b.blocked && pending && d <= now) d = now + 60_000;
      // Draining an allowance bucket: release ticks every minute (the endpoint
      // itself is only hit when the bucket's own next check is due).
      if (alw && !b.blocked && !isPaused(b) && pending) d = Math.min(d, now + CLEAR_RELEASE_CHECK_MS);
      if (due === null || d < due) due = d;
    }
    if (due === null) return;
    const delay = Math.max(0, due - now);
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      try {
        lastPollJitter = Math.random();
        const leader = await tryBecomeLeader();
        if (!leader) {
          // Another process owns the poll for this account. Re-check the
          // lease later; never hit the endpoint from here.
          pollTimer = setTimeout(() => { pollTimer = null; schedulePoll(); }, LEADER_RETRY_MS);
          pollTimer.unref?.();
          return;
        }
        await checkStatus({ dueOnly: true });
        await attemptRelease();
      } catch (e) {
        log.warn?.('[dsh-quota-guardian] poll failed: %s', messageOf(e));
      } finally {
        schedulePoll();
      }
    }, delay);
    pollTimer.unref?.();
  }

  async function onQuotaFailure(payload) {
    await load();
    const { failure, sessionId, windowHint, model, turn, step } = payload;
    const cat = classifyFailure(failure);
    if (cat.kind !== 'quota') return false;
    const now = Date.now();
    // The failure belongs to the bucket of the provider/account that served the
    // failing request — never to a global breaker.
    const bucketKey = failureBucketKey(payload);
    const provider = providerOfBucketKey(bucketKey);
    const bucket = getBucket(state, bucketKey);
    const opened = !bucket.blocked;
    const adapter = adapterFor(provider);
    const hints = adapter.hints(failure);
    const hint = windowHint ?? hints.windowHint ?? windowHintFromError(failure);
    applyFailure(state, failure, now, {
      bucket,
      windowHint: hint ?? null,
      model: model ?? null,
      jitter: () => lastPollJitter,
    });
    bucket.hints = {
      retryAfterMs: hints.retryAfterMs ?? bucket.hints?.retryAfterMs ?? null,
      resetAt: hints.retryAfterMs ? now + hints.retryAfterMs : (bucket.hints?.resetAt ?? null),
      lastFailureAt: now,
    };
    if (sessionId) sessionBuckets.set(sessionId, bucketKey);
    if (sessionId) {
      // Incident-scoped dedupe (operator decision 2026-12-30): the dedupe key
      // is the failing REQUEST (an incident fingerprint), not a permanent
      // per-session done marker. The old freshness rule (force:true when the
      // event was newer than the row's settle, then reopenDone) re-armed the
      // single `sessionId::workRef` row forever — and workRef is almost always
      // null, so a settled resume pointer suppressed every LATER quota
      // incident of that session once one had resumed. The new semantics:
      //   • an echo of a failure this row already carries (both observers
      //     deliver the same LlmFailure — same requestId, or the same turn/
      //     step when the id is absent) folds onto the row: no reopen, no
      //     double enqueue, no second resume after it settles done;
      //   • a genuinely NEW quota failure enqueues a NEW generation row
      //     (sessionId::workRef#<n>) and supersedes any still-queued row of
      //     that family. Done rows stay in the queue as audit history — they
      //     are never deleted nor overwritten.
      const workRef = typeof payload.workRef === 'string' ? payload.workRef : null;
      const requestId =
        typeof payload.requestId === 'string' && payload.requestId ? payload.requestId
        : failure && typeof failure.requestId === 'string' && failure.requestId ? failure.requestId
        : null;
      const fp = incidentFingerprint({ sessionId, workRef, requestId, turn: turn ?? null, step: step ?? null, failure });
      const enq = enqueueResume(state, {
        sessionId,
        provider,
        bucket: bucketKey,
        errorCategory: cat.category,
        turn: typeof turn === 'number' ? turn : null,
        step: typeof step === 'number' ? step : null,
        model: model ?? null,
        workRef,
        incidentId: fp.id,
        incidentKeys: fp.keys,
        incidentCoarseKeys: fp.coarseKeys,
        incidentEchoOnly: fp.echoOnly,
        idempotencyKey: typeof payload.idempotencyKey === 'string' ? payload.idempotencyKey : null,
      }, now);
      if (enq.reopened) {
        log.info?.('[dsh-quota-guardian] re-opened done resume pointer for session %s (new quota failure)', sessionId);
      } else if (!enq.added && enq.reason) {
        // Silence here hid the 2026-12-27 incident: always say WHY an event
        // did not queue (duplicate-incident / duplicate / missing-session).
        log.info?.('[dsh-quota-guardian] enqueue filtered (%s) for session %s', enq.reason, sessionId);
      }
    }
    await save();
    if (opened || pollTimer === null) {
      if (opened) {
        log.info?.(
          '[dsh-quota-guardian] quota breaker OPEN (category=%s, queued=%d) — status poll in %ds',
          cat.category,
          pendingCount(state, bucketKey),
          Math.round(((bucket.nextCheckAt ?? now) - now) / 1000),
        );
      }
      schedulePoll();
    }
    return { bucket: bucketKey };
  }

  // ── pre-flight gate (automated HELM work) ──────────────────────────────────
  // While the breaker is open, a dispatch/capability/scheduler call is queued
  // as a WORK POINTER (no prompt payload) instead of starting and spending a
  // 429 per session. User controls, memory, board, mail and inspection tools
  // are not gated.

  const gateQueue = []; // in-memory pending gate intents

  /** Provider of an agent object: current selection first, then live options
   *  (mirrors packages/helm providerOfAgent). */
  function providerOfAgent(agent) {
    try {
      const selected = agent?.model?.current?.()?.provider;
      if (typeof selected === 'string' && selected.trim()) return selected.trim();
    } catch {}
    try {
      const configured = agent?.options?.provider;
      if (typeof configured === 'string' && configured.trim()) return configured.trim();
    } catch {}
    return undefined;
  }

  /** Bucket a failing request is charged to: the payload's own provider/account
   *  (never a global default), else what this session was last seen on, else the
   *  primary bucket (the legacy single-provider behaviour). */
  function failureBucketKey(payload) {
    const p = payload && typeof payload.provider === 'string' && payload.provider.trim() ? payload.provider : null;
    const account = payload && (payload.account ?? payload.seatId);
    if (p) return bucketKeyFor(p, account);
    const known = payload && payload.sessionId ? sessionBuckets.get(String(payload.sessionId)) : null;
    return known ?? PRIMARY_BUCKET;
  }

  /** Last known bucket of a session id, or null when unresolvable. */
  function knownBucketOfSession(id) {
    if (typeof id !== 'string' || !id) return null;
    try {
      const live = ctx.get('agents')?.get?.(id);
      const p = providerOfAgent(live);
      if (p) return bucketKeyFor(p);
    } catch {}
    if (sessionBuckets.has(id)) return sessionBuckets.get(id);
    const row = state.queue.find((q) => q.sessionId === id);
    return row ? rowBucket(row) : null;
  }

  // Tool families (both spellings each).
  const DISPATCH_TOOLS = new Set([
    'helm_dispatch', 'helm_crew_dispatch', 'hive_dispatch', 'helm_peer_spawn', 'hive_peer_spawn',
    'subagent', 'subagent_spawn', 'subagent_fork', 'subagent_start', 'spawn_agent', 'agent_spawn',
    'dispatch', 'capability_dispatch', 'schedule_run',
  ]);
  // tool -> argument naming the TARGET session
  const SEND_TARGET_ARG = {
    helm_prompt: 'childId', helm_resume: 'childId', helm_crew_send: 'session', hive_send: 'session',
    helm_peer_message: 'peer', hive_peer_message: 'peer',
  };
  const SIGNAL_TOOLS = new Set(['hive_signal', 'helm_comms_signal']);

  /** Provider of a `provider/model` route spec; a bare model id rides the caller's provider. */
  function providerOfModelSpec(spec, callerProvider) {
    if (typeof spec !== 'string' || !spec.trim()) return callerProvider;
    const slash = spec.trim().indexOf('/');
    return slash > 0 ? spec.trim().slice(0, slash) : callerProvider;
  }

  /**
   * The bucket(s) the tool call will spend model quota on, or [] when the call
   * is never gated (e.g. mail to a capability name). Mirrors the routing the
   * HELM tools apply: explicit `model` / `coordinators[].model` first, otherwise
   * the dispatching session's provider anchor (role presets only pick a model
   * within that provider).
   */
  function targetBuckets(toolName, args, exec) {
    const caller = providerOfAgent(exec && exec.agent);
    const callerId = exec && exec.agent && (exec.agent.session?.id ?? exec.agent.id);
    const callerBucket = caller
      ? bucketKeyFor(caller)
      : (callerId ? (knownBucketOfSession(String(callerId)) ?? PRIMARY_BUCKET) : PRIMARY_BUCKET);
    const callerProvider = providerOfBucketKey(callerBucket);
    if (DISPATCH_TOOLS.has(toolName)) {
      const keys = new Set();
      let specs = [];
      if (typeof args.model === 'string') specs.push(args.model);
      let coordinators = args.coordinators;
      if (typeof coordinators === 'string') { try { coordinators = JSON.parse(coordinators); } catch { coordinators = null; } }
      if (Array.isArray(coordinators)) {
        for (const c of coordinators) specs.push(c && typeof c.model === 'string' ? c.model : undefined);
      }
      if (specs.length === 0) specs = [undefined];
      for (const spec of specs) keys.add(bucketKeyFor(providerOfModelSpec(spec, callerProvider)));
      return [...keys];
    }
    if (Object.hasOwn(SEND_TARGET_ARG, toolName)) {
      const target = args[SEND_TARGET_ARG[toolName]];
      const resolved = typeof target === 'string' ? knownBucketOfSession(target) : null;
      // An unresolvable target (e.g. a peer mail name) falls back to the caller's provider.
      return [resolved ?? callerBucket];
    }
    if (SIGNAL_TOOLS.has(toolName)) {
      // Mail: only a SESSION recipient with a known provider is gated, by that
      // session's bucket. A capability name (or any unresolved recipient) is a
      // pointer drop, not model work, and is never gated.
      const recipient = args.recipient;
      const resolved = typeof recipient === 'string' ? knownBucketOfSession(recipient) : null;
      return resolved ? [resolved] : [];
    }
    return [callerBucket];
  }

  async function gateToolExecution(exec) {
    try {
      const toolName = exec && typeof exec.name === 'string' ? exec.name : '';
      if (!GATED_TOOLS.has(toolName)) return { kind: 'allow' };
      await load();
      const agent = exec && exec.agent;
      const sessionId = agent && (agent.session?.id ?? agent.id) ? String(agent.session?.id ?? agent.id) : null;
      const args = exec && exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
      const callerProvider = providerOfAgent(agent);
      if (sessionId && callerProvider) sessionBuckets.set(sessionId, bucketKeyFor(callerProvider));
      // Gate ONLY when a bucket this call would spend is blocked. Another
      // provider's block never stops it.
      const targets = targetBuckets(toolName, args, exec);
      if (targets.includes(bucketKeyFor('github-copilot')) && !state.buckets[bucketKeyFor('github-copilot')]) {
        // First sight of Copilot work: start tracking its allowance now.
        if (await ensureAllowanceBuckets(true)) schedulePoll();
      }
      const blockedKey = targets.find((k) => state.buckets[k] && state.buckets[k].blocked);
      let pausedKey = null;
      if (!blockedKey) {
        const pausedKeys = targets.filter((k) => state.buckets[k] && isPaused(state.buckets[k]));
        if (pausedKeys.length > 0) {
          // An active operator grant lets the paused bucket pass; a real 429
          // block (above) is never lifted by a grant.
          const grants = await overrides.list();
          pausedKey = pausedKeys.find((k) => !grantCovers(grants, k, sessionId, nowMs())) ?? null;
        }
      }
      const gateKey = blockedKey ?? pausedKey;
      if (!gateKey) return { kind: 'allow' };
      const paused = !blockedKey;
      const bucket = state.buckets[gateKey];
      const pauseWhy = paused ? (bucket.allowance && bucket.allowance.reason) || 'allowance-spent' : null;
      // Work reference: NEVER a prompt fragment. A prompt/brief/message text
      // is sensitive; the pointer carries only the tool name plus a short
      // stable hash of the argument set (no readable prompt content).
      let workRef = `tool:${toolName}`;
      try {
        const intentArg = ['intent', 'prompt', 'taskBrief', 'brief', 'text', 'message', 'instructions', 'label', 'capability', 'name']
          .map((k) => args[k]).find((v) => typeof v === 'string' && v.length > 0);
        if (intentArg) {
          const digest = createHash('sha256').update(String(intentArg)).digest('hex').slice(0, 10);
          workRef = `tool:${toolName}:${digest}`;
        }
      } catch {}
      const now = Date.now();
      if (sessionId) {
        enqueueResume(state, {
          sessionId, workRef, provider: providerOfBucketKey(gateKey), bucket: gateKey, errorCategory: paused ? pauseWhy : 'quota-gated',
          idempotencyKey: `gate:${toolName}:${workRef}`,
        }, now);
        await save();
        schedulePoll();
      }
      // The gate is capacity scheduling, not a refusal: we record the intent
      // and deny the dispatch with a structured QUEUED receipt so the model
      // knows the work is parked (not failed) and will resume when quota
      // clears. The deny skips the tool body, so no session is spawned and no
      // 429 is spent.
      const blockedWindows = WINDOWS.filter((w) => bucket.windows[w].blocked);
      const blockedModels = Object.keys(bucket.modelConstraints || {}).filter((m) => bucket.modelConstraints[m]?.blocked);
      const idempotencyKey = `gate:${toolName}:${workRef}`;
      const reason = paused
        ? `queued: automated ${toolName} work is paused by quota (${gateKey}); no session was started. The pointer is in the durable queue and the operator decides when it continues.`
        : `queued: automated ${toolName} work is paused by quota (${gateKey}); no session was started. The pointer is in the durable queue and will resume automatically when quota allows.`;
      gateQueue.push({ sessionId, workRef, toolName, idempotencyKey, at: now });
      log.info?.('[dsh-quota-guardian] pre-flight gate queued %s for %s (bucket %s)', toolName, sessionId ?? 'unknown-session', gateKey);
      return { kind: 'deny', reason, info: { name: 'QuotaGuardianQueued', code: 'QUOTA_GUARD_QUEUED' } };
    } catch (e) {
      log.warn?.('[dsh-quota-guardian] pre-flight gate failed: %s', messageOf(e));
      return { kind: 'allow' }; // fail-open for the gate itself: never break tools on our error
    }
  }

  // ── native retry suppression for quota codes while the breaker is open ─────
  // Hook tools/pre-execute only gates; the retry policy seam is a static
  // provider registration captured in PreparedLlmCall.retryPolicy. We cannot
  // mutate a frozen policy per failure; instead the `agent/request-error`
  // observer decides on the return channel. While the breaker is open, a
  // RATE_LIMIT/QUOTA failure is turned terminal (return undefined after
  // delegating next() so a later listener can still retry) UNLESS a listener
  // explicitly retried. Implemented below in the waterfall handler.

  // ── session failure observers ──────────────────────────────────────────────

  // 1) The public agent-loop waterfall (cordis waterfall: listeners run
  //    outermost-first and a listener that does NOT call next() vetoes the
  //    rest of the chain, including the native retry executor).
  //
  //    For a CONFIRMED long-window quota block (daily/weekly/monthly or a
  //    per-model constraint opened by this failure, i.e. the breaker is open
  //    after classification) we VETO the chain: return undefined without
  //    calling next(). That is what stops the default @deepseek-ai/dsh-llm-retry
  //    five-retry budget (500ms..10s, RATE_LIMIT in retryableCodes) from
  //    hammering Berget while a long quota window is exhausted. The poller
  //    owns recovery; the session is durably queued.
  //
  //    For an ordinary transient 429 / non-quota failure we call next()
  //    unchanged so native retry/terminal behaviour is preserved. A quota
  //    failure while the breaker is NOT open (no confirmed long block — e.g.
  //    a single stray 429 before the status poll has confirmed a window) is
  //    likewise delegated, so short native retries still apply to transient
  //    throttling.
  const offRequestError = ctx.on?.('agent/request-error', async (payload, next) => {
    let quotaFamily = false;
    let veto = false;
    try {
      const agent = payload && payload.agent;
      const failure = payload && payload.failure;
      const provider = payload && payload.provider;
      const sessionId = agent && agent.session && agent.session.id ? String(agent.session.id) : (agent && agent.id ? String(agent.id) : null);
      const model = payload && payload.model ? String(payload.model) : undefined;
      if (failure) {
        const cat = classifyFailure(failure);
        quotaFamily = cat.kind === 'quota';
        if (sessionId) {
          await onQuotaFailure({
            failure,
            provider,
            account: payload && payload.account,
            sessionId,
            model,
            requestId: failure && typeof failure.requestId === 'string' && failure.requestId ? failure.requestId : undefined,
            turn: payload && typeof payload.turn === 'number' ? payload.turn : undefined,
            step: payload && typeof payload.step === 'number' ? payload.step : undefined,
          }).catch((e) => {
            log.warn?.('[dsh-quota-guardian] request-error observer failed: %s', messageOf(e));
          });
        }
        await load();
        // Confirmed block: the breaker is open after classification. Only then
        // do we veto the native retry budget. An unconfirmed quota error
        // (breaker not open) delegates normally.
        const failedBucket = state.buckets[failureBucketKey({ provider, sessionId, account: payload && payload.account })];
        veto = quotaFamily && !!failedBucket && failedBucket.blocked === true;
      }
    } catch (e) {
      log.warn?.('[dsh-quota-guardian] request-error observer threw: %s', messageOf(e));
    }
    if (veto) {
      // Do NOT call next(): the native retry executor (and any other recovery
      // listener) is skipped for this failed step. Returning undefined leaves
      // the failure terminal; the session is already queued above and the
      // poller will resume it when every window allows.
      log.info?.('[dsh-quota-guardian] suppressed native retry for blocked quota failure (provider=%s)', payload?.provider ?? 'unknown');
      return undefined;
    }
    return next();
  });

  // 2) The durable turn/end error — the terminal record when no retry owner
  //    remains. This is the always-available fallback when the waterfall is
  //    absent or already delegated by another plugin.
  const offSessionEvent = ctx.on?.('session/event', (session, event) => {
    try {
      if (!event || event.type !== 'turn/end') return;
      const reason = event.data && event.data.reason;
      if (!reason || reason.kind !== 'error' || !reason.error) return;
      const sessionId = session && session.id ? String(session.id) : null;
      if (!sessionId) return;
      const provider = event.data && event.data.provider;
      const model = (event.data && event.data.model) || null;
      const turn = event.data && typeof event.data.turn === 'number' ? event.data.turn : undefined;
      // The turn/end echo may carry the failing step (and the requestId lives
      // on the same LlmFailure the request-error observer saw) — both fold the
      // echo onto the incident row instead of enqueueing a second one.
      const step = event.data && typeof event.data.step === 'number' ? event.data.step
        : (reason && typeof reason.step === 'number' ? reason.step : undefined);
      const requestId = reason.error && typeof reason.error.requestId === 'string' && reason.error.requestId
        ? reason.error.requestId
        : undefined;
      onQuotaFailure({
        failure: reason.error, provider, account: event.data && event.data.account, sessionId, model,
        turn, step, requestId,
      }).catch((e) => {
        log.warn?.('[dsh-quota-guardian] session/event observer failed: %s', messageOf(e));
      });
    } catch (e) {
      log.warn?.('[dsh-quota-guardian] session/event observer threw: %s', messageOf(e));
    }
  });

  // ── resume / release ───────────────────────────────────────────────────────

  /**
   * Send the continuation to one existing session. Uses the live agent when
   * one exists (followup wakes an idle driver), otherwise resumes the durable
   * session via ctx.agents.resume() and sends the same followup.
   *
   * Returns { ok, resumedBy: 'live'|'resume'|'none', error? }.
   */
  async function resumeSession(sessionId) {
    const agents = ctx.get('agents');
    if (!agents) return { ok: false, resumedBy: 'none', error: 'no-agents-service' };

    const live = typeof agents.get === 'function' ? agents.get(sessionId) : undefined;
    if (live && typeof live.followup === 'function') {
      const msg = makeContinuationMessage();
      if (!msg) return { ok: false, resumedBy: 'live', error: 'message-factory-unavailable' };
      live.followup(msg);
      return { ok: true, resumedBy: 'live' };
    }

    if (typeof agents.resume !== 'function') {
      return { ok: false, resumedBy: 'none', error: 'resume-api-unavailable' };
    }
    const handle = await agents.resume({ resumeSessionId: sessionId });
    const agent = handle && handle.agent ? handle.agent : handle;
    if (!agent || typeof agent.followup !== 'function') {
      return { ok: false, resumedBy: 'resume', error: 'resumed-agent-has-no-followup' };
    }
    const msg = makeContinuationMessage();
    if (!msg) return { ok: false, resumedBy: 'resume', error: 'message-factory-unavailable' };
    agent.followup(msg);
    return { ok: true, resumedBy: 'resume' };
  }

  /**
   * Build the continuation UserMessage. createUserMessage lives in dsh-llm,
   * which this plugin may not resolve; if so we synthesize the minimal frozen
   * message shape (id/role/content/source) — the same shape the harness uses.
   */
  let createUserMessageFn = null;
  async function resolveMessageFactory() {
    if (createUserMessageFn) return createUserMessageFn;
    try {
      const mod = await import('@deepseek-ai/dsh-llm').catch(() => null);
      if (mod && typeof mod.createUserMessage === 'function') createUserMessageFn = mod.createUserMessage;
    } catch {
      // fall through to the minimal shape
    }
    return createUserMessageFn;
  }
  let messageCounter = 0;
  function makeContinuationMessage() {
    const content = [{ type: 'text', text: CONTINUATION_TEXT }];
    if (createUserMessageFn) {
      return createUserMessageFn({ content, source: { kind: 'user' } });
    }
    messageCounter += 1;
    return {
      id: `quota-guardian-${Date.now()}-${messageCounter}`,
      role: 'user',
      content,
      source: { kind: 'user' },
    };
  }

  /**
   * One release tick: gate on all windows, then release the plan (canary
   * first, then gradual), marking each item resuming before the call and
   * done/failed after. Never runs two releases concurrently.
   */
  /**
   * One release tick: gate on all windows, then release the plan (canary =
   * first existing queued session, then gradual). Cross-process single-flight
   * is enforced by a durable `inflight` lease claim inside the state lock (not
   * just an in-process flag): whatever process claims the current head owns
   * the resume, and no other process resumes until the claim settles or its
   * lease expires.
   *
   * Canary failure semantics (operator ruling):
   *   - failure classified quota-family  -> re-block the breaker (windows stay
   *     blocked / become blocked), back off the poll, stop this tick;
   *   - any other failure (session missing, resume API unavailable, ...) ->
   *     normal failure handling: the row stays queued, attempts increment,
   *     failed after 3.
   */
  async function attemptRelease() {
    await load();
    if (releaseInFlight || stopped) return { released: [] };
    releaseInFlight = true;
    try {
      const now = Date.now();
      // Pick the first bucket (primary first) whose own gate allows a release.
      // Single-flight stays GLOBAL: one live claim anywhere blocks every bucket.
      const keys = Object.keys(state.buckets).sort((a, b) => (a === PRIMARY_BUCKET ? -1 : b === PRIMARY_BUCKET ? 1 : 0));
      let plan = null;
      let bucket = null;
      let lastReason = 'empty-queue';
      // A bucket-wide operator grant lifts the allowance pause for release too.
      const grants = keys.some((k) => isPaused(state.buckets[k])) ? await overrides.list() : [];
      const pausedFor = (b) => isPaused(b) && !bucketWideGrant(grants, b.key, nowMs());
      for (const key of keys) {
        const b = state.buckets[key];
        const canaryOnly = adapterFor(b.provider).canaryOnly === true;
        const gate = canRelease(state, now, { bucket: b, canaryOnly, paused: pausedFor(b) });
        if (gate.ok === false) {
          // A stale durable lease is reclaimable; a live one is respected.
          if (gate.reason === 'single-flight') {
            const live = state.inflight && state.inflight.expiresAt > now
            if (live) return { released: [], reason: gate.reason }
            state.inflight = null
          } else {
            if (lastReason === 'empty-queue' || key === PRIMARY_BUCKET) lastReason = gate.reason;
            continue;
          }
        }
        const p = planRelease(state, { now, canaryBatch: 1, batch: 1, bucket: b, canaryOnly, paused: pausedFor(b) });
        if (p.release.length === 0) { lastReason = p.reason; continue; }
        plan = p; bucket = b;
        break;
      }
      if (!plan) return { released: [], reason: lastReason };
      const canaryOnly = adapterFor(bucket.provider).canaryOnly === true;
      const released = [];
      for (const key of plan.release) {
        // Cross-process single-flight claim: take the durable inflight lease
        // for this key inside the state lock, checking the done marker and
        // row state on the shared file. The claim is persisted BEFORE the
        // resume call so a crash mid-resume leaves a reclaimable lease.
        const claim = await withStateLock(STATE_FILE(), 'claim', async () => {
          const disk = normalizeState(await readJson(STATE_FILE()), Date.now());
          if (disk.processedKeys[key] === 'done') return { skip: true, reason: 'already-done' };
          if (disk.inflight && typeof disk.inflight.key === 'string' && disk.inflight.key !== key && disk.inflight.expiresAt > Date.now()) {
            return { skip: true, reason: 'single-flight' };
          }
          const diskItem = disk.queue.find((q) => q.key === key);
          if (!diskItem) return { skip: true, reason: 'missing-row' };
          if (diskItem.state !== 'queued' && diskItem.state !== 'resuming') return { skip: true, reason: `state-${diskItem.state}` };
          if (diskItem.state === 'resuming' && typeof diskItem.inflightAt === 'number' && Date.now() - diskItem.inflightAt < 120_000) {
            return { skip: true, reason: 'single-flight' };
          }
          diskItem.state = 'resuming';
          diskItem.attempts = (diskItem.attempts || 0) + 1;
          diskItem.inflightAt = Date.now();
          diskItem.updatedAt = Date.now();
          disk.inflight = { key, instanceId: INSTANCE_ID, claimedAt: Date.now(), expiresAt: Date.now() + 120_000 };
          disk.updatedAt = Date.now();
          await writeJsonAtomic(STATE_FILE(), disk);
          return { skip: false };
        });
        if (claim.skip) {
          if (claim.reason === 'single-flight') break;
          continue;
        }
        // Mirror the claim into our in-memory copy so save()/merge sees it.
        const item = state.queue.find((q) => q.key === key);
        if (!item) {
          await releaseInflight(key);
          continue;
        }
        item.state = 'resuming';
        item.attempts = (item.attempts || 0) + 1;
        item.inflightAt = Date.now();
        item.updatedAt = Date.now();
        state.inflight = { key, instanceId: INSTANCE_ID, claimedAt: Date.now(), expiresAt: Date.now() + 120_000 };
        await save();
        let outcome;
        try {
          outcome = await resumeSession(item.sessionId);
        } catch (e) {
          outcome = {
            ok: false,
            error: classifyResumeError(e),
            quota: isQuotaResumeError(e),
            retryAfterMs: e && typeof e.failure?.providerRetryAfterMs === 'number' ? e.failure.providerRetryAfterMs : null,
          };
        }
        if (outcome.ok) {
          markResumed(state, key, Date.now());
          // Canary-only bucket: the resume going through is the ONLY availability
          // evidence it can have, so it clears the bucket.
          if (canaryOnly && getBucket(state, bucket.key).blocked) clearBucket(state, getBucket(state, bucket.key), Date.now());
          if (getBucket(state, bucket.key).canaryPending) getBucket(state, bucket.key).canaryPending = false;
          state.inflight = null;
          settledInflightKeys.add(key);
          released.push({ key, sessionId: item.sessionId, via: outcome.resumedBy });
          log.info?.('[dsh-quota-guardian] resumed session %s (via %s)', item.sessionId, outcome.resumedBy);
          await save();
          continue;
        }
        // Failure path — classify the error.
        const failureCat = outcome.quota ? 'quota' : null;
        if (failureCat === 'quota') {
          // Canary (or any resume) hit a quota error again: re-block and
          // back off. The session stays queued; the poller waits.
          applyFailure(state, { code: 'RATE_LIMIT', status: 429, providerRetryAfterMs: outcome.retryAfterMs ?? null }, Date.now(), {
            bucket: getBucket(state, bucket.key),
            jitter: () => lastPollJitter,
          });
          // A canary-only bucket backs off exponentially (never pulled in).
          if (canaryOnly) backoffBucket(state, getBucket(state, bucket.key), Date.now(), { retryAfterMs: outcome.retryAfterMs, jitter: () => lastPollJitter });
          item.lastError = 'resume-quota';
          item.updatedAt = Date.now();
          state.inflight = null;
          settledInflightKeys.add(key);
          await save();
          log.warn?.('[dsh-quota-guardian] resume hit quota again (%s) — re-blocked and backlogged', item.sessionId);
          break;
        }
        item.state = 'queued';
        item.inflightAt = null;
        item.lastError = outcome.error || 'resume-error';
        item.updatedAt = Date.now();
        if (item.attempts >= 3) {
          markFailed(state, key, outcome.error || 'resume-error', Date.now());
          log.warn?.('[dsh-quota-guardian] resume failed permanently for session %s (%s)', item.sessionId, outcome.error);
        } else {
          log.warn?.('[dsh-quota-guardian] resume attempt %d failed for session %s (%s)', item.attempts, item.sessionId, outcome.error);
        }
        state.inflight = null;
        settledInflightKeys.add(key);
        await save();
        break;
      }
      return { released, phase: plan.phase };
    } finally {
      releaseInFlight = false;
    }
  }

  /** Clear a stale/abandoned durable inflight lease for KEY (best effort). */
  async function releaseInflight(key) {
    try {
      await withStateLock(STATE_FILE(), 'release', async () => {
        const disk = normalizeState(await readJson(STATE_FILE()), Date.now());
        if (disk.inflight && disk.inflight.key === key) {
          disk.inflight = null;
          disk.updatedAt = Date.now();
          await writeJsonAtomic(STATE_FILE(), disk);
        }
      });
    } catch {}
  }

  function classifyResumeError(e) {
    const m = messageOf(e).toLowerCase();
    if (m.includes('no-factory') || m.includes('no agent factory')) return 'resume-no-factory';
    if (m.includes('persist') || m.includes('not found') || m.includes('enoent')) return 'resume-session-missing';
    return 'resume-error';
  }

  /** Classify a thrown resume error as quota-family (hit limit again) too. */
  function isQuotaResumeError(e) {
    try {
      const f = e && typeof e === 'object' ? e : {};
      if (f.failure && classifyFailure(f.failure).kind === 'quota') return true;
      if (typeof f.code === 'string' && classifyFailure({ code: f.code, status: f.status, message: f.message }).kind === 'quota') return true;
      const m = messageOf(e);
      if (/\b429\b/.test(m) || /rate.?limit/i.test(m) || /quota|usage.?limit|insufficient/i.test(m)) return true;
    } catch {}
    return false;
  }

  // ── HTTP surface (sanitized) ───────────────────────────────────────────────

  /** Sanitized status plus per-bucket policy state and active operator grants.
   *  Evaluating grants here prunes (and audits) expired ones. */
  async function fullStatus() {
    const now = nowMs();
    const out = publicStatus(state, now, { canaryOnlyFor });
    const grants = await overrides.list();
    const policy = (await readPolicy()).copilot;
    for (const [key, b] of Object.entries(out.buckets)) {
      b.overrides = grants.filter((g) => g.bucket === key).map(publicGrant);
      b.policy = b.allowanceState ? { state: b.allowanceState, reserveFraction: policy.reserveFraction ?? DEFAULT_RESERVE_FRACTION } : null;
    }
    out.overrides = grants.map(publicGrant);
    return out;
  }

  const canaryOnlyFor = (provider) => adapterFor(provider).canaryOnly === true;

  function json(res, status, payload) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(payload));
  }

  /** Same-origin fence for the POST Check-now route (mirrors dsh-berget-usage's
   *  isAllowedPostOrigin): no Origin header = non-browser client; otherwise the
   *  Origin host must equal Host or be a known-local/tailnet origin. */
  function isAllowedPostOrigin(originHeader, hostHeader) {
    if (!originHeader) return true;
    let origin;
    try { origin = new URL(originHeader); } catch { return false; }
    const originHost = (origin.host || '').toLowerCase();
    const host = String(hostHeader ?? '').toLowerCase();
    if (originHost.length > 0 && originHost === host) return true;
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(originHost)) return true;
    if (originHost.endsWith('.ts.net')) return true;
    return false;
  }

  // Register the HTTP surface. Composition order must not decide whether the
  // routes exist: with an empty `inject` this plugin can activate BEFORE the
  // webserver row provides `webServer` (observed live 2026-12-26 — the plugin
  // was active and handling a real 429 while both routes 404'd because the
  // apply-time probe saw no webServer). Probe now; if absent, park a
  // ctx.inject wait that fires whenever the service appears (the same pattern
  // dsh-berget-usage uses for providerUsage).
  /** null when the request passes the operator fence, else the rejection reason. */
  function operatorFence(headers) {
    const h = headers || {};
    const origin = h.origin;
    if (!origin) return 'missing-origin';
    let originHost;
    try { originHost = new URL(origin).host.toLowerCase(); } catch { return 'cross-origin'; }
    const host = String(h.host || '').toLowerCase();
    if (!originHost || originHost !== host) return 'cross-origin';
    return null;
  }

  async function readJsonBody(req) {
    if (req.body !== undefined && req.body !== null) {
      return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    }
    let text = '';
    for await (const chunk of req) {
      text += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      if (text.length > 8192) throw new Error('body-too-large');
    }
    return JSON.parse(text || '{}');
  }

  function registerRoutes(webServer) {
    if (!webServer || typeof webServer.register !== 'function') return false;
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: STATUS_ROUTE,
      handler: async (req, res) => {
        await load();
        json(res, 200, { ok: true, ...(await fullStatus()) });
      },
    }), 'quota-guardian status route');

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: CHECK_ROUTE,
      handler: async (req, res) => {
        // Same-origin fence on the state-changing route.
        if ((req.method || 'GET').toUpperCase() !== 'POST') {
          json(res, 405, { ok: false, reason: 'method-not-allowed' });
          return;
        }
        if (!isAllowedPostOrigin(req.headers?.origin, req.headers?.host)) {
          json(res, 403, { ok: false, reason: 'cross-origin-post' });
          return;
        }
        // Check now: force an immediate status poll and a release attempt.
        // Single-leader: a non-leader still re-reads the shared state and, if
        // it holds the lease (or the lease is free), takes it and checks;
        // otherwise it reports state without hitting the status endpoint.
        try {
          await load();
          loaded = false; // a forced check re-reads the shared file first
          await load();
          const leader = await tryBecomeLeader();
          if (!leader) {
            json(res, 200, { ok: true, checked: false, leader: false, reason: 'another-process-leads', ...(await fullStatus()) });
            return;
          }
          const outcome = await checkStatus({ force: true });
          const released = await attemptRelease();
          if (!state.blocked) {
            json(res, 200, { ok: true, checked: true, leader: true, blocked: false, released: released.released || [], ...(await fullStatus()) });
            return;
          }
          schedulePoll();
          json(res, 200, { ok: true, checked: true, leader: true, blocked: true, cleared: outcome.cleared || [], ...(await fullStatus()) });
        } catch (e) {
          log.warn?.('[dsh-quota-guardian] check-now failed: %s', messageOf(e));
          json(res, 200, { ok: false, errorCategory: 'check-failed', ...(await fullStatus()) });
        }
      },
    }), 'quota-guardian check-now route');

    // Override surface. Operator decision: grants are made from the web UI
    // (POST here, same-origin fenced) or the CLI, both through the same store
    // (24 h cap, audit line, cross-process lock). GET lists active grants;
    // DELETE ?id= revokes one. The fence is a same-origin check, not a
    // security boundary: the audit line and status visibility are the control.
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: OVERRIDE_ROUTE,
      handler: async (req, res) => {
        const method = (req.method || 'GET').toUpperCase();
        if (method === 'GET') {
          json(res, 200, { ok: true, grants: (await overrides.list()).map(publicGrant) });
          return;
        }
        if (method !== 'DELETE' && method !== 'POST') {
          json(res, 405, { ok: false, reason: 'method-not-allowed' });
          return;
        }
        const fence = operatorFence(req.headers);
        if (fence) {
          json(res, 403, { ok: false, reason: fence });
          return;
        }
        if (method === 'POST') {
          let body;
          try { body = await readJsonBody(req); } catch { json(res, 400, { ok: false, reason: 'bad-body' }); return; }
          if (!body || typeof body !== 'object') { json(res, 400, { ok: false, reason: 'bad-body' }); return; }
          await load();
          const bucket = body.bucket;
          const resetAt = state.buckets?.[bucket]?.allowance?.resetAt;
          const result = await overrides.grant({ bucket, scope: body.scope, resetAt: typeof resetAt === 'number' ? resetAt : null });
          if (!result.ok) { json(res, 400, { ok: false, reason: result.reason }); return; }
          log.info?.('[dsh-quota-guardian] operator override granted (scope %s)', result.grant.scope.kind);
          json(res, 200, { ok: true, grant: publicGrant(result.grant) });
          return;
        }
        let id = '';
        try { id = new URL(req.url || '', 'http://local').searchParams.get('id') || ''; } catch {}
        if (!id) { json(res, 400, { ok: false, reason: 'missing-id' }); return; }
        const result = await overrides.revoke(id);
        if (result.ok) log.info?.('[dsh-quota-guardian] operator override revoked');
        json(res, result.ok ? 200 : 404, result.ok ? { ok: true } : { ok: false, reason: result.reason });
      },
    }), 'quota-guardian override route');
    return true;
  }

  const routesRegisteredNow = registerRoutes(ctx.get('webServer'));
  if (!routesRegisteredNow) {
    if (typeof ctx.inject === 'function') {
      // Wait for the webserver row; the callback runs when (or if) it arrives.
      ctx.inject(['webServer'], (wsCtx) => {
        registerRoutes(wsCtx.get('webServer'));
      });
    } else {
      log.warn?.('[dsh-quota-guardian] webServer unavailable and ctx.inject absent — HTTP status route unavailable');
    }
  }

  // ── service exposure (in-process callers can drive the same surface) ───────

  const service = {
    status: async () => {
      await load();
      return (await fullStatus());
    },
    checkNow: async () => {
      await load();
      loaded = false;
      await load();
      const leader = await tryBecomeLeader();
      if (!leader) {
        return { ok: true, checked: false, leader: false, reason: 'another-process-leads', released: [], status: (await fullStatus()) };
      }
      const outcome = await checkStatus({ force: true });
      const release = await attemptRelease();
      schedulePoll();
      return { ...outcome, ...release, leader: true, status: (await fullStatus()) };
    },
    /** Test/ops seam: record a quota failure as if observed at the seam. */
    recordFailure: async (failure, meta = {}) => {
      const observed = await onQuotaFailure({
        failure, provider: meta.provider, account: meta.account, sessionId: meta.sessionId,
        turn: typeof meta.turn === 'number' ? meta.turn : undefined,
        step: typeof meta.step === 'number' ? meta.step : undefined,
        requestId: typeof meta.requestId === 'string' && meta.requestId ? meta.requestId : undefined,
      });
      return { observed, status: (await fullStatus()) };
    },
    /** Test/ops seam: enqueue a resume pointer for an existing session. */
    enqueue: async (input) => {
      await load();
      const now = Date.now();
      const result = enqueueResume(state, input, now);
      await save();
      return { ...result, status: (await fullStatus()) };
    },
  };

  ctx.effect?.(() => {
    const provide = typeof ctx.provide === 'function'
      ? (n, v) => ctx.provide(n, v)
      : ctx.reflect && typeof ctx.reflect.provide === 'function'
        ? (n, v) => ctx.reflect.provide(n, v)
        : null;
    if (!provide) return () => {};
    const dispose = provide('quotaGuardian', service);
    return () => (typeof dispose === 'function' ? dispose() : undefined);
  }, 'quotaGuardian service');

  // ── boot / shutdown ────────────────────────────────────────────────────────

  (async () => {
    try {
      await load();
      await resolveMessageFactory();
      await ensureAllowanceBuckets();
      if (Object.values(state.buckets).some((b) => b.blocked || hasAllowance(b)) || pendingCount(state) > 0) {
        // Restart with a block in force or a pending queue: schedule from
        // persisted state, never reset the queue or the reset prediction.
        schedulePoll();
        log.info?.('[dsh-quota-guardian] rehydrated (blocked=%s, queued=%d, next check in %ds)', state.blocked, pendingCount(state), Math.round(Math.max(0, (state.nextCheckAt ?? 0) - Date.now()) / 1000));
      }
    } catch (e) {
      log.warn?.('[dsh-quota-guardian] boot rehydrate failed: %s', messageOf(e));
    }
  })();

  ctx.on?.('dispose', () => {
    stopped = true;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    offRequestError?.();
    offSessionEvent?.();
    offPreExecute?.();
    // Best-effort lease handoff: a clean shutdown lets another process lead.
    releaseLeader(state, INSTANCE_ID).valueOf();
    Promise.resolve().then(() => withStateLock(STATE_FILE(), 'leader-release', async () => {
      const disk = normalizeState(await readJson(STATE_FILE()), Date.now());
      if (disk.leader && disk.leader.instanceId === INSTANCE_ID) {
        disk.leader = null;
        disk.updatedAt = Date.now();
        await writeJsonAtomic(STATE_FILE(), disk);
      }
    })).catch(() => {});
  });

  log.info?.('[dsh-quota-guardian] applied (state %s, status %s)', STATE_FILE(), STATUS_ROUTE);
}

export {
  classifyFailure,
  sanitizeFailure,
  applyFailure,
  applyStatus,
  enqueueResume,
  reopenDone,
  queueKey,
  incidentFingerprint,
  stableHash,
  planRelease,
  canRelease,
  publicStatus,
  nextCheckDelayMs,
  windowHintFromError,
  windowHasRoom,
  acquireLeader,
  releaseLeader,
  LEADER_LEASE_MS,
} from './core.js';
export { fetchBudgets, sanitizeBudgets, rateLimitFacts } from './budgets.js';
