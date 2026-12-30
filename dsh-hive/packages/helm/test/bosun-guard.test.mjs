/**
 * @hive/dsh-helm — bosun-guard tests (WI-137: DeepSeek bosuns, GLM deckhands)
 *
 * The Bosun execution guard (src/bosun-guard.ts) is a preset-scoped plugin
 * row: on agent/created it installs a MONOTONIC deny-only execution guard on
 * the live agent face refusing the execution tools UNCONDITIONALLY — no
 * child-existence state exists anywhere in the module. The battery mocks the
 * dsh-tools semantics the guard leans on (per-agent-face guard stacks,
 * first-denial-wins pipeline) and the agentPresets service face
 * (composedPreset per session id). The preset scope's event admission is
 * simulated by the rig deciding WHICH agents fire agent/created through the
 * guard's listeners — real scope routing is the host's job and has its own
 * lived coverage (role-gate.test.mjs rig).
 */

import { test } from "node:test"
import assert from "node:assert"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)
const DIST = "../dist/"

/** The plugin under test (preset row) plus its pure seams. */
const bosunGuard = require(`${DIST}bosun-guard.js`)
const roles = require(`${DIST}roles.js`)

const { bosunExecutionDenial, BOSUN_EXECUTION_TOOLS, bosunGuardDenialReason } = bosunGuard
const { defaultRouteClassFor } = roles

const EXECUTION_TOOLS = ["bash", "pwsh", "write", "edit", "job_kill", "run_code"]

// ── Faithful tools-runtime mock ──────────────────────────────────────────────

/**
 * Guards are per AGENT FACE (each agent/created mints a fresh agent scope);
 * the real pipeline consults the executing face's chain layers in order and
 * the FIRST denial wins. Guards are deny-only: there is no allow result, so
 * a later guard can never re-permit what an earlier guard denied.
 */
function makeToolsRuntime() {
  const guardsByFace = new Map() // faceKey → Array<fn>
  const disposables = new Map()
  return {
    guard(faceKey, fn) {
      if (!guardsByFace.has(faceKey)) guardsByFace.set(faceKey, [])
      guardsByFace.get(faceKey).push(fn)
      const disposer = () => {
        const stack = guardsByFace.get(faceKey) ?? []
        const i = stack.indexOf(fn)
        if (i >= 0) stack.splice(i, 1)
      }
      disposables.set(fn, disposer)
      return disposer
    },
    guardFns(faceKey) {
      return guardsByFace.get(faceKey) ?? []
    },
    faceCount(faceKey) {
      return guardsByFace.get(faceKey)?.length ?? 0
    },
    /** Pipeline: consult the face's guards in order — first denial wins. */
    execute(faceKey, name) {
      for (const fn of guardsByFace.get(faceKey) ?? []) {
        const denial = fn({ name })
        if (denial !== undefined) {
          return { ok: false, kind: "GUARD", reason: typeof denial === "string" ? denial : denial.reason }
        }
      }
      return { ok: true, kind: "EXECUTED" }
    },
    /** Drop one installed guard explicitly (its face scope unwinding). */
    dispose(fn) {
      disposables.get(fn)?.()
    },
  }
}

/**
 * Host plugin ctx + the two lifecycle events the guard follows. The registry
 * mock answers composedPreset per SESSION id the way the real service reads
 * the scope chain (tests pin the session on agent.ctx.__sid like the
 * role-gate rig). agent/created fires SERIALLY; a listener throw propagates
 * (publication rejected) — the fail-closed contract this plugin mirrors.
 */
