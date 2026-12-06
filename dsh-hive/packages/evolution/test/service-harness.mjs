// Service-harness gate: boot the Evolution service against a synthetic
// workspace and drive the roster injection, the energy tick (via
// agent/created emissions), the awaken gate, the commands, and
// spawn/dissolve through the real dsh services.
import { Context } from "@deepseek-ai/cordis"
import Evolution from "@hive/dsh-evolution"
// The shared composer, imported through the package's ./lib exports map — the
// status-dossier REUSE check compares the summoned tool's output against this
// exact function's output (a reimplementation would drift from the dossier).
import { composeEcosystemSnapshot } from "@hive/dsh-evolution/lib/snapshot"
import { readPresetModelSpec } from "@hive/dsh-evolution/lib/model-tiers"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import url from "node:url"

const HERE = path.dirname(url.fileURLToPath(import.meta.url))

const results = []
const check = (id, ok, detail) => {
  results.push({ ok })
  console.log(`${ok ? "PASS" : "FAIL"} [${id}] ${detail}`)
}

const synth = fs.mkdtempSync(path.join(os.tmpdir(), "p3-evo-"))
fs.mkdirSync(path.join(synth, ".helm/agents/capabilities"), { recursive: true })

const ctx = new Context()
const { createRequire } = await import("node:module")
const require = createRequire("/root/.dsh/profiles/web/package.json")

// Mount the real dsh services the evolution plugin injects, mirroring the
// profile's load order (systemPrompt + tools before our plugins).
const SPMod = require("@deepseek-ai/dsh-system-prompt")
const SP = SPMod.default ?? SPMod.SystemPrompt
const ToolsMod = require("@deepseek-ai/dsh-tools")
const Tools = ToolsMod.default ?? ToolsMod.Tools
const CmdMod = require("@deepseek-ai/dsh-commands")
const Commands = CmdMod.default ?? CmdMod.CommandRuntime
const SubMod = require("@deepseek-ai/dsh-subagent")
const Subagents = SubMod.default ?? SubMod.SubagentRuntime
const ScopeMod = require("@deepseek-ai/dsh-scope")
const createScope = ScopeMod.createScope

new SP(ctx, { includeHarnessIdentity: true, includeRuntimeContext: false, persona: "gate" })
new Tools(ctx, {})
new Commands(ctx, {})
new Subagents(ctx, {})
await new Promise((r) => setTimeout(r, 50))

ctx.plugin(Evolution, { directory: synth })
await new Promise((r) => setTimeout(r, 50))

check("boot.service", ctx.evolution?.directory === synth, "ctx.evolution registered")

// ── Roster injection ────────────────────────────────────────────────────────
// Seed one capability (legacy md form) and confirm the roster section renders.
fs.writeFileSync(
  path.join(synth, ".helm/agents/capabilities/alpha.md"),
  "---\nname: alpha\ndescription: the alpha capability\nenergy: 50\n---\n\n# alpha\n"
)
const roster = ctx.evolution.buildRoster()
check("roster.renders", roster.includes("alpha") && roster.includes("energy: 50"), "buildRoster lists the capability")

// The section is registered under hive:roster at order 50 — verify it lands
// in an assembly between persona(0) and the tool sections.
const assembly = await ctx.systemPrompt.assemble?.({}).catch?.(() => undefined)
if (assembly?.sections) {
  const names = assembly.sections.map((s) => s.name)
  check("roster.section", names.includes("hive:roster"), `hive:roster in assembly (${names.join(",")})`)
  const rosterSection = assembly.sections.find((s) => s.name === "hive:roster")
  check("roster.section-text", rosterSection?.text?.includes("alpha") === true, "assembly roster text is live")
} else {
  // Older systemPrompt surface: assert the section renders via buildRoster
  check("roster.section", roster.includes("alpha"), "roster renders (assembly surface not exposed in harness)")
}

// ── Spawn → preset materialized ─────────────────────────────────────────────
const dir = ctx.evolution.spawn("beta", "the beta capability")
check("spawn.preset", fs.existsSync(path.join(dir, "preset.yml")) && fs.existsSync(path.join(dir, "agent.cordis.yml")), "spawn writes preset.yml + agent.cordis.yml")
check("spawn.ledger", fs.readFileSync(path.join(synth, ".helm/agents/capabilities/beta.md"), "utf8").includes("energy: 50"), "spawn seeds energy ledger at 50")
// WI-107 regression guards — spawn materializes the PAIR (preset dir +
// sibling energy ledger), and at this point the synth dir holds exactly one
// ledger-only capability (alpha) plus one pair (beta). The pre-fix roster
// double-listed every pair (W-124: 22 roster lines for 15 capabilities);
// `.includes("beta")` — the check that lived here before — passed WITH the
// double, which is how the bug survived this gate.
const rosterLines = ctx.evolution.buildRoster().split("\n")
const betaLines = rosterLines.filter((line) => line.trimStart().startsWith("beta") || line.includes("beta —"))
check("spawn.roster", betaLines.length > 0, "roster includes the spawned capability")
check("spawn.roster-single-entry", betaLines.length === 1, `the dir+ledger pair lists ONCE (found ${betaLines.length} beta lines)`)
const capsList = ctx.evolution.listCapabilities()
check("roster.mixed-layout-no-doubles", capsList.length === 2 && capsList.filter((c) => c.name === "beta").length === 1, `mixed md-only + pair layout enumerates each capability once (found ${capsList.length})`)
check("roster.pair-energy-from-ledger", capsList.find((c) => c.name === "beta")?.energy === 50, "the paired entry takes its energy from the sibling ledger the tick manages")

// Duplicate spawn refused.
let refused = false
try { ctx.evolution.spawn("beta", "again") } catch { refused = true }
check("spawn.duplicate-refused", refused, "duplicate spawn refused")

// Invalid name refused.
let badRefused = false
try { ctx.evolution.spawn("Bad Name!", "x") } catch { badRefused = true }
check("spawn.name-validated", badRefused, "invalid name refused")

// ── Energy tick via the service + simulated session starts ──────────────────
// Use alpha in a "session" (markUsed), then tick — alpha boosted, beta decayed.
ctx.evolution.markUsed("alpha", "ses_harness_1")
const t1 = ctx.evolution.tick()
check("tick.ran", t1.skipped === false, "first tick ran")
const alphaTick = t1.results.find((r) => r.name === "alpha")
const betaTick = t1.results.find((r) => r.name === "beta")
check("tick.boost", alphaTick?.newEnergy === 60, `alpha boosted 50→60 (used), got ${alphaTick?.newEnergy}`)
check("tick.decay", betaTick?.newEnergy === 40, `beta decayed 50→40 (unused), got ${betaTick?.newEnergy}`)

// A second same-day tick (a second "session start") must skip — the tick is
// idempotent within a day, which is what makes per-publication firing safe.
const t2 = ctx.evolution.tick()
check("tick.idempotent", t2.skipped === true, "second same-day tick skipped")

// The tick also fired on the service's agent/created listener when the
// event fires — emit it and confirm no throw + the skip path is taken.
// (The event NAME is asserted real by test/event-catalog-guard.test.mjs; if
// the harness renames it, that guard fails first and points here.)
let listenerOk = true
try { ctx.emit("agent/created", { agent: { id: "a", session: { id: "ses_x" } }, source: "startup" }) } catch { listenerOk = false }
check("tick.event-wired", listenerOk, "agent/created listener fired without error")

// ── markUsed emits the bookkeeping event ────────────────────────────────────
let usedEvent = null
const dispose = ctx.on("hive/capability-used", (name, sessionId) => { usedEvent = { name, sessionId } })
ctx.evolution.markUsed("beta", "ses_harness_2")
dispose()
check("markUsed.event", usedEvent?.name === "beta" && usedEvent?.sessionId === "ses_harness_2", "hive/capability-used emitted")

// ── Commands registered ─────────────────────────────────────────────────────
// /awaken joined the lifecycle four (T2/D1); /status joins them last (T6/D8-2);
// /dream toggles the dreamtime partition (TOKEN-ECONOMY D4); the WI-093 board
// trio (close/release/reopen) completes the family (test/board-commands.test.mjs
// drives their full verdict flow).
// All of these gate on an AWAKENED coordinator except /awaken itself, which
// opens the gate.
const cmdNames = ["tick", "spawn", "evolve", "dissolve", "awaken", "status", "dream", "board-close", "board-release", "board-reopen"]
const registered = cmdNames.filter((n) => ctx.commands.find(undefined, n) !== undefined)
check("commands.registered", registered.length === 10, `commands visible: ${registered.join(", ") || "(none)"}`)

// ── Command-summoned lifecycle tools (WI-037) ───────────────────────────────
// Commands refuse without a live receiving agent (they never mutate directly).
const tickCmd = ctx.commands.find(undefined, "tick")
if (tickCmd) {
  const out = await tickCmd.handler({ rawInput: "", agent: undefined, commandId: "c1", attachments: [], signal: AbortSignal.timeout(1000) })
  check("summon.no-agent", out.kind === "error" && /live receiving agent/.test(out.text ?? ""), "command without agent is refused (no direct mutation)")
}

