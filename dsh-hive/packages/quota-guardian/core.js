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

/** Cap for the adaptive status-poll backoff level (5 min × 1.7^level, capped). */
export const MAX_POLL_BACKOFF_LEVEL = 6

/** Re-check delay after a full clear while work is still pending (a prompt
 *  release/re-observation tick — not the 30-min idle default). */
export const CLEAR_RELEASE_CHECK_MS = 60_000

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
    modelConstraints: {},
    inflight: null,
    leader: null,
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
  out.modelConstraints = raw.modelConstraints && typeof raw.modelConstraints === 'object' ? raw.modelConstraints : {}
  out.inflight = raw.inflight && typeof raw.inflight === 'object' ? raw.inflight : null
  out.leader = raw.leader && typeof raw.leader === 'object' ? raw.leader : null
  // Clamp the backoff level: a corrupt/hand-edited persisted value must not
  // push the poll schedule outside its designed cap.
  out.pollBackoffLevel = Math.min(
    Number.isFinite(raw.pollBackoffLevel) && raw.pollBackoffLevel > 0 ? Math.floor(raw.pollBackoffLevel) : 0,
    MAX_POLL_BACKOFF_LEVEL,
  )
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
  // hinted window (when a caller knows it: the poll sees 100% before the 429)
  // or every window as suspect. A credential/credit exhaustion blocks every
  // window; a bare 429 blocks every window conservatively.
  const targets = hint ? [hint] : WINDOWS
  for (const w of targets) {
    const win = state.windows[w]
    if (!win.blocked) {
      win.blocked = true
      win.blockedAt = now
      // Predicted reset: the provider's retry-after if present, else the next
      // status poll supplies resetInSeconds. Unknown stays null: the poller
      // must poll on the backoff schedule, not at an invented reset time.
      if (san.providerRetryAfterMs && san.providerRetryAfterMs > 0) {
        win.resetAt = now + san.providerRetryAfterMs
      } else if (opts.minimumResetAt) {
        win.resetAt = opts.minimumResetAt
      }
    } else {
      win.lastSuspectAt = now
    }
  }
  // Per-model constraint: a QUOTA failure can name a model that hit its
  // per-model daily/weekly/monthly cap (budgets.modelLimits / models maps).
  const model = typeof opts.model === 'string' && opts.model.length > 0 ? opts.model : null
  if (model && !state.modelConstraints) state.modelConstraints = {}
  if (model) {
    const mc = state.modelConstraints[model] || { blocked: false, blockedAt: null, lastSuspectAt: null }
    mc.blocked = true
    mc.blockedAt = mc.blockedAt ?? now
    mc.lastSuspectAt = now
    state.modelConstraints[model] = mc
  }
  // Optional single-window evidence (e.g. a QUOTA message names "daily quota"):
  // when the caller knows the hint, only that window is opened.
  state.blocked = state.blocked === true || targets.some((w) => state.windows[w].blocked)
  state.lastBlockAt = state.lastBlockAt ?? now
  state.lastErrorCategory = cat
  // First poll right away-ish: schedule with the waiting cadence.
  if (!wasBlocked) {
    state.pollBackoffLevel = 0
    state.nextCheckAt = now + nextCheckDelayMs({ level: 0, resetAt: soonestBlockedReset(state, now), now, force: false, jitter: opts.jitter })
  } else if (state.nextCheckAt === null || state.nextCheckAt > now + 60_000) {
    // A fresh failure during a block should not wait for the far-off poll.
    state.nextCheckAt = Math.min(state.nextCheckAt ?? Infinity, now + 60_000)
  }
  state.updatedAt = now
  return { changed: true, opened: !wasBlocked, exitCheck: false }
}

/**
 * Soonest FUTURE reset among blocked windows (null when unknown or past).
 * A known reset in the past means "poll right away", not "poll at 5 min".
 */
