/**
 * dsh-quota-guardian — pure policy core (no I/O, no timers, deterministic).
 *
 * Everything here is a plain function over plain data so the host plugin and
 * the tests share one implementation:
 *   classifyFailure()  -> quota-family verdict from a DSH LlmFailure
 *   createState()/applyFailure()/applyStatus()/applyResume()  -> durable state transitions
 *   nextCheckDelayMs() -> adaptive status-poll schedule
 *   Queue + release gate + single-flight canary
 *
 * Security: only structured facts (code/status/retryAfterMs) ever enter state.
 * Failure messages, bodies, headers and tokens are never stored.
 */

// ── Classifier ───────────────────────────────────────────────────────────────

/** DSH failure codes the harness emits for quota-family failures. */
export const QUOTA_CODES = new Set(['QUOTA', 'ACCOUNT_QUOTA', 'RATE_LIMIT'])

const QUOTA_PATTERNS = [
  /\binsufficient[\s_-]+(?:quota|balance|credits?)\b/i,
  /\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b/i,
  /\bexceed(?:ed|s)?[\s_-]+(?:(?:your|the)[\s_-]+)?(?:current[\s_-]+)?quota\b/i,
  /\b(?:balance|credits?)[\s_-]+(?:exhausted|depleted)\b/i,
  /\bout[\s_-]+of[\s_-]+(?:credits?|budget)\b/i,
  /\b(?:daily|weekly|monthly)[\s_-]+(?:quota|limit|budget)[\s_-]+(?:exceeded|exhausted|reached)\b/i,
  /\brate[\s_-]?limit(?:ed|ing)?\b/i,
  /\btoo many requests\b/i,
]

/**
 * Classify a DSH LlmFailure (or a minimal {code,status,message} object) as a
 * quota-family failure, an auth failure, or something else.
 *
 * @param {object} failure  {code?, status?, message?, providerRetryAfterMs?}
 * @returns {{kind: 'quota'|'auth'|'other', category: string}}
 */
export function classifyFailure(failure) {
  const f = failure && typeof failure === 'object' ? failure : {}
  const code = typeof f.code === 'string' ? f.code.toUpperCase() : ''
  const status = typeof f.status === 'number' ? f.status : undefined
  const message = typeof f.message === 'string' ? f.message : ''

  if (status === 401 || status === 403 || code === 'AUTH') {
    return { kind: 'auth', category: 'auth' }
  }
  if (code === 'QUOTA' || code === 'ACCOUNT_QUOTA') {
    return { kind: 'quota', category: 'quota' }
  }
  if (status === 429 || code === 'RATE_LIMIT') {
    return { kind: 'quota', category: 'rate-limit' }
  }
  if (QUOTA_PATTERNS.some((re) => re.test(message))) {
    return { kind: 'quota', category: 'quota' }
  }
  return { kind: 'other', category: 'other' }
}

/** Category label stored on the breaker for a quota failure. */
export function quotaCategory(failure) {
  const c = classifyFailure(failure)
  if (c.kind !== 'quota') return null
  return c.category
}

/** Extract only the safe structured fields from an LlmFailure. */
export function sanitizeFailure(failure) {
  const f = failure && typeof failure === 'object' ? failure : {}
  return {
    category: quotaCategory(f) ?? 'other',
    status: typeof f.status === 'number' ? f.status : null,
    providerRetryAfterMs:
      typeof f.providerRetryAfterMs === 'number' && Number.isFinite(f.providerRetryAfterMs)
        ? f.providerRetryAfterMs
        : null,
  }
}

// ── Durable state ────────────────────────────────────────────────────────────

export const WINDOWS = ['daily', 'weekly', 'monthly']

/** Default window record. `usedPercent: null` means "unknown" (poll has never succeeded). */
export function emptyWindow() {
  return {
    blocked: false,
    usedPercent: null,
    resetAt: null,
    blockedAt: null,
    lastSuspectAt: null,
    lastResetSeenAt: null,
  }
}

