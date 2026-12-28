// WI-123 Phase 1+2 — the TWO-PEER ROUND-TRIP at the real tool seam.
//
// The Phase 2 acceptance scene, scripted: the Helmsman (a fake top-level
// caller) spawns TWO peer bosuns through the real `hive_peer_spawn` tool in
// a full cohort composition (board + hivemind + evolution on real dsh
// services), then the loop runs BOTH directions with no polling:
//   peer A  --hive_signal-->  Helmsman's row  (report arrives as a turn)
//   Helmsman --hive_peer_message-->  peer B   (brief lands as that peer's turn)
//   ...a simulated PROCESS RESTART (the stub agents service drops residency)
//   Helmsman --hive_peer_message-->  peer B   (cold: resume + mailbox drain)
// The dsh agent factory is stubbed (the real ReactLoop needs a live model
// route, which a unit harness does not own). Everything AROUND the factory
// is real: the tool definitions, the crew ledger, the hivemind mail files,
// the wake listener, and the relay-user-message admission into the recorded
// agent turns.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Context } from "@deepseek-ai/cordis"

const { createRequire } = await import("node:module")
const require = createRequire("/root/.dsh/profiles/web/package.json")
const SPMod = require("@deepseek-ai/dsh-system-prompt")
const SP = SPMod.default ?? SPMod.SystemPrompt
const ToolsMod = require("@deepseek-ai/dsh-tools")
const Tools = ToolsMod.default ?? ToolsMod.Tools
const CmdMod = require("@deepseek-ai/dsh-commands")
const Commands = CmdMod.default ?? CmdMod.CommandRuntime
const SubMod = require("@deepseek-ai/dsh-subagent")
const Subagents = SubMod.default ?? SubMod.SubagentRuntime

const WS = fs.mkdtempSync(path.join(os.tmpdir(), "wi123-roundtrip-"))
fs.mkdirSync(path.join(WS, ".helm/agents/capabilities"), { recursive: true })
fs.mkdirSync(path.join(WS, ".helm/board"), { recursive: true })

const ctx = new Context()
new SP(ctx, { includeHarnessIdentity: true, includeRuntimeContext: false, persona: "gate" })
new Tools(ctx, {})
new Commands(ctx, {})
new Subagents(ctx, {})
await new Promise((r) => setTimeout(r, 50))

// ── Stub agents factory: create/resume/get with a killable residency ────────
// A fake agent = { id, session:{id,header}, status, turns[] }; `followup`
// appends {role, text, source} to `turns` — the recorded "turn input".
// WI-123 gate leg: each fake agent also carries a scoped tools/prompt face
// (exactly what `tools.restrict`/`systemPrompt.section` hit on a REAL
// agent), so a gate decision on `agent/created` is OBSERVABLE — the maskLog
// records every deny-mask application and its name list. The real factory
// announces (`agent/created` fires after setup completes); the stub mirrors
// that ordering, because the whole WI-123 bug is what the gate sees AT that
// moment (post-mount or post-degradation).
const resident = new Map()
const durable = new Map()
const createdLog = []
const resumedLog = []
const mountCalls = [] // stubPresets.mount invocations, in order ({ for, id })
const maskLog = [] // scoped deny-mask applications ({ sessionId, deny })
const warns = [] // logged warns (the loud-failure contract)
let residencyDown = false // the simulated process restart

const makeFakeAgent = (id, header = {}) => {
  const agent = { id, session: { id, header }, status: "idle", turns: [] }
  agent.followup = (m) => {
    agent.turns.push({
      role: m.role,
      text: m.content?.[0]?.text ?? "",
      source: m.source ?? {},
    })
  }
  // Scoped faces the gate reaches (agent.ctx?.tools?.restrict / systemPrompt):
  agent.ctx = {
    tools: {
      restrict: (f) => {
        maskLog.push({ sessionId: id, deny: [...(f?.deny ?? [])] })
        return () => {}
      },
    },
    systemPrompt: { section: () => {} },
  }
  return agent
}

