---
description: WI-122 subtasks 5-6 — the written design for first-class bosun visibility (UI) and the one canonical tool naming scheme (consolidation). Plan over half-finished invasive work.
---

# Bosun visibility + naming consolidation — design plan

Scope note: this is the subtask-6 deliverable (and the display half of the
task-binding subtask). The lifecycle machinery it visualises is already
shipped in `@hive/dsh-evolution` (registry, hats, labels, archive status);
nothing here blocks on it — each section names its lever, its blast radius
and what NOT to touch.

## 1. What the operator sees today (verified, 2026-12-05)

- **Board tab session-open dock**: the WI-083 overlay renders a session's
  `hive-state` payload — awaken row, dispatch history (`child dispatched as
  <capability> — "<label>"`), dream rows, goal. The dispatched-child rows
  are **historical events, not live roster rows**, and they know nothing
  about lifecycle or hats.
- **`hive_children`**: now carries WI-id, worn hats and `active · ARCHIVED`
  per row (this build), but it is a model-facing tool, not a screen.
- **The dsh session sidebar** shows bare `agent-N` child sessions with our
  composed label as their title — the address·task·hats tail is visible but
  is text, not structure.

## 2. Lever A (small, no new surfaces): extend the hive-state route

`@hive/dsh-board`'s `/api/hive-state/session` (aliased `lib/hive-state.ts`)
already walks the same ledgers the close advisory reads. Add a read-only
`children` section assembled from **the child registry + the hat wardrobe**:

- fold ledger rows under the session's OWN id and its group (childId ==
  session id by construction), carrying `wi`, `hats` (id@rev + ingested
  rev), `state` (active/archived + archivedAt), `label`.
- the board-tab dock renders three more rows per child: task binding,
  worn-hat chips (with live drift: hat rev > ingested rev ⇒ warn chip), and
  lifecycle badge. Click decrypts nothing new — `hive_hat_read` is the drill.

Blast radius: one read-only overlay lib + client render. No write path, no
auth change (same class as the WI-083 dock; board-tab contract §5a
precedent). This alone delivers "operator can see every live bosun as the
WI-NNN worker with its current hats without asking the Helmsman" ON THE
BOARD TAB, the surface the operator actually keeps open.

**Not tonight** because it is the invasive part: any change to the dsh
session sidebar itself. That surface belongs to the harness app
(`@deepseek-ai/dsh-web*`), not this repo; our honest levers there are (a)
the label text (already improved — address · label · WI · hats), and (b) a
future harness-side feature to title subagent rows from their durable label.
Record that boundary explicitly so "UI work" stays findable in the right
repo. The agent-team roster projection (WI-098's port-list) is the prior art
to read when that boundary is attacked properly.

## 3. Lever B (the roster cleanliness): archive as a visible state

Once Lever A lands, archived bosuns appear with an `ARCHIVED` badge and
their resumable session id, instead of disappearing: "off the default
roster, still on the record". Pair it with a tiny board-tab affordance: the
item drawer already lists sessions via `session-item`; add a
"this item's bosuns" block from the same registry read, wi-matched.
`
## 4. Naming consolidation (one canonical scheme)

Current state: 46 dual-name pairs (36 global + 10 summoned), all riding the
SAME definition through `registerWithHelmAlias`; the census lives in
`HELM_TOOL_ALIASES` and is pinned by `test/tool-gate-sync.test.mjs`. The
canonical spelling is `helm_*` (the `hive_*` alias notes read "legacy …
until the P5 alias retirement").

The scheme, now complete with this build's additions:

| Domain word | Family | Canonical pattern |
|---|---|---|
| chart | board | `helm_chart_<verb>` |
| comms | hivemind | `helm_comms_<verb>` |
| crew | dispatch plane | `helm_crew_<verb>` |
| hat | role dossiers | `helm_hat_<verb>` |
| dream | dream archive | `helm_dream_<verb>` |
| note | painpoints | `helm_note_<verb>` / `helm_painpoints_<verb>` |
| bare | lifecycle summons + doctrine | `helm_<verb>` (tick, spawn, dissolve, evolve, evolve_apply, awaken_spawn, doctrine) |

Reserved exceptions (do not regress): the six top-level orchestration tools
own bare `helm_<verb>` (`helm_dispatch`, `helm_status`, `helm_prompt`,
`helm_collect`, `helm_resume`, `helm_cancel`); `hive_status` therefore
aliased to `helm_crew_status` (the DEVIATION the census test pins), never
`helm_status`.

Retirement path (three moves, all already cheap because every alias is a
spread of one definition):

1. **Freeze** (in force): no new dual names without a census row + sync
   test; the domain-word table above is the reviewer's checklist.
2. **Telemetry**: `hive-usage.jsonl` already carries `kind:"dispatch"`
   records keyed by address, not tool names — extend the usage log with a
   per-tool `tool:` field (one append in the tools' execute wrapper) and
   ship one quiet release to learn which spelling the models actually call.
   **IMPLEMENTED 2026-12-06 (WI-123 Phase 5):** every census-wired tool now
   appends `{ kind: "tool", tool: <invoked spelling> }` (from `exec.name`)
   fire-and-forget — evolution via its `UsageLog` inside
   `registerWithHelmAlias`, board/tools/hivemind/painpoints via their
   per-package registration seams. The descriptions also moved to the
   canonical-primary wording on BOTH sides of each pair (canonical note on
   the helm_* twin, legacy compat-alias note on the hive_* def), and the
   census/sync tests were repinned (dormant-open-surface's `slice(0,40)`
   parse had silently stopped guarding past 40 pairs). What remains is the
   quiet release + the retire step itself.
3. **Retire**: flip `HELM_TOOL_ALIASES` to keep ONLY the canonical
   registration (delete the twin arm in `registerWithHelmAlias` callers per
   package), keep descriptions naming the retired spelling for one release,
   and drop the sync test's legacy assertions with the same commit. The
   models' tool texts self-heal on the next profile mount; no migration.

Open question for the operator (not a blocker): retirement timing — the
dual surface costs ~a few hundred tokens per turn; the cheapest honest date
is "after one telemetry release shows the legacy spelling below noise".

## 5. What I deliberately did not do tonight

- No board-package code changes (the advisory hook lives in evolution's
  close verdict; hoisting it into the transitions lib for the dream-close
  path stays a follow-up — see HATS.md "Known limits").
- No harness-side UI change (out of this repo; see Lever A's boundary).
- No alias retirement without telemetry (see the open question).