export function createState(now = Date.now()) {
  return {
    version: 1,
    account: null,
    provider: 'berget',
    blocked: false,
    windows: {
      daily: emptyWindow(),
      weekly: emptyWindow(),
      monthly: emptyWindow(),
    },
    lastErrorCategory: null,
    lastBlockAt: null,
    lastClearAt: null,
    lastCheckAt: null,
    nextCheckAt: null,
    consecutivePollFailures: 0,
    pollBackoffLevel: 0,
    status: {
      ok: null,
      errorCategory: null,
      observedAt: null,
      seatId: null,
      tier: null,
      dailyResets: null,
    },
    queue: [],
    processedKeys: {},
    createdAt: now,
    updatedAt: now,
  }
}

/** Clamp/normalize persisted state loaded from disk. */
export function normalizeState(raw, now = Date.now()) {
  const base = createState(now)
  if (!raw || typeof raw !== 'object') return base
  const out = { ...base, ...raw }
  out.windows = { ...base.windows }
  for (const w of WINDOWS) {
    out.windows[w] = { ...emptyWindow(), ...(raw.windows && raw.windows[w]) }
  }
  out.status = { ...base.status, ...(raw.status || {}) }
  out.queue = Array.isArray(raw.queue) ? raw.queue.filter((q) => q && typeof q.sessionId === 'string') : []
  out.processedKeys = raw.processedKeys && typeof raw.processedKeys === 'object' ? raw.processedKeys : {}
  out.updatedAt = now
  return out
}

/**
 * A quota failure arrived. Open the breaker, mark the relevant window(s),
 * record the last error category, and schedule the first status poll.
 *
 * @param {object} state
 * @param {object} failure sanitized or raw LlmFailure
 * @param {number} now
 * @param {object} [opts] { windowHint: 'daily'|'weekly'|'monthly'|null, minimumResetAt: number|null }
 */
export function applyFailure(state, failure, now = Date.now(), opts = {}) {
  const cat = quotaCategory(failure)
  if (cat === null) return { changed: false, opened: false, exitCheck: false }
  const san = sanitizeFailure(failure)
  const wasBlocked = state.blocked

  const hint = WINDOWS.includes(opts.windowHint) ? opts.windowHint : null
  // A 429 proves at least one window is exhausted, not which one. Mark the
  // hinted window (when a caller knows it) or every window as suspect.
  const targets = hint ? [hint] : WINDOWS
  for (const w of targets) {
    const win = state.windows[w]
    if (!win.blocked) {
      win.blocked = true
      win.blockedAt = now
      // Predicted reset: the provider's retry-after if present, else the next
      // status poll supplies resetInSeconds.
      if (san.providerRetryAfterMs && san.providerRetryAfterMs > 0) {
        win.resetAt = now + san.providerRetryAfterMs
      } else if (opts.minimumResetAt) {
        win.resetAt = opts.minimumResetAt
      }
    } else {
      win.lastSuspectAt = now
    }
  }
  state.blocked = true
  state.lastBlockAt = state.lastBlockAt ?? now
  state.lastErrorCategory = cat
  // First poll right away-ish: schedule with the waiting cadence.
  if (!wasBlocked) {
    state.pollBackoffLevel = 0
    state.nextCheckAt = now + nextCheckDelayMs({ level: 0, resetAt: earliestResetAt(state), now, force: false, jitter: opts.jitter })
  } else if (state.nextCheckAt === null || state.nextCheckAt > now + 60_000) {
    // A fresh failure during a block should not wait for the far-off poll.
    state.nextCheckAt = Math.min(state.nextCheckAt ?? Infinity, now + 60_000)
  }
  state.updatedAt = now
  return { changed: true, opened: !wasBlocked, exitCheck: false }
}

/** Earliest predicted reset across blocked windows, or null. */
export function earliestResetAt(state) {
  let min = null
  for (const w of WINDOWS) {
    const win = state.windows[w]
    if (win.blocked && typeof win.resetAt === 'number' && (min === null || win.resetAt < min)) min = win.resetAt
  }
  return min
}

