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

// ── Buckets ──────────────────────────────────────────────────────────────────
// A bucket is one independently-gated quota pool: `provider[/account]`
// (e.g. `berget`, `github-copilot`, `acme/team-a`). Each bucket owns its own
// windows / modelConstraints / blocked flag / poll schedule. `account` is a
// stable operator-visible id (a seat id or an operator alias) — never a token
// or a hash of one.

export const PRIMARY_BUCKET = 'berget'
export const GENERIC_BUCKET = 'generic'

function slug(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  return String(value).trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
}

/** `provider` or `provider/account`; an empty provider is the generic bucket. */
export function bucketKeyFor(provider, account) {
  const p = slug(provider) || GENERIC_BUCKET
  const a = slug(account)
  return a ? `${p}/${a}` : p
}

export function providerOfBucketKey(key) {
  return typeof key === 'string' ? key.split('/')[0] : ''
}

/** Fresh breaker record for one bucket (flat shape shared with the legacy single breaker). */
export function emptyBucket(key = PRIMARY_BUCKET, now = Date.now()) {
  const provider = providerOfBucketKey(key) || PRIMARY_BUCKET
  return {
    key,
    provider,
    account: key.includes('/') ? key.slice(key.indexOf('/') + 1) : null,
    blocked: false,
    windows: { daily: emptyWindow(), weekly: emptyWindow(), monthly: emptyWindow() },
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
    modelConstraints: {},
    hints: { retryAfterMs: null, resetAt: null, lastFailureAt: null },
    canaryFailures: 0,
    // Personal-allowance state (provider adapters that expose one); null until
    // the first poll. Distinct from `blocked` (a real 429): see applyAllowance.
    allowance: null,
    // Set when an allowance pause lifts: the next release is a canary.
    canaryPending: false,
  }
}

// Flat keys that live on a bucket (and, for the primary bucket, are mirrored on
// the state object as non-enumerable accessors so legacy consumers still work).
const BREAKER_KEYS = [
  'account', 'blocked', 'windows', 'lastErrorCategory', 'lastBlockAt', 'lastClearAt', 'lastCheckAt',
  'nextCheckAt', 'consecutivePollFailures', 'pollBackoffLevel', 'status', 'modelConstraints',
]

function attachLegacy(state) {
  const primary = () => {
    if (!state.buckets) state.buckets = {}
    if (!state.buckets[PRIMARY_BUCKET]) state.buckets[PRIMARY_BUCKET] = emptyBucket(PRIMARY_BUCKET)
    return state.buckets[PRIMARY_BUCKET]
  }
  for (const k of BREAKER_KEYS) {
    Object.defineProperty(state, k, {
      enumerable: false, configurable: true,
      get: () => primary()[k],
      set: (v) => { primary()[k] = v },
    })
  }
  Object.defineProperty(state, 'provider', {
    enumerable: false, configurable: true,
    get: () => state.primaryProvider || PRIMARY_BUCKET,
    set: (v) => { if (typeof v === 'string' && v) state.primaryProvider = v },
  })
  // The persisted file carries a derived `blocked` (any bucket) for readers
  // that predate buckets; it is ignored on load.
  Object.defineProperty(state, 'toJSON', {
    enumerable: false, configurable: true,
    value: () => ({ ...state, blocked: anyBucketBlocked(state) }),
  })
  return state
}

function anyBucketBlocked(state) {
  return Object.values(state.buckets || {}).some((b) => b && b.blocked === true)
}

/** The bucket a breaker function acts on: opts.bucket (record), else the primary. */
function bucketFor(state, opts) {
  if (opts && opts.bucket && typeof opts.bucket === 'object') return opts.bucket
  return getBucket(state, PRIMARY_BUCKET)
}

export function getBucket(state, key, create = true) {
  if (!state.buckets) state.buckets = {}
  let b = state.buckets[key]
  if (!b && create) {
    b = emptyBucket(key)
    state.buckets[key] = b
  }
  return b ?? null
}

export function createState(now = Date.now()) {
  return attachLegacy({
    version: 2,
    primaryProvider: PRIMARY_BUCKET,
    buckets: { [PRIMARY_BUCKET]: emptyBucket(PRIMARY_BUCKET, now) },
    queue: [],
    processedKeys: {},
    inflight: null,
    leader: null,
    createdAt: now,
    updatedAt: now,
  })
}

