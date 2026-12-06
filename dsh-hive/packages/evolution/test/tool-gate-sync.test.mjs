// T2 guard: the awaken gate's deny mask must cover EVERY hive_* tool the
// cohort registers GLOBALLY (defineTool) — a new tool that ships without
// joining HIVE_TOOL_NAMES would stay visible to dormant top-level agents and
// the absent-not-denied gate would leak. Deliberately NOT counted: the
// lifecycle SUMMONS (registerLifecycleTool) — those are turn-scoped tools that
// never exist at the global layer; they are gated upstream by requireAwake()
// on their commands (D2), and putting never-registered names in the deny mask
// would make tools.restrict() throw on validation in production. Same
// source-scanning spirit as event-catalog-guard.test.mjs: plain regex over the
// monorepo sources, no TS imports, runtime-free.
//
// WI-066 leg: the deny mask is now the census MINUS HIVE_DORMANT_OPEN_TOOLS
// (the board's discovery/authoring surface, re-opened to dormant sessions).
// The open surface gets its own sync pins below: exact membership, ⊆ census,
// ⊆ the board cohort's actual defineTool registrations, and hive_board_bind
// never on it (ownership stays awakened-only). A rename on the board side
// that forgets these lists would otherwise silently re-mask an open tool.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import path from "path"
import url from "node:url"

const HERE = path.dirname(url.fileURLToPath(import.meta.url))
const PKG = path.join(HERE, "..") // packages/evolution
const MONOREPO = path.join(PKG, "..", "..") // dsh-hive/

function walkTs(dir, fn) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkTs(p, fn)
    else if (e.name.endsWith(".ts")) fn(p)
  }
}

