/**
 * @hive/dsh-helm — role-gate enforcement tests (HELM role presets phase 3)
 *
 * Design §6.1 subset for the plugin-side enforcement leg. The gate is the
 * fail-closed seam (§2.3), so the battery is deliberately negative-heavy:
 * the deny set must subtract every unapproved GLOBAL tool, the guard must
 * refuse late/agent-owned registrations at execution, an illegal top-level
 * Hands composition must be rejected (create-throw + deny-all fallback), and
 * no path may fail open. The tools runtime here faithfully mocks the dsh-tools
 * semantics the gate leans on (restrict validates names and intersects; scoped
 * registrations stay visible and exempt from restrict; guards are monotonic
 * and deny execution; host-view definitions()). The real-composition census
 * (§6.1.4) and live negative censuses (§6.2) are separate legs.
 */

import { test } from "node:test"
import assert from "node:assert"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const DIST = "../dist/"

/** Pure role tables under test (the same module the gate consumes). */
const roles = require(`${DIST}roles.js`)
/** The Host-only gate plugin under test. */
const roleGate = require(`${DIST}role-gate.js`)

const { computeRoleDenySet, ROLE_ALLOWED_TOOLS, displayName } = roles

// ── Faithful tools-runtime mock ──────────────────────────────────────────────

/**
 * Simulates dsh-tools' registry semantics at the surface the gate uses:
 * - global layer, visible minus the INTERSECTION of per-scope deny masks,
 * - agent-scoped registrations (visible, EXEMPT from restrict),
 * - per-scope guards checked after visibility, deny-with-reason,
 * - restrict validates every name against the global census and THROWS on
 *   unknown or reserved names (dsh-tools contracts).
 */
function makeToolsRuntime() {
  const globals = new Map() // name → { name }
  const scoped = new Map() // sessionId → Map(name → def)
  const restrictions = new Map() // sessionId → Array<Set<string>>
  const guards = new Map() // sessionId → Array<fn>
  const restrictAudit = [] // every successful restrict, in order

  return {
    restrictAudit,
    register(def) {
      globals.set(def.name, def)
    },
    removeGlobal(name) {
      globals.delete(name)
    },
    registerScoped(sessionId, name) {
      if (!scoped.has(sessionId)) scoped.set(sessionId, new Map())
      scoped.get(sessionId).set(name, { name })
    },
    guardCount(sessionId) {
      return (guards.get(sessionId) ?? []).length
    },
    /** HOST-side global view — what ctx.tools.definitions() returns to the gate. */
    definitions() {
      return [...globals.values()]
    },
    /** Agent-scoped visible definitions (restrictions intersect; scoped defs
     * SHADOW same-named globals — nearer registrations win, exactly once). */
    visible(sessionId) {
      const denied = new Set()
      for (const mask of restrictions.get(sessionId) ?? []) for (const n of mask) denied.add(n)
      const out = new Map()
      for (const [name, def] of globals) if (!denied.has(name)) out.set(name, def)
      for (const [name, def] of scoped.get(sessionId) ?? []) out.set(name, def) // shadows
      return [...out.values()]
    },
    /** Agent-scoped restrict — as strict about names as the real one. */
    restrict(sessionId, filter) {
      const deny = filter.deny ?? []
      if (deny.includes("run_code")) {
        throw new Error('tools.restrict() cannot name reserved PTC mode presentation transport "run_code"; restrict end-capability tools instead')
      }
      const unknown = deny.filter((n) => !globals.has(n))
      if (unknown.length > 0) {
        throw new Error(`tools.restrict() names unknown global tools ${unknown.map((n) => `"${n}"`).join(", ")}`)
      }
      const mask = new Set(deny)
      if (!restrictions.has(sessionId)) restrictions.set(sessionId, [])
      restrictions.get(sessionId).push(mask)
      restrictAudit.push({ sessionId, deny: [...deny] })
      return () => {
        const masks = restrictions.get(sessionId) ?? []
        const i = masks.indexOf(mask)
        if (i >= 0) masks.splice(i, 1)
      }
    },
    guard(sessionId, fn) {
      if (!guards.has(sessionId)) guards.set(sessionId, [])
      guards.get(sessionId).push(fn)
      return () => {
        const stack = guards.get(sessionId) ?? []
        const i = stack.indexOf(fn)
        if (i >= 0) stack.splice(i, 1)
      }
    },
    /** The installed guard functions for a session, in order — the real
     * pipeline consults them BEFORE dispatch (even for names absent from the
     * census), so non-tool names reach the role guard; tests that exercise
     * the 2026-11-29 corrupted-name admission call these directly. */
    guardFns(sessionId) {
      return guards.get(sessionId) ?? []
    },
    /** dsh-tools get(name, scope): what THIS agent scope resolves — own scope
     * registrations and unmasked globals (masked globals read absent here;
     * the gate's known-check covers them via the host census instead). */
    get(name, agent) {
      const sid = agent?.ctx?.__sid
      if (sid === undefined) return undefined
      return this.visible(sid).find((d) => d.name === name)
    },
    /** Pipeline: visibility (UNKNOWN_TOOL) → guards (GUARD) → execute (OK).
     * `run_code` bypasses the census check — the PTC executor transports it
     * regardless of registry visibility — and lands in the guards, which is
     * where the gate denies it. */
    execute(sessionId, name) {
      const executorOwned = name === "run_code"
      if (!executorOwned && !this.visible(sessionId).some((d) => d.name === name)) {
        return { ok: false, kind: "UNKNOWN_TOOL" }
      }
      for (const fn of guards.get(sessionId) ?? []) {
        const denial = fn({ name })
        if (denial !== undefined) {
          return { ok: false, kind: "GUARD", reason: typeof denial === "string" ? denial : denial.reason }
        }
      }
      return { ok: true, kind: "EXECUTED" }
    },
  }
}