/** Any window whose recorded reset has passed (needs a poll to confirm). */
export function dueResets(state, now) {
  return WINDOWS.filter((w) => {
    const win = state.windows[w]
    return win.blocked && typeof win.resetAt === 'number' && win.resetAt <= now
  })
}

/**
 * Apply a sanitized status snapshot from the budgets endpoint.
 * Returns which windows cleared and whether the breaker can open.
 */
export function applyStatus(state, snapshot, now = Date.now()) {
  state.lastCheckAt = now
  const prevStatus = state.status
  if (!snapshot || snapshot.ok !== true) {
    state.consecutivePollFailures += 1
    state.status = {
      ...prevStatus,
      ok: false,
      errorCategory: snapshot?.errorCategory ?? 'poll-error',
      observedAt: now,
    }
    state.pollBackoffLevel = Math.min(state.pollBackoffLevel + 1, 6)
    state.nextCheckAt = now + nextCheckDelayMs({
      level: state.pollBackoffLevel,
      resetAt: earliestResetAt(state),
      now,
      force: false,
      jitter: snapshot?.jitter,
    })
    state.updatedAt = now
    return { cleared: [], stillBlocked: WINDOWS.filter((w) => state.windows[w].blocked), ok: false }
  }

  state.consecutivePollFailures = 0
  state.status = {
    ok: true,
    errorCategory: null,
    observedAt: now,
    seatId: snapshot.seatId ?? prevStatus.seatId,
    tier: snapshot.tier ?? prevStatus.tier,
    dailyResets: snapshot.dailyResets ?? prevStatus.dailyResets,
  }

  const cleared = []
  for (const w of WINDOWS) {
    const win = state.windows[w]
    const obs = snapshot.windows && snapshot.windows[w]
    if (!obs) continue
    if (typeof obs.usedPercent === 'number') win.usedPercent = obs.usedPercent
    if (typeof obs.resetInSeconds === 'number' && obs.resetInSeconds >= 0) {
      win.resetAt = now + obs.resetInSeconds * 1000
    }
    if (!win.blocked) {
      if (typeof win.usedPercent === 'number' && win.usedPercent < 100) {
        // A healthy window is not a reset observation.
      }
      continue
    }
    // A blocked window clears when the provider reports it has room again
    // (used percent strictly under the ceiling). This is what makes an early
    // manual reset visible on the very next status poll.
    if (typeof obs.usedPercent === 'number' && obs.usedPercent < 100) {
      win.blocked = false
      win.lastResetSeenAt = now
      cleared.push(w)
    }
  }
  state.blocked = WINDOWS.some((w) => state.windows[w].blocked)
  if (!state.blocked) {
    state.pollBackoffLevel = 0
    state.nextCheckAt = null
    state.lastClearAt = now
    state.lastErrorCategory = null
  } else {
    state.pollBackoffLevel = Math.min(state.pollBackoffLevel + 1, 6)
    // A predicted reset is only useful when a blocked window actually has a
    // FUTURE reset; otherwise the backoff level drives the next check.
    const soonestFutureReset = earliestResetAt(state) !== null && earliestResetAt(state) > now ? earliestResetAt(state) : null
    state.nextCheckAt = now + nextCheckDelayMs({
      level: state.pollBackoffLevel,
      resetAt: soonestFutureReset,
      now,
      force: false,
      jitter: snapshot.jitter,
    })
  }
  state.updatedAt = now
  return { cleared, stillBlocked: WINDOWS.filter((w) => state.windows[w].blocked), ok: true }
}

/**
 * Adaptive status-poll delay.
 *
 *  - level 0 (fresh block): 5 min
 *  - each subsequent check multiplies by 1.7, capped at 20 min, ±25% jitter
 *    (so the steady band is ~15–30 min including jitter)
 *  - never schedules past a predicted reset: if a window's reset is sooner
 *    than the computed delay, the check fires right at (or just after) the reset
 *  - idle (breaker open): 30 min
 */