function normalizeBucket(raw, key, topLevel) {
  const base = emptyBucket(key)
  const src = raw && typeof raw === 'object' ? raw : {}
  const out = { ...base, ...src, key }
  out.windows = {}
  for (const w of WINDOWS) out.windows[w] = { ...emptyWindow(), ...(src.windows && src.windows[w]) }
  out.status = { ...base.status, ...(src.status || {}) }
  out.modelConstraints = src.modelConstraints && typeof src.modelConstraints === 'object' ? src.modelConstraints : {}
  out.hints = { ...base.hints, ...(src.hints || {}) }
  // Legacy flat fields present on the state object (a v1 file, or a hand-built
  // object) overlay the bucket: this IS the single-breaker -> bucket migration.
  if (topLevel) {
    for (const k of BREAKER_KEYS) {
      if (k === 'blocked' || k === 'account') continue
      if (topLevel[k] !== undefined) out[k] = topLevel[k]
    }
    if (topLevel.windows) {
      for (const w of WINDOWS) out.windows[w] = { ...emptyWindow(), ...topLevel.windows[w] }
    }
    out.status = { ...base.status, ...(topLevel.status || out.status) }
    if (topLevel.account !== undefined) out.account = topLevel.account
  }
  out.modelConstraints = out.modelConstraints && typeof out.modelConstraints === 'object' ? out.modelConstraints : {}
  // blocked is DERIVED: any blocked window or model constraint.
  const anyModel = Object.values(out.modelConstraints).some((m) => m && m.blocked === true)
  out.blocked = WINDOWS.some((w) => out.windows[w].blocked === true) || anyModel
  out.pollBackoffLevel = Math.min(
    Number.isFinite(out.pollBackoffLevel) && out.pollBackoffLevel > 0 ? Math.floor(out.pollBackoffLevel) : 0,
    MAX_POLL_BACKOFF_LEVEL,
  )
  out.consecutivePollFailures = Number.isFinite(out.consecutivePollFailures) ? out.consecutivePollFailures : 0
  out.canaryFailures = Number.isFinite(out.canaryFailures) ? out.canaryFailures : 0
  out.allowance = out.allowance && typeof out.allowance === 'object' ? sanitizeAllowance(out.allowance) : null
  out.canaryPending = out.canaryPending === true
  return out
}

// ── Personal allowance (pause policy) ────────────────────────────────────────
// A bucket whose provider reports a personal allowance (Copilot premium
// requests) is PAUSED — not blocked — once remaining <= reserve. Paused means
// "park automated work until the allowance returns"; blocked means "the
// provider said 429". The two never share a code path: a grant can lift a
// pause, never a block.

export const DEFAULT_RESERVE_FRACTION = 0.01

const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Whitelist the persisted/public allowance record: numbers, booleans and short
 *  category labels only — never text from a response body. */
export function sanitizeAllowance(a) {
  const src = a && typeof a === 'object' ? a : {}
  return {
    paused: src.paused === true,
    known: src.known === true,
    reason: typeof src.reason === 'string' ? src.reason.slice(0, 40) : null,
    entitlement: finiteOrNull(src.entitlement),
    used: finiteOrNull(src.used),
    remaining: finiteOrNull(src.remaining),
    reserve: finiteOrNull(src.reserve),
    resetAt: finiteOrNull(src.resetAt),
    overageCount: finiteOrNull(src.overageCount),
    unlimited: src.unlimited === true,
    errorCategory: typeof src.errorCategory === 'string' ? src.errorCategory.slice(0, 40) : null,
    observedAt: finiteOrNull(src.observedAt),
    lastOkAt: finiteOrNull(src.lastOkAt),
    firstUnreadableAt: finiteOrNull(src.firstUnreadableAt),
  }
}

/** Unreadable for longer than this (continuously, since the last good read)
 *  pauses the bucket with reason 'allowance-unknown'. */
export const UNREADABLE_PAUSE_MS = 30 * 60_000

export function allowanceReserve(entitlement, reserveFraction = DEFAULT_RESERVE_FRACTION) {
  const frac = typeof reserveFraction === 'number' && Number.isFinite(reserveFraction) && reserveFraction >= 0 && reserveFraction <= 1
    ? reserveFraction : DEFAULT_RESERVE_FRACTION
  return Math.max(0, frac * (finiteOrNull(entitlement) ?? 0))
}

export function isPaused(b) {
  return !!(b && b.allowance && b.allowance.paused === true)
}

/** Epoch ms since which the allowance has been unreadable (null when readable or never tried). */
export function unreadableSinceMs(b) {
  const a = b && b.allowance
  return a && a.known === false && typeof a.firstUnreadableAt === 'number' ? a.firstUnreadableAt : null
}

/** Allowance state label: 'paused' | 'ok' | 'allowance-unknown' | null (no allowance adapter). */
export function allowanceState(b) {
  const a = b && b.allowance
  if (!a) return null
  if (a.paused) return 'paused'
  return a.known ? 'ok' : 'allowance-unknown'
}

/**
 * Apply a normalized allowance snapshot ({ok, allowance:{entitlement,used,
 * remaining,resetAt,overageCount,unlimited}}) to one bucket.
 *  - remaining <= reserve -> paused ('allowance-spent'). Overage is a pause
 *    signal ONLY when remaining is absent: a raised allowance with overage
 *    already counted but headroom left is not paused.
 *  - headroom (or reset / raised entitlement) -> unpaused; the next release is a canary
 *  - unreadable -> never claims headroom. An existing pause STICKS. A bucket
 *    unreadable continuously for more than UNREADABLE_PAUSE_MS pauses with
 *    reason 'allowance-unknown'. firstUnreadableAt is kept across restarts and
 *    reset by any successful read.
 */