export function soonestBlockedReset(state, now) {
  let min = null
  for (const w of WINDOWS) {
    const win = state.windows[w]
    if (win.blocked && typeof win.resetAt === 'number') {
      if (win.resetAt <= now) return now
      if (min === null || win.resetAt < min) min = win.resetAt
    }
  }
  return min
}

/**
 * Map a quota-family error to a window hint when the message text names the
 * window explicitly ("daily quota exceeded", "weekly limit reached", ...).
 * Text is matched, never stored.
 */
export function windowHintFromError(failure) {
  const f = failure && typeof failure === 'object' ? failure : {}
  const m = typeof f.message === 'string' ? f.message : ''
  if (/\bdaily\b/i.test(m) && /(quota|limit|budget|exceed|exhaust|reached)/i.test(m)) return 'daily'
  if (/\bweekly\b/i.test(m) && /(quota|limit|budget|exceed|exhaust|reached)/i.test(m)) return 'weekly'
  if (/\bmonthly\b/i.test(m) && /(quota|limit|budget|exceed|exhaust|reached)/i.test(m)) return 'monthly'
  return null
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
/** A window observation counts as room only when the number is finite and
 * strictly below the ceiling. 99.6 rounds to 100 for display: treat >= 100 as
 * full; an absent/null percent is UNKNOWN, never "available". */
export function windowHasRoom(obs, ceiling = 100) {
  if (!obs || typeof obs.usedPercent !== 'number' || !Number.isFinite(obs.usedPercent)) return false
  // The provider reports integer percentages; at 99.5+ the displayed value
  // rounds to 100 (full), so treat 99.5 as full too. Anything unknown stays
  // blocked.
  return obs.usedPercent < ceiling && Math.round(obs.usedPercent) < ceiling
}

export function applyStatus(state, snapshot, now = Date.now(), opts = {}) {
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
    state.pollBackoffLevel = Math.min(state.pollBackoffLevel + 1, MAX_POLL_BACKOFF_LEVEL)
    state.nextCheckAt = now + nextCheckDelayMs({
      level: state.pollBackoffLevel,
      resetAt: soonestBlockedReset(state, now),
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
    if (!win.blocked) continue
    // A blocked window clears when the provider reports room again (strictly
    // under the ceiling; unknown is NOT room). This makes an early manual
    // reset visible on the very next status poll.
    if (windowHasRoom(obs)) {
      win.blocked = false
      win.lastResetSeenAt = now
      cleared.push(w)
    }
  }

  // Per-model constraints: a model blocked by a QUOTA error clears only when
  // the per-model observation reports it below the ceiling in EVERY observed
  // window it appears in (the budgets payload carries a per-model percent map
  // per period). Unknown stays blocked.
  const modelCleared = []
  if (state.modelConstraints && typeof state.modelConstraints === 'object') {
    const anyWindowBlocked = WINDOWS.some((w) => state.windows[w].blocked)
    for (const model of Object.keys(state.modelConstraints)) {
      const mc = state.modelConstraints[model]
      if (!mc || mc.blocked !== true) continue
      // A model constraint can clear only when EVERY quota window has cleared
      // AND the model's own per-model percent is below the ceiling in every
      // window it is observed in. A window-level block (weekly/monthly) still
      // holds the model blocked even if its own map reads 0 in the daily one.
      if (anyWindowBlocked) continue
      const perWindow = []
      for (const w of WINDOWS) {
        const map = snapshot.windows && snapshot.windows[w] && snapshot.windows[w].models
        if (map && typeof map === 'object' && typeof map[model] === 'number') perWindow.push(map[model])
      }
      if (perWindow.length === 0) continue // unknown: stay blocked
      if (perWindow.every((p) => Number.isFinite(p) && p < 100)) {
        mc.blocked = false
        mc.lastResetSeenAt = now
        modelCleared.push(model)
      }
    }
  }

  const anyModelBlocked = state.modelConstraints
    ? Object.values(state.modelConstraints).some((m) => m && m.blocked === true)
    : false
  state.blocked = WINDOWS.some((w) => state.windows[w].blocked) || anyModelBlocked
  if (!state.blocked) {
    state.pollBackoffLevel = 0
    // The clear path must RECOMPUTE nextCheckAt from `now`, never leave the
    // blocked-era value (stale, usually already in the past) behind. Idle with
    // nothing pending means no polling — timer cleared. With pending work,
    // though, a stale/null nextCheckAt here let a re-queued session sit out
    // the ~30-min idle default before its release look (live bug behind the
    // 2026-12-27 incident): a done row re-opened by a new failure needs a
    // prompt status re-check to release, not the idle timer.
    state.nextCheckAt = pendingCount(state) > 0 ? now + CLEAR_RELEASE_CHECK_MS : null
    state.lastClearAt = now
    state.lastErrorCategory = null
  } else {
    state.pollBackoffLevel = Math.min(state.pollBackoffLevel + 1, MAX_POLL_BACKOFF_LEVEL)
    const rlReset = snapshot.rateLimit && typeof snapshot.rateLimit.resetInSeconds === 'number'
      ? snapshot.rateLimit.resetInSeconds * 1000
      : null
    state.nextCheckAt = now + nextCheckDelayMs({
      level: state.pollBackoffLevel,
      resetAt: soonestBlockedReset(state, now),
      now,
      force: false,
      jitter: snapshot.jitter,
      retryAfterMs: rlReset,
    })
  }
  state.updatedAt = now
  return {
    cleared,
    modelCleared,
    stillBlocked: WINDOWS.filter((w) => state.windows[w].blocked),
    ok: true,
  }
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
export function nextCheckDelayMs({
  level = 0, resetAt = null, now = Date.now(), force = false, jitter = Math.random,
  retryAfterMs = null, hintWaitMs = null,
}) {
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
  // A backend that explicitly asks for a longer wait than our level schedule
  // moves us to the next level (towards the 15-30 min band).
  let waitCap = 30 * 60_000
  if (typeof hintWaitMs === 'number' && hintWaitMs > delay) {
    delay = Math.min(hintWaitMs, cap)
  }
  if (typeof hintWaitMs === 'number' && hintWaitMs > 60 * 60_000) {
    // Long-window hints (weekly/monthly resets are not 1h waits): back off to
    // the top of the band and keep polling from there.
    delay = cap * 1.5
  }
  if (typeof retryAfterMs === 'number' && retryAfterMs > 0) {
    // The backend (429 on the status endpoint or a reset header) names its own
    // wait: honor it, clamped to the 15-30 min band and never below 60 s.
    delay = Math.min(Math.max(retryAfterMs, 60_000), 30 * 60_000)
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
 * Re-arm one already-done queue row IN PLACE on a genuinely new quota failure:
 * same key → same single row, never a duplicate. Resets the row to queued,
 * drops attempts and lastError, stamps the new enqueue time and error
 * category, and clears the sticky done marker so the release gate can run the
 * session again (markResumed re-stamps the marker on the next settle).
 *
 * @param {object} state
 * @param {string} key
 * @param {string|null} errorCategory
 * @param {number} now
 * @returns {{reopened: boolean, item: object|null}}
 */
export function reopenDone(state, key, errorCategory, now = Date.now()) {
  const item = state.queue.find((q) => q.key === key) ?? null
  if (item) {
    item.state = 'queued'
    item.attempts = 0
    item.enqueuedAt = now
    item.updatedAt = now
    item.errorCategory = typeof errorCategory === 'string' ? errorCategory : null
    item.lastError = null
  }
  delete state.processedKeys[key]
  state.updatedAt = now
  return { reopened: !!item, item }
}

/**
 * Idempotent enqueue of a resume pointer. The same (sessionId, workRef) pair
 * is one logical item forever: duplicates from repeated failure events or a
 * restarted process collapse onto the existing record.
 *
 * A done row is a hard duplicate filter by default: a stale echo of a failure
 * the row already consumed must not requeue it ('already-done'). A genuinely
 * NEW quota failure passes input.force (see onQuotaFailure's freshness rule);
 * reopenDone() then re-arms the SAME row — one row per key, never a duplicate.
 *
 * @param {object} [input.force] reopen an already-done row on a new failure
 * @returns {{added: boolean, item: object, reason?: string, reopened?: boolean}}
 */
export function enqueueResume(state, input, now = Date.now()) {
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : ''
  if (!sessionId) return { added: false, item: null, reason: 'missing-session' }
  const provider = typeof input.provider === 'string' ? input.provider : state.provider
  const workRef = typeof input.workRef === 'string' && input.workRef ? input.workRef : (input.workRef === null ? null : null)
  const errorCategory = typeof input.errorCategory === 'string' ? input.errorCategory : (state.lastErrorCategory ?? null)
  const key = queueKey(sessionId, workRef)

  if (state.processedKeys[key] === 'done') {
    const doneRow = state.queue.find((q) => q.key === key) ?? null
    if (input.force === true) {
      // Genuinely NEW quota failure after a completed resume (live incident
      // 2026-12-27: the hard filter silently swallowed it forever, so the
      // session never resumed again). The caller proves the event is new with
      // force (deterministic rule, see onQuotaFailure); a stale echo must NOT
      // come through here and stays on the filter below. Reopen in place —
      // one row per key, never a duplicate.
      const reopen = reopenDone(state, key, errorCategory, now)
      if (reopen.reopened) return { added: true, item: reopen.item, reopened: true }
      // Done marker without a row (corrupt/partial state): the marker is
      // cleared above, so enqueue a fresh row below.
    } else {
      // The pointer was resumed successfully; a stale duplicate event must
      // not requeue it. This stays the default hard duplicate filter.
      return { added: false, item: doneRow, reason: 'already-done' }
    }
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
    turn: typeof input.turn === 'number' ? input.turn : null,
    step: typeof input.step === 'number' ? input.step : null,
    idempotencyKey: typeof input.idempotencyKey === 'string' && input.idempotencyKey
      ? input.idempotencyKey
      : key,
    provider,
    errorCategory,
    model: typeof input.model === 'string' && input.model ? input.model : null,
    state: 'queued',
    enqueuedAt: now,
    updatedAt: now,
    attempts: 0,
    lastError: null,
    inflightAt: null,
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
  if (state.inflight && typeof state.inflight.key === 'string') {
    // A cross-process release is in flight (lease-protected). Only its owner
    // may continue; nobody else releases on this tick.
    if (!state.inflight.expiresAt || state.inflight.expiresAt > now) {
      return { ok: false, reason: 'single-flight' }
    }
  }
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
  const canaryBatch = Math.max(1, opts.canaryBatch ?? 1)
  const batch = Math.max(1, opts.batch ?? 1)

  // Single-flight: only the HEAD of the pending queue may be 'resuming'. A
  // non-head resuming row means two processes raced; release nobody and let
  // the owner of that row settle it. A stale inflightAt (> 2 min) on a head
  // row is reclaimable (a resumed-but-crashed instance must not block the
  // queue forever).
  const inflightStale = opts.inflightStaleMs ?? 120_000
  const head = pending[0]
  const nonHeadResuming = state.queue.some((q) => q.state === 'resuming' && q.key !== head?.key)
  if (nonHeadResuming) return { release: [], phase: 'in-flight', reason: 'single-flight' }
  if (state.inflight && typeof state.inflight.key === 'string' && state.inflight.key !== head?.key) {
    return { release: [], phase: 'in-flight', reason: 'single-flight' }
  }
  if (head && head.state === 'resuming') {
    const stale = typeof head.inflightAt === 'number' && now - head.inflightAt > inflightStale
    if (!stale) return { release: [], phase: 'in-flight', reason: 'single-flight' }
    // stale inflight: reclaim as a fresh attempt on the head only
    head.state = 'queued'
    head.inflightAt = null
  }
  const totalResumedSoFar = state.queue.filter((q) => q.state === 'done').length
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
  const modelConstraints = state.modelConstraints && typeof state.modelConstraints === 'object'
    ? Object.keys(state.modelConstraints).filter((m) => state.modelConstraints[m] && state.modelConstraints[m].blocked === true)
    : []
  return {
    provider: state.provider,
    account: state.account,
    blocked: state.blocked === true,
    blockedModels: modelConstraints,
    inflight: !!(state.inflight && typeof state.inflight.key === 'string'),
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

// ── Cross-process polling leadership (single-leader per account) ────────────

export const LEADER_LEASE_MS = 2 * 60_000

/**
 * Should this instance take (or renew) the polling lease?
 * A live lease owned by another instance is respected until it expires; an
 * expired lease (owner crashed or headless process exited) is taken over.
 *
 * @param {object} state
 * @param {string} instanceId  this process's lease identity
 * @param {number} now
 * @param {number} [leaseMs]
 * @returns {{leader: boolean, reason: string}}
 */
export function acquireLeader(state, instanceId, now = Date.now(), leaseMs = LEADER_LEASE_MS) {
  const cur = state.leader
  if (!cur || typeof cur.instanceId !== 'string' || typeof cur.expiresAt !== 'number' || cur.expiresAt <= now) {
    state.leader = { instanceId, expiresAt: now + leaseMs, acquiredAt: now }
    return { leader: true, reason: cur ? 'lease-expired' : 'first-leader' }
  }
  if (cur.instanceId === instanceId) {
    cur.expiresAt = now + leaseMs
    return { leader: true, reason: 'renew' }
  }
  return { leader: false, reason: `held-by-${cur.instanceId}` }
}

/** Whether this instance currently holds a live lease. */
export function isLeader(state, instanceId, now = Date.now()) {
  const cur = state.leader
  return !!(cur && cur.instanceId === instanceId && typeof cur.expiresAt === 'number' && cur.expiresAt > now)
}

/** Release the lease if this instance owns it (explicit handoff on shutdown). */
export function releaseLeader(state, instanceId, now = Date.now()) {
  if (state.leader && state.leader.instanceId === instanceId) {
    state.leader = null
    state.updatedAt = now
    return true
  }
  return false
}

// ── Polling table (documentation + status surface) ──────────────────────────

export const POLL_TABLE = Object.freeze([
  { when: 'breaker idle (no blocked window)', wait: 'no polling — timer cleared', note: 'status checks only on failure, manual Check now, or near-reset pull-in' },
  { when: 'first block, waiting', wait: '5 min (base)', note: 'level 0; catches an early manual reset' },
  { when: 'level n, still blocked', wait: '5 min x 1.7^n, capped 20 min', note: 'symmetric jitter +-25%; the band tops at 30 min' },
  { when: 'backend reports wait > 1 h', wait: '2x the higher-level delay (max 30 min)', note: 'long-window backoff towards 15-30 min' },
  { when: 'predicted reset inside the next delay', wait: 'reset + 2 s (floor 5 s)', note: 'resetInSeconds / Retry-After / rate-limit reset headers' },
  { when: 'poll fails (network/auth/429/unknown schema)', wait: 'next level + any Retry-After (min 60 s, cap 30 min)', note: 'unknown is never treated as available' },
  { when: 'manual Check now (POST /api/quota-guardian/check)', wait: 'immediate', note: 'single-flight shared with the timer poll' },
  { when: 'cross-process', wait: 'one leader per account', note: '2 min lease, renewed per poll; non-leaders never poll' },
])
