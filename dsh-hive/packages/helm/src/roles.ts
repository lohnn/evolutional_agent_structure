/**
 * @hive/dsh-helm — pure role-policy definitions (HELM role presets, design §1/§5).
 *
 * Role preset ids, the per-role allowed-tool tables, the caller→target
 * dispatch policy, and legacy-id normalization. Shared verbatim by
 * helm_dispatch (src/index.ts), the future Host role gate (phase 3), and the
 * test suites — so one policy table cannot drift between them.
 *
 * W-044: this module has NO runtime `@deepseek-ai/*` imports and must never
 * grow any; it is mounted in Host and Agent scopes alike and imported by
 * evolution (phase 3) under link:-installed profiles. Keep it pure.
 *
 * Dispatch-target semantics (design §5.1): `role` is the exact preset id —
 * there is no second role registry. `helmsman` is never a dispatch target for
 * any caller (policy §1: "Not a dispatch target for Helmsman or Bosun"; the
 * legacy row enumerates "bosun, hands, or a custom registered preset id").
 */

// ── Role ids (design §0.1: helmsman / bosun / hands) ────────────────────────

export const HELMSMAN = "helmsman"
export const BOSUN = "bosun"
export const HANDS = "hands"

export type RolePresetId = typeof HELMSMAN | typeof BOSUN | typeof HANDS

export const ROLE_PRESET_IDS: readonly RolePresetId[] = [HELMSMAN, BOSUN, HANDS]

export function isRolePreset(id: string | undefined): id is RolePresetId {
  return id === HELMSMAN || id === BOSUN || id === HANDS
}

// ── Tool families (design §1 policy table) ──────────────────────────────────

/** The six HELM orchestration tools registered by @hive/dsh-helm. */
export const HELM_TOOLS: readonly string[] = [
  "helm_dispatch",
  "helm_status",
  "helm_prompt",
  "helm_collect",
  "helm_resume",
  "helm_cancel",
]

/** Chart reads — exactly list/search/read per §1. */
export const CHART_READ_TOOLS: readonly string[] = [
  "hive_board_list",
  "hive_board_search",
  "hive_board_read",
]

/**
 * Chart author/route surface (WI-123 Phase 3: "Helmsman manages, bosuns own").
 * Filing, specing, titling and tagging are MANAGEMENT — both the Helmsman
 * and Bosuns carry it; ownership (bind/assign) is a separate family below.
 */
export const CHART_MANAGE_TOOLS: readonly string[] = [
  "hive_board_create",
  "hive_board_respec",
  "hive_board_retitle",
  "hive_board_tag",
]

/**
 * Chart ownership surface (WI-123 Phase 3): `hive_board_bind` takes an item
 * in the session's OWN name (bosun/hands top-level presets are bind-eligible
 * without /awaken), `hive_board_assign` stamps a NAMED peer session on
 * behalf of the dispatcher — and WI-124 adds `hive_board_close`, the
 * owner-only DONE transition (a bosun closes its OWN item; the Helmsman
 * preset manages and never closes: closing is an ownership-state act, and
 * un-owned items stay the operator lane's /board-close). Unlike the other
 * chart tables this one names BOTH spellings of the close pair: the
 * deny-set math below is an EXACT allowed-name set, so an alias twin missing
 * from the table masks the canonical name behind the legacy one (the
 * WI-124/newer-family discipline — same reason BOSUN_MAIL_TOOLS names both).
 * The pre-existing single-spelling chart tables keep their shape; widening
 * them is a separate policy pass.
 */
export const CHART_OWNERSHIP_TOOLS: readonly string[] = [
  "hive_board_bind",
  "hive_board_assign",
  "hive_board_close",
  "helm_chart_close",
]

/** Comms — chart-write, lifecycle, and painpoint tools are not included. */
export const COMMS_TOOLS: readonly string[] = [
  "hive_signal",
  "hive_listen",
  "hive_sent",
  "hive_retire",
]

/**
 * WI-123 Phase 1+2 — the PEER family: the top-level peer address book
 * (spawn/message/list), canonical + alias spellings. Helmsman-only station
 * surface (the peer topology's control leg); bosun peers get the mail leg
 * through BOSUN_MAIL_TOOLS below. Like COMMS above, this names both
 * spellings of each pair so the deny-set math (exact allowed-name set) can
 * never mask a tool behind its alias twin.
 */
export const PEER_TOOLS: readonly string[] = [
  "hive_peer_spawn",
  "helm_peer_spawn",
  "hive_peer_message",
  "helm_peer_message",
  "hive_peers",
  "helm_peers",
]

