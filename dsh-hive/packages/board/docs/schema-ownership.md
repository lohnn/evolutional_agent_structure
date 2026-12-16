# Board ownership model — SCHEMA §3 invariants 1/5, WI-123 Phase 3 update

Status: **supersedes the invariant text of the retired
`docs/board-viewer/SCHEMA.md` v1.0** (deleted 2026-11-27 with the OpenCode-era
teardown). This file is the canon for WHO may own a work item on the
hive-board and how ownership moves. Storage layout, the column↔status map,
`subtasks`, and the transition formats remain exactly as the retired v1.0
defined them — nothing about the FILE format changed here; only the identity
rules for `owner_session`.

---

## §3 invariants — the ownership half (updated 2026-12-06, WI-123 Phase 3)

**Invariant 1 — `status: in_progress` ⟺ `owner_session != null`, and that
session is a top-level ownership-eligible session:**

- a **HIVE-awakened top-level coordinator** (the /awaken-ledger lane,
  unchanged), **or**
- a **top-level HELM role preset session composed as `bosun` or `hands`**
  (session header `agentPreset`; no /awaken needed — role compositions are
  governed by the HELM role presets, not the HIVE dormant world, and /awaken
  refuses them). Delegated sessions (`delegationDepth > 0`) are refused in
  every lane — depth is checked BEFORE role.

> **The Helmsman preset NEVER owns.** Operator ruling (WI-123): "Helmsman
> manages work items; assign a bosun as owner." A call to
> `hive_board_bind` from a helmsman-preset session is refused with that
> ruling verbatim (role lane takes precedence over a stale awaken-ledger
> entry). The Helmsman's routing power is `hive_board_assign` — it stamps a
> named peer session onto the item instead of owning it.

**Invariant 5 — 1:1 session⟷item, at bind or assign.** Each of the two
stamp paths enforces the full invariant set through the locked store
(`bindSession`): the item must be un-owned (`ITEM_OWNED`), the target session
must not own another item (`SESSION_OWNS_OTHER`), and the target session must
not be tombstoned in `released_sessions[]` (`SESSION_RELEASED`). Any session
may be put on an item in exactly two ways:

| Path | Tool | Caller | Target |
|---|---|---|---|
| self-bind | `hive_board_bind` (`helm_chart_bind`) | the owner, from its own top-level session | resolved from the runtime |
| bind-on-behalf | `hive_board_assign` (`helm_chart_assign`) | any top-level dispatcher (the Helmsman at spawn time; a bosun handing to a successor) | a NAMED session id — `session-<uuid>` or bare registry shorthand, normalized to the full spelling |

Both stamp `owner_session` + `group_id` **together**, move the item to
`in_progress`, stamp `spec_hash`, and append one transition. The audit
distinction: the assign transition's `session` field carries the TARGET (owner
evidence for the session⟷item join) and its `by` field carries the ACTOR
(`hive_board_assign:<caller agent id>`) — `hive_board_bind`'s entries carry
`by: hive_board_bind`.

**Dormant floor (unchanged by this update).** The board's dormant-open
surface stays the discovery/authoring half only (list / search / read /
create / respec / retitle / tag). `hive_board_bind` and `hive_board_assign`
remain masked for un-awakened sessions: ownership moves never join the
dormant floor (SNG-038 discipline — identity is stamped by the runtime, and
the claim surface should not exist for a session that never woke). The
awaken-ledger lane and the role-preset lane both live BEHIND the dormant gate
of the calling session's composition.

### Retired text (for traceability)

The superseded v1.0 invariant 1 read: "`status: in_progress` ⟺
`owner_session != null` **and** that session is a HIVE (awakened), top-level
coordinator session (`parentID` absent). The board must never show In
Progress without a resolvable owner in the session map, and never shows
non-HIVE sessions at all." The PHASE-3 delta is exactly the second owner
class: a top-level HELM role preset (`bosun`/`hands`) with the awaken-ledger
check replaced by preset identity — recorded on the session header, verified
by the board's pure `lib/role-ownership.ts` (census-locked to
`@hive/dsh-helm/src/roles.ts`). The Helmsman exclusion is new: v1.0 never
needed it because role presets refuse /awaken outright.