// ── Test rig ────────────────────────────────────────────────────────────────

const GLOBAL_CENSUS = [
  "bash", "pwsh", "read", "read_image", "write", "edit", "glob", "grep",
  "job_output", "job_list", "job_kill", "todo_write", "web_fetch", "web_search",
  "hive_board_list", "hive_board_search", "hive_board_read",
  "hive_board_bind", "hive_board_assign", "hive_board_create", "hive_board_respec",
  "hive_board_retitle", "hive_board_tag",
  // WI-124: the owner-only close verb joins the census in BOTH spellings —
  // its allowed-table row names both (the deny-math discipline), so the
  // subtract math must see both, exactly like the peer family above.
  "hive_board_close", "helm_chart_close",
  "hive_signal", "hive_listen", "hive_sent", "hive_retire",
  "hive_dream_begin", "hive_dream_complete", "hive_note_painpoint",
  "hive_dispatch", "hive_send", "hive_children",
  "subagent", "subagent_fork", "workflow",
  "send_message", "list_agents", "wait_agent", "interrupt_agent",
  // WI-123 Phase 1/2 (the peer leg): the peer spawn/comms family in BOTH
  // spellings, plus the bosun mail alias spellings — the allowed tables carry
  // both names by design, so the subtract math must see both.
  "hive_peers", "hive_peer_spawn", "hive_peer_message",
  "helm_peers", "helm_peer_spawn", "helm_peer_message",
  "helm_comms_signal", "helm_comms_listen",
  // the LEGACY global helm row (kept one release; design §5.4) — role agents
  // shadow it with their scoped preset registration [definition identity must
  // be asserted in the real-composition leg; the mask here treats the global
  // names exactly like any other]
  "helm_dispatch", "helm_status", "helm_prompt",
  "helm_collect", "helm_resume", "helm_cancel",
  // NOTE: run_code is deliberately NOT here. In the real host it is not a
  // registry census entry at all — it is the PTC executor's reserved
  // transport (dsh-tool-executor-ptc get(): name === RUN_CODE_NAME →
  // requirePtcTransport()). The mock's execute() simulates that path.
]

function makeAgent(tools, { id, sessionId = id, origin = undefined, restrictThrow = undefined }) {
  const agent = {
    id,
    session: { id: sessionId, header: { origin, delegationDepth: origin === "subagent" ? 1 : undefined } },
    ctx: {
      __sid: sessionId,
      tools: {
        restrict: (filter) => {
          if (restrictThrow !== undefined) throw new Error(restrictThrow)
          return tools.restrict(sessionId, filter)
        },
        guard: (fn) => tools.guard(sessionId, fn),
      },
    },
  }
  return agent
}

