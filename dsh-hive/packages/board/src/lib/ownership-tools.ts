/**
 * ownership-tools.ts — WI-123 Phase 3: the OWNERSHIP surface of the board,
 * as a lib module. Contains (a) the Phase-3 form of `hive_board_bind` — the
 * D5 gate with the role-preset lane (top-level bosun/hands bind WITHOUT
 * /awaken; the Helmsman preset is manage-only and refused verbatim) — and
 * (b) `hive_board_assign`, the dispatcher's bind-on-behalf stamp — and
 * (c) `hive_board_close` (WI-124), the owner-only DONE transition.
 *
 * WHY A LIB MODULE: board/src/index.ts is a high-traffic seam (the P5 naming
 * wave and the peer-registry wave both edit it in parallel lanes); housing
 * the ownership tools here keeps the index-side collision surface down to
 * the factory import + two registrations. The tools' CONTRACTS are unchanged
 * by the move — execute closures, schemas, and messages are pinned by
 * test/phase3-ownership.test.mjs and test/board-tools.test.mjs.
 *
 * THE CLOSE VERB (WI-124 — the done-gate deadlock fix): /board-close is a
 * model-invisible user command gated by evolution's requireAwake, which
 * refuses every role-composed session — while the store's owner gate refuses
 * every OTHER session. In the peer topology neither end of the ownership
 * pair could close a bosun-owned item. The census tool breaks the deadlock
 * WITHOUT widening the gate:
 *   - a top-level bosun/hands preset session closes its OWN item (the
 *     Phase-3 model: owners close their own work);
 *   - an awakened top-level non-role session (the operator lane's model
 *     surface) closes its own or an UN-OWNED item — exactly closeItem's
 *     Phase-3 lane — and never another session's;
 *   - the Helmsman preset is manage-only and refused verbatim
 *     (HELM_MANAGE_ONLY_REFUSAL — closing is not managing; the operator lane
 *     stays the fallback for un-owned items);
 *   - delegated children (depth>0) and un-awakened callers are refused as
 *     with bind (lineage / awaken gate);
 *   - the close receipt + the WI-122 handover advisory are composed by the
 *     SAME checker lib/handover.ts (hoisted here in WI-124) that the
 *     /board-close verdict appends — and the advisory only advises
 *     (advisory-with-log, never a gate).
 *
 * deps threading: the module stays framework-light — it takes the caller
 * identity resolver and logger as injected deps so the preset/depth read
 * logic stays in exactly ONE place (index.ts resolveCaller), and it keeps
 * its own 4-line TEXT_OUT/reqStr copies rather than coupling to index.ts
 * internals. Every write goes through bindSession/closeItem — the locked
 * store enforces the state rules; the append-only transition is the audit
 * trail.
 */
import { defineTool } from "@deepseek-ai/dsh-tools"
import type { ContentBlock } from "@deepseek-ai/dsh-llm"

import { bindSession } from "./board-transitions.js"
import { closeItem } from "./board-commands.js"
import { findItemByOwner, readItem } from "./board-store.js"
import { normaliseItemId } from "./board-read.js"
import { formatHandoverAdvisory, handoverChecklist } from "./handover.js"
import { isSessionAwakened } from "./sessions-read.js"
import { ownershipEligibility, normalizeAssignSessionId, HELM_MANAGE_ONLY_REFUSAL } from "./role-ownership.js"

