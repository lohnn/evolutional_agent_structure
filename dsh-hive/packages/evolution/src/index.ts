/**
 * @hive/dsh-evolution — the HIVE evolution lifecycle as a dsh Service.
 *
 * Exposes `ctx.evolution`:
 *  - Energy state (`lib/energy.ts` — a VERBATIM port of the OpenCode plugin's
 *    `src/lib/energy.ts`) and the tick, fired on dsh's `agent/created` event
 *    (payload `{ agent, source: SessionStartSource, signal }` — the serial
 *    analogue of OpenCode's `session.created` hook; it fires once per agent
 *    publication: startup, resume, clear, compact). Originally wired to the
 *    invented `agent/session-start`, which no dsh runtime publishes — a live
 *    regression (the once-per-day tick sat dead for days) that the tests
 *    never caught because they emitted the phantom event themselves. Guarded
 *    now by `test/event-catalog-guard.test.mjs`.
 *  - Roster state + injection via `ctx.systemPrompt.section` at order 50
 *    (spike 0.2: ordering is numeric + total, registration-order independent;
 *    dynamic `text` is evaluated per assembly, so the roster is always fresh).
 *  - Capability presets: dsh agent presets under `capabilitiesPath`
 *    (default `<directory>/.helm/agents/capabilities` — the harbor-moved
 *    state root; the legacy `.opencode` tree survives as a compat symlink,
 *    documented by packages/tools/test/layout-probe.test.mjs). A dsh `PresetRoot` is registered so
 *    `capability/<name>` presets are discoverable by dsh's preset roster AND
 *    spawnable via `ctx.subagents.startContinuable`. Capabilities are
 *    resident, continuable children (spike 0.3) — not one-shot subagents.
 *  - `/spawn` `/evolve` `/dissolve` `/tick` `/status` `/awaken` as dsh commands.
 *
 * Session identity (the least-mechanical part of the port): dsh sessions are
 * first-class and continuable children persist + cold-resume natively, so the
 * OpenCode `session-identity.ts` registry + group-scoped targeting layer is
 * REPLACED by dsh's own session store. What survives is the naming contract
 * (`capabilities/<name>` → preset id) and the usage log that feeds the
 * energy tick. Per-child composition rides the rc.1 start REQUEST
 * (`SubagentStartRequest.persona` / `.toolFilter`): snapshotted into the
 * child's durable descriptor and installed by the continuation manager via
 * `applyChildComposition` — on first creation AND on cold resume.
 *
 * `model-resolve.ts` shrinks to nothing: dsh has first-class per-agent model
 * routing (`agent.options`); a capability preset inherits the session model
 * unless its composition pins one.
 */

import { Service } from "@deepseek-ai/cordis"
import z from "@deepseek-ai/schemastery"
import fs from "fs"
import path from "path"
import { randomUUID } from "crypto"

/** The start-activation spec face (last overload = the base `SubagentActivationSpec`). */
type SubagentStartSpec = Parameters<import("@deepseek-ai/dsh-subagent").SubagentRuntime["startActivation"]>[0]
/** The caller-reserved child identity for a dispatched activation. */
type DispatchChildId = NonNullable<SubagentStartSpec["childId"]>
/** Tool face a dispatched child is restricted to (0.2.1 ToolRestriction shape). */
type DispatchToolFilter = { allow?: readonly string[]; deny?: readonly string[] }
import { createMessage, type ContentBlock } from "@deepseek-ai/dsh-llm"
import { defineTool, type ParameterSchemaSpec, type ToolDefinition, type ToolRunContext } from "@deepseek-ai/dsh-tools"
import type { Agent } from "@deepseek-ai/dsh-agent"
import { COORDINATOR_DOCTRINE, DORMANT_NOTICE, AWAKEN_BRIEF, REAWAKEN_BRIEF, CAPABILITY_STANDING, DOCTRINE_CHAPTERS, DOCTRINE_CHAPTER_TOPICS } from "./assets.js"
import { recordAwakened, isAwakened, decideGate } from "./lib/sessions.js"
import { registerHiveStateRoute } from "./lib/hive-state-route.js"
import { autoRegister } from "@hive/dsh-board/lib/board-transitions"
// WI-093 — the board command transitions + the read primitives the command
// layer needs to resolve targets and gate ownership (same B5-seam subpath
// convention as the autoRegister import above; store functions take the
// workspace root, the service's `directory` config).
import { findItemByOwner, readItem } from "@hive/dsh-board/lib/board-store"
import { normaliseItemId } from "@hive/dsh-board/lib/board-read"
import { closeItem, releaseItem, reopenItem } from "@hive/dsh-board/lib/board-commands"
import type { WorkItem } from "@hive/dsh-board/lib/board-store"
import { parseCapabilityPersona, renderAgentCordisYml, type CapabilityPersona } from "./lib/persona.js"
import { resolveCapabilityMaterial } from "./lib/material.js"
import { pairCapabilityEntries } from "./lib/roster.js"
import { optionalService } from "./lib/service-optional.js"
// WI-122 — the bosun-lifecycle seam: the CAS hat store, the child registry
// (task/hat binding + archive lifecycle ledger) and the read-only handover
// checklist the board-close path composes its advisory from.
import {
  listHats,
  readHat,
  writeHat,
  normaliseHatId,
  isHatId,
  type HatSummary,
} from "./lib/hats.js"
import {
  readChildrenLedger,
  writeChildrenLedger,
  registerChild,
  donHat,
  archiveChild,
  restoreChild,
  appendChildAudit,
  activeWearersOf,
  normaliseWiId,
  updateChild,
  peerByKey,
  allPeers,
  registerPeer,
  appendPeerMailAudit,
  normaliseMailName,
  type ChildRecord,
} from "./lib/child-registry.js"
import { handoverChecklist, formatHandoverAdvisory } from "./lib/handover.js"
// Pure HELM role-policy tables (@hive/dsh-helm/roles) — the §2.4 role
// detection. Import-type-clean discipline does NOT apply here: roles.ts is a
// monorepo HIVE module (zero runtime @deepseek-ai imports of its own), the
// twin of the @hive/dsh-board lib imports above. The dsh-agent-preset-registry
// FACE is type-only (declare-module augmentation via import type below), so
// no runtime dsh specifier appears in this module.
import { isRolePreset } from "@hive/dsh-helm/roles"
import { mergeRoleRoutes, providerOfAgent, type RoleRoutes } from "@hive/dsh-helm/role-routes"
import type {} from "@deepseek-ai/dsh-agent-preset-registry"
// The hivemind/message event face (the peer-mail wake listener types against
// it) — type-only: the runtime service is read through optionalService.
import type {} from "@hive/dsh-hivemind"
import {
  resolveModelRoute,
  readPresetModelSpec,
  MODEL_TIERS,
  type ModelTier,
  type ModelRouteTable,
} from "./lib/model-tiers.js"
import {
  resolveDreamArtifacts,
  composeDreamArtifactBlock,
  describeDreamInjection,
  type DreamArchiveLike,
} from "./lib/dream-inject.js"
import {
  composeEcosystemSnapshot,
  composePostCompactionContext,
  POST_COMPACTION_DREAM_LIMIT,
  type EcosystemSnapshotSource,
  type PreCompactionDreamPointer,
} from "./lib/snapshot.js"
// WI-108 — the mutation-apply path: the queue lib (types + store IO + verbatim
// persona-block surgery) and the roster pairing (PR #68: the SINGLE
// enumeration point — target lookups route through listCapabilities() below,
// never a re-glob of the capabilities dir).
import {
  integrateCharterMutation,
  mutationsPath,
  readMutations,
  transitionMutation,
  verifyCharterIntegration,
  writeMutations,
  type CharterMutation,
  type MutationStore,
} from "./lib/mutations.js"

/** String-output tool contract (the spike 0.1 pattern used across the port). */
const TEXT_OUT = {
  schema: { type: "string" },
  render: (_args: unknown, value: string): ContentBlock[] => [{ type: "text", text: value }],
} as const

// WI-122: parameter-schema shorthands for the new hat/crew tools (the same
// shapes the @hive/dsh-helm seam uses — kept local: one file's worth of sugar,
// not a new export).
const reqStr = (description: string) => ({ type: "string", required: true, description } as const)
const str = (description: string) => ({ type: "string", description } as const)
const num = (description: string) => ({ type: "number", description } as const)

/**
 * Every capability dispatch child composes THIS preset — explicitly, on every
 * start spec, never by inheritance. Web-gap fix (2026-11-28, web-gap-triage.md):
 * dsh-subagent's childSessionMeta uses the PARENT's live composed preset when a
 * start spec omits agentPreset, so a capability child minted by a
 * role-composed parent (the 2026-11-27-15:56 helmsman picker selection) came
 * up helmsman-composed — helmsman's policy table excludes ALL work tools,
 * and a research child reported "no web search or web fetch tools", correctly.
 * NEVER turn this into preset-id inheritance: if a future design wants a
 * specific preset for specific dispatches, make it an explicit caller
 * parameter with THIS as its default. Loud-fail note: profiles composing
 * @hive/dsh-evolution must register a `standard` preset (dsh-web-app ships
 * one); a profile without it fails at mount, which is chaste by design —
 * a refused dispatch is recoverable, inherited role cargo is a silent hole.
 */
export const CAPABILITY_CHILD_PRESET = "standard"

import {
  readHiveState,
  writeHiveState,
  markCapabilityUsed,
  tickEnergy,
  getCapabilitiesSummary,
  type HiveState,
  type TickResult,
} from "./lib/energy.js"
// The full plugin-side Recall/Audit persona. Canon lives in
// @hive/dsh-agents (presets/dreamcatcher/persona.md — the dsh preset's
// mounted text); THIS package ships a drift-guarded copy of the same file
// (`presets/dreamcatcher/persona.md`) and reads it at module load, so a
// dispatched dreamcatcher is self-contained even when the cohort is
// installed as isolated git-path packages — a cross-package import here
// could not survive that pathway's nested `tsc` prepare (live failure on
// 2026-09-15: TS2307 during `dsh plugin update`). The dispatch contract
// test asserts byte-identity between all three copies.
export const DREAMCATCHER_DISPATCH_PERSONA = fs
  .readFileSync(new URL("../presets/dreamcatcher/persona.md", import.meta.url), "utf8")
  .trimEnd()

declare module "@deepseek-ai/cordis" {
  interface Context {
    evolution: Evolution
    tools: import("@deepseek-ai/dsh-tools").ToolRuntime
    systemPrompt: import("@deepseek-ai/dsh-system-prompt").SystemPrompt
    commands: import("@deepseek-ai/dsh-commands").CommandRuntime
    subagents: import("@deepseek-ai/dsh-subagent").SubagentRuntime
  }
  interface Events {
    /**
     * A HIVE capability was marked used (energy bookkeeping). Emitted after
     * every `markUsed` so observers (roster, dashboards) can re-render.
     * @mode emit
     */
    "hive/capability-used"(name: string, sessionId: string): void
    /**
     * The energy tick ran (on `agent/created` or `/tick`).
     * @mode emit
     */
    "hive/tick"(results: TickResult[]): void
  }
}

export interface CapabilityInfo {
  name: string
  energy: number | null
  description: string | null
}

/**
 * Every HIVE-family tool the monorepo registers globally, by package:
 * - @hive/dsh-tools: the 11 hive_dream_* tools (dream archive lifecycle + read/triage),
 * - @hive/dsh-hivemind: hive_signal / hive_listen / hive_sent / hive_retire,
 * - @hive/dsh-painpoints: hive_note_painpoint / hive_painpoints_list /
 *   hive_painpoints_harvest,
 * - @hive/dsh-board: hive_board_list / hive_board_search / hive_board_read /
 *   hive_board_bind / hive_board_assign / hive_board_create /
 *   hive_board_respec / hive_board_retitle / hive_board_tag (B4 + the
 *   WI-123 Phase-3 assign; D9/H1: hive_board_start does
 *   NOT exist on dsh and is deliberately absent from this census),
 * - this package: hive_dispatch.
 *
 * This is the awaken gate's deny BASE (T2/D2): a dormant top-level agent has
 * these tools REMOVED from visibility AND execution while the session is
 * un-awakened — the tools read as absent, not denied. WI-066 REFINES the
 * mask: the board's discovery/authoring half is re-opened to dormant
 * sessions (see HIVE_DORMANT_OPEN_TOOLS below) — everything in HERE that is
 * not on that list stays absent for the un-awakened. KEEP IN SYNC with the
 * defineTool registrations across the monorepo: a new hive_* tool MUST be
 * added here in the same commit it ships, or it leaks past the gate (a tool
 * meant for dormant sessions must simultaneously join HIVE_DORMANT_OPEN_TOOLS;
 * the default is masked).
 * Guarded by `test/tool-gate-sync.test.mjs`, which re-derives both sets from
 * every package's src and asserts equality — a forgotten entry fails the
 * suite, not a user's security model.
 *
 * NOTE (T2 count check, updated B4): the migration brief expected 18 names;
 * the source census was 19 after the dream package registered 11 hive_dream_*
 * tools (not the 9 the brief assumed), and is 27 now that @hive/dsh-board's
 * 8 tools joined. Derived-from-source wins; the guard test keeps the census
 * honest from here on.
 */
export const HIVE_TOOL_NAMES = [
  // ── @hive/dsh-tools (dream archive) ──────────────────────────────────────
  "hive_dream_artifact_create",
  "hive_dream_begin",
  "hive_dream_complete",
  "hive_dream_detect_duplicates",
  "hive_dream_harvest",
  "hive_dream_list",
  "hive_dream_mark_stale",
  "hive_dream_query",
  "hive_dream_rank",
  "hive_dream_residue",
  "hive_dream_supersede",
  // ── @hive/dsh-hivemind ───────────────────────────────────────────────────
  "hive_signal",
  "hive_listen",
  "hive_sent",
  "hive_retire",
  // ── @hive/dsh-painpoints ─────────────────────────────────────────────────
  "hive_note_painpoint",
  "hive_painpoints_list",
  "hive_painpoints_harvest",
  // ── @hive/dsh-board (B4) ─────────────────────────────────────────────────
  "hive_board_list",
  "hive_board_search",
  "hive_board_read",
  "hive_board_bind",
  "hive_board_assign",
  "hive_board_close",
  "hive_board_create",
  "hive_board_respec",
  "hive_board_retitle",
  "hive_board_tag",
  // ── this package ─────────────────────────────────────────────────────────
  "hive_dispatch",
  "hive_send",
  "hive_children",
  "hive_doctrine",
  "hive_hat_list",
  "hive_hat_read",
  "hive_hat_write",
  "hive_hat_don",
  "hive_crew_archive",
  "hive_crew_restore",
  // WI-123 Phase 1+2 — peer bosuns (top-level sessions) + durable peer mail.
  // All three stay on the deny side of the dormant gate (spawn/message are
  // STATION moves like dispatch; the address-book read mirrors hive_children,
  // which also stays masked while dormant — the dormant floor is the board's
  // discovery/authoring half only).
  "hive_peer_spawn",
  "hive_peer_message",
  "hive_peers",
] as const

/**
 * WI-066 — the dormant OPEN surface: the hive tools a not-yet-awakened
 * top-level session keeps. The awaken gate's deny mask is
 * `HIVE_TOOL_NAMES` MINUS this list, so dormancy still reads as ABSENCE
 * (D2/I-141) for everything not named here — lifecycle commands, dispatch,
 * dream tooling, HIVEmind, painpoints, and `hive_board_bind` — while the
 * hive-board's discovery and authoring half (list / search / read / create /
 * respec / retitle / tag) stays usable. This is a deliberate REFINEMENT of
 * the dsh-only lifecycle surface (SHADOW-010: the port has no OpenCode parity
 * baseline for it), closing the structural gap W-048 names: dsh commands are
 * model-invisible, so a session that could never run /awaken had no
 * self-serve floor at all — it could not even read the wall it was asked to
 * file on.
 *
 * `hive_board_bind` is DELIBERATELY NOT on this list: ownership stays
 * awakened-only. The invariant "only the awakened may own" (SNG-038: identity
 * is stamped by the runtime, never claimed by the caller) keeps its strongest
 * enforcement layer for a dormant session — the claim surface does not exist,
 * so an illegal claim can never reach code — while the D5 module gates stay
 * exactly as they are for every context bind DOES mount in (awakened
 * coordinators, lineage-exempt children: the depth>0 refusal and the
 * isSessionAwakened refusal inside the tool body itself, pinned by
 * @hive/dsh-board's tool test). Ownership legitimately begins AT /awaken:
 * the flip's autoRegister is the create-or-bind that starts a coordinator's
 * 1:1 work item (board-decisions D6/D8), so there is no pre-awaken use bind
 * could serve — presence would only manufacture failures worse than absence.
 *
 * THE MAIL FLOOR (WI-123, live finding: peer/wi124-close-verb turn 2,
 * 2026-12-06): `hive_signal` + `hive_listen` join the open surface. A session
 * without a working call-home channel is untestable-by-construction — when
 * the peer gate's role detection missed (cold resume without a preset
 * remount), the masked signal was the SECOND failure stacked on the first,
 * and the only escape was hand-forging mail files on disk. The floor makes
 * the mail channel structurally unmaskable: whatever else the gate decides,
 * a session can always report, ask, and read its replies. A dormant session
 * is a legitimately addressable correspondent (peers, user-seeded
 * questions), and signal/listen carry no ownership or roster powers — the
 * send is merely a mail file, its receipt a reply into the same unprivileged
 * session. Only the canonical names sit here; the helm_comms_signal/helm_
 * comms_listen twins ride the twins' openness via expandWithAliases.
 *
 * KEEP IN SYNC (same discipline as HIVE_TOOL_NAMES): every name here must be
 * a global defineTool registration in the cohort — the board half by
 * @hive/dsh-board, the mail floor by @hive/dsh-hivemind — AND a member of
 * HIVE_TOOL_NAMES above (a rename must update both lists in one commit, or
 * the renamed tool silently falls back into the deny mask), and
 * `hive_board_bind` + `hive_board_assign` must keep NOT appearing (assign is
 * the WI-123 dispatcher lane — its callers are helm-fluent dispatchers, never
 * a dormant session; ownership stays out of the dormant floor). Guarded by
 * `test/tool-gate-sync.test.mjs` (mask-vs-cohort leg) and
 * `test/dormant-open-surface.test.mjs` (the runtime leg: real registration,
 * real deny, real lift).
 */
export const HIVE_DORMANT_OPEN_TOOLS = [
  // ── @hive/dsh-board (WI-066: discovery + authoring; bind+assign masked) ──
  "hive_board_list",
  "hive_board_search",
  "hive_board_read",
  "hive_board_create",
  "hive_board_respec",
  "hive_board_retitle",
  "hive_board_tag",
  // ── @hive/dsh-hivemind (WI-123: the unmaskable call-home floor) ──
  "hive_signal",
  "hive_listen",
] as const

/**
 * TOKEN-ECONOMY D4 — the summon-scoped DREAMTIME partition. These tools the
 * AWAKENED coordinator does not carry standing: they are the dream-session
 * machinery (the dreamtime skill's begin/harvest/compress/complete loop plus
 * the audit-fix mutations and the painpoint harvest), needed only DURING a
 * dream. A standing restriction (D2 of the token economy: same proven
 * `tools.restrict` seam the dormant gate uses) removes them from the
 * awakened coordinator's per-turn surface (~5–6K tokens/turn); the user runs
 * `/dream` to lift it for the dream session and `/dream` again to re-apply.
 *
 * Mid-session tools stay standing (deliberately OUTSIDE this list):
 * hive_dream_rank + hive_dream_query (the rank-first recall step the doctrine
 * owns), hive_dream_list (overview), hive_dream_residue (capabilities record
 * it; the coordinator's children need it live), hive_note_painpoint +
 * hive_painpoints_list (friction captured at bite time / review).
 *
 * Properties the guard test pins: every name here IS in HIVE_TOOL_NAMES, and
 * none of them is in HIVE_DORMANT_OPEN_TOOLS (always-open and summon-only
 * cannot coexist — the standing mask subtracts this list AFTER the dormant
 * open list).
 */
export const DREAMTIME_SUMMONED_TOOLS = [
  "hive_dream_begin",
  "hive_dream_complete",
  "hive_dream_artifact_create",
  "hive_dream_harvest",
  "hive_dream_supersede",
  "hive_dream_mark_stale",
  "hive_dream_detect_duplicates",
  "hive_painpoints_harvest",
] as const

/**
 * TOKEN-ECONOMY D5-B — the hivemind standing partition. The four HIVEmind
 * mailbox tools predate dsh's built-in team messaging; on a synchronous
 * deployment (capabilities report through the coordinator, steer via
 * `hive_send`) they are dead standing weight (~1.5K tokens/turn). Config
 * `hivemind: false` adds them to the TOP-LEVEL standing mask (children keep
 * them by lineage — the async mailbox is still a capability-child surface).
 * Default `true`: no behavior change until a deployment opts out.
 */
export const HIVEMIND_STANDING_TOOLS = [
  "hive_signal",
  "hive_listen",
  "hive_sent",
  "hive_retire",
] as const

// ─────────────────────────────────────────────────────────────────────────────
// THE P2 DUAL-NAME ALIAS CYCLE (helm-rebrand-design.md §2.5/§3, WAVE 1 P2)
// ─────────────────────────────────────────────────────────────────────────────
// Every model-callable hive_* tool across the cohort ALSO registers its
// canonical helm_* name on the SAME ToolDefinition (identical compiled
// parameter schema, output schema/renderer, and execute closure — never a
// behavior fork). The old names stay live and untouched until the P5 alias
// retirement; the helm_* alias descriptions carry the dual-name note.
//
// THIS map is the monorepo-wide census (each package keeps its own small
// literal registration table — no new cross-package deps; W-044):
//   - the 30 GLOBAL pairs here drive the deny-base (below) and the
//     dispatched-child filter expansion, and are pinned against every
//     package's registrations by test/tool-gate-sync.test.mjs;
//   - the 10 SUMMONED pairs (registerLifecycleTool turn-scoped tools) ride
//     the same map: the summon registers the twin on the receiving agent's
//     scope with the same one-combined-disposer lifecycle as the original;
//     summoned tools are NEVER global, so they must not (and do not) enter
//     the deny base — they never resolve at the global layer.
//
// COMPOSITION RULE (§2.5, the law): `helm_<domain>_<verb>` for legacy HIVE
// subsystems; bare `helm_<verb>` reserved for the six top-level orchestration
// tools (which stay UNCHANGED). Deviation from the design's example row:
// hive_status → helm_crew_status, NOT helm_status — @hive/dsh-helm already
// registers a global helm_status (ToolsService.register throws on a duplicate
// name in the shared global layer), and §2.5's own rule ranks the reservation
// above the example. FLAGGED FOR VALIDATION (impl log, decision 2).
export const HELM_TOOL_ALIASES: Readonly<Record<string, string>> = {
  // ── @hive/dsh-tools (11 global) ──────────────────────────────────────────
  hive_dream_residue: "helm_dream_residue",
  hive_dream_harvest: "helm_dream_harvest",
  hive_dream_artifact_create: "helm_dream_artifact_create",
  hive_dream_query: "helm_dream_query",
  hive_dream_rank: "helm_dream_rank",
  hive_dream_begin: "helm_dream_begin",
  hive_dream_complete: "helm_dream_complete",
  hive_dream_list: "helm_dream_list",
  hive_dream_supersede: "helm_dream_supersede",
  hive_dream_mark_stale: "helm_dream_mark_stale",
  hive_dream_detect_duplicates: "helm_dream_detect_duplicates",
  // ── @hive/dsh-board (10 global since WI-124) ─────────────────────────────
  // WI-124: hive_board_close started life as /board-close's turn-scoped
  // summon tool and is ALSO the board's standing census tool now — ONE pair,
  // shared execute; the row below (in the summoned section) keeps serving
  // both sides, and the board package's own alias table carries the same
  // spelling.
  hive_board_list: "helm_chart_list",
  hive_board_search: "helm_chart_search",
  hive_board_read: "helm_chart_read",
  hive_board_bind: "helm_chart_bind",
  hive_board_assign: "helm_chart_assign",
  hive_board_create: "helm_chart_create",
  hive_board_respec: "helm_chart_respec",
  hive_board_retitle: "helm_chart_retitle",
  hive_board_tag: "helm_chart_tag",
  // ── @hive/dsh-hivemind (4 global) ────────────────────────────────────────
  hive_signal: "helm_comms_signal",
  hive_listen: "helm_comms_listen",
  hive_sent: "helm_comms_sent",
  hive_retire: "helm_comms_retire",
  // ── @hive/dsh-painpoints (3 global) ──────────────────────────────────────
  hive_note_painpoint: "helm_note_painpoint",
  hive_painpoints_list: "helm_painpoints_list",
  hive_painpoints_harvest: "helm_painpoints_harvest",
  // ── @hive/dsh-evolution (4 global) ───────────────────────────────────────
  hive_dispatch: "helm_crew_dispatch",
  hive_send: "helm_crew_send",
  hive_children: "helm_crew_children",
  hive_doctrine: "helm_doctrine",
  // WI-123 Phase 1+2 — the PEER address book ("peer" joins the domain-word
  // table as its own family: chart/comms/crew/hat/dream/note/peer). The
  // station moves (spawn/message) and the roster read keep symmetric
  // bare-verb twins, exactly like the crew family above.
  hive_peer_spawn: "helm_peer_spawn",
  hive_peer_message: "helm_peer_message",
  hive_peers: "helm_peers",
  // WI-122 — hats + child lifecycle (the same crew/hat family; the top-level
  // helm_hat_* slot was unclaimed — helm_dispatch/status/prompt/collect/resume/
  // cancel are the reserved bare-verb orchestrators, hats/crew-verbs are not).
  hive_hat_list: "helm_hat_list",
  hive_hat_read: "helm_hat_read",
  hive_hat_write: "helm_hat_write",
  hive_hat_don: "helm_hat_don",
  hive_crew_archive: "helm_crew_archive",
  hive_crew_restore: "helm_crew_restore",
  // ── @hive/dsh-evolution (10 summoned, turn-scoped) ───────────────────────
  hive_tick: "helm_tick",
  hive_spawn: "helm_spawn",
  hive_dissolve: "helm_dissolve",
  hive_evolve: "helm_evolve",
  hive_evolve_apply: "helm_evolve_apply",
  hive_awaken_spawn: "helm_awaken_spawn",
  // DEVIATION (see block comment): the design's example row says helm_status;
  // that name is TAKEN by the top-level orchestration seam (the helm_status
  // Bosun-status tool) and would throw as a duplicate global registration.
  hive_status: "helm_crew_status",
  // WI-124: hive_board_close is now BOTH the /board-close summon tool AND a
  // standing global census tool (@hive/dsh-board) — one pair either way.
  hive_board_close: "helm_chart_close",
  hive_board_release: "helm_chart_release",
  hive_board_reopen: "helm_chart_reopen",
} as const

/** The helm_* alias twin of a hive_* name, or undefined when none exists. */
export const helmAliasOf = (name: string): string | undefined =>
  (HELM_TOOL_ALIASES as Record<string, string | undefined>)[name]

/**
 * The dormant gate's deny-BASE: every global hive_* registration PLUS every
 * global helm_* alias spelling (the summoned pairs' aliases never resolve at
 * the global layer, so restricting them is impossible and harmless —
 * tools.restrict() only validates GLOBAL names and the gate filters to what
 * THIS process registered). Canonical spellings and alias spellings are BOTH
 * denied so the dual-name cycle cannot leak a masked tool past the gate
 * (test/tool-gate-sync.test.mjs pins base == registrations ∪ aliases).
 */
export const TOOL_GATE_DENY_BASE: readonly string[] = [
  ...HIVE_TOOL_NAMES,
  ...Object.values(HELM_TOOL_ALIASES),
]

/** Names expanded with their alias twins (an alias is open/masked iff its twin is). */
const expandWithAliases = (names: readonly string[]): string[] =>
  names.flatMap((name) => {
    const alias = helmAliasOf(name)
    return alias ? [name, alias] : [name]
  })

/**
 * The dispatch filter expansion (I-070, the P2 alias-normalization leg):
 * builtin deny + one-shot ALLOW lists cover BOTH spellings, or a child could
 * mutate/consult past its filter through the twin name. Applied at the single
 * apply-site (the agent/created dispatch-filter listener), so
 * DREAMCATCHER_READ_ONLY_TOOL_FILTER / childToolFilterFor /
 * dispatchFilterFromLedgerRecords keep their canonical, test-pinned shapes
 * and persisted old-name ledger filters cover both spellings too.
 */
const expandToolFilter = (f: DispatchToolFilter | undefined): DispatchToolFilter | undefined =>
  f === undefined
    ? undefined
    : {
        ...(f.allow ? { allow: expandWithAliases(f.allow) } : {}),
        ...(f.deny ? { deny: expandWithAliases(f.deny) } : {}),
      }

const HELM_ALIAS_NOTE = (legacy: string): string =>
  ` [Canonical HELM name for the legacy "${legacy}" spelling — both names run this same tool until the P5 alias retirement (naming frozen now → one telemetry release counts actual tool-name usage → the legacy spelling drops).]`

/**
 * P5 naming consolidation — the LEGACY side of the pair documents the twin
 * too: users of the old spelling must see that the canonical helm_* name is
 * primary and why both still exist (the retirement path above). Both notes
 * are pure description text — never behavior.
 */
const HELM_LEGACY_NOTE = (canon: string): string =>
  ` [Legacy compat alias of "${canon}" — the canonical HELM name is primary; both names run this same tool until the P5 alias retirement.]`

/**
 * P5 naming telemetry — the data source for the retirement release. Every
 * invocation through a census-wired registration appends ONE fire-and-forget
 * record `{ kind: "tool", tool: <invoked spelling> }` to the SAME
 * `.helm/hive-usage.jsonl` ledger the dispatch/settle records already use, so
 * one telemetry release learns which of the two spellings the models actually
 * call. The name comes from `exec.name` — THE INVOKED spelling, the same
 * derivation the armed line and WI-074 already use — because both twin defs
 * share ONE wrapped execute by reference (the wrapper wraps once, before the
 * alias twin is derived). Appends BEFORE the body runs (every call counts,
 * even a refused one) and never blocks or breaks a call: a failed append is a
 * lost telemetry line, nothing else.
 */
const withToolUsage = (def: ToolDefinition, usage?: UsageLog): ToolDefinition => {
  if (usage === undefined) return def
  return {
    ...def,
    execute: (args: unknown, exec: ToolRunContext) => {
      usage.append({
        kind: "tool",
        tool: exec.name || def.name,
      })
      return def.execute(args, exec)
    },
  }
}

