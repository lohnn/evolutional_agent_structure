// WI-062 slice 3 — the emitted-bundle guard for the board tab (A7/I-192):
// buffer-level assertions against client.js — server-only code must never reach
// the browser bundle, and the tab's client-side surface markers must ship.
//
// DRIFT-TEST RETIREMENT (2026-11-30): this file previously carried three
// "port drift" tests that byte-compared websrc/{morph,filter,icon,render,…}.ts
// against the upstream opencode tree at src/board-viewer. That tree was DELETED
// 2026-11-27 (the opencode retirement), so the comparisons had been skipping
// quietly forever after — permanent skips are not verification. The provenance
// contract those tests enforced is void; websrc/icon.ts + the .hb-mark CSS in
// render.ts were consciously re-authored 2026-11-30 (the operator-ratified
// compass-rose mark family) under the preserved public API. The upstream-drift
// tests are retired, not re-pointed: there is no upstream any more. The
// emitted-bundle guards below remain live and load-bearing.
import { readFileSync } from "node:fs"
import path from "node:path"
import assert from "node:assert/strict"
import test from "node:test"

const PKG = path.dirname(new URL(import.meta.url).pathname.replace("/test", ""))

// ── A7 / I-192: the EMITTED bundle guard (bytes, not source) ──────────────────

const CLIENT = readFileSync(path.join(PKG, "client.js"), "utf8")

test("emitted client.js: no server-only import forms survive (I-192, byte-level)", () => {
  const forbidden = [
    /from\s*"(node:|bun:)/, // ESM forms
    /require\(\s*"(node:|bun:|fs|path|os|child_process)/, // CJS forms
    /import\(\s*"(node:|bun:)/,
    /board-store/, // the store module must NEVER reach the bundle (its W-044 leak class)
    /@deepseek-ai\//, // framework packages are runtime-module-table only (W-044)
  ]
  for (const rx of forbidden) {
    assert.doesNotMatch(CLIENT, rx, `server-only leak matched ${rx}`)
  }
  // the react seam is the ONLY runtime require the wrapper holds
  const requires = CLIENT.match(/require\(/g) ?? []
  assert.equal(requires.length, 1, "exactly one require — the wrapper's React table read")
})

test("emitted client.js: carries the slice-3 + 3b surface markers", () => {
  assert.ok(CLIENT.includes("__ModuleLoader__.load"), "classic loader registration present")
  assert.match(CLIENT, /__BOARD_ENGINE=/, "engine global assignment present")
  assert.ok(CLIENT.includes("build-badge"), "staleness badge markup present (I-152)")
  assert.ok(CLIENT.includes("filter-corpus"), "filter corpus island present (WI-084)")
  assert.ok(CLIENT.includes("data-col-toggle"), "column collapse strip present")
  assert.ok(CLIENT.includes("hive-board"), "board slot keys present")
  // slice 3b markers (the favicon driver, the drawer, the title pass)
  assert.ok(CLIENT.includes("startFaviconDriver"), "favicon driver exported through the engine global")
  assert.ok(CLIENT.includes("hvb-favicon"), "favicon link id present")
  // slice 3D: the stub was RESOLVED, not renamed — real feed asserts follow
  assert.ok(!CLIENT.includes("attachSessionSurface"), "3B stub gone from the bundle (real feed shipped)")
  assert.ok(CLIENT.includes("/api/hive-board/item"), "item depth route url present")
  assert.ok(CLIENT.includes("hvb-drawer"), "drawer mount present")
  assert.ok(CLIENT.includes("raw-title-chip"), "SHADOW-019 raw title chip present")
  // the drawer + scrim must anchor to document.body (fixed positioning must
  // escape transformed panel ancestors) — asserted as a structural string
  assert.ok(CLIENT.includes("document.body.appendChild"), "drawer body-mount present")
  // slice 3C — the animated panel-head mark (surviving string literals only:
  // internal fn names minify away; CSS keyframe names, class hooks and id
  // prefixes survive the minifier by being string literals)
  assert.ok(CLIENT.includes("hvb-panel-mark"), "panel mark holder present in shell + driver lookup")
  assert.ok(CLIENT.includes('class="hot"'), "rose breathe hooks emitted when animate:true (2026-11-30 rose family)")
  assert.ok(CLIENT.includes('class="dream"'), "dreaming ring rotation hook emitted when animate:true")
  assert.ok(CLIENT.includes("mark-breathe"), "breathe keyframes ship in the style tag")
  assert.ok(CLIENT.includes("mark-spin"), "20s ring-rotation keyframes ship in the style tag")
  assert.ok(CLIENT.includes('idPrefix:"hvbp"'), "panel mark id prefix preserved (caller shape)")
  // slice 3D — the live-activity feed (property names survive minification).
  // NOTE: the per-agent `status === "running"` discriminator lives in the HOST
  // (src/index.ts activityFor) — asserted there by the tab tests; the CLIENT
  // only consumes activity.runningAgents, so that is what guards here.
  assert.ok(CLIENT.includes("runningAgents"), "runningAgents feed read survives minify")
  // slice 3E — the two-tier split (property strings + tier literals survive):
  assert.ok(CLIENT.includes("hiveRunningAgents"), "hiveRunningAgents feed read survives minify")
  assert.ok(CLIENT.includes("#866d3c"), "muted ambient accent present (tier 2 icon color)")
  assert.ok(CLIENT.includes("no HIVE session active"), "ambient tooltip names the tier")
  assert.ok(CLIENT.includes("HIVE agent"), "hive tooltip names the tier")
  assert.ok(CLIENT.includes("may lag one poll cycle"), "as-of poll-lag caveat ships in the tooltip")
})
