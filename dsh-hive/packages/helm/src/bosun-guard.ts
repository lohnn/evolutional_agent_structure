/**
 * @hive/dsh-helm — the Bosun EXECUTION GUARD (WI-137: DeepSeek bosuns with
 * GLM deckhands).
 *
 * A preset-scoped plugin row (`@hive/dsh-helm/bosun-guard`, mounted inside
 * preset-bosun's `plugins` in @hive/dsh-agents' role-presets.patch.yml):
 * loaded with the preset context, never an agent context, and it does not
 * publish services. Because preset scopes chain agents' scope keys to their
 * generation scope (dsh-scope's parent binding + scopeTarget admission), a
 * listener registered here receives `agent/created` for every Agent composed
 * under the bosun preset — dispatch children as well as top-level stations
 * and picker-selected drills — and nothing else.
 *
 * On `agent/created` it installs a MONOTONIC, deny-only execution guard on
 * the live agent face (`agent.ctx.tools.guard`). Guards cannot re-permit (no
 * allow result exists), so no later listener can open the surface back up.
 *
 * THE DENIAL IS UNCONDITIONAL. A Bosun coordinates — reconnaissance,
 * decomposition, dispatch, board/timeline/mail work, evidence review — and
 * NEVER executes. The execution tools are denied for every bosun session,
 * childless or not; a dispatched Hands child changes nothing (having a hands
 * child is not ownership of execution, it is delegation OF it — the evidence
 * comes back through helm_collect). Denied by name: `bash`, `pwsh`, `write`,
 * `edit`, `job_kill` — code and file execution and job mutation — plus the
 * reserved PTC presentation transport `run_code`, which never appears in a
 * restrict() mask by contract and is therefore guarded here. The preset
 * mount list in role-presets.patch.yml is the surface census: these are
 * exactly the execution-capable plugins the bosun preset composes, and any
 * future preset edit that mounts another mutation-capable plugin must extend
 * this list in the same review (deny-by-name is intentional — an
 * allow-everything-else guard would silently refuse read-only tools whose
 * names the role gate legitimately admits later, and the exact-allow role
 * gate already refuses every unapproved GLOBAL tool for a bosun; this guard
 * covers the preset-scoped slice that restrict()/the role gate deliberately
 * leave to the declarations).
 *
 * Everything else — read/glob/grep/web, job_output/job_list, todo, the six
 * helm_* tools (helm_prompt/resume/collect/cancel/status included), the
 * chart surface, hivemind mail/peer tools — stays available, so read-only
 * coordination works with zero children.
 *
 * Evaluation-time checks (inside the guard closure, on every execution):
 * COMPOSITION — the live `agentPresets` service re-reads
 * `composedPreset(execution.agent.ctx)`. Denial applies ONLY to sessions
 * composed as `bosun` — checked at evaluation time (the brief's mechanics),
 * so a session that selects away from bosun is simply allowed while the
 * guard stays installed, and a re-selection gates again. The registry read
 * itself failing (or the service being absent) FAILS CLOSED: these agents
 * reached the row through the bosun preset's scope admission, so an
 * unconfirmable composition still behaves like a bosun — mirroring the role
 * gate's fail-closed polarity. Hub/standard, helmsman, and hands sessions
 * are never touched by this row (not mounted in their presets; and even a
 * mis-routed event resolves a non-bosun composition → allow).
 *
 * Boundaries, stated honestly:
 * - Installation rides the `agent/created` window. `agent-preset/selected`
 *   is FOLLOWED only as observability: a committed selection into bosun for
 *   a session this row never saw publish (a picker entry onto a session
 *   created under another composition) installs on the session's NEXT
 *   publication, not retroactively — this row cannot resolve another
 *   composition's live agent face, so it logs loudly instead of pretending.
 *   The bosun persona carries the execution norm in that window.
 * - The prompt-level rule "no execution claim without deckhand evidence"
 *   is a persona/helm_collect contract; this guard enforces only the tool
 *   denial. Structure over prompt, stated in the persona itself.
 *
 * W-044: no runtime `@deepseek-ai/*` imports here; service and event faces
 * are type-only via the Context augmentations the imports below pull in.
 */

import type { Agent } from "@deepseek-ai/dsh-agent"
import type {} from "@deepseek-ai/dsh-agent-preset-registry"
import { BOSUN } from "./roles.js"

type GuardCtx = import("@deepseek-ai/cordis").Context

/**
 * The execution tools the bosun-guard denies, unconditionally. `run_code` is
 * the reserved PTC transport: restrict() refuses to name it, so the guard is
 * part of its only structural denial path (the role gate's exact-allow guard
 * provides the other). Mirrors roles.ts' LOCAL brand discipline: the pure
 * module carries no @deepseek-ai imports.
 */
export const BOSUN_EXECUTION_TOOLS: readonly string[] = [
  "bash",
  "pwsh",
  "write",
  "edit",
  "job_kill",
  "run_code",
]

/** Model-facing refusal: the unconditional denial, the rule, and the escape route. */
export function bosunGuardDenialReason(toolName: string): string {
  return (
    `Refused by the HELM bosun-guard: ${toolName} is an execution tool; a Bosun coordinates read-only and never executes — ` +
    "dispatch a GLM hands child with helm_dispatch for execution work, then collect its evidence. " +
    "Read-only recon (read/glob/grep/web/job_output), helm_*, board/timeline/mail tools remain available. " +
    "This denial is unconditional: it holds with zero children and with Hands children alike — " +
    "having dispatched a Hand never unlocks execution."
  )
}

/**
 * Unit seam (pure, testable): the denial for executing `toolName` —
 * `{ reason }` when the tool is an execution tool (no child state exists to
 * consult, by design), undefined otherwise (admitted). The child-existence
 * gate of the earlier design is gone: the guard must not gate on children at
 * all, so its input is only the tool name.
 */
