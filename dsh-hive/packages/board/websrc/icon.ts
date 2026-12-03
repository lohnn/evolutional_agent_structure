/**
 * WEB PORT PROVENANCE (WI-062 slice 3, 2026-09-19)
 * copied-from: web/icon.ts @ 06a5c44-clean
 * deltas at port: the three upstream `import type` lines (action-required,
 * session-status, state) merged into one redirect: ./data/types.js (types-only
 * copy, websrc/data/types.ts).
 *
 * RE-AUTHORED GEOMETRY (operator-ratified, 2026-11-30): the upstream mark
 * family (mesh / strata) is superseded by the compass-rose family picked by
 * the operator from the validated showcase (scratch/naming/chart-icon-
 * showcase.html, candidate B; the sidebar-tuned reduced draft in chart-icon-
 * sidebar.html drawB). The upstream opencode source was RETIRED 2026-11-27
 * (src/ deleted), so the normalized byte-identity drift contract is VOID —
 * the drift test's upstream comparisons were retired with it (emitted-bundle
 * guards in that file remain live). The DERIVATION below is untouched from
 * the port; only the geometry and its documentation were replaced.
 *
 * 2026-12-02 (the V2 wave): the SIDEBAR tier is superseded again — the
 * operator picked the V2 needle pair (scratch/naming/sidebar-glyph-v2.html,
 * ratified render sidebar-glyph-v2.png): a transparent, currentColor-
 * structured compass-needle drawing that replaces the paneled coarse rose at
 * the rail. In the same pass the rose centre moved cy 30 → 32 — the operator
 * eyeballed the 2px-high offset (candB drew the rose high), and the favicon +
 * panel-head mark re-centre with it: every point table below is now OFFSETS
 * from the ONE ROSE const, so the centre lands in a single truth.
 */
/**
 * hive-board's icon identity — a two-tier mark family, plus the derivation that
 * makes it a live status surface. Two rose tiers + a third, sidebar-specific
 * drawing: the page-header mark (full tier), the favicon (reduced tier), and
 * since 2026-12-02 the HELM Chart row glyph in the dsh sidebar rail (the V2
 * needle pair — its own transparent, currentColor-structured drawing, NOT a
 * rose tier; see sidebarMarkSvg). The 2026-11-30 migration briefly let the
 * rail draw the coarse rose; the operator picked the needle design from the
 * V2 showcase and the sidebar tier moved out of the rose family.
 *
 * ── BROWSER-SAFE (I-192 bundle boundary) ────────────────────────────────────
 * Pure string/geometry math with type-only imports. render.ts (shared) and
 * client.ts (browser) both pull from here; nothing in this module touches node
 * APIs, the filesystem, or the network.
 *
 * ── Two rose tiers + the needle drawing, NOT one icon scaled ────────────────
 * The full rose turns to mush below ~32px (the thin intercardinal points and
 * the ring's dash smear first — same verified-against-real-screenshots rule
 * that retired the old mesh at favicon size; see scratch/favicon-states/).
 * So the family ships DIFFERENT drawings on the same 64×64 viewBox:
 *
 *   fullMarkSvg()    — 180px+ (and the page header): the 8-point compass rose
 *                      drawn by the showcase candB — 4 bold cardinal points +
 *                      4 thin intercardinals — circled by the outer dream ring.
 *   reducedMarkSvg() — 16/32px (the favicon): the same idea drawn coarsely —
 *                      4 uniform-weight cardinal points + one bold ring (the
 *                      sidebar-tuned draft). No thin spokes in this tier: at
 *                      16px a hairline rasterises out of existence, so every
 *                      stroke stays at or above ~1px raster weight.
 *   sidebarMarkSvg() — 16/18/20px (the dsh sidebar rail row): the V2 NEEDLE
 *                       pair (operator-picked from sidebar-glyph-v2.png) — a
 *                       transparent, currentColor-structured compass needle
 *                       with the two sanctioned channel accents. Its own
 *                       drawing: no panel frame, no rose spokes.
 *
 * The rose geometry is candB's, kept as-shown (points, tip sweep, ring weights)
 * from the showcase the operator signed off — re-centred 2026-12-02: candB
 * drew the rose 2px high (cy=30), the whole drawing now hangs off ROSE at
 * (32,32), and both rose tiers are canvas-centred. The rounded panel frame
 * the ROSE tiers sit in is the mark family's canvas, carried over from the
 * ported drawing; the sidebar needle tier has none (the sidebar supplies the
 * tint).
 *
 * ── TWO independent additive channels ───────────────────────────────────────
 * The whole semantic fits in two places, and they combine freely:
 *
 *   TOP    (the rose spokes + their tips) = SESSION state
 *            #484f58 quiet → #d29922 sessions active → #f85149 intervention
 *            required. Red ALWAYS wins over amber: it is the only colour that
 *            should make someone turn their head. ("quiet" is the dim tier the
 *            design calls idle — see SessionChannel for why the code refuses
 *            that word.)
 *   BOTTOM (the outer ring)               = DREAM state
 *            barely-on structural grey → #d29922 (bigger, bolder, dashed)
 *            while a dream is DREAMING.
 *
 * (On the sidebar needle tier the same two channels land on different parts:
 * TOP = the N-S needle + the hollow centre accent, BOTTOM = the ring — red
 * still always wins.)
 *
 * There is deliberately no third channel — it collapses at 16px.
 *
 * ── Two things that are NOT here, on purpose (empirically settled) ──────────
 *  • NO ANIMATED FAVICON. Background tabs clamp timers to ~1fps and
 *    Chrome/Safari don't animate SVG favicons at all; the frame-to-frame delta
 *    was invisible at 16px anyway. The favicon is static. (The HEADER mark may
 *    animate — that's CSS on a real element, see render.ts, gated behind
 *    prefers-reduced-motion.)
 *  • NO ANIMATED SIDEBAR GLYPH. The sidebar re-renders on every shell render
 *    (panel switch, list change — the factory is called fresh each time), so
 *    animation could not keep steady pacing there anyway; the rail glyph is
 *    static. The family's one animated surface stays the header mark.
 *  • NO COUNT IN THE ICON. ×1 and ×3 lit points are pixel-identical at 16px.
 *    The count channel lives in document.title instead — `(2) HELM Chart …`.
 *
 * Palette is GitHub Primer dark, the same hexes render.ts already uses. No new
 * colours are invented here — the rose's sanctioned extra-grey slot went
 * unused: unlit spokes reuse #484f58, the quiet ring reuses #8b949e (the old
 * divider's structural grey, no longer a channel colour).
 */
