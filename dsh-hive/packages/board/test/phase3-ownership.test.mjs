// WI-123 Phase 3 — board ownership wiring:
//   1. a top-level HELM bosun/hands preset session binds WITHOUT /awaken
//      (the role-preset lane of the D5 gate); the Helmsman preset is
//      manage-only and is refused with the operator's exact ruling;
//   2. delegated children stay refused (depth before role);
//   3. hive_board_assign — bind-on-behalf for the dispatcher/Helmsman:
//      happy path (full and bare session-id spellings), actor audit label,
//      and every invariant refusal (owned item, target 1:1, tombstone,
//      bad id, delegated caller);
//   4. the management-powers regression: hive_board_create / respec /
//      retitle / tag all work from a Helmsman-preset exec WITHOUT stamping
//      ownership;
//   5. the census leg: the board-local role table in lib/role-ownership.ts
//      stays in lockstep with the canonical policy in
//      packages/helm/src/roles.ts (source scan — no cross-package import:
//      helm depends on board in workspace order, so the real import would
//      cycle; this is the same source-scan discipline as the HIVE_TOOL_NAMES
//      census and evolution's tool-gate-sync).
//
// Boot recipe mirrors board-tools.test.mjs: real cordis Context + real dsh
// tools runtime; HARD RULE — the live store is never written, fixtures live
// in a tmp dir.
import test from "node:test"
import assert from "node:assert/strict"
import { Context } from "@deepseek-ai/cordis"
import Board from "@hive/dsh-board"
import { readFileSync } from "node:fs"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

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

// ── fixtures: a tmp workspace with a seeded ledger + a few un-owned items ────
const FIX = fs.mkdtempSync(path.join(os.tmpdir(), "p3-ownership-"))
fs.mkdirSync(path.join(FIX, ".helm/board"), { recursive: true })
fs.mkdirSync(path.join(FIX, ".helm/agents"), { recursive: true })

const { createIdea, bindSession, demoteItem } = await import("@hive/dsh-board/lib/board-transitions")
const { listItems, readItem } = await import("@hive/dsh-board/lib/board-store")
const { sessionsPath } = await import("@hive/dsh-board/lib/sessions-read")
const { HELM_MANAGE_ONLY_REFUSAL } = await import("@hive/dsh-board/lib/role-ownership")

const seedA = (await createIdea(FIX, { title: "P3 bosun bind target", body: "phase 3 spec" })).item
const seedB = (await createIdea(FIX, { title: "P3 assign target", body: "assign spec" })).item
const seedC = (await createIdea(FIX, { title: "P3 tombstone target", body: "tomb spec" })).item
const seedD = (await createIdea(FIX, { title: "P3 assign 1:1 victim", body: "owned host" })).item

// awaken-ledger entries: one awakened standard coordinator (the awaken lane)
fs.writeFileSync(
  sessionsPath(FIX),
  JSON.stringify(
    {
      v: 1,
      coordinators: {
        ses_coord: { agent: "standard", awakenedAt: "2026-12-06T00:00:00.000Z", lastAwakenInput: "phase 3 gate" },
        // a session that would be BOTH awakened and helmsman-composed (only
        // reachable via a preset switch after /awaken) — role must win
        ses_helm_after_awaken: { agent: "standard", awakenedAt: "2026-12-06T00:00:00.000Z", lastAwakenInput: "then composed helmsman" },
      },
    },
    null,
    2
  ),
  "utf8"
)

// tombstone fixture: bind ses_tomb → demote it (released_sessions entry)
await bindSession(FIX, seedC.id, "session-tomb", "session-tomb")
await demoteItem(FIX, seedC.id)
// 1:1 fixture: the "victim" session already owns a real item
await bindSession(FIX, seedD.id, "session-victim", "session-victim")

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

// ── 1. the role-preset lane ──────────────────────────────────────────────────