/**
 * WI-123 Phase 2 — the bosun mail channel. A PEER bosun's ONLY way back to
 * its coordinator is the hivemind mailbox: hive_signal (write) and
 * hive_listen (read pending mail after a restart queued it while the peer
 * was cold). helm_peer_message is admitted as well (peer-to-peer steering).
 * This deliberately widens the delegated CHILD bosun's surface by the same
 * pair — a child asking its Helmsman a mid-task question through the mailbox
 * is the same one mechanism, and the topology must not fork here.
 */
export const BOSUN_MAIL_TOOLS: readonly string[] = [
  "hive_signal",
  "helm_comms_signal",
  "hive_listen",
  "helm_comms_listen",
  "hive_peer_message",
  "helm_peer_message",
]

/**
 * Work set **W**. `bash` and `pwsh` are platform alternatives: the standard
 * preset's `disabled: !!js` rows expose exactly one per platform, so the
 * runtime census never contains both; the declarative allowed set carries both.
 */
export const WORK_TOOLS: readonly string[] = [
  "bash",
  "pwsh",
  "read",
  "read_image",
  "write",
  "edit",
  "glob",
  "grep",
  "job_output",
  "job_list",
  "job_kill",
  "todo_write",
  "web_fetch",
  "web_search",
]

/** Per-role allowed model tools. Everything not allowed is denied. */
export const ROLE_ALLOWED_TOOLS: Record<RolePresetId, readonly string[]> = {
  // Helmsman (WI-123 Phase 3): six helm_* + the chart management surface
  // (reads + create/respec/retitle/tag + assign — manages and routes, stamps
  // owners on behalf) + comms + the WI-123 Phase 1+2 peer family. NEVER
  // hive_board_bind: the Helmsman manages work items; assign a bosun as
  // owner. No work tools.
  [HELMSMAN]: [...HELM_TOOLS, ...CHART_READ_TOOLS, ...CHART_MANAGE_TOOLS, "hive_board_assign", ...COMMS_TOOLS, ...PEER_TOOLS],
  // Bosun (WI-123 Phase 3): work set W + all six helm_* tools + the full
  // chart surface — reads, manage (file/spec while routing), and ownership
  // (bind its own item as a top-level peer WITHOUT /awaken; assign a named
  // peer/time-successor on behalf; WI-124: close its OWN item — the
  // done-gate deadlock fix) + the WI-123 Phase 2 peer mail channel.
  // Generic subagent/workflow cargo denied.
  [BOSUN]: [
    ...WORK_TOOLS,
    ...HELM_TOOLS,
    ...CHART_READ_TOOLS,
    ...CHART_MANAGE_TOOLS,
    ...CHART_OWNERSHIP_TOOLS,
    ...BOSUN_MAIL_TOOLS,
  ],
  // Hands: work set W only. Every dispatch/control and chart surface denied.
  [HANDS]: [...WORK_TOOLS],
}

// ── Role-gate math (design §2.3; phase 3) ───────────────────────────────────

/**
 * PTC transport reserved names: `tools.restrict()` REFUSES them by contract
 * (dsh-tools rejects exactly this name in allow/deny lists — a reserved
 * presentation transport, not a normal registration). Inlined as a local
 * brand on purpose (W-044: the pure module carries no @deepseek-ai imports).
 * `run_code` is still DENIED in every role — via the execution guard, which
 * enforces the exact allowed-name set at execution time.
 */
export const RESERVED_TRANSPORT_TOOLS: readonly string[] = ["run_code"]

/**
 * Compute a role's Host-global deny set per §2.3 (fail-closed, subtract-all-
 * unapproved): every tool currently visible in the GLOBAL census that the
 * role's allowed table does not admit. Scope-local names never enter — they
 * are preset- or agent-owned and governed by the guard + declarations.
 *
 * Reserved transport names are excluded (restrict() would throw on them, and
 * a thrown restriction at agent/created would reject publication for the
 * wrong reason) — the guard covers their execution instead. Platforms expose
 * exactly one of bash/pwsh; the other is a census name that simply hashes to
 * a no-op restriction entry, so it is left in (harmless, W-088 addresses
 * unknown names, not platform twins — both are registered definitions by the
 * declarations' `disabled: !!js` rows... a disabled row never registers, so
 * it only appears in tables, never in a live census; the subtract is a set
 * either way).
 */