/**
 * Register a definition AND its helm_* dual-name alias in one move. Returns
 * ONE combined disposer: unwinding lifts both spellings together (the
 * WI-037/WI-108 summon contract rides this — either spelling retracts the
 * pair). The alias shares the (usage-wrapped) schema/output/execute BY
 * REFERENCE. P5 wording: the CANONICAL twin's description names the legacy
 * spelling as the compat alias, the LEGACY def's description names the
 * canonical twin — both notes carry the retirement path.
 * `usage` (the service's UsageLog; undefined in bare unit compositions) wires the naming telemetry.
 */
const registerWithHelmAlias = (
  toolsCtx: { register(def: ToolDefinition): () => void },
  usage: UsageLog | undefined,
  def: ToolDefinition
): (() => void) => {
  const instrumented = withToolUsage(def, usage)
  const alias = helmAliasOf(def.name)
  // The LEGACY registration carries the legacy note; the alias twin derives
  // from the SAME instrumented def (one execute object) but from the
  // ORIGINAL description text, so the two notes never stack.
  const mainDef: ToolDefinition =
    alias === undefined
      ? instrumented
      : { ...instrumented, description: instrumented.description + HELM_LEGACY_NOTE(alias) }
  const aliasDef =
    alias === undefined
      ? undefined
      : { ...instrumented, name: alias, description: def.description + HELM_ALIAS_NOTE(def.name) }
  const main = toolsCtx.register(mainDef)
  const aliasDisposer = aliasDef ? toolsCtx.register(aliasDef) : undefined
  return () => {
    main()
    aliasDisposer?.()
  }
}

/**
 * Parameter schema for the turn-scoped `hive_awaken_spawn` batch tool. The
 * optional `persona` object is verified by `parseCapabilityPersona` at execute
 * time (whose error text is model-actionable); the schema keeps the shape
 * visible to the model without hard-coding the enables+triggers rule twice.
 */
const AWAKEN_SPAWN_PARAMETERS: ParameterSchemaSpec = {
  capabilities: {
    type: "array",
    required: true,
    description: "The capability manifests to create, in spawn order.",
    items: {
      type: "object",
      additionalProperties: false,
      description: "One capability manifest.",
      properties: {
        name: {
          type: "string",
          description: "Capability name — lowercase letters, digits, dashes (e.g. 'email-brain-ml').",
        },
        description: {
          type: "string",
          description: "One-line description of what the capability owns and when it activates.",
        },
        model_tier: {
          type: "string",
          description:
            `Optional model tier: ${MODEL_TIERS.join(" | ")}. Portable metadata for how much model the capability's work needs — ` +
            "the deployment's route table (modelRoutes / HIVE_MODEL_TIER_*) turns it into an actual model. Omit to inherit the session's model.",
        },
        persona: {
          type: "object",
          additionalProperties: false,
          description:
            "The capability's structured method body (the capability template). Recommended; " +
            "enables and triggers are REQUIRED when a persona is given; empty sections are dropped.",
          properties: {
            enables: { type: "string", description: "What This Enables — the use-vs-spawn discriminator." },
            triggers: { type: "string", description: "Activation Triggers — when to reach for this capability." },
            protocol: { type: "string", description: "Operating Protocol — how the capability works, step by step." },
            selfModification: { type: "string", description: "Self-Modification Protocol — how it may evolve itself." },
            boundaries: { type: "string", description: "Boundaries — what it must NOT do." },
            history: { type: "string", description: "Evolution History — spawn provenance and remembered dreams." },
          },
        },
      },
    },
  },
}

/**
 * /spawn's summoned-tool parameters (T4): the command input already carries
 * name + description, so the model authors the METHOD as the optional
 * persona object (same section contract as the /awaken batch tool — one
 * shape, one validator: parseCapabilityPersona).
 */
const SPAWN_PARAMETERS: ParameterSchemaSpec = {
  model_tier: {
    type: "string",
    description:
      `Optional model tier for the new capability: ${MODEL_TIERS.join(" | ")}. Portable metadata recorded in preset.yml; ` +
      "the deployment's route table (modelRoutes / HIVE_MODEL_TIER_*) turns it into an actual model. Omit to inherit the session's model.",
  },
  persona: {
    type: "object",
    additionalProperties: false,
    description:
      "The capability's structured method body (the capability template). Recommended; " +
      "enables and triggers are REQUIRED when a persona is given; empty sections are dropped.",
    properties: {
      enables: { type: "string", description: "What This Enables — the use-vs-spawn discriminator." },
      triggers: { type: "string", description: "Activation Triggers — when to reach for this capability." },
      protocol: { type: "string", description: "Operating Protocol — how the capability works, step by step." },
      selfModification: { type: "string", description: "Self-Modification Protocol — how it may evolve itself." },
      boundaries: { type: "string", description: "Boundaries — what it must NOT do." },
      history: { type: "string", description: "Evolution History — spawn provenance and remembered dreams." },
    },
  },
}

/**
 * WI-108 — /evolve's summoned executor-tool parameters (`hive_evolve_apply`).
 * The approval object executes the mutation under operator sanction relayed
 * through the summon cycle: the operator typed /evolve (commands are
 * model-invisible, W-048 — the summon only exists on their keystroke) and
 * confirmed the mutation in the turn; the coordinator relays the operator's
 * words VERBATIM plus the archived evidence. Refusals are body-level verdicts
 * (I-058/W-046): missing approval, missing proposal, unknown target, verbatim
 * mismatch, and double-apply all refuse with ✗ lines and write NOTHING.
 */
const EVOLVE_APPLY_PARAMETERS: ParameterSchemaSpec = {
  id: {
    type: "string",
    description: "Stable mutation id (a slug, e.g. 'retrain-orchestrator-charter-p2'). Matches the queue record.",
  },
  target: {
    type: "string",
    description: "The capability whose charter the mutation grows — must be on the live roster.",
  },
  proposal: {
    type: "object",
    additionalProperties: false,
    description:
      "Cold start ONLY (no queue record in hive-mutations.json yet): the proposal carried VERBATIM to the executor. " +
      "When a record exists, omit this — the executor applies the record's text and refuses a mismatching one.",
    properties: {
      text: {
        type: "string",
        description: "The mutation text VERBATIM as proposed and operator-approved — applied verbatim, never paraphrased.",
      },
      proposed_by: { type: "string", description: "Who proposed it (capability name, or 'coordinator')." },
      proposed_at: { type: "string", description: "ISO date of the proposal." },
      evidence: { type: "string", description: "Where the proposal is archived (board ledger/revision, dream residue, …)." },
    },
  },
  approval: {
    type: "object",
    additionalProperties: false,
    description: "REQUIRED — the operator approval this apply executes under. Absent approval = the executor refuses.",
    properties: {
      operator_verbatim: { type: "string", description: "The operator's approval words, verbatim." },
      approved_at: { type: "string", description: "ISO date of the operator's approval." },
      evidence: { type: "string", description: "Where the approval is archived (board item + revision, ledger line, …)." },
    },
  },
}

/**
 * WI-074 — a consumption-gated summon body's verdict. registerLifecycleTool's
 * shared retraction contract is "retract after the first call, success or
 * failure" (the zero-arg pattern, pinned by test). A summon whose body
 * validates payloads itself opts OUT of that blanket only by returning this
 * verdict AND registering with `consumeOnVerdict: true`:
 *
 * - `consumed: true` — the summon is spent (≥1 entry manifested, or a recorded
 *   decline / terminal refusal it cannot serve a corrected retry for): the tool
 *   retracts, exactly like the unconditional pattern.
 * - `consumed: false` — the payload was REFUSED before any mutation (WI-074 E1):
 *   the refusal is not consumption and the summon stays armed. The gate — the
 *   one component that actually owns the mount state — appends the single
 *   live-derived actionability line to the report (E3/E4).
 *
 * A plain `string` return consumes unconditionally even on gated summons (both
 * manifest paths report this way). Expected input refusals are CAUGHT by the
 * gated bodies and converted into verdicts (the absent/non-array throw is
 * converted too, so the actionability line rides a normal result); only an
 * unprocessed internal error would propagate out of a gated `execute`, and that
 * also keeps the summon armed (E2: nothing was processed, nothing is consumed).
 */
export interface SummonOutcome {
  /** The report text the tool returns (the ✗ refusal report or the manifest report). */
  text: string
  /** true = the summon is spent (retract); false = refused before any mutation (stay armed). */
  consumed: boolean
}

/**
 * The canonical entry shape the awaken batch summon refuses WITH (SNG-035/
 * SNG-038: refusals carry the canonical form, so every correction teaches the
 * right grammar). One source, so a shape drift between the ✗ lines, the
 * refusal report, and the schema description cannot fork.
 */
const CANONICAL_SPAWN_ENTRY =
  "canonical entry shape is { name: string, description: string, persona?: { enables: string, triggers: string, " +
  "protocol?: string, selfModification?: string, boundaries?: string, history?: string }, " +
  `model_tier?: ${MODEL_TIERS.map((t) => `"${t}"`).join(" | ")} } — ` +
  "`enables` + `triggers` are REQUIRED whenever a persona is given"

/**
 * Fill the awaken/re-awaken briefs' template placeholders. Exactly two names
 * are legal in the shipped assets (drift-guarded); anything else surfacing as
 * a literal `{{ ... }}` in a followup means an asset/handler placeholder
 * mismatch and the brief drift test fails first.
 */
export function fillBrief(template: string, vars: { dossier: string; summonName: string }): string {
  return template
    .replaceAll("{{ dossier }}", vars.dossier)
    .replaceAll("{{ summon_name }}", vars.summonName)
}

import { UsageLog } from "./usage-log.js"
export { UsageLog } from "./usage-log.js"
export { optionalService } from "./lib/service-optional.js"

export class Evolution extends Service {
  static inject = ["tools", "systemPrompt", "commands", "subagents"]
  static Config = z.object({
    /**
     * Workspace root — the directory that CONTAINS `.helm/`.
     * Phase-1/2 follow-up resolved: HIVE state is FIXED-ROOT (this config),
     * NOT per-session. A dsh profile is pinned to one workspace; per-session
     * roots would fragment hive-state.json, the capability presets dir, and
     * the energy ledger across sessions of the same workspace. Sessions
     * JOIN the profile's HIVE; they do not each grow one.
     */
    directory: z.string().default(process.cwd()),
    /**
     * Directory holding one subdirectory per capability preset (each with
     * `preset.yml` + `agent.cordis.yml`). Default: the OpenCode HIVE
     * capabilities dir — dsh presets are materialized there so the dual-run
     * keeps one roster for both worlds.
     */
    // (schemastery has no .optional() — an absent key is expressed as a
    // defaulted field; undefined preserves the default.)
    capabilitiesPath: z.string().default(""),
    /**
     * Trust recorded on presets discovered under the capabilities root.
     * `user` (locally authored, spawn-writable) is the correct default for
     * HIVE capabilities; `system` would mark the whole roster read-only to
     * dsh's authoring API.
     */
    capabilitiesTrust: z.string().default("user"),
    /**
     * TOKEN-ECONOMY D1 — the deployment's tier→route table. Presets and
     * built-ins declare a TIER (`mechanical` | `standard` | `deep`), never
     * a provider: which providers a machine may use for what is a property
     * of the machine (the work-only vs personal provider split lives HERE),
     * so the same preset roster routes correctly everywhere. Values are
     * `<provider>/<model-id>` or bare model ids on the session's provider;
     * empty = no route for that tier (dispatch degrades to inherit).
     * `HIVE_MODEL_TIER_<TIER>` / `HIVE_MODEL_<CAPABILITY>` env vars override
     * verbatim (lib/model-tiers.ts).
     */
    modelRoutes: z
      .object({
        mechanical: z.string().default(""),
        standard: z.string().default(""),
        deep: z.string().default(""),
      })
      .default({ mechanical: "", standard: "", deep: "" }),
    /**
     * TOKEN-ECONOMY D5-B — `false` removes the four HIVEmind mailbox tools
     * from the top-level coordinator's standing surface (children keep them
     * by lineage). Default true (no behavior change). Choose false when the
     * deployment coordinates synchronously: dispatch + report + hive_send,
     * no async capability-to-capability mailbox.
     */
    hivemind: z.boolean().default(true),
  })

  readonly directory: string
  readonly capabilitiesPath: string
  /** D1 — the parsed deployment tier→route table ("" entries dropped). */
  readonly modelRoutes: ModelRouteTable
  /** D5-B — whether the HIVEmind mailbox stays on the coordinator's standing surface. */
  readonly hivemind: boolean
  /** D10 — the append-only usage ledger (fire-and-forget). */
  readonly usageLog: UsageLog

  constructor(
    ctx: import("@deepseek-ai/cordis").Context,
    config: {
      directory: string
      capabilitiesPath?: string
      capabilitiesTrust: string
      modelRoutes?: { mechanical?: string; standard?: string; deep?: string }
      hivemind?: boolean
    }
  ) {
    super(ctx, "evolution")
    this.directory = config.directory
    this.capabilitiesPath =
      (config.capabilitiesPath ?? "") !== ""
        ? (config.capabilitiesPath as string)
        : path.join(config.directory, ".helm/agents/capabilities")
    this.hivemind = config.hivemind !== false
    this.usageLog = new UsageLog(config.directory)
    // Collapse the schema's defaulted "" entries into absent ones — the
    // resolver treats absent and empty identically (degrade to inherit),
    // but a clean table makes the [model] log line honest.
    const mr = config.modelRoutes ?? {}
    this.modelRoutes = {
      ...(mr.mechanical ? { mechanical: mr.mechanical } : {}),
      ...(mr.standard ? { standard: mr.standard } : {}),
      ...(mr.deep ? { deep: mr.deep } : {}),
    }

    // ── Roster injection (spike 0.2) ────────────────────────────────────────
    // Order 50: after harness identity (-100) and deployment persona (0),
    // before tool guidance (100+). `text` is a provider evaluated per
    // assembly, so the roster always reflects the live capability set —
    // registration-order independent by construction.
    ctx.effect(() =>
      ctx.systemPrompt.section({
        name: "hive:roster",
        order: 50,
        text: () => this.buildRoster(),
      })
    )

    // ── Capability presets root ─────────────────────────────────────────────
    // The capabilities dir IS the preset root (spawn materializes a dsh
    // preset there). dsh's preset roster discovers it when the profile's
    // `agent-presets.roots` config names it (unmemoized re-scan, so a preset
    // written by /spawn is visible immediately — no reload needed); the
    // roster + spawn/dissolve here read the directory directly and work
    // whether or not a profile also mounts the root.

    // ── Continuable-child capability composition (rc.1) ─────────────────────
    // alpha.3's `registerContinuableSetup` contribution point is GONE at rc.1:
    // per-child composition is DATA on the start request (`persona` /
    // `toolFilter` / `agentOptions` on `SubagentStartRequest`), snapshotted
    // into the child's durable descriptor and applied by the continuation
    // manager via `applyChildComposition` — on creation and on cold resume.
    // The child-identity line rides the request's `persona` (see
    // `composeDispatchPersona`); the capability roster itself travels ONLY
    // via the process-level `hive:roster` systemPrompt section above, which
    // dsh composes into every in-process agent (dispatched children
    // included) with live re-evaluation per assembly. There is nothing to
    // register at service boot.

    // ── Energy tick on agent/created ────────────────────────────────────────
    // `agent/created` is the dsh analogue of OpenCode's `session.created`
    // hook: a serial event with payload `{ agent, source, signal }` (source
    // is the SessionStartSource — startup, resume, clear, compact), fired
    // exactly once per agent publication. The tick is idempotent within a day
    // (energy.ts guards on lastTick) and skips cleanly when no capability was
    // used since the last tick, so firing it per publication is cheap.
    // Found as a LIVE REGRESSION: this was bound to `agent/session-start`,
    // an event the dsh runtime (0.1.6-alpha.2) does not publish — the
    // once-per-day tick sat dead (hive-state.json's lastTick frozen for 5+
    // days) and the tests never caught it because they emitted the phantom
    // event name themselves. Guarded by test/event-catalog-guard.test.mjs.
    // dsh-agent@0.1.7-rc.2 types the listener contract as
    // `undefined | Promise<undefined>` (runtime-types.d.ts:227-231) — these
    // two listeners are annotated accordingly; their bare returns stay
    // implicit-undefined, exactly the pre-bump behavior.
    ctx.on("agent/created", (): undefined => {
      const { results, skipped } = this.tick()
      if (!skipped) {
        ctx.emit("hive/tick", results)
        ctx.logger.debug?.("[evolution] energy tick applied on agent/created", {
          results: results.length,
        })
      }
      // Serial-listener contract (dsh-agent ≥ 0.1.7 types): listeners return
      // `undefined | Promise<undefined>` — an explicit undefined keeps the
      // pre-corridor-drift behavior (the runtime reads nothing) while the
      // newer event typing compiles. Behavior-identical on every corridor.
      return undefined
    })

    // ── Awaken gate (T2 / D1–D2), role-aware (HELM role presets §2.4) ───────
    // SECOND `agent/created` listener (the tick above is the first; serial
    // listeners coexist in registration order, and this one never touches the
    // tick's data). Per D1 a session is aware-but-dormant until /awaken flips
    // it; per D2 the hive tools then read as ABSENT, not denied: a scoped
    // `tools.restrict` makes every hive_* tool vanish from that agent's prompt
    // AND refuse execution, while the dormant explainer keeps the model aware
    // that HIVE exists here and that asking the user to run /awaken is the one
    // scripted move.
    //
    // ROLE EXEMPTION (§2.4): an agent composed as a HELM role preset
    // (helmsman/bosun/hands) is governed by the @hive/dsh-helm/role-gate —
    // it receives NO dormant doctrine, NO dormant restriction, and NO standing
    // dream mask, because those masks intersect the role policy (a dormant
    // mask would hide comms from a Helmsman; the standing dream mask would
    // fight the role census). Detection reads the COMPOSED preset id through
    // the pure roles module (import-type-clean, W-044). This runs BEFORE the
    // gate decision, per §2.4. Held dormant holds are lifted on entry
    // (idempotent when none) so a Standard→role selection cannot keep a stale
    // mask; the role gate composes from there on.
    //
    // Child exemption (why `decideGate` skips depth > 0): a delegated child
    // may be a HIVE dispatch worker whose coordinator persona drives dispatch
    // and hive tools directly, or a one-shot `builtin/dreamcatcher` consult
    // that REQUIRES the hive_dream_* tools (its whole Recall/Audit method is
    // plugin-side). Children participate by lineage, never gated. This
    // intentionally still denies harness-native subagents whose
    // delegationDepth is 0 — a depth-0 agent is indistinguishable from a user
    // session, and denial is the honest default for the dormant world.
    //
    // Both maps are keyed by SESSION id (not the Agent object): /awaken's
    // command handler holds the receiving agent and needs to lift exactly the
    // restriction + explainer held for that session, across a resume where the
    // Agent object identity is new. The disposers are scoped registrations, so
    // a disposed agent unwinds them anyway; agent/disposed cleanup exists so
    // the Map itself never grows with dead sessions.
    ctx.on("agent/created", (payload): undefined => {
      const agent = payload.agent
      // Access path verified against dsh 0.1.6-alpha.2 types (and the live
      // alpha.2 profile boot): the Agent
      // runtime face exposes `session: Session` (dsh-agent runtime-types),
      // `Session.header: SessionHeader` is always present (dsh-session), and
      // `delegationDepth` is persisted on the header (absent/0 top-level,
      // parent+1 for children). The `?.` chains are stub-defensive only —
      // fakes in the service harness may omit pieces the real runtime face
      // always carries; production never hits undefined here.
      const sessionId = String(agent.session?.id ?? agent.id)
      const depth = agent.session?.header?.delegationDepth
      // The compaction seam reads `source` (the SessionStartSource —
      // 'startup' | 'resume' | 'clear' | 'compact'). Corridor-diff W-073,
      // 2026-09-22: the pinned corridor `@deepseek-ai/dsh-agent@0.1.7-alpha.2`
      // DECLARES the payload `{ agent, source: SessionStartSource, signal? }`
      // (runtime-types.d.ts:227-231), so the historical
      // `(payload as { source?: string })` cast is dropped and the read is
      // typed again — fulfilling the standing instruction left by the
      // previous corridor (0.1.2-rc.1 declared `{ agent }` only).
      const source = payload.source
      // Live-face map for committed selection events: `agent-preset/selected`
      // carries (sessionId, presetId) only, and entering a role from a blank
      // Standard session must lift held dormant holds (§2.4) — that needs the
      // AGENT face. Keyed by session; overwritten per publication; dropped on
      // agent/disposed.
      this.composedAgents.set(sessionId, agent)
      if (this.isRoleComposed(agent)) {
        this.liftDormantHoldsForRole(sessionId)
        return
      }
      this.applyAwakenGate(sessionId, agent, depth, source)
      return
    })

    // ── Role/preset selection reconciliation (§2.4) ─────────────────────────
    // The preset registry emits (sessionId, presetId) AFTER a committed
    // selection (it recomposes the LIVE agent — no republish, so
    // agent/created will not fire here). Evolution follows the composition:
    // entering a role lifts any dormant/dream holds; leaving a role re-enters
    // the ordinary decideGate path for the new non-role preset. A session
    // event cannot veto the selection (session commits before containing
    // observer failures) — this listener recomposes, never judges.
    ctx.on("agent-preset/selected", (sessionId, presetId): undefined => {
      const sid = String(sessionId)
      const agent = this.composedAgents.get(sid)
      if (agent === undefined) {
        ctx.logger.warn?.("[evolution] preset selection for an unpublished session — holds reconcile on next publication", {
          sessionId: sid,
          presetId,
        })
        return undefined
      }
      if (isRolePreset(String(presetId))) {
        this.liftDormantHoldsForRole(sid)
      } else {
        // Leaves-a-role (or any non-role selection on a held session): the
        // ordinary gate path re-decides for the new composition. Registrations
        // here are FRESH — a role session held no evolution sections/masks.
        this.applyAwakenGate(sid, agent, agent.session?.header?.delegationDepth, undefined)
      }
      return undefined
    })

    // ── Dispatch-scoped tool filters (I-070; dsh 0.2.1 corridor) ─────────────
    // THIRD `agent/created` listener (the energy tick and the dormant gate
    // above are the first two; serial listeners coexist in registration
    // order). hive_dispatch children that carry a tool restriction — builtin
    // residents get the deny mask, one-shot consults the D7 allow list — get
    // it applied here as an agent-scoped `tools.restrict`, in the same
    // creation window the old request-level `toolFilter` used to occupy
    // (dsh 0.2.1 removed that request field; the guarantee stayed absolute).
    // Payloads carry `source`, so a cold-resumed child re-restricts here too
    // — the usage ledger (workspace-durable JSONL) re-derives the restriction
    // when the run-scoped map has no entry for this process.
    //restrict-name filtering mirrors the dormant gate: `tools.restrict`
    // VALIDATES names against the process's registered globals and THROWS on
    // unknowns, and a throw inside this serial listener fails agent
    // publication — so the mask is reduced to what this process registered
    // (standalone-evolution installs degrade, production restricts all of it).
    ctx.on("agent/created", (payload): undefined => {
      const agent = payload.agent
      const sessionId = String(agent.session?.id ?? agent.id)
      if (!sessionId) return
      // Role exemption (§2.4): a HELM role child's surface is the role gate's
      // exact census — an old dispatch-filter record must never silently
      // subtract required role tools from it.
      if (this.isRoleComposed(agent)) return undefined
      // P2 alias cycle: BOTH spellings are restricted/allowed (expandToolFilter),
      // so a persisted old-name ledger filter can never leak through the
      // canonical twin and a one-shot allow list admits either spelling.
      const seen = expandToolFilter(
        this.dispatchToolFilters.get(sessionId) ?? dispatchFilterFromLedgerRecords(this.usageLog.read(), sessionId)
      )
      if (!seen) return
      const resolvable = (name: string): boolean => {
        try {
          return ctx.tools.get(name) !== undefined
        } catch {
          return false
        }
      }
      const allow = seen.allow ? seen.allow.filter(resolvable) : undefined
      const deny = seen.deny ? seen.deny.filter(resolvable) : undefined
      if ((allow === undefined || allow.length === 0) && (deny === undefined || deny.length === 0)) return
      try {
        // restrict() must run in the CALLING agent's scope: the listener body
        // runs on the plugin context, so go through the payload agent's own
        // scoped tools face — the same access path the dormant gate uses.
        const lift = agent.ctx?.tools?.restrict(allow ? { allow } : { deny })
        if (lift) this.dispatchFilterLifts.set(sessionId, lift)
      } catch (err) {
        // I-070 is a guarantee, not a nicety: a failed restriction must not
        // silently widen the child. Loud log + refuse the turn's tool world
        // the second-best way — a global guard would be over-scoping, so log
        // loudly and keep the child alive (the capability persona and the
        // deny-list still read in the prompt; the guard GATE listeners stay).
        this.ctx.logger.error?.("[evolution] dispatch tool restriction failed — child observed unrestricted", {
          sessionId,
          filter: seen,
          error: err instanceof Error ? err.message : String(err),
        })
      }
      return undefined
    })

    // ── WI-123 Phase 2 — peer mail wake (the hivemind → session bridge) ──────
    // ONE mechanism carries BOTH directions of Helmsman↔peer messaging:
    // boss → peer (helm_peer_message) and peer → boss (hive_signal to the
    // boss's row address). A mail addressed to a PEER-address-book row is
    // admitted into that row's TOP-LEVEL session — resident: `followup` on
    // the live agent; cold (process restarted, peer not resident): persisted
    // `agents.resume` + `followup`, PLUS a drain of the row's still-pending
    // mailbox (a restart can leave several queued mails no live listener
    // ever saw). Acceptance flips the mailbox file to `delivered`; a failure
    // leaves it `pending` (the durable queue stays and the next wake /
    // hive_listen picks it up). Children are deliberately untouched — their
    // channel is the subagent runtime (hive_send).
    //
    // The wake message reuses dsh's existing cross-agent relay producer
    // (`{ kind: "agent-message", form: "relay", senderSessionId }` — the same
    // source the subagent runtime's sendMessage writes), so the session log,
    // projections, and the GUI render it with zero new persistence surface.
    ctx.on("hivemind/message", (msg, filename): undefined => {
      const row = peerByKey(this.directory, msg.recipient)
      if (row === undefined || row.kind !== "peer") return
      const agents = optionalService<{
        get(id: string): { followup: (m: unknown) => void; status?: string } | undefined
        resume(options: { resumeSessionId: string; setup?: (agentCtx: unknown) => Promise<unknown> }): Promise<{ agent: { followup: (m: unknown) => void } }>
      }>(this.ctx, "agents")
      const horn = optionalService<{
        read(capabilityName: string, groupId?: string): Array<{ file: string; msg: unknown }>
        markDelivered(recipient: string, file: string): boolean
      }>(this.ctx, "hivemind")
      if (agents === undefined) return // queued — no agents service in this composition
      const admit = async (): Promise<number> => {
        let agent = agents.get(row.childId)
        if (agent !== undefined) {
          // Resident single-mail admit (the normal live path).
          admitOne(agent, msg, filename)
          return 1
        }
        // Cold peer: resume the persisted session (mounting its recorded
        // preset, mirroring the ApiSession resume path) and drain the whole
        // still-pending mailbox in dispatch order — the resume itself is the
        // turn-start mechanism, and every queued mail rides the same wake.
        // The preset source discipline (WI-123, live finding: peer/wi124-
        // close-verb turn 2): the peer row's `preset` (written at spawn) is
        // the fast source; rows spawned before that field existed fall back
        // to the session's OWN record — projections.values.agentPreset, the
        // exact read dsh's ApiSession resume path makes (`presetForObservation`),
        // header.agentPreset as the unprojected fallback. Resuming WITHOUT a
        // mount is the bug itself: the resumed context is unbound, the gate
        // reads a non-role composition and denys the whole census — so the
        // no-preset degenerate case logs LOUDLY (it would leave a role bosun
        // masked and blind), never silently.
        const presets = optionalService<{ mount(ctx: unknown, id: string): Promise<unknown> }>(this.ctx, "agentPresets")
        const coldPreset = row.preset ?? (await this.recordedPeerPreset(row.childId))
        if (presets !== undefined && coldPreset === undefined) {
          ctx.logger.warn?.(
            "[evolution] cold peer wake skipped its preset remount — no preset on the ledger row and none recoverable from the persisted session; " +
              "if this peer is a HELM role composition the dormant gate will mask its census (hive_signal/hive_listen refuse as unknown tools). " +
              "Renormalize by re-spawning (helm_peer_spawn writes the preset onto the row) or by one round-trip while the peer is resident.",
            { peer: row.childId, mail: row.mail ?? row.childId },
          )
        }
        const setup =
          presets && coldPreset
            ? async (agentCtx: unknown) => {
                await presets.mount(agentCtx, coldPreset)
              }
            : undefined
        const handle = await agents.resume({ resumeSessionId: row.childId, ...(setup ? { setup } : {}) })
        agent = handle.agent
        return admitMailbox(horn, agent, row.mail ?? row.childId, msg, filename)
      }
      const admitOne = (
        agent: { followup: (m: unknown) => void },
        mail: { sender: string; type: string; content: string },
        file: string,
      ): void => {
        const senderSession = peerByKey(this.directory, mail.sender)?.childId
        const header = `[HELM peer mail from \`${mail.sender}\`${senderSession ? ` (${senderSession})` : ""} · ${mail.type}]`
        agent.followup(
          createMessage({
            role: "user",
            content: [{ type: "text", text: `${header}\n\n${mail.content}` }],
            // The subagent relay producer — persistence-catalog'd, GUI-native.
            source: {
              kind: "agent-message",
              senderSessionId: senderSession ?? "unknown",
              form: "relay",
            } as unknown as { kind: "user" },
          })
        )
        horn?.markDelivered(String(row.mail ?? row.childId), file)
      }
      /** Drain a cold row's pending mailbox: oldest first, plus the triggering mail. */
      const admitMailbox = (
        box: { read(capabilityName: string): Array<{ file: string; msg: unknown }>; markDelivered(recipient: string, file: string): boolean } | undefined,
        agent: { followup: (m: unknown) => void },
        recipient: string,
        trigger: { sender: string; type: string; content: string },
        triggerFile: string,
      ): number => {
        let admitted = 0
        const seen = new Set<string>()
        if (box) {
          for (const entry of box.read(recipient)) {
            const m = entry.msg as { sender?: string; type?: string; content?: string }
            if (typeof m?.content !== "string" || m.content === "") continue
            admitOne(agent, { sender: String(m.sender ?? "unknown"), type: String(m.type ?? "info"), content: m.content }, entry.file)
            seen.add(entry.file)
            admitted++
          }
        }
        if (!seen.has(triggerFile)) {
          admitOne(agent, trigger, triggerFile)
          admitted++
        }
        return admitted
      }
      void admit()
        .then((admitted) => {
          appendPeerMailAudit(this.directory, {
            sessionId: row.childId,
            by: "hivemind/message",
            mailFrom: msg.sender,
            delivered: admitted > 0,
            file: filename,
          })
          ctx.logger.debug?.("[evolution] peer mail admitted", {
            peer: row.childId,
            mail: row.mail,
            from: msg.sender,
            admitted,
          })
        })
        .catch((err) => {
          // Contained: the mail file stays pending (queued), the peer's next
          // live wake or hive_listen picks it up. Never break the emitter.
          ctx.logger.warn?.("[evolution] peer mail admission failed — staying queued", {
            peer: row.childId,
            mail: row.mail,
            file: filename,
            error: err instanceof Error ? err.message : String(err),
          })
        })
      return undefined
    })

    // Best-effort disposer cleanup: a disposed agent's scoped world already
    // unwound its registrations, so the only real job is dropping the held
    // references. Calling the lift either way is harmless (idempotent) per the
    // disposer contract, but nested under try/catch in case a future runtime
    // rejects a disposer on an already-unwound scope.
    ctx.on("agent/disposed", (payload) => {
      const sessionId = String(payload.agent?.session?.id ?? payload.agent?.id ?? "")
      if (!sessionId) return
      for (const map of [this.gateRestrictions, this.dormantSections, this.standingDreamRestrictions, this.dispatchFilterLifts, this.summonDisposers]) {
        const disposer = map.get(sessionId)
        if (disposer === undefined) continue
        try {
          disposer()
        } catch {
          // already unwound with the agent's scoped world
        }
        map.delete(sessionId)
      }
      this.dispatchToolFilters.delete(sessionId)
      this.composedAgents.delete(sessionId)
      this.dreamSurfaceAgents.delete(sessionId)
    })

    // ── Dream-surface auto-close (TOKEN-ECONOMY D4 UX refinement) ────────────
    // hive_dream_complete (the tools package) emits `hive/dream-complete` when
    // a dream completes; the summon-scoped surface has no purpose left, so the
    // session's standing dreamtime partition re-masks NOW — no second /dream
    // keystroke. The pair lives inside THIS plugin family, so the event
    // catalog is pinned by cross-package source scans in
    // test/event-catalog-guard.test.mjs (listener here ⇔ emitter in tools),
    // never assumed to be a dsh-runtime event. Best-effort by construction:
    // /dream stored the session's Agent at open; a resume before completion
    // leaves no entry (the gate's re-publication re-mask is the safety net),
    // and the /dream close branch stays the manual release.
    // The cast is the plugin-internal contract: `hive/dream-complete` is a
    // custom hive/* event (same family as the emits of hive/tick above), not a
    // dsh-runtime event — the Events keyof typing is for runtime events only,
    // and the catalog guard's cross-package pair test pins both sides.
    ;(ctx.on as unknown as (event: string, listener: (payload: unknown) => undefined) => unknown)(
      "hive/dream-complete",
      (payload: unknown): undefined => {
        try {
          const sessionId =
            typeof payload === "string" ? payload : String((payload as { sessionId?: unknown } | undefined)?.sessionId ?? "")
          const agent = this.dreamSurfaceAgents.get(sessionId)
          if (!agent) return undefined
          this.dreamSurfaceAgents.delete(sessionId)
          if (this.standingDreamRestrictions.get(sessionId) === undefined) {
            this.applyStandingRestrictions(sessionId, agent)
          }
        } catch {
          // the manual /dream close remains the fallback for every failure
        }
        return undefined
      },
    )

    // ── Commands (command-summoned lifecycle tools — the WI-037 pattern) ─────
    // dsh commands are MODEL-INVISIBLE by architecture (W-048): a handler runs
    // against the receiving agent without the command ever reaching the model.
    // The HIVE lifecycle stays human-driven (the user invokes /spawn /evolve
    // /dissolve /tick /status; /awaken is the opt-in there of), but the AGENT
    // carries out the lifecycle through proper tools — it must never
    // hand-edit capability/energy files (the WI-036 failure mode the user
    // ruled out), and it must not carry redundant lifecycle tools every turn.
    //
    // The seam: a command handler installs a SCOPED tool on the receiving
    // agent's own context (`agentCtx.tools.register` — per-agent, invisible to
    // every other agent and to all other turns of this one) and then wakes the
    // model with a user message naming the summoned tool. The tool's body
    // performs the mutation AND disposes its own registration, so the tool
    // exists for exactly one turn. The handler never mutates HIVE state
    // itself; it only summons.
    ctx.effect(() => {
      const summon = (
        agent: Agent | undefined,
        command: string,
        registerTool: (agentCtx: import("@deepseek-ai/cordis").Context) => () => void,
        brief: string,
        // WI-093: per-summon overrides for commands whose tool name is not
        // `hive_${command}` (dashes in command names) and whose mutation
        // surface is not .helm/agents/. Defaults preserve the historical
        // text byte-for-byte.
        opts: { toolName?: string; advisory?: string } = {}
      ): { kind: "success"; text: string } | { kind: "error"; text: string } => {
        const toolName = opts.toolName ?? `hive_${command}`
        const advisory = opts.advisory ?? "Do NOT hand-edit files under .helm/agents/ — the tool performs the mutation."
        if (!agent) {
          return {
            kind: "error" as const,
            text: `/${command} needs a live receiving agent (invoke it from a session composer, not a bare CLI).`,
          }
        }
        let disposer: () => void
        // WI-108: lift a stale unfired summon of a PREVIOUS command on this
        // session before mounting the new one (the disposer contract doubles
        // as a no-op for an already-fired summon). Keyed by session id —
        // always derivable here; an empty id degenerates to never-lifting.
        const sessionId = String(agent.session?.id ?? agent.id ?? "")
        const stale = sessionId ? this.summonDisposers.get(sessionId) : undefined
        if (stale) {
          try {
            stale()
          } catch {
            // already unwound with the agent's scoped world
          }
          this.summonDisposers.delete(sessionId)
        }
        try {
          disposer = registerTool(agent.ctx)
        } catch (err) {
          return { kind: "error" as const, text: `/${command}: failed to summon the lifecycle tool: ${String(err)}` }
        }
        // Unfired summons are held HERE for the next summon to lift (and
        // dropped on agent disposal): the tool was registered on the receiving
        // agent's OWN ctx, so it never leaks to other agents; a fired tool
        // retracts itself (WI-037), and an UNFIRED one is replaced by the next
        // lifecycle summon — one live summon per session (WI-108).
        if (sessionId) this.summonDisposers.set(sessionId, disposer)
        agent.followup(
          createMessage({
            role: "user",
            content: [
              {
                type: "text",
                text:
                  `[HIVE /${command}] ${brief}\n\n` +
                  `The scoped lifecycle tool \`${toolName}\` for this command has been summoned into your toolset ` +
                  `FOR THIS TURN ONLY. Call \`${toolName}\` now to carry out the command. ` +
                  `${advisory}`,
              },
            ],
            source: { kind: "user" },
          })
        )
        return {
          kind: "success" as const,
          text: `/${command}: summoned the scoped lifecycle tool into the agent for this turn; the model has been asked to call it.`,
        }
      }

      // ── Lifecycle-command gate (D2) ─────────────────────────────────────────
      // The four lifecycle commands are the working surface of an AWAKENED
      // coordinator. In a dormant session they would work half-gated: state
      // the session cannot see or route (spawned presets, roster edits) with
      // no coordinator doctrine behind it. /awaken is deliberately exempt —
      // it IS the gate opener. No live receiving agent falls through to
      // summon()'s own refusal, preserving the summon-contract error shape.
      // A dormant session gets the scripted move: the user runs /awaken.
      // Depth guard (adjudication from the plan-vs-code audit): a
      // delegationDepth>0 child is a LINEAGE PARTICIPANT (D2), never a
      // coordinator — refusing it as "dormant" would be a lie and letting
      // it through would mutate a roster it will never join (the gate skips
      // depth>0 by design, so a child-flipped registry entry is incoherent
      // state). /awaken carries the same guard: a child cannot self-awaken.
      const requireAwake = (
        inv: { agent?: { session?: { id?: unknown; header?: { delegationDepth?: unknown } } | unknown; id?: unknown; ctx?: unknown } | undefined }
      ): { kind: "error"; text: string } | undefined => {
        const agent = inv.agent as { session?: { id?: unknown; header?: { delegationDepth?: unknown } }; id?: unknown; ctx?: unknown } | undefined
        if (agent) {
          const depth = agent.session?.header?.delegationDepth
          if (typeof depth === "number" && depth > 0) {
            return {
              kind: "error" as const,
              text:
                `HIVE commands belong to top-level sessions — this is a dispatched child (lineage ` +
                `participant, D2): it works the task it was handed and routes coordination through its ` +
                `parent. Run this in a top-level session instead.`,
            }
          }
          // HELM role presets (§2.4): a role-composed session is governed by
          // the @hive/dsh-helm/role-gate — the HIVE dormant world does not
          // apply to it, and none of these commands may install doctrine or
          // masks that fight the role census.
          if (this.isRoleComposed(agent)) {
            return {
              kind: "error" as const,
              text:
                `This session runs under a HELM role preset (${this.composedPresetOf(agent)}) — the ` +
                `HIVE coordination/dormant surface does not apply here (the session is governed by ` +
                `the HELM role gate).`,
            }
          }
        }
        const sessionId = agent ? String(agent.session?.id ?? agent.id ?? "") : ""
        if (!sessionId) return undefined
        if (isAwakened(this.directory, sessionId)) return undefined
        return {
          kind: "error" as const,
          text:
            `HIVE is dormant in this session — the coordination surface needs /awaken first ` +
            `(the user runs it; the flip loads the coordinator doctrine and the full toolkit). ` +
            `This command was refused rather than left half-gated (D2).`,
        }
      }

      const d1 = ctx.commands.register({
        name: "tick",
        description: "Run the HIVE energy tick now (decay unused, boost used capabilities) via a turn-scoped helm_tick tool.",
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          return summon(
            inv.agent,
            "tick",
            (agentCtx) =>
              this.registerLifecycleTool(agentCtx, "hive_tick", "Run the HIVE energy tick now.", () => {
                const { results, warnings, skipped } = this.tick()
                if (skipped) return "Energy tick skipped (already ran today, or no capability usage recorded)."
                const lines = results.map(
                  (r) => `${r.wasUsed ? "▲" : "▼"} ${r.name}: ${r.oldEnergy} → ${r.newEnergy}`
                )
                if (warnings.length > 0) {
                  lines.push("", `⚠ below dissolve threshold: ${warnings.map((w) => w.name).join(", ")}`)
                }
                this.ctx.emit("hive/tick", results)
                return lines.join("\n")
              }),
            "Run the energy tick: decay capabilities unused since the last tick, boost the used ones, and report the result."
          )
        },
      })

      const d2 = ctx.commands.register({
        name: "spawn",
        description: "Manifest a new HIVE capability preset via a turn-scoped helm_spawn tool.",
        input: { hint: "<name> — <description>" },
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          const raw = inv.rawInput.trim()
          const m = raw.match(/^([a-z0-9][a-z0-9-]*)\s*[—-]\s*(.+)$/i)
          if (!m) {
            return { kind: "error" as const, text: "Usage: /spawn <name> — <description>  (lowercase, digits, dashes)" }
          }
          const [, name, description] = m as [string, string, string]
          return summon(
            inv.agent,
            "spawn",
            (agentCtx) =>
              this.registerLifecycleTool(
                agentCtx,
                "hive_spawn",
                "Manifest the requested HIVE capability preset (preset dir + energy ledger at 50). " +
                  "Pass a structured `persona` carrying the method the capability will live by — " +
                  "What This Enables / Activation Triggers / Operating Protocol / Self-Modification Protocol / " +
                  "Boundaries / Evolution History (the OpenCode capability template; enables + triggers are " +
                  "REQUIRED when a persona is given, empty sections are dropped). A quick spawn WITHOUT a " +
                  "persona stays valid, but it leaves the coordinator nothing to read for its use-vs-spawn " +
                  "decision — the method IS the capability. An invalid persona shape consumes nothing:" +
                  " the summon stays armed for the corrected re-call (no new approval needed).",
                // WI-074 secondary (analogous refusal paths): the same
                // consumption semantics as the awaken batch summon. The
                // persona-shape refusal is correctable (re-author, re-call) so
                // it keeps the summon armed; a name-guard refusal (duplicate,
                // reserved) has NO corrected retry through THIS summon — the
                // name is this command's argument, not a tool-arg — so it is
                // recorded as a terminal, summon-spending outcome.
                (args): SummonOutcome => {
                  const rec = (args ?? {}) as { persona?: unknown; model_tier?: unknown }
                  // D1: optional tier — same validation grammar as the awaken
                  // batch's per-entry field (refuse correctably on nonsense;
                  // absent inherits).
                  let modelTier: ModelTier | undefined
                  if (rec.model_tier !== undefined && rec.model_tier !== null && rec.model_tier !== "") {
                    if (typeof rec.model_tier !== "string" || !(MODEL_TIERS as readonly string[]).includes(rec.model_tier)) {
                      return {
                        consumed: false,
                        text:
                          `✗ refused (payload): model_tier must be one of ${MODEL_TIERS.join(", ")} — never a model route ` +
                          `(routes belong to the deployment's modelRoutes table). Nothing was manifested.`,
                      }
                    }
                    modelTier = rec.model_tier as ModelTier
                  }
                  let persona: CapabilityPersona | undefined
                  try {
                    persona = parseCapabilityPersona(rec.persona)
                  } catch (err) {
                    return {
                      consumed: false,
                      text:
                        `✗ refused (payload): ${err instanceof Error ? err.message : String(err)}\n` +
                        `✗ canonical persona shape is { enables: string, triggers: string, protocol?: string, ` +
                        `selfModification?: string, boundaries?: string, history?: string } — ` +
                        "\`enables\` + \`triggers\` are REQUIRED whenever a persona is given; empty sections are dropped. " +
                        "Nothing was manifested; the /spawn payload was not processed.",
                    }
                  }
                  try {
                    const dir = this.spawn(name, description, persona, modelTier)
                    return {
                      consumed: true,
                      text: `Capability \`${name}\` manifested at ${dir} (energy 50${modelTier ? `, tier ${modelTier}` : ""}). Dispatch it with helm_crew_dispatch (capability "${name}").`,
                    }
                  } catch (err) {
                    return {
                      consumed: true,
                      text:
                        `Refusal recorded: ${err instanceof Error ? err.message : String(err)} — nothing was manifested. ` +
                        `The summon is consumed and retracted: this command's capability name cannot be re-targeted by ` +
                        `re-calling, so a corrected /spawn run (different name) or dissolving the existing capability ` +
                        `first is the path forward.`,
                    }
                  }
                },
                SPAWN_PARAMETERS,
                { consumeOnVerdict: true }
              ),
            `Manifest a new capability: name \`${name}\`, description "${description}". ` +
              `Author its persona first (the method sections above), then call the summoned tool with the persona ` +
              `object. A refused call does not consume the summon — correct the payload and re-call; the summon ` +
              `retracts once the capability manifests. Omitting the persona is allowed only for a deliberate quick spawn.`
          )
        },
      })

      const d3 = ctx.commands.register({
        name: "dissolve",
        description: "Return a HELM capability to the harbor (archive its preset) via a turn-scoped helm_dissolve tool.",
        input: { hint: "<name>" },
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          const name = inv.rawInput.trim()
          if (!name) return { kind: "error" as const, text: "Usage: /dissolve <name>" }
          return summon(
            inv.agent,
            "dissolve",
            (agentCtx) =>
              this.registerLifecycleTool(
                agentCtx,
                "hive_dissolve",
                "Dissolve the named HELM capability (archive preset + ledger under agents/dissolved/ — the harbor).",
                () => {
                  this.dissolve(name)
                  return `Capability \`${name}\` dissolved → archived under agents/dissolved/. The harbor remembers.`
                }
              ),
            `Dissolve the capability \`${name}\`: return it to the harbor.`
          )
        },
      })