test("p3: a top-level BOSUN preset binds WITHOUT /awaken", async () => {
  const def = tool("hive_board_bind")
  const out = await def.execute({ id: seedA.id }, execFor("session-bosun-peer", { preset: "bosun" }))
  assert.ok(out.startsWith("Bound WI-"), out)
  assert.ok(out.includes("(top-level \"bosun\" role preset — bind-eligible without /awaken"), out)
  assert.ok(out.includes("in_progress") && out.includes("spec_hash stamped"))
  const it = readItem(FIX, seedA.id)
  assert.equal(it.owner_session, "session-bosun-peer")
  assert.equal(it.group_id, "session-bosun-peer")
  assert.equal(it.status, "in_progress")
  check("p3.bind.bosun-role-lane", true, "bosun preset, no ledger entry, bound in its own name")
})

test("p3: a top-level HANDS preset is board-eligible too (even though the role gate refuses the composition), WITHOUT /awaken", async () => {
  const def = tool("hive_board_bind")
  const item = (await createIdea(FIX, { title: "P3 hands lane probe", body: "hands spec" })).item
  const out = await def.execute({ id: item.id }, execFor("session-hands-peer", { preset: "hands" }))
  assert.ok(out.startsWith("Bound WI-"), out)
  assert.ok(out.includes('(top-level "hands" role preset'), out)
  assert.equal(readItem(FIX, item.id).owner_session, "session-hands-peer")
  check("p3.bind.hands-role-lane", true, "hands preset passes the board lane (belt to the role gate's illegal-composition refusal)")
})

test("p3: un-awakened DORMANT preset is refused; awakened STANDARD still passes via the ledger", async () => {
  const def = tool("hive_board_bind")
  // standard preset, no ledger entry → the awaken lane still guards
  const d1 = await def.execute({ id: seedA.id }, execFor("ses_dormant_std", { preset: "standard" }))
  assert.ok(d1.startsWith("Refused:") && d1.includes("not HIVE-awakened"), d1)
  const d2 = await def.execute({ id: seedA.id }, execFor("ses_nopreset"))
  assert.ok(d2.startsWith("Refused:") && d2.includes("Run /awaken first"), d2)
  // custom preset, un-awakened → same lane (role table is exact-match)
  const d3 = await def.execute({ id: seedA.id }, execFor("ses_custom", { preset: "my-capability-preset" }))
  assert.ok(d3.includes("not HIVE-awakened"), d3)
  // awakened standard coordinator → unchanged happy path
  const okOut = await def.execute({ id: seedB.id }, execFor("ses_coord"))
  assert.ok(okOut.startsWith("Bound WI-"), okOut)
  assert.ok(!okOut.includes("role preset"), "the awaken lane does not claim a role lane")
  assert.equal(readItem(FIX, seedB.id).owner_session, "ses_coord")
  check("p3.bind.awaken-lane-unchanged", true, "dormant refused with /awaken hint; awakened standard bound as before")
})

test("p3: the HELMSMAN preset is manage-only — refused with the operator ruling, even if awakened earlier", async () => {
  const def = tool("hive_board_bind")
  const item = (await createIdea(FIX, { title: "P3 helmsman refusal probe", body: "never owned" })).item
  // a plain helmsman composition
  const out = await def.execute({ id: item.id }, execFor("ses_helm_peer", { preset: "helmsman" }))
  assert.ok(out.startsWith("Refused:"), out)
  assert.equal(out, HELM_MANAGE_ONLY_REFUSAL, "the refusal is the shared worded-once constant")
  assert.ok(out.includes("Helmsman manages work items; assign a bosun as owner"), out)
  assert.ok(out.includes("hive_board_assign"), "the refusal routes to the assign tool")
  // AND from a session that carries a ledger entry (role lane wins — the
  // Helmsman preset never owns, awakened or not)
  const out2 = await def.execute({ id: item.id }, execFor("ses_helm_after_awaken", { preset: "helmsman" }))
  assert.ok(out2.includes("Helmsman manages work items; assign a bosun as owner"), out2)
  assert.equal(readItem(FIX, item.id).owner_session, null, "nothing was stamped on disk")
  check("p3.bind.helmsman-manage-only", true, "helmsman preset refused verbatim; role lane takes precedence over a ledger entry")
})