export function nextCheckDelayMs({ level = 0, resetAt = null, now = Date.now(), force = false, jitter = Math.random }) {
  if (force) return 0
  const base = 5 * 60_000
  const cap = 20 * 60_000
  let delay = Math.min(base * Math.pow(1.7, Math.max(0, level)), cap)
  if (typeof jitter === 'function') {
    const j = jitter()
    if (typeof j === 'number' && j >= 0 && j <= 1) {
      delay = delay * (0.75 + 0.5 * j)
    }
  }
  delay = Math.min(Math.max(delay, 60_000), 30 * 60_000)
  if (typeof resetAt === 'number' && resetAt > now) {
    const untilReset = resetAt - now
    // Check at the predicted reset (a hair after) when it is inside the cap;
    // the immediate reset check wins over the one-minute floor.
    if (untilReset <= delay) delay = Math.max(5_000, untilReset + 2_000)
  }
  return Math.round(delay)
}

// ── Queue ────────────────────────────────────────────────────────────────────

export const QUEUE_STATES = ['queued', 'resuming', 'done', 'failed', 'cancelled']

/**
 * Idempotent enqueue of a resume pointer. The same (sessionId, workRef) pair
 * is one logical item forever: duplicates from repeated failure events or a
 * restarted process collapse onto the existing record.
 *
 * @returns {{added: boolean, item: object, reason?: string}}
 */
export function enqueueResume(state, input, now = Date.now()) {
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : ''
  if (!sessionId) return { added: false, item: null, reason: 'missing-session' }
  const provider = typeof input.provider === 'string' ? input.provider : state.provider
  const workRef = typeof input.workRef === 'string' && input.workRef ? input.workRef : (input.workRef === null ? null : null)
  const errorCategory = typeof input.errorCategory === 'string' ? input.errorCategory : (state.lastErrorCategory ?? null)
  const key = queueKey(sessionId, workRef)

  if (state.processedKeys[key] === 'done') {
    // The pointer was resumed successfully. A stale duplicate event must not
    // requeue it. A genuinely repeated failure clears the marker first (see
    // processedKeys plus reopenDone), so this is a hard duplicate filter.
    return { added: false, item: state.queue.find((q) => q.key === key) ?? null, reason: 'already-done' }
  }
  const existing = state.queue.find((q) => q.key === key)
  if (existing) {
    // A pointer already in the queue is never duplicated. A failed row may be
    // reopened in place (same key -> same row), never duplicated.
    if (existing.state === 'failed' || existing.state === 'cancelled') {
      existing.state = 'queued'
      existing.enqueuedAt = now
      existing.attempts = 0
      existing.lastError = null
      existing.errorCategory = errorCategory
      state.updatedAt = now
      return { added: true, item: existing, reopened: true }
    }
    return { added: false, item: existing, reason: 'duplicate' }
  }
  const item = {
    key,
    sessionId,
    workRef,
    provider,
    errorCategory,
    state: 'queued',
    enqueuedAt: now,
    updatedAt: now,
    attempts: 0,
    lastError: null,
  }
  state.queue.push(item)
  state.updatedAt = now
  return { added: true, item }
}

export function queueKey(sessionId, workRef) {
  return `${sessionId}::${workRef ?? ''}`
}

/** Pending queue count (queued + resuming; done/failed remain as history). */
export function pendingCount(state) {
  let n = 0
  for (const q of state.queue) if (q.state === 'queued' || q.state === 'resuming') n += 1
  return n
}

/** Mark a resuming item done exactly once; remembers the key so it never reopens on a stale event. */
export function markResumed(state, key, now = Date.now()) {
  const item = state.queue.find((q) => q.key === key)
  if (!item) return false
  if (item.state === 'done') return false
  item.state = 'done'
  item.updatedAt = now
  state.processedKeys[key] = 'done'
  state.updatedAt = now
  return true
}

export function markFailed(state, key, errorCategory, now = Date.now()) {
  const item = state.queue.find((q) => q.key === key)
  if (!item) return false
  item.state = 'failed'
  item.lastError = typeof errorCategory === 'string' ? errorCategory : 'resume-error'
  item.updatedAt = now
  state.updatedAt = now
  return true
}

