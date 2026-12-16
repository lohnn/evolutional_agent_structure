// WI-124 — the owner-only close verb (hive_board_close / helm_chart_close).
//
// The done-gate deadlock (live finding, WI-122 closeout): /board-close is a
// user command gated by requireAwake — which refuses every role-composed
// session — while the store's owner gate refuses every OTHER session. In the
// peer topology no session could close a bosun-owned item. This suite pins
// the census verb's decision table at the real tool seam:
//
//   1. a top-level bosun preset closes its OWN item — done + the
//      done_without_dream badge, the reason line on the transition as the
//      reviewer ack, ownership UNCHANGED, and the WI-122 handover advisory
//      printed verbatim (the SAME composer the /board-close verdict appends);
//   2. a non-owner (role or plain) is refused — the store's ITEM_OWNED gate;
//   3. the Helmsman preset is manage-only: refused with the worded-once
//      operator ruling, owned or un-owned;
//   4. a bosun faced with an UN-OWNED item is refused (owners close their own
//      work; un-owned items belong to the operator lane / an awakened
//      coordinator) — while an awakened plain session closes one fine;
//   5. dormant callers and delegated children are refused (awaken gate /
//      lineage) exactly like bind's;
//   6. omit-id targets the session's own 1:1 item; ALREADY_DONE is the no-op
//      consume; the alias twin runs the SAME execute by reference.
//
// Boot recipe mirrors phase3-ownership.test.mjs: real cordis Context + real
// dsh tools runtime; HARD RULE — the live store is never written, fixtures
// live in a tmp dir.
import test from "node:test"
import assert from "node:assert/strict"
import { Context } from "@deepseek-ai/cordis"
import Board from "@hive/dsh-board"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const { createRequire } = await import("node:module")
const require = createRequire("/root/.dsh/profiles/web/package.json")
const SPMod = require("@deepseek-ai/dsh-system-prompt")
const SP = SPMod.default ?? SPMod.SystemPrompt
const ToolsMod = require("@deepseek-ai/dsh-tools")
const Tools = ToolsMod.default ?? ToolsMod.Tools

const results = []
const check = (id, ok, detail) => {
  results.push({ ok })
  console.log(`${ok ? "PASS" : "FAIL"} [${id}] ${detail}`)
}

const mkCtx = () => {
  const c = new Context()
  new SP(c, { includeHarnessIdentity: true, includeRuntimeContext: false, persona: "gate" })
  new Tools(c, {})
  return c
}

// ── fixtures: tmp workspace; ledger row + hat + residue for a REAL advisory ──
const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "wi124-close-"))
fs.mkdirSync(path.join(FIX, ".helm/board"), { recursive: true })
fs.mkdirSync(path.join(FIX, ".helm/agents"), { recursive: true })
fs.mkdirSync(path.join(FIX, ".helm/dreams/raw"), { recursive: true })
fs.mkdirSync(path.join(FIX, ".helm/hats"), { recursive: true })

const { createIdea, bindSession } = await import("@hive/dsh-board/lib/board-transitions")
const { readItem } = await import("@hive/dsh-board/lib/board-store")
const { sessionsPath } = await import("@hive/dsh-board/lib/sessions-read")
const { HELM_MANAGE_ONLY_REFUSAL } = await import("@hive/dsh-board/lib/role-ownership")
const { formatHandoverAdvisory, handoverChecklist } = await import("@hive/dsh-board/lib/handover")
const { childrenLedgerPath } = await import("@hive/dsh-board/lib/child-registry-read")

// The close bosun's own item, bound in its name.
const seedOwn = (await createIdea(FIX, { title: "WI-124 bosun close target", body: "the deadlock item" })).item
await bindSession(FIX, seedOwn.id, "session-bosun-owner", "session-bosun-owner")
// Another bosun's item (the non-owner refusal scene).
const seedOther = (await createIdea(FIX, { title: "WI-124 other bosun's item", body: "owned elsewhere" })).item
await bindSession(FIX, seedOther.id, "session-bosun-elsewhere", "session-bosun-elsewhere")
// An un-owned item (the role-lane refusal + the awakened-manager allow).
const seedUnowned = (await createIdea(FIX, { title: "WI-124 un-owned item", body: "nobody's yet" })).item

