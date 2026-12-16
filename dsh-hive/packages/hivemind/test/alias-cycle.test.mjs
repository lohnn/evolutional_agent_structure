// P2 dual-name alias cycle (helm-rebrand-design.md §2.5/§3): the 4 hive_*
// comms tools also register their canonical helm_comms_* twins on the SAME
// definitions. Real Hivemind service over a synthetic workspace:
//   1. presence — all 4 helm_comms_* aliases resolve; old names untouched,
//   2. schema-identity — alias.parameters deep-equals the twin's, the alias
//      reuses the SAME execute/output.render function objects (no behavior
//      fork); the P5 descriptions put the canonical note on the twin and
//      a legacy compat-alias note on the old name (canonical is primary),
//   3. behavior — a helm_comms_signal alias call lands the same durable
//      message file the old name writes (durability FIRST, unchanged).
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

const PAIRS = [
  ["hive_signal", "helm_comms_signal"],
  ["hive_listen", "helm_comms_listen"],
  ["hive_sent", "helm_comms_sent"],
  ["hive_retire", "helm_comms_retire"],
]

const WS = fs.mkdtempSync(path.join(os.tmpdir(), "p2-alias-comms-"))
fs.mkdirSync(path.join(WS, ".helm/agents"), { recursive: true })

const ctx = new Context()
new SP(ctx, { includeHarnessIdentity: true, includeRuntimeContext: false, persona: "gate" })
new Tools(ctx, {})
const Hivemind = (await import("@hive/dsh-hivemind")).default
ctx.plugin(Hivemind, { directory: WS })
await new Promise((r) => setTimeout(r, 80))

test("alias presence: all 4 helm_comms_* twins resolve alongside their hive_* names", () => {
  for (const [legacy, alias] of PAIRS) {
    assert.ok(ctx.tools.get(legacy), `${legacy} still registered (old names untouched)`)
    assert.ok(ctx.tools.get(alias), `${alias} registered`)
  }
})

test("alias schema-identity: same parameters, same execute/output.render references, same output schema", () => {
  for (const [legacy, alias] of PAIRS) {
    const a = ctx.tools.get(legacy)
    const b = ctx.tools.get(alias)
    assert.ok(a && b, `${legacy}/${alias} both resolve`)
    assert.deepEqual(b.parameters, a.parameters, `${alias}: compiled parameter schema identical`)
    assert.equal(b.execute, a.execute, `${alias}: the SAME execute closure (no behavior fork)`)
    assert.equal(b.output.render, a.output.render, `${alias}: the SAME output renderer`)
    assert.deepEqual(b.output.schema, a.output.schema, `${alias}: output schema identical`)
  }
})

test("p5 notes: canonical primary — alias note names the legacy twin, legacy note names the canonical twin", () => {
  for (const [legacy, alias] of PAIRS) {
    const a = ctx.tools.get(legacy)
    const b = ctx.tools.get(alias)
    assert.ok(a && b, `${legacy}/${alias} both resolve`)
    assert.ok(a.description.includes(`Legacy compat alias of "${alias}"`), `${legacy}: the legacy note names the canonical twin`)
    assert.ok(a.description.includes("canonical HELM name is primary"), `${legacy}: the legacy note states canonical primary`)
    assert.ok(a.description.includes("P5 alias retirement"), `${legacy}: the legacy note carries the retirement path`)
    assert.ok(b.description.includes(`Canonical HELM name for the legacy "${legacy}" spelling`), `${alias}: the canonical note names the legacy twin`)
    assert.ok(b.description.includes("P5 alias retirement"), `${alias}: the canonical note carries the retirement path`)
  }
})

test("alias behavior spot check: helm_comms_signal writes the same durable message file", async () => {
  const alias = ctx.tools.get("helm_comms_signal")
  const execStub = {
    signal: AbortSignal.timeout(5000),
    agent: { id: "caller-cap", session: { id: "ses_alias_comms" } },
  }
  const out = await alias.execute({ recipient: "some-capability", type: "info", content: "alias-cycle probe" }, execStub)
  assert.match(String(out), /Message sent to `some-capability`/)
  assert.match(String(out), /File: .+\.json/)
  const files = fs.readdirSync(path.join(WS, ".helm/hivemind/inbox/some-capability"))
  assert.equal(files.length, 1, "exactly one durable file for the alias call")
  const legacySent = ctx.tools.get("hive_sent")
  const sentView = await legacySent.execute({}, { signal: AbortSignal.timeout(5000), agent: { id: "caller-cap", session: { id: "ses_alias_comms" } } })
  assert.ok(String(sentView).includes("some-capability"), "the legacy sent view reads what the alias sent (same mailbox)")
})

// NB: no trailing rmSync — module top level runs before node:test executes the
// registered tests; the mkdtemp dir is throwaway either way.
// P5: the naming telemetry — a harness exec WITHOUT a name keys the record by
// the def's registered spelling; an explicit exec.name (the alias) keys by that
// spelling instead (invoked-spelling honesty, WI-074-style).
test("p5 telemetry: one kind:tool ledger line per invocation, keyed by the INVOKED spelling", async () => {
  const ledger = path.join(WS, ".helm", "hive-usage.jsonl")
  await ctx.tools.get("hive_signal").execute(
    { recipient: "some-capability", type: "info", content: "p5 telemetry probe (legacy spelling)" },
    { signal: AbortSignal.timeout(5000) },
  )
  await ctx.tools.get("helm_comms_signal").execute(
    { recipient: "some-capability", type: "info", content: "p5 telemetry probe (canonical spelling)" },
    { signal: AbortSignal.timeout(5000), name: "helm_comms_signal" },
  )
  const lines = fs.readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  const toolLines = lines.filter((r) => r.kind === "tool")
  assert.ok(toolLines.length >= 2, `two telemetry lines after two calls (got ${toolLines.length})`)
  const tools = toolLines.map((r) => r.tool)
  assert.ok(tools.includes("hive_signal"), `legacy call logged under its own spelling: ${tools.join(", ")}`)
  assert.ok(tools.includes("helm_comms_signal"), `alias call logged under helm_comms_signal (exec.name honesty): ${tools.join(", ")}`)
  for (const r of toolLines) assert.ok(r.ts, "telemetry lines carry ts")
})