// With a fake agent on a scoped context: the handler registers a SCOPED tool
// on the agent's ctx and wakes the model. The tool exists only on the agent
// scope, fires once, and retracts itself. The GLOBAL layer never sees it.
const followups = []
const fakeAgent = { id: "agent_fake", followup: (msg) => { followups.push(msg) } }
// Mint a REAL registration scope with the agent object as its key — the exact
// shape dsh gives a live Agent (`agent.ctx` scoped, key = the Agent).
const fakeScope = createScope(ctx, fakeAgent, {})
const fakeCtx = fakeScope.ctx
fakeAgent.ctx = fakeCtx
// The fake coordinator is AWAKENED for the summon tests: T2's D2 gate refuses
// lifecycle commands for dormant sessions, so the harness records it in the
// awaken ledger first (the /awaken flow itself gets its own test below).
fs.mkdirSync(path.join(synth, ".helm/agents"), { recursive: true })
fs.writeFileSync(
  path.join(synth, ".helm/agents/hive-sessions.json"),
  JSON.stringify({ v: 1, coordinators: { agent_fake: { agent: "gate", awakenedAt: new Date().toISOString(), lastAwakenInput: "" } } }, null, 2)
)
const spawnCmd = ctx.commands.find(undefined, "spawn")
if (spawnCmd) {
  const out = await spawnCmd.handler({
    rawInput: "gamma — the gamma capability",
    agent: fakeAgent,
    commandId: "c2",
    attachments: [],
    signal: AbortSignal.timeout(1000),
  })
  check("summon.ok", out.kind === "success" && /summoned/.test(out.text ?? ""), "/spawn handler summons the scoped tool")
  check("summon.woke-model", followups.length === 1 && followups[0].content[0].text.includes("hive_spawn"), "model woken with a turn message naming the summoned tool")
  check("summon.not-global", ctx.tools.get("hive_spawn") === undefined, "hive_spawn absent from the global tool layer")
  const scoped = ctx.tools.get("hive_spawn", fakeAgent)
  check("summon.scoped-visible", scoped !== undefined, "hive_spawn visible on the agent scope")
  if (scoped) {
    const result = await scoped.execute({}, { agent: fakeAgent, signal: AbortSignal.timeout(1000) })
    check("summon.fired", String(result).includes("gamma"), "the summoned hive_spawn executed (string result)")
    check("summon.mutated", fs.existsSync(path.join(synth, ".helm/agents/capabilities/gamma/preset.yml")), "the summoned tool (not the handler) materialized the capability")
    check("summon.retracted", ctx.tools.get("hive_spawn", fakeAgent) === undefined, "hive_spawn retracted after firing (turn-scoped)")
  } else {
    check("summon.fired", false, "scoped tool not resolvable — cannot execute")
  }
}

// /evolve with a fake agent: summons hive_evolve, which returns the roster.
const evolveCmd2 = ctx.commands.find(undefined, "evolve")
if (evolveCmd2) {
  const before = followups.length
  const out = await evolveCmd2.handler({ rawInput: "", agent: fakeAgent, commandId: "c3", attachments: [], signal: AbortSignal.timeout(1000) })
  check("evolve.summons", out.kind === "success" && followups.length === before + 1, "/evolve summons hive_evolve + wakes the model")
  const tool = ctx.tools.get("hive_evolve", fakeAgent)
  check("evolve.scoped", tool !== undefined, "hive_evolve scoped on the agent")
  if (tool) {
    const roster = await tool.execute({}, { agent: fakeAgent, signal: AbortSignal.timeout(1000) })
    check("evolve.roster", String(roster).includes("gamma"), "hive_evolve returns the live roster (incl. summoned gamma)")
  }
}

// ── Dissolve → archived, removed from roster ────────────────────────────────
ctx.evolution.dissolve("beta")
check("dissolve.moved", fs.existsSync(path.join(synth, ".helm/agents/dissolved/beta.md")) && !fs.existsSync(path.join(synth, ".helm/agents/capabilities/beta.md")), "dissolve archives the ledger")
check("dissolve.dir-moved", fs.existsSync(path.join(synth, ".helm/agents/dissolved/beta/preset.yml")) && !fs.existsSync(path.join(synth, ".helm/agents/capabilities/beta")), "dissolve archives the preset dir")
check("dissolve.roster", !ctx.evolution.buildRoster().includes("beta"), "roster no longer lists the dissolved capability")
// WI-107: post-dissolve the remaining listing is alpha + gamma, each once —
// a pairing bug that hidden-listed (or over-deleted) would show here.
const postDissolve = ctx.evolution.listCapabilities()
check("dissolve.roster-single", postDissolve.length === 2 && postDissolve.every((c) => c.name !== "beta"), `dissolve removes the PAIR as one capability (found ${JSON.stringify(postDissolve.map((c) => c.name))})`)

// ── T2: dormant lifecycle commands refuse with the awaken hint (D2) ──────────
{
  const dormantAgent = { id: "ses_dormant_cmds", followup: () => {} }
  const dormantScope = createScope(ctx, dormantAgent, {})
  dormantAgent.ctx = dormantScope.ctx
  const spawnCmdDormant = ctx.commands.find(undefined, "spawn")
  const out = await spawnCmdDormant.handler({ rawInput: "nope — refused capability", agent: dormantAgent, commandId: "c_gate", attachments: [], signal: AbortSignal.timeout(1000) })
  check("gate.command-refused", out.kind === "error" && /\/awaken/.test(out.text ?? ""), "/spawn in a dormant session refuses with the awaken hint")
  check("gate.command-no-mutation", !fs.existsSync(path.join(synth, ".helm/agents/capabilities/nope")), "refused command materialized nothing")
  const tickOut = await ctx.commands.find(undefined, "tick").handler({ rawInput: "", agent: dormantAgent, commandId: "c_gate2", attachments: [], signal: AbortSignal.timeout(1000) })
  check("gate.tick-refused", tickOut.kind === "error" && /\/awaken/.test(tickOut.text ?? ""), "/tick refuses the same way")

}

// Adjudication from the Kimi-K3 plan-vs-code audit: a delegationDepth>0 child
// is refused as a LINEAGE participant (never as "dormant" — that would be a
// lie about its state), and /awaken refuses it too: a child cannot write the
// registry entry the gate would skip forever.
{
  const linChild = { id: "ses_lin_child", session: { id: "ses_lin_child", header: { delegationDepth: 1 } }, followup: () => {} }
  const linScope = createScope(ctx, linChild, {})
  linChild.ctx = linScope.ctx
  const linCmd = await ctx.commands.find(undefined, "spawn").handler({ rawInput: "lin — the lin capability", agent: linChild, commandId: "c_lin", attachments: [], signal: AbortSignal.timeout(1000) })
  check("gate.child-command-refused", linCmd.kind === "error" && /top-level sessions/.test(linCmd.text ?? "") && !/dormant/.test(linCmd.text ?? ""), "child /spawn refuses as lineage participant, not dormant")
  const linAwaken = await ctx.commands.find(undefined, "awaken").handler({ rawInput: "", agent: linChild, commandId: "c_lin2", attachments: [], signal: AbortSignal.timeout(1000) })
  check("awaken.child-refused", linAwaken.kind === "error" && /lineage|top-level/.test(linAwaken.text ?? ""), "child /awaken refused — no self-awaken")
  const linLedger = JSON.parse(fs.readFileSync(path.join(synth, ".helm/agents/hive-sessions.json"), "utf8"))
  check("awaken.child-no-registry", linLedger.coordinators.ses_lin_child === undefined, "child refusal wrote no registry entry")
}