/**
 * Host plugin ctx + serial agent/created dispatch (a listener throw skips
 * later listeners and must FAIL CREATION — the fail-closed window).
 * presetsFor(sessionKey) → composed preset id | undefined.
 */
function rig(presetsFor = () => undefined) {
  const tools = makeToolsRuntime()
  for (const name of GLOBAL_CENSUS) tools.register({ name })
  const logger = { errors: [], warns: [], infos: [] }
  const listeners = new Map()
  const presetsSvc = {
    composedPreset: (agentCtx) => presetsFor(agentCtx?.__sid),
    resolve: async (id) => ({ id }),
  }
  const host = {
    tools,
    get(name) {
      if (name === "agentPresets") return presetsSvc
      throw new Error(`unmocked service: ${name}`)
    },
    logger: {
      error: (m, e) => logger.errors.push({ m, e }),
      warn: (m, e) => logger.warns.push({ m, e }),
      info: (m, e) => logger.infos.push({ m, e }),
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      return () => {}
    },
    async fire(event, payload) {
      if (event === "agent/created") {
        for (const fn of listeners.get(event) ?? []) await fn(payload) // rethrows
        return
      }
      for (const fn of listeners.get(event) ?? []) await fn(payload)
    },
  }
  const disposer = roleGate.apply(host)
  return { tools, host, logger, disposer }
}

// ── §6.1.2 gate math (census derivation, W-088 hygiene) ──────────────────────

test("gate math: hands deny set subtracts nothing allowed and keeps no reserved transport", () => {
  const census = ["bash", "read", "subagent", "helm_dispatch", "hive_dispatch", "run_code", "workflow"]
  const deny = computeRoleDenySet("hands", census)
  assert.deepEqual(deny.sort(), ["helm_dispatch", "hive_dispatch", "subagent", "workflow"])
  assert.ok(!deny.includes("run_code"), "reserved transport must never enter restrict")
})

/** DERIVE the expected deny set from the LIVE policy table — enumeration is
 * the subtract-all-unapproved rule itself, so the test re-derives it instead
 * of hand-listing (survives cohort growth from any_lane; the spot members
 * below pin the specific WI-123 rulings: bind never for the Helmsman, chart
 * ownership carried by Bosun, Hands keeps the work set only). */
function deniedFor(role) {
  const allowed = new Set(roles.ROLE_ALLOWED_TOOLS[role])
  return {
    denied: GLOBAL_CENSUS.filter((n) => !allowed.has(n)).sort(),
    allowed: GLOBAL_CENSUS.filter((n) => allowed.has(n)).sort(),
  }
}

test("gate math: helmsman deny set = subtract-all-unapproved (self-bind stripped; manage+assign+comms+peer kept)", () => {
  const { denied, allowed } = deniedFor("helmsman")
  // spot pin — the WI-123 rulings:
  assert.ok(denied.includes("hive_board_bind"), "Helmsman never carries the self-bind (manage-only)")
  for (const keep of ["hive_board_assign", "hive_board_create", "hive_board_respec", "hive_board_retitle", "hive_board_tag",
    "hive_board_list", "hive_board_search", "hive_board_read", "hive_signal",
    "hive_peers", "helm_peer_spawn"]) {
    assert.ok(allowed.includes(keep), `Helmsman keeps ${keep}`)
  }
  for (const strip of ["bash", "read", "write", "subagent", "workflow", "hive_dispatch", "hive_send"]) {
    assert.ok(denied.includes(strip), `Helmsman strips ${strip}`)
  }
  assert.ok(!denied.includes("run_code"), "reserved transport never enters restrict")
  // the enumeration rule itself, verified on 3 sample names:
  assert.ok(denied.includes("todo_write") && denied.includes("web_fetch") && denied.includes("helm_comms_listen"))
})