const stubAgents = {
  async create(opts) {
    createdLog.push({ sessionId: opts.sessionId, meta: opts.meta ?? {}, options: opts.agentOptions ?? null })
    const agent = makeFakeAgent(opts.sessionId, opts.meta ?? {})
    durable.set(opts.sessionId, { meta: opts.meta ?? {}, options: opts.agentOptions ?? null })
    // The persisted session records what it was created with — the wake
    // listener's fallback source (WI-123: sessions whose ledger row predates
    // the row-level preset stamp).
    stubSessionQuery.presets.set(opts.sessionId, opts.meta?.agentPreset ?? null)
    if (!residencyDown) resident.set(opts.sessionId, agent)
    return { agent, dispose: async () => {} }
  },
  get(id) {
    if (residencyDown) return undefined
    return resident.get(id)
  },
  async resume(opts) {
    resumedLog.push(opts.resumeSessionId)
    resumeSetupCalls.push({ resumeSessionId: opts.resumeSessionId, hadSetup: typeof opts.setup === "function" })
    const stored = durable.get(opts.resumeSessionId)
    const agent = makeFakeAgent(opts.resumeSessionId, stored?.meta ?? {})
    if (!residencyDown) resident.set(opts.resumeSessionId, agent)
    // The REAL factory's ordered lifecycle: setup completes while the agent
    // is unpublished, THEN announce (`agent/created`) — the gate decides on
    // a mounted composition. Mirror that order; the WI-123 scenes below pin
    // exactly what the gate saw.
    if (typeof opts.setup === "function") await opts.setup(agent.ctx)
    ctx.emit("agent/created", { agent, source: "resume" })
    return { agent, dispose: async () => {} }
  },
}

// stubPresets keeps a per-ctx composition bookkeeping (composedPreset) —
// the same shape the real AgentPresetRegistry exposes: mount binds the
// generation onto the agent ctx, composedPreset reads it back.
const composedById = new WeakMap()
const resumeSetupCalls = []
const stubPresets = {
  async resolve(id) {
    if (id === "bosun") return { id }
    throw new Error(`unknown preset "${id}"`)
  },
  async mount(c, id) {
    composedById.set(c, id)
    mountCalls.push({ id })
    return { mounted: id }
  },
  composedPreset(c) {
    return composedById.get(c)
  },
}

const stubWorkspaces = {
  async create(p) {
    return { path: p, attachSession: async () => {} }
  },
}

let renamedTitle
const stubTitles = { rename: (_s, t) => { renamedTitle = t } }

// WI-123 cold-wake fallback source: the session's own record (the exact read
// dsh's ApiSession resume path makes — an all-projections observation). One
// stub serves both fallback scenes; `mode: "off"` simulates a composition
// without the service (the degenerate legacy-row edge).
const stubSessionQuery = {
  mode: "on",
  presets: new Map(),
  async observeSession(sessionId) {
    if (this.mode === "off") throw new Error("sessionQuery unavailable (simulated absent service)")
    const p = this.presets.get(sessionId) ?? null
    return {
      header: { agentPreset: p },
      projections: { asOfSeq: 0, values: { agentPreset: p } },
      ...(globalThis.Symbol.dispose ? { [globalThis.Symbol.dispose]: () => {} } : {}),
    }
  },
}

const dAgents = ctx.provide("agents", stubAgents)
// The CURRENT agents-service disposer (scenes simulate a service restart by
// disposing + re-providing; a stale disposer is a no-op and the re-provide
// would fail "already registered").
let currentAgentsDispose = dAgents
ctx.provide("agentPresets", stubPresets)
ctx.provide("workspaceRegistry", stubWorkspaces)
ctx.provide("sessionTitle", stubTitles)
// WI-124 — mutable holder: Scene 6 flips `route` to null to prove the
// loud refusal (cordis refuses re-providing a registered root service).
const stubDefaultModel = {
  route: { provider: "berget", model: "zai-org/GLM-5.3-Flash" },
  currentSelection: function () { return stubDefaultModel.route },
}
ctx.provide("agentDefaultModel", stubDefaultModel)
ctx.provide("sessionQuery", stubSessionQuery)
// Warn sink: the loud-failure contract (a swallowed gate-relevant read must
// be visible in the log) is pinned via the logger exporter — production
// warns land in dsh's log; the harness mirrors them into an array.
const logSink = []
ctx.logger.exporter({ colors: 0, export: (message) => logSink.push(message) })

const Board = (await import("@hive/dsh-board")).default
const Hivemind = (await import("@hive/dsh-hivemind")).default
const Evolution = (await import("@hive/dsh-evolution")).default
ctx.plugin(Board, { directory: WS })
ctx.plugin(Hivemind, { directory: WS })
ctx.plugin(Evolution, { directory: WS })
await new Promise((r) => setTimeout(r, 80))

