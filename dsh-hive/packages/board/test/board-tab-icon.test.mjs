// 2026-11-30 — the compass-rose mark family (operator-ratified candB).
// Geometry-presence tests for websrc/icon.ts (imported DIRECTLY as source via
// node's type stripping — the ws modules are noEmit, bun-bundled into
// client.js, so there is no dist to import; the source is the shipping truth).
//
// What changed vs the retired mesh mark: fullMarkSvg is now the 8-point candle
// rose (4 bold cardinals + 4 thin intercardinals + candB's ring/dream channel)
// and reducedMarkSvg the coarse 4-point favicon rose. The derivation math is
// UNTOUCHED from the WI-062 port — its assertions here are a tripwire, the
// proof lives in the untouched ported edit history.
//
// 2026-11-30 sidebar migration: sidebarMarkSvg joins (the HELM Chart rail row
// drew the coarse rose; the slice-2 kanban rectangle mark was deleted from
// client-main.ts).
//
// 2026-12-02 — the V2 wave (needle pair + centre fix): sidebarMarkSvg is
// REPLACED with the operator-picked V2 needle pair (scratch/naming/sidebar-
// glyph-v2.html → .png) — a transparent, currentColor-structured drawing with
// the two sanctioned channel accents; the old "sidebar == favicon drawing"
// parity claim is retired with the paneled coarse rose (the favicon keeps
// it). In the same pass the rose centre moved cy 30 → 32 (the 2px-high candB
// offset the operator eyeballed) — every coordinate assert below moved with
// it, and a dedicated no-cy=30 guard pins the fix.
import assert from "node:assert/strict"
import test from "node:test"

import {
  BASE_TITLE,
  THEME_COLOR,
  boardTitle,
  deriveIconState,
  faviconHref,
  fullMarkSvg,
  headIconTags,
  iconLabel,
  reducedMarkSvg,
  sidebarMarkSvg,
} from "../websrc/icon.ts"

const ACTIVE = { session: "active", dreaming: false, count: 2 }
const INTERVENE = { session: "intervene", dreaming: false, count: 1 }
const QUIET = { session: "quiet", dreaming: false, count: 0 }
const DREAMING = { session: "quiet", dreaming: true, count: 0 }

const emptySource = {
  items: [],
  board: { sessionOnly: [] },
  actionRequired: {},
  sessionStatus: {},
  dreams: { active: [], history: [], recentArtifacts: [], artifactCounts: {} },
}

const count = (s, rx) => (s.match(rx) ?? []).length