import type { ActionRequired, BoardState, SessionStatusKind } from "./data/types.js"

// ── Palette (Primer dark — mirrors the hexes already in render.ts's CSS) ─────

const C = {
  /** Page background — also the <meta name="theme-color"> value. */
  field: "#0d1117",
  panel: "#161b22",
  border: "#30363d",
  edge: "#30363d",
  /** Dim node / dim dot — the "idle session" colour. */
  node: "#484f58",
  /** Dim strata / dim block — the "idle dream" colour (legacy names; the hex
   *  now also paints nothing structurally — kept so the palette stays settled). */
  strata: "#30363d",
  divider: "#8b949e",
  amber: "#d29922",
  red: "#f85149",
} as const

/** Exported for the theme-color meta tag so the hex is stated exactly once. */
export const THEME_COLOR = C.field

// ── Geometry (the compass rose — showcase candB, operator-approved) ─────────

/**
 * The rose centre — canvas-centred (32,32) as of the 2026-12-02 centering fix.
 * candB drew the rose 2px high (cy=30); the operator eyeballed the offset, and
 * the fix landed HERE, in one truth: every point table below is centre-relative
 * offsets, so the full mark, the favicon rose and the panel-head mark all move
 * with this const and nothing compensates elsewhere.
 */
const ROSE = { cx: 32, cy: 32 } as const

/**
 * The 8 points of the full rose, clockwise from N, as centre-relative OFFSETS:
 * the 4 cardinal arms (length 19 — the BOLD spokes) interleaved with the 4
 * intercardinals (offset 13,13 — the THIN spokes). candB's exact table,
 * re-expressed as offsets when the centre moved to (32,32) so ROSE above stays
 * the one truth the whole drawing hangs off (absolute points: ROSE + offset).
 */
const ROSE_PTS: ReadonlyArray<readonly [number, number]> = [
  [0, -19],
  [13, -13],
  [19, 0],
  [13, 13],
  [0, 19],
  [-13, 13],
  [-19, 0],
  [-13, -13],
].map(([dx, dy]): readonly [number, number] => [ROSE.cx + dx, ROSE.cy + dy])