test("p3: the legacy helm-coordinator header alias binds as bosun (one-release alias)", async () => {
  const def = tool("hive_board_bind")
  const item = (await createIdea(FIX, { title: "P3 legacy alias probe", body: "legacy" })).item
  const out = await def.execute({ id: item.id }, execFor("session-legacy-bosun", { preset: "helm-coordinator" }))
  assert.ok(out.startsWith("Bound WI-") && out.includes('(top-level "bosun" role preset'), out)
  check("p3.bind.legacy-alias", true, "helm-coordinator header alias treated as bosun (census-locked to helm's LEGACY_PRESET_ALIASES)")
})

// ── 2. hive_board_assign ─────────────────────────────────────────────────────

test("p3: a manually assigned peer can respec and close its own item", async () => {
  const def = tool("hive_board_assign")
  const peerID = "peer-90705545-bb5b-4921-aa80-955446f52aae"
  const peer = execFor(peerID, { preset: "bosun" })
  const item = (await createIdea(FIX, { title: "P3 peer assign authorization probe", body: "initial peer spec" })).item
  const out = await def.execute({ id: item.id, sessionId: peerID }, execFor("session-c5504d72-40db-4722-8dcb-79e444c3a06f", { preset: "helmsman" }))
  assert.ok(out.startsWith("Assigned WI-"), out)
  assert.equal(readItem(FIX, item.id).owner_session, peerID)
  const respec = await tool("hive_board_respec").execute({ id: item.id, body: "revised by the owning peer" }, peer)
  assert.ok(respec.startsWith("Revised"), respec)
  assert.equal(readItem(FIX, item.id).body, "revised by the owning peer")
  const closed = await tool("hive_board_close").execute({ id: item.id, reason: "peer owner authorization verified" }, peer)
  assert.ok(closed.startsWith(`✓ closed ${item.id}`), closed)
  assert.equal(readItem(FIX, item.id).status, "done")
  check("p3.assign.peer-owner-roundtrip", true, "a real peer-<uuid> assignment preserves owner respec and close")
})

test("p3: peer shorthand and legacy coordinator assignment keep their identities", async () => {
  const def = tool("hive_board_assign")
  const peerUUID = "0f3f1c66-1111-4222-8333-444455556666"
  const peerItem = (await createIdea(FIX, { title: "P3 peer shorthand probe", body: "peer shorthand" })).item
  const out = await def.execute({ id: peerItem.id, sessionId: `peer/${peerUUID}` }, execFor("ses_helm_peer", { preset: "helmsman" }))
  assert.ok(out.startsWith("Assigned WI-"), out)
  assert.equal(readItem(FIX, peerItem.id).owner_session, `peer-${peerUUID}`)
  const legacyItem = (await createIdea(FIX, { title: "P3 legacy coordinator id probe", body: "legacy id" })).item
  const legacy = await def.execute({ id: legacyItem.id, sessionId: "ses_coord" }, execFor("ses_helm_peer", { preset: "helmsman" }))
  assert.ok(legacy.startsWith("Assigned WI-"), legacy)
  assert.equal(readItem(FIX, legacyItem.id).owner_session, "session-ses_coord")
  check("p3.assign.peer-shorthand-and-legacy", true, "peer/<uuid> becomes peer-<uuid>; legacy bare ids retain session- normalization")
})