      // ── WI-108: the mutation-apply path ─────────────────────────────────────
      // /evolve is no longer analysis-only. The ONE operator keystroke summons
      // TWO turn-scoped tools: `hive_evolve` (the analysis — roster + energy +
      // the mutation queue from .helm/agents/hive-mutations.json,
      // read-only) and `hive_evolve_apply` (the executor). Commands are
      // MODEL-INVISIBLE (W-048) — the operator typed /evolve, and their
      // approval of a mutation this turn is relayed by the coordinator into
      // the executor call; only mutations recorded/approved under operator
      // sanction apply, the executor verifies the END-STATE (W-047) before
      // reporting success, and refusal verdicts write nothing.
      const d4 = ctx.commands.register({
        name: "evolve",
        description:
          "Show the HIVE roster, energy and the mutation queue, and run the evolution analysis (turn-scoped helm_evolve); operator-approved charter mutations execute via the helm_evolve_apply executor in the same summon.",
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          return summon(
            inv.agent,
            "evolve",
            (agentCtx) => {
              // WI-108: BOTH tools ride this summon (the disposer below lifts
              // whatever a previous summon left unfired on this session).
              const d1 = this.registerLifecycleTool(
                agentCtx,
                "hive_evolve",
                "Return the current HIVE capability roster, energy state, and the mutation queue (proposed/approved/voided records pending in hive-mutations.json). Read-only.",
                () => this.evolveAnalysis()
              )
              const d2 = this.registerLifecycleTool(
                agentCtx,
                "hive_evolve_apply",
                "Apply ONE operator-approved charter mutation to its target capability: verifies the queue record and the operator-approval evidence, integrates the approved text VERBATIM into the capability's persona, verifies the written end-state (re-read + live roster) before reporting, and records the applied transition in hive-mutations.json. Refusals (missing/unapproved/mismatched/double-apply) write NOTHING.",
                (args) => this.evolveApply(args),
                EVOLVE_APPLY_PARAMETERS,
                { consumeOnVerdict: true }
              )
              return () => {
                d1()
                d2()
              }
            },
            "Run the evolution analysis: call the summoned tool for the live roster and the mutation queue, then report state, gaps, and any spawn/mutate/dissolve proposals. " +
              "If the operator confirmed a pending mutation this turn (or points at an approved-but-unapplied record and its archived approval), execute it with `helm_evolve_apply` — carrying the operator's approval words verbatim — and report the executor's verification."
          )
        },
      })

      // ── /awaken (T2 / D1) ─────────────────────────────────────────────────
      // The activation flip. dsh commands are user-invoked and MODEL-INVISIBLE
      // (W-048), so /awaken is the only allowed chokepoint: the handler owns
      // ALL post-flip plumbing (D1) — registry write, restriction + dormant-
      // explainer lift, scoped doctrine registration, board stub, dossier,
      // the turn-scoped batch summon, and the brief. It never touches
      // capability/energy files itself (WI-036/037: the summoned tool is the
      // only mutation path).
      //
      // Section-collision note (why a SECOND disposer Map exists): the dormant
      // explainer was registered in the agent's SCOPED world at created time
      // and stays until the agent disposes. Scoped sections shadow by name and
      // ours differ, so registering doctrine WITHOUT dropping `hive:dormant`
      // would render BOTH. The handler therefore lifts the dormant section and
      // the tool restriction together, then registers doctrine in the same
      // scoped world. On cold resume agent/created re-fires into a fresh
      // scoped world and the gate re-applies the correct single section from
      // the registry — no extra mechanism.
      const d5 = ctx.commands.register({
        name: "awaken",
        description: "Awaken this session as the Helmsman — the orchestrator persona at the Helm station of HELM (registry flip, doctrine, summon the turn-scoped helm_awaken_spawn tool).",
        input: { hint: "[context — what you are working on; a hint for the awakening dossier]" },
        // async: the B5 board seam awaits autoRegister; the command runtime
        // awaits the handler either way (B5 harness drives it with await).
        handler: async (inv) => {
          if (!inv.agent) {
            return {
              kind: "error" as const,
              text: `/awaken needs a live receiving agent (invoke it from a session composer, not a bare CLI).`,
            }
          }
          const agent = inv.agent
          const raw = inv.rawInput.trim()
          // Depth guard (see requireAwake's adjudication note): a dispatched
          // child cannot self-awaken — the gate would skip its registry entry
          // forever, leaving coherent-looking but dead state.
          {
            const depth = agent.session?.header?.delegationDepth
            if (typeof depth === "number" && depth > 0) {
              return {
                kind: "error" as const,
                text:
                  `/awaken belongs to top-level sessions — this is a dispatched child (lineage ` +
                  `participant, D2). It was awakened BY its dispatch, not by a command; route ` +
                  `coordination through the parent session.`,
              }
            }
          }
          // HELM role presets (§2.4): a role composition is governed by the
          // HELM role gate; the dormant-flip machinery must not apply to it.
          if (this.isRoleComposed(agent)) {
            return {
              kind: "error" as const,
              text:
                `/awaken does not apply to a HELM role composition (${this.composedPresetOf(agent)}): ` +
                `that surface is governed by the HELM role presets, not the HIVE dormant world.`,
            }
          }
          // Same stub-defensive session read as the gate (runtime face always
          // carries `session.id`; fakes must provide it).
          const sessionId = String(agent.session?.id ?? agent.id)
          if (!sessionId) {
            return { kind: "error" as const, text: "/awaken: the receiving agent has no resolvable session id." }
          }

          // ── RE-AWAKEN branch (D1: one-time flip; re-running = analysis) ──
          if (isAwakened(this.directory, sessionId)) {
            const dossier = `${composeEcosystemSnapshot(this.snapshotSource())}\n\n### Awaken input\n\n  ${raw || "(none)"}`
            let disposer: () => void
            try {
              // The EXISTING per-turn roster tool, re-summoned for this turn.
              disposer = this.registerLifecycleTool(
                agent.ctx,
                "hive_evolve",
                "Return the current HIVE capability roster and energy state.",
                () => this.buildRoster()
              )
            } catch (err) {
              return { kind: "error" as const, text: `/awaken: failed to summon the analysis tool: ${String(err)}` }
            }
            const brief = fillBrief(REAWAKEN_BRIEF, { dossier, summonName: "hive_evolve" })
            agent.followup(
              createMessage({
                role: "user",
                content: [{ type: "text", text: brief }],
                source: { kind: "user" },
              })
            )
            return {
              kind: "success" as const,
              text: "/awaken: already awakened — no state change. The re-awakening analysis (evolution-style gap analysis) has been handed to the agent with a turn-scoped helm_evolve tool.",
            }
          }

          // ── FULL FLIP (order fixed by the migration plan) ─────────────────
          // (1) The registry write — the single durable fact of the flip.
          //     Everything scoped below re-applies from this on cold resume.
          const coordinatorName = String((agent.session as { header?: { agentPreset?: string } } | undefined)?.header?.agentPreset ?? "unknown")
          recordAwakened(this.directory, sessionId, coordinatorName, raw)
          // (2) Lift this session's held gate disposers: the tool restriction
          //     AND the dormant explainer section (see the collision note).
          for (const map of [this.gateRestrictions, this.dormantSections]) {
            const disposer = map.get(sessionId)
            if (disposer !== undefined) {
              try {
                disposer()
              } catch {
                // scoped world already unwound it
              }
              map.delete(sessionId)
            }
          }
          // (3) Doctrine NOW, in this agent's scoped world — the very next
          //     assembly carries it. Not re-registered per turn (the scoped
          //     section persists; a duplicate registration would throw).
          agent.ctx?.systemPrompt?.section({
            name: "hive:doctrine",
            order: 55,
            text: () => COORDINATOR_DOCTRINE,
          })
          // (3b) Standing dream-surface mask (TOKEN-ECONOMY D4) — the same
          //     restriction the gate applies on every publication, applied
          //     here too because the flip does not republish the agent: the
          //     DREAMTIME partition pops onto the surface only via /dream.
          this.applyStandingRestrictions(sessionId, agent)
          // (4) Board auto-register — the EXACT junction where the OpenCode
          //     plugin called autoRegister() for the new coordinator
          //     (src/tools.ts hive_awaken handler, step 4 of the flip).
          //     D4: group_id := self (the session's id). Title = the raw
          //     /awaken input trimmed, else `Session <id>` — the original's
          //     "un-needed → Session <id>" fallback, unchanged. Belt-and-
          //     braces top-level guard mirrors the handler's own child refusal
          //     (the original gated on !parentID && !isCapabilitySession).
          //     The flip NEVER fails on board trouble: any throw is warn-
          //     logged and becomes a non-fatal note in BOTH outcome surfaces
          //     (the brief — the only model-visible channel, W-048 — and this
          //     command's returned text, the user GUI feedback that replaced
          //     the original tool-return boardNote).
          let boardNote = ""
          {
            const depthHere = (agent.session as { header?: { delegationDepth?: unknown } } | undefined)?.header?.delegationDepth
            if (typeof depthHere === "number" && depthHere > 0) {
              boardNote = "Board: skipped — delegated sessions cannot own work items (D5); ownership belongs to the top-level coordinator."
            } else {
              try {
                const title = raw.trim() ? raw.trim() : `Session ${sessionId}`
                const reg = await autoRegister(this.directory, sessionId, sessionId, title)
                if (reg.action === "registered") {
                  boardNote = `Board: registered work item ${reg.item.id} — "${reg.item.title}" (session-first; this session owns it; helm_chart_list shows it).`
                } else {
                  // W-049: name the outcome so the model can act on it.
                  boardNote = `Board: no new work item — outcome ${reg.action}${reg.item?.id ? ` (existing item ${reg.item.id})` : ""}.`
                }
              } catch (err) {
                this.ctx.logger.warn?.("[board] awaken auto-register failed", { error: String(err), sessionId })
                boardNote =
                  "Board: auto-register could not run for this awaken (board subsystem reported an error; the flip itself is unaffected — " +
                  "check the board root, or file later with helm_chart_create)."
              }
            }
          }
          // (5) The dossier: ecosystem snapshot + the raw /awaken input + the
          //     board outcome — the board note rides the dossier block so it
          //     reaches the model through the ONLY model-visible channel
          //     (W-048); fillBrief's own placeholders are untouched.
          const dossier = `${composeEcosystemSnapshot(this.snapshotSource())}\n\n### Awaken input\n\n  ${raw || "(none)"}\n\n### Board\n\n  ${boardNote || "(no board outcome)"}`
          // (6) Summon the turn-scoped batch tool (self-retracts after the
          //     first call, like every lifecycle summon).
          let spawnDisposer: () => void
          try {
            spawnDisposer = this.registerLifecycleTool(
              agent.ctx,
              "hive_awaken_spawn",
              "Manifest the approved HIVE capabilities from this awakening." +
                " Pass the full approved list in ONE call: each entry becomes a capability preset" +
                " (name, description, and — recommended — a structured persona: What This Enables /" +
                " Activation Triggers / Operating Protocol / Self-Modification Protocol / Boundaries /" +
                " Evolution History). `enables` and `triggers` are required when a persona is given." +
                " A call whose entries all refuse with correctable errors (missing name/description," +
                " invalid persona shape, or an absent/non-array `capabilities`) consumes nothing:" +
                " the summon stays armed — fix every ✗ line and re-call with the corrected payload;" +
                " no new user approval is needed. An empty `capabilities: []` records an explicit" +
                " decline and consumes the summon. The summon retracts once any entry manifests" +
                " or a decline is recorded.",
              (args) => this.spawnBatch(args),
              AWAKEN_SPAWN_PARAMETERS,
              // WI-074: refusal is not consumption — the batch summon's body
              // returns consumption verdicts (E1/E2; zero-arg summons stay on
              // the unconditional finally-retraction pattern).
              { consumeOnVerdict: true }
            )
          } catch (err) {
            return { kind: "error" as const, text: `/awaken: failed to summon the batch spawn tool: ${String(err)}` }
          }
          // (7) The awaken brief — user-role followup with dossier + summon
          //     name filled in. The dream-recall mandate lives in the asset.
          const brief = fillBrief(AWAKEN_BRIEF, { dossier, summonName: "hive_awaken_spawn" })
          agent.followup(
            createMessage({
              role: "user",
              content: [{ type: "text", text: brief }],
              source: { kind: "user" },
            })
          )
          return {
            kind: "success" as const,
            text: `/awaken: HIVE awakened for session ${sessionId}. Registry recorded, hive tools lifted, coordinator doctrine registered, turn-scoped helm_awaken_spawn summoned — the awaken brief has been handed to the agent. ${boardNote}`,
          }
        },
      })

      // ── /status (T6 / D8 item 2) ─────────────────────────────────────────
      // The coordinator's VIEW command — the only textual energy view after
      // the D5 decision retired hand-drawn state displays in favor of future
      // panels. Read-only: it summons the same turn-scoped pattern as the
      // mutating lifecycle commands (WI-037), but its tool performs no
      // mutation at all — it returns composeEcosystemSnapshot output, the
      // EXACT composer /awaken's dossier and the re-awaken analysis read (one
      // snapshot shape, three consumers — a status view that drifted from the
      // dossier would promise a roster the flip then contradicts).
      const d6 = ctx.commands.register({
        name: "status",
        description: "View the HELM ecosystem — the crew manifest with energies, the harbor (dissolved), and the last tick — via a turn-scoped read-only helm_crew_status tool.",
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          return summon(
            inv.agent,
            "status",
            (agentCtx) =>
              this.registerLifecycleTool(
                agentCtx,
                "hive_status",
                "Return the HELM ecosystem dossier — the crew manifest (active capabilities) with energies, the harbor (dissolved capabilities), and the last tick. Read-only: it changes nothing.",
                () => composeEcosystemSnapshot(this.snapshotSource())
              ),
            "Show the HELM ecosystem state: call helm_crew_status, then relay the crew manifest, the harbor, and the last tick. Add one-line observations if any are obvious (decay watchdogs, empty crew manifest) — no invented data."
          )
        },
      })

      // ── /dream (TOKEN-ECONOMY D4) ──────────────────────────────────────────
      // The dream-surface TOGGLE for the awakened coordinator. The dreamtime
      // partition (DREAMTIME_SUMMONED_TOOLS) is RESTRICTED from the standing
      // surface (the gate and the flip apply it); /dream lifts it for the
      // dream session.
      // The surface CLOSES ITSELF when a dream completes: the tools package's
      // hive_dream_complete emits `hive/dream-complete` and the listener below
      // re-applies the standing mask (post-smoke UX refinement — the manual
      // second keystroke was ceremony). /dream keeps its close branch as the
      // manual release (and re-open for a second dream); cold-resumed
      // mid-dream sessions rely on the gate's re-publication re-mask.
      // Commands are model-invisible (W-048).
      const d7 = ctx.commands.register({
        name: "dream",
        description: "Open (or close) the dream surface: lift (or re-apply) the standing restriction over the dreamtime tools for this awakened session.",
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          // Top-level only (same guarantee the flip enforces — a child is a
          // lineage participant and never a coordinator surface owner).
          const depth = (inv.agent as { session?: { header?: { delegationDepth?: unknown } } } | undefined)?.session?.header?.delegationDepth
          if (typeof depth === "number" && depth > 0) {
            return {
              kind: "error" as const,
              text: "/dream belongs to the top-level coordinator session — this is a dispatched child (lineage participant, D2).",
            }
          }
          const sessionId = String(inv.agent.session?.id ?? inv.agent.id)
          const restrictOn = this.standingDreamRestrictions.get(sessionId)
          if (restrictOn === undefined) {
            // Surface already OPEN (or never masked — e.g. installed without
            // the dream plugins): treat as close-if-openable. Re-applying the
            // mask keeps the toggle total and idempotent.
            this.dreamSurfaceAgents.delete(sessionId)
            this.applyStandingRestrictions(sessionId, inv.agent)
            const nowOn = this.standingDreamRestrictions.get(sessionId)
            if (nowOn === undefined) {
              return {
                kind: "success" as const,
                text: "/dream: the standing dream mask is not in effect for this session (no restriction to re-apply — install without the dream plugins?), nothing changed. The dream tools are already usable if present.",
              }
            }
            return {
              kind: "success" as const,
              text: "/dream: dream surface CLOSED — the dreamtime tools are restricted again from the standing surface. The dream session is archive-side: state on disk, nothing lost.",
            }
          }
          // OPEN: lift the standing restriction; the dreamtime tools become
          // resolvable on this session's scope.
          try {
            restrictOn()
          } catch {
            // a scoped world that already unwound — the lift is then a no-op
          }
          this.standingDreamRestrictions.delete(sessionId)
          this.dreamSurfaceAgents.set(sessionId, inv.agent)
          // Agent-experience diet: the toolset change is self-evident to the
          // model (the tools ping), so the followup carries intent, not an
          // inventory.
          inv.agent?.followup?.(
            createMessage({
              role: "user",
              content: [
                {
                  type: "text",
                  text:
                    `[HIVE /dream] Dream surface open: the dreamtime tools are live until the dream completes ` +
                    `— start with the dreamtime skill. helm_dream_complete closes the surface; ` +
                    `/dream releases it early or summons it again.`,
                },
              ],
              source: { kind: "user" },
            })
          )
          return {
            kind: "success" as const,
            text: "/dream: dream surface open — the dreamtime tools are live until the dream completes; helm_dream_complete closes the surface, /dream releases it early or summons it again.",
          }
        },
      })

      // ── /board-close, /board-release, /board-reopen (WI-093) ─────────────
      // The user-invocable board-transition family (user decision
      // 2026-10-14): same UX as /awaken and /dream — a command on THIS seam,
      // NOT new model-facing hive_board_* tools (B4's 8-verb surface stays
      // frozen; these are turn-scoped summons gated by requireAwake, the
      // WI-037 pattern). The store's transition module (B2) had
      // close/release-compiled-but-uncalled since the old viewer retired;
      // WI-083's SESSION_OWNS_OTHER deadlock (a dream-promoted done item
      // still owned by its finished session) is the release verb's target.
      //
      // Consumption semantics follow WI-074's grammar with ONE refinement
      // (pinned by test): a refusal whose state-intent ALREADY HOLDS is a
      // no-op, not a refusal — ALREADY_DONE on close, ALREADY_IN_PROGRESS +
      // NOT_DONE on reopen, NOT_OWNED on release consume as plain reports
      // (nothing to correct). Refusals a CORRECTED re-call could satisfy arm
      // the summon (NOT_FOUND id typo, wrong-owner ownership gates, not
      // id-shaped args, `to` on a done release). SESSION_RELEASED is
      // explicitly terminal (the tombstone is history — §5.5): it consumes.
      const boardSessionId = (agent: Agent | undefined): string =>
        String(agent ? (agent.session?.id ?? agent.id) : "")
      // The advisory line these three pass to summon(): the mutation surface
      // is the board store, not the agents dir.
      const BOARD_ADVISORY =
        "Do NOT hand-edit files under .helm/board/ — the tool performs the mutation."
      // "/board-close WI-024 reason here" → { id: "WI-024", rest: "reason here" };
      // a first token that is NOT a WI id stays with the text (a bare reason).
      const parseBoardArgs = (raw: string): { id?: string; rest: string } => {
        const text = raw.trim()
        const m = text.match(/^(\S+)\s*([\s\S]*)$/)
        if (!m) return { rest: "" }
        const norm = normaliseItemId(m[1]!)
        return norm ? { id: norm, rest: m[2]!.trim() } : { rest: text }
      }

      const d8 = ctx.commands.register({
        name: "board-close",
        description:
          "Close a hive-board work item as DONE WITHOUT A DREAM (§5.4 escape hatch, badged on the item) via a turn-scoped helm_chart_close tool; the reason line is recorded verbatim on the transition entry.",
        input: { hint: "[<WI-id>] [reason — the line recorded on the transition]" },
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          const sessionId = boardSessionId(inv.agent)
          const parsed = parseBoardArgs(inv.rawInput)
          return summon(
            inv.agent,
            "board-close",
            (agentCtx) =>
              this.registerLifecycleTool(
                agentCtx,
                "hive_board_close",
                "Close the named hive-board work item: status → done, badged done_without_dream (§5.4 — no dream, no artifacts, never silent in the history). " +
                  "Omit `id` to target the item THIS session owns (the 1:1 bind). " +
                  "Pass the `reason` VERBATIM from the command brief — it is recorded on the appended transition entry. " +
                  "A refused call does not consume this summon: correct the args and re-call. When the item is already done the summon is spent (nothing to correct).",
                // WI-074 gating: correctables arrive as verdicts.
                (args): Promise<SummonOutcome> =>
                  this.boardCloseVerdict({ sessionId, parsedId: parsed.id, parsedReason: parsed.rest, args }),
                {
                  id: { type: "string", description: "Work item id, e.g. WI-024 (case/zero-padding forgiven). Omit to default to this session's own item." },
                  reason: { type: "string", description: "The close reason line — recorded verbatim on the transition entry." },
                },
                { consumeOnVerdict: true }
              ),
            parsed.id
              ? `Close board work item ${parsed.id} as done-without-dream${parsed.rest ? ` — user's reason: "${parsed.rest}"` : ""}. Pass id:"${parsed.id}"${parsed.rest ? ` and reason:${JSON.stringify(parsed.rest)}` : ""}.`
              : `Close this session's own board work item as done-without-dream${parsed.rest ? ` — user's reason: "${parsed.rest}"` : ""}. Omit id to target this session's 1:1 item${parsed.rest ? `; pass reason:${JSON.stringify(parsed.rest)}` : ""}.`,
            { toolName: "hive_board_close", advisory: BOARD_ADVISORY }
          )
        },
      })

      const d9 = ctx.commands.register({
        name: "board-release",
        description:
          "Release a hive-board work item's ownership: un-own, tombstone the released session into released_sessions[], re-stamp spec_hash — via a turn-scoped helm_chart_release tool. The unblock for a done-but-still-owned item (WI-083) and for zombie in_progress rows.",
        input: { hint: "[<WI-id>] [todo|backlog — the column for an in_progress item, default todo]" },
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          const sessionId = boardSessionId(inv.agent)
          const parsed = parseBoardArgs(inv.rawInput)
          const first = parsed.rest.split(/\s+/)[0] ?? ""
          const restAfterTo = parsed.rest.slice(first.length).trim()
          const to = parsed.rest && (first === "todo" || first === "backlog") ? first : undefined
          const note = to ? restAfterTo : parsed.rest
          return summon(
            inv.agent,
            "board-release",
            (agentCtx) =>
              this.registerLifecycleTool(
                agentCtx,
                "hive_board_release",
                "Release a hive-board work item's OWNERSHIP: owner_session + group_id cleared, the owning session tombstoned into released_sessions[] (§5.5 — history, not forgotten), spec_hash re-stamped from the current body. " +
                  "An in_progress item also moves to `to` (todo default, backlog option) — the true-demote; a DONE item's status is left alone (a release never redefines how work finished). " +
                  "Omit `id` to target the item THIS session owns (the 1:1 bind). This is an operator verb: it may release another session's claim — the receipt names the released session. " +
                  "A refused call that a corrected re-call could satisfy does not consume this summon; an un-owned item consumes it (nothing to release).",
                (args): Promise<SummonOutcome> =>
                  this.boardReleaseVerdict({
                    sessionId,
                    parsedId: parsed.id,
                    parsedTo: to,
                    parsedNote: note,
                    args,
                  }),
                {
                  id: { type: "string", description: "Work item id, e.g. WI-024 (case/zero-padding forgiven). Omit to default to this session's own item." },
                  to: { type: "string", enum: ["todo", "backlog"], description: "Target column for an in_progress item (todo default). A done item refuses `to` — its status is history." },
                  note: { type: "string", description: "Optional free text recorded on the appended transition entry." },
                },
                { consumeOnVerdict: true }
              ),
            parsed.id
              ? `Release board work item ${parsed.id}${to ? ` to ${to}` : ""}${note ? ` — user's note: "${note}"` : ""}. Pass id:"${parsed.id}"${to ? `, to:"${to}"` : ""}${note ? `, note:${JSON.stringify(note)}` : ""}.`
              : `Release this session's own board work item${to ? ` to ${to}` : ""}${note ? ` — user's note: "${note}"` : ""}. Omit id to target this session's 1:1 item${to ? `; pass to:"${to}"` : ""}${note ? `; pass note:${JSON.stringify(note)}` : ""}.`,
            { toolName: "hive_board_release", advisory: BOARD_ADVISORY }
          )
        },
      })

      const d10 = ctx.commands.register({
        name: "board-reopen",
        description:
          "Reopen a done hive-board work item (done → in_progress, ownership per WI-069's rule) via a turn-scoped helm_chart_reopen tool. Tombstones in released_sessions[] are respected — a released session cannot re-own.",
        input: { hint: "[<WI-id>] [note — free text recorded on the transition]" },
        handler: (inv) => {
          const gate = requireAwake(inv)
          if (gate) return gate
          const sessionId = boardSessionId(inv.agent)
          const parsed = parseBoardArgs(inv.rawInput)
          return summon(
            inv.agent,
            "board-reopen",
            (agentCtx) =>
              this.registerLifecycleTool(
                agentCtx,
                "hive_board_reopen",
                "Reopen a DONE hive-board work item: status → in_progress, the done_without_dream badge cleared. " +
                  "Ownership settles by WI-069's rule — the acting session's own item reopens in place; an UN-OWNED item is ADOPTED (owner_session + group_id stamped together) when this session owns nothing else and is refused naming its other item otherwise; an item owned by ANOTHER session is refused naming the blocking owner (/board-release it first). " +
                  "A released_sessions[] tombstone on this item for this session is TERMINAL: the summon is consumed, not corrected. " +
                  "Omit `id` to target the item THIS session owns (the 1:1 bind).",
                (args): Promise<SummonOutcome> =>
                  this.boardReopenVerdict({ sessionId, parsedId: parsed.id, parsedNote: parsed.rest, args }),
                {
                  id: { type: "string", description: "Work item id, e.g. WI-019 (case/zero-padding forgiven). Omit to default to this session's own item." },
                  note: { type: "string", description: "Optional free text recorded on the appended transition entry." },
                },
                { consumeOnVerdict: true }
              ),
            parsed.id
              ? `Reopen board work item ${parsed.id}${parsed.rest ? ` — user's note: "${parsed.rest}"` : ""}. Pass id:"${parsed.id}"${parsed.rest ? `, note:${JSON.stringify(parsed.rest)}` : ""}.`
              : `Reopen this session's own board work item, if it is done${parsed.rest ? ` — user's note: "${parsed.rest}"` : ""}. Omit id to target this session's 1:1 item${parsed.rest ? `; pass note:${JSON.stringify(parsed.rest)}` : ""}.`,
            { toolName: "hive_board_reopen", advisory: BOARD_ADVISORY }
          )
        },
      })

      return () => { d1(); d2(); d3(); d4(); d5(); d6(); d7(); d8(); d9(); d10() }
    })

    // ── Capability dispatch (the Phase-5 seam) ────────────────────────────────
    // The coordinator-facing dispatch tool: ONE tool, TWO address forms
    // (capability/<name> for workspace workers, builtin/<id> for plugin-owned
    // agents), TWO shapes (resident background child = the worker shape;
    // one-shot = synchronous consult returning the output inline), ONE
    // always-starts-new rule (continuation of an existing child goes through
    // send_message to its durable id — the echo text and the tool docs teach
    // this). Dreamcatcher dispatches are read-only by construction (I-070
    // caller-side toolFilter) and carry their full method plugin-side. For
    // capability dispatches the METHOD (T5/D7 persona-carried transport) and
    // the standing context travel in the child's persona, composed by
    // composeDispatchPersona from resolveCapabilityMaterial — the prompt is
    // the task brief only.
    // Optional `model` rides SubagentStartRequest.agentOptions (the spawn
    // provider advertises agentOptions: true; resolveChildAgentOptions merges
    // the override over the parent's route, dropping the parent's
    // reasoningEffort when the route changes and the caller didn't pin one).
    // Capability usage feeds the energy tick for both shapes.
    // P2 alias cycle: registerWithHelmAlias mounts the canonical
    // helm_crew_dispatch twin on the SAME definition (never bare
    // helm_dispatch — that is the top-level Bosun dispatch, a different layer).
    ctx.effect(() =>
      registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_dispatch",
          description:
            "Dispatch a HIVE worker as a child agent (address forms on the `capability` parameter).\n" +
            "ALWAYS starts a NEW instance. To CONTINUE ongoing work with a child, do NOT re-dispatch: helm_crew_send its durable session id (from the dispatch result, or helm_crew_children for your live children). New parallel work on the same capability = dispatch again.\n" +
            "Shapes: 'resident' (default) — background child; its report arrives as a message and it survives restarts. 'one-shot' — synchronous consult; the result returns inline as this tool's output. One-shot only for short, self-contained, result-shaped consults (dreamcatcher Recall); everything else stays resident.\n" +
            "The capability's own method plus the HIVE standing context are composed into the child automatically — write the TASK brief only (intent over implementation); do not re-teach the capability its own job.\n" +
            "builtin/dreamcatcher is read-only by construction and carries its Recall/Audit method on the plugin side — the prompt need only state the job (mode and scope), not the method.",
          parameters: {
            capability: {
              type: "string",
              required: true,
              description:
                "Dispatch address: 'capability/<name>' for a workspace capability (the roster), 'builtin/<id>' for a plugin-owned agent (currently only 'builtin/dreamcatcher'), or bare '<name>' as compat for 'capability/<name>'.",
            },
            prompt: {
              type: "string",
              required: true,
              description:
                "The task for the child. For builtin/dreamcatcher: mode and scope only. For capabilities: the complete task brief — full scope, constraints, acceptance criteria, current state, user decisions.",
            },
            shape: {
              type: "string",
              description:
                "'resident' (default) — background child; its report arrives as a message and helm_crew_send steers it later. " +
                "'one-shot' — synchronous consult; the result returns inline. dreamcatcher Recall is the canonical one-shot; Audit stays resident; capability dispatches are always resident (workers are services, not calls).",
            },
            model: {
              type: "string",
              description:
                'Optional model route for the child, as "<provider>/<model-id>" (everything before the first "/" is the provider; the model id may contain slashes, e.g. "berget/zai-org/GLM-5.3-Flash"); a value without "/" is a bare model id on this session\'s own provider. ' +
                "Leave unset to use the capability's declared tier via the deployment's route table (cheapest tier that can be correct) — or inherit when it declares none.",
            },
            dream_ids: {
              type: "string",
              description:
                'Artifact ids to inject into the child\'s prompt VERBATIM (code-side; not re-typed): "I-012, W-007, SNG-003". These are the DREAM POINTERS lines the dreamcatcher returned (or ids you picked from helm_dream_rank) — the plugin reads the archive and appends the full artifact texts, so the worker gets the content and your context keeps only the pointers.',
            },
            wi: {
              type: "string",
              description:
                'WI-122 optional task binding: the board work item this child serves, e.g. "WI-122" (case/zero-padding forgiving). ' +
                "The binding rides the child's registry record AND its durable label (so helm_crew_children and the UI show the task); resident children only.",
            },
            hat: {
              type: "string",
              description:
                'WI-122 optional initial hat outfit as a comma-separated list of hat ids: "jarvis, flutter". ' +
                "Each hat must already exist in the wardrobe (helm_hat_list); a missing id refuses the whole dispatch BEFORE anything starts. " +
                "The hats compose the child's initial outfit prompt and its registry record — mid-task donning extends the set (helm_hat_don); dispatch-time hats are never a ceiling. Resident children only.",
            },
            label: {
              type: "string",
              description:
                "Human-readable suffix for the child's durable label — the dispatch ADDRESS is always its prefix " +
                "(e.g. 'capability/fitd26-admin-ui · my-task'), so helm_crew_children always identifies which capability a child belongs to. Omit for the plain address.",
            },
          },
          execute: async (args, exec) => {
            const parent = exec.agent as Agent | undefined
            if (!parent) {
              throw new Error("helm_crew_dispatch must be called from within an agent turn (no calling agent in scope)")
            }
            const target = parseDispatchTarget(args.capability)
            const def = target.kind === "builtin" ? BUILTIN_AGENTS[target.id] : undefined
            const shape = (args.shape as DispatchShape | undefined) ?? (def ? def.shapes[0] : "resident")
            if (shape !== "resident" && shape !== "one-shot") {
              throw new Error(`invalid shape "${args.shape}" — use "resident" or "one-shot"`)
            }
            if (shape === "one-shot" && !def) {
              throw new Error(
                `shape "one-shot" is only available for built-ins; capability dispatches are always resident ` +
                  `(workers stay steerable and cold-resumable)`
              )
            }
            if (def && !def.shapes.includes(shape)) {
              throw new Error(
                `builtin/${target.id} does not support shape "${shape}" — allowed: ${def.shapes.join(", ")}. ${def.shapeGuidance}`
              )
            }
            // ── WI-122 — optional task/hat binding, preflighted before start ──
            // Same fan-out discipline as the role presets: an invalid binding
            // refuses the WHOLE dispatch before the first child starts.
            let wiMeta: string | undefined
            if (args.wi !== undefined && String(args.wi).trim() !== "") {
              wiMeta = normaliseWiId(String(args.wi))
              if (wiMeta === undefined) {
                throw new Error(
                  `helm_crew_dispatch: invalid wi "${String(args.wi)}" — pass a board work item id like "WI-122" (case and zero-padding forgiven). Nothing was dispatched.`
                )
              }
            }
            let hatSlugs: string[] = []
            if (args.hat !== undefined && String(args.hat).trim() !== "") {
              hatSlugs = [...new Set(String(args.hat).split(",").map((h) => normaliseHatId(h)).filter((h) => h !== ""))]
              const bad = hatSlugs.find((h) => !isHatId(h))
              if (bad !== undefined) {
                throw new Error(
                  `helm_crew_dispatch: invalid hat id "${bad}" — hat ids are lowercase letters, digits, dashes (1-64 chars). Nothing was dispatched.`
                )
              }
              if ((wiMeta !== undefined || hatSlugs.length > 0) && shape !== "resident") {
                throw new Error(
                  `helm_crew_dispatch: wi:/hat: bind RESIDENT children (the task's bosun) — a one-shot consult wears nothing and owns no task. ` +
                    `Re-dispatch with shape "resident" (or drop the binding for the consult). Nothing was dispatched.`
                )
              }
            }
            const resolvedHats = hatSlugs.map((h) => {
              const read = readHat(this.directory, h)
              if (!read) {
                throw new Error(
                  `helm_crew_dispatch: hat "${h}" is not in the wardrobe — NOTHING was dispatched. Run helm_hat_list for the current wardrobe ` +
                    `(a hat your bosun needs and nobody authored yet is its handover delta, not a dispatch blocker).`
                )
              }
              return { id: h, title: read.title, revision: read.revision }
            })
            const parentSessionId = String(
              (parent.session as { id?: unknown } | undefined)?.id ?? (parent as { id?: unknown }).id ?? "",
            )
            let persona: string
            if (def) {
              // Built-ins: their full plugin-side method, passed through
              // untouched (byte-identical, drift-guarded; the standing
              // context is capability-worker doctrine, not theirs).
              persona = def.persona
            } else {
              // T5/D7: resolve the capability's OWN method from the roster
              // (preset persona text, else legacy ledger body) and compose
              // identity + material + standing into the request persona.
              // Resolution is non-fatal — a miss logs debug and the child
              // dispatches with identity + standing only.
              const material = resolveCapabilityMaterial(this.directory, this.capabilitiesPath, target.id)
              if (!material) {
                this.ctx.logger.debug?.("[evolution] no capability material for dispatch — composing standing-only persona", {
                  capability: target.id,
                  directory: this.directory,
                  capabilitiesPath: this.capabilitiesPath,
                })
              }
              persona = composeDispatchPersona(target.id, { material })
            }
            // ── Model routing (TOKEN-ECONOMY D1/D2) ──────────────────────────
            // A loud failure for an explicit but empty call arg stays (it was
            // parseModelSpec's throw): nothing was dispatched yet, so refusing
            // is the honest outcome. Everything else DEGRADES to inherit — a
            // missing tier, an unset route table, an unreadable preset, an
            // unknown tier value in preset.yml are all "no route" outcomes,
            // never errors and never a guessed provider (the OpenCode rule).
            if (args.model !== undefined && String(args.model).trim() === "") {
              throw new Error(`helm_crew_dispatch: empty model override — pass "<provider>/<model-id>" or a bare "<model-id>"`)
            }
            const presetSpec = def ? undefined : readPresetModelSpec(path.join(this.capabilitiesPath, target.id))
            const route = resolveModelRoute({
              capabilityId: target.id,
              callModel: args.model ? String(args.model) : undefined,
              tier: def ? def.modelTier?.[shape] : presetSpec?.tier,
              presetPin: presetSpec?.pin,
              table: this.modelRoutes,
            })
            const agentOptions = route
              ? route.provider !== undefined
                ? { provider: route.provider, model: route.model }
                : { model: route.model }
              : undefined
            // The OpenCode `[model]` diagnostic convention: the first line to
            // read when a dispatch misbehaves on a machine whose provider set
            // nobody documented. Logged per resolution, not cached.
            const routeLabel = route ? `${route.provider ? `${route.provider}/` : ""}${route.model} (${route.source})` : "inherit"
            this.ctx.logger.info?.(`[model] ${target.id}: ${routeLabel}`)
            // The durable label always carries the dispatch address as its
            // prefix (see composeDispatchLabel) — list_agents has no other
            // capability-identity field, so a custom orchestrator label must
            // never erase which capability a child belongs to.
            const address = target.kind === "builtin" ? `builtin/${target.id}` : `capability/${target.id}`

            // ── Dream artifact injection (TOKEN-ECONOMY D3) ───────────────────
            // The dreamcatcher now returns DREAM POINTERS (ids + one-line whys).
            // This seam transports the artifact TEXT in code: ids resolve
            // against the mounted dream-archive service (structural handle —
            // no cross-package import; standalone installs degrade to a direct
            // filesystem probe) and the verbatim artifacts are appended to the
            // child's task prompt. The coordinator never re-types artifact
            // bodies; misses and lifecycle flags are reported in the result.
            // A dispatch without dream_ids is byte-identical to pre-D3 behavior.
            // D3 archive handle — the optional-service read. The enforcing
            // live host refused the bare property read ("cannot get property
            // dreamArchive without inject" — W-090's law, caught live in the
            // token-economy smoke); optionalService reads ctx.get (no inject
            // requirement) and degrades to undefined for the fs fallback.
            const archive = optionalService<DreamArchiveLike>(this.ctx, "dreamArchive")
            const dreamResolutions = resolveDreamArtifacts(this.directory, args.dream_ids ? String(args.dream_ids) : undefined, archive)
            const dreamBlock = composeDreamArtifactBlock(dreamResolutions)
            const dreamNote = describeDreamInjection(dreamResolutions)
            if (dreamResolutions.some((r) => r.ok) && archive?.recordSurfacedEvent) {
              // Best-effort surfacing telemetry — the archive treats it as a
              // write-only side channel that never feeds ranking.
              try {
                archive.recordSurfacedEvent(
                  String((parent.session as { id?: unknown } | undefined)?.id ?? (parent as { id?: unknown }).id ?? "unknown"),
                  "hive_dispatch",
                  String(args.dream_ids),
                  dreamResolutions.filter((r) => r.ok).map((r) => r.normalized),
                  dreamResolutions.length
                )
              } catch {
                // telemetry must never gate a dispatch
              }
            }
            // The child's task prompt: the brief + (resolved dream artifacts).
            const taskPrompt = dreamBlock ? `${String(args.prompt)}\n\n${dreamBlock}` : String(args.prompt)
            // WI-122: the initial hat outfit rides the task prompt (resident only —
            // the preflight above refuses a one-shot binding).
            const hatOutfitBlock = resolvedHats.length > 0 ? composeHatOutfitBlock(resolvedHats) : undefined
            const childTaskPrompt = hatOutfitBlock ? `${taskPrompt}\n\n${hatOutfitBlock}` : taskPrompt
            // The durable label carries the binding tail (WI + hats) AFTER the
            // address prefix and the caller label — an empty meta composes the
            // byte-identical pre-WI label.
            const metaLabel =
              shape === "resident" && (wiMeta !== undefined || resolvedHats.length > 0)
                ? composeDispatchMetaLabel(
                    address,
                    args.label,
                    {
                      ...(wiMeta !== undefined ? { wi: wiMeta } : {}),
                      ...(resolvedHats.length > 0 ? { hats: resolvedHats.map((h) => h.id) } : {}),
                    },
                  )
                : composeDispatchLabel(address, args.label, shape === "one-shot" ? shape : undefined)

            if (shape === "one-shot") {
              const def2 = def!
              // D10 usage skeleton: call + settle stay observable plugin-side
              const usageT0 = Date.now()
              this.usageLog.append({ kind: "dispatch", shape, address, label: args.label ?? "", model: agentOptions?.model ?? null, routeSource: route?.source ?? "inherit" })
              // dsh 0.2.1 corridor: `start` is gone (`startActivation`), the
              // per-request `persona`/`toolFilter` are gone with it. The
              // persona rides the dispatched prompt (first user message — it
              // survives resume/compaction as history, and the plugin's
              // post-compaction section re-asserts identity after trims); the
              // tool rider goes through dispatchToolFilters + the
              // `agent/created` listener. The child id is caller-minted so the
              // filter is registered before the runtime can create the agent.
              const childId = randomUUID() as unknown as DispatchChildId
              const oneShotFilter = childToolFilterFor(def2, "one-shot")
              if (oneShotFilter) this.dispatchToolFilters.set(String(childId), oneShotFilter)
              const activation = await this.ctx.subagents.startActivation({
                provider: "spawn",
                label: metaLabel,
                childId,
                delivery: "caller",
                signal: exec.signal,
                parent,
                prompt: [{ type: "text", text: def2.persona ? `${def2.persona}\n\n---\n\n# Dispatched task (one-shot consult — return the result inline)\n\n${taskPrompt}` : taskPrompt }] as ContentBlock[],
                // Web-gap fix: capability children compose `standard` EXPLICITLY
                // (never inherit the caller's composition — a helmsman- or
                // bosun-composed parent must not mint role-composed children).
                agentPreset: CAPABILITY_CHILD_PRESET,
                ...(agentOptions ? { agentOptions } : {}),
              })
              this.registerDispatchChildLedger({
                childId: String(activation.childId),
                address,
                label: metaLabel,
                parentSessionId,
                shape: "one-shot",
              })
              this.markUsed(target.id, String(activation.childId))
              this.usageLog.append({ kind: "dispatch-activated", childId: String(activation.childId), address, shape })
              const result = await activation.result
              try {
                await activation.dispose()
              } catch {
                // disposal is best-effort after settlement
              }
              const text = (result.output ?? [])
                .map((b) => (b.type === "text" ? b.text : ""))
                .join("\n")
                .trim()
              // One-shot consults return the child's output as the result —
              // the injection note rides ONLY when it carries an actionable
              // problem (a miss the coordinator must fix); a clean injection
              // would just burn result tokens on confirmation.
              this.usageLog.append({ kind: "settle", shape: "one-shot", address, ms: Date.now() - usageT0, outcome: result.stopReason })
              const oneShotNote = dreamNote && dreamResolutions.some((r) => !r.ok) ? `[dream injection: ${dreamNote}]\n` : ""
              if (result.stopReason !== "completed") {
                return `${oneShotNote}[one-shot ended: ${result.stopReason}${result.diagnostic ? ` — ${result.diagnostic}` : ""}]\n${text}`
              }
              return `${oneShotNote}${text || "(child produced no output)"}`
            }

            this.usageLog.append({ kind: "dispatch", shape, address, label: args.label ?? "", model: agentOptions?.model ?? null, routeSource: route?.source ?? "inherit" })
            // dsh 0.2.1 corridor: `startContinuable` → `startActivation` with
            // `delivery: "parent"` (the child joins the parent catalog; the
            // result returns `{ childId, messageId }` immediately). Same
            // persona/filter migration as the one-shot branch above, with the
            // composed capability persona (child-identity line + method
            // material) riding the prompt.
            const childId = randomUUID() as unknown as DispatchChildId
            const residentFilter = childToolFilterFor(def, shape)
            if (residentFilter) this.dispatchToolFilters.set(String(childId), residentFilter)
            const start = await this.ctx.subagents.startActivation({
              provider: "spawn",
              label: metaLabel,
              childId,
              delivery: "parent",
              signal: exec.signal,
              parent,
              prompt: [{ type: "text", text: persona ? `${persona}\n\n---\n\n# Dispatched task\n\n${childTaskPrompt}` : childTaskPrompt }] as ContentBlock[],
              // Web-gap fix: capability children compose `standard` EXPLICITLY
              // (never inherit the caller's composition — a helmsman- or
              // bosun-composed parent must not mint role-composed children).
              agentPreset: CAPABILITY_CHILD_PRESET,
              // Orchestrator-chosen model route (AgentOptions: provider? +
              // model; dsh merges it over the parent's route child-side).
              ...(agentOptions ? { agentOptions } : {}),
            })
            this.registerDispatchChildLedger({
              childId: String(start.childId),
              address,
              label: metaLabel,
              parentSessionId,
              shape: "resident",
              ...(wiMeta !== undefined ? { wi: wiMeta } : {}),
              ...(resolvedHats.length > 0
                ? { hatRevs: Object.fromEntries(resolvedHats.map((h) => [h.id, h.revision])) }
                : {}),
            })
            this.markUsed(target.id, String(start.childId))
            this.usageLog.append({ kind: "dispatch-activated", childId: String(start.childId), address, shape })
            return (
              `Dispatched ${target.kind === "builtin" ? `builtin/${target.id}` : `capability/${target.id}`} as a resident continuable child (session ${String(start.childId)}).` +
              (wiMeta !== undefined ? ` Task binding: ${wiMeta} (registry + label).` : "") +
              (resolvedHats.length > 0 ? ` Hats: ${resolvedHats.map((h) => `${h.id}@${h.revision}`).join(", ")} — the child's brief carries the outfit; helm_hat_don/read finish the wear.` : "") +
              (route ? ` Model route: ${routeLabel}.` : "") +
              (dreamNote ? ` ${dreamNote}` : "") +
              (def ? " Read-only tool filter re-applied at the child's creation window (I-070)." : "") +
              ` Continue THIS child with helm_crew_send(session: "${String(start.childId)}", message) when it holds relevant context; helm_crew_children lists your children with their dispatch labels; dispatch again only for fresh or parallel work.`
            )
          },
          output: TEXT_OUT,
        })
      )
    )

    // ── Child steering + address book (TOKEN-ECONOMY D5-A) ────────────────────
    // VERIFIED LIVE (dsh 0.2.0-rc.2, team profile active): the model-facing
    // `send_message`/`list_agents` tools are TEAM-member-scoped — a subagent
    // child ("send its id to send_message") is refused as 'active teammate
    // not found', and list_agents shows only the team roster. The REAL
    // parent↔child channel is the subagent service's own sendMessage/
    // listChildren (adjacency-enforced: direct children only, and a not-live
    // child cold-resumes from persistence). These two tools expose exactly
    // that to the coordinator — replaceable by upstream team work later
    // (TOKEN-ECONOMY.md D5 Phase C), not before the corridor carries it.
    ctx.effect(() => {
      // P2 alias cycle: each pair registers under one combined disposer via
      // registerWithHelmAlias (helm_crew_send / helm_crew_children twins).
      const send = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_send",
          description:
            "Steer one of YOUR resident HIVE children — the durable session id a helm_crew_dispatch result named — with one message. The child admits it at its nearest step boundary while running, starts a turn while idle, and cold-resumes from disk when not live. Direct children only (adjacency enforced by the runtime); the built-in send_message cannot reach subagent children.",
          parameters: {
            session: {
              type: "string",
              required: true,
              description: "The child's durable session id, exactly as the helm_crew_dispatch result printed it.",
            },
            message: {
              type: "string",
              required: true,
              description: "The steering message: the new constraint, answer, or instruction. The child receives it as its next turn input.",
            },
          },
          execute: async (args, exec) => {
            const parent = exec.agent as Agent | undefined
            if (!parent) throw new Error("helm_crew_send must be called from within an agent turn (no calling agent in scope)")
            const sessionId = String(args.session ?? "").trim()
            if (!sessionId) throw new Error("helm_crew_send: empty session id — pass the durable id from the helm_crew_dispatch result (helm_crew_children lists them)")
            const message = String(args.message ?? "").trim()
            if (!message) throw new Error("helm_crew_send: empty message — say what the child should do with what it has")
            try {
              // SessionId is a dsh-session branded type; evolution does not
              // depend on that package's types — the adjacency + durability
              // guarantee is the runtime's, the cast only satisfies the claim.
              const targetId = sessionId as unknown as Parameters<typeof this.ctx.subagents.sendMessage>[1]
              await this.ctx.subagents.sendMessage(
                parent,
                targetId,
                [{ type: "text", text: message }] as ContentBlock[],
                { signal: exec.signal }
              )
            } catch (err) {
              return `Not delivered — ${sessionId}: ${err instanceof Error ? err.message : String(err)} (helm_crew_children lists the children you can steer).`
            }
            return `Message accepted for ${sessionId} — running → next step boundary; idle → new turn; was not live → cold-resumed from disk.`
          },
          output: TEXT_OUT,
        })
      )

      const childrenTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_children",
          description:
            "List YOUR direct HIVE children — every resident and historical child session dispatched from this coordinator — with id, shape (resident/one-shot), and the dispatch label (always prefixed by the capability address, so list output doubles as the capability's live-instance view). The address book helm_crew_send steers against. " +
            'WI-122 roster lifecycle: status defaults to "active" — archived children drop off the default roster but remain resumable (helm_crew_send still cold-resumes them, WI linkage intact); pass status "archived" or "all" to see them. Task binding (WI-id) and worn hats ride the registry.',
          parameters: {
            status: {
              type: "string",
              description: 'Roster lifecycle filter (WI-122): "active" (default) | "archived" | "all".',
            },
          },
          execute: async (args, exec) => {
            const parent = exec.agent as Agent | undefined
            if (!parent) throw new Error("helm_crew_children must be called from within an agent turn (no calling agent in scope)")
            const parentSessionId = String((parent.session as { id?: unknown } | undefined)?.id ?? (parent as { id?: unknown }).id ?? "")
            if (!parentSessionId) throw new Error("helm_crew_children: no resolvable session id on the calling agent")
            const status = args.status === undefined || String(args.status).trim() === "" ? "active" : String(args.status)
            if (status !== "active" && status !== "archived" && status !== "all") {
              throw new Error(`helm_crew_children: invalid status "${status}" — use "active" (default), "archived", or "all".`)
            }
            let children
            try {
              // dsh 0.2.2-rc.2 (audit tmp/0.2.2rc1-to-0.2.2rc2/): the runtime's
              // listChildren was replaced by the recursive listDescendants —
              // direct children are the depth-1 'child' rows.
              const listing = await this.ctx.subagents.listDescendants(parentSessionId as Parameters<typeof this.ctx.subagents.listDescendants>[0], exec.signal)
              children = listing.filter(
                (e): e is Extract<import("@deepseek-ai/dsh-subagent").SubagentDescendantListEntry, { kind: "child" }> =>
                  e.kind === "child" && e.depth === 1,
              )
            } catch (err) {
              return `Child catalog unavailable: ${err instanceof Error ? err.message : String(err)}`
            }
            if (!children || children.length === 0) return "No HIVE children yet — dispatch with helm_crew_dispatch; the result names each child's durable session id."
            // WI-122: merge the child-registry ledger (task binding, worn hats,
            // lifecycle state). A child with no ledger row (dispatched before
            // the registry, or via plain startActivation) stays ACTIVE by
            // definition — absence cannot archive a ship that is still sailing.
            const ledger = readChildrenLedger(this.directory)
            const rows = children
              .map((c) => ({ c, rec: ledger.children[String(c.id)] }))
              .filter(({ rec }) => {
                if (status === "all") return true
                const state = rec?.state ?? "active"
                return state === status
              })
            const activeCount = children.filter((c) => (ledger.children[String(c.id)]?.state ?? "active") === "active").length
            const archivedCount = children.length - activeCount
            if (rows.length === 0) {
              return (
                `No children match roster status "${status}" (${children.length} tracked: ${activeCount} active, ${archivedCount} archived). ` +
                `Pass status:"all" or "archived".`
              )
            }
            const lines = rows.map(({ c, rec }) => {
              let line = `- ${String(c.id)} — ${c.mode}`
              if ("label" in c && c.label) line += ` — ${c.label}`
              if (rec) {
                if (rec.wi) line += ` · ${rec.wi}`
                if (rec.hats.length > 0) line += ` · hats:${rec.hats.map((h) => `${h.hat}@${h.revAtDon}`).join(",")}`
                line += rec.state === "archived"
                  ? ` · ARCHIVED${rec.archivedAt ? ` ${rec.archivedAt.slice(0, 10)}` : ""}${rec.archiveReason ? ` (reason: ${rec.archiveReason})` : ""}`
                  : ` · active`
              } else {
                line += ` · (untracked — pre-registry dispatch)`
              }
              return line
            })
            const rosterNote = archivedCount > 0 ? ` [roster: ${activeCount} active, ${archivedCount} archived — resumable via helm_crew_send]` : ""
            return [`Your HIVE children (${rows.length} shown of ${children.length}${rosterNote}):`, ...lines].join("\n")
          },
          output: TEXT_OUT,
        })
      )
      return () => { send(); childrenTool }
    })

    // ── WI-123 Phase 1+2 — PEER bosuns: top-level session spawn + durable mail ─
    // The peer leg of the bosun topology: `hive_peer_spawn` creates an
    // INDEPENDENT TOP-LEVEL DSH session (ctx.agents.create — the same
    // programmatic-root-session chain dsh's own webhook path uses, session
    // reference: dsh-webhook lib/types/session.js createWebhookSession) bound
    // to an agent preset, and registers it in the crew address book with a
    // hivemind mailbox identity. `hive_peer_message` sends durable peer mail;
    // the `hivemind/message` listener (registered in the constructor below)
    // admits mail addressed to a PEER row into that row's session — live via
    // followup on the resident agent, cold via agents.resume + followup — so
    // reports arrive at a coordinator as an ordinary turn, never a poll.
    //
    // WHY NOT hive_dispatch: the subagent runtime is TREE-scoped by design
    // (SubagentManager.rootOf/sendMessage — children share the dispatching
    // root's tree; a child-of-child can never become a root). Peer spawn
    // deliberately leaves that runtime: no parentSession in the created
    // session's meta ⇒ delegationDepth stays 0, the session appears in the
    // dsh session list as an ordinary top-level conversation the operator can
    // open and chat in directly, and the awaken/bind gates treat it as a
    // top-level station.
    //
    // OWNERSHIP: create/resume are called on THIS service's context, so the
    // AgentHandles are held by the evolution service scope (process lifetime),
    // never disposed by the tool — the peer session persists on disk through
    // restarts and the registry row is its address. A peer is NOT disposed on
    // archive: archive flips the ledger row exactly like children (WI-122).
    ctx.effect(() => {
      // The hivemind face peer mail needs (optional: without the mailbox
      // service there is no durable queue, so message refuses loud — a wake
      // with no file behind it would be process-local pretending to be mail).
      interface HivemindMailLike {
        send: (
          sender: string,
          recipient: string,
          type: "question" | "info" | "result" | "request",
          content: string,
          groupId?: string,
        ) => { filename: string; delivered: boolean }
        markDelivered: (recipient: string, file: string) => boolean
      }

      /** The caller's session id + its address-book mail identity (row first, session id fallback). */
      const callerIdentity = (callerSessionId: string): string => {
        const row = peerByKey(this.directory, callerSessionId)
        return row?.mail ?? callerSessionId
      }

      /** The dsh `Agent` runtime face peer mail needs — structural, W-044-safe. */
      interface AgentsLike {
        get(id: string): { followup: (m: unknown) => void; status?: string } | undefined
        resume(options: {
          resumeSessionId: string
          setup?: (agentCtx: unknown, agent: unknown) => unknown
        }): Promise<{ agent: { followup: (m: unknown) => void } }>
      }
      interface AgentsCreateLike extends AgentsLike {
        create(options: {
          sessionId: string
          meta: { cwd: string; agentPreset?: string }
          agentOptions?: Record<string, unknown>
          setup?: (agentCtx: unknown) => Promise<unknown>
        }): Promise<{ agent: { id: string; session: unknown; followup: (m: unknown) => void } }>
      }
      interface PresetsLike {
        resolve(id: string): Promise<unknown>
        mount(ctx: unknown, id: string): Promise<unknown>
      }
      interface WorkspaceRegistryLike {
        create(path: string): Promise<{ path: string; attachSession(id: string): Promise<void> }>
      }
      interface SessionTitleLike {
        rename(session: unknown, title: string): void
      }

      const topCallerSession = (exec: { agent?: unknown }): string | undefined => {
        const agent = exec.agent as { session?: { id?: unknown; header?: { delegationDepth?: unknown } }; id?: unknown } | undefined
        const sessionId = agent ? String(agent.session?.id ?? agent.id ?? "") : ""
        if (!sessionId) return undefined
        const depth = agent?.session?.header?.delegationDepth
        if (typeof depth === "number" && depth > 0) return undefined
        return sessionId
      }

      // ── hive_peer_spawn ────────────────────────────────────────────────────
      const spawnTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_peer_spawn",
          description:
            "Spawn a PEER bosun: an independent TOP-LEVEL DSH session (not a child of this one — it appears in the session list as its own conversation the operator can open and chat with directly), bound to an agent preset, with its own hivemind mailbox identity. " +
            "Returns the new session id (addressable by mail name or session id), registers it in the peer address book, and starts its first turn on the task brief. " +
            "Message it with helm_peer_message; it reports back through the hivemind mailbox, which is delivered into your session as a turn automatically. " +
            "Spawn on task start, archive when done (helm_crew_archive works on peer rows) — bosuns are 1:1 with tasks, peers included.",
          parameters: {
            brief: {
              type: "string",
              required: true,
              description:
                "The task brief — the peer's first-turn task. Full scope, constraints, acceptance criteria, current state, user decisions (the same discipline as a hive_dispatch prompt).",
            },
            name: {
              type: "string",
              required: true,
              description:
                "The peer's mailbox identity — lowercase letters, digits, dashes (e.g. 'wi123-bosun'). This is its durable routing address: the address book maps mail ↔ session, and mail to it (hive_signal or helm_peer_message) is delivered into its session automatically.",
            },
            preset: {
              type: "string",
              description: 'Agent preset the peer is composed with (default "bosun" — the HELM role preset when the deployment composes the role roster). Resolved against the preset roster; unknown ids refuse the whole spawn.',
            },
            model: {
              type: "string",
              description:
                'Optional model route, as "<provider>/<model-id>" (model ids may contain slashes) or a bare "<model-id>" on the session\'s own provider. Omit to inherit.',
            },
            wi: {
              type: "string",
              description: 'Optional board work item binding, e.g. "WI-123" (case/zero-padding forgiven). Rides the registry row AND the session label.',
            },
            hat: {
              type: "string",
              description: 'Optional initial hat outfit, comma-separated hat ids ("jarvis, flutter"). Each must exist in the wardrobe (hive_hat_list); a missing id refuses the whole spawn. The brief carries the outfit block.',
            },
            label: {
              type: "string",
              description: "Human-readable session label (the dsh session title). Default: derived from name + wi.",
            },
            coordinator_mail: {
              type: "string",
              description: "This session's own mailbox identity (default \"helmsman\") — the address the peer reports back to. Registered the first time you spawn (durable, one row per session).",
            },
          },
          execute: async (args, exec) => {
            const callerSessionId = topCallerSession(exec)
            if (!callerSessionId) {
              throw new Error(
                "helm_peer_spawn is a TOP-LEVEL station move: a delegated child (delegationDepth > 0) cannot spawn peers — route it through your coordinator, who owns the peer topology."
              )
            }
            const brief = String(args.brief ?? "").trim()
            if (!brief) throw new Error("helm_peer_spawn: empty brief — say what the peer's task is (the brief is its first turn)")
            const mail = normaliseMailName(String(args.name ?? ""))
            if (!mail) {
              throw new Error(
                "helm_peer_spawn: empty/illegal name — the mail identity is lowercase letters, digits, dashes (e.g. 'wi123-bosun'). Nothing was spawned."
              )
            }

            // ── Services (fail-closed preflight — nothing is created on a miss) ──
            const agents = optionalService<AgentsCreateLike>(this.ctx, "agents")
            if (!agents || typeof agents.create !== "function") {
              throw new Error(
                "helm_peer_spawn: the dsh agents service is unavailable in this composition — peer spawn creates top-level sessions through ctx.agents and cannot degrade to child dispatch. (Boot the dsh-base composition.)"
              )
            }
            const presets = optionalService<PresetsLike>(this.ctx, "agentPresets")
            const presetId = args.preset !== undefined && String(args.preset).trim() !== "" ? String(args.preset).trim() : "bosun"
            if (presets) {
              try {
                await presets.resolve(presetId)
              } catch (err) {
                throw new Error(
                  `helm_peer_spawn: preset "${presetId}" failed roster preflight: ${err instanceof Error ? err.message : String(err)} — NOTHING was spawned. Pass a preset the deployment composes ("bosun", "helmsman", a capability id, or the default preset id).`
                )
              }
            }

            // ── WI binding + hat outfit preflight (dispatch-identical discipline) ──
            let wiMeta: string | undefined
            if (args.wi !== undefined && String(args.wi).trim() !== "") {
              wiMeta = normaliseWiId(String(args.wi))
              if (wiMeta === undefined) {
                throw new Error(
                  `helm_peer_spawn: invalid wi "${String(args.wi)}" — pass a board work item id like "WI-123" (case and zero-padding forgiven). Nothing was spawned.`
                )
              }
            }
            let hatSlugs: string[] = []
            if (args.hat !== undefined && String(args.hat).trim() !== "") {
              hatSlugs = [...new Set(String(args.hat).split(",").map((h) => normaliseHatId(h)).filter((h) => h !== ""))]
              const bad = hatSlugs.find((h) => !isHatId(h))
              if (bad !== undefined) {
                throw new Error(
                  `helm_peer_spawn: invalid hat id "${bad}" — hat ids are lowercase letters, digits, dashes (1-64 chars). Nothing was spawned.`
                )
              }
            }
            const resolvedHats = hatSlugs.map((h) => {
              const read = readHat(this.directory, h)
              if (!read) {
                throw new Error(
                  `helm_peer_spawn: hat "${h}" is not in the wardrobe — NOTHING was spawned. Run hive_hat_list for the current wardrobe ` +
                    `(a hat your peer needs and nobody authored yet is its handover delta, not a spawn blocker).`
                )
              }
              return { id: h, title: read.title, revision: read.revision }
            })

            // ── The model route (D1 discipline: explicit call arg, else inherit) ──
            if (args.model !== undefined && String(args.model).trim() === "") {
              throw new Error(`helm_peer_spawn: empty model override — pass "<provider>/<model-id>" or a bare "<model-id>"`)
            }
            // Existing explicit/env/tier resolution stays first. If it yields
            // nothing, prefer a known spawner-provider coordinator route, then
            // the host default; refuse before minting an unrouted session.
            let route = resolveModelRoute({
              capabilityId: `peer/${mail}`,
              callModel: args.model ? String(args.model) : undefined,
              table: this.modelRoutes,
            })
            let anchorEffort: string | undefined
            if (route === undefined) {
              const provider = providerOfAgent(exec.agent)
              const routes = optionalService<RoleRoutes>(this.ctx, "helmRoleRoutes") ?? mergeRoleRoutes()
              if (provider && Object.hasOwn(routes, provider)) {
                const selected = routes[provider].coordinator
                route = { provider: selected.provider, model: selected.model, source: "provider-anchor" }
                anchorEffort = selected.reasoningEffort
              }
            }
            if (route === undefined) {
              const defaulted = optionalService<{ currentSelection?: () => { provider?: string; model?: string } | null }>(
                this.ctx,
                "agentDefaultModel",
              )?.currentSelection?.() ?? undefined
              const provider = defaulted?.provider
              const model = defaulted?.model
              if (model !== undefined && model !== "") {
                route = { model, ...(provider !== undefined && provider !== "" ? { provider } : {}), source: "agent-default" }
                this.ctx.logger.info?.(`[model] peer/${mail}: ${provider ? `${provider}/` : ""}${model} (agent-default fallback — inherit mints an unrouted session)`)
              } else {
                throw new Error(
                  `helm_peer_spawn: no model route resolved for this peer — inherit resolves to NOTHING on this deployment ` +
                    `(no call model, no HIVE_MODEL_TIER_*/route table hit, peer pseudo-capabilities carry no declared tier, and no agent default is composed), ` +
                    `and a peer session minted without a route fails its first turn (live finding: peer/wi122-closeout, 2026-12-06). ` +
                    `Nothing was spawned. Re-call with model:"<provider>/<model-id>" (e.g. "berget/zai-org/GLM-5.3-Flash") — or compose an agent-default-model row in the profile first.`
                )
              }
            }
            const agentOptions = route
              ? route.provider !== undefined
                ? { provider: route.provider, model: route.model, ...(anchorEffort ? { reasoningEffort: anchorEffort } : {}) }
                : { model: route.model }
              : undefined
            const routeLabel = route ? `${route.provider ? `${route.provider}/` : ""}${route.model} (${route.source})` : "inherit"
            this.ctx.logger.info?.(`[model] peer/${mail}: ${routeLabel}`)

            // ── Address book: the caller's station row + the peer row ──
            // The spawner self-registers (the Helmsman IS a peer row — mail to
            // its address is what later delivers reports into this session).
            const coordinatorMailRow = peerByKey(this.directory, callerSessionId)
            const coordinatorMail =
              args.coordinator_mail !== undefined && String(args.coordinator_mail).trim() !== ""
                ? normaliseMailName(String(args.coordinator_mail))
                : (coordinatorMailRow?.mail ?? "helmsman")
            const spawnerRes = registerPeer(this.directory, {
              sessionId: callerSessionId,
              mail: coordinatorMail,
            })
            if (!spawnerRes.ok) throw new Error(`helm_peer_spawn: ${spawnerRes.message}`)
            // Mint the session id first so the mail-taken check (and the
            // post-creation ledger row) bind the SAME identity; the session
            // itself is created further down, after every earlier preflight.
            const peerSessionId = `peer-${randomUUID()}`
            const peerRes = registerPeer(this.directory, {
              sessionId: peerSessionId,
              mail,
              parentSessionId: callerSessionId,
              // WI-123 — the row records the composition it was minted with.
              // The cold-peer wake (hivemind/message listener below) remounts
              // the preset from this field on `agents.resume` — for the whole
              // life of the peer program this field was MISSING from every
              // row, so after any restart the cold resume ran unmounted, the
              // gate saw a non-role composition (`composedPresetOf` →
              // undefined) and the dormant deny mask hid the bosun's entire
              // census (`hive_signal` refused "unknown tool", live finding:
              // peer/wi124-close-verb turn 2, 2026-12-06). The row is the
              // fast source; the session's own record remains the fallback
              // (recordedPeerPreset) for rows this spawn predates.
              ...(presets ? { preset: presetId } : {}),
              ...(wiMeta !== undefined ? { wi: wiMeta } : {}),
              ...(resolvedHats.length > 0
                ? { hatRevs: Object.fromEntries(resolvedHats.map((h) => [h.id, h.revision])) }
                : {}),
            })
            if (!peerRes.ok) throw new Error(`helm_peer_spawn: ${peerRes.message}`)


            const label =
              args.label !== undefined && String(args.label).trim() !== ""
                ? String(args.label).trim()
                : `peer/${mail}${wiMeta !== undefined ? ` · ${wiMeta}` : ""}`

            let createdHandle: { agent: { id: string; session: unknown; followup: (m: unknown) => void } }
            try {
              createdHandle = await agents.create({
                sessionId: peerSessionId,
                meta: { cwd: this.directory, ...(presets ? { agentPreset: presetId } : {}) },
                ...(agentOptions ? { agentOptions } : {}),
                ...(presets
                  ? {
                      setup: async (agentCtx: unknown) => {
                        await presets.mount(agentCtx, presetId)
                      },
                    }
                  : {}),
              })
            } catch (err) {
              // Roll the just-minted ledger row back, or the mail name would
              // stay taken by a session that never existed.
              const ledger = readChildrenLedger(this.directory)
              if (ledger.children[peerSessionId]?.kind === "peer") {
                delete ledger.children[peerSessionId]
                writeChildrenLedger(this.directory, ledger)
              }
              throw new Error(`helm_peer_spawn: session creation failed — ${err instanceof Error ? err.message : String(err)}. Nothing was spawned (the ledger row rolled back; the mail name is free again).`)
            }

            // Workspace listing + title: best-effort polish, never load-bearing.
            const workspaces = optionalService<WorkspaceRegistryLike>(this.ctx, "workspaceRegistry")
            if (workspaces) {
              try {
                const ws = await workspaces.create(this.directory)
                await ws.attachSession(peerSessionId)
              } catch (err) {
                this.ctx.logger.warn?.("[evolution] peer workspace attach failed (session still live)", {
                  peerSessionId,
                  error: String(err),
                })
              }
            }
            const titles = optionalService<SessionTitleLike>(this.ctx, "sessionTitle")
            if (titles) {
              try {
                titles.rename((createdHandle.agent as { session: unknown }).session, label)
              } catch {
                // unpinned title is cosmetic
              }
            }

            // The label rides the ledger row (helm_peers renders it; the dsh
            // session title above is the operator-facing copy of the same).
            updateChild(this.directory, peerSessionId, (p) => ({ ...p, label }))

            // ── First turn: identity block + brief (+ hat outfit) ─────────────
            // Rides the session log as the first user message — it survives
            // restarts and compaction, exactly like a dispatched child's brief.
            const identity = [
              `You are \`${mail}\`, a peer bosun: an independent top-level DSH session spawned by the HELM Helmsman (session ${callerSessionId}).`,
              `You do the task below end-to-end, using your own composition (preset "${presetId}") — work directly, verify at real seams, keep increments small.`,
              `Your coordinator's mailbox: \`${coordinatorMail}\`. Report progress, questions, and the final result with hive_signal(recipient: "${coordinatorMail}", ...) — mail to that address is delivered into the Helmsman's session as a turn automatically (and you will receive replies the same way). You do NOT poll and are not polled.`,
              wiMeta !== undefined ? `You are bound to board work item ${wiMeta}.` : "",
              resolvedHats.length > 0 ? composeHatOutfitBlock(resolvedHats) : "",
            ]
              .filter(Boolean)
              .join("\n\n")
            createdHandle.agent.followup(
              createMessage({
                role: "user",
                content: [{ type: "text", text: `${identity}\n\n---\n\n# Task\n\n${brief}` }],
                source: { kind: "user" },
              })
            )

            this.usageLog.append({
              kind: "peer-spawn",
              peer: peerSessionId,
              mail,
              preset: presetId,
              parent: callerSessionId,
              model: agentOptions?.model ?? null,
              routeSource: route?.source ?? "inherit",
            })

            return (
              `Peer spawned: \`${mail}\` — top-level session ${peerSessionId} (preset ${presetId}${presets ? "" : ", preset service absent — composed default"}).` +
              (route ? ` Model route: ${routeLabel}.` : " Model route: inherit.") +
              (wiMeta !== undefined ? ` Task binding: ${wiMeta}.` : "") +
              (resolvedHats.length > 0 ? ` Hats: ${resolvedHats.map((h) => `${h.id}@${h.revision}`).join(", ")}.` : "") +
              ` First turn started on the brief. Its turn activity lands in the dsh session list under "${label}".` +
              ` Mail it with helm_peer_message(peer: "${mail}", ...) — reports reach you automatically via the mailbox; helm_peers lists the peer address book.`
            )
          },
          output: TEXT_OUT,
        })
      )

      // ── hive_peer_message ───────────────────────────────────────────────────
      const messageTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_peer_message",
          description:
            "Send durable mail to a PEER session (any top-level session in the peer address book — spawn it with helm_peer_spawn, or list with helm_peers). " +
            "The message is written to the hivemind mailbox FIRST (survives restarts), then delivered into the peer's session: live or cold, an idle peer's TURN STARTS with your message. " +
            "Use for task briefs, steering, answers, and close-out instructions. The peer replies through the same mailbox — delivered into your session automatically.",
          parameters: {
            peer: {
              type: "string",
              required: true,
              description: "The peer's mail identity (e.g. 'wi123-bosun'), its top-level session id, or 'peer/<mail>'. helm_peers lists both.",
            },
            message: {
              type: "string",
              required: true,
              description: "The message body — what the peer should do with this turn.",
            },
            type: {
              type: "string",
              description: 'Mail type: "info" (default) | "question" | "result" | "request".',
            },
          },
          execute: async (args, exec) => {
            const callerSessionId = topCallerSession(exec)
            if (!callerSessionId) {
              throw new Error("helm_peer_message is a station surface: delegated children route through their coordinator.")
            }
            const peerQuery = String(args.peer ?? "").trim()
            if (!peerQuery) throw new Error("helm_peer_message: empty peer — pass a mail name (helm_peers lists them) or a peer session id")
            const message = String(args.message ?? "").trim()
            if (!message) throw new Error("helm_peer_message: empty message — say what the peer should do with what it has")
            const row = peerByKey(this.directory, peerQuery)
            if (!row) {
              throw new Error(
                `helm_peer_message: no peer row matches "${peerQuery}" — spawn it with helm_peer_spawn (or check helm_peers). ` +
                  `Subagent children are steered with hive_send, not this.`
              )
            }
            const mailType = args.type === undefined ? "info" : (String(args.type) as "info" | "question" | "result" | "request")
            if (!["info", "question", "result", "request"].includes(mailType)) {
              throw new Error(`helm_peer_message: invalid type "${mailType}" — use info (default), question, result, or request.`)
            }
            const horn = optionalService<HivemindMailLike>(this.ctx, "hivemind")
            if (!horn) {
              throw new Error(
                "helm_peer_message: no hivemind service in this composition — peer mail has no durable queue, so there is nothing honest to send. " +
                  "(The mailbox plugin composes in the standard profile.)"
              )
            }
            const sender = callerIdentity(callerSessionId)
            const { filename, delivered } = horn.send(sender, row.mail ?? row.childId, mailType, message)
            // The wake itself is the hivemind/message listener (constructor):
            // it resolved this row, admitted the message into the peer's
            // session, and marked the file delivered when accepted. `delivered`
            // here is exactly that handshake's outcome.
            appendPeerMailAudit(this.directory, {
              sessionId: row.childId,
              by: callerSessionId,
              mailFrom: sender,
              delivered,
              file: filename,
            })
            this.usageLog.append({ kind: "peer-mail", peer: row.childId, mail: row.mail ?? row.childId, delivered, mailType })
            return delivered
              ? `Delivered live to \`${row.mail ?? row.childId}\` (${row.childId}) — mail ${filename}. An idle peer's turn starts with this message now; a running one sees it after its current step.`
              : `Queued durably for \`${row.mail ?? row.childId}\` (${row.childId}) — mail ${filename} stays pending in its mailbox and is delivered on its next admit or live wake (restart-safe by construction).`
          },
          output: TEXT_OUT,
        })
      )

      // ── hive_peers ──────────────────────────────────────────────────────────
      const peersTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_peers",
          description:
            "List the PEER address book — every top-level bosun peer session this workspace tracks, with its mail identity, session id, preset, WI binding, worn hats, and lifecycle state. " +
            "The address book helm_peer_message routes against (mail ↔ session mapping is durable). Subagent children are NOT here — hive_children lists those.",
          parameters: {
            status: {
              type: "string",
              description: 'Roster lifecycle filter (WI-122 grammar): "active" (default) | "archived" | "all".',
            },
          },
          execute: async (args) => {
            const status = args.status === undefined || String(args.status).trim() === "" ? "active" : String(args.status)
            if (status !== "active" && status !== "archived" && status !== "all") {
              throw new Error(`helm_peers: invalid status "${status}" — use "active" (default), "archived", or "all".`)
            }
            const peers = allPeers(this.directory).filter((p) => (status === "all" ? true : p.state === status))
            if (peers.length === 0) {
              return `No peer rows${status !== "all" ? ` with status "${status}"` : ""} — spawn one with helm_peer_spawn (brief + mail name).`
            }
            const lines = peers.map((p) => {
              let line = `- \`${p.mail ?? "?"}\` — ${p.childId}`
              if (p.label) line += ` — ${p.label}`
              if (p.preset) line += ` · preset ${p.preset}`
              if (p.wi) line += ` · ${p.wi}`
              if (p.hats.length > 0) line += ` · hats:${p.hats.map((h) => `${h.hat}@${h.revAtDon}`).join(",")}`
              if (p.parentSessionId && p.parentSessionId !== p.childId) line += ` · spawned by ${p.parentSessionId}`
              line += p.state === "archived" ? ` · ARCHIVED${p.archivedAt ? ` ${p.archivedAt.slice(0, 10)}` : ""}` : ` · active`
              return line
            })
            return [`Peer address book (${peers.length} row(s)${status !== "all" ? ` · status ${status}` : ""}):`, ...lines, "", "Mail a peer with helm_peer_message(peer: <mail>, message); reports from peers are delivered into your session automatically."].join("\n")
          },
          output: TEXT_OUT,
        })
      )

      return () => {
        spawnTool()
        messageTool()
        peersTool()
      }
    })

    // ── WI-122 — hats self-serve + child lifecycle ───────────────────────────
    // The hat wardrobe is the role-dossier store (lib/hats.ts: CAS revision
    // control); the child registry (lib/child-registry.ts) tracks who wears
    // what and the active→archived roster lifecycle. Wearer notification rides
    // the hivemind mailbox (durable, file-first, cross-restart) through the
    // onWrite callback on writeHat — the CAS core lives in the store, the
    // transport here, never the reverse.
    ctx.effect(() => {
      // The hivemind service face the notifications need (optional — a
      // standalone evolution install degrades to store-only writes, reported,
      // never thrown; same W-090 law as the dream-archive probe).
      interface HivemindMailLike {
        send: (
          sender: string,
          recipient: string,
          type: "question" | "info" | "result" | "request",
          content: string,
          groupId?: string,
        ) => { filename: string; delivered: boolean }
      }

      /**
       * The caller identity for wear/handover stamps — mirrors
       * @hive/dsh-hivemind/src/index.ts resolveCaller EXACTLY (worker = the
       * agent's id when it is not a bare-session uuid, else the coordinator
       * address). Deliberately duplicated: hivemind does not export it and a
       * cross-package import would invert the family boundary; the mirror is
       * called out in both files' comments to keep in step.
       */
      const resolveCallerIdentity = (exec: { agent?: unknown }): { sessionID: string; worker: string } => {
        const agent = exec.agent as { session?: { id?: string }; id?: string } | undefined
        const sessionID = agent?.session?.id ?? agent?.id ?? "unknown-session"
        const rawId = agent?.id
        const worker = rawId && !rawId.startsWith("session-") ? rawId : "_coordinator"
        return { sessionID, worker }
      }

      /** The write-stamp identity: a real mailbox identity, else the session id. */
      const stampWriter = (sessionID: string, worker: string): string =>
        worker !== "_coordinator" ? worker : sessionID || "unknown"

      /** Hivemind-mailbox notice to every active wearer except the writer. */
      const notifyHatWearers = (
        ev: { hatId: string; fromRev: number; toRev: number; writer: string; note: string },
        writerSessionID: string,
      ): { notified: string[]; failed: string[] } => {
        const notified: string[] = []
        const failed: string[] = []
        const wearers = activeWearersOf(this.directory, ev.hatId)
        if (wearers.length === 0) return { notified, failed }
        const horn = optionalService<HivemindMailLike>(ctx, "hivemind")
        const content =
          `[hat moved] hat "${ev.hatId}" revision ${ev.fromRev}→${ev.toRev} (writer ${ev.writer}${ev.note ? `, note: ${ev.note}` : ""}). ` +
          `You are wearing this hat: re-read it (helm_hat_read) before relying on it, and BEFORE your handover write merge your delta against the fresh revision ` +
          `(write with expectedRevision ${ev.toRev}). Archived Bosuns get no notice; on resume re-read all your hats.`
        for (const w of wearers) {
          if (w.childId === writerSessionID || (w.mail !== undefined && w.mail === ev.writer)) continue
          const recipient = w.mail ?? w.childId
          if (!horn) {
            failed.push(`${recipient} (no hivemind service in this composition — the notice is undelivered)`)
            continue
          }
          try {
            const r = horn.send(ev.writer, recipient, "info", content)
            notified.push(`${recipient} (${r.delivered ? "delivered live" : "queued"})`)
          } catch (err) {
            failed.push(`${recipient} (${err instanceof Error ? err.message : String(err)})`)
          }
        }
        return { notified, failed }
      }

      const hatListTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_hat_list",
          description:
            "List the CURRENT hat wardrobe — every role dossier with its revision. Live: hats authored by another bosun mid-task appear here immediately (re-list any time; discovery is never one-shot at spawn). " +
            "Wear one with helm_hat_don (it records the worn set on your child metadata and returns the read pointer), read with helm_hat_read, author/update with helm_hat_write.",
          parameters: {},
          output: TEXT_OUT,
          execute: async () => {
            const hats = listHats(this.directory)
            if (hats.length === 0) {
              return (
                "The wardrobe is empty — no hats exist yet. First engagement in a new domain authors the hat " +
                "(helm_hat_write, expectedRevision 0, with a `title`)."
              )
            }
            const lines = [
              `Wardrobe: ${hats.length} hat(s) — revisions are the CAS token for helm_hat_write.`,
              "",
            ]
            for (const h of hats) {
              const wearers = activeWearersOf(this.directory, h.id)
              const wornNote = wearers.length > 0
                ? ` worn by ${wearers.map((w) => `${w.wi ?? w.childId.slice(0, 8)} @${w.revAtDon}`).join(", ")}`
                : ` unworn`
              lines.push(`- ${h.id} @ rev ${h.revision} — ${h.title}${wornNote}`)
              lines.push(`    updated ${h.updated.slice(0, 16).replace("T", " ")} · last writers: ${h.writers.slice(-2).join(" | ") || "(none stamped)"}`)
              lines.push(`    ${h.excerpt}`)
            }
            lines.push("", "Don: helm_hat_don(hat) · read: helm_hat_read(hat) · update: helm_hat_write (expectedRevision = the rev above; 0 creates).")
            return lines.join("\n")
          },
        }),
      )

      const hatReadTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_hat_read",
          description:
            "Read one hat dossier in full — returns the revision alongside the text (invariant: every read carries the revision; every write declares the revision it is based on). " +
            "Wearing a hat means having read it; re-read after any change notice and before your handover write.",
          parameters: {
            hat: reqStr("Hat id (from helm_hat_list)"),
          },
          output: TEXT_OUT,
          execute: async (args) => {
            const id = normaliseHatId(String(args.hat ?? ""))
            if (!isHatId(id)) {
              return `Refused: "${String(args.hat ?? "")}" is not a hat id (lowercase [a-z0-9-], 1-64 chars). Run helm_hat_list for the wardrobe.`
            }
            const read = readHat(this.directory, id)
            if (!read) {
              return `No hat "${id}". Run helm_hat_list for the current wardrobe — new hats authored by other bosuns appear there the moment they land.`
            }
            const head = [
              `hat: ${read.hat}`,
              `revision: ${read.revision}`,
              `title: ${read.title}`,
              `updated: ${read.updated}`,
              ...(read.writers.length > 0 ? [`writers:`, ...read.writers.slice(-3).map((w) => `  - ${w}`)] : []),
              ...(read.malformed ? [`(MALFORMED FRONTMATTER — metadata block missing; treat with care)`] : []),
              "---",
            ]
            return `${head.join("\n")}\n${read.body}\n${"---"}\nRevision ${read.revision}. Any update must carry expectedRevision: ${read.revision} (re-read + merge first if yours is older).`
          },
        }),
      )

      const hatWriteTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_hat_write",
          description:
            "Write a hat dossier (CAS). You supply the COMPLETE new body; the store stamps title/revision/updated/writer. " +
            "expectedRevision is REQUIRED: the revision your write is based on (0 = create a new hat — first engagement authors its hat). " +
            "A stale base is REFUSED with the current revision named: re-read the hat, merge your delta against THAT text, and write again — no blind last-writer-wins, ever. " +
            "Every active wearer of the hat is notified via the hivemind mailbox (hat X moved rev N→M; re-read).",
          parameters: {
            hat: reqStr("Hat id (lowercase [a-z0-9-])"),
            expectedRevision: num(
              "REQUIRED: the revision this write is based on. 0 = create a new hat. Run helm_hat_read first — a stale base is refused, never merged.",
            ),
            body: reqStr(
              "The complete new dossier BODY (everything after the metadata block — the store stamps the metadata). Empty is refused.",
            ),
            title: str("The one-line hat title (REQUIRED when creating, optional when updating — omit to keep the current title)."),
            note: str("One-line note recorded with your writer stamp (e.g. 'handover delta for WI-122: sector alarm panel added')."),
          },
          output: TEXT_OUT,
          execute: async (args, exec) => {
            const { sessionID, worker } = resolveCallerIdentity(exec)
            // The body the tool accepts is markdown prose; the model may still
            // try to hand-write a frontmatter block — strip a leading one so
            // the store's metadata stays authoritative.
            let body = String(args.body ?? "")
            const fm = body.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
            if (fm) body = body.slice(fm[0].length)
            const result = writeHat(this.directory, String(args.hat ?? ""), {
              expectedRevision: typeof args.expectedRevision === "number" ? args.expectedRevision : Number.NaN,
              body,
              writer: stampWriter(sessionID, worker),
              ...(typeof args.note === "string" && args.note.trim() !== "" ? { note: args.note } : {}),
              ...(typeof args.title === "string" && args.title.trim() !== "" ? { title: args.title } : {}),
              onWrite: (ev) => notifyHatWearers(ev, sessionID),
            })
            if (!result.ok) return result.message
            const after = readHat(this.directory, result.hatId)
            return (
              `Written: hat "${result.hatId}" revision ${result.revision} (updated ${after?.updated.slice(0, 19).replace("T", " ")}). ` +
              `Your handover checklist reads the wore-set from your child metadata — don it if you are not the author-with-the-hat-off: helm_hat_don(hat:"${result.hatId}"). ` +
              `Hand edits of the .md do NOT bump the revision — always write through this tool.`
            )
          },
        }),
      )

      const hatDonTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_hat_don",
          description:
            "Don a hat: records it in YOUR worn set (child metadata — the handover checklist and the roster read it) and returns the read pointer. " +
            "Self-serve at any point in the task: dispatch-time hats are the initial outfit, never a ceiling; uncharted waters you shaped get AUTHORED at handover, not feared. " +
            "A coordinator can also hand a (newly authored) hat to a running child: pass child:<session id> — the child continues in the same session, no respawn.",
          parameters: {
            hat: reqStr("Hat id (from helm_hat_list)"),
            child: str(
              "Optional: don on behalf of THIS child session id (coordinator hands a hat to a running child). Omit = self (don onto the calling session).",
            ),
          },
          output: TEXT_OUT,
          execute: async (args, exec) => {
            const { sessionID, worker } = resolveCallerIdentity(exec)
            const hatRaw = String(args.hat ?? "")
            const hatId = normaliseHatId(hatRaw)
            if (!isHatId(hatId)) {
              return `Refused: "${hatRaw}" is not a hat id (lowercase [a-z0-9-], 1-64 chars). Run helm_hat_list for the wardrobe.`
            }
            const read = readHat(this.directory, hatId)
            if (!read) {
              return `No hat "${hatId}" to don. Run helm_hat_list — mid-task discovery is expected; a domain with no hat yet is YOUR handover delta (helm_hat_write, expectedRevision 0).`
            }
            const target = args.child === undefined || String(args.child).trim() === "" ? sessionID : String(args.child).trim()
            if (target === sessionID) {
              // self-don: the wearer records its mailbox identity so hat-change
              // notices reach it (dispatch cannot know this id in advance).
              const r = donHat(this.directory, { childId: target, hat: hatId, revAtDon: read.revision, via: "self", by: stampWriter(sessionID, worker), mail: worker })
              if (!r.ok) return r.message
              return (
                `Hat "${hatId}" donned (self) at revision ${read.revision} — you are now wearing it, and the worn set rides your child metadata. ` +
                `Read it now: helm_hat_read(hat:"${hatId}"). You will be notified via the hivemind mailbox if it moves.`
              )
            }
            // steered-don: the caller must be the child's dispatcher (or the
            // child itself — treated above).
            const rec = readChildrenLedger(this.directory).children[target]
            if (rec === undefined) {
              return `Refused: ${target} has no child-registry record — hats ride dispatch metadata (children dispatched via helm_crew_dispatch). Nothing was recorded.`
            }
            if (rec.parentSessionId !== undefined && rec.parentSessionId !== sessionID) {
              return `Refused: only the session that dispatched ${target} can hand it a hat (its dispatcher is ${rec.parentSessionId}).`
            }
            const r = donHat(this.directory, { childId: target, hat: hatId, revAtDon: read.revision, via: "steered", by: stampWriter(sessionID, worker) })
            if (!r.ok) return r.message
            return (
              `Hat "${hatId}" handed to ${target} (steered) at revision ${read.revision} — worn set updated on its registry record. ` +
              `The child picks it up on its next turn: point it at helm_hat_read(hat:"${hatId}") to sail on.`
            )
          },
        }),
      )

      const archiveTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_crew_archive",
          description:
            "Archive a finished child: move it active → archived in the roster. The session PERSISTS on disk and stays resumable (helm_crew_send still cold-resumes it; its WI linkage and worn hats stay on the record) — it just leaves the default roster. " +
            "This is the done-of-the-bosun: spawn on task start, archive when the task's part is done. Audit-logged.",
          parameters: {
            child: reqStr("The child's durable session id (helm_crew_children lists them)"),
            reason: str("Optional reason (recorded on the audit trail + roster row)."),
          },
          output: TEXT_OUT,
          execute: async (args, exec) => {
            const { sessionID } = resolveCallerIdentity(exec)
            const childId = String(args.child ?? "").trim()
            if (!childId) return "Refused: pass the child's durable session id (helm_crew_children)."
            const rec = readChildrenLedger(this.directory).children[childId]
            if (rec === undefined) {
              return `Refused: ${childId} has no child-registry record (children dispatched before the registry cannot be archived). Nothing was changed.`
            }
            if (rec.parentSessionId !== undefined && rec.parentSessionId !== sessionID) {
              return `Refused: only the dispatching session archives its own child (dispatcher of ${rec.childId.slice(0, 8)}… is ${rec.parentSessionId}).`
            }
            const r = archiveChild(this.directory, {
              childId,
              by: sessionID,
              ...(typeof args.reason === "string" && args.reason.trim() !== "" ? { reason: args.reason } : {}),
            })
            if (!r.ok) return r.message
            const hats = r.record.hats.length > 0 ? ` worn hats: ${r.record.hats.map((h) => `${h.hat}@${h.revAtDon}`).join(", ")}` : ""
            return (
              `Archived ${r.record.childId.slice(0, 8)}…${r.record.wi ? ` (bound to ${r.record.wi})` : ""}${hats}. ` +
              `Off the default roster (helm_crew_children status:"archived"|"all" shows it; it stays resumable — helm_crew_send cold-resumes it; its handover checklist stays on the record). Audit entry appended.`
            )
          },
        }),
      )

      const restoreTool = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_crew_restore",
          description:
            "Restore an archived child to the active roster (e.g. its task reopened — the whole reason archive keeps the session resumable). Back on helm_crew_children default; the Wi linkage and worn hats are untouched; audit-logged.",
          parameters: {
            child: reqStr("The child's durable session id (helm_crew_children status:\"archived\" lists them)"),
            reason: str("Optional reason (recorded on the audit trail)."),
          },
          output: TEXT_OUT,
          execute: async (args, exec) => {
            const { sessionID } = resolveCallerIdentity(exec)
            const childId = String(args.child ?? "").trim()
            if (!childId) return "Refused: pass the child's durable session id."
            const rec = readChildrenLedger(this.directory).children[childId]
            if (rec === undefined) {
              return `Refused: ${childId} has no child-registry record. Nothing was changed.`
            }
            if (rec.parentSessionId !== undefined && rec.parentSessionId !== sessionID) {
              return `Refused: only the dispatching session restores its own child (dispatcher is ${rec.parentSessionId}).`
            }
            const r = restoreChild(this.directory, { childId, by: sessionID, ...(typeof args.reason === "string" && args.reason.trim() !== "" ? { reason: args.reason } : {}) })
            if (!r.ok) return r.message
            return `Restored ${r.record.childId.slice(0, 8)}… to the active roster${r.record.wi ? ` (bound to ${r.record.wi})` : ""}. Its session persists as always — helm_crew_send works as before. Audit entry appended.`
          },
        }),
      )

      return () => { hatListTool(); hatReadTool(); hatWriteTool(); hatDonTool(); archiveTool(); restoreTool() }
    })

    // ── hive_doctrine (TOKEN-ECONOMY D6) ──────────────────────────────────────
    // The standing doctrine keeps only the every-turn core; the chapters
    // (evolution lifecycle+energy, contracts, commands) fetch on demand.
    // Census tool: the dormant mask hides it automatically; awakened
    // coordinators (and lineage children — harmless, read-only prose) see it.
    ctx.effect(() => {
      const doctrine = registerWithHelmAlias(
        ctx.tools,
        this.usageLog,
        defineTool({
          name: "hive_doctrine",
          description:
            "Fetch one HIVE doctrine chapter on demand. Topics: " +
            'evolution (the lifecycle operations + the energy table, for gap/evolve analysis), contracts (the synapse + contract-ownership method for parallel dispatches), commands (the user-command reference). The standing core already carries the summaries — fetch a chapter when its WORK begins, not before.',
          parameters: {
            topic: {
              type: "string",
              required: true,
              description: `Which chapter: ${DOCTRINE_CHAPTER_TOPICS.map((t) => `"${t}"`).join(" | ")}.`,
            },
          },
          execute: async (args) => {
            const topic = String(args.topic ?? "").trim().toLowerCase()
            const chapter = DOCTRINE_CHAPTERS[topic]
            if (!chapter) {
              return `No chapter "${topic}". Chapters: ${DOCTRINE_CHAPTER_TOPICS.map((t) => `"${t}"`).join(", ")}.`
            }
            return chapter
          },
          output: TEXT_OUT,
        })
      )
      return () => doctrine()
    })

    // ── WI-083 — HIVE-state overlay route (read-only) ────────────────────────
    // `GET /api/hive-state/session?id=<sessionId>`: the awaken/usage/dream
    // ledger replay for one session, plus live goal + agent facts where the
    // session is live. Registration is the W-090 wait form (webless profiles
    // degrade); the route is read-only over the ledgers evolution already
    // owns — no new write path, no auth posture change (board-tab contract
    // §5a precedent). See lib/hive-state.ts + lib/hive-state-route.ts.
    registerHiveStateRoute(ctx, this.directory)
  }

  /**
   * Register one command-summoned lifecycle tool on an agent's scoped context
   * and return the registration disposer. The tool retracts itself after its
   * first execution (it exists for exactly one call); it is also retracted
   * when the owning agent is disposed, so a never-called summon cannot leak
   * past the agent's lifetime.
   *
   * `parameters` defaults to `{}` (the no-argument lifecycle tools); the
   * awaken batch summon passes its `capabilities` schema. `run` always
   * receives the call's parsed args — the zero-arg tools simply ignore them.
   *
   * WI-074 opt-in consumption gate: without `consumeOnVerdict` the shared
   * contract is exactly the historical one (retract after the first call,
   * success or failure — `finally`, every path; behavior and wiring stay
   * byte-identical for the zero-arg tools). A summon opts IN to
   * refusal-is-not-consumption only by passing the flag: then its body
   * classifies the call via a `SummonOutcome` verdict, and `consumed: false`
   * leaves the summon mounted (E1/E2) while the gate appends the ONE
   * still-armed actionability line (E3/E4). The line is live-derived, not
   * template memory (I-151): it composes on the code path where the
   * non-retraction decision was literally just made for THIS call, from the
   * registration's own tool name — if the mount semantics ever change, the
   * line no longer exists rather than lying (W-049: assert on actionability —
   * what to do, what to call — never bare presence).
   *
   * WI-093: a gated summon's body may also be ASYNC (return a Promise of the
   * verdict) — the board store's advisory lock is async, so the /board-*
   * verdicts await real store transitions. The gated path awaits before
   * classifying; a REJECTED body keeps the summon armed exactly like a sync
   * throw (nothing processed, nothing consumed — E2). The non-gated path is
   * untouched: zero-arg sync tools keep their byte-identical finally-retract.
   */
  private registerLifecycleTool(
    agentCtx: import("@deepseek-ai/cordis").Context,
    name: string,
    description: string,
    run: (args: unknown) => string | SummonOutcome | Promise<string | SummonOutcome>,
    parameters: ParameterSchemaSpec = {},
    options: { consumeOnVerdict?: boolean } = {}
  ): () => void {
    let disposer: (() => void) | undefined
    // The still-armed actionability line (E3/E4). Derived from THE INVOKED
    // spelling at gate-time (exec.name — the P2 dual-name cycle means the
    // model may call the helm_* twin and must be re-taught THAT name), fires
    // only on the path where the gate kept the tool mounted, and names the
    // corrective move and the consent fact (no re-approval, nothing asked of
    // the user) rather than bare presence.
    const armedLine = (invoked: string): string =>
      `Summon still armed: this refusal consumed nothing — no entry manifested and no approval was spent, ` +
      `so no re-approval is needed for the corrected retry. Correct every ✗ line above and re-call \`${invoked}\` ` +
      `with the corrected payload; the summon stays mounted for it.`
    // P2 dual-name alias cycle: the canonical helm_* twin rides the SAME
    // definition through registerWithHelmAlias — identical schema/output/
    // execute (no fork), ONE combined disposer, so a call through either
    // spelling retracts the pair (WI-037), the stale-summon lift (WI-108)
    // drops both, and the consumption gate applies to both.
    disposer = registerWithHelmAlias(
      agentCtx.tools,
      this.usageLog,
      defineTool({
        name,
        description,
        parameters,
        execute: async (args, exec) => {
          const invoked = (exec as { name?: string } | undefined)?.name ?? name
          if (options.consumeOnVerdict !== true) {
            try {
              return run(args) as string
            } finally {
              // Turn-scoped: retract after the first call, success or failure.
              disposer?.()
            }
          }
          // ── WI-074 consumption gate (opt-in) ────────────────────────────────
          // An uncaught throw from `run` keeps the summon ARMED and surfaces
          // the ordinary way: an unprocessed error consumed nothing (E2). The
          // gated bodies catch their expected input refusals and return
          // verdicts, so nothing correctable ever reaches this line.
          // WI-093: `await` flattens a sync verdict or a Promise of one (the
          // board store's lock is async); awaiting a non-promise is a no-op,
          // so the sync bodies' classification is unchanged.
          const result = await run(args)
          if (typeof result === "string") {
            disposer?.()
            return result
          }
          if (result.consumed) {
            disposer?.()
            return result.text
          }
          // Refusal (E1): the refusal-report result rides a normal return; the
          // gate — having just decided NOT to retract for THIS call — appends
          // the one live-derived actionability line.
          return `${result.text}\n\n${armedLine(invoked)}`
        },
        output: TEXT_OUT,
      })
    )
    return () => disposer?.()
  }

  /**
   * The structural view of this service the dossier composer consumes
   * (composeEcosystemSnapshot takes primitives so T6 can reuse it without a
   * service handle).
   */
  snapshotSource = (): EcosystemSnapshotSource => ({
    directory: this.directory,
    listCapabilities: () => this.listCapabilities(),
  })

  /**
   * The compaction seam's block composer (T6): the two re-anchor ingredients
   * resolved and handed to the pure composer — the energy summary from
   * getCapabilitiesSummary (verbatim energy.ts helper) and the pre-compaction
   * dream pointers from the dream archive.
   *
   * dreamArchive is read via `ctx.get`, NOT static inject — the
   * optional-service pattern, deliberately. The cohort's hive profile always
   * mounts it, but a standalone-evolution process (including this package's
   * own test harness) does not, and a hard inject would hold the WHOLE
   * evolution service at boot for a dependency this seam can degrade without:
   * an anchor without dream pointers still restores roster/energy awareness,
   * while an unbooted evolution would take the tick, the roster, and the gate
   * down with it. The read is also failure-isolated — a throw inside this
   * serial listener fails agent PUBLICATION, so any archive misbehavior
   * (absent service, scan error, shape drift) collapses to "pointers
   * unavailable" instead.
   */
  postCompactionContext = (): string => {
    let pointers: PreCompactionDreamPointer[] | undefined
    try {
      const archive = optionalService<{ recentPreCompactionDreams?: (limit?: number) => unknown }>(this.ctx, "dreamArchive")
      const recent = archive?.recentPreCompactionDreams?.(POST_COMPACTION_DREAM_LIMIT)
      if (Array.isArray(recent)) pointers = recent as PreCompactionDreamPointer[]
    } catch {
      pointers = undefined
    }
    return composePostCompactionContext({ capabilitySummary: this.capabilitiesSummary(), dreamPointers: pointers })
  }

  // ── the awaken gate's held disposers (T2) ─────────────────────────────────
  // Both keyed by session id; see the gate listener for why not the Agent.

  private gateRestrictions = new Map<string, () => void>()
  private dormantSections = new Map<string, () => void>()

  /**
   * HELM role presets (§2.4) — the live agent face per session, recorded at
   * every publication and consulted by the `agent-preset/selected`
   * reconciliation (that event carries only sessionId). Dropped on
   * agent/disposed; overwritten by every fresh publication.
   */
  private composedAgents = new Map<string, Agent>()

  /** The agent's composed preset id, optional-service read (W-090 form): */
  private composedPresetOf(agent: { ctx?: unknown }): string | undefined {
    const presets = optionalService<{ composedPreset(ctx: unknown): string | undefined }>(this.ctx, "agentPresets")
    try {
      return presets?.composedPreset(agent.ctx)
    } catch (err) {
      // A half-mounted registry must not break the ordinary gate path — the
      // degraded answer stays `undefined` (non-role), but a swallowed read
      // that FLIPS A GATE DECISION must never be invisible (WI-123, live
      // mechanism: exactly this degradation is what masked a cold-resumed
      // role bosun's census). Loud one-line warn, nothing else changes.
      this.ctx.logger.warn?.(
        "[evolution] composedPreset read failed — the gate will treat this agent as NON-role (a HELM role composition whose read throws loses its exemption here)",
        { error: err instanceof Error ? err.message : String(err) },
      )
      return undefined
    }
  }

  /**
   * The preset a persisted peer session records about itself (WI-123 cold
   * wake fallback for ledger rows that predate the row's `preset` field).
   * ONE canonical truth, the read dsh's own ApiSession resume path makes:
   * the all-projections observation's `agentPreset` value (registered from
   * the session header at creation, advanced by `agent-preset/selected`),
   * with the header itself as the unprojected fallback. Returns undefined
   * when neither the session query service nor the value is available — the
   * caller logs that loudly (resuming unmounted is the bug this unblocks).
   */
  private async recordedPeerPreset(peerSessionId: string): Promise<string | undefined> {
    // Observation leases are caller-owned (the session-query contract — a
    // prepared session stays pinned until the lease drops). `Symbol.dispose`
    // is read dynamically: the disposable lib is not in this package's TS
    // surface, and the runtime symbol is what the contract actually ships
    // (absent at runtime → no drop; the observation reader's LRU/ref-count
    // bound the pin either way).
    const DISPOSE = (Symbol as { dispose?: symbol }).dispose
    type Observation = {
      header?: { agentPreset?: unknown }
      projections?: { values?: Record<string, unknown> }
    }
    const sq = optionalService<{
      observeSession(sessionId: string, options?: { projectionMode?: "all" | "none" }): Promise<Observation>
    }>(this.ctx, "sessionQuery")
    if (sq?.observeSession === undefined) return undefined
    let observation: Observation | undefined
    try {
      observation = await sq.observeSession(peerSessionId)
    } catch {
      // A missing/corrupt/rotating session is an honest absence: the
      // caller's loud warn covers it — this fallback must not throw out of
      // the hivemind/message emitter.
      return undefined
    }
    try {
      const projected = observation?.projections?.values?.agentPreset
      if (typeof projected === "string" && projected !== "") return projected
      const headered = observation?.header?.agentPreset
      if (typeof headered === "string" && headered !== "") return headered
      return undefined
    } finally {
      if (observation !== undefined && DISPOSE !== undefined) {
        const drop = (observation as unknown as Record<PropertyKey, unknown>)[DISPOSE]
        if (typeof drop === "function") {
          try {
            drop.call(observation)
          } catch {
            // A failed lease release must never fail the wake.
          }
        }
      }
    }
  }

  /** True when the agent's composed preset is a HELM role (helmsman/bosun/hands). */
  private isRoleComposed(agent: { ctx?: unknown }): boolean {
    return isRolePreset(this.composedPresetOf(agent) ?? "")
  }

  /**
   * Entering a role lifts exactly the holds the dormant/dream machinery
   * could otherwise leave stale (§2.4): the dormant deny mask, the dormant
   * explainer section, and the standing dream-surface mask. /summon and
   * dispatch-filter holds are lifecycle-owned and never stale here.
   */
  private liftDormantHoldsForRole(sessionId: string): void {
    for (const map of [this.gateRestrictions, this.dormantSections, this.standingDreamRestrictions]) {
      const disposer = map.get(sessionId)
      if (disposer === undefined) continue
      try {
        disposer()
      } catch {
        // already unwound with the agent's scoped world
      }
      map.delete(sessionId)
    }
  }

  /**
   * WI-108 — one LIVE summon per session. An unfired turn-scoped tool never
   * retracts by itself (only first-execute or agent disposal ends it), so a
   * REPEAT lifecycle command in the same live session collided with the stale
   * registration ("already registered in this scope"). The summon holds the
   * session's last summon disposer here and lifts it before mounting the next
   * — the previous wake brief is defunct the moment a new command fires.
   */
  private summonDisposers = new Map<string, () => void>()

  // ── dispatched-child tool filters (I-070; dsh 0.2.1 corridor) ─────────────
  // dsh 0.2.1 removed the per-request `toolFilter`/`persona` from
  // `SubagentStartRequest` (child composition moved to presets), so the
  // dispatch-scoped tool guarantee rides plugin-side:
  // `dispatchToolFilters` holds childId → filter, WRITTEN BEFORE
  // `startActivation` (keyed by the caller-minted reserved child id — the
  // child agent is created *during* that call, so a post-call write would
  // miss the creation window) and applied by the `agent/created` listener as
  // an agent-scoped `tools.restrict`. `dispatchFilterLifts` holds the exact
  // disposers (unwound with the agent's scope on dispose). Cold resume
  // re-derives from the durable usage ledger (`dispatchFilterFor`).
  private dispatchToolFilters = new Map<string, DispatchToolFilter>()
  private dispatchFilterLifts = new Map<string, () => void>()

  // ── standing dream-surface mask (TOKEN-ECONOMY D4) ────────────────────────
  // Keyed by session id like the rest. HOLDING a disposer here means "the
  // dreamtime partition is currently RESTRICTED on this session"; /dream
  // pops and calls it to open the surface, and /dream again re-applies. The
  // gate re-applies on every publication of an awakened session (fresh
  // scoped world), so a mid-dream cold-resume re-masks — rerun /dream; the
  // dream state lives on disk. agent/disposed cleans up like the others.
  private standingDreamRestrictions = new Map<string, () => void>()

  /**
   * Agents holding an OPEN dream surface (D4 auto-close): /dream stores the
   * agent when it lifts the restriction, and the `hive/dream-complete` event
   * (emitted by the tools package's hive_dream_complete) uses it to re-apply
   * the standing mask WITHOUT a second /dream keystroke. Pruned on agent
   * disposal and on every manual close; a resume between open and complete
   * leaves no entry here — the gate's re-publication re-mask is the safety
   * net, and /dream stays the manual release.
   */
  private dreamSurfaceAgents = new Map<string, Agent>()

  /**
   * Apply (or re-apply) the standing restriction for an awakened session:
   * the DREAMTIME partition always, plus the HIVEmind mailbox partition when
   * `hivemind: false` (TOKEN-ECONOMY D5-B). Filtered to what THIS process
   * registered — the same restrict()-validates-unknowns contract the dormant
   * mask honors, so a standalone-evolution install (no dream/painpoints
   * plugins) degrades to masking nothing rather than failing agent
   * publication. Idempotent for one scoped world: a repeat application on
   * the SAME world would shadow the old disposer, so the caller pattern is
   * apply-on-publication only. Returns the disposer it stored (or undefined
   * when nothing was masked).
   */
  /**
   * The awaken-gate decision body (T2/D1–D2), extracted so BOTH the
   * agent/created listener and the preset-selection reconciliation can
   * drive it (§2.4). Called only for NON-role compositions; see the
   * role exemption in the second agent/created listener.
   */
  private applyAwakenGate(
    sessionId: string,
    agent: Agent,
    depth: number | undefined,
    source: string | undefined,
  ): void {
    const ctx = this.ctx
    switch (decideGate(depth, isAwakened(this.directory, sessionId))) {
      case "skip":
        // Exempt child (depth > 0) — participants by lineage. No section, no
        // restriction, no state. (D1: dormant sessions leave no state.)
        return
      case "doctrine": {
        // Awakened coordinator: scoped standing section at 55 — after the
        // process-wide hive:roster (50), before tool guidance (100+).
        agent.ctx?.systemPrompt?.section({
          name: "hive:doctrine",
          order: 55,
          text: () => COORDINATOR_DOCTRINE,
        })
        // ── Standing dream-surface restriction (TOKEN-ECONOMY D4) ──────────
        // The dreamtime partition vanishes from the standing surface; the
        // user's /dream toggles it (see the command below). Applied on every
        // publication — including the flip (the /awaken handler calls the
        // same helper, since an awakened agent's post-flip publication only
        // happens on the next resume) and including a cold-resume MID-dream
        // (the surface re-masks: re-run /dream; a documented edge, the
        // dream state is safe on disk).
        this.applyStandingRestrictions(sessionId, agent)
        // ── Compaction seam (T6) ────────────────────────────────────────────
        // dsh publishes no standalone compaction event; a session that was
        // just summarized RE-PUBLISHES through this same event with
        // `source: "compact"`. When that happens to an AWAKENED top-level
        // coordinator — gate decision "doctrine", the only session kind
        // that owns pre-compaction HIVE state (dreams, board work items) —
        // register a second scoped section with the re-anchor block above
        // doctrine-adjacent guidance (56). Register-and-forget, same scoped
        // lifecycle as the dormant section: it belongs to this agent
        // instance and unwinds with it. One-shot by construction — the next
        // resume publishes source "resume", never "compact", so the fresh
        // scoped world re-anchors exactly once; no Map, no lift: /awaken
        // has nothing to lift from an awakened session and a double
        // registration only names-collides if the runtime ever
        // double-publishes compact for one scope, which it does not.
        if (source === "compact") {
          agent.ctx?.systemPrompt?.section({
            name: "hive:post-compaction",
            order: 56,
            text: () => this.postCompactionContext(),
          })
        }
        return
      }
      case "deny": {
        // Dormant top-level agent: hive tools vanish (restrict returns the
        // exact disposer that lifts the restriction) + the dormant
        // explainer at 51, just below the roster. Held for /awaken to lift.
        //
        // WI-066 refinement of D2: the deny mask is the census MINUS the
        // dormant OPEN surface (HIVE_DORMANT_OPEN_TOOLS) — the board's
        // discovery/authoring tools stay usable pre-awaken, so the dormant
        // session can read the wall and file on it; bind and every other
        // hive tool here still reads as absent. The subtraction happens
        // BEFORE the registration filter below: an open name never reaches
        // restrict() at all (so a board-less install cannot throw on it),
        // and a masked name that this process did not register filters out.
        //
        // deny-mask filtering: tools.restrict() VALIDATES its names against
        // the process's registered globals and THROWS on unknowns — and a
        // throw inside this serial listener fails agent publication. The
        // deny mask is therefore filtered to what THIS process registered:
        // the full cohort (production) restricts all of it; a
        // standalone-evolution install (some other profile shape) degrades
        // to masking only the tools that exist. tool-gate-sync.test.mjs
        // pins BOTH the mask and the open surface to the cohort source so
        // this filter is a safety net, not a whitelist license.
        // P2 alias cycle: the deny base covers BOTH spellings
        // (TOOL_GATE_DENY_BASE = HIVE_TOOL_NAMES ∪ alias names), while the
        // dormant-OPEN surface stays canonical-spelling — its ALIAS TWINS
        // ride the twin's openness via expandWithAliases, so WI-066's exact
        // 7-name list is preserved and an alias is open iff its twin is open.
        const openNames: readonly string[] = expandWithAliases(HIVE_DORMANT_OPEN_TOOLS)
        const deny = TOOL_GATE_DENY_BASE.filter((name) => !openNames.includes(name)).filter((name) => {
          try {
            return this.ctx.tools.get(name) !== undefined
          } catch {
            return false
          }
        })
        if (deny.length > 0) {
          const lift = agent.ctx?.tools?.restrict({ deny })
          if (lift) this.gateRestrictions.set(sessionId, lift)
        }
        const dropDormant = agent.ctx?.systemPrompt?.section({
          name: "hive:dormant",
          order: 51,
          text: () => DORMANT_NOTICE,
        })
        if (dropDormant) this.dormantSections.set(sessionId, dropDormant)
        return
      }
    }
  }

  private applyStandingRestrictions(sessionId: string, agent: Agent): (() => void) | undefined {
    // P2 alias cycle: the partition names are expanded with their helm_*
    // twins — the summon-scoped surface must not leak through the canonical
    // name either way (an alias is masked iff its twin is masked).
    const standing: readonly string[] = expandWithAliases(
      this.hivemind === false
        ? [...DREAMTIME_SUMMONED_TOOLS, ...HIVEMIND_STANDING_TOOLS]
        : DREAMTIME_SUMMONED_TOOLS
    )
    const deny = standing.filter((name) => {
      try {
        return this.ctx.tools.get(name) !== undefined
      } catch {
        return false
      }
    })
    if (deny.length === 0) return undefined
    const lift = agent.ctx?.tools?.restrict({ deny })
    if (lift) this.standingDreamRestrictions.set(sessionId, lift)
    return lift ?? undefined
  }

  // ── energy state ──────────────────────────────────────────────────────────

  readState = (): HiveState => readHiveState(this.directory)
  writeState = (state: HiveState): void => writeHiveState(this.directory, state)

  /** Mark a capability used (energy bookkeeping). Idempotent per (name, session). */
  markUsed = (capabilityName: string, sessionId: string): void => {
    markCapabilityUsed(this.directory, capabilityName, sessionId)
    this.ctx.emit("hive/capability-used", capabilityName, sessionId)
  }

  /**
   * WI-122 — stamp the dispatch into the child-registry ledger (task/hat
   * binding + roster lifecycle state). Best-effort by construction: registry
   * trouble must never fail a started child (the roster would still show the
   * session; the binding metadata would simply be absent). The audit entry is
   * written by registerChild.
   */
  registerDispatchChildLedger = (init: {
    childId: string
    address: string
    label: string
    parentSessionId?: string
    shape?: "resident" | "one-shot"
    wi?: string
    hatRevs?: Record<string, number>
  }): ChildRecord => {
    try {
      return registerChild(this.directory, init)
    } catch (err) {
      this.ctx.logger?.warn?.("[evolution] child-registry stamp failed (dispatch proceeded)", {
        childId: init.childId,
        err: err instanceof Error ? err.message : String(err),
      })
      // Return a synthetic non-persisted record — callers only read normal fields.
      return {
        childId: init.childId,
        address: init.address,
        label: init.label,
        hats: [],
        state: "active",
        dispatchedAt: new Date().toISOString(),
      }
    }
  }

  /** Run the energy tick. Guarded: skips if already ran today or no usage. */
  tick = (): { results: TickResult[]; warnings: TickResult[]; skipped: boolean } =>
    tickEnergy(this.directory)

  // ── capability presets ────────────────────────────────────────────────────

  /** List active capabilities (non-`_`-prefixed subdirectories with a preset). */
  listCapabilities = (): CapabilityInfo[] => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(this.capabilitiesPath, { withFileTypes: true })
    } catch {
      return []
    }
    // WI-107: the dsh-era spawn materializes a PAIR per capability — the
    // preset dir (manifest, dispatch material) plus the sibling `<name>.md`
    // ledger (energy). Pair them by name so the roster lists each capability
    // exactly ONCE — the dir form speaks for the pair (D7: preset wins), the
    // ledger carries its energy. Full contract in lib/roster.ts.
    return pairCapabilityEntries(entries, this.capabilitiesPath)
  }

  /** Build the capability roster text (systemPrompt section + /evolve). */
  buildRoster = (): string => {
    const caps = this.listCapabilities()
    const lines: string[] = ["## Crew Manifest (active capabilities)"]
    if (caps.length === 0) {
      lines.push("  (none)")
      return lines.join("\n")
    }
    for (const c of caps) {
      const energy = c.energy === null ? "?" : String(c.energy)
      lines.push(`  ${c.name} — energy: ${energy} — ${c.description ?? "(no description)"}`)
    }
    return lines.join("\n")
  }

  /**
   * Spawn a new capability preset: materialize `<capabilitiesPath>/<name>/`
   * with `preset.yml` + `agent.cordis.yml` (a dsh preset), and seed its
   * energy at 50 via the legacy `<name>.md` ledger the tick manages. The
   * preset is discoverable immediately (dsh preset discovery is unmemoized).
   *
   * T2/D7: an optional validated `persona` materializes the capability's rich
   * method body INTO the preset's persona text block (identity line + the
   * rendered template sections) — the method travels with the preset, so
   * dispatched children and cold resumes all read one canonical source. The
   * NO-PERSONA path is byte-identical to the pre-T2 output (pinned by test):
   * a minimal two-line spawn stays valid.
   */
  spawn = (name: string, description: string, persona?: CapabilityPersona, modelTier?: ModelTier): string => {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
      throw new Error(`invalid capability name "${name}" (lowercase letters, digits, dashes only)`)
    }
    assertCapabilityNameUsable(name)
    const dir = path.join(this.capabilitiesPath, name)
    if (fs.existsSync(dir) || fs.existsSync(path.join(this.capabilitiesPath, `${name}.md`))) {
      throw new Error(`capability "${name}" already exists`)
    }
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, "preset.yml"),
      [
        `name: ${name}`,
        `description: ${description}`,
        `order: 10`,
        // D1: the tier is PORTABLE metadata — a name for "how much model this
        // capability needs", never a provider/route. The deployment's
        // modelRoutes table (or its env overrides) turns it into a route.
        ...(modelTier ? [`model_tier: ${modelTier}`] : []),
        ``,
      ].join("\n"),
      "utf8"
    )
    fs.writeFileSync(path.join(dir, "agent.cordis.yml"), renderAgentCordisYml(name, description, persona), "utf8")
    // Seed the energy ledger (the file energy.ts reads/writes in place).
    fs.writeFileSync(
      path.join(this.capabilitiesPath, `${name}.md`),
      [
        `---`,
        `name: ${name}`,
        `description: ${description}`,
        `energy: 50`,
        `---`,
        ``,
        `# ${name}`,
        ``,
        `${description}`,
        ``,
      ].join("\n"),
      "utf8"
    )
    return dir
  }

  /**
   * The awaken batch summon's body (T2): manifest a list of approved
   * capabilities in one call. Each entry is validated (name/description
   * syntax, persona via parseCapabilityPersona) and looped through the
   * EXISTING `spawn()` — this is the ONLY mutation path; the handler never
   * hand-writes capability files (WI-036/037). A refused entry (duplicate,
   * reserved name, invalid persona) reports a ✗ line and does not abort the
   * rest of the batch.
   *
   * WI-074 recovery contract (consumption, not attempt — E1/E2): the summon
   * returns a `SummonOutcome` verdict because it registers with
   * `consumeOnVerdict`. Consumption means the payload was PROCESSED — at least
   * one entry manifested, or an explicit decline recorded (`capabilities: []`).
   * A fully-refused list (0 manifested) and an absent/non-array payload are
   * CORRECTABLE refusals: the ✗ report rides a normal result and the summon
   * stays armed for the corrected re-call (the gate appends the one armed
   * line; nothing here consumes the user's already-given approval, E4). Every
   * ✗ line names the entry, the missing field, and the canonical shape (E3,
   * SNG-035), appended from CANONICAL_SPAWN_ENTRY in one place.
   */
  spawnBatch = (rawArgs: unknown): SummonOutcome => {
    const args = (rawArgs ?? {}) as { capabilities?: unknown }
    const list = args.capabilities
    // Explicit DECLINE (E2): an empty array is the model's decision not to
    // spawn anything from this awakening — the approval is spent on a recorded
    // no, the summon consumes and retracts. (Replaces the old throw, which
    // burned the approval on a non-decision.)
    if (Array.isArray(list) && list.length === 0) {
      return {
        consumed: true,
        text:
          "Decline recorded: an empty `capabilities` array is an explicit decline of the awakening's spawn approval " +
          "— 0 entries requested, 0 manifested, nothing to correct. The summon is consumed and retracted; " +
          "no further spawning is possible through helm_awaken_spawn.",
      }
    }
    if (!Array.isArray(list)) {
      // Correctable REFUSAL (E2) — converted from the historical raw throw so
      // the still-armed actionability line rides a normal result. Absent
      // payloads include the "forgot the argument entirely" case, which the
      // scoped summon has no schema hard-require to enforce (I-058/W-046:
      // validation stays body-level and model-actionable on purpose).
      const received =
        list === undefined
          ? "the `capabilities` field is absent"
          : list === null
            ? "`capabilities` is null"
            : `\`capabilities\` is a ${typeof list}, not an array`
      return {
        consumed: false,
        text:
          "HIVE awakening manifests: refused — no payload was processed.\n\n" +
          `✗ refused (payload): the \`helm_awaken_spawn\` tool needs a NON-EMPTY \`capabilities\` array of entry objects; ` +
          `${received} — ${CANONICAL_SPAWN_ENTRY}. ` +
          "(An empty `capabilities: []` would instead be recorded as an explicit decline.)",
      }
    }
    const lines: string[] = []
    let manifested = 0
    for (let i = 0; i < list.length; i++) {
      const rec = (list[i] ?? {}) as { name?: unknown; description?: unknown; persona?: unknown; model_tier?: unknown }
      const name = typeof rec.name === "string" ? rec.name : ""
      // E3: every ✗ line names its entry even when the entry itself is
      // nameless (index identifies it; the echo names only what exists).
      const where = name ? `${i + 1}/${list.length} "${name}"` : `${i + 1}/${list.length}`
      lines.push(`Spawning ${name || `entry ${where} (no name)`}…`)
      try {
        if (typeof rec.name !== "string" || rec.name === "") {
          throw new Error(`missing required field \`name\` (received ${rec.name === undefined ? "nothing" : typeof rec.name})`)
        }
        if (typeof rec.description !== "string" || rec.description === "") {
          throw new Error(`missing required field \`description\` (received ${rec.description === undefined ? "nothing" : typeof rec.description})`)
        }
        // D1: optional — absent inherits; a present-but-unknown tier REFUSES
        // correctably (the model re-authors the entry, the summon stays armed
        // since nothing manifested).
        let modelTier: ModelTier | undefined
        if (rec.model_tier !== undefined && rec.model_tier !== null && rec.model_tier !== "") {
          if (typeof rec.model_tier !== "string") {
            throw new Error(`field \`model_tier\` must be one of: ${MODEL_TIERS.join(", ")} — never a model route (routes belong to the deployment's modelRoutes table)`)
          }
          if (!(MODEL_TIERS as readonly string[]).includes(rec.model_tier)) {
            throw new Error(`unknown model_tier "${rec.model_tier}" — tiers: ${MODEL_TIERS.join(", ")}; never a model route (routes belong to the deployment's modelRoutes table)`)
          }
          modelTier = rec.model_tier as ModelTier
        }
        const persona = parseCapabilityPersona(rec.persona)
        const dir = this.spawn(name, rec.description, persona, modelTier)
        manifested++
        lines.push(`  ✓ manifested at ${dir} (energy 50${modelTier ? `, tier ${modelTier}` : ""})`)
      } catch (err) {
        lines.push(`  ✗ refused (${where}): ${err instanceof Error ? err.message : String(err)} — ${CANONICAL_SPAWN_ENTRY}`)
      }
    }
    if (manifested === 0) {
      // Fully-refused list (E1): the report is unchanged in shape, but the
      // verdict keeps the summon armed — the corrected payload may be re-called
      // under the SAME approval (the gate appends the armed line).
      return {
        consumed: false,
        text: `HIVE awakening manifests: 0/${list.length} manifested.\n\n` + lines.join("\n"),
      }
    }
    return {
      consumed: true,
      text: `HIVE awakening manifests: ${manifested}/${list.length} manifested.\n\n` + lines.join("\n"),
    }
  }

  // ── WI-108: the /evolve mutation-apply path ─────────────────────────────────
  // Doctrine: propose via tools → operator approves → tooling executes. The
  // first two steps lived on board ledgers; the third was missing (the defect
  // WI-108 names: MUTATE was a no-op). `/evolve` now carries the executor.

  /**
   * The analysis half (`hive_evolve`): the live roster + energy, then the
   * mutation queue from hive-mutations.json — pending/approved records surface
   * here with their FULL verbatim text and approval evidence, so the
   * coordinator can report them to the operator and (during the same turn)
   * execute an approved one via hive_evolve_apply. Read-only: a malformed
   * store degrades to the honest "(unreadable)" line, never a throw.
   */
  evolveAnalysis = (): string => {
    const roster = this.buildRoster()
    const store = readMutations(this.directory)
    const lines = [roster, "", "## Mutation Queue"]
    const open = store.mutations.filter((m) => m.status === "proposed" || m.status === "approved")
    const closed = store.mutations.filter((m) => m.status === "applied" || m.status === "voided")
    if (open.length === 0 && closed.length === 0) {
      lines.push("  (no mutation records — an approved charter mutation is carried to helm_evolve_apply with its proposal text, operator approval words verbatim, and evidence)")
      return lines.join("\n")
    }
    for (const m of [...open, ...closed]) {
      lines.push(
        `  ${m.id} → ${m.target} [${m.status}]` +
          ` — proposed by ${m.proposed_by} on ${m.proposed_at}${m.evidence ? ` (proposal evidence: ${m.evidence})` : ""}`
      )
      if (m.approval) {
        lines.push(
          `    approval: operator "${m.approval.operator_verbatim}" on ${m.approval.approved_at}` +
            `${m.approval.evidence ? ` (evidence: ${m.approval.evidence})` : ""}`
        )
      }
      lines.push(`    text: ${m.text}`)
    }
    if (open.length === 0) lines.push("  (no pending mutations — every record is applied or voided)")
    return lines.join("\n")
  }

  /**
   * The executor half (`hive_evolve_apply`, WI-108): apply ONE operator-
   * approved charter mutation.
   *
   * Safety contract (W-047 / the spec's negative cases):
   *   - ONLY operator-approved mutations apply: the call must carry the
   *     approval (operator's words verbatim + date), and an existing queue
   *     record gates every field (a mismatching verbatim text is refused —
   *     operator-approved words are never approximated).
   *   - Every refusal is a body-level verdict BEFORE any write (WI-074 E1):
   *     no partial write, no state change — the summon stays armed for the
   *     corrected re-call.
   *   - The write is verified against the END-STATE, never the write's return:
   *     the persona block is re-read from disk (marker + exact verbatim text),
   *     the live roster is re-derived through pairCapabilityEntries (PR #68),
   *     and the queue record transitions to `applied` only when both hold.
   *   - No context-service surface is touched (W-090: nothing to declare) —
   *     the executor reads its own directory layout directly.
   *
   * Consumption contract (spawnBatch's): success and terminal no-ops consume
   * the summon; correctable refusals arm it.
   */
  evolveApply = (rawArgs: unknown): SummonOutcome => {
    const args = (rawArgs ?? {}) as {
      id?: unknown
      target?: unknown
      proposal?: unknown
      approval?: unknown
    }
    // ── validation: everything happens before the first write ─────────────────
    // id
    const id = typeof args.id === "string" ? args.id.trim() : ""
    if (!id) {
      return {
        consumed: false,
        text:
          "✗ refused: missing mutation `id` (a slug like 'retrain-orchestrator-charter-p2'). Nothing was written. " +
          "Re-call with id/target/approval; the queue view from helm_evolve lists pending ids.",
      }
    }
    const target = typeof args.target === "string" ? args.target.trim() : ""
    if (!target) {
      return {
        consumed: false,
        text: `✗ refused: missing mutation \`target\` (the capability whose charter grows). Nothing was written.`,
      }
    }
    // Target capability resolution — THROUGH the roster pairing (PR #68: the
    // single enumeration point; a re-glob of capabilities/ would re-double).
    const caps = this.listCapabilities()
    if (!caps.some((c) => c.name === target)) {
      return {
        consumed: false,
        text:
          `✗ refused: no capability "${target}" on the live roster (found ${caps.length ? caps.map((c) => c.name).join(", ") : "none"}). ` +
          `Nothing was written. Re-target or spawn the capability first.`,
      }
    }
    const personaFile = path.join(this.capabilitiesPath, target, "agent.cordis.yml")
    if (!fs.existsSync(personaFile)) {
      return {
        consumed: false,
        text:
          `✗ refused: capability "${target}" carries no preset persona file (${personaFile}). ` +
          `Only preset-dir capabilities with a spawn-rendered agent.cordis.yml can take a charter mutation. Nothing was written.`,
      }
    }
    // Approval — required, verbatim, non-empty.
    const approvalIn = (args.approval ?? {}) as { operator_verbatim?: unknown; approved_at?: unknown; evidence?: unknown }
    const operatorVerbatim = typeof approvalIn.operator_verbatim === "string" ? approvalIn.operator_verbatim.trim() : ""
    const approvedAt = typeof approvalIn.approved_at === "string" && approvalIn.approved_at.trim() !== "" ? approvalIn.approved_at.trim() : ""
    if (!operatorVerbatim || !approvedAt) {
      return {
        consumed: false,
        text:
          `✗ refused (unapproved): no operator approval in the call — \`approval: { operator_verbatim, approved_at }\` is REQUIRED ` +
          `and both fields must be non-empty (the operator's words VERBATIM, e.g. "Yes, evolve", plus the approval date; ` +
          `archived evidence rides along). Only operator-approved mutations apply. Nothing was written.`,
      }
    }
    // Existing record / proposal reconciliation.
    const store = readMutations(this.directory)
    const now = new Date().toISOString()
    const existing = store.mutations.find((m) => m.id === id)
    const proposalIn = (args.proposal ?? {}) as { text?: unknown; proposed_by?: unknown; proposed_at?: unknown; evidence?: unknown }
    let mutation: CharterMutation
    if (existing) {
      // The verbatim guard runs FIRST — even an applied/voided record must
      // refuse a call that tries to arrive with a DIFFERENT text: operator-
      // approved words are never substituted, whatever the record's status.
      const callText = typeof proposalIn.text === "string" && proposalIn.text.trim() !== "" ? proposalIn.text.trim() : undefined
      if (callText !== undefined && callText !== existing.text) {
        return {
          consumed: false,
          text:
            `✗ refused: the carried proposal text does not match the queue record's VERBATIM text for "${id}". ` +
            `Operator-approved words are never approximated — re-call WITHOUT the proposal object to apply the record's text as recorded.`,
        }
      }
      if (existing.status === "applied") {
        // Terminal no-op: the end-state already carries this mutation.
        return {
          consumed: true,
          text:
            `✓ already applied: mutation "${id}" hit "${existing.target}" at ${existing.applied?.at ?? "?"} — its verification: ${existing.applied?.verification ?? "(recorded)"}. ` +
            `Nothing further to do; no files were touched this call.`,
        }
      }
      if (existing.status === "voided") {
        return {
          consumed: true,
          text: `✗ refused (terminal): mutation "${id}" was VOIDED${existing.history.length > 0 ? ` (${existing.history.at(-1)!.at})` : ""} — voided records never re-apply. The summon is retracted.`,
        }
      }
      mutation = existing
    } else {
      // Cold start: the proposal rides the call (the /spawn-persona precedent —
      // the whole manifest crosses one tool boundary, then lives in the store).
      const text = typeof proposalIn.text === "string" ? proposalIn.text.trim() : ""
      if (!text) {
        return {
          consumed: false,
          text:
            `✗ refused (missing proposal): no queue record "${id}" exists and the call carries no \`proposal.text\`. ` +
            `Nothing was written. Recover the proposal from its ledger archive and re-call with proposal: { text, proposed_by, proposed_at, evidence } — ` +
            `the text must be the approved words VERBATIM, never a paraphrase.`,
        }
      }
      mutation = {
        id,
        target,
        kind: "charter",
        text,
        proposed_by: typeof proposalIn.proposed_by === "string" && proposalIn.proposed_by.trim() !== "" ? proposalIn.proposed_by.trim() : "coordinator",
        proposed_at: typeof proposalIn.proposed_at === "string" && proposalIn.proposed_at.trim() !== "" ? proposalIn.proposed_at.trim() : new Date().toISOString().slice(0, 10),
        evidence: typeof proposalIn.evidence === "string" && proposalIn.evidence.trim() !== "" ? proposalIn.evidence.trim() : undefined,
        status: "proposed",
        history: [{ at: now, from: "", to: "proposed", by: typeof proposalIn.proposed_by === "string" && proposalIn.proposed_by.trim() !== "" ? proposalIn.proposed_by.trim() : "coordinator" }],
      }
    }
    // Persona integration is a pure computation — do it BEFORE any write so a
    // malformed persona block refuses without touching anything.
    let newYml: string
    try {
      newYml = integrateCharterMutation(fs.readFileSync(personaFile, "utf8"), {
        id: mutation.id,
        approvedAt,
        evidence: typeof approvalIn.evidence === "string" && approvalIn.evidence.trim() !== "" ? approvalIn.evidence.trim() : undefined,
        text: mutation.text,
      })
    } catch (err) {
      return {
        consumed: false,
        text: `✗ refused: ${err instanceof Error ? err.message : String(err)} — nothing was written.`,
      }
    }
    // ── mutation: persona write → end-state verify → queue transition ─────────
    const lines: string[] = []
    fs.writeFileSync(personaFile, newYml, "utf8")
    lines.push(`  ✓ persona updated: ${personaFile}`)
    // W-047: verify against what ACTUALLY landed — re-read from disk.
    const written = fs.readFileSync(personaFile, "utf8")
    const endState = verifyCharterIntegration(written, { id: mutation.id, approvedAt, text: mutation.text })
    if (!endState.ok) {
      // Honest failure: the file is in an unknown state — report it, change the
      // queue only by a history note (status stays non-applied).
      const noted = transitionMutation(store, id, existing ? existing.status : "proposed", "hive_evolve_apply", `END-STATE VERIFY FAILED — ${endState.problem}`)
      writeMutations(this.directory, noted)
      return {
        consumed: false,
        text:
          `✗ FAILED END-STATE VERIFICATION (nothing is reported as applied): ${endState.problem}\n\n` +
          `The persona file was written but does not verify — re-read ${personaFile} and reconcile by hand before re-applying. ` +
          `The queue record "${id}" was NOT transitioned to applied (a history note records the failure).`,
      }
    }
    // Live roster view: the capability still lists, exactly once (W-047's
    // "verify the live state", and the PR #68 pairing keeps the pair single).
    const rosterAfter = this.listCapabilities()
    const liveEntry = rosterAfter.find((c) => c.name === target)
    const listed = rosterAfter.filter((c) => c.name === target).length
    lines.push(
      `  ✓ end-state verified: re-read persona contains the dated marker + the verbatim approved text (W-047)`
    )
    lines.push(
      `  ✓ live roster: ${target} lists ${listed === 1 ? "exactly once" : `${listed}× (UNEXPECTED)`} — ` +
        `energy ${liveEntry?.energy ?? "?"}, ${liveEntry?.description ?? "(no description)"}`
    )
    // Queue record: create-or-transition to applied, with the full lineage.
    let next = store
    if (!existing) {
      // The creation line was seeded on `mutation` (proposed, by the proposer);
      // from here the record only ever TRANSITIONS.
      next = {
        ...store,
        mutations: [...store.mutations, { ...mutation } as CharterMutation],
      }
      next = transitionMutation(next, id, "approved", "operator", `operator verbatim: "${operatorVerbatim}"`, approvedAt ? new Date(approvedAt).toISOString() : now)
    }
    next = transitionMutation(next, id, "applied", "hive_evolve_apply", `operator verbatim: "${operatorVerbatim}"`)
    const finalRecord = next.mutations.find((m) => m.id === id)!
    finalRecord.approval = {
      operator_verbatim: operatorVerbatim,
      approved_at: approvedAt,
      ...(typeof approvalIn.evidence === "string" && approvalIn.evidence.trim() !== "" ? { evidence: approvalIn.evidence.trim() } : {}),
    }
    finalRecord.applied = {
      at: now,
      files: [
        path.relative(this.directory, personaFile),
        path.relative(this.directory, mutationsPath(this.directory)),
      ],
      verification: "persona re-read contains the dated marker + verbatim text; roster pairing lists the target exactly once",
    }
    writeMutations(this.directory, next)
    lines.push(`  ✓ queue record "${id}" → applied (${mutationsPath(this.directory)})`)
    return {
      consumed: true,
      text:
        `HIVE charter mutation "${id}" applied to "${target}" under operator approval "${operatorVerbatim}" (${approvedAt}).\n\n` +
        lines.join("\n"),
    }
  }

  // ── Board command verdicts (WI-093 / user decision 2026-10-14) ────────────
  // The three /board-* commands resolve their target identically (tool arg →
  // command-line id → this session's own 1:1 item) and classify every store
  // refusal into WI-074's grammar: no-op outcomes consume (nothing to
  // correct), corrected-args-could-work refusals arm the summon, tombstones
  // terminate by ruling. The store calls below are the locked transitions in
  // @hive/dsh-board/lib/board-commands — no direct file mutation here
  // (WI-036's rule applies to the board surface too: .helm/board/ files
  // are written ONLY by the store).

  /**
   * Target resolution for all three verbs: explicit tool arg (correctable —
   * the re-call can pass another id) → command-line id → the session's own
   * item (the 1:1 bind). Returns an ARMED refusal when nothing resolves —
   * a missing id is the one "fix" the corrected re-call exists for.
   */
  private boardTargetId(input: { sessionId: string; argsId: unknown; parsedId?: string }): { id: string } | { refusal: SummonOutcome } {
    const raw = input.argsId
    if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
      const norm = normaliseItemId(String(raw))
      if (!norm) {
        return {
          refusal: {
            consumed: false,
            text:
              `✗ refused: id "${String(raw)}" is not a work-item id (WI-<digits>; case and zero-padding are forgiven). ` +
              `Nothing was written. Re-call with id:"WI-024" — helm_chart_list lists ids.`,
          },
        }
      }
      return { id: norm }
    }
    if (input.parsedId) return { id: input.parsedId }
    const own = findItemByOwner(this.directory, input.sessionId)
    if (own) return { id: own.id }
    return {
      refusal: {
        consumed: false,
        text:
          `✗ refused: no id was given and this session owns no board item (the 1:1 bind is empty — nothing rides on this session). ` +
          `Nothing was written. Re-call with id:"WI-024" once you have the target.`,
      },
    }
  }

  /** Fresh read of the target; an unknown id is an ARMED refusal (typo fix). */
  private boardReadTarget(id: string): { item: WorkItem } | { refusal: SummonOutcome } {
    const item = readItem(this.directory, id)
    if (!item) {
      return {
        refusal: {
          consumed: false,
          text:
            `✗ refused: no work item ${id} exists on this board. Nothing was written. ` +
            `Re-call with the corrected id (helm_chart_list lists ids; done items need status:"all").`,
        },
      }
    }
    return { item }
  }

  private boardSignedBy = (command: string, sessionId: string): string => `command:${command}:${sessionId}`

  /**
   * /board-close verdict: any live state → done, badged done_without_dream
   * (§5.4), the reason line recorded verbatim on the transition. Ownership:
   * the acting session or un-owned (SCHEMA §2's authoring rule); the wrong
   * owner arms the summon. ALREADY_DONE is the no-op consume.
   */
  boardCloseVerdict = async (input: { sessionId: string; parsedId?: string; parsedReason: string; args: unknown }): Promise<SummonOutcome> => {
    const rec = (input.args ?? {}) as { id?: unknown; reason?: unknown }
    const target = this.boardTargetId({ sessionId: input.sessionId, argsId: rec.id, parsedId: input.parsedId })
    if ("refusal" in target) return target.refusal
    const read = this.boardReadTarget(target.id)
    if ("refusal" in read) return read.refusal
    const item = read.item
    if (item.owner_session !== null && item.owner_session !== input.sessionId) {
      return {
        consumed: false,
        text:
          `✗ refused: ${item.id} is owned by session ${item.owner_session} — once owned, an item's state belongs to that session ` +
          `(SCHEMA §2). Nothing was written. Close it from that session, or /board-release it first to make it fluid, then re-call.`,
      }
    }
    if (item.status === "done") {
      return {
        consumed: true,
        text:
          `✓ ${item.id} ("${item.title}") is already done — nothing to close, no transition recorded. ` +
          `The summon is spent; to close a DIFFERENT item invoke /board-close again.`,
      }
    }
    const reason = typeof rec.reason === "string" && rec.reason.trim() !== "" ? rec.reason.trim() : input.parsedReason
    return (async () => {
      const r = await closeItem(this.directory, target.id, {
        actingSession: input.sessionId,
        by: this.boardSignedBy("board-close", input.sessionId),
        ...(reason ? { note: reason } : {}),
      })
      if (!r.ok) return { consumed: true, text: `✗ refused (${r.reason}): ${r.detail} — nothing was written.` }
      // WI-122 — the handover advisory (spec decision: advisory-with-log ONLY,
      // never a hard gate). Composed from artifacts (registry + hat store +
      // residue journals), appended to the close receipt, and logged. The
      // transition itself is never blocked by this path.
      const advisory = formatHandoverAdvisory(handoverChecklist(this.directory, r.item.id))
      try {
        this.ctx.logger?.info?.("[board-close] handover advisory appended", { item: r.item.id })
      } catch {
        // the advisory text itself is the load-bearing surface; logging is best-effort
      }
      return {
        consumed: true,
        text:
          `✓ closed ${r.item.id} ("${r.item.title}"): ${item.status} → done, badged done_without_dream (§5.4 — this completion has no dream, no artifacts, and the badge says so in the history).` +
          (reason ? ` Reason recorded on the transition: "${reason}".` : " No reason line was given.") +
          ` Transition signed by:${this.boardSignedBy("board-close", input.sessionId)}. Ownership is UNCHANGED — /board-release ${r.item.id} frees this session to bind new work.` +
          `\n\n${advisory}`,
      }
    })()
  }

  /**
   * /board-release verdict: un-own + tombstone + spec_hash re-stamp (§5.5).
   * An in_progress item takes `to` (todo default); a done item refuses `to`
   * (ARMED — drop it and re-call) and keeps its DONE status. Un-owned items
   * are the no-op consume. The operator-verb reading is loud in the receipt:
   * another session's claim IS released, and the receipt names it.
   */
  boardReleaseVerdict = async (input: { sessionId: string; parsedId?: string; parsedTo?: string; parsedNote: string; args: unknown }): Promise<SummonOutcome> => {
    const rec = (input.args ?? {}) as { id?: unknown; to?: unknown; note?: unknown }
    const target = this.boardTargetId({ sessionId: input.sessionId, argsId: rec.id, parsedId: input.parsedId })
    if ("refusal" in target) return target.refusal
    const read = this.boardReadTarget(target.id)
    if ("refusal" in read) return read.refusal
    const item = read.item
    if (rec.to !== undefined && rec.to !== null && String(rec.to) !== "") {
      if (rec.to !== "todo" && rec.to !== "backlog") {
        return {
          consumed: false,
          text:
            `✗ refused: to must be "todo" or "backlog" (arrived: ${JSON.stringify(rec.to)}). ` +
            `Nothing was written. Re-call with to:"todo" (or drop it — todo is the default), or to:"backlog".`,
        }
      }
      if (item.status === "done") {
        return {
          consumed: false,
          text:
            `✗ refused: ${item.id} is DONE — a release leaves the done badge alone (how an item finished is history, not a column move), so \`to\` does not apply. ` +
            `Nothing was written. Drop \`to\` and re-call to plain-release it, or /board-reopen ${item.id} to bring it back to in_progress.`,
        }
      }
    }
    if (item.owner_session === null) {
      return {
        consumed: true,
        text:
          `✓ nothing to release: ${item.id} ("${item.title}") is un-owned (${item.status}) — no session is riding it. ` +
          `The summon is spent; releasing an item needs an owner to release.`,
      }
    }
    if (item.status !== "in_progress" && item.status !== "done") {
      return {
        consumed: true,
        text:
          `✓ nothing to release: ${item.id} ("${item.title}") is ${item.status} and un-owned — queued items hold no ownership. ` +
          `The summon is spent.`,
      }
    }
    const note = typeof rec.note === "string" && rec.note.trim() !== "" ? rec.note.trim() : input.parsedNote
    return (async () => {
      const r = await releaseItem(this.directory, target.id, {
        ...(rec.to === "todo" || rec.to === "backlog" ? { to: rec.to } : {}),
        by: this.boardSignedBy("board-release", input.sessionId),
        ...(note ? { note } : {}),
      })
      if (!r.ok) return { consumed: true, text: `✗ refused (${r.reason}): ${r.detail} — nothing was written.` }
      return {
        consumed: true,
        text:
          r.action === "demoted"
            ? `✓ released ${r.item.id} ("${r.item.title}"): was in_progress (owner ${item.owner_session}) → ${r.item.status}; owner_session + group_id cleared; the released session is tombstoned in released_sessions[]; spec_hash re-stamped.`
            : `✓ released ${r.item.id} ("${r.item.title}") from its owner ${item.owner_session}: status STAYS done (the release never redefines how work finished); owner_session + group_id cleared; the released session is tombstoned in released_sessions[]; spec_hash re-stamped. That session can bind fresh work again — the WI-083 unblock.`,
      }
    })()
  }

  /**
   * /board-reopen verdict: done → in_progress with WI-069's ownership rule.
   * Tombstones are the ONE terminal refusal here (explicit ruling: §5.5's
   * history is not a correctable flag). Wrong-owner and owns-another-item
   * refusals ARM the summon — /board-release the blocking item, or pass
   * another id. ALREADY_IN_PROGRESS and NOT_DONE are the no-op consumes.
   */
  boardReopenVerdict = async (input: { sessionId: string; parsedId?: string; parsedNote: string; args: unknown }): Promise<SummonOutcome> => {
    const rec = (input.args ?? {}) as { id?: unknown; note?: unknown }
    const target = this.boardTargetId({ sessionId: input.sessionId, argsId: rec.id, parsedId: input.parsedId })
    if ("refusal" in target) return target.refusal
    const read = this.boardReadTarget(target.id)
    if ("refusal" in read) return read.refusal
    const item = read.item
    if (item.released_sessions.includes(input.sessionId)) {
      return {
        consumed: true,
        text:
          `✗ terminal: this session (${input.sessionId}) was RELEASED from ${item.id} — it is tombstoned in the item's released_sessions[] (§5.5: the tombstone is history, not a stale flag). ` +
          `The summon is consumed: no argument corrects a tombstone. A different session may reopen ${item.id}, or bind fresh work of its own.`,
      }
    }
    if (item.status === "in_progress") {
      return {
        consumed: true,
        text:
          `✓ nothing to reopen: ${item.id} ("${item.title}") is already in progress (owner ${item.owner_session ?? "unset"}) — it is open. The summon is spent.`,
      }
    }
    if (item.status !== "done") {
      return {
        consumed: true,
        text:
          `✓ nothing to reopen: ${item.id} ("${item.title}") is ${item.status} — a queued item was never closed. ` +
          `The summon is spent; opening a queued item is helm_chart_bind's job, not a reopen.`,
      }
    }
    if (item.owner_session !== null && item.owner_session !== input.sessionId) {
      return {
        consumed: false,
        text:
          `✗ refused: ${item.id} ("${item.title}") is owned by session ${item.owner_session} — the blocking owner. ` +
          `Nothing was written. /board-release ${item.id} first (that un-tombs nothing but clears the claim), then re-call; or reopen it from the owning session.`,
      }
    }
    if (item.owner_session === null) {
      // Adoption requires the acting session to be FREE (1:1, Q7) — the same
      // armed-when-wrong shape as the blocking-owner refusal above; the store
      // re-verifies under the lock.
      const owned = findItemByOwner(this.directory, input.sessionId)
      if (owned) {
        return {
          consumed: false,
          text:
            `✗ refused: this session already owns ${owned.id} ("${owned.title}") — session⟷item is strictly 1:1 (Q7). ` +
            `Nothing was written. /board-release the owned item first, then re-call; adoption then re-stamps ownership.`,
        }
      }
    }
    const note = typeof rec.note === "string" && rec.note.trim() !== "" ? rec.note.trim() : input.parsedNote
    return (async () => {
      const r = await reopenItem(this.directory, target.id, input.sessionId, {
        by: this.boardSignedBy("board-reopen", input.sessionId),
        ...(note ? { note } : {}),
      })
      if (!r.ok) return { consumed: true, text: `✗ refused (${r.reason}): ${r.detail} — nothing was written.` }
      return {
        consumed: true,
        text:
          r.action === "adopted"
            ? `✓ reopened ${r.item.id} ("${r.item.title}"): done → in_progress, and this session ADOPTED it (owner_session + group_id stamped together). done_without_dream cleared.`
            : `✓ reopened ${r.item.id} ("${r.item.title}"): done → in_progress; ownership stays with this session. done_without_dream badge cleared.`,
      }
    })()
  }

  /**
   * Dissolve a capability: move its preset dir + energy ledger from
   * `capabilities/` to `dissolved/` (the void). Never deletes — the void
   * remembers, and resurrection is a move back.
   */
  dissolve = (name: string): void => {
    const dir = path.join(this.capabilitiesPath, name)
    const ledger = path.join(this.capabilitiesPath, `${name}.md`)
    if (!fs.existsSync(dir) && !fs.existsSync(ledger)) {
      throw new Error(`no such capability "${name}"`)
    }
    const dissolvedDir = path.join(this.directory, ".helm/agents/dissolved")
    fs.mkdirSync(dissolvedDir, { recursive: true })
    if (fs.existsSync(dir)) {
      fs.renameSync(dir, path.join(dissolvedDir, name))
    }
    if (fs.existsSync(ledger)) {
      fs.renameSync(ledger, path.join(dissolvedDir, `${name}.md`))
    }
  }

  /** The compaction/roster summary (verbatim energy.ts helper). */
  capabilitiesSummary = (): string | null => getCapabilitiesSummary(this.capabilitiesPath)
}