export function computeRoleDenySet(role: RolePresetId, globalNames: readonly string[]): string[] {
  const allowed = new Set(ROLE_ALLOWED_TOOLS[role])
  return globalNames.filter(
    (name) => !allowed.has(name) && !RESERVED_TRANSPORT_TOOLS.includes(name),
  )
}

/**
 * Bound a tool name for model-facing refusal text. A corrupted tool_use can
 * carry a name of arbitrary length (2026-11-29 live incident: the provider
 * emitted a 2,736-character NAME field full of the model's own reasoning
 * prose; echoing it verbatim inside the refusal let the denial restate
 * policy-shaped text and made the child misreport the refusal as a denial of
 * its intended `web_fetch` call). Refusal text therefore echoes a flattened,
 * bounded prefix and states the raw length.
 */
const MAX_NAME_ECHO = 80

export function displayName(name: string): string {
  const flat = name.replace(/\s+/g, " ").trim()
  if (flat.length <= MAX_NAME_ECHO) return flat
  return `${flat.slice(0, MAX_NAME_ECHO - 1)}… (name is ${name.length} characters — malformed tool call)`
}

/** Model-facing reason a role tool call is refused (deny-with-explanation). */
export function roleDenialReason(role: RolePresetId, name: string): string {
  return (
    `Refused by the HELM role gate: "${displayName(name)}" is not in the "${role}" role preset's approved tool set. ` +
    `The "${role}" surface is policy — request work through your role's channels (` +
    (role === HANDS
      ? `Hands have no dispatch or agent-control surfaces; report to your Bosun instead)`
      : role === BOSUN
        ? `Bosun uses shell/files/search/web work tools, the six helm_* tools, and the chart surface (read/manage/own: hive_board_bind puts its own top-level session on an item, hive_board_assign stamps a named peer, hive_board_close closes its OWN item — the WI-124 owner-only done verb)`
        : `a Helmsman orchestrates via helm_*, reads and manages the chart (hive_board_create/respec/retitle/tag + hive_board_assign — it never owns and never closes: assign a bosun as owner; the close verb is the owner's, WI-124), and comms via hive_signal/listen/sent/retire)`) +
    `.`
  )
}

/** Reason for the deny-all fallback on an illegal top-level Hands composition. */
export function illegalHandsReason(origin: string | undefined): string {
  return (
    `Refused by the HELM role gate: the "hands" preset is dispatch-only and may only be composed ` +
    `by a Bosun's helm_dispatch (session origin must be "subagent", got ${origin === undefined ? "(none)" : `"${origin}"`}). ` +
    `This session is not a dispatched Hand; the safe fallback denies every tool.`
  )
}

/**
 * Reason for the deny-all fallback on an illegal Helmsman-COMPOSED CHILD —
 * the belt to the web-gap fix (2026-11-28): `helmsman` is the top-level
 * station composition and never a dispatched child (dispatchTargetProblem
 * refuses it at preflight), but the capability dispatcher's inheritance path
 * minted exactly that before the evolution start specs passed an explicit
 * `agentPreset` (the incident child composed helmsman with origin
 * "subagent"). Mirrors the illegal-Hands gate: reject the composition loudly.
 */
export function illegalHelmsmanChildReason(origin: string | undefined): string {
  return (
    `Refused by the HELM role gate: the "helmsman" preset is the top-level station composition and is ` +
    `never a dispatched child (session origin must not be "subagent", got ${origin === undefined ? "(none)" : `"${origin}"`}). ` +
    `A dispatched capability child composes "standard" (evolution's dispatcher passes it explicitly); ` +
    `the safe fallback denies every tool — re-dispatch through the ordinary channel.`
  )
}

// ── Legacy-id normalization (design §0.1/§5.4: one release) ─────────────────

/**
 * Retired staging ids accepted as helm_dispatch input aliases. The retired
 * `helm-coordinator` id maps to `bosun` for one release; new sessions persist
 * only `bosun`.
 */
export const LEGACY_PRESET_ALIASES: Readonly<Record<string, string>> = {
  "helm-coordinator": BOSUN,
}

/** Trim and normalize a preset id; maps legacy aliases. Empty/None → undefined. */
export function normalizePresetAlias(id: string | undefined | null): string | undefined {
  if (typeof id !== "string") return undefined
  const trimmed = id.trim()
  if (trimmed === "") return undefined
  return LEGACY_PRESET_ALIASES[trimmed] ?? trimmed
}

// ── Caller-target policy (design §5.1 table) ────────────────────────────────