/** Stroke width by point kind: cardinals (even index) bold, intercardinals thin. */
function roseSpokeW(i: number): number {
  return i % 2 ? 1.1 : 1.6
}

/**
 * A point's triangular tip as an SVG polygon: apex on the point, base corners
 * at 45% back along the spoke, swept ±0.22 rad — candB's sweep, unchanged.
 * (Filled polygons rasterise cleaner than hairline strokes at small sizes.)
 */
function roseTip([x, y]: readonly [number, number]): string {
  const { cx, cy } = ROSE
  const dx = x - cx
  const dy = y - cy
  const r2 = (v: number): number => Math.round(v * 100) / 100
  return (
    `${x},${y} ` +
    `${r2(cx + dx * 0.45 + dy * 0.22)},${r2(cy + dy * 0.45 - dx * 0.22)} ` +
    `${r2(cx + dx * 0.45 - dy * 0.22)},${r2(cy + dy * 0.45 + dx * 0.22)}`
  )
}

/**
 * Which rose spokes light up as the active-session count climbs, and in what
 * order. The 4 BOLD cardinal points, taken clockwise N → E → S → W: count 1
 * lights north, then the lit set grows clockwise — the rose visibly "winds up"
 * the way the old mesh's LIT_ORDER lit nodes in a signed-off composition.
 * Purely a full-mark richness detail: the count is NOT readable at favicon
 * size, which is exactly why it also lands in the title (see boardTitle).
 */
const ROSE_LIT_ORDER = [0, 2, 4, 6] as const

// ── The icon state (the two channels + the title-only count) ────────────────

/**
 * TOP channel. Red always wins over amber.
 *
 * The dim tier is named `quiet`, NOT `idle`, and the distinction is load-
 * bearing (W-097). `GET /session/status` OMITS idle sessions entirely — idle
 * never appears as a literal entry despite being in the SDK's typed union. So
 * a session missing from that map is *unknown / no-signal*, not idle. `quiet`
 * means exactly "the board has nothing to report", which is what a dim spoke
 * honestly conveys; calling it `idle` invites the next editor to write
 * `if (status === "idle")` and turn an absence into a positive claim. Nothing
 * in this module ever reads `"idle"` as evidence of anything.
 */
export type SessionChannel = "quiet" | "active" | "intervene"

export interface IconState {
  /** TOP channel — the rose spokes (full mark) / the coarse 4-point rose (reduced). */
  session: SessionChannel
  /** BOTTOM channel — the outer ring on both tiers. */
  dreaming: boolean
  /**
   * The COUNT channel — title-only, never drawn. Counts whatever the top
   * channel is currently showing: sessions needing intervention when
   * `session === "intervene"`, otherwise sessions actively processing. 0 when
   * quiet (no title prefix).
   */
  count: number
}

/** The accent hex the TOP channel paints with. */
function accentFor(session: SessionChannel): string {
  return session === "intervene" ? C.red : session === "active" ? C.amber : C.node
}

/** Human-readable channel state, for tooltips / accessible names. */
export function iconLabel(icon: IconState): string {
  const top =
    icon.session === "intervene"
      ? `intervention required${icon.count > 1 ? ` (${icon.count} sessions)` : ""}`
      : icon.session === "active"
        ? `${icon.count} session${icon.count === 1 ? "" : "s"} active`
        : // Deliberately not the word "idle" — see SessionChannel. We know only
          // that nothing is reporting, which is not the same as knowing all is
          // quiet on the server.
          "no active sessions reported"
  return icon.dreaming ? `${top} · dreaming` : top
}

// ── Derivation: read the two channels off the state we already publish ──────

/**
 * The subset of BoardState the icon derives from. Deliberately narrow so it is
 * obvious this adds NO new source of truth (the project's ground-truth
 * principle): every field here is already fetched, already rendered as a badge
 * somewhere on the board, and already shipped in /api/state.
 */
export type IconSource = Pick<
  BoardState,
  "items" | "board" | "actionRequired" | "sessionStatus" | "dreams"
>