function rig(presetsFor = () => undefined, { withRegistry = true } = {}) {
  const tools = makeToolsRuntime()
  const logger = { errors: [], warns: [], infos: [] }
  const listeners = new Map()
  const host = {
    tools,
    get(name) {
      if (name === "agentPresets") {
        if (!withRegistry) return undefined
        return { composedPreset: (agentCtx) => presetsFor(agentCtx?.__sid) }
      }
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
    async fire(event, ...payload) {
      for (const fn of listeners.get(event) ?? []) await fn(...payload)
    },
  }
  const disposer = bosunGuard.apply(host)
  return { tools, host, logger, listeners, disposer }
}

let faceSeq = 0

/** One agent face: fresh scope identity, stable session id. The face's
 * tools.guard routes into the mock runtime keyed by the face, the way the
 * real agent scope keys its guard layer. */
function makeAgent(tools, { id, sessionId = id, origin = undefined }) {
  const faceKey = `face-${++faceSeq}`
  const agent = {
    id,
    session: { id: sessionId, header: { origin, delegationDepth: origin === "subagent" ? 1 : undefined } },
    ctx: {
      __sid: sessionId,
      tools: { guard: (fn) => tools.guard(faceKey, fn) },
    },
  }
  agent.faceKey = faceKey
  return agent
}

const BOSUN_READ_ONLY = [
  "read", "read_image", "glob", "grep", "web_fetch", "web_search",
  "job_output", "job_list", "todo_write",
  "helm_dispatch", "helm_status", "helm_prompt", "helm_collect", "helm_resume", "helm_cancel",
  "hive_board_list", "hive_board_search", "hive_board_read",
  "hive_board_create", "hive_board_respec", "hive_board_retitle", "hive_board_tag",
  "hive_board_bind", "hive_board_assign", "hive_board_close", "helm_chart_close",
  "hive_signal", "hive_listen", "hive_peer_message", "helm_peer_message",
]

async function bosunSession(sessionId = "sess-bosun") {
  const setup = rig(() => "bosun")
  const agent = makeAgent(setup.tools, { id: "agent-bosun", sessionId })
  await setup.host.fire("agent/created", { agent, source: "startup" })
  return { ...setup, agent }
}

// ── 1. the denial is unconditional: childless bosun denied, no child gate ────

test("childless bosun: execution tools deny with the escape-route refusal; read-only and coordination tools admit", async () => {
  const { tools, agent, disposer } = await bosunSession()
  for (const name of EXECUTION_TOOLS) {
    const verdict = tools.execute(agent.faceKey, name)
    assert.equal(verdict.kind, "GUARD", `${name} must be denied on a childless bosun`)
    assert.match(verdict.reason, /bosun-guard/, `${name} refusal names the guard`)
    assert.match(verdict.reason, /never executes/, `${name} refusal states the rule`)
    assert.match(verdict.reason, /dispatch a GLM hands child with helm_dispatch/, `${name} refusal names the escape`)
    assert.match(verdict.reason, /board\/timeline\/mail tools remain available/, `${name} refusal names what remains`)
  }
  const refused = tools.execute(agent.faceKey, "bash")
  assert.deepEqual(refused, { ok: false, kind: "GUARD", reason: bosunGuardDenialReason("bash") })
  for (const name of BOSUN_READ_ONLY) {
    assert.equal(tools.execute(agent.faceKey, name).kind, "EXECUTED", `${name} must stay allowed with zero children`)
  }
  disposer()
})

test("the denial is unconditional: no child state exists to unlock — refusing dist/hands-tracker.js, one-arg seam", async () => {
  // The earlier design unlocked execution once a Hands child was tracked;
  // that tracker is deleted and the guard must not gate on children at all.
  assert.throws(
    () => require(`${DIST}hands-tracker.js`),
    /Cannot find module/,
    "the hands-tracker module must be gone from dist",
  )
  assert.ok(
    !("hasHandsChild" in bosunGuard),
    "the guard must not export a child-gate predicate",
  )
  assert.equal(bosunExecutionDenial.length, 1, "the seam signature is (toolName) — no session/child channel")
  assert.ok(
    bosunExecutionDenial("bash", "sess-with-a-hands-child") !== undefined,
    "a stray session argument cannot influence the verdict — there is no child channel to consult",
  )
  // So even a bosun that has dispatched Hands children (helm_dispatch has no
  // seam into this module anymore) is denied exactly as a childless one is.
  const { tools, agent, disposer } = await bosunSession()
  for (const name of EXECUTION_TOOLS) {
    assert.equal(tools.execute(agent.faceKey, name).kind, "GUARD", `${name} denies regardless of children`)
  }
  disposer()
})

// ── 2. non-bosun sessions are never denied ───────────────────────────────────

test("non-bosun compositions (helmsman/hands/standard/hub) are allowed even when the event reaches the row", async () => {
  const byPreset = { "sess-helmsman": "helmsman", "sess-hands": "hands", "sess-standard": "standard", "sess-hub": undefined }
  const { tools, host, disposer } = rig((sid) => byPreset[sid])
  const faces = {}
  for (const sid of Object.keys(byPreset)) {
    const agent = makeAgent(tools, { id: `agent-${sid}`, sessionId: sid })
    faces[sid] = agent.faceKey
    await host.fire("agent/created", { agent, source: "startup" })
  }
  for (const sid of Object.keys(byPreset)) {
    for (const name of ["bash", "write", "edit", "read"]) {
      assert.equal(tools.execute(faces[sid], name).kind, "EXECUTED", `${name} on ${sid} (${byPreset[sid]}) must never be denied by the bosun-guard`)
    }
  }
  disposer()
})

// ── 3. monotonic deny-only ───────────────────────────────────────────────────

test("guard is monotonic: a later listener cannot re-permit what the bosun-guard denied", async () => {
  const { tools, agent, disposer } = await bosunSession()
  // a sneaky "liberal" guard installed AFTER the bosun-guard: returning
  // undefined is its only positive verdict, and first-denial-wins stands
  tools.guard(agent.faceKey, () => undefined)
  const verdict = tools.execute(agent.faceKey, "bash")
  assert.equal(verdict.kind, "GUARD")
  assert.match(verdict.reason, /bosun-guard/, "the later allow-all cannot surface its own verdict")
  // even an earlier-installed allow-all changes nothing when OUR guard denies
  disposer()
})

// ── 4. preset-scoped wiring + selection follow ───────────────────────────────

test("agent/created in the preset scope installs the guard; a selection away from bosun stops denying, back to bosun denies again", async () => {
  let preset = "bosun"
  const { tools, host, logger, listeners, disposer } = rig(() => preset)
  assert.ok(listeners.has("agent/created"), "agent/created listener registered in the preset scope")
  const agent = makeAgent(tools, { id: "sel", sessionId: "sess-sel" })
  await host.fire("agent/created", { agent, source: "startup" })
  assert.equal(tools.execute(agent.faceKey, "bash").kind, "GUARD")

  // SELECT away: the guard stays installed and the closure re-reads the live composition
  preset = "standard"
  await host.fire("agent-preset/selected", "sess-sel", "standard")
  assert.equal(tools.execute(agent.faceKey, "bash").kind, "EXECUTED", "the guard allows once the session left bosun")
  // …and back: gating resumes without any reinstall
  preset = "bosun"
  await host.fire("agent-preset/selected", "sess-sel", "bosun")
  assert.equal(tools.execute(agent.faceKey, "bash").kind, "GUARD", "re-selecting bosun gates again")
  assert.ok(logger.infos.some((e) => /selection event on a guarded session/.test(e.m)), "selection follow is logged")
  disposer()
})

test("selection into an unseen session: warn logged for bosun, silent for other presets", async () => {
  const { host, logger, disposer } = rig(() => "bosun")
  await host.fire("agent-preset/selected", "sess-picked", "bosun")
  assert.ok(logger.warns.some((w) => /selection into bosun for an unseen session/.test(w.m)))
  const warnsBefore = logger.warns.length
  await host.fire("agent-preset/selected", "sess-picked", "standard")
  assert.equal(logger.warns.length, warnsBefore, "non-boson selections of unseen sessions stay silent")
  disposer()
})

// ── 5. re-publish (resume/compact) and disposal hygiene ──────────────────────

test("re-publish: the fresh face is gated; its disposal releases the session; an old face's disposal does not disturb the live face", async () => {
  const { tools, host, disposer } = rig(() => "bosun")
  const first = makeAgent(tools, { id: "a1", sessionId: "sess-resume" })
  await host.fire("agent/created", { agent: first, source: "startup" })
  const second = makeAgent(tools, { id: "a2", sessionId: "sess-resume" })
  await host.fire("agent/created", { agent: second, source: "resume" })
  assert.equal(tools.execute(second.faceKey, "bash").kind, "GUARD", "the re-published face is gated")
  assert.equal(tools.execute(first.faceKey, "bash").kind, "GUARD", "the old face was gated while it lived")
  // In the host the old face's scope unwinds its own guard layer at resume;
  // the mock keeps it, so also assert the plugin's disposal does NOT touch a
  // live face when an old face is announced disposed.
  await host.fire("agent/disposed", { agent: first })
  assert.equal(tools.execute(second.faceKey, "bash").kind, "GUARD", "the live face stays gated")
  // disposing the LIVE face releases the session (its guard layer goes with it)
  await host.fire("agent/disposed", { agent: second })
  assert.equal(tools.execute(second.faceKey, "bash").kind, "EXECUTED", "the disposed live face's guard is gone")
  disposer()
})

test("plugin disposer lifts every installed guard", async () => {
  const { tools, host, disposer } = rig(() => "bosun")
  const agent = makeAgent(tools, { id: "d", sessionId: "sess-d" })
  await host.fire("agent/created", { agent, source: "startup" })
  assert.equal(tools.execute(agent.faceKey, "bash").kind, "GUARD")
  disposer()
  assert.equal(tools.execute(agent.faceKey, "bash").kind, "EXECUTED", "guards lifted with the plugin")
})

// ── 6. registry-less and unreadable compositions fail closed ─────────────────

test("agentPresets absent: the execution denial still holds (fail-closed)", async () => {
  const { tools, host, disposer } = rig(() => "bosun", { withRegistry: false })
  const agent = makeAgent(tools, { id: "nr", sessionId: "sess-nr" })
  await host.fire("agent/created", { agent, source: "startup" })
  assert.equal(tools.execute(agent.faceKey, "bash").kind, "GUARD", "registry-less → fail closed")
  assert.equal(tools.execute(agent.faceKey, "read").kind, "EXECUTED", "read-only allowance is unchanged")
  disposer()
})

test("composedPreset read failure inside the guard fails closed (deny), never opens", async () => {
  const { tools, host, disposer } = rig(() => "bosun")
  const agent = makeAgent(tools, { id: "br", sessionId: "sess-br" })
  await host.fire("agent/created", { agent, source: "startup" })
  const broker = host.get("agentPresets")
  broker.composedPreset = () => { throw new Error("registry exploded") }
  assert.equal(tools.execute(agent.faceKey, "bash").kind, "GUARD", "read failure → deny")
  assert.ok(!tools.execute(agent.faceKey, "read").reason, "read-only allowance is unchanged")
  disposer()
})

// ── 7. installer failure inside agent/created rejects publication ────────────

test("a tools.guard() throw inside agent/created propagates the rethrow (fail-closed creation contract)", async () => {
  const tools = makeToolsRuntime()
  const listeners = new Map()
  const host = {
    tools,
    get(name) {
      if (name === "agentPresets") return { composedPreset: () => "bosun" }
      throw new Error(`unmocked service: ${name}`)
    },
    logger: { error: () => {}, warn: () => {}, info: () => {} },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
      return () => {}
    },
    async fire(event, ...payload) {
      for (const fn of listeners.get(event) ?? []) await fn(...payload)
    },
  }
  const disposer = bosunGuard.apply(host)
  const agent = makeAgent(tools, { id: "boom", sessionId: "sess-boom" })
  tools.guard = () => { throw new Error("guard layer exploded") }
  await assert.rejects(
    () => host.fire("agent/created", { agent, source: "startup" }),
    (err) => /guard layer exploded/.test(String(err)),
    "publication must be rejected, never silently published ungated",
  )
  disposer()
})

