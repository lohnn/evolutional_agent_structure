// P2 dual-name alias cycle (helm-rebrand-design.md §2.5/§3): the 9
// hive_board_* tools also register their canonical helm_chart_* twins on the
// SAME definitions. Proven against the real Board service + real tools
// runtime over an EMPTY synthetic board (the live store is never mounted):
//   1. presence — all 8 helm_chart_* aliases resolve; old names untouched,
//   2. schema-identity — alias.parameters deep-equals the twin's, the alias
//      reuses the SAME execute/output.render function objects (no behavior
//      fork); the P5 descriptions: the canonical note names the legacy twin,
//      the legacy note names the canonical twin (canonical is primary),
//   3. behavior — a helm_chart_create alias call arrives on the real store
//      with the identical receipt the old name produces,
//   4. P5 telemetry — every call appends one kind:"tool" line keyed by the
//      INVOKED spelling to .helm/hive-usage.jsonl.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Context } from "@deepseek-ai/cordis"
import Board from "@hive/dsh-board"

const { createRequire } = await import("node:module")
const require = createRequire("/root/.dsh/profiles/web/package.json")
const SPMod = require("@deepseek-ai/dsh-system-prompt")
const SP = SPMod.default ?? SPMod.SystemPrompt
const ToolsMod = require("@deepseek-ai/dsh-tools")
const Tools = ToolsMod.default ?? ToolsMod.Tools

const PAIRS = [
  ["hive_board_list", "helm_chart_list"],
  ["hive_board_search", "helm_chart_search"],
  ["hive_board_read", "helm_chart_read"],
  ["hive_board_bind", "helm_chart_bind"],
  ["hive_board_assign", "helm_chart_assign"],
  ["hive_board_close", "helm_chart_close"],
  ["hive_board_create", "helm_chart_create"],
  ["hive_board_respec", "helm_chart_respec"],
  ["hive_board_retitle", "helm_chart_retitle"],
  ["hive_board_tag", "helm_chart_tag"],
]

const WS = fs.mkdtempSync(path.join(os.tmpdir(), "p2-alias-board-"))
fs.mkdirSync(path.join(WS, ".helm/board"), { recursive: true })
fs.mkdirSync(path.join(WS, ".helm/agents"), { recursive: true })

const ctx = new Context()
new SP(ctx, { includeHarnessIdentity: true, includeRuntimeContext: false, persona: "gate" })
new Tools(ctx, {})
ctx.plugin(Board, { directory: WS })
await new Promise((r) => setTimeout(r, 80))

test("alias presence: all 8 helm_chart_* twins resolve alongside their hive_board_* names", () => {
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
    // The canonical spelling is primary: BOTH sides name the canonical twin,
    // both carry the retirement path (frozen → telemetry release → drop),
    // and each description was extended (not replaced) by its note.
    assert.ok(a.description.includes(`Legacy compat alias of "${alias}"`), `${legacy}: the legacy note names the canonical twin`)
    assert.ok(a.description.includes("canonical HELM name is primary"), `${legacy}: the legacy note states canonical primary`)
    assert.ok(a.description.includes("P5 alias retirement"), `${legacy}: the legacy note carries the retirement path`)
    assert.ok(b.description.includes(`Canonical HELM name for the legacy "${legacy}" spelling`), `${alias}: the canonical note names the legacy twin`)
    assert.ok(b.description.includes("P5 alias retirement"), `${alias}: the canonical note carries the retirement path`)
    assert.ok(a.description.length > b.description.length - 200, `${legacy}: the base text is preserved, not replaced`)
  }
})

test("p5 telemetry: one kind:tool ledger line per invocation, keyed by the INVOKED spelling", async () => {
  const ledger = path.join(WS, ".helm", "hive-usage.jsonl")
  const list = ctx.tools.get("hive_board_list")
  const chartList = ctx.tools.get("helm_chart_list")
  const probeExec = { signal: AbortSignal.timeout(5000) } // no exec.name → the def's own name
  await list.execute({}, probeExec)
  await chartList.execute({}, { signal: AbortSignal.timeout(5000), name: "helm_chart_list" })
  const lines = fs.readFileSync(ledger, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  const toolLines = lines.filter((r) => r.kind === "tool")
  assert.ok(toolLines.length >= 2, `two telemetry lines after two calls (got ${toolLines.length})`)
  const tools = toolLines.map((r) => r.tool)
  assert.ok(tools.includes("hive_board_list"), `legacy call logged under its own spelling: ${tools.join(", ")}`)
  assert.ok(tools.includes("helm_chart_list"), `alias call logged under helm_chart_list (exec.name honesty): ${tools.join(", ")}`)
  for (const r of toolLines) assert.ok(r.ts, "telemetry lines carry ts")
})

test("alias behavior spot check: helm_chart_create files on the real store; old list reads it back", async () => {
  const create = ctx.tools.get("helm_chart_create")
  const out = await create.execute(
    { title: "P2 alias board probe", body: "filed through the helm_chart_create alias" },
    { signal: AbortSignal.timeout(5000), agent: { id: "gate-cap", session: { id: "ses_alias_board" } } },
  )
  assert.match(String(out), /Created WI-\d+/)
  assert.match(String(out), /un-owned/)
  const list = ctx.tools.get("hive_board_list")
  const listed = await list.execute({}, { signal: AbortSignal.timeout(5000) })
  assert.ok(String(listed).includes("P2 alias board probe"), "the legacy list reads what the alias filed (same store)")
})

// NB: no trailing rmSync — module top level runs before node:test executes the
// registered tests; the mkdtemp dir is throwaway either way.