/**
 * Every session id the board can currently paint a badge for: each work item's
 * owning coordinator session (any column — Done cards render badges too) plus
 * the unclaimed session-only cards.
 *
 * Scoping to THIS set (rather than every id in the global actionRequired /
 * sessionStatus maps) keeps the favicon honest: it lights for exactly the
 * sessions the board is showing you. Those maps are workspace-global, so an
 * unrelated non-HIVE chat awaiting a permission prompt must not turn the tab
 * red — it isn't on the board, and the board is the thing the tab represents.
 *
 * Freshness (I-187): `items` is re-read per request, so every WI card's owning
 * session is current. `board.sessionOnly` is built from the bootstrap-only
 * session mirror, so a brand-new UNCLAIMED session can't contribute until the
 * viewer restarts — the same limitation the board's own session-only column
 * already has, not a new one introduced here. It doesn't stale the FLAGS: those
 * are looked up fresh from the per-tick actionRequired / sessionStatus maps, so
 * the icon lights and clears in real time for every id it does know. In
 * practice every awakened session also auto-registers a work item, so the WI
 * path covers it.
 */
function boardSessionIds(state: IconSource): string[] {
  const ids = new Set<string>()
  for (const item of state.items) {
    if (item.owner_session) ids.add(item.owner_session)
  }
  for (const card of state.board.sessionOnly) {
    if (card.id) ids.add(card.id)
  }
  return Array.from(ids)
}

/**
 * Collapse the live board state into the two channels + the count.
 *
 * TOP channel:
 *   • intervene ⇐ any board session with `awaitingQuestion || awaitingPermission`
 *     (WI-043) — the same signal that paints the pulsing action badge on a card.
 *   • active    ⇐ any board session whose live status is `busy` or `retry`
 *     (WI-044). `retry` is still work in flight, not a user prompt, so it stays
 *     amber.
 *   • quiet     ⇐ otherwise — i.e. NOTHING reported, which is all we know.
 *
 * We only ever count POSITIVE evidence. A session absent from sessionStatus
 * contributes nothing, because `/session/status` omits idle sessions entirely
 * (W-097) — absence there is unknown, not idle, and unknown must never be
 * upgraded into a claim (W-030 / SNG-046). The happy consequence is that an
 * unreachable backend empties both maps and degrades to the dim mark: no
 * indicator, never a crash, and never a false alarm.
 *
 * BOTTOM channel: `dreams.active.length > 0` — the dreams/active/ vs
 * dreams/history/ split (loadDreamVitals), which is the same directory-based
 * read the board's own dream linkage keys off, and literally the same predicate
 * renderBoardBody uses to print the DREAMING badge in the Active-dream panel.
 * The icon therefore cannot disagree with the page it sits above.
 */
export function deriveIconState(state: IconSource): IconState {
  const ids = boardSessionIds(state)

  let intervening = 0
  let active = 0
  for (const id of ids) {
    const ar: ActionRequired | undefined = state.actionRequired[id]
    if (ar && (ar.awaitingQuestion || ar.awaitingPermission)) {
      intervening++
      continue // red wins; don't also count this one as merely "active"
    }
    const status: SessionStatusKind | undefined = state.sessionStatus[id]
    if (status === "busy" || status === "retry") active++
  }

  const session: SessionChannel =
    intervening > 0 ? "intervene" : active > 0 ? "active" : "quiet"

  return {
    session,
    dreaming: state.dreams.active.length > 0,
    count: intervening > 0 ? intervening : active,
  }
}

// ── The full mark (180px+, and the page header) ─────────────────────────────

/**
 * The full mark: panel frame + the 8-point compass rose (top channel) +
 * the outer dream ring (bottom channel).
 *
 * @param icon   the derived channel state
 * @param opts.idPrefix  legacy namespace knob, RETAINED for caller-shape
 *                       stability (the old mark's clipPath id namespacing);
 *                       the rose clips nothing, so it is accepted and unused.
 * @param opts.animate   emit the class hooks the page stylesheet can animate:
 *                       `class="hot"` on every lit spoke + lit tip, and
 *                       `class="dream"` on the ring while dreaming. Off for
 *                       the favicon (external CSS can't reach a data: URI, and
 *                       the bytes would be dead weight).
 * @param opts.size      intrinsic width/height; omit for a viewBox-only,
 *                       scale-to-fit SVG.
 */