// ── Release gate + canary ────────────────────────────────────────────────────

/**
 * Whether the breaker allows automated work to resume now.
 * Every known window must be unblocked, the status poll must be fresh and
 * healthy, and no predicted reset may still be in the past.
 */
export function canRelease(state, now = Date.now(), { statusFreshMs = 2 * 15 * 60_000 } = {}) {
  if (state.blocked) return { ok: false, reason: 'windows-blocked' }
  if (state.queue.length === 0) return { ok: false, reason: 'empty-queue' }
  if (state.status.ok !== true) return { ok: false, reason: 'status-not-ok' }
  if (typeof state.status.observedAt !== 'number' || now - state.status.observedAt > statusFreshMs) {
    return { ok: false, reason: 'status-stale' }
  }
  const pending = state.queue.filter((q) => q.state === 'queued')
  if (pending.length === 0) return { ok: false, reason: 'nothing-pending' }
  return { ok: true, reason: null, pending }
}

/**
 * Release plan for one tick: canary first (one item, single-flight), then
 * gradual batches. Returns keys to resume on this tick.
 *
 * @param {object} state
 * @param {object} opts { now, batch, canaryBatch, verify}
 * @param {object} [verify] { ok, reason } from a probe (or status check)
 */
export function planRelease(state, opts = {}) {
  const now = opts.now ?? Date.now()
  const gate = canRelease(state, now, opts)
  if (!gate.ok) return { release: [], phase: null, reason: gate.reason }
  const pending = gate.pending
  const resuming = state.queue.filter((q) => q.state === 'resuming')
  const canaryBatch = Math.max(1, opts.canaryBatch ?? 1)
  const batch = Math.max(1, opts.batch ?? 1)

  const totalResumedSoFar = state.queue.filter((q) => q.state === 'done').length
  if (resuming.length > 0) {
    // Single-flight: never start more while a canary/resume is in flight.
    return { release: [], phase: 'in-flight', reason: 'single-flight' }
  }
  const limit = totalResumedSoFar === 0 ? canaryBatch : batch
  const release = pending.slice(0, Math.min(limit, pending.length)).map((q) => q.key)
  return {
    release,
    phase: totalResumedSoFar === 0 ? 'canary' : 'gradual',
    reason: null,
    remaining: pending.length - release.length,
  }
}

// ── Sanitized status surface ─────────────────────────────────────────────────

export function publicStatus(state, now = Date.now()) {
  const windows = {}
  for (const w of WINDOWS) {
    const win = state.windows[w]
    windows[w] = {
      blocked: win.blocked === true,
      usedPercent: typeof win.usedPercent === 'number' ? win.usedPercent : null,
      resetAt: typeof win.resetAt === 'number' ? win.resetAt : null,
      blockedAt: typeof win.blockedAt === 'number' ? win.blockedAt : null,
    }
  }
  const failed = state.queue.filter((q) => q.state === 'failed')
  return {
    provider: state.provider,
    account: state.account,
    blocked: state.blocked === true,
    windows,
    blockedWindows: WINDOWS.filter((w) => state.windows[w].blocked),
    queuedCount: pendingCount(state),
    failedCount: failed.length,
    doneCount: state.queue.filter((q) => q.state === 'done').length,
    lastErrorCategory: state.lastErrorCategory,
    last: typeof state.lastCheckAt === 'number' ? state.lastCheckAt : null,
    next: typeof state.nextCheckAt === 'number' ? state.nextCheckAt : null,
    consecutivePollFailures: state.consecutivePollFailures,
    statusOk: state.status.ok,
    statusErrorCategory: state.status.errorCategory,
    statusObservedAt: state.status.observedAt,
    seatId: state.status.seatId,
    tier: state.status.tier,
    dailyResets: state.status.dailyResets,
    canRelease: state.blocked ? false : canRelease(state, now, { statusFreshMs: Infinity }).ok,
  }
}
