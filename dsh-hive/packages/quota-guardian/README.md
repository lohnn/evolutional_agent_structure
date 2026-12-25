# dsh-quota-guardian

Quota-aware circuit breaker and durable resume queue for DSH automated work
(WI-135). Own-layer plugin; upstream DSH is untouched.

## What it does

When a model call fails with a quota-family error (Berget HTTP 429 /
`RATE_LIMIT` / `QUOTA`), the guardian:

1. **Observes the failure at public seams** — the `agent/request-error`
   waterfall (delegating `next()` unchanged so native retry/terminal
   semantics are preserved) and the durable `session/event` `turn/end`
   error record.
2. **Opens a per-account/provider breaker** and records which quota windows
   must clear. Daily, weekly and monthly windows are tracked independently:
   the breaker releases only when ALL known windows report room.
3. **Enqueues a durable pointer** `{sessionId, workRef?}` for the affected
   session — never a duplicated prompt, never a replacement agent, never
   credentials or prompt bodies.
4. **Polls quota status** against Berget's seat-budget endpoint
   (`GET /v1/seats/budgets` — token-free status read, no model call, no
   refresh writing) on an adaptive cadence:
   - 5 minutes while work waits (fresh block),
   - exponential backoff with ±25 % jitter toward 15–30 minutes for long
     blocks (cap 30 min),
   - an immediate check at a predicted reset (`resetInSeconds`,
     `Retry-After`),
   - manual **Check now**.
   An operator's early manual reset shows up as a drop in `usedPercent` and
   clears the window on the next poll.
5. **Recovers through a single-flight canary**: one session first, verify
   every window allows it, then gradual one-per-tick release. Each queued
   session is resumed **exactly once** (done keys are sticky; cross-process
   claims are taken under a file lock; duplicate failure events are
   idempotent). Live sessions receive a `followup()`; cold sessions are
   resumed via `ctx.agents.resume()` and then receive the followup.
6. **Persists across restarts** (`~/.dsh/quota-guardian.json`, atomic
   rename, merge-on-write with a cross-process lock) and rehydrates the
   breaker + queue on boot.

Board, timeline, mail, manual control and non-affected providers stay
usable: the breaker only gates the queued automatic resumes this plugin
owns. Non-quota errors (5xx, timeouts, transport, invalid request, auth)
are ignored.

## Surfaces

- `GET /api/quota-guardian/status` — sanitized: blocked windows (with
  `usedPercent` and `resetAt`), queued count, last/next check, last error
  category, poll health. No tokens, no prompt text, no headers.
- `POST /api/quota-guardian/check` — manual **Check now**: forces a status
  poll and a release attempt.
- In-process service `ctx.get('quotaGuardian')` — `status()`, `checkNow()`,
  `recordFailure()`, `enqueue()` for tests and ops.

## Configuration

None. The state path can be overridden with `DSH_QUOTA_GUARDIAN_STATE`;
the status endpoint follows `BERGET_API_URL` (default
`https://api.berget.ai`). Credential reads use the existing `BERGET_API_KEY`
credential seam or `~/.dsh/berget-credentials.json` — **read-only**: this
plugin never refreshes, rotates or writes Berget credentials (dsh-berget-refresh
remains the single writer).

## Coverage and limits

- Failure observation covers the DSH agent loop (`agent/request-error` +
  `turn/end`). A direct `ctx.llm.stream()` caller outside the loop is not
  intercepted — that would need an upstream adapter seam.
- The status poll uses the deployed, undocumented `/v1/seats/budgets`
  endpoint. If Berget changes or removes it, the poll fails closed
  (`statusErrorCategory`) and the breaker stays open until a manual
  reset/check succeeds.
- Resume relies on the public `ctx.agents` API (`get`, `resume`) and the
  live agent `followup()`. If that API is absent, the item stays queued and
  records `resume-api-unavailable` rather than inventing a dispatch.
- No live quota-exhaustion test is run by this package (tests use a fake
  budgets server and fake DSH context).

## Tests

```
npm test   # node --test test/*.test.mjs
```

Covers classifier variants, multi-window tracking, early manual reset,
adaptive poll schedule, duplicate events, process restart, concurrent
plugin instances sharing a state file, non-quota errors, resume failure and
the sanitized status surface.