const HELM_SESSION = "session-helm-0400"
const helmAgent = makeFakeAgent(HELM_SESSION, {})
// The Helmsman's OWN session pre-exists its first spawn (it is the station
// calling the tool) — teach the stub factory that: the wake listener must
// resolve it as a RESIDENT agent, exactly like the real host would.
resident.set(HELM_SESSION, helmAgent)
durable.set(HELM_SESSION, { meta: {} })

const exec = (agent) => ({ agent, signal: new AbortController().signal })

const call = async (tool, args, agent) => {
  const def = ctx.tools.get(tool)
  assert.ok(def, `${tool} resolvable at the global seam`)
  return String(await def.execute(args, exec(agent)))
}

const readLedger = () => JSON.parse(fs.readFileSync(path.join(WS, ".helm/agents/hive-children.json"), "utf8")).children
const rowsByMail = (mail) => Object.values(readLedger()).filter((r) => r.kind === "peer" && r.mail === mail)
const wagon = (mail) =>
  fs
    .readdirSync(path.join(WS, ".helm/hivemind/inbox", mail))
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(WS, ".helm/hivemind/inbox", mail, f), "utf8")))

// Tolerant wait for the wake listener's floating admit promise.
const until = async (pred, ms = 2000) => {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (pred()) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return pred()
}