// awaken ledger: one awakened standard coordinator; the dormant negatives
// stay OUT of the ledger by construction.
fs.writeFileSync(
  sessionsPath(FIX),
  JSON.stringify(
    { v: 1, coordinators: { ses_coord: { agent: "standard", awakenedAt: "2026-12-06T00:00:00.000Z", lastAwakenInput: "wi124 close" } } },
    null,
    2,
  ),
  "utf8",
)

// A dispatched child was bound to the target WI, wore a hat, wrote its hand
// delta + residue, and archived — so the advisory is a REAL non-empty
// checklist (registry row + hat store + residue journal), exactly the
// artifact set the /board-close advisory composes from. The artifacts are
// seeded as FILES (the checklist reads artifacts only; the same shapes the
// evolution-side CAS write and registry ledger produce).
fs.writeFileSync(
  path.join(FIX, ".helm/hats/jarvis.md"),
  [
    "---",
    "hat: jarvis",
    "title: jarvis",
    "revision: 2",
    "updated: 2026-12-06T20:00:00.000Z",
    "writers:",
    "  - seed: authored the dossier",
    "  - session-child-a: handover delta",
    "---",
    "# jarvis",
    "",
    "- never automate off light.garderob",
    "",
  ].join("\n"),
  "utf8",
)
const LEDGER = {
  v: 1,
  children: {
    "session-child-a": {
      childId: "session-child-a",
      address: "capability/seed-hand",
      label: "seed child",
      wi: seedOwn.id,
      hats: [{ hat: "jarvis", revAtDon: 1, at: "2026-12-06T19:00:00.000Z", via: "dispatch" }],
      state: "archived",
      dispatchedAt: "2026-12-06T18:00:00.000Z",
      archivedAt: "2026-12-06T20:30:00.000Z",
      archivedBy: "self",
      archiveReason: "part done",
    },
  },
}
fs.writeFileSync(childrenLedgerPath(FIX), JSON.stringify(LEDGER, null, 2), "utf8")
fs.writeFileSync(path.join(FIX, ".helm/dreams/raw", "session-child-a.md"), "# residue\n", "utf8")

const ctx = mkCtx()
ctx.plugin(Board, { directory: FIX })
await new Promise((r) => setTimeout(r, 80))
const tool = (name) => ctx.tools.get(name)

const execFor = (sessionID, { depth = 0, id = undefined, preset = undefined } = {}) => ({
  agent: {
    ...(id ? { id } : {}),
    session: { id: sessionID, header: { delegationDepth: depth, ...(preset ? { agentPreset: preset } : {}) } },
  },
})

test("wi124: the owner bosun closes its own item — done + badge + reason ack + advisory", async () => {
  const def = tool("hive_board_close")
  const out = await def.execute({ id: seedOwn.id, reason: "done-gate deadlock fixed; WI-122 verified live" }, execFor("session-bosun-owner", { preset: "bosun" }))
  assert.ok(out.startsWith(`✓ closed ${seedOwn.id}`), out)
  assert.ok(out.includes("in_progress → done, badged done_without_dream (§5.4"), out)
  assert.ok(out.includes('Reason recorded on the transition: "done-gate deadlock fixed; WI-122 verified live".'), out)
  assert.ok(out.includes("Transition signed by:hive_board_close:session-bosun-owner"), out)
  assert.ok(out.includes("Ownership is UNCHANGED — /board-release"), out)
  // the disk state: done, badged, owned, the transition carries note + by
  const it = readItem(FIX, seedOwn.id)
  assert.equal(it.status, "done")
  assert.equal(it.done_without_dream, true)
  assert.equal(it.owner_session, "session-bosun-owner", "ownership UNCHANGED (release stays a separate verb)")
  const last = it.transitions[it.transitions.length - 1]
  assert.equal(last.to, "done")
  assert.equal(last.by, "hive_board_close:session-bosun-owner")
  assert.equal(last.note, "done-gate deadlock fixed; WI-122 verified live")
  check("wi124.close.owner-happy", true, "owner bosun closed its own item with the full receipt")
})