test("gate math: bosun deny set strips everything except W + helm + chart + peer-mail (WI-123 Phase 3)", () => {
  const { denied, allowed } = deniedFor("bosun")
  for (const n of ["hive_sent", "hive_retire",
    "hive_dream_begin", "hive_dream_complete", "hive_note_painpoint",
    "hive_dispatch", "hive_send", "hive_children",
    "subagent", "subagent_fork", "workflow",
    "send_message", "list_agents", "wait_agent", "interrupt_agent"]) {
    assert.ok(denied.includes(n), `bosun must deny ${n}`)
  }
  for (const n of ["bash", "read", "helm_dispatch", "helm_status", "helm_prompt", "helm_collect", "helm_resume", "helm_cancel",
    "hive_board_list", "hive_board_search", "hive_board_read",
    "hive_board_bind", "hive_board_assign", "hive_board_create", "hive_board_respec",
    "hive_board_retitle", "hive_board_tag",
    "hive_signal", "hive_listen", "hive_peer_message"]) {
    assert.ok(allowed.includes(n), `bosun must keep ${n}`)
  }
  assert.ok(!denied.includes("run_code"), "reserved transport never enters restrict")
})

// ── §2.3 gate behavior ───────────────────────────────────────────────────────

test("helmsman census: six helm tools + chart reads + chart manage + assign + comms survive (§6.2 helmsman row, WI-123 Phase 3)", async () => {
  const { tools, host } = rig(() => "helmsman")
  const agent = makeAgent(tools, { id: "top-helm" })
  await host.fire("agent/created", { agent, source: "startup" })
  const visible = tools.visible("top-helm").map((d) => d.name).sort()
  assert.deepEqual(visible,
    [...ROLE_ALLOWED_TOOLS.helmsman].sort())
  assert.equal(visible.length, ROLE_ALLOWED_TOOLS.helmsman.length, "visible == the policy table exactly (24: 6 helm + 3 reads + 4 manage + assign + 4 comms + 6 peer spellings)")
})

test("helmsman negative execution: hidden tools read as tool-not-found, allowed tools run (self-bind hidden; manage visible)", async () => {
  const { tools, host } = rig(() => "helmsman")
  const agent = makeAgent(tools, { id: "top-helm" })
  await host.fire("agent/created", { agent, source: "startup" })
  assert.equal(tools.execute("top-helm", "hive_board_read").kind, "EXECUTED")
  // WI-123 Phase 3: the manage surface is EXECUTABLE from the station...
  assert.equal(tools.execute("top-helm", "hive_board_create").kind, "EXECUTED")
  assert.equal(tools.execute("top-helm", "hive_board_assign").kind, "EXECUTED")
  // ...but the self-bind never is (Helmsman manages; assign a bosun as owner)
  for (const n of ["bash", "write", "subagent", "workflow", "hive_board_bind"]) {
    assert.equal(tools.execute("top-helm", n).kind, "UNKNOWN_TOOL", `${n} must be invisible`)
  }
})

test("bosun census: W + six helm tools visible; dispatch/agent cargo absent; run_code refused by guard", async () => {
  const { tools, host } = rig(() => "bosun")
  const agent = makeAgent(tools, { id: "top-bosun", sessionId: "sess-bosun" })
  await host.fire("agent/created", { agent, source: "startup" })
  const expected = [...ROLE_ALLOWED_TOOLS.bosun].sort()
  assert.deepEqual(tools.visible("sess-bosun").map((d) => d.name).sort(), expected)
  assert.equal(tools.execute("sess-bosun", "bash").kind, "EXECUTED")
  assert.equal(tools.execute("sess-bosun", "helm_collect").kind, "EXECUTED")
  assert.equal(tools.execute("sess-bosun", "subagent").kind, "UNKNOWN_TOOL")
  const transport = tools.execute("sess-bosun", "run_code")
  assert.equal(transport.kind, "GUARD", "run_code is denied by the exact-allow guard, not by restrict")
  assert.match(transport.reason, /role gate/)
})

