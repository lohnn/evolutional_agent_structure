/**
 * dsh-quota-guardian — provider status adapters.
 *
 * An adapter turns "how do I learn that this provider's quota is back?" into a
 * normalized answer, so the breaker core never knows a provider's wire format:
 *
 *   { id, canaryOnly, matches(provider), poll(ctx), hints(failure) }
 *
 *   matches(provider)  does this adapter own that provider name?
 *   poll(ctx)          ctx = { bucket, tokenProvider, fetchImpl?, apiBase? } ->
 *                      Promise<{ ok, errorCategory?, windows?, retryAfterMs?,
 *                               seatId?, tier?, dailyResets?, ... }>
 *                      ok:true carries per-window usedPercent/resetInSeconds
 *                      (and optional per-model maps); ok:false carries a
 *                      sanitized errorCategory. Absent data is never "available".
 *   canaryOnly         true when the provider has no usable status endpoint: the
 *                      only way out of a block is one existing-session canary
 *                      resume after a conservative backoff.
 *   hints(failure)     structured hints read from a failure ({windowHint,
 *                      retryAfterMs}); text is matched, never stored.
 *
 * Adapters never write state, never store tokens, and never return bodies.
 */

import { fetchBudgets } from './budgets.js'
import { windowHintFromError } from './core.js'

