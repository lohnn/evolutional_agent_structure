/**
 * dsh-quota-guardian — quota-aware circuit breaker + durable resume queue
 * for provider quota exhaustion (Berget 429 / QUOTA, and the same shape for
 * any provider that exposes a budget status endpoint).
 *
 * Own-layer plugin (no upstream DSH edits). It:
 *   1. observes quota-family model failures through the public
 *      `agent/request-error` waterfall (delegating next() unchanged) and
 *      `session/event` turn/end errors (the terminal failure the harness
 *      records when no retry owner remains);
 *   2. opens a per-account/provider breaker, marks the windows that must
 *      clear before automated work resumes (daily/weekly/monthly tracked
 *      independently), and enqueues a durable pointer for the affected
 *      session — never a duplicated prompt payload;
 *   3. polls the Berget seat-budget endpoint (/v1/seats/budgets, token-free,
 *      no refresh writing) on an adaptive schedule (5 min while waiting,
 *      exponential + jitter toward 15–30 min, an immediate check at a
 *      predicted reset, manual Check now);
 *   4. recovers through a single-flight canary and then a gradual release of
 *      the existing sessions exactly once, via ctx.agents.resume() for cold
 *      sessions or the live agent's followup() for still-live ones;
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
import {
  WINDOWS,
  createState,
  normalizeState,
  classifyFailure,
  sanitizeFailure,
  applyFailure,
  applyStatus,
  enqueueResume,
  markResumed,
  markFailed,
  pendingCount,
  planRelease,
  canRelease,
  publicStatus,
  nextCheckDelayMs,
  earliestResetAt,
} from './core.js';
import { fetchBudgets, sanitizeErrorForLog } from './budgets.js';

export const name = 'dsh-quota-guardian';
export const inject = { optional: ['agents', 'sessions', 'credentials', 'webServer', 'bergetAuth'] };

const STATE_FILE = () => process.env.DSH_QUOTA_GUARDIAN_STATE || join(homedir(), '.dsh', 'quota-guardian.json');
const CRED_STATE_FILE = () => join(homedir(), '.dsh', 'berget-credentials.json');
const STATUS_ROUTE = '/api/quota-guardian/status';
const CHECK_ROUTE = '/api/quota-guardian/check';

const CONTINUATION_TEXT =
  'Quota is available again. The previous attempt stopped because the model provider reported a quota/rate-limit error. ' +
  'Review the conversation, check the outcome of any interrupted work before repeating it, and continue from where you stopped.';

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
    const own = { pid: process.pid, at: Date.now(), op };
    let fd;
    try {
      fd = openSync(lockFile, 'wx');
      try { writeSync(fd, JSON.stringify(own)); } finally { closeSync(fd); }
      try {
        return await fn();
      } finally {
        try {
          const holder = JSON.parse(await readFile(lockFile, 'utf8'));
          if (holder && holder.pid === own.pid && holder.op === op) {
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
  const state = createState(Date.now());
  let loaded = false;
  let stopped = false;
  let pollTimer = null;
  let pollInFlight = null;      // single-flight promise for a status check
  let releaseInFlight = false;
  let lastPollJitter = 0.5;

  // ── state persistence ──────────────────────────────────────────────────────

  /** Merge two normalized states: durable queue rows are unioned by key,
   *  terminal-done is sticky, and counters are max/most-recent. Used when a
   *  second process wrote the shared file since we loaded it. */
  function mergeState(disk, mine) {
    const merged = { ...disk };
    // sticky terminal state + newest row wins for a shared key
    const byKey = new Map(disk.queue.map((q) => [q.key, q]));
    for (const q of mine.queue) {
      const prev = byKey.get(q.key);
      if (!prev) { merged.queue.push(q); byKey.set(q.key, q); continue; }
      if (prev.state === 'done' && q.state !== 'done') continue; // never regress a done row
      const rank = { cancelled: 0, done: 1, failed: 2, resuming: 3, queued: 4 };
      if ((rank[q.state] ?? 0) >= (rank[prev.state] ?? 0)) byKey.set(q.key, q);
      else if (prev.state === 'resuming' && q.state === 'done') byKey.set(q.key, q);
    }
    merged.queue = [...byKey.values()];
    merged.processedKeys = { ...disk.processedKeys, ...mine.processedKeys };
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
      merged.windows[w] = {
        ...d,
        blocked: winner.blocked === true,
        usedPercent: m.usedPercent ?? d.usedPercent,
        resetAt: m.resetAt ?? d.resetAt,
        blockedAt: Math.min(d.blockedAt ?? Infinity, m.blockedAt ?? Infinity) === Infinity ? null : Math.min(d.blockedAt ?? Infinity, m.blockedAt ?? Infinity),
        lastSuspectAt: Math.max(d.lastSuspectAt ?? 0, m.lastSuspectAt ?? 0) || null,
        lastResetSeenAt: Math.max(d.lastResetSeenAt ?? 0, m.lastResetSeenAt ?? 0) || null,
      };
    }
    // blocked is derived from the windows, never unioned: a clear observed by
    // one process must survive the merge (unioning would re-open the breaker).
    merged.blocked = WINDOWS.some((w) => merged.windows[w].blocked);
    merged.lastErrorCategory = mine.lastErrorCategory ?? disk.lastErrorCategory;
    merged.lastBlockAt = Math.max(disk.lastBlockAt ?? 0, mine.lastBlockAt ?? 0) || null;
    merged.lastClearAt = Math.max(disk.lastClearAt ?? 0, mine.lastClearAt ?? 0) || null;
    merged.lastCheckAt = Math.max(disk.lastCheckAt ?? 0, mine.lastCheckAt ?? 0) || null;
    merged.nextCheckAt = mine.nextCheckAt ?? disk.nextCheckAt;
    merged.consecutivePollFailures = Math.max(disk.consecutivePollFailures ?? 0, mine.consecutivePollFailures ?? 0);
    merged.pollBackoffLevel = Math.max(disk.pollBackoffLevel ?? 0, mine.pollBackoffLevel ?? 0);
    merged.status = mine.status && mine.status.observedAt >= (disk.status?.observedAt ?? 0) ? mine.status : disk.status;
    merged.provider = mine.provider || disk.provider;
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
      if (disk && (disk.updatedAt ?? 0) > (loadedAt ?? 0)) {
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

  /**
   * One status check against the budgets endpoint. Single-flight: concurrent
   * callers (timer, manual Check now, release path) share one request.
   */
  function checkStatus({ force = false } = {}) {
    if (pollInFlight) return pollInFlight;
    pollInFlight = (async () => {
      await load();
      if (state.provider && state.provider !== 'berget') {
        // No quota-status endpoint is known for this provider: fail closed and
        // keep the breaker open rather than guessing a reset time.
        const now = Date.now();
        const applied = applyStatus(state, { ok: false, errorCategory: 'no-status-endpoint', jitter: lastPollJitter }, now);
        await save();
        return { ok: false, errorCategory: 'no-status-endpoint', stillBlocked: applied.stillBlocked };
      }
      const snap = await fetchBudgets({ tokenProvider: readToken });
      const now = Date.now();
      if (snap.ok) {
        const applied = applyStatus(state, { ...snap, jitter: lastPollJitter }, now);
        await save();
        return { ok: true, cleared: applied.cleared, stillBlocked: applied.stillBlocked, snapshot: snap };
      }
      const applied = applyStatus(state, { ok: false, errorCategory: snap.errorCategory, jitter: lastPollJitter }, now);
      if (snap.retryAfterMs) {
        // Respect the status endpoint's own throttling, but never overshoot the cap.
        state.nextCheckAt = now + Math.min(Math.max(snap.retryAfterMs, 60_000), 30 * 60_000);
      }
      await save();
      return { ok: false, errorCategory: snap.errorCategory, stillBlocked: applied.stillBlocked };
    })().finally(() => {
      pollInFlight = null;
    });
    return pollInFlight;
  }

  function schedulePoll() {
    if (stopped) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
    if (!state.blocked) return;
    const now = Date.now();
    let due = state.nextCheckAt;
    if (due === null || due === undefined) due = now + nextCheckDelayMs({ level: 0, resetAt: earliestResetAt(state), now, jitter: () => lastPollJitter });
    const delay = Math.max(0, due - now);
    pollTimer = setTimeout(async () => {
      pollTimer = null;
      try {
        lastPollJitter = Math.random();
        await checkStatus();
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
    const { failure, provider, sessionId, windowHint } = payload;
    const cat = classifyFailure(failure);
    if (cat.kind !== 'quota') return false;
    const now = Date.now();
    const opened = !state.blocked;
    applyFailure(state, failure, now, {
      windowHint: windowHint ?? null,
      jitter: () => lastPollJitter,
    });
    if (provider) state.provider = provider;
    if (sessionId) enqueueResume(state, { sessionId, provider, errorCategory: cat.category }, now);
    await save();
    if (opened || pollTimer === null) {
      if (opened) {
        log.info?.(
          '[dsh-quota-guardian] quota breaker OPEN (category=%s, queued=%d) — status poll in %ds',
          cat.category,
          pendingCount(state),
          Math.round(((state.nextCheckAt ?? now) - now) / 1000),
        );
      }
      schedulePoll();
    }
    return true;
  }

  // ── session failure observers ──────────────────────────────────────────────

  // 1) The public agent-loop waterfall. We never steal recovery: we observe,
  //    classify, delegate next() unchanged so the native retry/terminal
  //    decision is unaffected.
  const offRequestError = ctx.on?.('agent/request-error', async (payload, next) => {
    try {
      const agent = payload && payload.agent;
      const failure = payload && payload.failure;
      const provider = payload && payload.provider;
      const sessionId = agent && agent.session && agent.session.id ? String(agent.session.id) : (agent && agent.id ? String(agent.id) : null);
      if (sessionId && failure) {
        // Do not block the waterfall on persistence: fire-and-forget with containment.
        onQuotaFailure({ failure, provider, sessionId }).catch((e) => {
          log.warn?.('[dsh-quota-guardian] request-error observer failed: %s', messageOf(e));
        });
      }
    } catch (e) {
      log.warn?.('[dsh-quota-guardian] request-error observer threw: %s', messageOf(e));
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
      const provider = (event.data && event.data.provider) || state.provider;
      onQuotaFailure({ failure: reason.error, provider, sessionId }).catch((e) => {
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
  async function attemptRelease() {
    await load();
    if (releaseInFlight || stopped) return { released: [] };
    releaseInFlight = true;
    try {
      const now = Date.now();
      const gate = canRelease(state, now);
      if (!gate.ok) return { released: [], reason: gate.reason };
      const plan = planRelease(state, { now, canaryBatch: 1, batch: 1 });
      if (plan.release.length === 0) return { released: [], reason: plan.reason };
      const released = [];
      for (const key of plan.release) {
        // Cross-process single-flight: claim the row under the lock and check
        // the durable done marker first, so two processes never both resume
        // the same session. The claim is persisted before the resume call.
        const claim = await withStateLock(STATE_FILE(), 'claim', async () => {
          const disk = normalizeState(await readJson(STATE_FILE()), Date.now());
          if (disk.processedKeys[key] === 'done') return { skip: true };
          const diskItem = disk.queue.find((q) => q.key === key);
          if (!diskItem) return { skip: true };
          if (diskItem.state === 'resuming') return { skip: true };
          const live = state.queue.find((q) => q.key === key);
          if (!live) return { skip: true };
          live.state = 'resuming';
          live.attempts = (live.attempts || 0) + 1;
          live.updatedAt = Date.now();
          const mergedDiskItem = disk.queue.find((q) => q.key === key);
          if (mergedDiskItem) {
            mergedDiskItem.state = 'resuming';
            mergedDiskItem.attempts = (mergedDiskItem.attempts || 0) + 1;
            mergedDiskItem.updatedAt = Date.now();
          }
          await writeJsonAtomic(STATE_FILE(), { ...disk, queue: disk.queue, updatedAt: Date.now() });
          return { skip: false };
        });
        if (claim.skip) continue;
        const item = state.queue.find((q) => q.key === key);
        if (!item) continue;
        let outcome;
        try {
          outcome = await resumeSession(item.sessionId);
        } catch (e) {
          outcome = { ok: false, error: classifyResumeError(e) };
        }
        if (outcome.ok) {
          markResumed(state, key, Date.now());
          released.push({ key, sessionId: item.sessionId, via: outcome.resumedBy });
          log.info?.('[dsh-quota-guardian] resumed session %s (via %s)', item.sessionId, outcome.resumedBy);
        } else {
          item.state = 'queued';
          item.lastError = outcome.error || 'resume-error';
          item.updatedAt = Date.now();
          if (item.attempts >= 3) {
            markFailed(state, key, outcome.error || 'resume-error', Date.now());
            log.warn?.('[dsh-quota-guardian] resume failed permanently for session %s (%s)', item.sessionId, outcome.error);
          } else {
            log.warn?.('[dsh-quota-guardian] resume attempt %d failed for session %s (%s)', item.attempts, item.sessionId, outcome.error);
          }
          // A resume failure stops this tick's gradual batch; next tick retries.
          await save();
          break;
        }
        await save();
      }
      return { released, phase: plan.phase };
    } finally {
      releaseInFlight = false;
    }
  }

  function classifyResumeError(e) {
    const m = messageOf(e).toLowerCase();
    if (m.includes('no-factory') || m.includes('no agent factory')) return 'resume-no-factory';
    if (m.includes('persist') || m.includes('not found') || m.includes('enoent')) return 'resume-session-missing';
    return 'resume-error';
  }

  // ── HTTP surface (sanitized) ───────────────────────────────────────────────

  function json(res, status, payload) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(payload));
  }

  const webServer = ctx.get('webServer');
  if (webServer && typeof webServer.register === 'function') {
    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: STATUS_ROUTE,
      handler: async (req, res) => {
        await load();
        json(res, 200, { ok: true, ...publicStatus(state, Date.now()) });
      },
    }), 'quota-guardian status route');

    ctx.effect(() => webServer.register({
      kind: 'exact',
      path: CHECK_ROUTE,
      handler: async (req, res) => {
        // Check now: force an immediate status poll and a release attempt.
        try {
          await load();
          loaded = false; // a forced check re-reads the shared file first
          await load();
          const outcome = await checkStatus({ force: true });
          if (!state.blocked) {
            const released = await attemptRelease();
            json(res, 200, { ok: true, checked: true, blocked: false, released: released.released || [], ...publicStatus(state, Date.now()) });
            return;
          }
          schedulePoll();
          json(res, 200, { ok: true, checked: true, blocked: true, cleared: outcome.cleared || [], ...publicStatus(state, Date.now()) });
        } catch (e) {
          log.warn?.('[dsh-quota-guardian] check-now failed: %s', messageOf(e));
          json(res, 200, { ok: false, errorCategory: 'check-failed', ...publicStatus(state, Date.now()) });
        }
      },
    }), 'quota-guardian check-now route');
  }

  // ── service exposure (in-process callers can drive the same surface) ───────

  const service = {
    status: async () => {
      await load();
      return publicStatus(state, Date.now());
    },
    checkNow: async () => {
      await load();
      const outcome = await checkStatus({ force: true });
      const release = state.blocked ? { released: [] } : await attemptRelease();
      schedulePoll();
      return { ...outcome, ...release, status: publicStatus(state, Date.now()) };
    },
    /** Test/ops seam: record a quota failure as if observed at the seam. */
    recordFailure: async (failure, meta = {}) => {
      const observed = await onQuotaFailure({ failure, provider: meta.provider, sessionId: meta.sessionId });
      return { observed, status: publicStatus(state, Date.now()) };
    },
    /** Test/ops seam: enqueue a resume pointer for an existing session. */
    enqueue: async (input) => {
      await load();
      const now = Date.now();
      const result = enqueueResume(state, input, now);
      await save();
      return { ...result, status: publicStatus(state, Date.now()) };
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
      if (state.blocked) {
        // Restart with a block in force: schedule from persisted state, never
        // reset the queue or the reset prediction.
        schedulePoll();
        log.info?.('[dsh-quota-guardian] rehydrated block (queued=%d, next check in %ds)', pendingCount(state), Math.round(Math.max(0, (state.nextCheckAt ?? 0) - Date.now()) / 1000));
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
  });

  log.info?.('[dsh-quota-guardian] applied (state %s, status %s)', STATE_FILE(), STATUS_ROUTE);
}

export {
  classifyFailure,
  sanitizeFailure,
  applyFailure,
  applyStatus,
  enqueueResume,
  planRelease,
  canRelease,
  publicStatus,
  nextCheckDelayMs,
} from './core.js';
export { fetchBudgets, sanitizeBudgets } from './budgets.js';