export function bosunExecutionDenial(toolName: string): { reason: string } | undefined {
  if (!BOSUN_EXECUTION_TOOLS.includes(toolName)) return undefined
  return { reason: bosunGuardDenialReason(toolName) }
}

/** Minimal face of the guard input; the real ToolExecution carries more. */
interface GuardExecution {
  name: string
  agent?: Agent | undefined
}

/** Per-session record of the installed guard, for follow/cleanup. */
interface GuardedSession {
  agent: Agent
  /** Disposer of agent.ctx.tools.guard — owned by the agent scope. */
  guard: () => void
}

export function apply(ctx: GuardCtx) {
  const log = (level: "info" | "warn" | "error", msg: string, extra?: Record<string, unknown>) =>
    ctx.logger?.[level]?.(msg, extra)

  /** sessionId (dsh normalization) → installed guard on the LIVE agent face. */
  const live = new Map<string, GuardedSession>()

  /**
   * Live composition read. `registry: false` means the agentPresets service
   * is absent, unreadable, or the agent face is missing — the guard then
   * FAILS CLOSED (denies; these agents reached us through the preset scope,
   * so an unconfirmable composition still behaves like a bosun). When the
   * registry answers, denial applies iff the composition is `bosun` — any
   * other composition (helmsman, hands, hub/standard, custom) is allowed at
   * evaluation time, belt-style, without reinstalling anything.
   */
  function liveComposition(agent: Agent | undefined): { registry: boolean; preset?: string | undefined } {
    try {
      const presets = ctx.get("agentPresets")
      if (!presets || typeof presets.composedPreset !== "function" || agent === undefined) {
        return { registry: false }
      }
      return { registry: true, preset: presets.composedPreset(agent.ctx) }
    } catch (err) {
      log("warn", "[bosun-guard] composedPreset read failed — failing closed", {
        error: err instanceof Error ? err.message : String(err),
      })
      return { registry: false }
    }
  }

  function buildGuard(agent: Agent) {
    return (execution: GuardExecution): { reason: string } | undefined => {
      const denial = bosunExecutionDenial(execution.name)
      if (denial === undefined) return undefined
      // Composition check at evaluation time: deny only a bosun composition.
      // Registry-less / unreadable stays deny (fail closed, see above).
      const composition = liveComposition(execution.agent ?? agent)
      if (composition.registry && composition.preset !== BOSUN) return undefined
      return denial
    }
  }

  /** Install the execution guard on one live agent face (fail-closed). */
  function install(agent: Agent): void {
    const sessionId = sessionKeyOf(agent)
    // Re-publish (resume/compact) arrives as a fresh agent face; the stale
    // guard layer died with the old agent scope. Swap the record — the old
    // disposer belongs to a scope that is already unwinding, so it is NOT
    // called here (an effect disposal of a live disposer happens at its own
    // scope teardown; calling it post-teardown would throw harmlessly).
    const guard = agent.ctx.tools.guard(buildGuard(agent))
    live.set(sessionId, { agent, guard })
    log("info", "[bosun-guard] execution guard installed", { sessionId })
  }

  // ── Listeners (preset scope: admitted only for agents of THIS preset) ──────

  ctx.on("agent/created", (payload): undefined => {
    try {
      install(payload.agent)
    } catch (err) {
      // Fail-closed, mirroring the role gate: an installation failure inside
      // the serial creation window rejects publication rather than publishing
      // an ungated Bosun.
      log("error", "[bosun-guard] guard installation FAILED — rejecting publication", {
        sessionId: sessionKeyOf(payload.agent),
        error: err instanceof Error ? err.message : String(err),
      })
      throw err
    }
    return undefined
  })

  ctx.on("agent-preset/selected", (sessionId, agentPreset): undefined => {
    const key = String(sessionId)
    if (live.has(key)) {
      // The guard stays installed; the closure re-reads the composition at
      // execution time, so a selection away from bosun is simply allowed and
      // a re-selection back gates again. Nothing to reinstall.
      log("info", "[bosun-guard] selection event on a guarded session — guard re-evaluates live", {
        sessionId: key,
        preset: String(agentPreset),
      })
      return undefined
    }
    if (String(agentPreset) === BOSUN) {
      // A session this row never saw publish selected bosun: say loudly that
      // installation waits for the next publication instead of pretending.
      log("warn", "[bosun-guard] selection into bosun for an unseen session — guard installs on next publication", {
        sessionId: key,
      })
    }
    return undefined
  })

  ctx.on("agent/disposed", (payload): undefined => {
    const sessionId = sessionKeyOf(payload.agent)
    const state = live.get(sessionId)
    // Only the tracked (live) face's disposal releases the session: an
    // old face's dispose event arrives out of order around re-publishes,
    // and its guard layer dies with its own scope anyway.
    if (state === undefined || state.agent !== payload.agent) return undefined
    live.delete(sessionId)
    try {
      state.guard()
    } catch {
      // the agent's scoped world already unwound it
    }
    return undefined
  })

  return () => {
    for (const [, state] of live) {
      try {
        state.guard()
      } catch {
        // already unwound with its scope
      }
    }
    live.clear()
  }
}

/**
 * The guard input's session key: session id when present, else agent id —
 * the same normalization the role gate uses; a local copy so this module
 * stays free of the (now deleted) shared-tracker seam.
 */
function sessionKeyOf(agent: { id: string | number; session?: { id?: string | number | null } | undefined }): string {
  const sid = agent.session?.id
  if (sid !== undefined && sid !== null) return String(sid)
  return String(agent.id)
}

// The dsh loader applies the DEFAULT export only; preset row `bosun-guard`.
export default apply