// ── T2: awaken gate on agent/created — deny / skip / lift ────────────────────
// Fakes mirror the real runtime face the gate reads: `session.id` resolves the
// session, `session.header.delegationDepth` discriminates lineage (verified
// against dsh-agent 0.1.6-alpha.2: Agent exposes session; Session.header is
// always present; depth is persisted = parent+1 for children).
{
  const gateAgent = { id: "ses_gate_a", session: { id: "ses_gate_a", header: {} }, followup: () => {} }
  const gateScope = createScope(ctx, gateAgent, {})
  gateAgent.ctx = gateScope.ctx
  ctx.emit("agent/created", { agent: gateAgent, source: "startup" })
  check("gate.deny-hive-absent", ctx.tools.get("hive_dispatch", gateAgent) === undefined && ctx.tools.get("hive_signal", gateAgent) === undefined, "dormant top-level agent: hive tools read as ABSENT (scoped restrict)")
  check("gate.deny-global-intact", ctx.tools.get("hive_dispatch") !== undefined, "the restriction is scoped — global layer untouched")

  const childAgent = { id: "ses_gate_child", session: { id: "ses_gate_child", header: { delegationDepth: 1 } }, followup: () => {} }
  const childScope = createScope(ctx, childAgent, {})
  childAgent.ctx = childScope.ctx
  ctx.emit("agent/created", { agent: childAgent, source: "startup" })
  check("gate.skip-child", ctx.tools.get("hive_dispatch", childAgent) !== undefined, "depth>0 child (dispatch worker / one-shot dreamcatcher): exempt, hive tools present")

  // /awaken lifts the deny on the SAME session id (the handler holds the
  // receiving agent; the disposers were keyed by session for exactly this).
  const awakenCmd = ctx.commands.find(undefined, "awaken")
  check("awaken.registered", awakenCmd !== undefined, "/awaken command registered")
  const awakenFollowups = []
  const awakenAgent = { id: "ses_awaken_1", session: { id: "ses_awaken_1", header: {} }, followup: (m) => { awakenFollowups.push(m) } }
  const awakenScope = createScope(ctx, awakenAgent, {})
  awakenAgent.ctx = awakenScope.ctx
  ctx.emit("agent/created", { agent: awakenAgent, source: "startup" })
  check("gate.awaken-starts-denied", ctx.tools.get("hive_dispatch", awakenAgent) === undefined, "/awaken flow precondition: session starts dormant")

  const out = await awakenCmd.handler({ rawInput: "port the awaken flow to dsh", agent: awakenAgent, commandId: "c_awaken", attachments: [], signal: AbortSignal.timeout(1000) })
  check("awaken.success", out.kind === "success", `/awaken handler succeeded (${out.text?.slice(0, 60)})`)
  const ledger = JSON.parse(fs.readFileSync(path.join(synth, ".helm/agents/hive-sessions.json"), "utf8"))
  check("awaken.registry", ledger.coordinators.ses_awaken_1?.agent === "awaken" || (ledger.coordinators.ses_awaken_1 && ledger.coordinators.ses_awaken_1.lastAwakenInput === "port the awaken flow to dsh"), "registry records the flip with the raw input")
  check("awaken.lifted", ctx.tools.get("hive_dispatch", awakenAgent) !== undefined, "the held restriction was lifted — hive tools present after the flip")
  check("awaken.brief", awakenFollowups.length === 1 && awakenFollowups[0].content[0].text.includes("hive_awaken_spawn") && awakenFollowups[0].content[0].text.includes("dreamcatcher") && awakenFollowups[0].content[0].text.includes("HELM Ecosystem Dossier") && awakenFollowups[0].content[0].text.includes("port the awaken flow to dsh"), "brief carries summon name + mandatory dreamcatcher recall + dossier + raw input")

  // The summoned batch tool: structured persona manifests, invalid entries
  // refused line-by-line, tool retracts after firing.
  const batch = ctx.tools.get("hive_awaken_spawn", awakenAgent)
  check("awaken.batch-scoped", batch !== undefined, "hive_awaken_spawn scoped to the awakening agent")
  if (batch) {
    const result = await batch.execute(
      {
        capabilities: [
          {
            name: "delta",
            description: "the delta capability",
            persona: { enables: "enables delta work", triggers: "when delta work appears", boundaries: "never touches alpha" },
          },
          { name: "Bad Name!", description: "invalid" },
          { name: "zeta", description: "the zeta capability", persona: { enables: "" } },
        ],
      },
      { agent: awakenAgent, signal: AbortSignal.timeout(1000) }
    )
    const text = String(result)
    check("awaken.batch-manifest", text.includes("Spawning delta") && text.includes("✓ manifested"), "batch tool manifests the valid entry")
    check("awaken.batch-refuses", text.includes("✗ refused"), "batch tool reports invalid entries line-by-line")
    check("awaken.batch-retracted", ctx.tools.get("hive_awaken_spawn", awakenAgent) === undefined, "batch tool retracts after the single call")
    const yml = fs.readFileSync(path.join(synth, ".helm/agents/capabilities/delta/agent.cordis.yml"), "utf8")
    check("awaken.persona-sections", yml.includes("## What This Enables") && yml.includes("## Activation Triggers") && yml.includes("## Boundaries"), "persona renders as structured template sections")
    check("awaken.ledger-seeded", fs.readFileSync(path.join(synth, ".helm/agents/capabilities/delta.md"), "utf8").includes("energy: 50"), "persona spawn still seeds the energy ledger at 50")
  }

  // Re-awaken variant: same session again → no registry flip, evolution brief.
  const awakenBefore = JSON.parse(fs.readFileSync(path.join(synth, ".helm/agents/hive-sessions.json"), "utf8")).coordinators.ses_awaken_1.awakenedAt
  const followupsBefore = awakenFollowups.length
  const out2 = await awakenCmd.handler({ rawInput: "analyze gaps again", agent: awakenAgent, commandId: "c_awaken2", attachments: [], signal: AbortSignal.timeout(1000) })
  const ledgerAfter = JSON.parse(fs.readFileSync(path.join(synth, ".helm/agents/hive-sessions.json"), "utf8"))
  check("awaken.reawaken-no-flip", out2.kind === "success" && ledgerAfter.coordinators.ses_awaken_1.awakenedAt === awakenBefore, "re-awaken leaves the registry untouched")
  check("awaken.reawaken-evolve", awakenFollowups.length === followupsBefore + 1 && awakenFollowups.at(-1).content[0].text.includes("hive_evolve"), "re-awaken summons the evolution analysis instead")
}

// ── WI-074: refusal is not consumption — the awaken batch summon's recovery ───
// contract (E1–E4). SNG-020's negative case: a fully-refused first call must
// NOT spend the summon the success-path pin above exercises. Fresh sessions:
// each arc runs on its own summon (a consumed summon is never re-armed).
{
  const summonFresh = async (sid) => {
    const a = { id: sid, session: { id: sid, header: {} }, followup: () => {} }
    const scope = createScope(ctx, a, {})
    a.ctx = scope.ctx
    ctx.emit("agent/created", { agent: a, source: "startup" })
    const out = await ctx.commands.find(undefined, "awaken").handler({ rawInput: `wi-074 recovery arc ${sid}`, agent: a, commandId: `c_wi074_${sid}`, attachments: [], signal: AbortSignal.timeout(2000) })
    check(`wi074.awaken.${sid}`, out.kind === "success", `${sid} flipped for the WI-074 arc`)
    return a
  }

  // (a)+(b) fully-refused first call → ✗ report on a normal result, tool armed.
  const refuseAgent = await summonFresh("ses_wi074_refuse")
  const batchRefuse = ctx.tools.get("hive_awaken_spawn", refuseAgent)
  check("wi074.refusal.summon-armed", batchRefuse !== undefined, "hive_awaken_spawn armed after the flip")
  if (batchRefuse) {
    const refusedText = String(await batchRefuse.execute(
      { capabilities: [{ description: "has a description but no name" }, { name: "missing-desc" }] },
      { agent: refuseAgent, signal: AbortSignal.timeout(2000) }
    ))
    check("wi074.refusal.still-armed", ctx.tools.get("hive_awaken_spawn", refuseAgent) !== undefined, "(a) fully-refused first call does NOT consume — the tool is still registered")
    check("wi074.refusal.report-shape", refusedText.includes("0/2 manifested") && (refusedText.match(/✗ refused/g) ?? []).length === 2, "the ✗ report rides a normal result, one line per refused entry")
    check("wi074.refusal.names-fields", refusedText.includes("`description`") && refusedText.includes("`name`") && refusedText.includes("canonical entry shape is"), "(E3) refusals name entry, missing field, and the canonical shape")
    // (b) W-049: the still-armed line asserts ACTIONABILITY (the corrective
    // move), not bare presence — and E4: nothing is asked of the user.
    check("wi074.refusal.armed-line", /re-call `hive_awaken_spawn` with the corrected payload/.test(refusedText), "(b) the still-armed line names the corrective move: re-call with the corrected payload")
    check("wi074.refusal.consent-fact", /no re-approval is needed/.test(refusedText) && !/ask the user/i.test(refusedText), "(E4) the refusal states consent survives and asks the user for nothing")
    check("wi074.refusal.no-mutation", !fs.existsSync(path.join(synth, ".helm/agents/capabilities/missing-desc")), "refused entries materialized nothing (mutation never ran)")

    // (c) corrected retry manifests under the SAME approval…
    const correctedText = String(await batchRefuse.execute(
      { capabilities: [{ name: "missing-desc", description: "recovered in the corrected retry", persona: { enables: "enables wi074 recovery drills", triggers: "when wi074 recovery drills run" } }] },
      { agent: refuseAgent, signal: AbortSignal.timeout(2000) }
    ))
    check("wi074.refusal.corrected-manifests", correctedText.includes("Spawning missing-desc") && correctedText.includes("✓ manifested"), "(c) the corrected retry manifests (E1 round-trip)")
    // …and (d) consumption retracts — the E5 power bound: one manifestation, no more.
    check("wi074.refusal.retracted-after-consumption", ctx.tools.get("hive_awaken_spawn", refuseAgent) === undefined, "(d) summon retracted once an entry manifested (E2 consumption)")
  }

  // decline-ack: `capabilities: []` is a recorded decline and consumes (E2).
  const declineAgent = await summonFresh("ses_wi074_decline")
  const batchDecline = ctx.tools.get("hive_awaken_spawn", declineAgent)
  const declineText = String(await batchDecline.execute({ capabilities: [] }, { agent: declineAgent, signal: AbortSignal.timeout(2000) }))
  check("wi074.decline.recorded", /decline recorded/i.test(declineText), "the empty-list call reports 'decline recorded'")
  check("wi074.decline.retracts", ctx.tools.get("hive_awaken_spawn", declineAgent) === undefined, "the recorded decline retracts the summon (E2)")

  // absent payload: NOT consumption. Two layers pin the real production
  // semantics (I-058/W-046 stay honored — the schema keeps `required` and the
  // body keeps model-actionable text as the fallback):
  // 1. tool level — the defineTool schema wrapper rejects the missing
  //    `capabilities` BEFORE the body runs (host ToolArgsError), and the
  //    summon demonstrably stays armed through that throw;
  const absentAgent = await summonFresh("ses_wi074_absent")
  let absentThrew = false
  const absentSrc = ctx.tools.get("hive_awaken_spawn", absentAgent)
  let absentError = null
  try {
    await absentSrc.execute({}, { agent: absentAgent, signal: AbortSignal.timeout(2000) })
  } catch (err) {
    absentThrew = true
    absentError = err
  }
  check(
    "wi074.absent.schema-reject-still-armed",
    absentThrew && absentError?.code === "INVALID_ARGS" && ctx.tools.get("hive_awaken_spawn", absentAgent) !== undefined,
    "an absent `capabilities` is host-refused (INVALID_ARGS) and the summon stays armed (throw consumed nothing)"
  )
  // 2. body level — the historical raw throw is CONVERTED into the
  //    refusal-report verdict (defense-in-depth for compositions where the
  //    wrapper does not enforce; WI-074 E2: the actionability line rides a
  //    normal result, never a raw throw).
  const absentBody = ctx.evolution.spawnBatch({})
  check(
    "wi074.absent.body-refusal-shape",
    absentBody.consumed === false && absentBody.text.includes("✗ refused (payload)") && absentBody.text.includes("canonical entry shape is"),
    "spawnBatch({}) returns the refusal-report verdict (consumed: false), not a throw"
  )
  absentError = null
  let absentTypeThrew = false
  try {
    ctx.evolution.spawnBatch({ capabilities: 42 })
  } catch {
    absentTypeThrew = true
  }
  check("wi074.absent.body-does-not-throw", !absentTypeThrew, "a non-array payload is also a refusal verdict at body level (the old throw is gone)")
  const absentOwned = String(await (ctx.tools.get("hive_awaken_spawn", absentAgent)).execute(
    { capabilities: [{ name: "absent-ok", description: "manifested from the refused state" }] },
    { agent: absentAgent, signal: AbortSignal.timeout(2000) }
  ))
  check("wi074.absent.corrected-manifests", absentOwned.includes("✓ manifested") && ctx.tools.get("hive_awaken_spawn", absentAgent) === undefined, "the summon stayed usable: the corrected call manifests and retracts")
}