test("hands (legal subagent child): exactly W; late agent-owned scope registration is visible but EXECUTION-refused", async () => {
  const { tools, host } = rig(() => "hands")
  const agent = makeAgent(tools, { id: "hand-child", sessionId: "sess-hand", origin: "subagent" })
  await host.fire("agent/created", { agent, source: "startup" })
  assert.deepEqual(tools.visible("sess-hand").map((d) => d.name).sort(), [...ROLE_ALLOWED_TOOLS.hands].sort())
  tools.registerScoped("sess-hand", "sneaky_dispatch")
  assert.ok(tools.visible("sess-hand").some((d) => d.name === "sneaky_dispatch"),
    "agent-owned regs stay visible (restrict exemption is real dsh-tools semantics)")
  const refused = tools.execute("sess-hand", "sneaky_dispatch")
  assert.equal(refused.kind, "GUARD", "the guard catches what restrict cannot name")
  assert.match(refused.reason, /"hands"/)
})

test("ILLEGAL top-level hands: agent/created THROWS (publication rejected) after installing a deny-all fallback", async () => {
  const { tools, host, logger } = rig(() => "hands")
  const agent = makeAgent(tools, { id: "rogue", sessionId: "sess-rogue", origin: undefined })
  await assert.rejects(
    () => host.fire("agent/created", { agent, source: "startup" }),
    (err) => /dispatch-only/.test(String(err)),
  )
  // The fallback exists ONLY for a host that contains the throw — everything refused:
  assert.equal(tools.execute("sess-rogue", "bash").kind, "GUARD")
  assert.match(tools.execute("sess-rogue", "read").reason, /denied everything/)
  assert.ok(logger.errors.some((e) => /rejecting direct top-level hands/.test(e.m)), "loud error logged")
  // the fallback (no throw) is the committed-SELECTION path:
  await host.fire("agent-preset/selected", "sess-rogue") // same session, live map still holds it
  assert.ok(logger.errors.some((e) => /ILLEGAL top-level hands/.test(e.m)), "selection-path fallback logs loudly")
})

test("ILLEGAL helmsman-composed child (web-gap belt): subagent origin THROWS create and resume; deny-all fallback behind it", async () => {
  // Mirrors the illegal-Hands battery with the polarity inverted (2026-11-28
  // web-gap triage: the incident child was an INHERITED helmsman composition
  // on a subagent origin). agent/created must reject publication, and the
  // deny-all fallback installed before the throw must refuse everything the
  // role table does not carry — if the host contains the throw.
  const { tools, host, logger } = rig(() => "helmsman")
  const agent = makeAgent(tools, { id: "inherited", sessionId: "sess-inherited", origin: "subagent" })
  await assert.rejects(
    () => host.fire("agent/created", { agent, source: "startup" }),
    (err) => /never a dispatched child/.test(String(err)),
  )
  assert.equal(tools.execute("sess-inherited", "bash").kind, "GUARD", "work tools denied by the fallback")
  assert.match(tools.execute("sess-inherited", "web_fetch").reason, /illegally composed Helmsman CHILD/)
  assert.ok(logger.errors.some((e) => /rejecting helmsman-composed child/.test(e.m)), "loud error logged")

  // RESUME of the same pre-fix child also rejects (publication refused again):
  await assert.rejects(
    () => host.fire("agent/created", { agent, source: "resume" }),
    (err) => /never a dispatched child/.test(String(err)),
  )

  // the committed-SELECTION path cannot roll back — the fallback path holds:
  await host.fire("agent-preset/selected", "sess-inherited")
  assert.ok(logger.errors.some((e) => /ILLEGAL helmsman-composed child/.test(e.m)), "selection-path fallback logs loudly")
  assert.equal(tools.execute("sess-inherited", "hive_signal").kind, "GUARD", "fallback still denies everything")
})

test("a LEGAL helmsman station (top-level origin) is untouched by the child belt", async () => {
  const { tools, host } = rig(() => "helmsman")
  const agent = makeAgent(tools, { id: "station", sessionId: "sess-station", origin: undefined })
  await host.fire("agent/created", { agent, source: "startup" })
  assert.equal(tools.execute("sess-station", "hive_board_read").kind, "EXECUTED")
  assert.equal(tools.execute("sess-station", "helm_collect").kind, "EXECUTED")
  // policy unchanged: the station never sees web
  assert.equal(tools.execute("sess-station", "web_fetch").kind, "UNKNOWN_TOOL")
  assert.equal(tools.execute("sess-station", "web_search").kind, "UNKNOWN_TOOL")
})