/**
 * Validate a resolved dispatch target against the caller's own preset.
 *
 * | Caller preset | Default target | Allowed targets |
 * |---|---|---|
 * | `helmsman` | `bosun` | `bosun` only |
 * | `bosun` | `hands` | `hands` only |
 * | `hands` | none | none — dispatch refuses even if a tool was exposed |
 * | legacy/non-role | `bosun` | `bosun`, `hands`, or a custom registered preset id |
 *
 * @returns a problem string when the target is denied; undefined when allowed.
 */
export function dispatchTargetProblem(
  callerPreset: string | undefined,
  target: string,
): string | undefined {
  if (callerPreset === HANDS) {
    return `the hands preset has no dispatch surface — Hands must perform work, not start children`
  }
  if (target === HELMSMAN) {
    return `"helmsman" is not a permitted dispatch target for any caller — Helmsman is the top-level composition, never a dispatched child`
  }
  if (callerPreset === HELMSMAN) {
    if (target !== BOSUN) return `a Helmsman may dispatch only "bosun" (got "${target}")`
    return undefined
  }
  if (callerPreset === BOSUN) {
    if (target !== HANDS) return `a Bosun may dispatch only "hands" (got "${target}")`
    return undefined
  }
  // Legacy / non-role caller: bosun, hands, or a custom (non-role) preset id.
  // Custom ids still fail the registry preflight when unregistered; the
  // blanket `helmsman`-target denial above already covers the role target.
  return undefined
}

/**
 * Per-caller default dispatch target (§5.1 precedence's `callerDefault` step):
 * helmsman → bosun, bosun → hands, legacy/other → bosun. A Hands caller never
 * reaches this — {@link dispatchTargetProblem} refuses it first.
 */
export function defaultTargetFor(callerPreset: string | undefined): string {
  return callerPreset === BOSUN ? HANDS : BOSUN
}

// ── Resolution precedence (design §5.1) ─────────────────────────────────────

/** Inputs to the §5.1 resolution precedence. Ids normalize (helm-coordinator→bosun). */
export interface DispatchSelection {
  /** Caller's own preset id (from `agentPresets.composedPreset`), if any. */
  callerPreset?: string | undefined
  /** This entry's explicit `role`. */
  entryRole?: string | undefined
  /** Batch-level `defaultPreset`. */
  defaultPreset?: string | undefined
  /** Batch-level `workerDefault` flag. */
  workerDefault?: boolean | undefined
}

export type DispatchTargetResolution =
  | { ok: true; target: string; source: "entry-role" | "default-preset" | "worker-default" | "caller-default" }
  | { ok: false; problem: string }

/**
 * Resolve one coordinators entry to a dispatch target.
 *
 * ```text
 * entry.role ?? defaultPreset ?? (workerDefault === true ? "hands") ?? callerDefault
 * ```
 *
 * Normalizes the legacy `helm-coordinator` alias before validation, then
 * applies the caller-target policy. Targets a caller may not use are refused
 * here — with zero children started (§5.2 preflight order).
 */
export function resolveDispatchTarget(sel: DispatchSelection): DispatchTargetResolution {
  const caller = normalizePresetAlias(sel.callerPreset)
  let target: string
  let source: "entry-role" | "default-preset" | "worker-default" | "caller-default"
  const role = normalizePresetAlias(sel.entryRole)
  const batch = normalizePresetAlias(sel.defaultPreset)
  if (role !== undefined) {
    target = role
    source = "entry-role"
  } else if (batch !== undefined) {
    target = batch
    source = "default-preset"
  } else if (sel.workerDefault === true) {
    // workerDefault retains its cheap worker route and now also selects Hands
    // when no stronger preset selector is present (§5.1). Hands is not a
    // permitted direct target for a Helmsman caller, so the policy check below
    // rejects exactly that intentional hierarchy narrowing (§5.4).
    target = HANDS
    source = "worker-default"
  } else {
    target = defaultTargetFor(caller)
    source = "caller-default"
  }
  const problem = dispatchTargetProblem(caller, target)
  if (problem !== undefined) return { ok: false, problem }
  return { ok: true, target, source }
}

// ── Route class (design §5.1) ───────────────────────────────────────────────

/**
 * Default model-route class for a target (§5.1): hands defaults to the worker
 * route; every other target defaults to the coordinator route. Explicit
 * per-child `model` overrides still win over the role-derived route.
 */
export function defaultRouteClassFor(target: string): "worker" | "coordinator" {
  return target === HANDS ? "worker" : "coordinator"
}