test("p3: assign happy path — Helmsman stamps a bare peer session id; owner evidence + actor audit landed", async () => {
  const def = tool("hive_board_assign")
  const item = (await createIdea(FIX, { title: "P3 assign happy probe", body: "to hand off" })).item
  const out = await def.execute({ id: item.id, sessionId: "0f3f1c66-1111-4222-8333-444455556666" }, execFor("ses_helm_peer", { preset: "helmsman", id: "helmsman-agent" }))
  assert.ok(out.startsWith("Assigned WI-"), out)
  assert.ok(out.includes("session-0f3f1c66-1111-4222-8333-444455556666"), "bare id normalized to the full session- spelling")
  assert.ok(out.includes("stamped on behalf of ses_helm_peer"), out)
  const it = readItem(FIX, item.id)
  assert.equal(it.owner_session, "session-0f3f1c66-1111-4222-8333-444455556666")
  assert.equal(it.group_id, it.owner_session)
  assert.equal(it.status, "in_progress")
  const tr = it.transitions.at(-1)
  assert.equal(tr.session, it.owner_session, "transition carries the TARGET as owner evidence (session⟷item join)")
  assert.ok(tr.by.startsWith("hive_board_assign:"), `actor label on the transition (${tr.by})`)
  assert.ok(tr.by.includes("helmsman-agent"), "the actor label carries the CALLING agent id")
  check("p3.assign.happy", true, "spawn-time ownership: item in_progress under the peer, actor + target on the audit trail")
})

test("p3: assign full-id spelling is a pass-through; assign is idempotent on an already-owned target", async () => {
  const def = tool("hive_board_assign")
  const held = listItems(FIX).find((i) => i.title === "P3 assign happy probe")
  assert.ok(held, "the happy-path item exists")
  const again = await def.execute(
    { id: held.id, sessionId: "session-0f3f1c66-1111-4222-8333-444455556666" },
    execFor("ses_helm_peer", { preset: "helmsman" })
  )
  assert.ok(again.includes("already owned by session-0f3f1c66"), again)
  check("p3.assign.idempotent", true, "full-id target normalized to itself; re-assign of the same owner is a no-op")
})

test("p3: assign invariant violations — owned item, target 1:1, tombstone, bad id, delegated caller", async () => {
  const def = tool("hive_board_assign")
  // (a) item already owned (wi: seedD bound to session-victim above)
  const a = await def.execute({ id: seedD.id, sessionId: "session-other" }, execFor("ses_helm_peer", { preset: "helmsman" }))
  assert.match(a, /Refused \(ITEM_OWNED\):/)
  // (b) target session already owns another item (1:1)
  const fresh = (await createIdea(FIX, { title: "P3 assign to busy owner", body: "x" })).item
  const b = await def.execute({ id: fresh.id, sessionId: "session-victim" }, execFor("ses_helm_peer", { preset: "helmsman" }))
  assert.match(b, /Refused \(SESSION_OWNS_OTHER\):/)
  assert.equal(readItem(FIX, fresh.id).owner_session, null, "the 1:1 refusal wrote nothing")
  // (c) tombstoned target
  const cOut = await def.execute({ id: seedC.id, sessionId: "session-tomb" }, execFor("ses_helm_peer", { preset: "helmsman" }))
  assert.match(cOut, /Refused \(SESSION_RELEASED\):/)
  // (d) bad id shapes
  for (const bad of ["", "   ", "not a session id", "bad/uniform", "peer/", "peer//90705545-bb5b-4921-aa80-955446f52aae", "peer/session-90705545-bb5b-4921-aa80-955446f52aae"]) {
    const d = await def.execute({ id: fresh.id, sessionId: bad }, execFor("ses_helm_peer", { preset: "helmsman" }))
    assert.match(String(d), /Refused \(BAD_SESSION_ID\):/, `bad id ${JSON.stringify(bad)} refused`)
  }
  // (e) delegated caller cannot stamp ownership (depth-first, like bind)
  const e = await def.execute({ id: fresh.id, sessionId: "session-anyone" }, execFor("ses_worker_child", { depth: 1 }))
  assert.match(e, /Refused: delegated sessions \(depth 1\) cannot stamp ownership/)
  assert.equal(readItem(FIX, fresh.id).owner_session, null)
  check("p3.assign.violations", true, "ITEM_OWNED / SESSION_OWNS_OTHER / SESSION_RELEASED / BAD_SESSION_ID / depth>0 all refused, nothing partial on disk")
})