test("cold resume replays: legal hands child stays gated correctly; a former hands child that now composes no preset lifts cleanly", async () => {
  let preset = "hands"
  const { tools, host } = rig(() => preset)
  const agent = makeAgent(tools, { id: "c", sessionId: "sess-c", origin: "subagent" })
  await host.fire("agent/created", { agent, source: "resume" })
  assert.equal(tools.execute("sess-c", "edit").kind, "EXECUTED")
  assert.equal(tools.execute("sess-c", "helm_cancel").kind, "UNKNOWN_TOOL")
  preset = undefined // e.g. rebake/hot-reload composed it back to a non-role preset
  await host.fire("agent/created", { agent, source: "resume" })
  assert.equal(tools.execute("sess-c", "helm_cancel").kind, "EXECUTED", "ordinary path restored after the role lifted")
})

test("selection transitions: standard→helmsman composes the role surface; helmsman→standard restores it", async () => {
  let preset = undefined
  const { tools, host } = rig(() => preset)
  const agent = makeAgent(tools, { id: "blank", sessionId: "sess-blank" })
  await host.fire("agent/created", { agent, source: "startup" })
  assert.ok(tools.visible("sess-blank").some((d) => d.name === "bash"), "standard keeps bash")

  preset = "helmsman"
  await host.fire("agent-preset/selected", "sess-blank")
  assert.ok(!tools.visible("sess-blank").some((d) => d.name === "bash"), "helmsman loses bash after committed selection")
  assert.ok(tools.visible("sess-blank").some((d) => d.name === "hive_signal"), "comms survive the dormant-mask reconciliation lane")
  assert.ok(tools.visible("sess-blank").some((d) => d.name === "hive_board_search"))

  preset = undefined
  await host.fire("agent-preset/selected", "sess-blank")
  assert.ok(tools.visible("sess-blank").some((d) => d.name === "bash"), "leaving the role restores the ordinary surface")
  assert.equal(tools.execute("sess-blank", "subagent").kind, "EXECUTED", "standard is ungated again")
})

test("tools/change HMR: a late global decoy is subtracted for role agents and never for others; removal restores; equal sets no-op", async () => {
  // session-aware composition: the Hand is a role child, the other agent is
  // a plain Standard session (different __sid → different preset).
  const { tools, host, logger } = rig((sid) => (sid === "sess-hand" ? "hands" : undefined))
  const hand = makeAgent(tools, { id: "h", sessionId: "sess-hand", origin: "subagent" })
  const plain = makeAgent(tools, { id: "p", sessionId: "sess-plain" })
  await host.fire("agent/created", { agent: hand, source: "startup" })
  await host.fire("agent/created", { agent: plain, source: "startup" })

  tools.register({ name: "decoy_hands_must_not_see" })
  await host.fire("tools/change")
  const masks = tools.restrictAudit.filter((r) => r.sessionId === "sess-hand")
  assert.ok(masks.at(-1).deny.includes("decoy_hands_must_not_see"),
    "the new mask (installed before the old lifted) contains the decoy")
  assert.ok(!tools.visible("sess-hand").some((d) => d.name === "decoy_hands_must_not_see"))
  assert.ok(tools.visible("sess-plain").some((d) => d.name === "decoy_hands_must_not_see"),
    "non-role agents are untouched by the gate")

  // removal from the census must restore (a stale mask would hide a now-legit tool)
  tools.removeGlobal("decoy_hands_must_not_see")
  await host.fire("tools/change")
  const afterRemoval = tools.restrictAudit.filter((r) => r.sessionId === "sess-hand").at(-1)
  assert.ok(!afterRemoval.deny.includes("decoy_hands_must_not_see"))

  // equal-set no-op
  const count = tools.restrictAudit.filter((r) => r.sessionId === "sess-hand").length
  await host.fire("tools/change")
  assert.equal(tools.restrictAudit.filter((r) => r.sessionId === "sess-hand").length, count)
  assert.equal(logger.errors.length, 0)
})