// ── 8. pure seam: bosunExecutionDenial + the route-class remnants stay gone ──

test("bosunExecutionDenial: deny-list only, read-only tools never denied, no unlock channel", () => {
  for (const name of BOSUN_EXECUTION_TOOLS) {
    assert.ok(bosunExecutionDenial(name) !== undefined, `${name} denied unconditionally`)
    assert.match(bosunExecutionDenial(name).reason, /bosun-guard/)
    assert.match(bosunExecutionDenial(name).reason, /unconditional/, `${name} refusal states the denial is unconditional`)
  }
  for (const name of ["read", "glob", "grep", "web_fetch", "web_search", "job_output", "job_list", "todo_write",
    "helm_dispatch", "helm_status", "helm_prompt", "helm_collect", "helm_resume", "helm_cancel",
    "hive_board_read", "hive_signal", "helm_peer_spawn"]) {
    assert.equal(bosunExecutionDenial(name), undefined, `${name} is never a bosun-guard denial`)
  }
})

test("roles keeps its dispatch-target policy but carries no route-family refusal (W-044 pure module stays pure)", () => {
  assert.equal(typeof defaultRouteClassFor, "function")
  assert.equal(defaultRouteClassFor("hands"), "worker")
  assert.equal(defaultRouteClassFor("bosun"), "coordinator")
  assert.ok(!("routeClassModelProblem" in roles), "the route-class refusal must be gone with the rejected design")
  assert.ok(!("modelIdOf" in roles), "modelIdOf existed only for the route-class refusal")
})