export function applyAllowance(state, b, snap, now = Date.now(), policy = {}) {
  const prev = b.allowance ? sanitizeAllowance(b.allowance) : sanitizeAllowance({})
  const wasPaused = prev.paused
  b.lastCheckAt = now
  state.updatedAt = now
  const al = snap && snap.ok === true && snap.allowance && typeof snap.allowance === 'object' ? snap.allowance : null
  if (!al) {
    // The unreadable run starts at the first failure after the last good read.
    const firstUnreadableAt = prev.known === false && prev.firstUnreadableAt !== null ? prev.firstUnreadableAt : now
    const longUnknown = now - firstUnreadableAt > UNREADABLE_PAUSE_MS
    const paused = wasPaused || longUnknown
    let reason = null
    if (longUnknown) reason = 'allowance-unknown'
    else if (wasPaused) reason = prev.reason ?? 'allowance-spent'
    else reason = 'allowance-unknown'
    b.allowance = {
      ...prev,
      paused,
      known: false,
      reason,
      errorCategory: typeof snap?.errorCategory === 'string' ? snap.errorCategory : 'poll-error',
      observedAt: now,
      firstUnreadableAt,
    }
    if (!wasPaused && paused) b.canaryPending = false
    return { paused, changed: paused !== wasPaused, known: false }
  }
  const entitlement = finiteOrNull(al.entitlement)
  const used = finiteOrNull(al.used)
  let remaining = finiteOrNull(al.remaining)
  if (remaining === null && entitlement !== null && used !== null) remaining = Math.max(0, entitlement - used)
  const unlimited = al.unlimited === true
  const reserve = allowanceReserve(entitlement, policy.reserveFraction)
  const overage = finiteOrNull(al.overageCount)
  if (!unlimited && remaining === null && !(overage !== null && overage > 0)) {
    // Parsed but not interpretable (no remaining, nothing counted as overage):
    // same as unreadable.
    return applyAllowance(state, b, { ok: false, errorCategory: 'bad-shape' }, now, policy)
  }
  if (!unlimited && remaining !== null && entitlement === null) {
    return applyAllowance(state, b, { ok: false, errorCategory: 'bad-shape' }, now, policy)
  }
  const spent = !unlimited && (remaining !== null ? remaining <= reserve : true)
  b.allowance = {
    paused: spent,
    known: true,
    reason: spent ? 'allowance-spent' : null,
    entitlement, used, remaining, reserve,
    resetAt: finiteOrNull(al.resetAt),
    overageCount: overage,
    unlimited,
    errorCategory: null,
    observedAt: now,
    lastOkAt: now,
    firstUnreadableAt: null,
  }
  if (wasPaused && !spent) {
    b.canaryPending = true
    b.lastClearAt = now
  }
  if (!wasPaused && spent) b.canaryPending = false
  return { paused: spent, changed: wasPaused !== spent, known: true }
}

/** Allowance poll cadence: 5 min while paused or holding queued work, 15 min idle. */
export const ALLOWANCE_BUSY_POLL_MS = 5 * 60_000
export const ALLOWANCE_IDLE_POLL_MS = 15 * 60_000

export function allowanceDelayMs(state, b, now = Date.now()) {
  const busy = isPaused(b) || pendingCount(state, b.key) > 0
  let delay = busy ? ALLOWANCE_BUSY_POLL_MS : ALLOWANCE_IDLE_POLL_MS
  const reset = b.allowance && b.allowance.resetAt
  // A reset inside the delay is checked right after it happens.
  if (isPaused(b) && typeof reset === 'number' && reset > now && reset - now < delay) delay = Math.max(5_000, reset - now + 2_000)
  return delay
}

/** Clamp/normalize persisted state loaded from disk. A single-breaker (v1) file
 *  migrates losslessly into bucket `berget`; its queue rows are bound to it. */
