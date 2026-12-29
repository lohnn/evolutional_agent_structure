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

/**
 * Copilot: STUB. Its quota signal has not been wired yet, so it reports
 * not-implemented (fail closed) and recovery falls back to the canary path.
 */
export const copilotAdapter = Object.freeze({
  id: 'github-copilot',
  canaryOnly: true,
  matches: (provider) => provider === 'github-copilot',
  poll: async () => ({ ok: false, errorCategory: 'not-implemented' }),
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