// ── T2: spawn without persona — pinned byte-identical output ──────────────────
// The no-persona path must keep typing the pre-T2 yml byte for byte (the
// minimal two-line spawn stays valid, D7); persona sections ride ABOVE it.
{
  const epsDir = ctx.evolution.spawn("epsilon", "epsilon capability")
  const yml = fs.readFileSync(path.join(epsDir, "agent.cordis.yml"), "utf8")
  const expected = [
    "# The `epsilon` capability preset — spawned by /spawn.",
    "# Persona + mounted tools are edited here; energy lives in the sibling",
    "# `epsilon.md` ledger that the tick manages.",
    "- id: persona",
    "  name: '@deepseek-ai/dsh-persona'",
    "  config:",
    "    text: |-",
    "      You are the epsilon capability: epsilon capability",
    "",
  ].join("\n")
  check("spawn.nopersona-byte-identity", yml === expected, "no-persona agent.cordis.yml is byte-identical to the pre-T2 output")
}

// T4: /spawn's summoned tool takes the persona — the model authors the method.
{
  const spawnCmdT4 = ctx.commands.find(undefined, "spawn")
  const followupsBeforeT4 = followups.length
  const outT4 = await spawnCmdT4.handler({ rawInput: "theta — the theta capability", agent: fakeAgent, commandId: "c_t4", attachments: [], signal: AbortSignal.timeout(1000) })
  check("t4.summon-ok", outT4.kind === "success" && followups.length === followupsBeforeT4 + 1, "/spawn with persona authoring summons hive_spawn")
  check("t4.wake-teaches-persona", followups.at(-1).content[0].text.includes("Author its persona"), "wake brief tells the model to author the method sections")
  const toolT4 = ctx.tools.get("hive_spawn", fakeAgent)
  if (toolT4) {
    await toolT4.execute(
      { persona: { enables: "enables theta work", triggers: "when theta work appears", protocol: "do theta things carefully" } },
      { agent: fakeAgent, signal: AbortSignal.timeout(1000) }
    )
    const ymlT4 = fs.readFileSync(path.join(synth, ".helm/agents/capabilities/theta/agent.cordis.yml"), "utf8")
    check("t4.persona-rendered", ymlT4.includes("## What This Enables") && ymlT4.includes("## Operating Protocol"), "/spawn persona renders as template sections in the preset")
    check("t4.identityline-first", ymlT4.includes("You are the theta capability: the theta capability"), "identity line still leads the persona block")
  } else {
    check("t4.persona-rendered", false, "hive_spawn not resolvable — cannot execute")
  }
}

// ── WI-074 secondary: /spawn's per-capability summon (analogous refusal path) ─
// Persona-shape refusal → still armed on a normal report; corrected persona
// manifests → retract (SNG-020's negative case for the secondary summon).
{
  const spawnCmdW = ctx.commands.find(undefined, "spawn")
  const followupsIdx = followups.length
  const outSp = await spawnCmdW.handler({ rawInput: "sigma — the sigma capability", agent: fakeAgent, commandId: "c_wi074sp", attachments: [], signal: AbortSignal.timeout(2000) })
  check("wi074.spawn.summon", outSp.kind === "success" && followups.length === followupsIdx + 1, "/spawn summons hive_spawn for the recovery arc")
  check("wi074.spawn.brief", followups.at(-1).content[0].text.includes("A refused call does not consume the summon"), "/spawn brief teaches refusal-not-consumption")
  const spTool = ctx.tools.get("hive_spawn", fakeAgent)
  check("wi074.spawn.armed", spTool !== undefined, "hive_spawn armed for the recovery arc")
  if (spTool) {
    const refusedSp = String(await spTool.execute({ persona: { enables: "enables only — no triggers section" } }, { agent: fakeAgent, signal: AbortSignal.timeout(2000) }))
    check("wi074.spawn.refusal-still-armed", ctx.tools.get("hive_spawn", fakeAgent) !== undefined && refusedSp.includes("✗ refused (payload)"), "an invalid persona shape does NOT consume the /spawn summon")
    check("wi074.spawn.refusal-actionable", /re-call `hive_spawn`/.test(refusedSp), "the still-armed line names the corrective re-call")
    check("wi074.spawn.no-mutation", !fs.existsSync(path.join(synth, ".helm/agents/capabilities/sigma/preset.yml")), "the refused persona materialized nothing")
    const okSp = String(await spTool.execute({ persona: { enables: "enables sigma work", triggers: "when sigma work appears" } }, { agent: fakeAgent, signal: AbortSignal.timeout(2000) }))
    check("wi074.spawn.corrected-manifests", okSp.includes("Capability `sigma` manifested"), "the corrected persona manifests")
    check("wi074.spawn.retracted", ctx.tools.get("hive_spawn", fakeAgent) === undefined, "the summon retracts after the manifest (E5: one manifestation, no more)")
    check("wi074.spawn.preset", fs.existsSync(path.join(synth, ".helm/agents/capabilities/sigma/preset.yml")), "sigma materialized through the mutated tool call only (WI-036/037)")
  }
}

// /awaken with no receiving agent: same refusal contract as the other commands.
{
  const noAgentOut = await ctx.commands.find(undefined, "awaken").handler({ rawInput: "", agent: undefined, commandId: "c_awaken3", attachments: [], signal: AbortSignal.timeout(1000) })
  check("awaken.no-agent", noAgentOut.kind === "error" && /live receiving agent/.test(noAgentOut.text ?? ""), "/awaken without an agent refuses (no registry write)")
}

// ── T6: /status — the shared-composer view command (D8 item 2) ────────────────
// /status is the coordinator's read-only view: requireAwake gate first (D2 —
// status is a coordinator view, a dormant session gets the awaken hint), then
// the summon pattern (turn-scoped hive_status whose run() returns the EXACT
// composeEcosystemSnapshot output /awaken's dossier and the re-awaken analysis
// use — reuse, never a reimplementation).
{
  const statusCmd = ctx.commands.find(undefined, "status")
  const dormantStatusAgent = { id: "ses_dormant_status", followup: () => {} }
  const dormantStatusScope = createScope(ctx, dormantStatusAgent, {})
  dormantStatusAgent.ctx = dormantStatusScope.ctx
  const dormantOut = await statusCmd.handler({ rawInput: "", agent: dormantStatusAgent, commandId: "c_t6_status", attachments: [], signal: AbortSignal.timeout(1000) })
  check("status.dormant-refused", dormantOut.kind === "error" && /\/awaken/.test(dormantOut.text ?? ""), "/status in a dormant session refuses with the awaken hint (D2)")
  check("status.dormant-no-summon", ctx.tools.get("hive_status", dormantStatusAgent) === undefined, "refused /status summons nothing (gate first)")

  const beforeStatus = followups.length
  const out = await statusCmd.handler({ rawInput: "", agent: fakeAgent, commandId: "c_t6_status2", attachments: [], signal: AbortSignal.timeout(1000) })
  check("status.summons", out.kind === "success" && followups.length === beforeStatus + 1, "/status summons hive_status and wakes the model")
  check("status.wake-brief", followups.at(-1).content[0].text.includes("hive_status") && followups.at(-1).content[0].text.includes("relay the crew manifest, the harbor, and the last tick"), "wake brief names the summoned tool + the relay instruction (no invented data)")
  const statusTool = ctx.tools.get("hive_status", fakeAgent)
  check("status.scoped", statusTool !== undefined, "hive_status scoped on the agent, invisible to the global layer")
  check("status.not-global", ctx.tools.get("hive_status") === undefined, "hive_status never touches the global tool layer")
  if (statusTool) {
    const dossier = String(await statusTool.execute({}, { agent: fakeAgent, signal: AbortSignal.timeout(1000) }))
    check(
      "status.dossier",
      dossier.includes("HELM Ecosystem Dossier") &&
        dossier.includes("### Crew Manifest (active capabilities)") &&
        /gamma — energy: \d+/.test(dossier) &&
        dossier.includes("The Harbor (dissolved capabilities)"),
      "hive_status returns the dossier: header + crew-manifest line + the harbor (dissolved beta lists there)"
    )
    // The reuse contract, byte-exact: the summoned tool's output IS the shared
    // composer's output (a status view drifting from /awaken's dossier would
    // be the bug this check exists to catch).
    check("status.dossier-reuse", dossier === composeEcosystemSnapshot(ctx.evolution.snapshotSource()), "tool output === composeEcosystemSnapshot(snapshotSource()) byte-for-byte")
    check("status.retracts", ctx.tools.get("hive_status", fakeAgent) === undefined, "hive_status retracts after firing (turn-scoped, like every summon)")
  }
}