function collectGlobalHiveTools() {
  const names = new Set()
  const pkgRoot = path.join(MONOREPO, "packages")
  for (const pkg of fs.readdirSync(pkgRoot)) {
    walkTs(path.join(pkgRoot, pkg, "src"), (file) => {
      const text = fs.readFileSync(file, "utf8")
      for (const m of text.matchAll(/defineTool\(\{\s*name:\s*"(hive_[a-z0-9_]+)"/g)) names.add(m[1])
    })
  }
  return names
}

function collectLifecycleSummons() {
  const names = new Set()
  const src = path.join(PKG, "src")
  walkTs(src, (file) => {
    const text = fs.readFileSync(file, "utf8")
    for (const m of text.matchAll(/registerLifecycleTool\(\s*[A-Za-z_$][\w$.]*\s*,\s*"(hive_[a-z0-9_]+)"/g)) names.add(m[1])
  })
  return [...names].sort()
}

function collectDenyMask() {
  const indexSrc = fs.readFileSync(path.join(PKG, "src", "index.ts"), "utf8")
  const start = indexSrc.indexOf("export const HIVE_TOOL_NAMES")
  const end = indexSrc.indexOf("]", start)
  const block = indexSrc.slice(start, end)
  return new Set([...block.matchAll(/"(hive_[a-z0-9_]+)"/g)].map((m) => m[1]))
}

function collectOpenSurface() {
  const indexSrc = fs.readFileSync(path.join(PKG, "src", "index.ts"), "utf8")
  const start = indexSrc.indexOf("export const HIVE_DORMANT_OPEN_TOOLS")
  assert.ok(start >= 0, "HIVE_DORMANT_OPEN_TOOLS must exist in evolution src (WI-066)")
  const end = indexSrc.indexOf("]", start)
  return new Set([...indexSrc.slice(start, end).matchAll(/"(hive_[a-z0-9_]+)"/g)].map((m) => m[1]))
}

function collectDreamtimePartition() {
  const indexSrc = fs.readFileSync(path.join(PKG, "src", "index.ts"), "utf8")
  const start = indexSrc.indexOf("export const DREAMTIME_SUMMONED_TOOLS")
  assert.ok(start >= 0, "DREAMTIME_SUMMONED_TOOLS must exist in evolution src (TOKEN-ECONOMY D4)")
  const end = indexSrc.indexOf("]", start)
  return new Set([...indexSrc.slice(start, end).matchAll(/"(hive_[a-z0-9_]+)"/g)].map((m) => m[1]))
}

function collectHivemindPartition() {
  const indexSrc = fs.readFileSync(path.join(PKG, "src", "index.ts"), "utf8")
  const start = indexSrc.indexOf("export const HIVEMIND_STANDING_TOOLS")
  assert.ok(start >= 0, "HIVEMIND_STANDING_TOOLS must exist in evolution src (TOKEN-ECONOMY D5-B)")
  const end = indexSrc.indexOf("]", start)
  return new Set([...indexSrc.slice(start, end).matchAll(/"(hive_[a-z0-9_]+)"/g)].map((m) => m[1]))
}

// ── P2 dual-name alias cycle (helm-rebrand-design.md §2.5/§3) — the census
// legs. The helm_* aliases are spread-copies registered beside each hive_*
// definition (same schema/execute by reference; no defineTool({name:"helm_…"})
// literal), so the source-truth for this half is the census MAP in evolution
// plus each package's small literal registration table — no new collectors
// over registration sites.
function collectHelmAliasMap() {
  const indexSrc = fs.readFileSync(path.join(PKG, "src", "index.ts"), "utf8")
  const start = indexSrc.indexOf("export const HELM_TOOL_ALIASES")
  assert.ok(start >= 0, "HELM_TOOL_ALIASES must exist in evolution src (P2 alias cycle census)")
  const end = indexSrc.indexOf("} as const", start)
  const block = indexSrc.slice(start, end)
  return new Map([...block.matchAll(/(hive_[a-z0-9_]+)\s*:\s*"(helm_[a-z0-9_]+)"/g)].map((m) => [m[1], m[2]]))
}

function collectPackageAliasTables() {
  const out = new Map()
  // The four DEPENDENT packages carry their own literal tables next to their
  // registration code (no new cross-package deps; W-044). evolution's own 4
  // global pairs + the 10 summoned pairs live in the census map only.
  for (const pkg of ["board", "tools", "hivemind", "painpoints"]) {
    walkTs(path.join(MONOREPO, "packages", pkg, "src"), (file) => {
      const text = fs.readFileSync(file, "utf8")
      for (const m of text.matchAll(/(hive_[a-z0-9_]+)\s*:\s*"(helm_[a-z0-9_]+)"/g)) out.set(m[1], m[2])
    })
  }
  return out
}

function collectBoardCohortTools() {
  const names = new Set()
  walkTs(path.join(MONOREPO, "packages", "board", "src"), (file) => {
    const text = fs.readFileSync(file, "utf8")
    for (const m of text.matchAll(/defineTool\(\{\s*name:\s*"(hive_[a-z0-9_]+)"/g)) names.add(m[1])
  })
  return names
}

/** The defineTool registrations of ONE package (source-truth membership check for the open surface). */
function collectPackageTools(pkg) {
  const names = new Set()
  walkTs(path.join(MONOREPO, "packages", pkg, "src"), (file) => {
    const text = fs.readFileSync(file, "utf8")
    for (const m of text.matchAll(/defineTool\(\{\s*name:\s*"(hive_[a-z0-9_]+)"/g)) names.add(m[1])
  })
  return names
}

test("globally registered hive_* tools across the cohort == the deny mask base (HIVE_TOOL_NAMES)", () => {
  const registered = collectGlobalHiveTools()
  const masked = collectDenyMask()
  assert.ok(registered.size >= 17, `expected the full cohort surface, found ${registered.size}: ${[...registered].join(", ")}`)
  const missing = [...registered].filter((n) => !masked.has(n)).sort()
  const extra = [...masked].filter((n) => !registered.has(n)).sort()
  assert.deepEqual(
    { missing, extra },
    { missing: [], extra: [] },
    `deny mask out of sync — missing from mask: [${missing}], masked but unregistered: [${extra}]`
  )
})

// WI-066: the dormant OPEN surface — exact membership pinned, subset of both
// the census and the registering package's real tools, bind forever excluded.
// WI-123 adds the MAIL FLOOR (hive_signal/hive_listen, registered by
// @hive/dsh-hivemind): a session without a working call-home channel is
// untestable by construction — when the peer gate's role detection missed
// (cold resume without a preset remount), the masked signal was the SECOND
// failure stacked on the first, and the only escape was hand-forging mail
// files on disk. The floor makes the channel structurally unmaskable.
test("dormant open surface == 7 board discovery/authoring tools + the 2-mail floor (exact, no bind)", () => {
  const open = collectOpenSurface()
  assert.deepEqual(
    [...open].sort(),
    [
      "hive_board_create",
      "hive_board_list",
      "hive_board_read",
      "hive_board_respec",
      "hive_board_retitle",
      "hive_board_search",
      "hive_board_tag",
      "hive_listen",
      "hive_signal",
    ],
    `HIVE_DORMANT_OPEN_TOOLS drifted — got [${[...open].sort().join(", ")}]. ` +
      `The dormant surface is the board's discovery/authoring half PLUS the WI-123 mail floor (signal+listen); touching either half is a conscious decision.`
  )
  assert.equal(open.size, 9, `expected exactly 9 open tools (7 board + signal + listen), found ${open.size}`)
})

test("open surface ⊆ census and ⊆ its registering package's defineTool registrations; bind stays masked", () => {
  const open = collectOpenSurface()
  const census = collectDenyMask()
  const board = collectBoardCohortTools()
  const hivemind = collectPackageTools("hivemind")
  const BOARD_HALF = new Set(["hive_board_list", "hive_board_search", "hive_board_read", "hive_board_create", "hive_board_respec", "hive_board_retitle", "hive_board_tag"])
  const MAIL_FLOOR = new Set(["hive_signal", "hive_listen"])
  assert.deepEqual([...open].filter((n) => !BOARD_HALF.has(n) && !MAIL_FLOOR.has(n)).sort(), [],
    "open surface holds exactly the two pinned halves — a third join requires a new conscious pin")
  const boardHalf = [...open].filter((n) => BOARD_HALF.has(n))
  assert.deepEqual(boardHalf.sort(), [...BOARD_HALF].sort(), `board half drifted: [${boardHalf.map((n) => BOARD_HALF.has(n) ? null : n).filter(Boolean)}]`)
  assert.deepEqual([...open].filter((n) => MAIL_FLOOR.has(n)).sort(), [...MAIL_FLOOR].sort(), "mail floor drifted")
  const notCensused = [...open].filter((n) => !census.has(n))
  const phantomBoard = [...open].filter((n) => BOARD_HALF.has(n) && !board.has(n))
  const phantomHivemind = [...open].filter((n) => MAIL_FLOOR.has(n) && !hivemind.has(n))
  assert.deepEqual(
    { notCensused, phantomBoard, phantomHivemind },
    { notCensused: [], phantomBoard: [], phantomHivemind: [] },
    `open surface out of sync — not in HIVE_TOOL_NAMES: [${notCensused}], no defineTool registration in @hive/dsh-board: [${phantomBoard}], no defineTool registration in @hive/dsh-hivemind: [${phantomHivemind}]`)
  for (const closed of ["hive_board_bind", "hive_board_assign", "hive_board_close"]) {
    assert.ok(!open.has(closed), `${closed} must NEVER sit on the dormant open surface (ownership-state verbs stay awakened-only, SNG-038; close joins them WI-124)`)
  }
  // the board census side: exactly the 10 known names, so a renamed/added
  // board tool must consciously join census+open or accept the mask
  // (bind/assign/close-style).
  const expectedBoard = new Set([
    "hive_board_list",
    "hive_board_search",
    "hive_board_read",
    "hive_board_bind",
    "hive_board_assign",
    "hive_board_close",
    "hive_board_create",
    "hive_board_respec",
    "hive_board_retitle",
    "hive_board_tag",
  ])
  assert.deepEqual([...board].sort(), [...expectedBoard].sort(), `board cohort census drifted: [${[...board].sort().join(", ")}]`)
  // census minus open == exactly { hive_board_bind, hive_board_assign,
  // hive_board_close } for the board family (WI-123 Phase 3 + WI-124):
  // the ownership-STATE verbs — self-bind, bind-on-behalf, and the owner's
  // done transition — stay denied to dormant sessions; the management
  // surface is open, the ownership surface is not.
  const maskedBoard = [...expectedBoard].filter((n) => !open.has(n))
  assert.deepEqual(
    maskedBoard.sort(),
    ["hive_board_assign", "hive_board_bind", "hive_board_close"],
    "bind+assign+close are the ONLY board tools still denied to dormant sessions",
  )
  assert.ok(open.has("hive_board_assign") === false, "hive_board_assign must NEVER sit on the dormant open surface (ownership stays out of the dormant floor)")
})

test("lifecycle summons stay turn-scoped (never globally registered, gated by requireAwake)", () => {
  // The summons exist ONLY inside command invocations; their gating lives in
  // the command handlers (D2) plus /awaken (exempt, it opens the gate). Pin
  // the expected surface so a new command's summon cannot silently skip the
  // gate review: adding a name here must come with a requireAwake() guard or
  // an explicit exemption in the commands block.
  assert.deepEqual(collectLifecycleSummons(), [
    "hive_awaken_spawn",
    // WI-093 board commands — top-level coordinator surface, each gated by
    // requireAwake() in its command handler (same D2 review as the five above).
    "hive_board_close",
    "hive_board_release",
    "hive_board_reopen",
    "hive_dissolve",
    "hive_evolve",
    // WI-108 — /evolve's mutation-apply executor, summoned alongside hive_evolve:
    // gated by requireAwake() like every lifecycle summon; the executor's own
    // approval gate (operator-approval evidence + verbatim queue records +
    // W-047 end-state verification) lives in Evolution.evolveApply.
    "hive_evolve_apply",
    "hive_spawn",
    "hive_status",
    "hive_tick",
  ])
})

// TOKEN-ECONOMY D4: the dreamtime partition — the tools that live OFF the
// standing awakened surface (restricted by the gate + the /dream toggle).
// Pinned: exact membership, ⊆ census, disjoint from the dormant OPEN surface
// (always-open and summon-only cannot coexist), and the standing surface the
// partition defines still covers the rank-first recall step (rank/query/list
// stay standing — the doctrine's Dream Recall section depends on them).
test("dreamtime partition == the 8 dream-session machinery tools (exact)", () => {
  const part = collectDreamtimePartition()
  assert.deepEqual(
    [...part].sort(),
    [
      "hive_dream_artifact_create",
      "hive_dream_begin",
      "hive_dream_complete",
      "hive_dream_detect_duplicates",
      "hive_dream_harvest",
      "hive_dream_mark_stale",
      "hive_dream_supersede",
      "hive_painpoints_harvest",
    ],
    `DREAMTIME_SUMMONED_TOOLS drifted — got [${[...part].sort().join(", ")}]. Touching the partition is a TOKEN-ECONOMY D4 decision.`
  )
})

test("dreamtime partition ⊆ census and disjoint from the dormant open surface", () => {
  const part = collectDreamtimePartition()
  const census = collectDenyMask()
  const open = collectOpenSurface()
  const notCensused = [...part].filter((n) => !census.has(n))
  const overlap = [...part].filter((n) => open.has(n))
  assert.deepEqual({ notCensused, overlap }, { notCensused: [], overlap: [] },
    `dreamtime partition out of sync — not in HIVE_TOOL_NAMES: [${notCensused}], also on the dormant OPEN surface: [${overlap}]`)
  // The mid-session dream tools stay standing — the rank-first recall (D3.5)
  // names them in the doctrine; if they ever join the partition, doctrine and
  // partition must change in the same commit.
  for (const standing of ["hive_dream_rank", "hive_dream_query", "hive_dream_list", "hive_dream_residue", "hive_note_painpoint", "hive_painpoints_list"]) {
    assert.ok(!part.has(standing), `${standing} must stay on the standing surface (rank-first recall + residue/painpoint at bite time)`)
  }
})

// TOKEN-ECONOMY D5-B: the HIVEmind standing partition — config-gated
// (`hivemind: false`) off the TOP-LEVEL surface; children keep it by lineage.
test("hivemind partition == the 4 mailbox tools, ⊆ census, standing-restricted only beyond the dormant floor", () => {
  const hiv = collectHivemindPartition()
  assert.deepEqual(
    [...hiv].sort(),
    ["hive_listen", "hive_retire", "hive_sent", "hive_signal"],
    `HIVEMIND_STANDING_TOOLS drifted — got [${[...hiv].sort().join(", ")}]`
  )
  const census = collectDenyMask()
  const open = collectOpenSurface()
  const dreamtime = collectDreamtimePartition()
  const notCensused = [...hiv].filter((n) => !census.has(n))
  // WI-123: signal + listen JOIN the dormant-open surface (the unmaskable
  // call-home floor) — they are deliberately in BOTH lists. The dormant floor
  // and the standing D5-B economy answer different surfaces: the floor holds
  // pre-awaken (the subject of this test file), the standing mask holds the
  // AWAKENED top-level surface when a deployment opts out of the mailbox.
  // The overlap must stay exactly the floor pair; retire/sent stay purely
  // standing (a dormant session has no outbox worth masking for).
  const overlapOpen = [...hiv].filter((n) => open.has(n))
  const overlapDream = [...hiv].filter((n) => dreamtime.has(n))
  assert.deepEqual(
    { notCensused, overlapOpen, overlapDream },
    { notCensused: [], overlapOpen: ["hive_signal", "hive_listen"], overlapDream: [] },
    "hivemind partition out of sync — the dormant-open overlap must be exactly signal+listen"
  )
  // The coordinator's dispatch toolset NEVER joins a standing partition — the
  // awakened surface without hivemind must still fully dispatch and steer.
  for (const core of ["hive_dispatch", "hive_send", "hive_children"]) {
    assert.ok(census.has(core), `${core} must exist in the census`)
    assert.ok(!dreamtime.has(core) && !hiv.has(core), `${core} must never be standing-restricted`)
  }
})


// ── P2 dual-name alias cycle legs ─────────────────────────────────────────────

test("p2: the helm alias census (HELM_TOOL_ALIASES) == the mechanical rule over every registered name (global + summoned)", () => {
  const map = collectHelmAliasMap()
  const global = collectGlobalHiveTools()
  const summoned = new Set(collectLifecycleSummons())
  // DERIVED, not a hard number: the census must cover exactly every GLOBAL
  // registration plus every summons, whatever the cohort grows to (WI-123's
  // peer trio + assign rows kept tripping a pinned 46 while two lanes edit
  // the census in one tree — coverage is the invariant). WI-124: the sets
  // OVERLAP by one name — hive_board_close is both the /board-close summon
  // tool AND a standing global census tool — so the size equality became a
  // set union (each name still needs exactly one map row).
  assert.ok(map.size >= 46, `census at least the 46 baseline pairs, got ${map.size}: ${[...map.keys()].join(", ")}`)
  const union = [...new Set([...global, ...summoned])].sort()
  const keys = new Set(map.keys())
  const missing = union.filter((n) => !keys.has(n))
  const phantom = [...keys].filter((n) => !global.has(n) && !summoned.has(n))
  assert.deepEqual({ missing, phantom }, { missing: [], phantom: [] },
    `alias census out of sync with registrations — missing: [${missing}], aliases without registrations: [${phantom}]`)
  // The mechanical rule (§2.5): chart domain for board, crew domain for the
  // capability-dispatch plane, bare helm_<verb> otherwise — EXCEPT hive_status,
  // whose bare helm_status form is TAKEN by the top-level orchestration seam
  // (@hive/dsh-helm registers it; ToolsService.register throws on duplicates
  // in the shared global layer). DEVIATION FLAGGED FOR VALIDATION.
  const rule = (name) => {
    const rest = name.slice("hive_".length)
    if (rest.startsWith("board_")) return `helm_chart_${rest.slice("board_".length)}`
    if (["signal", "listen", "sent", "retire"].includes(rest)) return `helm_comms_${rest}`
    if (["dispatch", "send", "children", "status"].includes(rest)) return `helm_crew_${rest}`
    return `helm_${rest}`
  }
  const wrong = [...map].filter(([k, v]) => v !== rule(k))
  assert.deepEqual(wrong, [], `alias names must follow the ratified pattern+deviation, offenders: ${JSON.stringify(wrong)}`)
})

test("p2: per-package alias tables == the 26 global pairs they register (parked pairs in evolution's map stay census-only)", () => {
  const map = collectHelmAliasMap()
  const tables = collectPackageAliasTables()
  const summoned = new Set(collectLifecycleSummons())
  const global = collectGlobalHiveTools()
  // No per-package table may carry a SUMMON-ONLY tool: summoned aliases
  // derive from the census map inside registerLifecycleTool (never global,
  // never denied). WI-124: hive_board_close is BOTH (summon + standing
  // census tool) — it is a global registration, so it belongs in the board
  // table; only summon-only names are phantom there.
  const summonedOnlyInTables = [...tables.keys()].filter((n) => summoned.has(n) && !global.has(n))
  assert.deepEqual(summonedOnlyInTables, [], "summon-only pairs must not appear in package alias tables")
  // The tables must cover exactly the global pairs they own (26 of the 40 +
  // WI-123's 3 peer pairs — evolution's own 13 live in the census map).
  const tableKeys = new Set(tables.keys())
  const expectedKeys = [...global].filter((n) => !([
    "hive_dispatch", "hive_send", "hive_children", "hive_doctrine",
    "hive_hat_list", "hive_hat_read", "hive_hat_write", "hive_hat_don",
    "hive_crew_archive", "hive_crew_restore",
    "hive_peer_spawn", "hive_peer_message", "hive_peers",
  ].includes(n)))
  const missing = expectedKeys.filter((n) => !tableKeys.has(n))
  const phantom = [...tableKeys].filter((n) => !global.has(n))
  assert.deepEqual({ missing, phantom }, { missing: [], phantom: [] },
    `package alias tables out of sync — missing: [${missing}], phantom: [${phantom}]`)
  const wrong = [...tables].filter(([k, v]) => map.get(k) !== v)
  assert.deepEqual(wrong, [], `package tables must agree with the census map, offenders: ${JSON.stringify(wrong)}`)
})

test("p2: the alias-aware seams are actually wired (source pins on the four filter sites + the summon)", () => {
  const indexSrc = fs.readFileSync(path.join(PKG, "src", "index.ts"), "utf8")
  // The dormant gate masks both spellings (deny base) while the open surface
  // stays canonical with its aliases pairwise-twinning the twin's openness:
  assert.ok(indexSrc.includes("const deny = TOOL_GATE_DENY_BASE.filter"), "the dormant gate must mask TOOL_GATE_DENY_BASE (both spellings)")
  assert.ok(indexSrc.includes("expandWithAliases(HIVE_DORMANT_OPEN_TOOLS)"), "the dormant-open surface must carry its alias twins pairwise")
  // The standing partitions (dreamtime + hivemind) mask both spellings:
  assert.ok(indexSrc.includes("expandWithAliases(\n      this.hivemind === false") ||
           /expandWithAliases\(\s*this\.hivemind === false/.test(indexSrc) ||
           indexSrc.split("expandWithAliases(").length >= 4,
    "the standing partitions must expand both spellings (gate + /dream toggle share the helper)")
  // The dispatched-child filters (builtin deny + one-shot allow) expand at the
  // single apply-site:
  assert.ok(indexSrc.includes("expandToolFilter(\n        this.dispatchToolFilters.get(sessionId)") ||
           /expandToolFilter\(\s*this\.dispatchToolFilters\.get/.test(indexSrc),
    "dispatch filters must expand at the apply-site (old-name ledger records included)")
  // The summoned lifecycle pairs ride ONE combined disposer:
  assert.ok(indexSrc.includes("disposer = registerWithHelmAlias(\n      agentCtx.tools,") ||
           /registerWithHelmAlias\(\s*agentCtx\.tools/.test(indexSrc),
    "registerLifecycleTool must register the helm_* twin on the SAME definition")
})

test("p2: every standing-partition name has an alias twin (the expansion is total)", () => {
  const map = collectHelmAliasMap()
  const dreamtime = collectDreamtimePartition()
  const hivemind = collectHivemindPartition()
  for (const n of [...dreamtime, ...hivemind]) {
    assert.ok(map.has(n), `${n} must have a helm_* twin in the census map — else the alias leaks past the standing partition`)
  }
})

// ── P5 naming consolidation legs (BOSON-VISIBILITY-AND-NAMING-PLAN.md §4) ────

// Freeze (still): every census package must paraphrase BOTH compat notes from
// the same P5 wording — the canonical spelling is primary on both sides of
// each pair, and the retirement path is documented where the notes are built.
const P5_NOTE_MARKERS = ["Canonical HELM name for the legacy", "Legacy compat alias of", "P5 alias retirement", "canonical HELM name is primary"]

test("p5: the compat notes carry the canonical-primary wording + retirement path in every census package", () => {
  const pkgs = ["evolution", "board", "tools", "hivemind", "painpoints"]
  for (const pkg of pkgs) {
    const has = (needle) => {
      let seen = false
      walkTs(path.join(MONOREPO, "packages", pkg, "src"), (file) => {
        if (fs.readFileSync(file, "utf8").includes(needle)) seen = true
      })
      return seen
    }
    for (const marker of P5_NOTE_MARKERS) {
      assert.ok(has(marker), `${pkg}: the P5 note wording is missing "${marker}" — the notes drifted across packages`)
    }
  }
})

// Telemetry (move 2 of the retirement path): every census package appends one
// kind:"tool" record keyed by the INVOKED spelling (exec.name) to the shared
// .helm/hive-usage.jsonl — the data the retirement release will read.
test("p5: every census package wires the naming telemetry (kind:tool, exec.name, shared ledger)", () => {
  const pkgs = ["evolution", "board", "tools", "hivemind", "painpoints"]
  for (const pkg of pkgs) {
    let text = ""
    walkTs(path.join(MONOREPO, "packages", pkg, "src"), (file) => { text += fs.readFileSync(file, "utf8") })
    for (const needle of [`kind: "tool"`, "exec.name || def.name", "hive-usage.jsonl"]) {
      assert.ok(text.includes(needle), `${pkg}: naming telemetry leg "${needle}" missing — the retirement release would lose this package's data`)
    }
  }
})