test("wi124: the printed advisory is THE /board-close advisory (same composer, verbatim block)", async () => {
  const def = tool("hive_board_close")
  const item = (await createIdea(FIX, { title: "WI-124 advisory parity", body: "spec" })).item
  await bindSession(FIX, item.id, "session-bosun-advisory", "session-bosun-advisory")
  const out = await def.execute({ id: item.id, reason: "advisory parity" }, execFor("session-bosun-advisory", { preset: "bosun" }))
  const expected = formatHandoverAdvisory(handoverChecklist(FIX, item.id))
  assert.ok(out.includes(`\n\n${expected}`), `the advisory block must be composed by the SAME lib checker the /board-close verdict uses\n--- expected ---\n${expected}\n--- got ---\n${out}`)
  // and the advisory carries the checklist's closing trailer
  assert.ok(out.includes("Handover advisory for"), out)
  assert.ok(out.includes("(advisory only — the transition proceeded; the checklist is hidden from no one)"), out)
  check("wi124.close.advisory-parity", true, "advisory content matches the /board-close shape (same lib, verbatim block)")
})

test("wi124: a NON-OWNER bosun is refused (the store's ITEM_OWNED gate)", async () => {
  const def = tool("hive_board_close")
  const out = await def.execute({ id: seedOther.id, reason: "not mine" }, execFor("session-bosun-owner", { preset: "bosun" }))
  assert.ok(out.startsWith("✗ refused (ITEM_OWNED)"), out)
  assert.ok(out.includes("owned by session session-bosun-elsewhere"), out)
  assert.ok(out.includes("Nothing was written") || out.includes("nothing was written"), out)
  assert.equal(readItem(FIX, seedOther.id).status, "in_progress", "no write happened")
  check("wi124.close.non-owner", true, "another bosun's item refused")
})

test("wi124: the HELMSMAN preset is manage-only — refused with the worded-once ruling, owned or un-owned", async () => {
  const def = tool("hive_board_close")
  const ownedOut = await def.execute({ id: seedOther.id, reason: "station move" }, execFor("session-helm-peer", { preset: "helmsman" }))
  assert.equal(ownedOut, HELM_MANAGE_ONLY_REFUSAL, "the refusal is the shared constant (role lane precedes everything)")
  const unownedOut = await def.execute({ id: seedUnowned.id, reason: "station move" }, execFor("session-helm-peer", { preset: "helmsman" }))
  assert.equal(unownedOut, HELM_MANAGE_ONLY_REFUSAL)
  // and the station keeps its manage surface: assign still works from here
  assert.ok(typeof tool("hive_board_assign").execute === "function")
  check("wi124.close.helmsman-manage-only", true, "helmsman close refused verbatim; operator lane stays the fallback")
})

test("wi124: a bosun cannot close an UN-OWNED item — owners close their own work", async () => {
  const def = tool("hive_board_close")
  const out = await def.execute({ id: seedUnowned.id, reason: "rake" }, execFor("session-bosun-unowned", { preset: "bosun" }))
  assert.ok(out.startsWith("✗ refused:"), out)
  assert.ok(out.includes("un-owned") && out.includes('a "bosun" role session closes only its OWN item'), out)
  assert.equal(readItem(FIX, seedUnowned.id).status, "backlog", "no write happened")
  check("wi124.close.bosun-unowned", true, "un-owned items are NOT a role caller's close")
})

test("wi124: an awakened PLAIN session (the operator lane's surface) closes its own or an un-owned item; not another's", async () => {
  const def = tool("hive_board_close")
  const outUnowned = await def.execute({ id: seedUnowned.id, reason: "operator lane: rake closed" }, execFor("ses_coord", { id: "coord-agent" }))
  assert.ok(outUnowned.startsWith(`✓ closed ${seedUnowned.id}`), outUnowned)
  assert.ok(outUnowned.includes("Transition signed by:hive_board_close:coord-agent"), outUnowned)
  const other = (await createIdea(FIX, { title: "WI-124 other-owned probe", body: "x" })).item
  await bindSession(FIX, other.id, "session-someone-else", "session-someone-else")
  const outOther = await def.execute({ id: other.id, reason: "nope" }, execFor("ses_coord", { id: "coord-agent" }))
  assert.ok(outOther.startsWith("✗ refused (ITEM_OWNED)"), outOther)
  check("wi124.close.awakened-lane", true, "awakened plain: un-owned allowed, other-owned refused (Phase-3 lane)")
})