// ── T6: the compaction seam — agent/created with source:"compact" ─────────────
// dsh has no standalone compaction event: a summarized session RE-PUBLISHES
// with source "compact" (SessionStartSource, live 0.1.6-alpha.2). On an
// awakened top-level coordinator (gate decision "doctrine") that registers a
// one-shot scoped hive:post-compaction re-anchor; on deny (dormant) or any
// non-compact source it registers NOTHING extra. The dreamArchive service is
// OPTIONAL (ctx.get, never static inject), so both availability paths are
// asserted here via a mounted fake — the with-pointers path, then the
// dropped-archive fallback a standalone-evolution install would take.
{
  // Six dreams, most recent first — the service caps at 5 (POST_COMPACTION_DREAM_LIMIT).
  const fakeDreams = [
    { dreamId: "DRM-019", intention: "consolidate the /awaken port — gate, doctrine, briefs", artifacts: ["I-048", "W-019"] },
    { dreamId: "DRM-018", intention: "energy tick repair lessons", artifacts: ["I-050"] },
    { dreamId: "DRM-017", intention: "dispatch material transport", artifacts: ["SNG-018"] },
    { dreamId: "DRM-016", intention: "board stitching notes", artifacts: [] },
    { dreamId: "DRM-015", intention: "dual-run findings", artifacts: ["I-041"] },
    { dreamId: "DRM-014", intention: "oldest — beyond the cap, must be dropped", artifacts: ["I-040"] },
  ]
  const dropArchive = ctx.provide("dreamArchive", {
    directory: synth,
    recentPreCompactionDreams: (limit = 5) => fakeDreams.slice(0, limit),
  })
  const ledgerPath = path.join(synth, ".helm/agents/hive-sessions.json")
  const mergeLedger = (sessionId) => {
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8"))
    ledger.coordinators[sessionId] = { agent: "status", awakenedAt: new Date().toISOString(), lastAwakenInput: "" }
    fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2))
  }
  const makeAwakenedAgent = (sessionId) => {
    const a = { id: sessionId, session: { id: sessionId, header: {} }, followup: () => {} }
    const scope = createScope(ctx, a, {})
    a.ctx = scope.ctx
    mergeLedger(sessionId)
    return a
  }

  // 1) awakened + compact → doctrine AND the re-anchor, ordered 55 < 56.
  const compactAgent = makeAwakenedAgent("ses_compact_1")
  ctx.emit("agent/created", { agent: compactAgent, source: "compact" })
  const asmC = await ctx.systemPrompt.assemble({ scope: compactAgent })
  const namesC = asmC.sections.map((s) => s.name)
  const doctrineIdx = namesC.indexOf("hive:doctrine")
  const compactIdx = namesC.indexOf("hive:post-compaction")
  check("compact.section-registered", compactIdx >= 0, `source:"compact" + doctrine decision registers the scoped re-anchor (sections: ${namesC.join(",")})`)
  check("compact.section-after-doctrine", doctrineIdx >= 0 && doctrineIdx < compactIdx, "re-anchor renders after doctrine (55 < 56)")
  const sectionC = asmC.sections.find((s) => s.name === "hive:post-compaction")
  const textC = String(sectionC?.text ?? "")
  check("compact.section-header", textC.includes("== [HELM] context restored after compaction"), "block opens with the re-anchor header")
  check("compact.section-summary", textC.includes("Active capabilities:") && textC.includes("- alpha (energy:"), "block carries the getCapabilitiesSummary energy summary")
  check(
    "compact.section-pointers",
    textC.includes("DRM-019 (pre-compaction, artifacts: I-048, W-019) — consolidate the /awaken port") &&
      textC.includes("(pre-compaction, artifacts: none)"),
    "pointer lines keep the dreamPointerLine shape (artifact list and the 'none' form)"
  )
  check("compact.section-cap", (textC.match(/\(pre-compaction, artifacts:/g) ?? []).length === 5 && textC.includes("DRM-015") && !textC.includes("DRM-014"), `capped at 5 most recent dreams (6 offered)`)
  check("compact.section-reminder", textC.includes('helm_dream_query(ids:"<artifact ids>")') && textC.includes("helm_dream_rank"), "block carries the post-compaction retrieval reminder")
  dropArchive()

  // 2) awakened + compact + archive DROPPED → the honest fallback line, no
  //    pointers (the optional-service degradation the service ships with).
  const compactAgent2 = makeAwakenedAgent("ses_compact_2")
  ctx.emit("agent/created", { agent: compactAgent2, source: "compact" })
  const s2Text = String((await ctx.systemPrompt.assemble({ scope: compactAgent2 })).sections.find((s) => s.name === "hive:post-compaction")?.text ?? "")
  check(
    "compact.fallback-no-archive",
    s2Text.includes("== [HELM] context restored after compaction") &&
      s2Text.includes("dream archive is not mounted") &&
      !s2Text.includes("(pre-compaction, artifacts:"),
    "absent dreamArchive degrades the section to the fallback line, zero pointers"
  )

  // 3) dormant + compact → deny branch → re-anchor (and doctrine) absent; the
  //    dormant explainer is still what renders.
  const dormantCompact = { id: "ses_compact_dormant", session: { id: "ses_compact_dormant", header: {} }, followup: () => {} }
  const dormantCompactScope = createScope(ctx, dormantCompact, {})
  dormantCompact.ctx = dormantCompactScope.ctx
  ctx.emit("agent/created", { agent: dormantCompact, source: "compact" })
  const namesDC = (await ctx.systemPrompt.assemble({ scope: dormantCompact })).sections.map((s) => s.name)
  check("compact.deny-branch-quiet", !namesDC.includes("hive:post-compaction") && !namesDC.includes("hive:doctrine") && namesDC.includes("hive:dormant"), `dormant + compact: no re-anchor, dormant explainer instead (${namesDC.join(",")})`)

  // 4) awakened + resume → the re-anchor is one-shot: it rides ONLY the
  //    compact republication (the next resume publishes "resume"), while
  //    doctrine re-applies from the persisted registry.
  const resumeAgent = makeAwakenedAgent("ses_resume_1")
  ctx.emit("agent/created", { agent: resumeAgent, source: "resume" })
  const namesR = (await ctx.systemPrompt.assemble({ scope: resumeAgent })).sections.map((s) => s.name)
  check("compact.resume-one-shot", namesR.includes("hive:doctrine") && !namesR.includes("hive:post-compaction"), `resume re-applies doctrine but never the compaction re-anchor (${namesR.join(",")})`)
}