test("full mark: the 8-point rose ships (spokes, tips, ring, rivet) — no mesh remnants", () => {
  const s = fullMarkSvg(QUIET)
  // 8 spokes from the (32,32) centre + 8 tips + the centre rivet
  assert.equal(count(s, /<line x1="32" y1="32"/g), 8, "8 spokes drawn")
  assert.equal(count(s, /<polygon points="/g), 8, "8 triangular tips drawn")
  assert.equal(count(s, /<circle cx="32" cy="32" r="2.4"/g), 1, "centre rivet")
  // the dream ring (either state) + the mark's rounded panel canvas
  assert.equal(count(s, /<circle cx="32" cy="32" r="2[23]/g), 1, "one outer ring")
  assert.ok(s.includes('<rect x="4" y="4" width="56" height="56" rx="12"'), "panel canvas kept")
  // the retired mesh drawing must be GONE, not partially overridden
  assert.ok(!s.includes('x1="9" y1="36"'), "old divider line gone")
  assert.match(s, /viewBox="0 0 64 64"/)
})

test("ROSE_LIT_ORDER: cardinals light N→E→S→W with the count; intercardinals stay thin", () => {
  // 1 ⇒ north only, 2 ⇒ +east, 4 (from count 5+ clamp) ⇒ all four cardinals
  const n1 = fullMarkSvg({ ...ACTIVE, count: 1 })
  assert.ok(n1.includes('x2="32" y2="13" stroke="#d29922" stroke-width="1.6"'), "N cardinal lit")
  assert.ok(!n1.includes('x2="51" y2="32" stroke="#d29922"'), "E not yet lit")
  const n2 = fullMarkSvg({ ...ACTIVE, count: 2 })
  assert.ok(n2.includes('x2="51" y2="32" stroke="#d29922" stroke-width="1.6"'), "E cardinal lit")
  const n4 = fullMarkSvg({ ...ACTIVE, count: 99 })
  assert.ok(n4.includes('x2="32" y2="51" stroke="#d29922" stroke-width="1.6"'), "S cardinal lit")
  assert.ok(n4.includes('x2="13" y2="32" stroke="#d29922" stroke-width="1.6"'), "W cardinal lit")
  // intercardinals never light and never take the bold weight
  assert.ok(n4.includes('x2="45" y2="19" stroke="#484f58" stroke-width="1.1"'), "NE thin + unlit")
  // quiet lights nothing — honest-quiet grey spokes AND tips
  const q = fullMarkSvg(QUIET)
  assert.equal(count(q, /stroke="#d29922"/g), 0, "no lit spokes when quiet")
  assert.equal(count(q, /stroke="#484f58"/g), 8, "all 8 spokes at quiet grey")
  assert.equal(count(q, /fill="#484f58"/g), 8, "all 8 tips at quiet grey")
})

test("session accents: red wins, amber active, quiet grey (accentFor through the rose)", () => {
  assert.ok(fullMarkSvg(INTERVENE).includes('x2="32" y2="13" stroke="#f85149"'), "intervene red")
  assert.ok(fullMarkSvg(ACTIVE).includes('x2="32" y2="13" stroke="#d29922"'), "active amber")
  assert.ok(fullMarkSvg(QUIET).includes('x2="32" y2="13" stroke="#484f58"'), "quiet grey")
})

test("dream ring: amber + dashed + bigger when dreaming, structural grey when quiet", () => {
  const d = fullMarkSvg(DREAMING)
  assert.ok(
    d.includes('cy="32" r="23.5" fill="none" stroke="#d29922" stroke-width="2.6" stroke-dasharray="4 3" opacity=".9"'),
    "dreaming ring: amber, dashed, grown",
  )
  const q = fullMarkSvg(QUIET)
  assert.ok(q.includes('cy="32" r="22" fill="none" stroke="#8b949e" stroke-width="1.6" opacity=".6"'), "quiet ring barely on")
  // red wins on TOP while the ring dreams: both channels combine
  const redDream = fullMarkSvg({ ...INTERVENE, dreaming: true })
  assert.ok(redDream.includes('stroke-dasharray="4 3"'), "dream ring shows under intervention")
  assert.ok(redDream.includes('stroke="#f85149"'), "red session channel untouched by dreaming")
})

test("animate hooks: class=\"hot\" on lit spokes+tips and class=\"dream\" on the ring, only when animate", () => {
  const plain = fullMarkSvg({ ...ACTIVE, dreaming: true }) // animate defaults false
  assert.ok(!plain.includes('class="'), "no hooks without animate (favicon-safe)")
  const anim = fullMarkSvg({ ...ACTIVE, dreaming: true, count: 2 }, { animate: true })
  // lit: N + E spokes (2 lines) + their 2 tips = 4 hot hooks; unlit stay classless
  assert.equal(count(anim, /class="hot"/g), 4, "hot on each lit spoke + tip")
  assert.ok(anim.includes('class="dream"'), "ring carries the dream hook while dreaming")
  const animQuietDreamless = fullMarkSvg(QUIET, { animate: true })
  assert.ok(!animQuietDreamless.includes('class="dream"'), "no dream hook without dreaming")
  assert.ok(!animQuietDreamless.includes('class="hot"'), "no hot hooks when quiet")
})

test("reduced mark: 4-point coarse rose, no thin spokes, ring — favicon hrefs state-differentiated", () => {
  const r = reducedMarkSvg(QUIET)
  assert.equal(count(r, /<line x1="32" y1="32"/g), 4, "4 coarse points")
  assert.equal(count(r, /stroke-width="5"/g), 4, "uniform bold spokes (≥1px raster at 16px)")
  assert.ok(!/stroke-width="1\.[01]"/.test(r), "no thin full-mark spoke weights in the reduced tier")
  assert.ok(r.includes('cy="32" r="18" fill="none" stroke="#8b949e" stroke-width="2.6" opacity=".55"'), "quiet ring")
  const d = reducedMarkSvg(DREAMING)
  assert.ok(d.includes('cy="32" r="19.5" fill="none" stroke="#d29922" stroke-width="3.6" stroke-dasharray="5 3" opacity=".95"'), "dream ring bolder")
  assert.ok(d.includes('r="19.5"'), "dream ring grown")
  // favicon channel differentiation at every seam the tab can sit in
  assert.notEqual(faviconHref(QUIET), faviconHref(DREAMING), "dreaming changes the favicon")
  assert.notEqual(faviconHref(QUIET), faviconHref(ACTIVE), "active changes the favicon")
  assert.notEqual(faviconHref(ACTIVE), faviconHref(INTERVENE), "intervention changes the favicon")
})

test("count channel + identity: title carries the count, favicon tag pairs stay intact", () => {
  assert.equal(BASE_TITLE, "HELM Chart — mission control")
  assert.equal(boardTitle(ACTIVE), "(2) HELM Chart — mission control")
  assert.equal(boardTitle(QUIET), BASE_TITLE)
  assert.ok(headIconTags(QUIET).includes(`href="${faviconHref(QUIET)}"`), "head tag carries the favicon href")
  assert.ok(headIconTags(QUIET).includes(`<meta name="theme-color" content="${THEME_COLOR}">`))
  assert.match(iconLabel(INTERVENE), /^intervention required/)
  assert.match(iconLabel(DREAMING), /· dreaming$/)
})

// ── the centre fix (2026-12-02): the rose moved cy 30 → 32, in ONE truth ──────

test("centre fix: nothing draws at cy=30 any more — full/reduced/sidebar all hang off ROSE (32,32)", () => {
  for (const [name, s] of [
    ["full", fullMarkSvg(QUIET)],
    ["reduced", reducedMarkSvg(QUIET)],
    ["sidebar", sidebarMarkSvg(QUIET)],
  ]) {
    assert.ok(!s.includes('cy="30"'), `${name}: no 2px-high offset left`)
    assert.ok(!s.includes('y1="30"'), `${name}: no 2px-high spoke origin left`)
  }
  assert.ok(fullMarkSvg(QUIET).includes('<line x1="32" y1="32"'), "full rose hangs off (32,32)")
  assert.ok(reducedMarkSvg(QUIET).includes('<line x1="32" y1="32"'), "reduced rose hangs off (32,32)")
  // the full mark's points moved WITH the centre (offsets off ROSE): N 11→13, S 49→51
  const pts = fullMarkSvg(QUIET)
  assert.ok(pts.includes('x2="32" y2="13"'), "N tip at 13 (not 11)")
  assert.ok(pts.includes('x2="32" y2="51"'), "S tip at 51 (not 49)")
})

// ── the sidebar tier (2026-12-02): the rail row draws the V2 needle pair ──────

// Every hex the family is allowed to paint with (the icon.ts palette C) — the
// sidebar tier may introduce ZERO new colours (module rule).
const FAMILY_HEXES = new Set([
  "#0d1117", "#161b22", "#30363d", "#484f58", "#8b949e", "#d29922", "#f85149",
])
const onlyFamilyColours = (s) =>
  [...s.matchAll(/#[0-9a-f]{6}/g)].map((m) => m[0]).every((h) => FAMILY_HEXES.has(h))

test("sidebar glyph: V2 needle pair — transparent, exact geometry, no fill rect, size honoured", () => {
  const s = sidebarMarkSvg(QUIET, { size: 18 })
  // transparency: no panel frame, no fill rect — strokes/shapes only (the
  // sidebar supplies the tint)
  assert.ok(!s.includes("<rect"), "no fill rect — the 2026-11-30 panel canvas is GONE")
  // the needle pair, byte-exact against the ratified harness
  // (scratch/naming/sidebar-glyph-v2.html fn v2)
  assert.equal(count(s, /<polygon points="/g), 2, "the needle pair, exactly")
  assert.ok(s.includes('<polygon points="56,32 32,37 8,32 32,27"'), "E-W needle exact (thin)")
  assert.ok(s.includes('<polygon points="32,8 37,32 32,56 27,32"'), "N-S needle exact (long)")
  // ring + hollow centre, centred at (32,32) — the centre fix landed here too
  assert.equal(count(s, /<circle /g), 2, "ring + hollow centre, exactly")
  assert.ok(s.includes('<circle cx="32" cy="32" r="22"'), "ring r=22 centred")
  assert.ok(
    s.includes('<circle cx="32" cy="32" r="3.5" fill="transparent" stroke="currentColor" stroke-width="2.5"'),
    "hollow centre: transparent fill, stroked on the accent",
  )
  assert.match(s, /viewBox="0 0 64 64"/)
  assert.ok(s.includes('width="18" height="18"'), "intrinsic size honoured (slot hands 16/18)")
  assert.ok(sidebarMarkSvg(QUIET).includes('width="20" height="20"'), "default 20 — the slot's real size")
  assert.ok(!s.includes("class="), "static by rule — no animation hooks in the rail")
  // palette discipline: structure = currentColor (no grey hexes AT ALL in this
  // tier); the only hexes allowed are the sanctioned channel accents
  assert.ok(!s.includes("#484f58") && !s.includes("#8b949e"), "structure is currentColor — no grey hexes")
  assert.ok(onlyFamilyColours(s), "zero new colours")
})

test("sidebar channels: intervene red needle+centre, dreaming amber dashed ring, quiet currentColor", () => {
  const q = sidebarMarkSvg(QUIET)
  assert.ok(
    q.includes('<polygon points="32,8 37,32 32,56 27,32" fill="currentColor" opacity=".95"'),
    "N-S needle at structure when quiet",
  )
  assert.ok(
    q.includes('<polygon points="56,32 32,37 8,32 32,27" fill="currentColor" opacity=".8"'),
    "E-W needle is ALWAYS structure",
  )
  assert.ok(q.includes('stroke="currentColor" stroke-width="3.5" opacity=".75"'), "quiet structure ring .75")
  assert.ok(q.includes('stroke="currentColor" stroke-width="2.5"'), "centre accent = currentColor when quiet")
  const r = sidebarMarkSvg(INTERVENE)
  assert.ok(
    r.includes('points="32,8 37,32 32,56 27,32" fill="#f85149"'),
    "N-S needle RED under intervention — the sanctioned accent",
  )
  assert.ok(r.includes('stroke="#f85149" stroke-width="2.5"'), "centre accent red under intervention")
  // structure is unchanged by the session channel — intervene only repaints
  // the needle + centre (the brief: unchanged structure)
  assert.ok(r.includes('stroke="currentColor" stroke-width="3.5" opacity=".75"'), "intervene ring = unchanged structure")
  assert.ok(r.includes('points="56,32 32,37 8,32 32,27" fill="currentColor"'), "E-W stays structure under intervention")
  const d = sidebarMarkSvg(DREAMING)
  assert.ok(
    d.includes('stroke="#d29922" stroke-width="3.5" stroke-dasharray="7 5"'),
    "dream ring: amber + dashed — the other sanctioned accent",
  )
  assert.ok(
    !d.includes('stroke-dasharray="7 5" opacity'),
    "dream ring carries NO opacity attribute — already loud",
  )
  assert.ok(d.includes('stroke="#d29922" stroke-width="2.5"'), "centre accent amber while dreaming")
  // red wins when both channels are hot (TOP+BOTTOM combine)
  const redDream = sidebarMarkSvg({ ...INTERVENE, dreaming: true })
  assert.ok(redDream.includes('stroke="#d29922" stroke-width="3.5" stroke-dasharray="7 5"'), "dream ring under intervention")
  assert.ok(redDream.includes('stroke="#f85149" stroke-width="2.5"'), "red wins the centre accent")
  assert.ok(redDream.includes('fill="#f85149"'), "red needle under intervention")
})

test("sidebar `active`: firms ONLY the structural ring (.75→.95 — same currentColor, channels untouched)", () => {
  const off = sidebarMarkSvg(QUIET, { active: false })
  const on = sidebarMarkSvg(QUIET, { active: true })
  assert.ok(off.includes('stroke="currentColor" stroke-width="3.5" opacity=".75"'), "inactive ring dim")
  assert.ok(on.includes('stroke="currentColor" stroke-width="3.5" opacity=".95"'), "active ring firmed, same currentColor")
  assert.equal(off.replace('opacity=".75"', 'opacity=".95"'), on, "active changed nothing but the ring")
  // the dreaming ring is a channel — it must not bend to selection (already loud)
  assert.equal(
    sidebarMarkSvg(DREAMING, { active: true }),
    sidebarMarkSvg(DREAMING, { active: false }),
    "dreaming ring untouched by active",
  )
  assert.ok(
    sidebarMarkSvg(DREAMING, { active: true }).includes(
      'stroke="#d29922" stroke-width="3.5" stroke-dasharray="7 5"',
    ),
    "dream ring stays amber, dashed",
  )
  // the red needle + red centre are channels — selection never repaints THEM
  // (the intervene ring is structure, so `active` firms it like the quiet one)
  const iOff = sidebarMarkSvg(INTERVENE, { active: false })
  const iOn = sidebarMarkSvg(INTERVENE, { active: true })
  assert.ok(iOff.includes('stroke="currentColor" stroke-width="3.5" opacity=".75"'), "intervene ring = unchanged structure (.75)")
  assert.ok(iOn.includes('stroke="currentColor" stroke-width="3.5" opacity=".95"'), "intervene structure ring firms under active too")
  assert.ok(iOn.includes('fill="#f85149" opacity="1"') && iOn.includes('stroke="#f85149" stroke-width="2.5"'), "red needle + red centre untouched by active")
  assert.ok(onlyFamilyColours(on), "active introduces zero new colours")
})

test("sidebar tier is its OWN drawing now: the needle pair is NOT the favicon's coarse rose", () => {
  // the 2026-11-30 "byte-identical to the favicon" parity claim retired with
  // the paneled coarse rose: V2 has no rect, no rose spokes, its own geometry
  for (const icon of [QUIET, ACTIVE, INTERVENE, DREAMING]) {
    assert.notEqual(sidebarMarkSvg(icon, { size: 64 }), reducedMarkSvg(icon), JSON.stringify(icon))
  }
  assert.ok(!sidebarMarkSvg(QUIET).includes('stroke-width="5"'), "no coarse-rose 5-unit spokes at the rail")
  assert.ok(sidebarMarkSvg(QUIET).includes("<polygon"), "needle polygons present")
})

// ── derivation tripwire: the rose did not touch deriveIconState ───────────────

test("deriveIconState unchanged: intervene ⇐ awaiting*, active ⇐ busy/retry, quiet = absence, dreaming ⇐ dreams.active", () => {
  const src = (extra) => ({ ...emptySource, ...extra })
  // one session waiting on the user, one busy: red wins, busy not counted
  let s = deriveIconState(
    src({
      actionRequired: { s1: { awaitingQuestion: true, awaitingPermission: false, permissionCount: 0, questionCount: 1, questionHeader: "" } },
      sessionStatus: { s2: "busy" },
      items: [
        { owner_session: "s1" },
        { owner_session: "s2" },
        { owner_session: null }, // unowned: paints nothing
      ],
    }),
  )
  assert.deepEqual(s, { session: "intervene", dreaming: false, count: 1 })
  // retry is still work in flight → active, amber. The retrying session must
  // BE on the board (board-scoped ids): a status for an unknown session is
  // exactly the absence-of-evidence case, and stays quiet.
  s = deriveIconState(src({ board: { sessionOnly: [{ id: "s9" }] }, sessionStatus: { s9: "retry" } }))
  assert.equal(s.session, "active")
  assert.equal(s.count, 1)
  // permission prompt = intervention too (and must be on the board — see above)
  s = deriveIconState(src({ board: { sessionOnly: [{ id: "sx" }] }, actionRequired: { sx: { awaitingQuestion: false, awaitingPermission: true, permissionCount: 2, questionCount: 0, questionHeader: "" } } }))
  assert.equal(s.session, "intervene")
  // absence-of-evidence is quiet, never idle (W-097)
  s = deriveIconState(emptySource)
  assert.deepEqual(s, { session: "quiet", dreaming: false, count: 0 })
  // dream channel rides dreams/active/, exactly like the DREAMING badge
  s = deriveIconState({ ...emptySource, dreams: { ...emptySource.dreams, active: [{}] } })
  assert.deepEqual(s, { session: "quiet", dreaming: true, count: 0 })
  // session-only cards count toward the channels
  s = deriveIconState(src({ board: { sessionOnly: [{ id: "sonly" }] }, sessionStatus: { sonly: "busy" } }))
  assert.deepEqual(s, { session: "active", dreaming: false, count: 1 })
})