export function fullMarkSvg(
  icon: IconState,
  opts: { idPrefix?: string; animate?: boolean; size?: number; title?: string } = {},
): string {
  const { idPrefix = "hbf", animate = false, size, title } = opts
  void idPrefix // retained (see doc above) — the rose has no internal ids
  const accent = accentFor(icon.session)

  // Which spokes are lit — see ROSE_LIT_ORDER. Never more than the rose has.
  const litCount =
    icon.session === "quiet" ? 0 : Math.min(Math.max(icon.count, 1), ROSE_LIT_ORDER.length)
  const lit = new Set<number>(ROSE_LIT_ORDER.slice(0, litCount))
  const hotCls = animate ? ' class="hot"' : ""

  // Ring first (it sits behind the rose) — the DREAM channel, candB's ring
  // treatment: bigger, amber and dashed while dreaming; barely-on and quiet
  // otherwise. `class="dream"` is the page-CSS rotation hook (render.ts).
  const ring = icon.dreaming
    ? `<circle cx="${ROSE.cx}" cy="${ROSE.cy}" r="23.5" fill="none" stroke="${C.amber}" stroke-width="2.6" stroke-dasharray="4 3" opacity=".9"${icon.dreaming && animate ? ' class="dream"' : ""}/>`
    : `<circle cx="${ROSE.cx}" cy="${ROSE.cy}" r="22" fill="none" stroke="${C.divider}" stroke-width="1.6" opacity=".6"/>`

  // The rose: spokes to the centre, then their tips on top, so a lit point
  // reads as one solid dart. Spoke + tip take the accent together when lit —
  // the old mesh's "conducts" treatment, redrawn for the rose.
  let rose = ""
  for (let i = 0; i < ROSE_PTS.length; i++) {
    const on = lit.has(i)
    const [x, y] = ROSE_PTS[i]!
    rose += `<line x1="${ROSE.cx}" y1="${ROSE.cy}" x2="${x}" y2="${y}" stroke="${on ? accent : C.node}" stroke-width="${roseSpokeW(i)}"${on ? hotCls : ""}/>`
  }
  for (let i = 0; i < ROSE_PTS.length; i++) {
    const on = lit.has(i)
    rose += `<polygon points="${roseTip(ROSE_PTS[i]!)}" fill="${on ? accent : C.node}"${on ? hotCls : ""}/>`
  }
  // Centre rivet (candB) — the rose's pivot, not a channel.
  rose += `<circle cx="${ROSE.cx}" cy="${ROSE.cy}" r="2.4" fill="${C.divider}"/>`

  const dims = size ? ` width="${size}" height="${size}"` : ""
  // Labelled → an image with an accessible name; unlabelled → decorative.
  const a11y = title ? ` role="img"` : ` aria-hidden="true"`
  const titleEl = title ? `<title>${title}</title>` : ""

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"${dims}${a11y}>` +
    titleEl +
    `<rect x="4" y="4" width="56" height="56" rx="12" fill="${C.panel}" stroke="${C.border}" stroke-width="1.5"/>` +
    `<g>${ring}${rose}</g>` +
    `</svg>`
  )
}

// ── The reduced mark (16/32px — the favicon; also the sidebar row glyph) ────

/**
 * The coarse rose's 4 cardinal points as centre-relative offsets (±14 N/S,
 * ±12 E/W) — hanging off ROSE like the full tier's table.
 */
const ROSE4_PTS: ReadonlyArray<readonly [number, number]> = [
  [0, -14],
  [12, 0],
  [0, 14],
  [-12, 0],
].map(([dx, dy]): readonly [number, number] => [ROSE.cx + dx, ROSE.cy + dy])

/**
 * The reduced mark: a deliberately DIFFERENT, coarser drawing — a 4-point
 * coarse rose + one ring (the sidebar-tuned draft, drawB). Not the full mark
 * scaled; at 16px the intercardinal points and the ring's dash detail smear.
 *
 * Every stroke here is floored at or above ~1px raster weight at 16px (the
 * 64-viewBox renders at quarter scale, so the floor is stroke-width ≥ 4 for
 * the spokes): no thin spokes in this tier, by rule.
 *
 * The dreaming ring is at a bigger radius as well as amber and dashed, so the
 * bottom channel still reads on a light-background tab strip where the
 * amber/dim contrast is weakest.
 *
 * Since 2026-12-02 the favicon is this tier's ONLY consumer — the sidebar rail
 * moved to the needle design (sidebarMarkSvg), so the old shared-emit knobs
 * (`w`, `ringOpacity`: the sidebar's size + `active` ring treatment) are gone
 * with their caller. Favicon box stays 64, quiet ring stays at .55.
 */
