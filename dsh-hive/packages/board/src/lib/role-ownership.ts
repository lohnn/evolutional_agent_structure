/**
 * role-ownership.ts — the board's side of the HELM role ownership policy
 * (WI-123 Phase 3: "Helmsman manages, bosuns own").
 *
 * The D5 ownership gate reads TWO facts about a caller: its session header's
 * `agentPreset` (durable — dsh-subagent's childSessionMeta stamps it; a
 * top-level session stamped at creation) and the awaken ledger. Under the
 * Phase-3 ownership model the eligibility rule is:
 *
 *   top-level HELM role preset  bosun | hands → bind-eligible WITHOUT /awaken
 *                               helmsman    → NEVER owns (manage-only by
 *                                             operator ruling; the Helmsman
 *                                             stamps owners with
 *                                             hive_board_assign instead)
 *   otherwise                                → the pre-existing awaken-ledger
 *                                               check (an awakened top-level
 *                                               coordinator, unchanged)
 *
 * Delegated children (delegationDepth > 0) are refused BEFORE this module
 * runs — that is a lineage boundary, not a role one, and it keeps living in
 * the bind/assign tool bodies where the refusal text can cite it.
 *
 * W-044: this module has NO runtime imports and must never grow any — the
 * board tool layer mounts in Host and Agent scopes alike. It is
 * deliberately LOCAL rather than imported from @hive/dsh-helm: helm already
 * depends on board in workspace/kit order, so the import would cycle the
 * monorepo (and tsc dist-order with it). Drift is fenced the way this repo
 * fences every cross-package table: test/phase3-ownership.test.mjs
 * source-scans `packages/helm/src/roles.ts` and pins the two id tables +
 * the legacy alias to equality with the canonical policy module there.
 */

// ── Role ids (canonical policy: @hive/dsh-helm/src/roles.ts §0.1) ────────────

export const HELMSMAN = "helmsman"
export const BOSUN = "bosun"
export const HANDS = "hands"

export const HELM_ROLE_PRESETS: readonly string[] = [HELMSMAN, BOSUN, HANDS]

export function isRolePreset(id: string | undefined | null): boolean {
  return id === HELMSMAN || id === BOSUN || id === HANDS
}

/**
 * Legacy staging ids a session header can still carry. Mirrors helm's
 * `LEGACY_PRESET_ALIASES` (one release; new sessions persist only the
 * canonical spellings) — kept in census lockstep by the same test.
 */
export const LEGACY_ROLE_ALIASES: Readonly<Record<string, string>> = {
  "helm-coordinator": BOSUN,
}

/** Trim and normalize a preset id; maps legacy aliases. Empty/None → undefined. */
export function normalizePresetAlias(id: string | undefined | null): string | undefined {
  if (typeof id !== "string") return undefined
  const trimmed = id.trim()
  if (trimmed === "") return undefined
  return LEGACY_ROLE_ALIASES[trimmed] ?? trimmed
}

// ── The ownership verdict (pure; the tool layer words the refusals) ──────────

// ── The Helmsman manage-only refusal (worded ONCE; tool + tests pin it) ──────

/**
 * The operator's exact ruling (WI-123 Phase 3), carried verbatim in the load-
 * bearing sentence: "Helmsman manages work items; assign a bosun as owner".
 * The extra sentences give the Helmsman its working next steps so the refusal
 * is a route, not a wall.
 */
export const HELM_MANAGE_ONLY_REFUSAL =
  "Refused: Helmsman manages work items; assign a bosun as owner" +
  " (hive_board_assign(id, sessionId) stamps a peer bosun session onto the item," +
  " or the bosun binds itself with hive_board_bind from its own top-level session)." +
  " The helmsman preset is manage-only by design — route/create/spec items," +
  " never own them (WI-123 Phase 3)."

export type OwnershipEligibility =
  | { ok: true; via: "role-preset"; preset: string }
  | { ok: true; via: "awakened" }
  | { ok: false; reason: "HELM_MANAGE_ONLY" | "NOT_AWAKENED" }

/**
 * The Phase-3 ownership decision for one caller. `callerPreset` is the RAW
 * session-header `agentPreset` (possibly a legacy id, possibly unrelated —
 * "standard" and custom ids both fall through to the awaken lane exactly as
 * before this module existed).
 */
export function ownershipEligibility(
  callerPreset: string | undefined | null,
  awakened: boolean,
): OwnershipEligibility {
  const preset = normalizePresetAlias(callerPreset)
  if (isRolePreset(preset)) {
    if (preset === HELMSMAN) {
      return { ok: false, reason: "HELM_MANAGE_ONLY" }
    }
    return { ok: true, via: "role-preset", preset: preset as string }
  }
  return awakened ? { ok: true, via: "awakened" } : { ok: false, reason: "NOT_AWAKENED" }
}

// ── Assign (bind-on-behalf) input hygiene ────────────────────────────────────

/**
 * Top-level peer sessions have the distinct runtime id "peer-<uuid>"; unlike
 * bare registry shorthand (which gains "session-" for legacy compatibility),
 * they must NEVER gain a second prefix. The peer registry's "peer/<uuid>"
 * address is accepted as explicit shorthand and normalized to the same id.
 * Empty, whitespace/odd-punctuation, and ambiguous peer prefixes are refused
 * rather than guessed at, so owner_session matches resolveCaller byte-for-byte.
 */
export function normalizeAssignSessionId(raw: string): { ok: true; sessionID: string } | { ok: false; detail: string } {
  const trimmed = raw.trim()
  if (trimmed === "") {
    return { ok: false, detail: "sessionId is required — assign stamps a named peer session as owner; it cannot be empty." }
  }
  if (!/^[A-Za-z0-9._/-]+$/.test(trimmed)) {
    return {
      ok: false,
      detail:
        `sessionId must be a bare token (letters, digits, dot, dash, underscore) — got ${JSON.stringify(
          trimmed.slice(0, 60),
        )}. Pass a session id ("session-<uuid>"), a peer id ("peer-<uuid>"), or registry shorthand ("<uuid>" / "peer/<uuid>").`,
    }
  }
  const peerAddress = /^peer\/([A-Za-z0-9._-]+)$/.exec(trimmed)
  if (peerAddress) {
    const peerID = `peer-${peerAddress[1]}`
    // Do not turn explicit peer/session-prefixed input into a double prefix.
    if (/^(?:peer|session)-/.test(peerID.slice("peer-".length))) {
      return { ok: false, detail: `sessionId is ambiguous — use the exact top-level peer id ("peer-<uuid>"), not ${JSON.stringify(trimmed)}.` }
    }
    return { ok: true, sessionID: peerID }
  }
  if (trimmed.startsWith("peer-") || trimmed.startsWith("session-")) {
    return { ok: true, sessionID: trimmed }
  }
  if (trimmed.includes("/")) {
    return {
      ok: false,
      detail: `sessionId is ambiguous — use a full session/peer id or the explicit "peer/<uuid>" shorthand, not ${JSON.stringify(trimmed.slice(0, 60))}.`,
    }
  }
  return { ok: true, sessionID: `session-${trimmed}` }
}