/**
 * How a dispatched child runs (the dsh subagent matrix, restricted to the two
 * legs HIVE uses):
 * - "resident" — background continuable child: the dispatch returns the child's
 *   durable session id, the report arrives as a message, `send_message` can
 *   steer the child later, and it cold-resumes across process restarts. The
 *   ONLY shape for capability workers (they are services, not calls).
 * - "one-shot" — synchronous consult: blocks until the child settles and
 *   returns its final output as the tool result directly. For short,
 *   self-contained, result-shaped tasks only.
 */
export type DispatchShape = "resident" | "one-shot"

/**
 * Read-only enforcement contract for capability presets that must not mutate
 * state (the Phase-1/2 follow-up). `toolFilter` is a field on the
 * continuable-spawn REQUEST (`SubagentStartRequest.toolFilter`), snapshotted
 * into the child's durable descriptor and installed by the continuation
 * manager via `applyChildComposition` as a scoped `tools.restrict()` in the
 * child's creation window — the named tools vanish from the child's prompt
 * AND refuse to execute, on cold resume too. The PRESET cannot self-declare
 * it; the CALLER passes it at spawn.
 *
 * This is the canonical filter for the dreamcatcher preset (which mounts all
 * 9 dream tools but is read-only by persona): the 5 mutation tools are denied,
 * leaving rank/query/list/detect_duplicates + the fs read tools. The Phase-5
 * capability-dispatch seam applies this when it spawns a dreamcatcher child.
 */