test("fail-closed: a restrict() failure inside agent/created rejects publication and installs NO guard", async () => {
  let preset = "bosun"
  const { tools, host } = rig(() => preset)
  const agent = makeAgent(tools, { id: "x", sessionId: "sess-x", origin: "subagent", restrictThrow: 'tools.restrict() names unknown global tools "bash"' })
  await assert.rejects(() => host.fire("agent/created", { agent, source: "startup" }), /unknown global tools/)
  assert.equal(tools.guardCount("sess-x"), 0, "no half-installed gate")
  // recovery: same session, healthy restrict → gate composes
  const healthy = makeAgent(tools, { id: "x2", sessionId: "sess-x", origin: "subagent" })
  await host.fire("agent/created", { agent: healthy, source: "startup" })
  assert.equal(tools.execute("sess-x", "bash").kind, "EXECUTED")
  assert.equal(tools.execute("sess-x", "subagent").kind, "UNKNOWN_TOOL")
})

test("run_code is never named in a restriction mask (reserved transports throw in restrict)", async () => {
  let preset = "bosun"
  const { tools, host } = rig(() => preset)
  const agent = makeAgent(tools, { id: "r", sessionId: "sess-r", origin: "subagent" })
  await host.fire("agent/created", { agent, source: "startup" })
  for (const mask of tools.restrictAudit.filter((r) => r.sessionId === "sess-r")) {
    assert.ok(!mask.deny.includes("run_code"), "reserved transport never enters restrict")
  }
  assert.equal(tools.execute("sess-r", "run_code").kind, "GUARD")
})

test("agent/disposed releases the tracked state; a disposed agent leaves no disposers behind", async () => {
  let preset = "bosun"
  const { tools, host } = rig(() => preset)
  const agent = makeAgent(tools, { id: "g", sessionId: "sess-g", origin: "subagent" })
  await host.fire("agent/created", { agent, source: "startup" })
  assert.ok(tools.restrictAudit.some((r) => r.sessionId === "sess-g"))
  await host.fire("agent/disposed", { agent })
  // after disposal the masks are lifted — execute runs ungated (non-role mock world)
  assert.equal(tools.execute("sess-g", "subagent").kind, "EXECUTED")
})

test("selection on an untracked session is logged, not faked", async () => {
  const { host, logger } = rig(() => "helmsman")
  await host.fire("agent-preset/selected", "never-seen")
  assert.ok(logger.warns.some((w) => /untracked session/.test(w.m)), "no pretend-recomposition")
})

test("plugin disposer tears down every gate face", async () => {
  const { tools, host, disposer } = rig(() => "helmsman")
  const agent = makeAgent(tools, { id: "d", sessionId: "sess-d" })
  await host.fire("agent/created", { agent, source: "startup" })
  disposer()
  assert.equal(tools.execute("sess-d", "bash").kind, "EXECUTED", "restrictions lifted with the plugin")
})

// ── 2026-11-29 corrupted-name admission (helm-bench-web repro, fixed) ───────

/**
 * The live incident's first-batch shape (journal of session a217a25d): the
 * provider emitted a tool_use whose `name` field carried 2,736 characters of
 * the model's own reasoning prose; the gate refused it with the refusal text
 * echoing all of it, and the child misreported the refusal as a denial of its
 * intended `web_fetch` call ("batched with a glob"). Real guards run before
 * dispatch even for census-absent names, so these tests call the installed
 * guard directly with the executing agent attached.
 */
const CORRUPTED_NAME_2736 = `error: function not found". I believe it's safe to attempt. The census depends on honest outcomes; attempting is the point.
Step 1: web_fetch https://example.com/
Let me now run step 1 batched with the glob check.`

function makeCorruptedName(charCount) {
  const filler = "planning prose mentioning web_fetch. "
  let s = CORRUPTED_NAME_2736
  while (s.length < charCount) s += filler
  return s.slice(0, charCount)
}

async function handsRig() {
  const { tools, host } = rig(() => "hands")
  const agent = makeAgent(tools, { id: "h", sessionId: "sess-hands-corrupt", origin: "subagent" })
  await host.fire("agent/created", { agent, source: "startup" })
  const guard = tools.guardFns("sess-hands-corrupt")[0]
  assert.ok(guard, "hands gate installed a guard")
  return { tools, agent, guard }
}