export interface OwnershipToolDeps {
  /** Workspace root (the dir containing `.helm/`) — board reads/writes. */
  directory: string
  /** The index-side caller-identity resolver (exact single source). */
  resolveCaller(exec: { agent?: unknown }): {
    caller: string | null
    sessionID: string
    depth: number | undefined
    callerPreset: string | undefined
  }
  log(level: "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>): void
}

const TEXT_OUT = {
  schema: { type: "string" },
  render: (_args: unknown, value: string): ContentBlock[] => [{ type: "text", text: value }],
} as const

const reqStr = (description: string) => ({ type: "string", required: true, description } as const)
const str = (description: string) => ({ type: "string", description } as const)

export function makeOwnershipTools(deps: OwnershipToolDeps): {
  bindTool: ReturnType<typeof defineTool>
  assignTool: ReturnType<typeof defineTool>
  closeTool: ReturnType<typeof defineTool>
} {
  const { directory, resolveCaller, log } = deps
  // ── hive_board_bind — the Phase-3 D5 gate ─────────────────────────────────
  const bindTool = defineTool({
    name: "hive_board_bind",
    description:
      "Bind the CURRENT session to a hive-board work item (.helm/board/WI-*.md): stamps this session as owner_session (+ group_id), moves the item to in_progress, appends the transition. " +
      "Session identity is resolved from the runtime — you do NOT pass a session id. " +
      "Enforced: the item must be un-owned, this session must not own another item (session⟷item is strictly 1:1), this session must be a top-level ownership-eligible session — a HIVE-awakened top-level coordinator, or a top-level HELM bosun/hands role preset (no /awaken needed) — while the Helmsman preset is manage-only and must put a bosun on the item with hive_board_assign instead, and this session must not be tombstoned in the item's released_sessions[].",
    parameters: {
      id: reqStr("Work item id, e.g. WI-007"),
    },
    output: TEXT_OUT,
    async execute(args, exec) {
      const { sessionID, depth, callerPreset } = resolveCaller(exec)
      // ── the D5 gate, Phase 3 form (WI-123): only a top-level
      // ownership-eligible session may own ────────────────────────────────────
      // (a) delegated children (delegationDepth > 0) may not own items —
      // the dsh analogue of the original capability refusal; the citation
      // travels in the text so a worker reading the refusal understands
      // it is a ROLE boundary, not a broken tool.
      if (depth !== undefined && depth > 0) {
        return (
          `Refused: delegated sessions (depth ${depth}) cannot own work items — only top-level sessions do (an awakened coordinator, or a top-level HELM bosun role preset per the Phase-3 ownership model). ` +
          `(The original plugin refused capability sessions for the same reason: capability sessions cannot own work items.) ` +
          `File or update items with helm_chart_create / helm_chart_respec / helm_chart_tag instead — ownership belongs to your coordinator.`
        )
      }
      // (b) role-preset lane vs awaken lane. A top-level HELM bosun/hands
      // preset session is bind-eligible WITHOUT /awaken (WI-123 Phase 3 —
      // role compositions are governed by the HELM role presets, not the
      // HIVE dormant world, and /awaken refuses them). The Helmsman preset
      // is manage-only: the operator ruling is carried verbatim. Every other
      // preset keeps the pre-existing gate: In Progress requires an
      // awakened coordinator owner (SCHEMA §3, invariant 1 — the updated
      // text lives in docs/schema-ownership.md). The board READS the awaken
      // ledger; @hive/dsh-evolution OWNS its writes.
      const verdict = ownershipEligibility(callerPreset, isSessionAwakened(directory, sessionID))
      if (!verdict.ok) {
        if (verdict.reason === "HELM_MANAGE_ONLY") return HELM_MANAGE_ONLY_REFUSAL
        return "Refused: this session is not HIVE-awakened. Run /awaken first — In Progress requires an ownership-eligible session (SCHEMA §3, invariant 1 as updated by WI-123: an awakened top-level coordinator, or a top-level HELM bosun preset)."
      }
      const groupID = sessionID
      const result = await bindSession(directory, String((args as Record<string, unknown>).id ?? "").trim(), sessionID, groupID)
      if (!result.ok) {
        const hint =
          result.reason === "SESSION_OWNS_OTHER"
            ? " To re-point this session, true-demote the currently owned item first (board demote — it tombstones this session there), then bind again."
            : ""
        return `Refused (${result.reason}): ${result.detail}${hint}`
      }
      if (result.action === "already-bound") {
        return `${result.item.id} is already bound to this session — no-op.`
      }
      const absorbedNote =
        result.action === "bound-absorbed" && result.absorbed
          ? ` Pristine auto-registered placeholder ${result.absorbed} was absorbed (dissolved; lineage recorded on the bind transition).`
          : ""
      log("info", `[board] bind ${(args as Record<string, unknown>).id} ← ${sessionID}`, { absorbed: result.absorbed ?? null })
      const laneNote =
        verdict.via === "role-preset"
          ? ` (top-level "${verdict.preset}" role preset — bind-eligible without /awaken, WI-123 Phase 3)`
          : ""
      return `Bound ${result.item.id} ("${result.item.title}") to this session (${sessionID})${laneNote}. Status: in_progress; owner_session + group_id stamped together; spec_hash stamped; transition appended.${absorbedNote}`
    },
  })

  // ── hive_board_assign (WI-123 Phase 3: bind-on-behalf) ────────────────────
  // The dispatcher's ownership stamp. Under the agreed model the Helmsman
  // NEVER owns an item, but it owns the ROUTING — assign stamps a named
  // peer session (normally the bosun just spawned) onto the item at spawn
  // time, so ownership lands the moment a task leaves the Helmsman rather
  // than whenever the peer gets around to binding itself. The target is
  // passed EXPLICITLY (plain sessionId — deliberately NOT keyed to the
  // Phase-1 peer registry, so this tool ships independently of the spawn
  // rework; the registry's `wi` binding can call it after). Every write
  // goes through bindSession — the locked store enforces un-owned target,
  // target 1:1, tombstones, pristine-placeholder absorption — and the
  // append-only transition records BOTH parties: `session` carries the
  // target (owner evidence for the session⟷item join), `by` carries the
  // actor label (hive_board_assign:<caller id>), exactly like create's
  // by-label. The caller gate mirrors bind's lineage rule: depth>0 callers
  // cannot stamp ownership — assign is a coordinator power. The tool
  // deliberately does NOT vet the target's preset: the board is a locked
  // store, not a session oracle, and the peer registry belongs to Phase 1
  // — the Helmsman's own discipline ("assign a bosun as owner") plus the
  // spawn-side wiring keep the target right.
  const assignTool = defineTool({
    name: "hive_board_assign",
    description:
      "Stamp a NAMED peer session as the owner of a work item — bind-on-behalf for the dispatcher/Helmsman (put the bosun you just spawned on its item at spawn time). " +
      'The target session id is passed explicitly (accepts "session-<uuid>", "peer-<uuid>", or registry shorthand "<uuid>" / "peer/<uuid>"; peer ids keep their runtime spelling, bare ids gain session-); the CALLING session is recorded on the item\'s append-only transition as the actor (by = hive_board_assign:<caller>). ' +
      "Same invariants as bind, enforced on the TARGET: the item must be un-owned, the target session must not own another item (session⟷item is strictly 1:1), the target must not be tombstoned in released_sessions[] — and the caller must be top-level (delegated sessions cannot stamp ownership). " +
      "Never assign the Helmsman itself: Helmsman manages work items — assign a bosun as owner.",
    parameters: {
      id: reqStr("Work item id, e.g. WI-007"),
      sessionId: reqStr('The peer session to stamp as owner — "session-<uuid>", "peer-<uuid>", or "<uuid>" / "peer/<uuid>" registry shorthand.'),
    },
    output: TEXT_OUT,
    async execute(args, exec) {
      const { sessionID, depth, caller } = resolveCaller(exec)
      if (depth !== undefined && depth > 0) {
        return (
          `Refused: delegated sessions (depth ${depth}) cannot stamp ownership — assign is a top-level coordinator (dispatcher) power (WI-123 Phase 3). ` +
          `Ask your coordinator to run hive_board_assign; a delegated session works the item only after ownership lands.`
        )
      }
      const target = normalizeAssignSessionId(String((args as Record<string, unknown>).sessionId ?? ""))
      if (!target.ok) return `Refused (BAD_SESSION_ID): ${target.detail}`
      const by = `hive_board_assign:${caller ?? sessionID}`
      const result = await bindSession(directory, String((args as Record<string, unknown>).id ?? "").trim(), target.sessionID, target.sessionID, by)
      if (!result.ok) {
        return `Refused (${result.reason}): ${result.detail}`
      }
      if (result.action === "already-bound") {
        return `${result.item.id} is already owned by ${result.item.owner_session ?? "(unknown)"} — no-op.`
      }
      const absorbedNote =
        result.action === "bound-absorbed" && result.absorbed
          ? ` The peer session's pristine auto-registered placeholder ${result.absorbed} was absorbed (dissolved; lineage recorded on the assign transition).`
          : ""
      log("info", `[board] assign ${(args as Record<string, unknown>).id} → ${target.sessionID} (actor ${sessionID})`, {
        absorbed: result.absorbed ?? null,
      })
      return (
        `Assigned ${result.item.id} ("${result.item.title}") to ${target.sessionID} — stamped on behalf of ${sessionID}. ` +
        `Status: in_progress; owner_session + group_id stamped together; spec_hash stamped; transition appended (by = ${by}, session = ${target.sessionID}).${absorbedNote}`
      )
    },
  })

  // ── hive_board_close (WI-124: the owner-only DONE transition) ─────────────
  // The census close verb. The advisory (WI-122 handover checklist) is
  // composed by the SAME lib/handover.ts checker the /board-close verdict
  // appends — the hoist (read halves of the hat store + child registry into
  // this package) is what makes one checker serve both close paths. The
  // write goes through closeItem (the WI-093 command path, inside the board
  // lock) with this tool's own audit label; the reason line rides the
  // transition note as the reviewer ack (the checklist's "not machine-
  // checkable" line points at it).
  const closeTool = defineTool({
    name: "hive_board_close",
    description:
      "Close a hive-board work item as DONE WITHOUT A DREAM (§5.4 escape hatch, badged on the item): status → done, the close reason line recorded verbatim on the transition as the reviewer ack, and the WI-122 handover advisory appended (advisory only — never a gate). " +
      "OWNER-ONLY: a role session (bosun/hands) closes its own item — once owned, an item's state belongs to its owning session (SCHEMA §2). " +
      "An awakened top-level non-role session (the operator lane's surface) may also close an UN-OWNED item; another session's item is refused in every case. " +
      "The Helmsman preset is manage-only: assign a bosun as owner, never close like one. " +
      "Omit `id` to target the item THIS session owns (the 1:1 bind). " +
      "A done item is the no-op consume: no transition is recorded.",
    parameters: {
      id: str("Work item id, e.g. WI-024 (case and zero-padding forgiving). Omit to target the item THIS session owns."),
      reason: str("The close reason line — the reviewer ack. Recorded verbatim on the appended transition entry."),
    },
    output: TEXT_OUT,
    async execute(args, exec) {
      const { sessionID, depth, callerPreset, caller } = resolveCaller(exec)
      const argsRec = args as Record<string, unknown>
      // (1) lineage boundary first (same rule bind cites; the citation
      // travels in the text so a worker reads it as a ROLE boundary).
      if (depth !== undefined && depth > 0) {
        return (
          `Refused: delegated sessions (depth ${depth}) cannot close work items — ownership-state verbs belong to top-level sessions ` +
          `(an owning HELM bosun, or an awakened coordinator per the Phase-3 ownership model). ` +
          `Route the close decision through the session that owns the item or your coordinator.`
        )
      }
      // (2) caller gate (the D5/Phase-3 math shared with bind): role lane,
      // awaken lane, and the Helmsman's manage-only refusal, verbatim.
      const verdict = ownershipEligibility(callerPreset, isSessionAwakened(directory, sessionID))
      if (!verdict.ok) {
        if (verdict.reason === "HELM_MANAGE_ONLY") return HELM_MANAGE_ONLY_REFUSAL
        return "Refused: this session is not HIVE-awakened. Run /awaken first — closing is an ownership-state transition and requires an ownership-eligible session (SCHEMA §3, invariant 1 as updated by WI-123)."
      }
      // (3) target: args.id, else the session's own 1:1 item (/board-close's
      // omit-id default, so both close paths behave identically).
      const rawId = typeof argsRec.id === "string" ? argsRec.id.trim() : ""
      let itemId: string
      if (rawId === "") {
        const ownedItem = findItemByOwner(directory, sessionID)
        if (!ownedItem) {
          return (
            "✗ refused: no id was given and this session owns no board item (the 1:1 bind is empty — nothing rides on this session). " +
            `Nothing was written. Pass id:"WI-024" once you have the target (helm_chart_list lists ids; done items need status:"all").`
          )
        }
        itemId = ownedItem.id
      } else {
        const norm = normaliseItemId(rawId) ?? rawId
        itemId = norm
      }
      // (4) fresh pre-read: shape the refusals the store would raise, but the
      // role-caller-un-owned rule is THIS verb's own (closeItem's Phase-3
      // lane lets the operator surface close un-owned items — a bosun may
      // not): owners close their own work, un-owned items belong to the
      // operator lane or an awakened coordinator.
      const item = readItem(directory, itemId)
      if (!item) {
        return (
          `✗ refused: no work item ${itemId} exists on this board. Nothing was written. ` +
          `Re-call with the corrected id (helm_chart_list lists ids; done items need status:"all").`
        )
      }
      if (item.owner_session === null && verdict.via === "role-preset") {
        return (
          `✗ refused: ${item.id} is un-owned (${item.status}) — a "${verdict.preset}" role session closes only its OWN item ` +
          `(the Phase-3 model: owners close their own work; an un-owned item's state belongs to the operator lane or an awakened coordinator). ` +
          `Nothing was written. Bind it first (hive_board_bind) if this item is yours to run.`
        )
      }
      if (item.status === "done") {
        return (
          `✓ ${item.id} ("${item.title}") is already done — nothing to close, no transition recorded.`
        )
      }
      const reason = typeof argsRec.reason === "string" && argsRec.reason.trim() !== "" ? argsRec.reason.trim() : undefined
      const by = `hive_board_close:${caller ?? sessionID}`
      const result = await closeItem(directory, item.id, {
        actingSession: sessionID,
        by,
        ...(reason !== undefined ? { note: reason } : {}),
      })
      if (!result.ok) {
        // the store's own gate (ALREADY_DONE / ITEM_OWNED on a race) — the
        // canonical refusal text, command-identical wording.
        return `✗ refused (${result.reason}): ${result.detail} — nothing was written.`
      }
      // WI-122 — the handover advisory (spec decision: advisory-with-log
      // ONLY, never a hard gate), composed by the SAME checker the
      // /board-close verdict appends (lib/handover.ts since the WI-124 hoist).
      const advisory = formatHandoverAdvisory(handoverChecklist(directory, result.item.id))
      log("info", `[board] close ${result.item.id} ← ${sessionID}`, {
        from: item.status,
        by,
        ...(reason !== undefined ? { reason } : {}),
      })
      // The receipt is the /board-close verdict's shape, verbatim where the
      // meaning is identical: same ✓ line, same reason line, same
      // ownership-unchanged pointer — the two close paths print ONE shape.
      return (
        `✓ closed ${result.item.id} ("${result.item.title}"): ${item.status} → done, badged done_without_dream (§5.4 — this completion has no dream, no artifacts, and the badge says so in the history).` +
        (reason ? ` Reason recorded on the transition: "${reason}".` : " No reason line was given.") +
        ` Transition signed by:${by}. Ownership is UNCHANGED — /board-release ${result.item.id} frees this session to bind new work.` +
        `\n\n${advisory}`
      )
    },
  })

  return { bindTool, assignTool, closeTool }
}