export const DREAMCATCHER_READ_ONLY_TOOL_FILTER = {
  deny: [
    "hive_dream_residue",
    "hive_dream_harvest",
    "hive_dream_artifact_create",
    "hive_dream_supersede",
    "hive_dream_mark_stale",
    "hive_dream_begin",
    "hive_dream_complete",
  ],
} as const

/** A plugin-owned built-in dispatchable through hive_dispatch's `builtin/` prefix. */
export interface BuiltinAgentDef {
  id: string
  description: string
  /** Full persona composed into the child — plugin-side material, no preset install needed. */
  persona: string
  /** Caller-side tool restriction (I-070: enforcement is caller-side, never preset-declared). */
  toolFilter: { deny: readonly string[] }
  /** Permitted shapes, FIRST entry = default. */
  shapes: readonly [DispatchShape, ...DispatchShape[]]
  /** When to pick which shape — surfaced in the dispatch contract. */
  shapeGuidance: string
  /**
   * TOKEN-ECONOMY D2 — the built-in's declared model TIER per shape (never a
   * provider/route: the deployment's `modelRoutes` table owns that mapping).
   * A shape with no entry inherits the session's model. Overridable per call
   * (`model:` arg) and per machine (`HIVE_MODEL_<ID>`, e.g.
   * HIVE_MODEL_DREAMCATCHER).
   */
  modelTier?: Partial<Record<DispatchShape, ModelTier>>
  /**
   * TOKEN-ECONOMY D7 — the one-shot consult's ALLOW list. A one-shot consult
   * only ever needs a handful of read tools; carrying the full base harness
   * surface for a 2-4 turn consult is pure standing waste. When set, the
   * one-shot spawn passes `{ allow: [...] }` (ToolRestriction supports
   * allow: everything else is removed) instead of the deny filter. The
   * resident shape ignores it.
   */
  oneShotAllow?: readonly string[]
}