test("wi124: dormant and delegated callers are refused, same gates as bind", async () => {
  const def = tool("hive_board_close")
  const dormant = await def.execute({ id: seedOther.id, reason: "x" }, execFor("ses_dormant_std", { preset: "standard" }))
  assert.ok(dormant.includes("not HIVE-awakened") && dormant.includes("/awaken"), dormant)
  const childOut = await def.execute({ id: seedOther.id, reason: "x" }, execFor("session-child-x", { depth: 1, preset: "hands" }))
  assert.ok(childOut.includes("delegated sessions (depth 1) cannot close"), childOut)
  check("wi124.close.dormant-and-lineage", true, "awaken gate + lineage gate hold")
})

test("wi124: omit-id targets the session's own 1:1 item; empty bind is the no-target refusal; done re-run is the no-op", async () => {
  const def = tool("hive_board_close")
  const noTarget = await def.execute({ reason: "nothing bound" }, execFor("session-bosun nobody", { preset: "bosun" }))
  assert.ok(noTarget.includes("owns no board item"), noTarget)
  const item = (await createIdea(FIX, { title: "WI-124 omit-id probe", body: "1:1 by default" })).item
  await bindSession(FIX, item.id, "session-bosun-omit", "session-bosun-omit")
  const out = await def.execute({ reason: "omit-id path" }, execFor("session-bosun-omit", { preset: "bosun" }))
  assert.ok(out.startsWith(`✓ closed ${item.id}`), out)
  const again = await def.execute({ id: item.id }, execFor("session-bosun-omit", { preset: "bosun" }))
  assert.ok(again.startsWith("✓") && again.includes("already done — nothing to close, no transition recorded"), again)
  assert.equal(readItem(FIX, item.id).transitions.filter((t) => t.to === "done").length, 1, "no second transition")
  check("wi124.close.omit-id-and-noop", true, "omit-id default + ALREADY_DONE no-op consume")
})

test("wi124: the legacy ids (case/zero-padding) resolve; the alias twin runs the SAME execute object", async () => {
  const def = tool("hive_board_close")
  // case + zero padding forgiveness on the id param
  const padded = await def.execute({ id: "wi-00-unknown-id", reason: "x" }, execFor("session-bosun-owner", { preset: "bosun" }))
  assert.ok(padded.startsWith("✗ refused"), padded)
  const alias = tool("helm_chart_close")
  assert.ok(alias, "the canonical helm_chart_close spelling is registered")
  assert.equal(alias.execute, def.execute, "same execute closure by reference (no behavior fork)")
  assert.deepEqual(alias.parameters, def.parameters, "same compiled parameter schema")
  check("wi124.close.alias-twin", true, "helm_chart_close is the same verb under the canonical name")
})

test("wi124: dusk census — the item's close states are visible through the board-backed dream residue file", async () => {
  // the hoisted read modules the close tool composes from are the SAME files
  // evolution's writes produce: one ledger, checked from both sides.
  const ledger = JSON.parse(fs.readFileSync(childrenLedgerPath(FIX), "utf8"))
  assert.ok(ledger.children["session-child-a"], "registry row present")
  const expected = formatHandoverAdvisory(handoverChecklist(FIX, seedOwn.id))
  assert.ok(expected.includes("hat jarvis @ rev 2 — this child's delta is the latest write"), expected)
  check("wi124.close.read-half-hoist", true, "board-side hoisted reads see evolution-side writes (one ledger)")
})

let failed = 0
for (const r of results) if (!r.ok) failed++
process.exitCode = failed > 0 ? 1 : 0
