/**
 * dsh-quota-guardian — Berget budget-status reader (token-free, no refresh).
 *
 * Reads the deployed, undocumented seat-budget endpoint the Berget console
 * uses: GET /v1/seats/budgets. It returns rolling daily/weekly/monthly
 * utilisation (usedPercent) plus resetInSeconds per window — no model call,
 * no token spend beyond the ordinary status request. A manual operator reset
 * shows up as a drop in usedPercent on the next poll.
 *
 * Credential discipline: this reader NEVER refreshes, rotates, or writes the
 * Berget credential. It takes a `tokenProvider` callback supplied by the host
 * plugin (which reads the existing berget credential state / credential seam
 * owned by dsh-berget-refresh) and fails closed with a classified error when
 * no token is available.
 */

const DEFAULT_API = 'https://api.berget.ai'
const BUDGETS_PATH = '/v1/seats/budgets'
const MAX_SOURCE = 262144

/** Strip the Authorization header, bodies and tokens before any log line. */
export function sanitizeErrorForLog(message) {
  return String(message ?? '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer <redacted>')
    .replace(/eyJ[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+/g, '<jwt>')
    .slice(0, 240)
}

/**
 * Read and sanitize seat budgets.
 *
 * @param {object} deps
 * @param {() => Promise<string|null>} deps.tokenProvider  returns a live access token or null; never refreshes
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {string} [deps.apiBase]
 * @param {number} [deps.timeoutMs]
 * @returns {Promise<{
 *   ok: boolean, errorCategory?: string,
 *   seatId?: number|null, tier?: string|null, shadowMode?: boolean,
 *   windows?: {daily: {usedPercent, resetInSeconds, models}, weekly: ..., monthly: ...},
 *   dailyResets?: {limit, remaining, used, resetInSeconds}|null,
 *   modelLimits?: object|null
 * }>}
 */
/** Time-to-response cap: the status poll must never stack up in a single-flight. */
const PROBE_TIMEOUT_MS = 8_000

export async function fetchBudgets(deps) {
  const {
    tokenProvider,
    fetchImpl = globalThis.fetch,
    apiBase = process.env.BERGET_API_URL || DEFAULT_API,
    timeoutMs = PROBE_TIMEOUT_MS,
  } = deps || {}

  let token = null
  try {
    token = await tokenProvider()
  } catch (e) {
    return { ok: false, errorCategory: 'token-error' }
  }
  if (!token || typeof token !== 'string' || token.length < 20) {
    return { ok: false, errorCategory: 'no-token' }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let res
  try {
    res = await fetchImpl(`${apiBase}${BUDGETS_PATH}`, {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
  } catch (e) {
    return { ok: false, errorCategory: 'network' }
  } finally {
    clearTimeout(timer)
  }

  if (res.status === 401 || res.status === 403) return { ok: false, errorCategory: 'auth' }
  if (res.status === 404) return { ok: false, errorCategory: 'not-found' }
  if (res.status === 429) {
    // Status endpoint itself is throttled: respect Retry-After without
    // spending anything else. The poller backs off; no token was consumed.
    return { ok: false, errorCategory: 'rate-limit', retryAfterMs: retryAfterMs(res.headers) }
  }
  if (!res.ok) return { ok: false, errorCategory: `http-${res.status}` }
  // Optional rate-limit metadata (headers are sanitized: only numeric facts).
  const rl = rateLimitFacts(res.headers)

  let json
  try {
    const text = await res.text()
    json = JSON.parse(text.slice(0, MAX_SOURCE))
  } catch (e) {
    return { ok: false, errorCategory: 'bad-payload' }
  }
  const sanitized = sanitizeBudgets(json)
  if (!sanitized) return { ok: false, errorCategory: 'bad-payload' }
  return { ok: true, ...sanitized, ...(rl ? { rateLimit: rl } : {}) }
}

/** Numeric-only rate-limit header facts (no free-form strings leave this module). */
export function rateLimitFacts(headers) {
  try {
    const get = (n) => (headers && typeof headers.get === 'function' ? headers.get(n) : null)
    const n = (v) => {
      if (v === null || v === undefined || String(v).trim() === '') return null
      const x = Number.parseFloat(String(v))
      return Number.isFinite(x) ? x : null
    }
    const limit = n(get('ratelimit-limit') ?? get('x-ratelimit-limit'))
    const remaining = n(get('ratelimit-remaining') ?? get('x-ratelimit-remaining'))
    const resetInSeconds = n(get('ratelimit-reset') ?? get('x-ratelimit-reset'))
    if (limit === null && remaining === null && resetInSeconds === null) return null
    return { limit, remaining, resetInSeconds }
  } catch {
    return null
  }
}

/** Status endpoints sometimes answer 429 with Retry-After; keep it a number of ms. */
export function retryAfterMs(headers) {
  try {
    const h = headers && typeof headers.get === 'function' ? headers.get('retry-after') : null
    if (!h) return null
    const seconds = Number.parseFloat(String(h))
    if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000))
    const at = Date.parse(String(h))
    return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null
  } catch {
    return null
  }
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/** Map the raw budgets payload to the narrow shape the core consumes. */
export function sanitizeBudgets(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.seats) || json.seats.length === 0) return null
  const seat = json.seats.find((s) => s && typeof s === 'object' && s.seatId === json.mySeatId) || json.seats[0]
  if (!seat || typeof seat !== 'object') return null
  const periods = seat.periods && typeof seat.periods === 'object' ? seat.periods : {}
  const pick = (p) => {
    if (!p || typeof p !== 'object') return null
    const models = {}
    if (p.models && typeof p.models === 'object') {
      for (const k of Object.keys(p.models)) {
        const v = num(p.models[k])
        if (v !== null) models[k] = v
      }
    }
    return {
      usedPercent: num(p.usedPercent),
      resetInSeconds: num(p.resetInSeconds),
      models,
    }
  }
  const daily = pick(periods.daily)
  const weekly = pick(periods.weekly)
  const monthly = pick(periods.monthly)
  if (!daily && !weekly && !monthly) return null

  const dr = seat.dailyResets && typeof seat.dailyResets === 'object' ? seat.dailyResets : null
  return {
    seatId: num(seat.seatId),
    tier: typeof seat.tier === 'string' ? seat.tier : null,
    shadowMode: seat.shadowMode === true,
    windows: {
      daily: daily || { usedPercent: null, resetInSeconds: null, models: {} },
      weekly: weekly || { usedPercent: null, resetInSeconds: null, models: {} },
      monthly: monthly || { usedPercent: null, resetInSeconds: null, models: {} },
    },
    dailyResets: dr
      ? {
        limit: num(dr.limit),
        remaining: num(dr.remaining),
        used: num(dr.used),
        resetInSeconds: num(dr.resetInSeconds),
      }
      : null,
    modelLimits: json.modelLimits && typeof json.modelLimits === 'object' && Object.keys(json.modelLimits).length > 0 ? json.modelLimits : null,
  }
}