/**
 * Pure TOKEN-ECONOMY D7 helper: the toolFilter the start request carries for
 * this built-in + shape. Allow wins on one-shot when the def declares it;
 * deny (the I-070 caller-side restriction) is the fallback everywhere else.
 * Exported for the contract tests.
 */
export const childToolFilterFor = (
  def: BuiltinAgentDef | undefined,
  shape: DispatchShape
): { allow: readonly string[] } | { deny: readonly string[] } | undefined =>
  def === undefined
    ? undefined
    : shape === "one-shot" && def.oneShotAllow
      ? { allow: [...def.oneShotAllow] }
      : { deny: [...def.toolFilter.deny] }

/**
 * I-070 re-derivation (dsh 0.2.1 corridor): reconstruct a dispatched child's
 * tool restriction from the durable usage ledger for a cold-resumed child the
 * run-scoped map has no entry for. Only built-ins carry filters (capability
 * children run with the parent surface, exactly as in 0.2.0 when their
 * request carried no filter). Best-effort: unreadable/missing records read as
 * "no restriction" — the ledger row is written at activation time, before the
 * child's first turn, so the window where both paths miss is a torn write
 * (fire-and-forget append), not a lifecycle gap.
 */
export const dispatchFilterFromLedgerRecords = (
  records: readonly Record<string, unknown>[],
  sessionId: string
): DispatchToolFilter | undefined => {
  const hits = records.filter((r) => r.kind === "dispatch-activated" && String(r.childId ?? "") === sessionId)
  const last = hits[hits.length - 1] as { address?: unknown; shape?: unknown } | undefined
  if (!last) return undefined
  const address = String(last.address ?? "")
  if (!address.startsWith("builtin/")) return undefined
  const def = BUILTIN_AGENTS[address.slice("builtin/".length)]
  if (!def) return undefined
  const shape: DispatchShape = last.shape === "one-shot" ? "one-shot" : "resident"
  return childToolFilterFor(def, shape)
}