function emitReducedRose(icon: IconState): string {
  const { cx, cy } = ROSE
  const accent = accentFor(icon.session)

  // Count channel: never drawn as distinct weights at 16px (×1 and ×3 are
  // pixel-identical), so the coarse rose lights N → E → S → W up to the count,
  // exactly the full mark's ROSE_LIT_ORDER composition.
  const litCount = icon.session === "quiet" ? 0 : Math.min(Math.max(icon.count, 1), 4)

  // The DREAM ring first (behind the rose): amber, bigger and dashed while
  // dreaming; the quiet ring reuses the structural divider grey, barely on.
  const ring = icon.dreaming
    ? `<circle cx="${cx}" cy="${cy}" r="19.5" fill="none" stroke="${C.amber}" stroke-width="3.6" stroke-dasharray="5 3" opacity=".95"/>`
    : `<circle cx="${cx}" cy="${cy}" r="18" fill="none" stroke="${C.divider}" stroke-width="2.6" opacity=".55"/>`

  let rose = ""
  for (let i = 0; i < ROSE4_PTS.length; i++) {
    const on = i < litCount
    const [x, y] = ROSE4_PTS[i]!
    rose += `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="${on ? accent : C.node}" stroke-width="5"/>`
  }
  for (let i = 0; i < ROSE4_PTS.length; i++) {
    const on = i < litCount
    const [x, y] = ROSE4_PTS[i]!
    const dx = x - cx
    const dy = y - cy
    rose += `<polygon points="${x},${y} ${cx + dx * 0.5 + dy * 0.34},${cy + dy * 0.5 - dx * 0.34} ${cx + dx * 0.5 - dy * 0.34},${cy + dy * 0.5 + dx * 0.34}" fill="${on ? accent : C.node}"/>`
  }
  rose += `<circle cx="${cx}" cy="${cy}" r="2.2" fill="${C.divider}"/>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">` +
    `<rect x="3" y="3" width="58" height="58" rx="13" fill="${C.panel}" stroke="${C.border}" stroke-width="2"/>` +
    ring +
    rose +
    `</svg>`
  )
}

export function reducedMarkSvg(icon: IconState, opts: { idPrefix?: string } = {}): string {
  const { idPrefix = "hbr" } = opts
  void idPrefix // retained for caller-shape stability — nothing to clip here
  return emitReducedRose(icon)
}

/**
 * The SIDEBAR row glyph (superseded AGAIN 2026-12-02 — the V2 wave): the
 * operator picked the V2 NEEDLE PAIR from scratch/naming/sidebar-glyph-v2.png
 * (rendered by sidebar-glyph-v2.html). The drawing below is that ratified
 * geometry exactly — ring → E-W needle → N-S needle → hollow centre, on the
 * same 64×64 viewBox, centred at (32,32) — with precisely TWO sanctioned
 * deltas from the showcase source:
 *
 *  • the base STRUCTURE renders in `currentColor` instead of the harness's
 *    currentColor-family grey hex: ring + E-W needle tint with the dsh
 *    sidebar exactly like its sibling line glyphs. Only the genuinely
 *    channel-bound colours stay hardcoded — the amber dream ring (#d29922)
 *    and the red intervene needle (#f85149), the family's two sanctioned
 *    accents. Zero grey hexes remain in this tier.
 *  • the hollow centre's FILL is `transparent`, not the harness's page-grey
 *    stand-in (#0d1117): hollow means hollow — the sidebar supplies the tint.
 *
 * The two channels land on the needle parts (red always wins):
 *   TOP    = the N-S needle (#f85149 under intervention, else currentColor)
 *            + the hollow centre, stroked on the live accent (red / amber /
 *            currentColor);
 *   BOTTOM = the ring (#d29922, dashed `7 5`, and deliberately WITHOUT an
 *            opacity attribute while dreaming — the harness's loud drawing,
 *            which `active` must never touch).
 *
 * The subtle choices are documented, not implicit:
 *
 *  • `size` (default 20 — the slot's real rail box) is honoured as the SVG's
 *    intrinsic width/height; the slot hands 16 (wide rail) / 18 (collapsed).
 *  • `active` (this row's panel is the open one) is a SELECTION signal, not a
 *    board state, so it may only firm the structural ring: quiet opacity
 *    .75 → .95, same currentColor — subtle only. The needle accents and the
 *    dreaming ring are NEVER touched by `active`: the dream ring is already
 *    loud, and the red needle is the one colour that must make someone turn
 *    their head.
 *  • TRANSPARENT: no panel frame, no fill rect — strokes/shapes only (the
 *    2026-11-30 paneled drawing painted over the sidebar's tint; V2 was
 *    ratified without the frame).
 *  • Static, per the module rule: no class hooks, no animation — the sidebar
 *    re-renders per shell render, and the family's one animated surface stays
 *    the header mark.
 *  • No count channel: the needle pair has no per-session points to light —
 *    ×1 and ×3 would be pixel-identical AND unreadable at rail size. The
 *    count still lives in document.title (boardTitle).
 */