const retryAfterOf = (failure) => {
  const v = failure && typeof failure === 'object' ? failure.providerRetryAfterMs : null
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/** Berget: the seat-budget endpoint (existing budgets.js reader, unchanged). */
export const bergetAdapter = Object.freeze({
  id: 'berget',
  canaryOnly: false,
  matches: (provider) => provider === 'berget',
  poll: (ctx) => fetchBudgets({
    tokenProvider: ctx.tokenProvider,
    ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    ...(ctx.apiBase ? { apiBase: ctx.apiBase } : {}),
  }),
  hints: (failure) => ({ windowHint: windowHintFromError(failure), retryAfterMs: retryAfterOf(failure) }),
})

export const COPILOT_USER_URL = 'https://api.github.com/copilot_internal/user'
const COPILOT_TIMEOUT_MS = 10_000
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * Normalize the premium-interactions snapshot of GET copilot_internal/user into
 * plain numbers. Nothing else from the body is kept. `used` prefers the exact
 * credits_used counter, else entitlement - remaining. Returns null when the
 * shape cannot be interpreted (the caller reports 'bad-shape', never headroom).
 */
export function normalizeCopilotAllowance(body, now = Date.now()) {
  const snap = body && typeof body === 'object' && body.quota_snapshots && typeof body.quota_snapshots === 'object'
    ? body.quota_snapshots.premium_interactions : null
  if (!snap || typeof snap !== 'object') return null
  const unlimited = snap.unlimited === true
  const entitlement = num(snap.entitlement)
  let remaining = num(snap.remaining) ?? num(snap.quota_remaining)
  const creditsUsed = num(snap.credits_used)
  let used = creditsUsed
  if (used === null && entitlement !== null && remaining !== null) used = Math.max(0, entitlement - remaining)
  if (remaining === null && entitlement !== null && used !== null) remaining = Math.max(0, entitlement - used)
  const overage = num(snap.overage_count)
  // Remaining is what the pause policy reads. Without it, a counted overage is
  // the only spent signal left, so that shape is still interpreted.
  const overageOnly = remaining === null && overage !== null && overage > 0
  if (!unlimited && !overageOnly && (entitlement === null || remaining === null)) return null
  let resetAt = null
  if (typeof body.quota_reset_date_utc === 'string') {
    const t = Date.parse(body.quota_reset_date_utc)
    if (Number.isFinite(t)) resetAt = t
  }
  return {
    entitlement, used, remaining, resetAt, unlimited,
    overageCount: overage,
    overagePermitted: snap.overage_permitted === true,
    tokenBasedBilling: snap.token_based_billing === true,
  }
}

/**
 * Copilot: personal-allowance poll (read-only GET, Bearer auth). The token
 * provider yields a GitHub-scoped OAuth token (or a list of candidates, tried
 * in order; a 401/403 moves to the next). Nothing from a response body but the
 * whitelisted numbers is returned; the token is never returned or logged.
 *
 * canaryOnly stays true: a genuine Copilot 429 is a hard block recovered by a
 * canary resume after generic backoff. The allowance poll drives the separate
 * 'paused' state.
 */
export const copilotAdapter = Object.freeze({
  id: 'github-copilot',
  canaryOnly: true,
  allowance: true,
  matches: (provider) => provider === 'github-copilot',
  poll: async (ctx = {}) => {
    const fetchImpl = ctx.fetchImpl || globalThis.fetch
    const url = ctx.apiUrl || COPILOT_USER_URL
    let raw
    try {
      raw = ctx.tokenProvider ? await ctx.tokenProvider() : null
    } catch {
      return { ok: false, errorCategory: 'token-error' }
    }
    const tokens = (Array.isArray(raw) ? raw : [raw]).filter((t) => typeof t === 'string' && t.length >= 10)
    if (tokens.length === 0) return { ok: false, errorCategory: 'no-token' }
    if (typeof fetchImpl !== 'function') return { ok: false, errorCategory: 'network' }
    let lastCategory = 'auth'
    for (const token of tokens) {
      let res
      try {
        const ctl = new AbortController()
        const timer = setTimeout(() => ctl.abort(), ctx.timeoutMs ?? COPILOT_TIMEOUT_MS)
        timer.unref?.()
        try {
          res = await fetchImpl(url, {
            method: 'GET',
            signal: ctl.signal,
            headers: {
              Accept: 'application/json',
              Authorization: `Bearer ${token}`,
              'Editor-Version': 'vscode/1.107.0',
              'Editor-Plugin-Version': 'copilot-chat/0.35.0',
              'Copilot-Integration-Id': 'vscode-chat',
            },
          })
        } finally {
          clearTimeout(timer)
        }
      } catch {
        return { ok: false, errorCategory: 'network' }
      }
      const status = res && typeof res.status === 'number' ? res.status : 0
      if (status === 401 || status === 403) { lastCategory = 'auth'; continue }
      if (status === 429) {
        const ra = Number(res.headers && typeof res.headers.get === 'function' ? res.headers.get('retry-after') : NaN)
        return { ok: false, errorCategory: 'rate-limit', ...(Number.isFinite(ra) && ra > 0 ? { retryAfterMs: ra * 1000 } : {}) }
      }
      if (status !== 200) return { ok: false, errorCategory: `http-${status}` }
      let body
      try { body = await res.json() } catch { return { ok: false, errorCategory: 'bad-json' } }
      const allowance = normalizeCopilotAllowance(body, ctx.now)
      if (!allowance) return { ok: false, errorCategory: 'bad-shape' }
      return { ok: true, allowance }
    }
    return { ok: false, errorCategory: lastCategory }
  },
  hints: (failure) => ({ windowHint: windowHintFromError(failure), retryAfterMs: retryAfterOf(failure) }),
})

/**
 * Generic fallback: no status endpoint, no network. A Retry-After hint (kept on
 * the bucket) schedules the first canary; otherwise exponential backoff.
 * Unknown never means available: only a successful canary clears the block.
 */
export const genericAdapter = Object.freeze({
  id: 'generic',
  canaryOnly: true,
  matches: () => true,
  poll: async (ctx) => {
    const hint = ctx && ctx.bucket && ctx.bucket.hints ? ctx.bucket.hints.retryAfterMs : null
    return {
      ok: false,
      errorCategory: 'no-status-endpoint',
      ...(typeof hint === 'number' && hint > 0 ? { retryAfterMs: hint } : {}),
    }
  },
  hints: (failure) => ({ windowHint: windowHintFromError(failure), retryAfterMs: retryAfterOf(failure) }),
})

const REGISTRY = [bergetAdapter, copilotAdapter, genericAdapter]

/** First adapter claiming the provider; the generic adapter always matches last. */
export function adapterFor(provider) {
  const p = typeof provider === 'string' ? provider : ''
  return REGISTRY.find((a) => a.matches(p)) ?? genericAdapter
}