// ── Scene 1 — the Helmsman spawns two peers through the real tool ───────────
test("spawn: two top-level peers, self-registered station, briefs as first turns", async () => {
  const out1 = await call(
    "hive_peer_spawn",
    {
      brief: "Build the peer-spawn feature; verify at tests; report when the branch is green.",
      name: "Wi123 Alpha",
      preset: "bosun",
      wi: "wi-123",
    },
    helmAgent,
  )
  assert.match(out1, /Peer spawned: `wi123-alpha`/)
  assert.match(out1, /top-level session peer-[0-9a-f-]+/)
  const out2 = await call(
    "hive_peer_spawn",
    {
      brief: "Second peer — watch the mailbox and answer questions.",
      name: "wi123-beta",
      preset: "bosun",
    },
    helmAgent,
  )
  assert.match(out2, /Peer spawned: `wi123-beta`/)

  // real ctx.agents.create calls happened — TOP-LEVEL meta (no parentSession)
  assert.equal(createdLog.length, 2)
  for (const c of createdLog) {
    assert.equal(c.meta.agentPreset, "bosun")
    assert.equal(c.meta.parentSession, undefined, "a peer is never a subagent child")
    assert.equal(c.meta.cwd, WS)
  }
  assert.equal(renamedTitle, "peer/wi123-beta", "session title = the derived label")

  // the address book: two peer rows + the HELMSMAN's own station row
  const ledger = readLedger()
  const helmRow = ledger[HELM_SESSION]
  assert.ok(helmRow, "the spawner self-registers")
  assert.equal(helmRow.kind, "peer")
  assert.equal(helmRow.mail, "helmsman")
  const peers = Object.values(ledger).filter((r) => r.kind === "peer" && r.childId !== HELM_SESSION)
  assert.equal(peers.length, 2)
  assert.ok(peers.every((r) => String(r.childId).startsWith("peer-")))
  const alpha = peers.find((r) => r.mail === "wi123-alpha")
  assert.equal(alpha.wi, "WI-123", "wi binding normalised onto the row")
  // WI-123 — the row records the composition it was minted with: the cold
  // wake's remount source (without it, every post-restart peer resumed
  // unmounted and the dormant gate masked its census).
  for (const p of peers) {
    assert.equal(p.preset, "bosun", "peer rows record their preset (the cold-wake remount source)")
  }

  // the first turn of each peer is identity + brief (a durable user message)
  for (const p of peers) {
    const agent = resident.get(p.childId)
    assert.ok(agent, "peer agent resident after spawn")
    assert.equal(agent.turns.length, 1)
    assert.match(agent.turns[0].text, /# Task/)
    assert.match(agent.turns[0].text, /peer bosun/)
    assert.match(agent.turns[0].text, /coordinator's mailbox: `helmsman`/)
    assert.match(agent.turns[0].text, /hive_signal\(recipient: "helmsman"/)
  }
  const alphaAgent = resident.get(alpha.childId)
  assert.match(alphaAgent.turns[0].text, /bound to board work item WI-123/)
})

// ── Scene 2 — peer A reports: the report lands as a HELMSMAN turn ───────────
test("peer → helmsman: hive_signal to the station mail delivers as a relay turn (no polling)", async () => {
  const alphaRow = rowsByMail("wi123-alpha")[0]
  const alpha = resident.get(alphaRow.childId)
  const t0 = helmAgent.turns.length
  await call(
    "hive_signal",
    {
      recipient: "helmsman",
      type: "result",
      content: "Phase 1 report: peer spawn verified — two top-level sessions live, registry rows written.",
    },
    alpha,
  )
  const arrived = await until(() => helmAgent.turns.length > t0 + 0) // wait, t0 counts BEFORE; the relay turn is the next one beyond the wake
  void arrived
  const relayTurns = helmAgent.turns.filter((t) => t.source.kind === "agent-message")
  assert.ok(relayTurns.length === 1, `exactly one relayed report so far (got ${relayTurns.length})`)
  const turn = relayTurns[0]
  assert.match(turn.text, /HELM peer mail from `peer-[0-9a-f-]+/)
  assert.match(turn.text, /Phase 1 report/)
  assert.equal(turn.source.kind, "agent-message", "uses the existing cross-agent relay producer")
  assert.equal(turn.source.form, "relay")
  const ok = await until(() => wagon("helmsman").every((m) => m.status === "delivered"))
  assert.ok(ok, "mail file status = delivered after admission")
})

// ── Scene 3 — Helmsman → peer B: the brief lands as peer B's next turn ──────
test("helmsman → peer: helm_peer_message starts the peer's turn", async () => {
  const betaRow = rowsByMail("wi123-beta")[0]
  const beta = resident.get(betaRow.childId)
  const t0 = beta.turns.length
  const out = await call(
    "hive_peer_message",
    { peer: "wi123-beta", message: "Question from the bridge: does the beta peer see the passing lane clear?" },
    helmAgent,
  )
  assert.match(out, /Delivered live to `wi123-beta`/)
  const arrived = await until(() => beta.turns.length > t0)
  assert.ok(arrived)
  const turn = beta.turns.at(-1)
  assert.match(turn.text, /Question from the bridge/)
  assert.equal(turn.source.form, "relay")
})

// ── Scene 4 — cold peer after a restart: queued mail + resume + drain ───────
test("restart: mail queued while the peer service is down stays durable; the next wake cold-resumes and drains", async () => {
  // Simulate the service restart: the agents service (the in-process peer
  // runtime) is GONE — its admit path cannot run, so mail stays queued.
  dAgents()
  const out1 = await call(
    "hive_peer_message",
    { peer: "wi123-beta", message: "Queued while you were cold — answer when you wake." },
    helmAgent,
  )
  assert.match(out1, /Queued durably/, "no peer runtime → honest queued receipt, not a fake delivery")
  await call("hive_peer_message", { peer: "wi123-beta", message: "And this one queued after it." }, helmAgent)
  const pendingFiles = wagon("wi123-beta").filter((m) => m.status === "pending")
  assert.ok(pendingFiles.length >= 2, "both cold messages are durable pending files on disk")

  // The service comes back (the dsh-web process is up again); the peer's
  // session is STILL not resident — the restart dropped every live agent.
  currentAgentsDispose = ctx.provide("agents", stubAgents)
  // A restarted process owns NO live agents — residency starts empty (the
  // peer sessions persist on disk, not in memory).
  resident.clear()
  // The cold wake's resume is async — the tool's synchronous receipt still
  // reads "Queued durably" at emit time (honest: the file IS pending in that
  // instant); the resume + drain land milliseconds later. Assert OUTCOMES.
  await call("hive_peer_message", { peer: "wi123-beta", message: "Third — this one should wake you." }, helmAgent)
  const betaRow = rowsByMail("wi123-beta")[0]
  const okWoken = await until(() => resident.has("peer-cold-resume-check") || (resident.get(betaRow.childId)?.turns ?? []).some((t) => t.text.includes("Queued while you were cold")))
  void okWoken
  const woken = resident.get(betaRow.childId)
  assert.ok(woken, "the listener resumed the cold peer via agents.resume")
  assert.ok(resumedLog.includes(betaRow.childId), "resume went through the persisted agents.resume path")
  const drained = woken.turns.filter((t) => t.source.form === "relay")
  assert.ok(drained.some((t) => t.text.includes("Queued while you were cold")), "first queued mail drained on resume")
  assert.ok(drained.some((t) => t.text.includes("And this one queued after it")), "second queued mail drained on resume")
  assert.ok(drained.some((t) => t.text.includes("Third — this one should wake you")), "the triggering wake rides the same admit")
  const ok = await until(() => wagon("wi123-beta").every((m) => m.status === "delivered"))
  assert.ok(ok, "every drained mail file flipped to delivered")
})

// ── Scene 5 — station discipline + address book reads ───────────────────────
test("peer spawn is a station move: a delegated child is refused; helm_peers lists the book", async () => {
  const childAgent = makeFakeAgent("session-child", { delegationDepth: 1 })
  await assert.rejects(
    () => call("hive_peer_spawn", { brief: "x", name: "child-peer" }, childAgent),
    /TOP-LEVEL station move/,
  )
  await assert.rejects(
    () => call("hive_peer_message", { peer: "wi123-alpha", message: "hi" }, childAgent),
    /station surface/,
  )
  await assert.rejects(
    () => call("hive_peer_message", { peer: "nobody-here", message: "x" }, helmAgent),
    /no peer row matches/,
  )
  await assert.rejects(
    () => call("hive_peer_spawn", { brief: "x", name: "p9", preset: "nonexistent-preset" }, helmAgent),
    /failed roster preflight/,
  )
  const listed = await call("hive_peers", {}, helmAgent)
  assert.match(listed, /wi123-alpha/)
  assert.match(listed, /wi123-beta/)
  assert.match(listed, /session-helm-0400/, "the Helmsman's own station row lists too")
  await assert.rejects(
    () => call("hive_peer_spawn", { brief: "x", name: "wi123-alpha", coordinator_mail: "helmsman" }, helmAgent),
    /belongs to peer row/,
  )
})

// ── Scene 6 (WI-124) — the inherit fix: no model arg resolves against the
// HOST's agent default, passed EXPLICITLY as agentOptions; with no default
// configured the spawn REFUSES LOUDLY before anything is minted (the live
// finding: peer/wi122-closeout inherited nothing and failed its first turn).
test("spawn route: inherit falls back to the agent default as explicit agentOptions; no default refuses loudly", async () => {
  // (a) with the stubbed agentDefaultModel (berget/GLM), a model-less spawn
  // carries the default route explicitly.
  const cls = createdLog.length
  await call("hive_peer_spawn", { brief: "inherit fix scene", name: "wi124-inherit-fix", coordinator_mail: "helmsman" }, helmAgent)
  const spawned = createdLog[cls]
  assert.equal(spawned.meta.agentPreset, "bosun")
  assert.ok(spawned.options, "agentOptions present (the inherit mints nothing unrouted)")
  assert.equal(spawned.options.model, "zai-org/GLM-5.3-Flash")
  assert.equal(spawned.options.provider, "berget")
  // (b) with NO default made available, the spawn refuses before minting:
  // flip the mutable stub to null, expect the loud refusal, flip it back.
  stubDefaultModel.route = null
  const beforeRefusal = createdLog.length
  const ledgerBefore = JSON.parse(fs.readFileSync(path.join(WS, ".helm/agents/hive-children.json"), "utf8"))
  await assert.rejects(
    () => call("hive_peer_spawn", { brief: "no default scene", name: "wi124-no-default", coordinator_mail: "helmsman" }, helmAgent),
    /no model route resolved .*nothing was spawned/is,
  )
  assert.equal(createdLog.length, beforeRefusal, "nothing was created on the refusal")
  const ledgerAfter = JSON.parse(fs.readFileSync(path.join(WS, ".helm/agents/hive-children.json"), "utf8"))
  assert.equal(Object.keys(ledgerAfter.children).length, Object.keys(ledgerBefore.children).length, "no ledger row minted (the mail name stays free)")
  stubDefaultModel.route = { provider: "berget", model: "zai-org/GLM-5.3-Flash" }
})

// ── WI-123 gate-fix scenes: the cold peer must wake INTO its composition ────
// Live mechanism (peer/wi124-close-verb, 2026-12-06): peer rows never carried
// `preset`, so after any process restart the hivemind wake's `agents.resume`
// ran WITHOUT the preset mount — the resumed context was unbound, the gate
// read a non-role composition (`composedPresetOf` → undefined) and the
// dormant deny mask swallowed the bosun's whole census: `hive_signal`
// refused "unknown tool" five times in a row, `helm_dispatch` invisible
// with it, while a resident peer on the same build was perfectly healthy.
// These scenes pin the whole chain at the harness seam: the row stamp, the
// row-sourced remount, the session-record fallback for rows that predate
// the stamp, and the mail floor that survives even the unmountable edge.

const LEDGER = path.join(WS, ".helm/agents/hive-children.json")
const stripRowPreset = (mail) => {
  const led = JSON.parse(fs.readFileSync(LEDGER, "utf8"))
  for (const row of Object.values(led.children)) {
    if (row.kind === "peer" && row.mail === mail) delete row.preset
  }
  fs.writeFileSync(LEDGER, JSON.stringify(led, null, 2))
}
const warnTexts = () =>
  logSink.map((m) => (typeof m === "string" ? m : m.message ?? JSON.stringify(m))).join("\n")
const masksFor = (sessionId) => maskLog.filter((m) => m.sessionId === sessionId)

test("cold wake mounts the ROW preset — the resumed gate decision stays role-composed (no deny mask)", async () => {
  // Fresh peer, spawned by the real tool: row carries preset (scene 1 pin).
  await call("hive_peer_spawn", { brief: "cold-wake row-preset scene", name: "wi123-coldrow", coordinator_mail: "helmsman" }, helmAgent)
  const row = rowsByMail("wi123-coldrow")[0]
  // The row path must carry the wake WITHOUT the session fallback: delete the
  // persisted-record entry so ONLY the row stamp can supply the preset.
  stubSessionQuery.presets.delete(row.childId)

  // Simulated process restart: residency gone; the session persists on disk
  // (durable stub). A queued mail waits for the cold wake.
  currentAgentsDispose()
  await call("hive_peer_message", { peer: "wi123-coldrow", message: "You are cold — wake into your composition." }, helmAgent)
  currentAgentsDispose = ctx.provide("agents", stubAgents)
  resident.clear()

  await call("hive_peer_message", { peer: "wi123-coldrow", message: "Third — this one wakes you." }, helmAgent)
  const woken = await until(() => resident.get(row.childId) !== undefined)
  assert.ok(woken, "the cold wake resumed the peer")
  const setups = resumeSetupCalls.filter((s) => s.resumeSessionId === row.childId)
  assert.ok(setups.length >= 1 && setups.every((s) => s.hadSetup), "EVERY cold resume carried the preset-mount setup (row-sourced)")
  assert.ok(mountCalls.some(({ id }) => id === "bosun"), "the resume mounted the row's preset before announce")
  assert.equal(masksFor(row.childId).length, 0, "the gate saw a role composition at agent/created — the dormant deny mask never fired")
  const drained = resident.get(row.childId).turns.filter((t) => t.source.form === "relay")
  assert.ok(drained.some((t) => t.text.includes("wake into your composition")), "the queued mail rode the same wake")
  assert.ok(
    !warnTexts().includes("cold peer wake skipped its preset remount"),
    "no loud warn on the healthy path",
  )
})

test("legacy row (no preset on the ledger) falls back to the session's own record and mounts it", async () => {
  await call("hive_peer_spawn", { brief: "legacy row fallback scene", name: "wi123-legacyrow", coordinator_mail: "helmsman" }, helmAgent)
  stripRowPreset("wi123-legacyrow")
  const row = rowsByMail("wi123-legacyrow")[0]
  assert.equal(row.preset, undefined, "precondition: the row is legacy-shaped (no preset)")

  currentAgentsDispose()
  await call("hive_peer_message", { peer: "wi123-legacyrow", message: "queued for the legacy wake" }, helmAgent)
  currentAgentsDispose = ctx.provide("agents", stubAgents)
  resident.clear()
  await call("hive_peer_message", { peer: "wi123-legacyrow", message: "wake up" }, helmAgent)
  const woken = await until(() => resident.get(row.childId) !== undefined)
  assert.ok(woken, "the legacy row still woke")
  const setups = resumeSetupCalls.filter((s) => s.resumeSessionId === row.childId)
  assert.ok(setups.length >= 1 && setups.every((s) => s.hadSetup), "the fallback sourced the mount setup from the session record")
  assert.ok(mountCalls.some(({ id }) => id === "bosun"), "the fallback mounted the persisted session's agentPreset")
  assert.equal(masksFor(row.childId).length, 0, "the gate saw a role composition at agent/created (fallback path, no deny mask)")
  assert.ok(resident.get(row.childId).turns.some((t) => t.source.form === "relay" && t.text.includes("legacy wake")), "mail drained")
})

test("degenerate edge (legacy row AND no sessionQuery): loud warn, deny mask minus the mail floor, mail still drains", async () => {
  await call("hive_peer_spawn", { brief: "degenerate scene", name: "wi123-degenerate", coordinator_mail: "helmsman" }, helmAgent)
  stripRowPreset("wi123-degenerate")
  const row = rowsByMail("wi123-degenerate")[0]
  stubSessionQuery.presets.delete(row.childId)
  stubSessionQuery.mode = "off"
  try {
    currentAgentsDispose()
    await call("hive_peer_message", { peer: "wi123-degenerate", message: "queued in the degenerate state" }, helmAgent)
    currentAgentsDispose = ctx.provide("agents", stubAgents)
    resident.clear()
    await call("hive_peer_message", { peer: "wi123-degenerate", message: "wake into a half-degraded world" }, helmAgent)
    await until(() => resident.get(row.childId) !== undefined)
    assert.ok(resumesWithoutSetup(row.childId) >= 1, "the degenerate resume went through WITHOUT a mount (honest degradation)")
    assert.ok(warnTexts().includes("cold peer wake skipped its preset remount"), "the unmountable edge is LOUD in the log, never silent")
    const denied = masksFor(row.childId).at(-1)?.deny ?? []
    assert.ok(denied.includes("hive_dispatch"), "the deny mask still covers the non-floor census (dispatch)")
    assert.ok(!denied.includes("hive_signal") && !denied.includes("hive_listen"),
      "THE MAIL FLOOR SURVIVES the unmountable edge: a peer reduced to the deny mask can still call home (the wi124 failure is structurally unreachable)")
    assert.ok(
      resident.get(row.childId).turns.some((t) => t.source.form === "relay" && t.text.includes("degenerate state")),
      "the mail drained anyway — degradation must not eat the peer's mail",
    )
  } finally {
    stubSessionQuery.mode = "on"
  }
})

function resumesWithoutSetup(sessionId) {
  return resumeSetupCalls.filter((s) => s.resumeSessionId === sessionId && !s.hadSetup).length
}


test("peer routing follows spawner provider after explicit routes", async () => {
  for (const [provider, model] of [["github-copilot","claude-sonnet-5.5"],["berget","deepseek-ai/DeepSeek-V4.1-Flash-1214"]]) {
    helmAgent.model = {current: () => ({provider, model:"parent-model"})}
    const n=createdLog.length
    await call("hive_peer_spawn",{brief:"provider route",name:`provider-${provider}`},helmAgent)
    assert.deepEqual(createdLog[n].options,{provider,model,reasoningEffort:"medium"})
  }
  helmAgent.model = {current: () => ({provider:"github-copilot",model:"parent-model"})}
  const n=createdLog.length
  await call("hive_peer_spawn",{brief:"explicit route",name:"provider-explicit",model:"other/custom"},helmAgent)
  assert.deepEqual(createdLog[n].options,{provider:"other",model:"custom"})
  delete helmAgent.model
})


test("peer routing reads the optional configured role route service", async () => {
  const { mergeRoleRoutes } = await import("@hive/dsh-helm/role-routes")
  const dispose = ctx.provide("helmRoleRoutes", mergeRoleRoutes({"github-copilot":{coordinator:"github-copilot/custom@high"}}))
  try {
    helmAgent.options = {provider:"github-copilot"}
    const n=createdLog.length
    await call("hive_peer_spawn",{brief:"configured",name:"provider-configured"},helmAgent)
    assert.deepEqual(createdLog[n].options,{provider:"github-copilot",model:"custom",reasoningEffort:"high"})
  } finally { delete helmAgent.options; dispose() }
})


test("peer capability environment route beats provider fallback", async () => {
  helmAgent.options = {provider:"github-copilot"}
  process.env.HIVE_MODEL_PEER_PROVIDER_ENV = "env-provider/env-model"
  try {
    const n=createdLog.length
    await call("hive_peer_spawn",{brief:"env route",name:"provider-env"},helmAgent)
    assert.deepEqual(createdLog[n].options,{provider:"env-provider",model:"env-model"})
  } finally { delete helmAgent.options; delete process.env.HIVE_MODEL_PEER_PROVIDER_ENV }
})