// ── B5: the board seam at the awaken full-flip (plan §B5) ────────────────────
// The flip is handler-driven exactly as T2 drives /awaken (W-048). NOTE: with
// B5 live, the EARLIER T2 awaken (ses_awaken_1) already registered a board
// item — the B5 asserts are relative to the pre-block board state.
{
  const { listItems, readItem } = await import("@hive/dsh-board/lib/board-store")
  const { specHash } = await import("@hive/dsh-board/lib/board-store")
  const { autoRegister: boardAutoRegister, demoteItem } = await import("@hive/dsh-board/lib/board-transitions")

  const warnCaptures = []
  const origWarn = ctx.logger.warn?.bind(ctx.logger)
  ctx.logger.warn = (msg, extra) => { warnCaptures.push([String(msg), extra]); return origWarn?.(msg, extra) }

  const cmdB5 = ctx.commands.find(undefined, "awaken")
  const boardBefore = listItems(synth).map((i) => i.id)

  // 1) FULL FLIP registers a session-first item, group_id = session id (D4).
  const mkAgent = (sid) => {
    const a = { id: sid, session: { id: sid, header: {} }, followup: (m) => { (a.__followups ??= []).push(m) } }
    const scope = createScope(ctx, a, {})
    a.ctx = scope.ctx
    ctx.emit("agent/created", { agent: a, source: "startup" })
    return a
  }
  const b5a = mkAgent("ses_b5_a")
  const outB5a = await cmdB5.handler({ rawInput: "B5 board seam probe awaken input", agent: b5a, commandId: "c_b5a", attachments: [], signal: AbortSignal.timeout(2000) })
  check("b5.flip-success", outB5a.kind === "success", `/awaken flip succeeded (${String(outB5a.text).slice(0, 60)}…)`)
  const b5aItem = listItems(synth).find((i) => !boardBefore.includes(i.id))
  check("b5.item-registered", b5aItem !== undefined, `exactly one NEW session-first item appeared (${b5aItem?.id})`)
  const it = b5aItem ? readItem(synth, b5aItem.id) : null
  check("b5.item-fields", !!it && it.owner_session === "ses_b5_a" && it.group_id === "ses_b5_a" && it.status === "in_progress" && it.spec_hash === specHash("") && it.origin === "session-first" && it.title === "B5 board seam probe awaken input", "owner + group_id = session id (D4), in_progress, spec_hash = hash(\"\"), title = raw input")
  const briefA = b5a.__followups?.[0]?.content?.[0]?.text ?? ""
  check("b5.brief-names-wi", !!it && briefA.includes("Board: registered work item WI-") && briefA.includes(it.id), "brief's dossier block names the WI (W-049, model-visible channel W-048)")
  check("b5.brief-no-dangling", !briefA.includes("{{"), "no dangling {{...}} placeholders in the rendered brief")
  check("b5.return-names-wi", !!it && String(outB5a.text).includes("Board: registered work item") && String(outB5a.text).includes(it.id), "the command's returned text carries the same note (the replaced boardNote)")

  // 2) SECOND /awaken → re-awaken branch: no duplicate item. The module-level
  //    noop outcome (the seam's exact call shape) is noop-owned on the SAME item.
  const b5b = mkAgent("ses_b5_a")
  const outB5b = await cmdB5.handler({ rawInput: "", agent: b5b, commandId: "c_b5b", attachments: [], signal: AbortSignal.timeout(2000) })
  check("b5.re-awaken-branch", outB5b.kind === "success" && /already awakened/.test(String(outB5b.text)), "second /awaken takes the re-awaken (analysis) branch")
  const afterSecond = listItems(synth).filter((i) => it && i.id !== it.id)
  const newOnes = afterSecond.filter((i) => !boardBefore.includes(i.id) && i.id !== it.id)
  check("b5.no-duplicate", newOnes.length === 0, `no new item from the re-awaken (${newOnes.map((i) => i.id).join(",") || "none"})`)
  const noop = await boardAutoRegister(synth, "ses_b5_a", "ses_b5_a", "whatever")
  check("b5.noop-owned", noop.action === "noop-owned" && it && noop.item.id === it.id, `autoRegister idempotency: ${noop.action} → ${noop.item.id}`)

  // 3) TOMBSTONED session → skipped-released, no adoption.
  await demoteItem(synth, it.id) // true-demote tombstones ses_b5_a on its item
  const skip = await boardAutoRegister(synth, "ses_b5_a", "ses_b5_a", "whatever")
  check("b5.skipped-released", skip.action === "skipped-released", `tombstoned session: ${skip.action}`)
  check("b5.no-adoption", listItems(synth).every((i) => !(i.status === "in_progress" && i.owner_session === "ses_b5_a")), "no in_progress adoption of the released session")

  // 4) BOARD-FAILURE INJECTION: replace the board DIR with a FILE — the next
  //    flip must still succeed, warn, and carry the non-fatal note (W-049).
  const boardDirPath = path.join(synth, ".helm", "board")
  fs.renameSync(boardDirPath, path.join(synth, ".helm", "board.bak"))
  fs.writeFileSync(boardDirPath, "not a directory — injected failure", "utf8")
  const b5c = mkAgent("ses_b5_err")
  const outB5c = await cmdB5.handler({ rawInput: "B5 failure injection", agent: b5c, commandId: "c_b5c", attachments: [], signal: AbortSignal.timeout(2000) })
  check("b5.fail-flip-still-succeeds", outB5c.kind === "success", "board failure does NOT fail the flip")
  const b5cItem = listItems(synth).find((i) => !boardBefore.includes(i.id) && i.id !== it.id)
  check("b5.fail-no-item", b5cItem === undefined, "the failed seam wrote nothing (fail-quiet on board trouble)")
  check("b5.fail-warn-logged", warnCaptures.some(([m]) => m.includes("[board] awaken auto-register failed")), "warn '[board] awaken auto-register failed' logged")
  const briefC = b5c.__followups?.[0]?.content?.[0]?.text ?? ""
  check(
    "b5.fail-brief-note",
    briefC.includes("Board: auto-register could not run") && (briefC.includes("hive_board_create") || briefC.includes("helm_chart_create")),
    "brief carries the non-fatal note with a next step (W-049; P5 accepts either board-create spelling)"
  )
  check("b5.fail-no-dangling", !briefC.includes("{{"), "failure path still leaves no dangling placeholders")
  fs.rmSync(boardDirPath, { force: true })
  fs.renameSync(path.join(synth, ".helm", "board.bak"), boardDirPath)

  // 5) STUB-GREP NEGATIVE: the old placeholder log must not survive anywhere.
  const srcPath = path.join(HERE, "..", "src", "index.ts") // HERE = this test's dir; the package root is one up
  const srcText = fs.readFileSync(srcPath, "utf8")
  check("b5.stub-gone", !srcText.includes("board auto-register skipped") && srcText.includes("autoRegister"), "the B1 stub line is deleted; the real seam call took slot (4)")

  // ── D1 (TOKEN-ECONOMY): tier routing, spawn side ──────────────────────────
  // Runs LAST by design: it manifests probe capabilities, and every roster-
  // sensitive assertion above must have already read the roster it expected.
  check("d1.empty-table-default", JSON.stringify(ctx.evolution.modelRoutes) === "{}", "modelRoutes defaults collapse to an empty table (absent entries dropped, no phantom routes)")
  const tdir = ctx.evolution.spawn("tier-probe", "D1 tier probe capability", undefined, "mechanical")
  const tYaml = fs.readFileSync(path.join(tdir, "preset.yml"), "utf8")
  check("d1.spawn-tier-line", tYaml.includes("model_tier: mechanical"), "spawn() writes the declared tier into preset.yml")
  const tspec = readPresetModelSpec(path.join(tdir))
  check("d1.spec-roundtrip", tspec.tier === "mechanical" && tspec.pin === undefined, "readPresetModelSpec round-trips the spawn-written tier")
  const noTierSpec = readPresetModelSpec(path.join(synth, ".helm/agents/capabilities"))
  check("d1.spec-missing-file", JSON.stringify(noTierSpec) === "{}", "a preset-dir-less read degrades to {} (inherit)")
  const refusedTier = ctx.evolution.spawnBatch({ capabilities: [{ name: "tier-refused", description: "x", model_tier: "turbo-ultra" }] })
  check(
    "d1.batch-refuses-unknown-tier",
    refusedTier.consumed === false && refusedTier.text.includes("unknown model_tier") && !fs.existsSync(path.join(synth, ".helm/agents/capabilities/tier-refused")),
    "spawnBatch refuses an unknown tier correctably: nothing manifested, summon stays armed"
  )
  const tiered = ctx.evolution.spawnBatch({ capabilities: [{ name: "tier-batched", description: "x", model_tier: "deep" }] })
  check(
    "d1.batch-threads-tier",
    tiered.consumed === true && fs.readFileSync(path.join(synth, ".helm/agents/capabilities/tier-batched/preset.yml"), "utf8").includes("model_tier: deep"),
    "spawnBatch threads the tier through spawn()"
  )
  const untired = ctx.evolution.spawnBatch({ capabilities: [{ name: "tier-absent", description: "x" }] })
  check(
    "d1.batch-omits-tier-line",
    untired.consumed === true && !fs.readFileSync(path.join(synth, ".helm/agents/capabilities/tier-absent/preset.yml"), "utf8").includes("model_tier"),
    "an entry without model_tier writes no tier line (byte-compat with the pre-D1 spawn output)"
  )
}