export function normalizeState(raw, now = Date.now()) {
  const base = createState(now)
  if (!raw || typeof raw !== 'object') return base
  const isV2 = raw.version === 2 && raw.buckets && typeof raw.buckets === 'object'
  const out = { ...base }
  out.version = 2
  out.primaryProvider = typeof raw.primaryProvider === 'string' && raw.primaryProvider ? raw.primaryProvider
    : (!isV2 && typeof raw.provider === 'string' && raw.provider ? raw.provider : PRIMARY_BUCKET)
  out.buckets = {}
  if (isV2) {
    for (const [key, b] of Object.entries(raw.buckets)) {
      out.buckets[key] = normalizeBucket(b, key, key === PRIMARY_BUCKET ? raw : null)
    }
    if (!out.buckets[PRIMARY_BUCKET]) out.buckets[PRIMARY_BUCKET] = normalizeBucket({}, PRIMARY_BUCKET, raw)
  } else {
    out.buckets[PRIMARY_BUCKET] = normalizeBucket(raw, PRIMARY_BUCKET, null)
  }
  out.queue = Array.isArray(raw.queue) ? raw.queue.filter((q) => q && typeof q.sessionId === 'string').map((q) => ({ ...q })) : []
  for (const q of out.queue) {
    if (typeof q.bucket !== 'string' || !q.bucket) q.bucket = isV2 ? bucketKeyFor(q.provider) : PRIMARY_BUCKET
  }
  out.processedKeys = raw.processedKeys && typeof raw.processedKeys === 'object' ? raw.processedKeys : {}
  out.inflight = raw.inflight && typeof raw.inflight === 'object' ? raw.inflight : null
  out.leader = raw.leader && typeof raw.leader === 'object' ? raw.leader : null
  out.createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : now
  out.updatedAt = now
  return attachLegacy(out)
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
  const b = bucketFor(state, opts)
  const cat = quotaCategory(failure)
  if (cat === null) return { changed: false, opened: false, exitCheck: false }
  const san = sanitizeFailure(failure)
  const wasBlocked = b.blocked

  const hint = WINDOWS.includes(opts.windowHint) ? opts.windowHint : null
  // A 429 proves at least one window is exhausted, not which one. Mark the
  // hinted window (when a caller knows it: the poll sees 100% before the 429)
  // or every window as suspect. A credential/credit exhaustion blocks every
  // window; a bare 429 blocks every window conservatively.
  const targets = hint ? [hint] : WINDOWS
  for (const w of targets) {
    const win = b.windows[w]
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
  if (model && !b.modelConstraints) b.modelConstraints = {}
  if (model) {
    const mc = b.modelConstraints[model] || { blocked: false, blockedAt: null, lastSuspectAt: null }
    mc.blocked = true
    mc.blockedAt = mc.blockedAt ?? now
    mc.lastSuspectAt = now
    b.modelConstraints[model] = mc
  }
  // Optional single-window evidence (e.g. a QUOTA message names "daily quota"):
  // when the caller knows the hint, only that window is opened.
  b.blocked = b.blocked === true || targets.some((w) => b.windows[w].blocked)
  b.lastBlockAt = b.lastBlockAt ?? now
  b.lastErrorCategory = cat
  // First poll right away-ish: schedule with the waiting cadence.
  if (!wasBlocked) {
    b.pollBackoffLevel = 0
    b.nextCheckAt = now + nextCheckDelayMs({ level: 0, resetAt: soonestBlockedReset(state, now), now, force: false, jitter: opts.jitter })
  } else if (b.nextCheckAt === null || b.nextCheckAt > now + 60_000) {
    // A fresh failure during a block should not wait for the far-off poll.
    b.nextCheckAt = Math.min(b.nextCheckAt ?? Infinity, now + 60_000)
  }
  state.updatedAt = now
  return { changed: true, opened: !wasBlocked, exitCheck: false }
}

/**
 * Canary-only recovery (no status endpoint): a canary resume hit quota again.
 * Back off conservatively (next level, honoring a Retry-After hint) and keep
 * the bucket blocked. Never pulls the next check in.
 */
export function backoffBucket(state, b, now = Date.now(), { retryAfterMs = null, jitter } = {}) {
  b.canaryFailures = (b.canaryFailures || 0) + 1
  b.pollBackoffLevel = Math.min(b.pollBackoffLevel + 1, MAX_POLL_BACKOFF_LEVEL)
  b.nextCheckAt = now + nextCheckDelayMs({
    level: b.pollBackoffLevel,
    resetAt: null,
    now,
    force: false,
    jitter,
    retryAfterMs: typeof retryAfterMs === 'number' && retryAfterMs > 0 ? retryAfterMs : null,
  })
  state.updatedAt = now
}

/**
 * A canary resume succeeded on a canary-only bucket: the only evidence of
 * availability such a bucket can have. Clear every window/model constraint.
 */
export function clearBucket(state, b, now = Date.now()) {
  for (const w of WINDOWS) {
    if (b.windows[w].blocked) {
      b.windows[w].blocked = false
      b.windows[w].lastResetSeenAt = now
    }
  }
  for (const mc of Object.values(b.modelConstraints || {})) {
    if (mc && mc.blocked === true) { mc.blocked = false; mc.lastResetSeenAt = now }
  }
  b.blocked = false
  b.pollBackoffLevel = 0
  b.canaryFailures = 0
  b.canaryPending = false
  b.lastClearAt = now
  b.lastErrorCategory = null
  b.hints = { retryAfterMs: null, resetAt: null, lastFailureAt: b.hints?.lastFailureAt ?? null }
  b.nextCheckAt = pendingCount(state, b.key) > 0 ? now + CLEAR_RELEASE_CHECK_MS : null
  state.updatedAt = now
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
  const b = bucketFor(state, opts)
  b.lastCheckAt = now
  const prevStatus = b.status
  if (!snapshot || snapshot.ok !== true) {
    b.consecutivePollFailures += 1
    b.status = {
      ...prevStatus,
      ok: false,
      errorCategory: snapshot?.errorCategory ?? 'poll-error',
      observedAt: now,
    }
    b.pollBackoffLevel = Math.min(b.pollBackoffLevel + 1, MAX_POLL_BACKOFF_LEVEL)
    b.nextCheckAt = now + nextCheckDelayMs({
      level: b.pollBackoffLevel,
      resetAt: soonestBlockedReset(state, now),
      now,
      force: false,
      jitter: snapshot?.jitter,
    })
    state.updatedAt = now
    return { cleared: [], stillBlocked: WINDOWS.filter((w) => b.windows[w].blocked), ok: false }
  }

  b.consecutivePollFailures = 0
  b.status = {
    ok: true,
    errorCategory: null,
    observedAt: now,
    seatId: snapshot.seatId ?? prevStatus.seatId,
    tier: snapshot.tier ?? prevStatus.tier,
    dailyResets: snapshot.dailyResets ?? prevStatus.dailyResets,
  }

  const cleared = []
  for (const w of WINDOWS) {
    const win = b.windows[w]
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
  if (b.modelConstraints && typeof b.modelConstraints === 'object') {
    const anyWindowBlocked = WINDOWS.some((w) => b.windows[w].blocked)
    for (const model of Object.keys(b.modelConstraints)) {
      const mc = b.modelConstraints[model]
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

  const anyModelBlocked = b.modelConstraints
    ? Object.values(b.modelConstraints).some((m) => m && m.blocked === true)
    : false
  b.blocked = WINDOWS.some((w) => b.windows[w].blocked) || anyModelBlocked
  if (!b.blocked) {
    b.pollBackoffLevel = 0
    // The clear path must RECOMPUTE nextCheckAt from `now`, never leave the
    // blocked-era value (stale, usually already in the past) behind. Idle with
    // nothing pending means no polling — timer cleared. With pending work,
    // though, a stale/null nextCheckAt here let a re-queued session sit out
    // the ~30-min idle default before its release look (live bug behind the
    // 2026-12-27 incident): a done row re-opened by a new failure needs a
    // prompt status re-check to release, not the idle timer.
    b.nextCheckAt = pendingCount(state, b.key) > 0 ? now + CLEAR_RELEASE_CHECK_MS : null
    b.lastClearAt = now
    b.lastErrorCategory = null
  } else {
    b.pollBackoffLevel = Math.min(b.pollBackoffLevel + 1, MAX_POLL_BACKOFF_LEVEL)
    const rlReset = snapshot.rateLimit && typeof snapshot.rateLimit.resetInSeconds === 'number'
      ? snapshot.rateLimit.resetInSeconds * 1000
      : null
    b.nextCheckAt = now + nextCheckDelayMs({
      level: b.pollBackoffLevel,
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
    stillBlocked: WINDOWS.filter((w) => b.windows[w].blocked),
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

// ── Incident fingerprints (incident-scoped dedupe) ───────────────────────────
// A resume pointer is deduped by INCIDENT — the failing request — instead of a
// permanent per-session done marker. The old scheme keyed one row per
// (sessionId, workRef); workRef is usually null, so the key `sessionId::`
// resumed a session once and then suppressed every later quota incident of
// that session (operator-accepted root cause, 2026-12-30). Now a genuinely new
// incident always enqueues a new generation row and supersedes any still-live
// pointer, while echoes of the SAME failure (both DSH observers carry the same
// LlmFailure) fold onto the existing row. Done rows stay in the queue as
// audit history: they are never deleted, overridden or reopened in place.

/** Deterministic FNV-1a (32-bit) over a string, as 8 hex chars. No deps and
 *  stable across processes. Used for fingerprint digests only — failure
 *  messages are hashed here, never stored. */
export function stableHash(input) {
  const s = typeof input === 'string' ? input : String(input ?? '')
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * Fingerprint ONE quota failure so that duplicate notifications of the same
 * incident fold together while a genuinely new incident of the same session
 * never collides with it.
 *
 * Anchor priority (Helmsman requirement, incident 2026-12-30):
 *   1. requestId  — the failing request; both observer echoes (agent/
 *     request-error payload.failure and session/event turn/end reason.error)
 *     carry the same LlmFailure and therefore the same id
 *   2. turn+step  — one failed turn, when the request id is absent
 *   3. turn alone — the coarser turn/end echo may know only the turn; it must
 *     still fold onto the more precise request-error row, but a precise event
 *     (it knows its step or requestId) never folds on the bare turn
 *   4. hash(code|status|turn|step|message) — last resort; the message is only
 *     ever hashed here
 *
 * Returns the primary id plus the full key sets. `keys` holds the STRONG
 * anchors — matching on those alone is always safe (exact identity of the
 * failure). `coarseKeys` holds the bare turn anchors, which only fold events
 * flagged `echoOnly` (they know neither a requestId nor their step) onto a
 * same-turn row — that is exactly what the turn/end echo is; a step-carrying
 * replay of a different failure at the same turn stays its own incident.
 *
 * @param {object} [input] { sessionId, workRef, requestId, turn, step, failure }
 * @returns {{ id: string, keys: string[], coarseKeys: string[], echoOnly: boolean }}
 */
export function incidentFingerprint(input = {}) {
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId : ''
  const requestId = typeof input.requestId === 'string' && input.requestId.trim()
    ? input.requestId.trim()
    : null
  const turn = Number.isFinite(input.turn) ? input.turn : null
  const step = Number.isFinite(input.step) ? input.step : null
  const f = input.failure && typeof input.failure === 'object' ? input.failure : {}
  const code = typeof f.code === 'string' ? f.code.toUpperCase() : ''
  const status = typeof f.status === 'number' ? f.status : ''
  const message = typeof f.message === 'string' ? f.message : ''
  const scope = `${sessionId}|${input.workRef ?? ''}`
  const keys = []
  if (requestId) keys.push(`${scope}|req:${requestId}`)
  if (turn !== null && step !== null) keys.push(`${scope}|t${turn}s${step}`)
  keys.push(`${scope}|h:${stableHash(`${code}|${status}|${turn ?? ''}|${step ?? ''}|${message}`)}`)
  const coarseKeys = turn !== null ? [`${scope}|t${turn}`] : []
  return { id: keys[0], keys, coarseKeys, echoOnly: requestId === null && step === null }
}

/** Strong match keys recorded on a queue row (older rows may carry only the id). */
function incidentKeysOf(row) {
  if (Array.isArray(row.incidentKeys) && row.incidentKeys.length > 0) {
    return row.incidentKeys.filter((k) => typeof k === 'string' && k)
  }
  return row.incidentId && typeof row.incidentId === 'string' ? [row.incidentId] : []
}

/** Coarse (bare-turn) match keys recorded on a queue row. */
function incidentCoarseKeysOf(row) {
  return Array.isArray(row.incidentCoarseKeys)
    ? row.incidentCoarseKeys.filter((k) => typeof k === 'string' && k)
    : []
}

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
export function reopenDone(state, key, errorCategory, now = Date.now(), bucket = null) {
  const item = state.queue.find((q) => q.key === key) ?? null
  if (item) {
    item.state = 'queued'
    item.attempts = 0
    item.enqueuedAt = now
    item.updatedAt = now
    item.errorCategory = typeof errorCategory === 'string' ? errorCategory : null
    item.lastError = null
    if (bucket) item.bucket = bucket
  }
  delete state.processedKeys[key]
  state.updatedAt = now
  return { reopened: !!item, item }
}

/**
 * Idempotent enqueue of a resume pointer. With incident input (an incident
 * fingerprint from incidentFingerprint — every live quota-failure observer
 * path passes one) the dedupe key is the INCIDENT: an echo of a failure the
 * row already consumed (same requestId, or the same turn/step when the id is
 * absent) folds onto the existing row — never a duplicate row, never a second
 * resume. A genuinely NEW incident never inherits an older incident's done
 * marker: it enqueues a NEW generation row (key `sessionId::workRef#<n>`,
 * generation 1 keeps the legacy key `sessionId::workRef`) and cancels any
 * still-queued row of the same pointer family. Done rows are never touched:
 * they stay in the queue as audit history.
 *
 * Without incident input (the pre-flight gate, operator seams) the legacy
 * one-row-per-(sessionId, workRef) semantics apply unchanged: duplicates
 * collapse onto the existing record and `force` re-arms a done row in place.
 *
 * A done row is a hard duplicate filter by default for the legacy path: a
 * stale echo of a failure the row already consumed must not requeue it
 * ('already-done'). A genuinely NEW quota failure passes input.force (see
 * onQuotaFailure's freshness rule); reopenDone() then re-arms the SAME row —
 * one row per key, never a duplicate.
 *
 * @param {object} [input.force] reopen an already-done row on a new failure (legacy path)
 * @param {object} [input.incidentId, input.incidentKeys] incident fingerprint (incident path)
 * @returns {{added: boolean, item: object, reason?: string, reopened?: boolean}}
 */
export function enqueueResume(state, input, now = Date.now()) {
  const sessionId = typeof input?.sessionId === 'string' ? input.sessionId.trim() : ''
  if (!sessionId) return { added: false, item: null, reason: 'missing-session' }
  const provider = typeof input.provider === 'string' && input.provider ? input.provider : state.provider
  const bucket = typeof input.bucket === 'string' && input.bucket ? input.bucket : bucketKeyFor(provider, input.account)
  const workRef = typeof input.workRef === 'string' && input.workRef ? input.workRef : (input.workRef === null ? null : null)
  const errorCategory = typeof input.errorCategory === 'string' ? input.errorCategory : (state.lastErrorCategory ?? null)

  // ── incident-scoped dedupe ────────────────────────────────────────────────
  const incidentKeys = Array.isArray(input?.incidentKeys)
    ? input.incidentKeys.filter((k) => typeof k === 'string' && k)
    : []
  const incidentCoarseKeys = Array.isArray(input?.incidentCoarseKeys)
    ? input.incidentCoarseKeys.filter((k) => typeof k === 'string' && k)
    : []
  const incidentId = typeof input?.incidentId === 'string' && input.incidentId
    ? input.incidentId
    : (incidentKeys[0] ?? null)
  if (incidentId) {
    const matchKeys = incidentKeys.length > 0 ? incidentKeys : [incidentId]
    // A coarse echo (it knows neither a requestId nor its step — the turn/end
    // record) may fold onto a same-turn row via the bare turn anchor. An event
    // that knows better must match exactly: two distinct failures at the same
    // turn (new step/req) stay two incidents.
    const echoOnly = input?.incidentEchoOnly === true
    // 1) An echo of a failure this row already carries — queued, released or
    //    long settled done — must not re-enqueue, must not reopen the row,
    //    and must not cause a second resume after it is done. The row itself
    //    is the durable dedupe record (it survives restarts; done rows stay
    //    as audit), so this check scans every row of every generation.
    for (const row of state.queue) {
      const rowKeys = incidentKeysOf(row)
      const strongHit = rowKeys.length > 0 && rowKeys.some((k) => matchKeys.includes(k))
      const coarseHit = echoOnly
        && incidentCoarseKeys.length > 0
        && incidentCoarseKeysOf(row).some((k) => incidentCoarseKeys.includes(k))
      if (strongHit || coarseHit) {
        return { added: false, item: row, reason: 'duplicate-incident' }
      }
    }
    // 2) Genuinely NEW incident. Supersede still-queued rows of the same
    //    pointer family: one live resume pointer per (session, workRef) at a
    //    time, so a second real incident re-enters and resumes exactly once.
    //    The superseded row remains in the queue (state 'cancelled',
    //    supersededAt stamped) — history, not deletion. A 'resuming' row is
    //    left alone: its release is already in flight; the row settles after.
    const family = state.queue.filter((r) => r.sessionId === sessionId && (r.workRef ?? null) === (workRef ?? null))
    for (const row of family) {
      if (row.state !== 'queued') continue
      row.state = 'cancelled'
      row.supersededAt = now
      row.updatedAt = now
      state.updatedAt = now
    }
    const generation = family.length + 1
    let key = queueKey(sessionId, workRef)
    if (generation > 1) key = `${key}#${generation}`
    while (state.queue.some((r) => r.key === key)) {
      key = `${queueKey(sessionId, workRef)}#${++generation}`
    }
    const item = {
      key,
      sessionId,
      workRef,
      generation,
      incidentId,
      incidentKeys: matchKeys,
      incidentCoarseKeys: [...incidentCoarseKeys],
      turn: typeof input.turn === 'number' ? input.turn : null,
      step: typeof input.step === 'number' ? input.step : null,
      idempotencyKey: typeof input.idempotencyKey === 'string' && input.idempotencyKey
        ? input.idempotencyKey
        : key,
      provider,
      bucket,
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

  // ── legacy one-row-per-key path (no incident info: gate + operator seams) ──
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
      const reopen = reopenDone(state, key, errorCategory, now, bucket)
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
      existing.bucket = bucket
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
    bucket,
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

/** The bucket a queue row belongs to (rows from before buckets are berget). */
export function rowBucket(row) {
  return row && typeof row.bucket === 'string' && row.bucket ? row.bucket : PRIMARY_BUCKET
}

export function queueKey(sessionId, workRef) {
  return `${sessionId}::${workRef ?? ''}`
}

/** Pending queue count (queued + resuming; done/failed remain as history). */
export function pendingCount(state, bucketKey = null) {
  let n = 0
  for (const q of state.queue) {
    if (bucketKey !== null && rowBucket(q) !== bucketKey) continue
    if (q.state === 'queued' || q.state === 'resuming') n += 1
  }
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
export function canRelease(state, now = Date.now(), { statusFreshMs = 2 * 15 * 60_000, bucket = null, canaryOnly = false, paused = null } = {}) {
  const b = bucket && typeof bucket === 'object' ? bucket : getBucket(state, PRIMARY_BUCKET)
  const rows = state.queue.filter((q) => rowBucket(q) === b.key)
  if (!canaryOnly && b.blocked) return { ok: false, reason: 'windows-blocked' }
  if (state.inflight && typeof state.inflight.key === 'string') {
    // A cross-process release is in flight (lease-protected). Only its owner
    // may continue; nobody else releases on this tick.
    if (!state.inflight.expiresAt || state.inflight.expiresAt > now) {
      return { ok: false, reason: 'single-flight' }
    }
  }
  // Allowance pause (opts.paused lets the host lift it under an operator grant).
  if ((paused === null ? isPaused(b) : paused === true)) return { ok: false, reason: 'allowance-spent' }
  if (canaryOnly) {
    // No status endpoint: the ONLY way out of a block is a single canary resume
    // once the backoff timer is due. Unknown never means available.
    if (rows.length === 0) return { ok: false, reason: 'empty-queue' }
    if (b.blocked && !(typeof b.nextCheckAt === 'number' && b.nextCheckAt <= now)) return { ok: false, reason: 'backoff-pending' }
    const pending = rows.filter((q) => q.state === 'queued')
    if (pending.length === 0) return { ok: false, reason: 'nothing-pending' }
    return { ok: true, reason: null, pending, canary: b.blocked === true || b.canaryPending === true }
  }
  if (rows.length === 0) return { ok: false, reason: 'empty-queue' }
  if (b.status.ok !== true) return { ok: false, reason: 'status-not-ok' }
  if (typeof b.status.observedAt !== 'number' || now - b.status.observedAt > statusFreshMs) {
    return { ok: false, reason: 'status-stale' }
  }
  const pending = rows.filter((q) => q.state === 'queued')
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
  const bucketKey = (opts.bucket && opts.bucket.key) || PRIMARY_BUCKET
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
  const totalResumedSoFar = gate.canary ? 0 : state.queue.filter((q) => q.state === 'done' && rowBucket(q) === bucketKey).length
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

/** Sanitized per-bucket status (structured facts only — never tokens/prompts). */
export function publicBucketStatus(state, b, now = Date.now(), { canaryOnly = false } = {}) {
  const windows = {}
  for (const w of WINDOWS) {
    const win = b.windows[w]
    windows[w] = {
      blocked: win.blocked === true,
      usedPercent: typeof win.usedPercent === 'number' ? win.usedPercent : null,
      resetAt: typeof win.resetAt === 'number' ? win.resetAt : null,
      blockedAt: typeof win.blockedAt === 'number' ? win.blockedAt : null,
    }
  }
  const modelConstraints = b.modelConstraints && typeof b.modelConstraints === 'object'
    ? Object.keys(b.modelConstraints).filter((m) => b.modelConstraints[m] && b.modelConstraints[m].blocked === true)
    : []
  const rows = state.queue.filter((q) => rowBucket(q) === b.key)
  return {
    bucket: b.key,
    provider: b.provider,
    account: b.account ?? null,
    blocked: b.blocked === true,
    blockedModels: modelConstraints,
    windows,
    blockedWindows: WINDOWS.filter((w) => b.windows[w].blocked),
    queuedCount: rows.filter((q) => q.state === 'queued' || q.state === 'resuming').length,
    failedCount: rows.filter((q) => q.state === 'failed').length,
    doneCount: rows.filter((q) => q.state === 'done').length,
    lastErrorCategory: b.lastErrorCategory,
    last: typeof b.lastCheckAt === 'number' ? b.lastCheckAt : null,
    next: typeof b.nextCheckAt === 'number' ? b.nextCheckAt : null,
    consecutivePollFailures: b.consecutivePollFailures,
    statusOk: b.status.ok,
    statusErrorCategory: b.status.errorCategory,
    statusObservedAt: b.status.observedAt,
    recovery: canaryOnly ? 'canary' : 'status',
    gate: b.blocked === true ? 'blocked' : (isPaused(b) ? 'paused' : 'open'),
    allowanceState: allowanceState(b),
    allowanceReason: b.allowance && b.allowance.paused ? (b.allowance.reason ?? null) : null,
    unreadableSinceMs: unreadableSinceMs(b),
    allowance: b.allowance ? sanitizeAllowance(b.allowance) : null,
    canRelease: b.blocked ? false : canRelease(state, now, { statusFreshMs: Infinity, bucket: b, canaryOnly }).ok,
  }
}

export function publicStatus(state, now = Date.now(), { canaryOnlyFor = () => false } = {}) {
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
  const buckets = {}
  for (const [key, b] of Object.entries(state.buckets || {})) {
    buckets[key] = publicBucketStatus(state, b, now, { canaryOnly: canaryOnlyFor(b.provider) })
  }
  // Legacy top-level fields describe the primary (berget) bucket so existing
  // consumers keep working; `buckets` carries every bucket.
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
    anyBlocked: anyBucketBlocked(state),
    buckets,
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
