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
   session is resumed **exactly once** per incident (cross-process claims are
   taken under a file lock). Dedupe is scoped to the INCIDENT — the failing
   request: duplicate notifications of one failure (both observers, or a late
   replay after the resume settled) fold onto the existing queue row, while a
   genuinely new quota failure for the session always re-enters as a new
   generation row (`sessionId::workRef#<n>`). Done rows stay in the queue as
   audit history. Live sessions receive a `followup()`; cold sessions are
   resumed via `ctx.agents.resume()` and then receive the followup.
6. **Persists across restarts** (`~/.dsh/quota-guardian.json`, atomic
   rename, merge-on-write with a cross-process lock) and rehydrates the
   breaker + queue on boot.

Board, timeline, mail, manual control and non-affected providers stay
usable: the breaker only gates the queued automatic resumes this plugin
owns. Non-quota errors (5xx, timeouts, transport, invalid request, auth)
are ignored.

## Refinements (WI-135 acceptance)

- **Pre-flight gate (`tools/pre-execute`)**: while the breaker is open,
  automated dispatch/capability/scheduler calls (`helm_dispatch`, subagent
  spawn/fork, `schedule_run`) are queued as work pointers and denied with a
  `queued` reason — blocked work never spends a 429 per session. User
  controls, board, timeline, mail, `schedule_list|view|edit` and inspection
  tools stay live.
- **Native retry suppression**: for quota-family failures while the breaker
  is open, the `agent/request-error` handler suppresses a downstream `retry`
  (the poller owns recovery), so the default five-retry budget cannot hammer
  Berget. Non-quota retry behaviour (SERVER/TIMEOUT/TRANSPORT, …) is
  untouched. This works on the waterfall return channel because a provider's
  `retryPolicy` is captured/frozen at registration and cannot be mutated per
  failure without an upstream seam.
- **Single-leader polling**: one account lease (2 min, renewed per poll, in
  the shared state file under the state lock) means only one process across
  web/hive/headless polls; non-leaders never hit `/v1/seats/budgets`. Queue
  and resume stay local to each owning process.
- **Budgets adapter isolation**: `/v1/seats/budgets` is undocumented and
  version-fragile — the adapter feature-detects the shape, tolerates 404 and
  schema drift, fails conservative (`not-found` / `bad-payload` /
  `auth` / `network`), and never treats an unknown/missing percent as
  quota-available. Percentages at 99.5+ count as full (display rounding
  around 100). Per-model constraints (`modelConstraints`) clear only when
  that model reports below the ceiling in every observed window. A daily
  reset alone never releases a still-blocked week/month.
- **Canary**: the first existing queued session (never a new agent). The
  continuation instructs the session to inspect saved state and avoid
  repeating completed side effects. A quota-classified canary failure
  re-blocks and backs off; other failures use normal failure handling (stay
  queued, failed after 3).
- **Queue metadata**: entries carry `sessionId`, `turn`, `step`, `workRef`,
  `idempotencyKey`, `model`, `provider`, `errorCategory` — no prompt payload.
  `/api/quota-guardian/check` is POST-only with a same-origin fence (the
  status route is a plain sanitized GET).

## Polling table

| when | wait | note |
|---|---|---|
| breaker idle | no polling | timer cleared; checks only on failure, Check now, or reset pull-in |
| first block | 5 min | level 0; catches an early manual reset |
| still blocked | 5 min × 1.7ⁿ, cap 20 min, ±25 % jitter | band tops at 30 min |
| backend hints a longer wait | up to 2× level delay (max 30 min) | long-window backoff |
| predicted reset inside the next delay | reset + 2 s (floor 5 s) | from resetInSeconds / Retry-After / rate-limit reset |
| poll failure | next level + Retry-After (60 s–30 min) | unknown is never available |
| manual Check now | immediate | single-flight shared with the timer |
| cross-process | one leader per account | 2 min lease; non-leaders never poll |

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

## Enabling on the live machine (web profile, link install)

`dsh-hive/scripts/enable-quota-guardian.mjs` wires this package into the DSH
**web** profile idempotently (dry-run by default; scope is ONLY the profile's
`dsh-quota-guardian` dependency, its `dsh.profile.bundles` entry, and the
`node_modules/dsh-quota-guardian` symlink). It never touches credentials,
model catalogs, other dependencies/bundles, or other profiles.

Run from `dsh-hive/`:

```
# 1. preview (writes nothing)
node scripts/enable-quota-guardian.mjs --dsh-home /root/.dsh

# 2. apply (creates a timestamped backup of package.json, atomic write, symlink)
node scripts/enable-quota-guardian.mjs --dsh-home /root/.dsh --apply

# 3. verify the enabled state (exit 0 = enabled, link resolves)
node scripts/enable-quota-guardian.mjs --dsh-home /root/.dsh --check
```

After `--apply`, restart `dsh-web` (operator-approved; it reloads the profile
and plugin). Then check the live surfaces:

```
curl -s http://127.0.0.1:4501/api/quota-guardian/status | head -c 600
curl -s -X POST -H 'origin: http://127.0.0.1:4501' http://127.0.0.1:4501/api/quota-guardian/check | head -c 600
```

The status route is a sanitized GET (blocked windows, queued count,
last/next check, error category — no tokens or prompt text). The check route
is POST-only and same-origin fenced.

### Rollback

```
# remove the symlink
rm /root/.dsh/profiles/web/node_modules/dsh-quota-guardian
# restore the pre-enable package.json from its timestamped backup
cp /root/.dsh/profiles/web/package.json.bak-<ISO-ts> /root/.dsh/profiles/web/package.json
# then restart dsh-web (operator-approved)
```

The backup file name is printed by `--apply` (e.g.
`package.json.bak-2026-12-27T-...`); pick the newest one under
`/root/.dsh/profiles/web/`.

`--check` exits 1 before enablement and 0 once enabled; it also fails if the
symlink stops resolving (drift detection). Malformed `package.json`, a
conflicting existing `dsh-quota-guardian` dependency value, a non-symlink
`node_modules/dsh-quota-guardian`, or a link to a different directory are all
refused without writes.

**Scope note**: this is a live-machine LINK enablement only. Other machines
are NOT covered — they need a kit tarball (`pnpm rebake`), which stays
deferred until live verification.

## Per-bucket state

Quota state is held per **bucket**, keyed `provider[/account]` (`berget`,
`github-copilot`, `acme/team-a`). Each bucket has its own windows, model
constraints, blocked flag and poll schedule; a durable queue row records its
bucket. A block gates only work routed to that bucket:

- dispatch/spawn tools resolve the target route (`model`, `coordinators[].model`,
  else the calling session's provider);
- send/prompt/resume/peer-message tools use the target session's last known
  provider, else the caller's;
- mail (`*_signal`) is gated only for a session recipient, never for a
  capability name;
- coordination tools (status, collect, children, listen, board) are never gated.

Failures are charged to the provider/account of the failing request
(`payload.provider`, optional `payload.account`: a seat id or operator alias —
never a token hash). A provider with no adapter uses the generic adapter: no
status endpoint, Retry-After hint plus exponential backoff, and a single
canary resume as the only way to clear. `adapters.js` holds the Berget adapter
(wraps `budgets.js`), the generic adapter and a Copilot stub
(`not-implemented`). Older single-breaker state files migrate into bucket
`berget`; `GET /api/quota-guardian/status` keeps its top-level fields for
`berget` and adds `buckets`.

## Copilot personal allowance and operator override

### Pause policy

The `github-copilot` bucket reads `GET https://api.github.com/copilot_internal/user`
(`quota_snapshots.premium_interactions`, `quota_reset_date_utc`) with the GitHub
OAuth token from the DSH credential record `llm-pi-ai/github-copilot` (read-only:
never refreshed, written, logged or stored). The personal allowance is whatever
`entitlement` the endpoint reports (an admin can change it), not a constant.

When `remaining <= reserve` (`reserve = max(0, reserveFraction * entitlement)`,
default fraction `0.01`), the bucket is **paused** with reason `allowance-spent`.
A counted `overage_count > 0` is a pause signal only when `remaining` is absent
from the response; when `remaining` is present it is authoritative, so an
overage with headroom left does not pause (and lifts a pause through the normal
canary release). The gated tool families (spawns,
dispatches, resumes, scheduled runs) are queued as work pointers, exactly like a
block. Paused is distinct from **blocked** (a real 429): a 429 keeps its
Retry-After + canary recovery and is never lifted by an override. Manual operator
chats are not gated.

The endpoint is polled every 5 min while the bucket is paused or has queued work
and every 15 min when idle (leader process only). A raised entitlement or a reset
(`remaining > reserve` again) unpauses the bucket and releases the queue through
the normal path: one canary, then gradual, each session once.

If the endpoint cannot be read (no token, 401, network, unrecognized shape) the
status says `allowance-unknown` and no headroom is claimed. A read failure is
transient by default: no new pause is created, and a bucket that was paused stays
paused (`allowance-spent`). The guardian records `firstUnreadableAt`, the time of
the first failed poll since the last good read, in the bucket's allowance record
(persisted, so it survives a restart). If the allowance has been unreadable
continuously for **more than 30 minutes** the bucket pauses with reason
`allowance-unknown`, distinct from `allowance-spent`. Status shows the pause
reason as `allowanceReason` and the start of the unreadable run as
`unreadableSinceMs` (epoch ms, or `null` when readable). The first successful
read resets the run: the pause releases as soon as `remaining > reserve`, and
stays on `allowance-spent` while the allowance is still spent. An operator grant
passes an `allowance-unknown` pause the same way it passes `allowance-spent`.

Policy file (operator-owned, optional; absent or invalid means defaults, no env):
`~/.dsh/quota-guardian-policy.json` -> `{"version":1,"copilot":{"reserveFraction":0.01}}`.

### Operator override

A grant lets a paused bucket (`allowance-spent` or `allowance-unknown`) through the gate while active.
Stored in `~/.dsh/quota-guardian-override.json` (0600, versioned, atomic writes):
`{id, bucket, scope, grantedAt, expiresAt}` with scope `{kind:'hours',hours}`,
`{kind:'until-reset'}` or `{kind:'session',sessionId}`. Maximum 24 h; `until-reset`
is `min(reset, 24h)`. Expiry is evaluated at every gate and status call; expired
grants are pruned. Every grant, revoke and expiry appends a line (ids, bucket,
scope kind, timestamps; no secrets or prompt text) to
`~/.dsh/quota-guardian-audit.jsonl` (0600). Status lists active grants per bucket.

**Grants come from the web UI or the CLI.** Operator decision: there is no lock on
granting. The "Quota guardian" tab (beside the Copilot tab of the usage panel,
shipped as `client.js`) grants and revokes over the same-origin route below. The
CLI `dsh-hive/scripts/quota-override.mjs` (plain node, no dependencies) stays as
an alternative. Both use this module's store, so validation, the 24 h cap, atomic
0600 writes, the cross-process lock and the audit line are the same code:

```
node dsh-hive/scripts/quota-override.mjs grant --bucket github-copilot --hours 2
node dsh-hive/scripts/quota-override.mjs grant --bucket github-copilot --until-reset
node dsh-hive/scripts/quota-override.mjs grant --bucket github-copilot --session <id>
node dsh-hive/scripts/quota-override.mjs revoke --id <grant-id>   # or --all
node dsh-hive/scripts/quota-override.mjs show
```

- `--hours N` accepts `0 < N <= 24`. `--until-reset` reads the bucket's last
  known allowance reset from the guardian state file (`~/.dsh/quota-guardian.json`)
  and is refused when that reset is unknown or already past; it is capped at 24 h.
- `--session <id>` lifts the pause for that session only; without it a grant is
  bucket-wide.
- Exit codes: 0 done, 1 refused, 2 usage error. Nothing secret is read or printed.
- Seams for tests and unusual layouts: `DSH_QUOTA_GUARDIAN_OVERRIDE`,
  `DSH_QUOTA_GUARDIAN_AUDIT`, `DSH_QUOTA_GUARDIAN_STATE`.

**HTTP route.** `/api/quota-guardian/override`:

- `GET`: sanitized active grants (id, bucket, scope, timestamps).
- `POST` body `{bucket, scope}` with scope `{kind:'hours',hours}`,
  `{kind:'until-reset'}` or `{kind:'session',sessionId}`: creates a grant (24 h cap,
  audit line). Returns `{ok:true, grant}`; a bad bucket or scope is 400.
- `DELETE ?id=`: revoke one grant.
- `POST` and `DELETE` require a browser `Origin` equal to `Host`; a missing or
  foreign `Origin` is rejected 403. Other methods return 405.

**What controls this.** Granting is deliberately not locked away from agents: an
agent that holds a browser cookie or has shell access as the operator user could
still grant (HTTP, the CLI, or writing the file). The control is that every grant,
revoke and expiry is audited, active grants are visible in status and in the tab,
and every grant is capped at 24 h. The agent-facing deny message says only that
automated work is paused by quota and the operator decides; it does not mention
grants, the route or the CLI.

A grant takes effect at the next gate call (the file is re-read on every gate
call). A queued session is released on the guardian's next release tick, which
runs about once a minute while work is queued behind a paused bucket.

**The same-origin check is a convenience fence, not a security boundary.** See
"What controls this" above: audit and status visibility are the control.