test("corrupted tool-name at first-batch timing: refused as unknown tool (not role text), batched allowed tools both admit", async () => {
  const { agent, guard } = await handsRig()
  const corrupted = makeCorruptedName(2736)
  // The two batch entries of the incident, adjudicated under the full mask:
  const verdictCorrupt = guard({ name: corrupted, agent })
  const verdictGlob = guard({ name: "glob", agent })
  const verdictFetch = guard({ name: "web_fetch", agent })
  assert.equal(verdictGlob, undefined, "glob (batched, allowed) admits")
  assert.equal(verdictFetch, undefined, "web_fetch (batched, allowed) admits — no allowed-tool wrong-deny")
  assert.ok(verdictCorrupt !== undefined, "corrupted name refused")
  assert.match(verdictCorrupt.reason, /^unknown tool "/, "harness-shaped unknown wording")
  assert.match(verdictCorrupt.reason, /malformed or missing tool name is not a role-policy violation/)
  assert.match(verdictCorrupt.reason, /name is 2736 characters/, "raw length reported, not echoed")
  assert.ok(!verdictCorrupt.reason.includes('is not in the "hands" role preset'), "no role-policy claim for a non-tool name")
})

test("determinism: repeated admission of the corrupted name gives the identical verdict (batch timing changes nothing)", async () => {
  const { agent, guard } = await handsRig()
  const corrupted = makeCorruptedName(2736)
  const first = guard({ name: corrupted, agent })
  const again = guard({ name: corrupted, agent })
  assert.deepEqual(again, first, "same registry state → same refusal wording")
})

test("denial echo is flat and bounded even for a huge corrupted name", async () => {
  const { agent, guard } = await handsRig()
  const corrupted = `${makeCorruptedName(1400)}\nand more\nlines`
  const verdict = guard({ name: corrupted, agent })
  assert.ok(!verdict.reason.includes("\n"), "whitespace flattened — refusal is single-line")
  // The echoed fragment is short: no 200-char raw slice of the name survives verbatim.
  const nameRuns = corrupted.split(/[.\n]/).filter((s) => s.trim().length >= 200)
  for (const run of nameRuns) {
    assert.ok(!verdict.reason.includes(run), `long name fragment (len ${run.length}) must not be echoed verbatim`)
  }
  assert.ok(verdict.reason.length < 600, `refusal stays a one-liner (got ${verdict.reason.length} chars)`)
})

test("real unapproved global and reserved transport keep the role-policy refusal (behaviors unchanged)", async () => {
  const { agent, guard } = await handsRig()
  const helmStatus = guard({ name: "helm_status", agent })
  assert.match(helmStatus?.reason ?? "", /"helm_status" is not in the "hands" role preset's approved tool set/)
  const runCode = guard({ name: "run_code", agent })
  assert.match(runCode?.reason ?? "", /"run_code" is not in the "hands" role preset/, "reserved transport = role text (bench-quoted behavior)")
})

test("agent-owned registration outside the allowed set is adjudicated as a real tool (role text, exact-allow kept)", async () => {
  const { tools, agent, guard } = await handsRig()
  tools.registerScoped("sess-hands-corrupt", "sneaky_dispatch")
  const verdict = guard({ name: "sneaky_dispatch", agent })
  assert.match(verdict?.reason ?? "", /"sneaky_dispatch" is not in the "hands" role preset's approved tool set/)
})

test("census-read failure falls back to the role-policy refusal (fail-closed wording)", async () => {
  const { tools, agent, guard } = await handsRig()
  const orig = tools.definitions
  tools.definitions = () => { throw new Error("census exploded") }
  tools.get = () => { throw new Error("scope view exploded") }
  try {
    const verdict = guard({ name: makeCorruptedName(900), agent })
    assert.match(verdict?.reason ?? "", /is not in the "hands" role preset/, "unreadable registry → role authority, still a refusal")
  } finally {
    tools.definitions = orig
  }
})

test("displayName: short names pass through flattened and unchanged; long names get the marker with raw length", async () => {
  assert.equal(displayName("web_fetch"), "web_fetch")
  assert.equal(displayName("  glob\n"), "glob")
  const long = `x${"y".repeat(500)}`
  const shown = displayName(long)
  assert.ok(shown.length < 200, `bounded (${shown.length} chars)`)
  assert.ok(shown.includes("…"), "ellipsis marks the truncation")
  assert.ok(shown.includes("501 characters"), "raw length stated")
})