export function sidebarMarkSvg(
  icon: IconState,
  opts: { size?: number; active?: boolean } = {},
): string {
  const size = typeof opts.size === "number" && isFinite(opts.size) ? opts.size : 20
  const active = opts.active === true
  const intervene = icon.session === "intervene"
  // The centre accent: red wins over amber, else the structure colour itself
  // (currentColor rides the sidebar's tint like the rest of the structure).
  const accent = intervene ? C.red : icon.dreaming ? C.amber : "currentColor"

  // BOTTOM channel — the ring. Amber + dashed while dreaming (the ratified
  // treatment, no opacity attribute — already loud); the structure ring is
  // currentColor, and `active`'s ONE knob turns its opacity .75 → .95.
  const ring = icon.dreaming
    ? `<circle cx="32" cy="32" r="22" fill="none" stroke="${C.amber}" stroke-width="3.5" stroke-dasharray="7 5"/>`
    : `<circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="3.5" opacity="${active ? ".95" : ".75"}"/>`

  // TOP channel, E-W half — the thin needle: structural, ALWAYS currentColor.
  const ew = `<polygon points="56,32 32,37 8,32 32,27" fill="currentColor" opacity=".8"/>`
  // TOP channel, N-S half — the long needle: red under intervention, else
  // structure. (The red branch keeps the harness's verbatim `opacity="1"`.)
  const ns =
    `<polygon points="32,8 37,32 32,56 27,32" fill="${intervene ? C.red : "currentColor"}" opacity="${intervene ? "1" : ".95"}"/>`

  // The hollow centre, stroked on the live accent.
  const centre =
    `<circle cx="32" cy="32" r="3.5" fill="transparent" stroke="${accent}" stroke-width="2.5"/>`

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}">` +
    ring +
    ew +
    ns +
    centre +
    `</svg>`
  )
}

// ── Favicon href + document title ───────────────────────────────────────────

/**
 * The favicon as an inline `data:` URI (see the module header in render.ts for
 * why a data URI beats a route here).
 *
 * encodeURIComponent rather than hand-rolled escaping: the payload contains
 * `#` (every hex colour), `<`, `>` and `"`, all of which are either illegal or
 * ambiguous unescaped in a URI. Full percent-encoding is ~1.6KB and provably
 * correct; a "compact" partial escape is neither.
 */
export function faviconHref(icon: IconState): string {
  return "data:image/svg+xml," + encodeURIComponent(reducedMarkSvg(icon))
}

/** Base document title, with no state prefix. */
export const BASE_TITLE = "HELM Chart — mission control"

/**
 * The COUNT channel. `(2) HELM Chart — mission control`.
 *
 * This exists because the icon physically cannot carry it: ×1 and ×3 lit points
 * rasterise to identical pixels at 16px. The number therefore rides the title,
 * where a tab strip will still show it after truncating everything else.
 */
export function boardTitle(icon: IconState): string {
  return icon.count > 0 ? `(${icon.count}) ${BASE_TITLE}` : BASE_TITLE
}

/**
 * The `<link rel="icon">` + `<meta name="theme-color">` pair for a page <head>.
 * Emitted identically by renderPage and renderMessagePage so every response
 * this server produces carries the identity.
 */
export function headIconTags(icon: IconState): string {
  return (
    `<link rel="icon" type="image/svg+xml" href="${faviconHref(icon)}">` +
    `<meta name="theme-color" content="${THEME_COLOR}">`
  )
}