/**
 * The plugin-owned built-ins. One table row is the whole cost of adding the
 * next one: persona material ships in the package, the shape policy carries
 * the "when which shape" rules, and dispatch stays a single tool.
 */
export const BUILTIN_AGENTS: Record<string, BuiltinAgentDef> = {
  dreamcatcher: {
    id: "dreamcatcher",
    description: "the dream-archive agent — Recall consults and Audit scans over the workspace's `.helm/dreams/`",
    persona: DREAMCATCHER_DISPATCH_PERSONA,
    toolFilter: DREAMCATCHER_READ_ONLY_TOOL_FILTER,
    shapes: ["resident", "one-shot"],
    shapeGuidance:
      "resident (default) for Recall-integrated task work and Audit scans — audit runs minutes over the whole " +
      "archive and its findings arrive as a report message; one-shot for Recall consults — short, read-only, " +
      "and the dossier returns inline as this tool's result",
    // D2: Recall is a lexical-rank + regroup task — mechanical tier routes it
    // to the cheapest correct model via the deployment's table; Audit reads the
    // whole archive for contradictions — one step up. Override: `model:` arg
    // or HIVE_MODEL_DREAMCATCHER (wins over both tiers).
    modelTier: { "one-shot": "mechanical", resident: "standard" },
    // D7: the one-shot Recall consult sees ONLY the dream read tools — not the
    // base harness surface (the persona needs nothing else; the dispatch seam
    // carries dream artifacts in via dream_ids).
    oneShotAllow: [
      "hive_dream_rank",
      "hive_dream_query",
      "hive_dream_list",
      "hive_dream_detect_duplicates",
    ],
  },
}