// ── WI-108: /evolve's mutation-apply path ───────────────────────────────────
// The MUTATE lifecycle op was a no-op on dsh: permissions rode board ledgers,
// the summoned hive_evolve was analysis-only, and approved charter mutations
// never landed. The new arc drives the REAL summon machinery: /evolve now
// summons hive_evolve (roster + energy + the mutation queue, read-only) AND
// hive_evolve_apply (the executor). The executor's gates, in order:
//   refusal verdicts (missing id / missing proposal / unapproved / unknown
//   target / non-canonical persona) write NOTHING and stay armed for the
//   corrected re-call; success integrates the approved text VERBATIM into the
//   persona's agent.cordis.yml, verifies the END-STATE by re-reading the file
//   and the live roster (W-047) BEFORE claiming success, writes the queue
//   record, and consumes the summon; terminal states (already applied,
//   voided) consume as no-ops. Target resolution routes through the roster
//   pairing (PR #68) — never a re-glob.
{
  const evolveCmd108 = ctx.commands.find(undefined, "evolve")
  const summonEvolveApply = async () => {
    const before = followups.length
    const out = await evolveCmd108.handler({ rawInput: "", agent: fakeAgent, commandId: `c_wi108_${before}`, attachments: [], signal: AbortSignal.timeout(2000) })
    if (out.kind !== "success") console.log(`   [wi108 probe] summon said: ${out.kind}: ${out.text}`)
    check(`wi108.summon.${before}`, out.kind === "success" && followups.length === before + 1, "/evolve summons the WI-108 pair and wakes the model")
    const briefText = followups.at(-1).content[0].text
    // P5: the brief may name either spelling of each summon (canonical
    // helm_* names landed in the wake briefs during the naming wave) — the
    // pin stays behavior-first: BOTH summons (analysis + executor) named.
    const namesPair = (cause) =>
      (/hive_evolve(?!_apply)/.test(briefText) || /helm_evolve(?!_apply)/.test(briefText)) &&
      (briefText.includes("hive_evolve_apply") || briefText.includes("helm_evolve_apply"))
    check(`wi108.brief.${before}`, namesPair(briefText), "the wake brief names both summoned tools (analysis + executor)")
    return {
      analysis: ctx.tools.get("hive_evolve", fakeAgent),
      apply: ctx.tools.get("hive_evolve_apply", fakeAgent),
    }
  }
  const gammaYml = path.join(synth, ".helm/agents/capabilities/gamma/agent.cordis.yml")
  const queueFile = path.join(synth, ".helm/agents/hive-mutations.json")
  const TEST_VERBATIM = "gamma charter grows for testing — the executor integrates this text VERBATIM and the roundtrip harness asserts it; (W-047) end-state read-back decides."
  const gammaPayload = {
    id: "gamma-charter-roundtrip",
    target: "gamma",
    proposal: {
      text: TEST_VERBATIM,
      proposed_by: "wi-108-test",
      proposed_at: "2026-10-29",
      evidence: "synthetic harness proposal (test fixtures carry no real evidence)",
    },
    approval: { operator_verbatim: "Yes, evolve", approved_at: "2026-10-29", evidence: "synthetic harness approval" },
  }

  // The empty-queue analysis view.
  {
    const { analysis } = await summonEvolveApply()
    check("wi108.analysis.scoped", analysis !== undefined && ctx.tools.get("hive_evolve_apply", fakeAgent) !== undefined, "both WI-108 tools scoped on the coordinator")
    const view = String(await analysis.execute({}, { agent: fakeAgent, signal: AbortSignal.timeout(2000) }))
    check("wi108.analysis.roster", view.includes("## Crew Manifest (active capabilities)") && view.includes("gamma"), "the analysis still returns the live crew manifest (roster view)")
    check("wi108.analysis.empty-queue", view.includes("## Mutation Queue") && view.includes("no mutation records"), "the empty queue renders an honest state line")
  }

  // The refusal ladder — ONE summon serves every correctable refusal (WI-074:
  // refusals do not consume), then the corrected call manifests. Nothing is
  // written until the final call (asserted by file absence/byte-identity).
  {
    const { apply } = await summonEvolveApply()
    const personaBefore = fs.readFileSync(gammaYml, "utf8")
    const queueBefore = fs.existsSync(queueFile) ? fs.readFileSync(queueFile, "utf8") : null

    const r1 = String(await apply.execute({}, { agent: fakeAgent, signal: AbortSignal.timeout(2000) }))
    check("wi108.refuse.no-args", r1.includes("✗ refused") && r1.includes("`id`"), "missing id refused (nothing to correct without it)")
    check("wi108.refuse.armed-1", ctx.tools.get("hive_evolve_apply", fakeAgent) !== undefined, "the refusal did NOT consume the summon (armed for the corrected re-call)")

    const r2 = String(await apply.execute(
      { id: "neg-no-proposal", target: "gamma", approval: gammaPayload.approval },
      { agent: fakeAgent, signal: AbortSignal.timeout(2000) }
    ))
    check("wi108.refuse.missing-proposal", r2.includes("✗ refused") && r2.includes("missing proposal"), "unknown id + no proposal refused (negative case: missing proposal)")
    check("wi108.refuse.armed-2", ctx.tools.get("hive_evolve_apply", fakeAgent) !== undefined, "missing-proposal refusal stays armed")
    check("wi108.refuse.no-queue-write", fs.existsSync(queueFile) === (queueBefore !== null), "the missing-proposal refusal wrote NO queue record")

    const r3 = String(await apply.execute(
      { id: "neg-unapproved", target: "gamma", proposal: gammaPayload.proposal, approval: {} },
      { agent: fakeAgent, signal: AbortSignal.timeout(2000) }
    ))
    check("wi108.refuse.unapproved", r3.includes("✗ refused") && r3.includes("unapproved"), "refused (unapproved): empty approval object carries no operator sanction")
    check("wi108.refuse.armed-3", ctx.tools.get("hive_evolve_apply", fakeAgent) !== undefined, "unapproved refusal stays armed (the operator could approve next)")
    check("wi108.refuse.no-persona-write", fs.readFileSync(gammaYml, "utf8") === personaBefore, "the unapproved refusal wrote NO persona change")

    const r4 = String(await apply.execute(
      { id: "neg-unknown-target", target: "nonexistent-cap", proposal: gammaPayload.proposal, approval: gammaPayload.approval },
      { agent: fakeAgent, signal: AbortSignal.timeout(2000) }
    ))
    check("wi108.refuse.unknown-target", r4.includes("✗ refused") && r4.includes("nonexistent-cap") && r4.includes("live roster"), "unknown target refused — lookup rode the roster pairing (PR #68), not a re-glob")

    // Corrected call: the full payload applies, verifies, records, retracts.
    const ok = String(await apply.execute(gammaPayload, { agent: fakeAgent, signal: AbortSignal.timeout(2000) }))
    check("wi108.apply.ok", ok.includes(`charter mutation "gamma-charter-roundtrip" applied to "gamma"`) && ok.includes("Yes, evolve"), "the corrected call applies the mutation under the carried operator approval")
    const gammaAfter = fs.readFileSync(gammaYml, "utf8")
    check("wi108.apply.verbatim-landing", gammaAfter.includes("### gamma-charter-roundtrip — operator-approved 2026-10-29") && gammaAfter.includes(TEST_VERBATIM), "the persona carries the dated marker + the VERBATIM approved text (read back from disk, not from the call)")
    check("wi108.apply.ooo-identity-preserved", gammaAfter.startsWith("# The `gamma` capability preset — spawned by /spawn.") && gammaAfter.includes("- id: persona") && gammaAfter.includes("You are the gamma capability"), "the existing persona block is preserved — the mutation ONLY appends (never rewrites sections)")
    const queueAfter = JSON.parse(fs.readFileSync(queueFile, "utf8"))
    const gammaRec = queueAfter.mutations.find((m) => m.id === "gamma-charter-roundtrip")
    check("wi108.apply.record", gammaRec?.status === "applied" && gammaRec?.approval?.operator_verbatim === "Yes, evolve" && gammaRec?.text === TEST_VERBATIM, "the queue record is applied, carries the verbatim text + the operator approval words")
    check("wi108.apply.record-verification", gammaRec?.applied?.verification.includes("verbatim") && Array.isArray(gammaRec?.applied?.files) && gammaRec?.applied?.files.length === 2, "the record pins the W-047 verification + the written files")
    check("wi108.apply.roster-single", ctx.evolution.listCapabilities().filter((c) => c.name === "gamma").length === 1, "post-mutation the dir+ledger pair still lists exactly once (PR #68 integrity)")
    check("wi108.apply.retracted", ctx.tools.get("hive_evolve_apply", fakeAgent) === undefined, "success consumed the summon (retracted)")
    check("wi108.apply.history-lineage", gammaRec?.history?.length >= 3 && gammaRec.history.some((h) => h.to === "approved") && gammaRec.history.some((h) => h.to === "applied"), "the record's history carries the proposed→approved→applied lineage")
  }

  // Second summon: terminal no-op + the verbatim-mismatch guard.
  {
    const personaBefore = fs.readFileSync(gammaYml, "utf8")
    const queueBefore = fs.readFileSync(queueFile, "utf8")
    const { apply } = await summonEvolveApply()

    const noOp = String(await apply.execute(
      { id: "gamma-charter-roundtrip", target: "gamma", approval: gammaPayload.approval },
      { agent: fakeAgent, signal: AbortSignal.timeout(2000) }
    ))
    check("wi108.reapply.no-op", noOp.includes("already applied") && noOp.includes("Nothing further to do"), "re-apply is a terminal no-op (the identity test of the status gate)")
    check("wi108.reapply.no-writes", fs.readFileSync(gammaYml, "utf8") === personaBefore && fs.readFileSync(queueFile, "utf8") === queueBefore, "the no-op wrote nothing (persona and queue byte-identical)")

    const mismatch = ctx.evolution.evolveApply({
      id: "gamma-charter-roundtrip",
      target: "gamma",
      proposal: { text: "DIFFERENT WORDS — a coordinator trying to substitute the operator-approved text" },
      approval: gammaPayload.approval,
    })
    check("wi108.mismatch.refused", mismatch.consumed === false && mismatch.text.includes("does not match") && mismatch.text.includes("never approximated"), "a carried text that differs from the queue record's verbatim text is refused (operator words are never substituted)")
    check("wi108.mismatch.no-writes", fs.readFileSync(gammaYml, "utf8") === personaBefore && fs.readFileSync(queueFile, "utf8") === queueBefore, "the mismatch refusal wrote nothing")
  }

  // Non-canonical persona (hand-shaped agent.cordis.yml without the spawn-
  // rendered block): refused BEFORE any write, at body level.
  {
    fs.mkdirSync(path.join(synth, ".helm/agents/capabilities/wonky"), { recursive: true })
    fs.writeFileSync(path.join(synth, ".helm/agents/capabilities/wonky/preset.yml"), "name: wonky\ndescription: the wonky capability\norder: 10\nmodel_tier: standard\n")
    fs.writeFileSync(path.join(synth, ".helm/agents/capabilities/wonky/agent.cordis.yml"), "not: a canonical persona block\npersona: prose\n")
    const queueBefore = fs.readFileSync(queueFile, "utf8")
    const wonky = ctx.evolution.evolveApply({
      id: "wonky-charter",
      target: "wonky",
      proposal: { text: "wonky grows", proposed_by: "wi-108-test", proposed_at: "2026-10-29" },
      approval: gammaPayload.approval,
    })
    check("wi108.wonky.refused", wonky.consumed === false && wonky.text.includes("canonical persona text block"), "a non-spawn-rendered persona refuses with the canonical-shape hint (no guessing)")
    check("wi108.wonky.no-queue-write", fs.readFileSync(queueFile, "utf8") === queueBefore, "the non-canonical refusal wrote no queue record")
  }

  // The queue view once records exist: full verbatim text + statuses surface.
  {
    const { analysis } = await summonEvolveApply()
    const view = String(await analysis.execute({}, { agent: fakeAgent, signal: AbortSignal.timeout(2000) }))
    check("wi108.queue-view.lists", view.includes("gamma-charter-roundtrip → gamma [applied]") && view.includes('operator "Yes, evolve"'), "the queue view lists records with target + status + the approval words")
    check("wi108.queue-view.verbatim", view.includes(TEST_VERBATIM), "the queue view carries the FULL verbatim text (the coordinator relays it, never re-authors it)")
  }
}

