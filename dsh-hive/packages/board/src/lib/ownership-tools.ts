/**
 * ownership-tools.ts — WI-123 Phase 3: the OWNERSHIP surface of the board,
 * as a lib module. Contains (a) the Phase-3 form of `hive_board_bind` — the
 * D5 gate with the role-preset lane (top-level bosun/hands bind WITHOUT
 * /awaken; the Helmsman preset is manage-only and refused verbatim) — and
 * (b) `hive_board_assign`, the dispatcher's bind-on-behalf stamp.
 *
 * WHY A LIB MODULE: board/src/index.ts is a high-traffic seam (the P5 naming
 * wave and the peer-registry wave both edit it in parallel lanes); housing
 * the ownership tools here keeps the index-side collision surface down to
 * the factory import + two registrations. The tools' CONTRACTS are unchanged
 * by the move — execute closures, schemas, and messages are pinned by
 * test/phase3-ownership.test.mjs and test/board-tools.test.mjs.
 *
 * deps threading: the module stays framework-light — it takes the caller
 * identity resolver and logger as injected deps so the preset/depth read
 * logic stays in exactly ONE place (index.ts resolveCaller), and it keeps
 * its own 4-line TEXT_OUT/reqStr copies rather than coupling to index.ts
 * internals. Every write goes through bindSession — the locked store
 * enforces un-owned target, target 1:1, tombstones, and pristine-placeholder
 * absorption; the append-only transition is the audit trail.
 */
import { defineTool } from "@deepseek-ai/dsh-tools"
import type { ContentBlock } from "@deepseek-ai/dsh-llm"

import { bindSession } from "./board-transitions.js"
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

export function makeOwnershipTools(deps: OwnershipToolDeps): {
  bindTool: ReturnType<typeof defineTool>
  assignTool: ReturnType<typeof defineTool>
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
      'The target session id is passed explicitly (accepts "session-<uuid>" or bare "<uuid>" registry shorthand; normalized to the full session- spelling the runtime uses); the CALLING session is recorded on the item\'s append-only transition as the actor (by = hive_board_assign:<caller>). ' +
      "Same invariants as bind, enforced on the TARGET: the item must be un-owned, the target session must not own another item (session⟷item is strictly 1:1), the target must not be tombstoned in released_sessions[] — and the caller must be top-level (delegated sessions cannot stamp ownership). " +
      "Never assign the Helmsman itself: Helmsman manages work items — assign a bosun as owner.",
    parameters: {
      id: reqStr("Work item id, e.g. WI-007"),
      sessionId: reqStr('The peer session to stamp as owner — "session-<uuid>" or bare "<uuid>" registry shorthand.'),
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

  return { bindTool, assignTool }
}