/**
 * Parse a hive_dispatch address into its target. Three forms:
 * - `builtin/<id>`   — plugin-owned built-in (BUILTIN_AGENTS).
 * - `capability/<name>` — a workspace capability from the roster.
 * - `<name>` (bare)  — compat form, canonicalized to `capability/<name>`.
 * Bare names of built-ins are refused with the canonical form in the message,
 * so the address type is always explicit at the call site.
 */
export function parseDispatchTarget(spec: string): { kind: "builtin" | "capability"; id: string } {
  const trimmed = spec.trim()
  if (!trimmed) {
    throw new Error(`helm_crew_dispatch: empty address — pass "capability/<name>", "builtin/<id>", or a bare "<name>"`)
  }
  if (trimmed.startsWith("builtin/")) {
    const id = trimmed.slice("builtin/".length)
    if (!BUILTIN_AGENTS[id]) {
      throw new Error(
        `unknown built-in "${id}" — known: ${Object.keys(BUILTIN_AGENTS).map((b) => `builtin/${b}`).join(", ")}`
      )
    }
    return { kind: "builtin", id }
  }
  const id = trimmed.startsWith("capability/") ? trimmed.slice("capability/".length) : trimmed
  if (BUILTIN_AGENTS[id]) {
    throw new Error(
      `"${id}" is a plugin-owned built-in — dispatch it as "builtin/${id}". ` +
        `Bare names address workspace capabilities only, so the two never collide.`
    )
  }
  if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
    throw new Error(`invalid capability id "${id}" (lowercase letters, digits, dashes)`)
  }
  return { kind: "capability", id }
}

/**
 * Compose the child's DURABLE label. `list_agents` entries carry id / activity
 * / mode / label and nothing else — the label is the only identity carrier —
 * so the dispatch address is ALWAYS its prefix: an orchestrator label is
 * composed AFTER the address, never replacing it. A label that already starts
 * with the address is used as-is (no double prefix). Non-resident shapes get a
 * shape suffix so a one-shot consult is never confused with a steerable child.
 */
export function composeDispatchLabel(address: string, label?: string, shape?: DispatchShape): string {
  const shapeSuffix = shape && shape !== "resident" ? ` (${shape})` : ""
  if (!label) return `${address}${shapeSuffix}`
  if (label.startsWith(address)) return `${label}${shapeSuffix}`
  return `${address}${shapeSuffix} · ${label}`
}

/**
 * WI-122 — the task/hat metadata carriers on the durable label: the address
 * stays the prefix (that contract is load-bearing — see composeDispatchLabel),
 * the caller's label stays next, and the binding tail (board item, dispatch
 * hats) is appended last. `labels carry WI-id + hats` is the spec's display
 * invariant: hive_children and the DSH session list read the label, so the
 * binding rides where every existing viewer already looks.
 */
export function composeDispatchMetaLabel(
  address: string,
  label: string | undefined,
  meta: { wi?: string; hats?: readonly string[] },
  shape?: DispatchShape,
): string {
  const base = composeDispatchLabel(address, label, shape)
  const parts: string[] = []
  if (meta.wi) parts.push(meta.wi)
  if (meta.hats && meta.hats.length > 0) parts.push(`hats:${meta.hats.map((h) => normaliseHatId(h)).join("+")}`)
  return parts.length > 0 ? `${base} · ${parts.join(" · ")}` : base
}

/**
 * WI-122 — the dispatch-time hat outfit block (dispatch injects the initial
 * pointers, self-serve extends it mid-task). Rides the task prompt so the
 * child learns its outfit + the don contract before its first step.
 */
function composeHatOutfitBlock(
  resolved: Array<{ id: string; title: string; revision: number }>,
): string {
  const lines = [
    `# Hats for this task (initial outfit — dispatch-time is never a ceiling)`,
    "",
    ...resolved.map((h) => `- ${h.id} @ revision ${h.revision} — ${h.title}`),
    "",
    `Wear + read them now: call helm_hat_don for each (it records your worn set on your child metadata and returns the read pointer), then helm_hat_read. The worn set is what the handover checklist and the roster display.`,
    `Mid-task drift into new domains: helm_hat_list always reflects the CURRENT wardrobe — don what exists (helm_hat_don), and when nothing exists for a domain you shaped, AUTHOR it at handover (helm_hat_write, expectedRevision 0 for a new hat; re-read + merge, then write against the fresh revision for an existing one).`,
  ]
  return lines.join("\n")
}

/**
 * Capability names owned by the plugin itself. With dispatch addressing this
 * guard has ONE job left: `/spawn` never manifests a capability whose name
 * would read as the built-in to muscle memory and tooling written before the
 * `builtin/` prefix existed. Dispatching the built-in goes through
 * `builtin/<id>`, so no shadowing is possible by construction.
 */
export const RESERVED_CAPABILITY_NAMES = ["dreamcatcher"] as const

/** Refuse to manifest a reserved name. Creation-time only. */
export function assertCapabilityNameUsable(name: string): void {
  if (!RESERVED_CAPABILITY_NAMES.includes(name as (typeof RESERVED_CAPABILITY_NAMES)[number])) return
  throw new Error(
    `capability name "${name}" is reserved for the built-in dream-archive agent — dispatch it as ` +
      `"builtin/dreamcatcher" and pick another name for the capability`
  )
}

/**
 * Parse the dispatch `model` argument into dsh's composite route parts.
 *
 * The string form is `"<provider>/<model-id>"` — everything before the FIRST
 * "/" is the provider route name, everything after is the model id (model
 * ids may themselves contain slashes: `"berget/zai-org/GLM-5.3-Flash"` or
 * `"berget/Qwen/Qwen3.8-27B-FP8"`). A value WITHOUT "/" is a bare model id
 * on the dispatching agent's own provider. Empty/whitespace throws.
 */
export function parseModelSpec(modelSpec: string): { provider?: string; model: string } {
  const trimmed = modelSpec.trim()
  if (!trimmed) {
    throw new Error(`helm_crew_dispatch: empty model override — pass "<provider>/<model-id>" or a bare "<model-id>"`)
  }
  const slash = trimmed.indexOf("/")
  if (slash === -1) return { model: trimmed }
  return { provider: trimmed.slice(0, slash), model: trimmed.slice(slash + 1) }
}

/**
 * Compose the per-child persona for a workspace CAPABILITY dispatch (T5/D7
 * persona-carried transport): identity line + the capability's OWN material
 * (its method, resolved by `resolveCapabilityMaterial` — preset persona text
 * or legacy ledger body) + the plugin's capability standing context
 * (CAPABILITY_STANDING — doctrine, capability-independent, appended even on
 * a material miss). Material failure is non-fatal: identity + standing only.
 *
 * This return value is passed VERBATIM as the start request's
 * `SubagentStartRequest.persona` — it is therefore the exact text the child's
 * system prompt mounts and the durable descriptor snapshots (cold-resume
 * safe). The dispatch task prompt (`args.prompt`) stays the task brief only:
 * the method travels here, not into the brief.
 *
 * Built-ins are NOT routed through this composer — `BUILTIN_AGENTS[...].persona`
 * is their full method and is passed through untouched (pinned byte-identical
 * by test); the standing context is capability-worker doctrine, not theirs.
 *
 * The capability roster is deliberately NOT included: dsh composes the
 * process-level `hive:roster` systemPrompt section into EVERY agent in the
 * process (including spawned children), so an in-persona roster arrived as a
 * literal duplicate in the child's system prompt (seen in live dispatch
 * transcripts). The persona keeps the child-identity line — the SHADOW-009
 * "the child's own capability names itself first" property — and the method
 * material, while the roster comes exactly once from the system-prompt
 * assembly.
 */
export function composeDispatchPersona(capabilityId: string, options?: { material?: string }): string {
  const parts = [`You are the \`${capabilityId}\` HIVE capability, dispatched as a resident continuable child of the coordinator.`]
  const material = options?.material?.trim()
  if (material) parts.push(material.trimEnd())
  parts.push(CAPABILITY_STANDING)
  return parts.join("\n\n")
}

export default Evolution

// dsh loader contract: the loader applies the DEFAULT export only (W-045) —
// inject rides on the class as `static inject` above. Named re-exports below
// are for consumers/tests, never read by the loader.
export { readHiveState, writeHiveState, markCapabilityUsed, tickEnergy, getCapabilitiesSummary }
export { CAPABILITY_STANDING }
export { resolveCapabilityMaterial } from "./lib/material.js"
// WI-107: the roster pairing contract — exported for the tests (and any
// future consumer that needs pair-by-name enumeration without the service).
export { pairCapabilityEntries } from "./lib/roster.js"
export type { CapabilityDirEntry } from "./lib/roster.js"
// WI-122: the hat store, child registry and handover checklist — exported for
// the tests and any future consumer (the UI surface reads the ledgers, never
// through the service).
export {
  listHats,
  readHat,
  writeHat,
  hatSummary,
  renderHatFrontmatter,
  parseHatFile,
  normaliseHatId,
  isHatId,
  hatsDir,
  HATS_DIRNAME,
} from "./lib/hats.js"
export type { HatSummary, HatRead, HatWriteInput, HatWriteEvent, HatWriteResult, HatFrontmatter } from "./lib/hats.js"
export {
  readChildrenLedger,
  writeChildrenLedger,
  updateChild,
  registerChild,
  donHat,
  archiveChild,
  restoreChild,
  appendChildAudit,
  activeWearersOf,
  childrenOfWi,
  normaliseWiId,
  childrenLedgerPath,
  childrenAuditPath,
} from "./lib/child-registry.js"
export type {
  ChildRecord,
  ChildrenLedger,
  ChildLifecycle,
  HatDonVia,
  WornHat,
  ChildAuditEvent,
} from "./lib/child-registry.js"
export { handoverChecklist, formatHandoverAdvisory, hasDreamResidue } from "./lib/handover.js"
export type { HandoverCheck } from "./lib/handover.js"
// TOKEN-ECONOMY D1: the tier-routing surface — exported for the dispatch
// tests and for any future consumer that needs to resolve routes without
// booting the service.
export {
  capabilityEnvName,
  tierEnvName,
  splitRoute,
  resolveModelRoute,
  readPresetModelSpec,
  MODEL_TIERS,
} from "./lib/model-tiers.js"
export type { ModelTier, ModelRouteTable, ModelRouteSource, ResolvedModelRoute } from "./lib/model-tiers.js"
// Re-exported for the tests (and consumers) so fixture presets render through
// the SAME writer the plugin ships — no copy-pasted yml shape to drift.
export { renderAgentCordisYml } from "./lib/persona.js"
export type { HiveState, TickResult }