// ── 3. management powers regression (the Helmsman works WITHOUT owning) ──────

test("p3: management regression — create/respec/retitle/tag all work from a Helmsman exec and never stamp ownership", async () => {
  const helmExec = execFor("ses_helm_peer", { preset: "helmsman", id: "helm-agent" })
  const created = await tool("hive_board_create").execute(
    { title: "P3 helmsman management probe", body: "filed by the manage-only station", tags: ["phase3"] },
    helmExec
  )
  assert.ok(created.includes("Created WI-"), String(created))
  const item = listItems(FIX).find((i) => i.title === "P3 helmsman management probe")
  assert.equal(item.owner_session, null, "create leaves the item UN-OWNED (no implicit self-bind)")
  assert.equal(item.status, "backlog")
  const respec = await tool("hive_board_respec").execute({ id: item.id, body: "revised by the manager" }, helmExec)
  assert.ok(respec.startsWith("Revised"), String(respec))
  const retitle = await tool("hive_board_retitle").execute({ id: item.id, title: "P3 retitled by manager" }, helmExec)
  assert.ok(retitle.startsWith("Retitled"), String(retitle))
  const tag = await tool("hive_board_tag").execute({ id: item.id, add: ["managed"] }, helmExec)
  assert.ok(String(tag).includes("managed"), String(tag))
  check("p3.manage.no-ownership", true, "the four management tools take a Helmsman-preset caller; item stays un-owned throughout")
})

// ── 4. the census leg — board-local role table == helm's canonical policy ────

test("p3 census: board's role-ownership table is lockstep with @hive/dsh-helm/src/roles.ts (source scan)", async () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const boardSrc = readFileSync(
    path.join(here, "..", "src", "lib", "role-ownership.ts"),
    "utf8"
  )
  // from packages/board/test: up two → packages/, then into helm
  const helmSrc = readFileSync(
    path.join(here, "..", "..", "helm", "src", "roles.ts"),
    "utf8"
  )
  // role ids: board's HELM_ROLE_PRESETS declaration vs helm's ROLE_PRESET_IDS declaration
  const boardIds = (boardSrc.match(/export const HELM_ROLE_PRESETS[^=]*= \[([^\]]*)\]/) ?? [])[1]
  const helmIds = (helmSrc.match(/export const ROLE_PRESET_IDS[^=]*= \[([^\]]*)\]/) ?? [])[1]
  assert.ok(boardIds && helmIds, "both declaration sites found")
  assert.equal(boardIds.replace(/\s+/g, ""), helmIds.replace(/\s+/g, ""), "identical id rows in both modules")
  // legacy alias row: board's LEGACY_ROLE_ALIASES == helm's LEGACY_PRESET_ALIASES
  const boardLegacy = (boardSrc.match(/export const LEGACY_ROLE_ALIASES[^=]*= \{([^}]*)\}/) ?? [])[1] ?? ""
  const helmLegacy = (helmSrc.match(/export const LEGACY_PRESET_ALIASES[^=]*= \{([^}]*)\}/) ?? [])[1] ?? ""
  assert.equal(
    boardLegacy.replace(/\s+/g, ""),
    helmLegacy.replace(/\s+/g, ""),
    "identical legacy alias rows in both modules"
  )
  check("p3.census.role-tables", true, "board role table == helm ROLE_PRESET_IDS + legacy alias row (source-scanned)")
})

process.on("exit", () => {
  const failed = results.filter((r) => !r.ok)
  if (failed.length > 0) process.exitCode = 1
})