// ── WI-122 — hats + child lifecycle at the REAL tool seam ───────────────────
// Boots the real @hive/dsh-hivemind service (the wearer-notification mailbox)
// and drives the hat/crew tools through the real tool registry with synthetic
// caller agents. The two spec acceptance scenes:
//   - two bosuns wear one hat; the closer's write NOTIFYs the wearer and the
//     wearer's stale-base handover write is refused until re-read + merge;
//   - a hat authored mid-flight is discoverable by an already-running bosun
//     via the self-serve list, with no respawn.
{
  const HivemindMod = require("@hive/dsh-hivemind")
  const Hivemind = HivemindMod.default ?? HivemindMod.Hivemind
  ctx.plugin(Hivemind, { directory: synth })
  await new Promise((r) => setTimeout(r, 50))

  const exec = { signal: AbortSignal.timeout(2000) }
  const childAgent = (mail, session) => ({ id: mail, session: { id: session } })
  const bosunA = childAgent("mail-A", "child-A-session")
  const bosunB = childAgent("mail-B", "child-B-session")
  const call = async (name, agent, args = {}) => {
    const tool = ctx.tools.get(name)
    assert.ok(tool, `${name} must be registered`)
    return tool.execute(args, { ...exec, agent })
  }

  // Empty wardrobe first.
  const emptyList = await call("hive_hat_list", bosunA)
  check("wi122.wardrobe-empty", /wardrobe is empty/.test(String(emptyList)), "hive_hat_list on an empty wardrobe is a composition hint, not an error")

  // Bosun A authors the jarvis hat (first engagement → expectedRevision 0).
  const created = await call("hive_hat_write", bosunA, {
    hat: "jarvis",
    expectedRevision: 0,
    title: "jarvis — smart-home brain",
    body: "# jarvis\n\n- never automate off light.garderob\n",
    note: "first engagement",
  })
  check("wi122.create", /revision 1/.test(String(created)), `hat created through the tool (rev 1): ${String(created).slice(0, 80)}`)

  // Registry rows exactly as a dispatch stamps them (registerChild is the
  // hive_dispatch write path) — the worn set needs a ledger row to don onto.
  const parent = childAgent("helmsman", "helmsman")
  const stranger = childAgent("stranger", "stranger-session")
  ctx.evolution.registerDispatchChildLedger({ childId: "child-A-session", address: "capability/jarvis-ops", label: "capability/jarvis-ops · WI-122 · hats:jarvis", parentSessionId: "helmsman", shape: "resident", wi: "WI-122" })
  ctx.evolution.registerDispatchChildLedger({ childId: "child-B-session", address: "capability/jarvis-ops", label: "capability/jarvis-ops · WI-122 · hats:jarvis", parentSessionId: "helmsman", shape: "resident", wi: "WI-122" })

  // Both bosuns don the hat (self-serve, inside their own sessions).
  const donA = await call("hive_hat_don", bosunA, { hat: "jarvis" })
  const donB = await call("hive_hat_don", bosunB, { hat: "jarvis" })
  check("wi122.don-a", /donned \(self\) at revision 1/.test(String(donA)), "self-don records the worn set + read pointer")
  check("wi122.don-b", /donned \(self\) at revision 1/.test(String(donB)), "the second wearer self-serves the same don path")

  // Bosun B completes first: CAS write 1→2. A (wearing it at rev 1) must be
  // notified through the hivemind mailbox.
  const bWrite = await call("hive_hat_write", bosunB, {
    hat: "jarvis",
    expectedRevision: 1,
    body: "# jarvis\n\n- never automate off light.garderob\n- mqtt broker moved (checked 2026-12-05)\n",
    note: "handover delta: mqtt",
  })
  check("wi122.b-write", /revision 2/.test(String(bWrite)), `B's write lands at rev 2: ${String(bWrite).slice(0, 80)}`)
  const aInbox = path.join(synth, ".helm/hivemind/inbox/mail-A")
  const notices = fs.existsSync(aInbox) ? fs.readdirSync(aInbox).filter((f) => f.endsWith(".json")) : []
  check("wi122.notice-delivered", notices.length === 1, `exactly one mailbox notice for the wearer (got ${notices.length})`)
  if (notices.length === 1) {
    const notice = JSON.parse(fs.readFileSync(path.join(aInbox, notices[0]), "utf8"))
    check("wi122.notice-content", notice.content.includes('hat "jarvis" revision 1→2') && /re-read/.test(notice.content) && /expectedRevision 2/.test(notice.content), "the notice names hat, both revisions, re-read + the fresh expectedRevision")
    check("wi122.notice-sender", notice.sender === "mail-B" && notice.recipient === "mail-A", "sender = the writer, recipient = the wearer's mailbox identity")
  }
  const bInbox = path.join(synth, ".helm/hivemind/inbox/mail-B")
  const selfNotices = fs.existsSync(bInbox) ? fs.readdirSync(bInbox).length : 0
  check("wi122.no-self-notice", selfNotices === 0, "the writer does not notify itself")

  // Bosun A's handover write is STILL based on rev 1 → refused by the tool.
  const aStale = await call("hive_hat_write", bosunA, {
    hat: "jarvis",
    expectedRevision: 1,
    body: "# jarvis\n\nA's body\n",
    note: "handover delta: alarm",
  })
  check("wi122.stale-refused", /stale base/.test(String(aStale)) && /revision 2/.test(String(aStale)), `the tool refuses the stale base and names the current revision: ${String(aStale).slice(0, 90)}`)
  const hatAfterStale = fs.readFileSync(path.join(synth, ".helm/hats/jarvis.md"), "utf8")
  check("wi122.stale-wrote-nothing", /^revision: 2$/m.test(hatAfterStale), "the refusal left the hat at rev 2 (a markdown dossier, not a JSON blob)")

  // Re-read (carries the revision), merge against the fresh text, write again.
  const reread = await call("hive_hat_read", bosunA, { hat: "jarvis" })
  check("wi122.read-carries-revision", /revision: 2/.test(String(reread)) && /expectedRevision: 2/.test(String(reread)), "the read must return the revision alongside the text")
  const aMerged = await call("hive_hat_write", bosunA, {
    hat: "jarvis",
    expectedRevision: 2,
    body: "# jarvis\n\n- never automate off light.garderob\n- mqtt broker moved (checked 2026-12-05)\n- sector alarm integration added\n",
    note: "handover delta: alarm (merged against rev 2)",
  })
  check("wi122.merged-write", /revision 3/.test(String(aMerged)), "the merged write lands at rev 3")
  const finalHat = fs.readFileSync(path.join(synth, ".helm/hats/jarvis.md"), "utf8")
  check("wi122.no-update-lost", finalHat.includes("mqtt broker moved") && finalHat.includes("sector alarm integration added"), "no update lost in either direction — both deltas in the dossier")

  // ── New-hat acceptance: a hat authored mid-flight is discoverable ─────────
  const flutter = await call("hive_hat_write", bosunB, {
    hat: "flutter",
    expectedRevision: 0,
    title: "flutter — build discipline",
    body: "# flutter\n\n- branch the working SDK\n",
    note: "authored at handover",
  })
  check("wi122.new-hat-authored", /revision 1/.test(String(flutter)), "the second hat authors cleanly")
  const wardrobe = await call("hive_hat_list", bosunA)
  check("wi122.discovery-live", wardrobe.includes("flutter") && wardrobe.includes("jarvis"), "the running bosun's list reflects the new hat immediately (no respawn)")

  // ── Roster lifecycle at the tool seam ─────────────────────────────────────
  // (registry rows were stamped before the don scene)
  const archived = await call("hive_crew_archive", parent, { child: "child-B-session", reason: "task part done" })
  check("wi122.archive-ok", /bound to WI-122/.test(String(archived)) && /worn hats: jarvis@/.test(String(archived)), `archive keeps the WI + worn-hat linkage in the receipt: ${String(archived).slice(0, 90)}`)
  check("wi122.archive-audit", fs.existsSync(path.join(synth, ".helm/agents/hive-children-audit.jsonl")), "the archive appended to the audit trail")
  const strangerArchive = await call("hive_crew_archive", stranger, { child: "child-A-session" })
  check("wi122.archive-owner-gated", /only the dispatching session/.test(String(strangerArchive)), "a non-dispatcher cannot archive someone else's child")
  const restored = await call("hive_crew_restore", parent, { child: "child-B-session", reason: "reopened" })
  check("wi122.restore-ok", /Restored/.test(String(restored)), "restore returns the child to the active roster")
  const hatDonFreshLedger = await call("hive_hat_don", bosunA, { hat: "flutter" })
  check("wi122.don-after-new-hat", /donned \(self\) at revision 1/.test(String(hatDonFreshLedger)), "the running bosun dons the newly discovered hat — same session, no respawn")

  // The ledger integrity: worn set + archive state as the checklist reads them.
  const ledger = JSON.parse(fs.readFileSync(path.join(synth, ".helm/agents/hive-children.json"), "utf8"))
  const aRec = ledger.children["child-A-session"]
  check("wi122.ledger-worn-set", aRec.hats.map((h) => h.hat).join(",") === "jarvis,flutter", `the worn set accumulated dispatch + mid-task dons: ${JSON.stringify(aRec.hats.map((h) => h.hat))}`)
}

fs.rmSync(synth, { recursive: true, force: true })
const failed = results.filter((r) => !r.ok)
console.log(`\n=== ${results.length - failed.length}/${results.length} passed ===`)
process.exit(failed.length ? 1 : 0)
