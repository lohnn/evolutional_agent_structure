/**
 * WEB PORT PROVENANCE (WI-062 slice 3, 2026-09-19)
 * copied-from: web/render.ts @ 06a5c44-clean
 * deltas: import redirects to this package (all `../data/*` → ./data/*, with the
 *   node-only type faces consolidated into data/types.ts); `import type { Notice }` from the
 *   excluded notices.ts replaced by a local structural type; the inline sealed-module type
 *   `import("../../lib/board-transitions").ReattachDecision` re-pointed type-only to this
 *   package ("../src/lib/board-transitions.js"); `export` added to CSS, buildBadge,
 *   boardControlsHtml, kanbanSection + CardCtx; ONE appended tab-facing function
 *   (renderBoardSection, marked TAB ADDITION — also carries the meta line + build badge
 *   the board section needs under dsh).
 * RE-AUTHORED 2026-11-30 (operator-ratified rose mark): only the .hb-mark
 * animation rules in the CSS below were rewritten for the rose family — the
 * old `.lit`/`g.dreaming` hooks became `.hot` (lit spokes+tips, same breathe
 * pulse) and `.dream` (the outer dream ring, a slow 20s spin), still gated
 * behind prefers-reduced-motion in the same block. headerMark's size/jobs are
 * untouched. (The upstream drift test was retired 2026-11-30 — src/ was
 * deleted 2026-11-27, so the byte-identity contract it enforced is void.)
 * drift test: dsh-hive/packages/board/test/board-tab-port.test.mjs (normalized byte-identity)
 */
/**
 * Server-side HTML renderer for the hive-board viewer.
 *
 * No client framework — one self-contained page with inline CSS. Everything it
 * displays comes from BoardState (read from disk); the board's WRITE
 * affordances are plain <form> POSTs to /transitions/*, handled server-side by
 * hive-infra's shared transition module. This renderer itself never writes.
 *
 * NOT read-only, and NOT meta-refresh — both were true of the Phase-1 viewer
 * and are recorded here because the header used to say so: the page now polls
 * /api/state and morphs the live DOM in place (see client.ts), and the board
 * drives create / start / pause / demote / done.
 */
// Runtime imports here MUST stay browser-safe: render.ts is bundled for the
// client (web/client.ts) to power the diff-based poll refresh. The runtime
// deps below resolve to browser-safe modules (thresholds.ts, lineage.ts,
// placeholder-title.ts, recency.ts) — never the barrel files that pull
// node:fs / board-store. Everything else is `import type`, erased by the
// bundler. There IS an emit step for this file even though the plugin as a
// whole has none: client-bundle.ts runs Bun.build over client.ts, and the
// browser-purity guard asserts against that emitted bundle.
import type { BoardState } from "./data/types.js"
import type { Capability } from "./data/types.js"
import { DISSOLVE_THRESHOLD, SPLIT_THRESHOLD } from "./data/thresholds.js"
import type { DreamSummary, RecentArtifact } from "./data/types.js"
import type { BoardColumns } from "./data/board.js"
import type { HivemindMessage } from "./data/types.js"
import type { SessionCard, SessionMirror } from "./data/types.js"
import type { Subtask, WorkItem } from "./data/workitems.js"
import { absorbedLineage, lineageSessions, specRevisions } from "./data/lineage.js"
import { displayTitle } from "./data/placeholder-title.js"
import { recencyKey } from "./data/recency.js"
import { summarizeTodos, type TodoSubState } from "./data/todo-types.js"
import type { ActionRequired } from "./data/types.js"
import type { SessionStatusKind } from "./data/types.js"
import {
  boardTitle,
  deriveIconState,
  fullMarkSvg,
  headIconTags,
  iconLabel,
  type IconState,
} from "./icon"
// notices.ts is EXCLUDED from the port (session-glue module; dead under dsh). The
// Appeal interface it carried is structural — inlined here (documented delta):
type Notice = { at: string; text: string }

function esc(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s
}

function fmtTime(iso: string | null): string {
  if (!iso) return "—"
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace("T", " ").slice(0, 16) + "Z"
}

/**
 * The build-version badge that sits in the top meta line. Renders the SERVER's
 * build SHA (`state.buildSha`). The stale verdict is NOT computed here — the
 * server can't know which bytes the browser's /client.js was built from. The
 * client (client.ts) reads `data-server-sha` after each poll, compares it to
 * its own baked-in SHA, and toggles the stale styling deterministically
 * (W-061). Stable `id="build-badge"` + `data-server-sha` are the client's
 * handle; keep them stable across renders so the morph reuses this node.
 */
export function buildBadge(serverSha: string): string {
  const label = serverSha === "unknown" ? "build unknown" : `build ${esc(serverSha)}`
  // There is no separate board repo any more — the viewer ships inside the HIVE
  // plugin package, so this is the plugin repo's HEAD, which IS the viewer's
  // HEAD. One repo, one version. (config.ts#resolveBuildSha anchors on
  // PACKAGE_ROOT for exactly this reason.)
  const title =
    serverSha === "unknown"
      ? "git unavailable — running build could not be identified"
      : "server build SHA — HEAD of the HIVE plugin repo, which ships this viewer"
  return `<span id="build-badge" class="build-badge" data-server-sha="${esc(serverSha)}" title="${esc(title)}">${label}</span>`
}

// ── Capabilities ─────────────────────────────────────────────────────────────

function energyClass(energy: number | null): string {
  if (energy === null) return "unknown"
  if (energy < DISSOLVE_THRESHOLD) return "dissolve"
  if (energy > SPLIT_THRESHOLD) return "split"
  return "healthy"
}

function capabilityRow(c: Capability): string {
  const cls = energyClass(c.energy)
  const width = c.energy === null ? 0 : Math.max(0, Math.min(100, c.energy))
  const label = c.energy === null ? "?" : String(c.energy)
  const badge =
    cls === "dissolve"
      ? '<span class="badge badge-dissolve" title="below dissolve threshold (&lt;10)">dissolve zone</span>'
      : cls === "split"
        ? '<span class="badge badge-split" title="above split threshold (&gt;90)">split zone</span>'
        : ""
  return `<div class="cap">
    <div class="cap-head">
      <span class="cap-name">${esc(c.name)}</span>
      <span class="cap-domain">${esc(c.domain)}</span>
      ${badge}
      <span class="cap-energy ${cls}">${label}</span>
    </div>
    <div class="bar" title="energy ${label}/100 — dissolve &lt;${DISSOLVE_THRESHOLD}, split &gt;${SPLIT_THRESHOLD}">
      <div class="bar-fill ${cls}" style="width:${width}%"></div>
      <div class="bar-mark" style="left:${DISSOLVE_THRESHOLD}%"></div>
      <div class="bar-mark" style="left:${SPLIT_THRESHOLD}%"></div>
    </div>
    <div class="cap-desc">${esc(truncate(c.description, 160))}</div>
  </div>`
}

// ── Dreams ───────────────────────────────────────────────────────────────────

function dreamRow(d: DreamSummary, active: boolean): string {
  const status = d.status ?? "?"
  const statusCls = status === "DREAMING" ? "dreaming" : status === "COMPLETE" ? "complete" : "unknown"
  return `<tr class="${active ? "active-dream" : ""}">
    <td class="mono">${esc(d.id)}</td>
    <td><span class="status ${statusCls}">${esc(status)}</span></td>
    <td>${d.depth ?? "—"}</td>
    <td>${esc(d.intentionType ?? "—")}</td>
    <td class="intent" title="${esc(d.intention ?? "")}">${esc(truncate(d.intention ?? "—", 110))}</td>
    <td>${d.artifacts.length > 0 ? `<span title="${esc(d.artifacts.join(", "))}">${d.artifacts.length}</span>` : "0"}</td>
    <td class="mono dim">${fmtTime(d.exitTime ?? d.entryTime)}</td>
  </tr>`
}

function recentArtifactRow(a: RecentArtifact): string {
  return `<tr>
    <td class="mono">${esc(a.id)}</td>
    <td><span class="atype atype-${esc(a.type)}">${esc(a.type)}</span></td>
    <td class="mono dim">${esc(a.sourceDream)}</td>
    <td class="intent">${esc(truncate(a.summary, 100))}</td>
  </tr>`
}

// ── Kanban board (Phase 2) ───────────────────────────────────────────────────

type SessionPresence = "exists" | "absent" | "unknown"

function sessionPresence(id: string | null, mirror: SessionMirror): SessionPresence {
  if (!id) return "absent"
  if (!mirror.available) return "unknown"
  return mirror.persistedIds.includes(id) ? "exists" : "absent"
}

/**
 * "Open session" affordance (SCHEMA §1a): a NAVIGATION link only, rendered from
 * a work item's OWN stamped `owner_session` (its own record — I-143/I-144).
 *
 * Enablement trusts the stamped field, NOT the frozen session mirror. Because
 * bind/start only ever stamp a real, runtime-resolved session id (never a
 * self-reported one), the presence of `owner_session` is itself sufficient
 * proof the session exists — so a non-null id always yields a tappable deep
 * link. This is deliberate: the mirror (data/sessions.ts) is a BOOTSTRAP-ONLY
 * SQLite snapshot, computed once at startup and never refreshed (I-187/W-061),
 * and scoped to `directory = workspaceRoot` (excludes cross-project sessions).
 * Gating the link on that snapshot mis-rendered freshly-started and
 * cross-project owners as dead spans even though the session genuinely exists.
 * Reading the live field (SNG-045: the ship's own prow, not the harbormaster's
 * chalk-board) fixes both flavors without any render-time session-API call.
 *
 * The disabled/no-link path is preserved for the genuine no-owner case (`!id`).
 */
function openSessionHtml(id: string | null, guiBaseUrl: string, _mirror: SessionMirror): string {
  if (!id) return ""
  return `<a class="open-link" href="${esc(`${guiBaseUrl}/?session=${id}`)}" target="_blank" rel="noopener" title="open in web GUI">Open ↗</a>`
}

const SUBTASK_ICON: Record<string, string> = {
  completed: "✓",
  in_progress: "▸",
  pending: "○",
  cancelled: "✕",
}

function subtaskLane(subtasks: Subtask[]): string {
  if (subtasks.length === 0) return ""
  const done = subtasks.filter((s) => s.status === "completed").length
  const rows = subtasks
    .map(
      (s) =>
        `<li class="st st-${esc(s.status)}"><span class="st-icon">${SUBTASK_ICON[s.status] ?? "?"}</span>${esc(truncate(s.content, 70))}</li>`,
    )
    .join("")
  return `<div class="lane"><span class="lane-count">${done}/${subtasks.length}</span><ul>${rows}</ul></div>`
}

const TODO_ICON: Record<string, string> = {
  completed: "✓",
  in_progress: "▸",
  pending: "○",
  cancelled: "✕",
}

/**
 * Todo sub-state lane (WI-038): the finer-grained progress WITHIN an In-Progress
 * card — the owning session's live TodoWrite list rendered as a mini progress
 * view. Pure browser-safe render of the `TodoSubState` resolved server-side
 * (data/todos.ts); this function makes NO SDK call (I-192 bundle boundary).
 *
 * Renders a done/total summary bar + the current in-progress todo text, then the
 * full list. Degrades gracefully:
 *  - source "none" or empty ⇒ renders nothing (no owner, no todos, or session
 *    unreachable with no mirror — unknown ≠ wrong, no misleading zero bar).
 *  - source "mirror" ⇒ a "cached" hint so a lagging snapshot is honest (I-187).
 * Cancelled todos count toward total but not the completed ratio.
 */
function todoSubStateLane(sub: TodoSubState | undefined): string {
  if (!sub || sub.source === "none" || sub.todos.length === 0) return ""
  const s = summarizeTodos(sub.todos)
  // Denominator excludes cancelled work (it's neither done nor pending effort).
  const denom = s.total - s.cancelled
  const pct = denom > 0 ? Math.round((s.completed / denom) * 100) : 0
  const cached =
    sub.source === "mirror"
      ? ' <span class="todo-cached" title="session not reachable now — showing the last mirrored snapshot (may lag)">cached</span>'
      : ""
  const current = s.current
    ? `<div class="todo-current" title="${esc(s.current)}"><span class="st-icon">▸</span>${esc(truncate(s.current, 72))}</div>`
    : s.inProgress === 0 && s.pending > 0
      ? `<div class="todo-current dim">${s.pending} pending — none in progress</div>`
      : ""
  const rows = sub.todos
    .map(
      (t) =>
        `<li class="st st-${esc(t.status)}"><span class="st-icon">${TODO_ICON[t.status] ?? "?"}</span>${esc(truncate(t.content, 70))}</li>`,
    )
    .join("")
  return `<div class="todos" title="owning session TodoWrite progress (WI-038)">
    <div class="todo-head">
      <span class="todo-label">activity</span>
      <span class="todo-count mono">${s.completed}/${denom}</span>${cached}
      <div class="todo-bar"><div class="todo-bar-fill" style="width:${pct}%"></div></div>
    </div>
    ${current}
    <details class="todo-list"><summary>${sub.todos.length} todo${sub.todos.length === 1 ? "" : "s"}</summary><ul>${rows}</ul></details>
  </div>`
}

/**
 * Spec-revision tombstone (SCHEMA §4d, W-103).
 *
 * A revision must not be silently invisible: without this, the only trace of a
 * replaced spec is a `transitions[]` entry nobody renders, so a reader has no
 * way to know the text on the card superseded something. The entry already
 * carries everything worth showing — when, by whom, and which body it replaced
 * — so this reads the log and shows nothing else.
 *
 * ── Why the archived body is NOT fetchable from here (a deliberate decision) ─
 * The payloads under `.helm/board/<id>/<hash>.md` are plain markdown on
 * disk, and this viewer serves an UNAUTHENTICATED HTTP surface. A route taking
 * an item id and a hash and handing back file contents is precisely the shape
 * that turns into a path-traversal read of the operator's `.helm/`, and it
 * would exist to re-serve files the reader can already open. So: no route. The
 * hash and its on-disk path are surfaced in the tooltip instead, which makes
 * the payload REACHABLE (by hand, or via `readRevision`) while adding no new
 * read surface. Recorded rather than merely omitted, so the next maintainer
 * knows this was weighed — if a real diff view is ever wanted, it needs a
 * deliberate decision about auth, not an incremental route.
 *
 * Rendered OUTSIDE the `item.body` conditional on purpose: a body-less item
 * must still show its history.
 */
function specRevisionHtml(item: WorkItem): string {
  const revs = specRevisions(item)
  if (revs.length === 0) return ""
  const last = revs[revs.length - 1]!
  const rows = revs
    .map((r) => {
      const who = r.session ? ` <span class="mono dim">${esc(shortSes(r.session))}</span>` : ""
      // Name the payload and where it lives — reachable without a fetch route.
      // Path is relative to the BOARD DIRECTORY (SCHEMA §1's own notation), not
      // hardcoded to `.helm/board/`: this renderer is browser-side and does
      // not know the configured board dir, and in fixture mode it is not
      // `.helm/` at all. A relative path is true in every mode.
      const where = `superseded body — board/${item.id}/${r.supersededHash}.md`
      return `<li><span class="mono dim">${esc(fmtTime(r.at))}</span> ${esc(r.by)}${who} <span class="mono dim" title="${esc(where)}">${esc(r.supersededHash)}</span></li>`
    })
    .join("")
  const times = revs.length === 1 ? "once" : `${revs.length}×`
  return `<details class="revisions"><summary>spec revised ${times}<span class="dim"> · latest ${esc(fmtTime(last.at))}</span></summary><ul>${rows}</ul></details>`
}

function lineageHtml(item: WorkItem, guiBaseUrl: string, mirror: SessionMirror): string {
  const parts: string[] = []
  const prior = lineageSessions(item)
  if (prior.length > 0) {
    const links = prior
      .map((id) =>
        sessionPresence(id, mirror) === "exists"
          ? `<a href="${esc(`${guiBaseUrl}/?session=${id}`)}" target="_blank" rel="noopener" class="mono">${esc(id)}</a>`
          : `<span class="mono" title="session not available here">${esc(id)}</span>`,
      )
      .join(", ")
    parts.push(`previously attempted in ${links}`)
  }
  // Q15: the only surviving record of a dissolved placeholder.
  for (const a of absorbedLineage(item)) {
    parts.push(`absorbed <span class="mono">${esc(a.id)}</span> at bind${a.at ? ` (${fmtTime(a.at)})` : ""}`)
  }
  if (parts.length === 0) return ""
  return `<div class="lineage">${parts.join(" · ")}</div>`
}

// ── Write-path affordances (only where valid per SCHEMA §3) ─────────────────

export interface CardCtx {
  guiBaseUrl: string
  mirror: SessionMirror
  writesEnabled: boolean
  sessionBackend: "configured" | "unconfigured"
  decisions: Record<string, import("../src/lib/board-transitions.js").ReattachDecision>
  /** Todo sub-state per in-progress WI id (WI-038). */
  todoSubStates: Record<string, TodoSubState>
  /** Action-required per SESSION id (WI-043): keyed by owner_session / session id. */
  actionRequired: Record<string, ActionRequired>
  /** Live processing status per SESSION id (WI-044): busy/retry/idle. Absent ⇒ unknown. */
  sessionStatus: Record<string, SessionStatusKind>
}

function shortSes(id: string): string {
  return id.length > 16 ? id.slice(0, 16) + "…" : id
}

/**
 * "Action required" badges (WI-043): the pulsing eye-catchers shown when the
 * card's owning SESSION is blocked waiting on the user. Keyed by session id
 * (owner_session for a WI card, the session's own id for a session-only card).
 *
 * Two distinct, user-named states — a pending QUESTION needing an answer
 * ("❓ needs answer") and a pending command/permission needing approval
 * ("✋ needs approval"). If a session has BOTH, both badges render. Absent
 * session id, or a session absent from the map, ⇒ nothing (the common,
 * unblocked case; graceful when the backend was unreachable this tick).
 *
 * Pure read off the resolved map — no SDK call here (I-192 bundle boundary).
 * The badges reuse the `pulse` keyframe (as DREAMING does) so they draw the eye.
 */
function actionRequiredBadges(sessionId: string | null, ctx: CardCtx): string {
  if (!sessionId) return ""
  const ar = ctx.actionRequired[sessionId]
  if (!ar) return ""
  const badges: string[] = []
  if (ar.awaitingQuestion) {
    const n = ar.questionCount > 1 ? ` (${ar.questionCount})` : ""
    const tip = ar.questionHeader
      ? `the owning session is asking: "${ar.questionHeader}" — answer it in the session (WI-043)`
      : "the owning session is waiting on an answer to a question (WI-043)"
    badges.push(
      `<span class="badge badge-action badge-action-question" title="${esc(tip)}">❓ needs answer${n}</span>`,
    )
  }
  if (ar.awaitingPermission) {
    const n = ar.permissionCount > 1 ? ` (${ar.permissionCount})` : ""
    badges.push(
      `<span class="badge badge-action badge-action-permission" title="the owning session is waiting on a command/permission approval (WI-043)">✋ needs approval${n}</span>`,
    )
  }
  return badges.join(" ")
}

/**
 * "Processing status" badge (WI-044): the live busy/retrying/idle indicator for
 * the card's owning SESSION. Keyed by session id (owner_session for a WI card,
 * the session's own id for a session-only card).
 *
 * ── 4-state precedence (user-confirmed) ─────────────────────────────────────
 *   1. WAITING-FOR-INPUT WINS. If the session has a pending question/permission
 *      (action-required), we render NO status badge — the ❓/❗ badges already
 *      carry that truth. One visual truth per card, and a session blocked on the
 *      user is typically reported idle by /session/status anyway, so a naive
 *      "idle" here would actively mislead.
 *   2. else busy  → "⚙ working" (pulses, to read as live activity).
 *   3. else retry → "⟳ retrying" (DISTINCT — a provider error being retried is
 *      neither cleanly busy nor idle; tooltip from the raw message/attempt).
 *   4. else idle  → "✓ idle" (static). Tooltip says "idle", NEVER "done" — Done
 *      is DRM/column-driven, never status-driven (W-030).
 *   else (session id absent from the map / degraded read) → NO badge. Per the
 *   active-only endpoint finding, absence means idle-OR-unknown, indistinguishable
 *   — we never synthesise "idle" from absence (unknown ≠ idle, SNG-046).
 *
 * Pure read off the resolved maps — no SDK call here (I-192 bundle boundary).
 */
function sessionStatusBadge(sessionId: string | null, ctx: CardCtx): string {
  if (!sessionId) return ""
  // (1) waiting-for-input wins — suppress the status badge entirely.
  const ar = ctx.actionRequired[sessionId]
  if (ar && (ar.awaitingQuestion || ar.awaitingPermission)) return ""
  const status = ctx.sessionStatus[sessionId]
  if (!status) return "" // absent ⇒ unknown/idle, indistinguishable → no badge
  switch (status) {
    case "busy":
      return `<span class="badge badge-status badge-status-busy" title="the owning session is actively processing (WI-044)">⚙ working</span>`
    case "retry":
      return `<span class="badge badge-status badge-status-retry" title="the owning session hit a provider error and is retrying (WI-044)">⟳ retrying</span>`
    case "idle":
      return `<span class="badge badge-status badge-status-idle" title="the owning session is idle — not currently processing (this is NOT 'done'; completion is dream/column-driven) (WI-044)">✓ idle</span>`
  }
}

/**
 * Confirmation-gate data attributes for a consequential write-path <form>
 * (I-206). The modal (page shell, OUTSIDE #board-root) reads these on submit
 * intercept and renders action-specific copy. Only truly consequential actions
 * carry these — Pause/Unpause/Create deliberately do not, so they fire
 * immediately. Severity drives the Confirm button styling: "start" ⇒ green,
 * "warn" ⇒ red. The gate is pure UX in FRONT of the already-correct locked
 * write path (I-179/I-212): on Confirm the ORIGINAL form submits unchanged.
 */
function confirmAttrs(severity: "start" | "warn", title: string, body: string): string {
  return ` data-confirm="1" data-confirm-severity="${severity}" data-confirm-title="${esc(title)}" data-confirm-body="${esc(body)}"`
}

/**
 * Start / Re-attach / Reopen — ONE button per promotable card, labeled with
 * the owner's reattachInfo decision BEFORE the click (behavior-as-signal:
 * the label tells you what promotion will actually do).
 */
function promoteForm(item: WorkItem, ctx: CardCtx): string {
  const d = ctx.decisions[item.id]
  if (!d) return ""
  const idField = `<input type="hidden" name="id" value="${esc(item.id)}">`
  const needsBackend = d.kind === "fresh"
  if (needsBackend && ctx.sessionBackend === "unconfigured") {
    return `<div class="actions"><span class="act disabled" title="opencode server not configured (--opencode-url / OPENCODE_SERVER_PASSWORD) — session creation unavailable">Start ⏻</span></div>`
  }
  if (d.kind === "refuse") {
    return `<div class="actions"><span class="act disabled" title="${esc(`${d.reason}: ${d.detail}`)}">Promote</span></div>`
  }
  if (d.kind === "fresh") {
    // Exhaustive on the fresh-reason union (Q16 added done-never-owned).
    switch (d.reason) {
      case "never-owned":
        return `<div class="actions"><form method="post" action="/transitions/start"${confirmAttrs("start", "Start a session?", "This creates a fresh top-level HIVE session, binds it, and runs /awaken seeded with the spec. Confirm to proceed.")}>${idField}<button class="act act-start" title="create a fresh top-level session, bind it, auto-/awaken seeded with the spec (§5.3c)">Start</button></form></div>`
      case "spec-changed":
        return `<div class="actions"><form method="post" action="/transitions/promote"${confirmAttrs("start", "Start a fresh session? (spec edited)", "The spec was edited after this item was demoted, so promotion creates a FRESH session (the edit is the decision, Q13) — the previous session is not reattached. Confirm to proceed.")}>${idField}<button class="act act-start" title="spec was edited after demote — promotion creates a FRESH session (Q13: the edit is the decision)">Start fresh session (spec edited)</button></form></div>`
      case "done-never-owned":
        return `<div class="actions"><form method="post" action="/transitions/promote"${confirmAttrs("start", "Reopen as a fresh session?", "This item was marked done without ever owning a session. Promotion un-does the done state (done→todo) and starts a FRESH session (Q16). Confirm to proceed.")}>${idField}<button class="act act-start" title="done without a session — promote un-does the item (done→todo) then starts a fresh session (Q16)">Reopen as fresh session</button></form></div>`
    }
  }
  const isReopen = d.reason === "done-reopen"
  const label = isReopen
    ? "Reopen — re-attach original session"
    : `Re-attach ${shortSes(d.sessionID)} (spec unchanged)`
  const confirm = isReopen
    ? confirmAttrs("start", "Reopen this item?", "This re-opens the item and RE-ATTACHES its original owning session by id — a deep link only; /awaken is never re-run (invariant 4). Confirm to proceed.")
    : confirmAttrs("start", "Re-attach session?", "This re-opens the existing owning session (deep link only; /awaken is not re-run). Confirm to proceed.")
  return `<div class="actions"><form method="post" action="/transitions/promote"${confirm}>${idField}<button class="act" title="re-attaches ${esc(d.sessionID)} — deep link only, /awaken is NEVER re-run (invariant 4)">${esc(label)}</button></form></div>`
}

function actionForms(item: WorkItem, ctx: CardCtx): string {
  if (item.status !== "in_progress") return promoteForm(item, ctx)
  const forms: string[] = []
  const idField = `<input type="hidden" name="id" value="${esc(item.id)}">`
  forms.push(
    item.paused
      ? `<form method="post" action="/transitions/unpause">${idField}<button class="act" title="resume — same owning session">Unpause</button></form>`
      : `<form method="post" action="/transitions/pause">${idField}<button class="act" title="park it; resume the same session later (§5.5)">Pause</button></form>`,
  )
  forms.push(
    `<form method="post" action="/transitions/demote"${confirmAttrs("warn", "Demote this item?", "This detaches and TOMBSTONES the owning session. The idea becomes fluid again and the session will not be reattached. Confirm to proceed.")}>${idField}<select name="to" class="act-select"><option value="todo">todo</option><option value="backlog">backlog</option></select><button class="act act-warn" title="true demote: detach + tombstone the session; the idea is fluid again (§5.5)">Demote</button></form>`,
  )
  if (!item.paused) {
    forms.push(
      `<form method="post" action="/transitions/done-without-dream"${confirmAttrs("warn", "Mark done without a dream?", "This is a terminal state and skips dreamtime — no artifacts will be linked and no consolidation happens (§5.4). Confirm to proceed.")}>${idField}<button class="act" title="manual done — skips dreamtime, badged no-dream (§5.4)">Done (no dream)</button></form>`,
    )
  }
  return `<div class="actions">${forms.join("")}</div>`
}

function createForm(status: "backlog" | "todo"): string {
  // data-key anchors this <details> across polls so the morph reuses the SAME
  // element — its open/closed state and any typed-in values survive a refresh
  // (bug #2 / W-034: transient state owned by a stable, non-recreated node).
  return `<details class="create" data-key="create:${status}"><summary>+ new item</summary>
  <form method="post" action="/transitions/create" class="create-form">
    <input type="hidden" name="status" value="${status}">
    <input name="title" placeholder="title" required>
    <select name="priority"><option value="medium">medium</option><option value="high">high</option><option value="low">low</option></select>
    <input name="tags" placeholder="tags, comma-separated">
    <textarea name="body" rows="3" placeholder="spec / notes (markdown)"></textarea>
    <button type="submit">Create in ${status}</button>
  </form></details>`
}

function itemCard(item: WorkItem, ctx: CardCtx): string {
  const { guiBaseUrl, mirror, writesEnabled } = ctx
  const chips: string[] = []
  // Action-required first (WI-043) so the "needs answer / needs approval" badge
  // leads the chip row and catches the eye. Keyed by the item's owning session.
  const actionBadges = actionRequiredBadges(item.owner_session, ctx)
  if (actionBadges) chips.push(actionBadges)
  // Processing status next (WI-044): busy/retrying/idle. Suppressed by the
  // helper when action-required is present (one visual truth per card).
  const statusBadge = sessionStatusBadge(item.owner_session, ctx)
  if (statusBadge) chips.push(statusBadge)
  if (item.priority) chips.push(`<span class="chip chip-prio-${esc(item.priority)}">${esc(item.priority)}</span>`)
  for (const t of item.tags) chips.push(`<span class="chip">${esc(t)}</span>`)
  if (item.paused) chips.push('<span class="badge badge-paused" title="parked — resume the same session (§5.5)">paused</span>')
  if (item.done_without_dream)
    chips.push('<span class="badge badge-nodream" title="done without a dream — consolidation skipped (§5.4)">no-dream</span>')
  for (const p of item.problems) chips.push(`<span class="badge badge-problem" title="${esc(p)}">⚠ invariant</span>`)

  const artifacts =
    item.artifacts.length > 0
      ? `<div class="cap-desc">produced: ${item.artifacts.map((a) => `<span class="chip mono">${esc(a)}</span>`).join(" ")}${
          item.dream_id ? ` <span class="dim mono">(${esc(item.dream_id)})</span>` : ""
        }</div>`
      : item.dream_id
        ? `<div class="cap-desc dim mono">dream: ${esc(item.dream_id)}</div>`
        : ""

  const body = item.body
    ? `<details class="spec"><summary>spec</summary><div class="spec-body">${esc(truncate(item.body, 600))}</div></details>`
    : ""

  // BOUNDED stopgap (data/placeholder-title.ts): if the frozen frontmatter
  // title is still opencode's auto-placeholder AND the owner session has a real
  // live title in the mirror, show that instead. Narrow fallback only — the WI
  // record stays authoritative for real titles (I-144). Absent mirror ⇒ no-op.
  const title = displayTitle(item.title, item.owner_session, mirror.sessionTitles)

  return `<div class="card wi ${item.paused ? "paused" : ""}" data-key="wi:${esc(item.id)}">
    <div class="cap-head">
      <span class="mono dim">${esc(item.id)}</span>
      <span class="cap-name">${esc(truncate(title, 90))}</span>
      ${openSessionHtml(item.owner_session, guiBaseUrl, mirror)}
    </div>
    <div class="chips">${chips.join(" ")}</div>
    ${subtaskLane(item.subtasks)}
    ${todoSubStateLane(ctx.todoSubStates[item.id])}
    ${artifacts}
    ${specRevisionHtml(item)}
    ${lineageHtml(item, guiBaseUrl, mirror)}
    ${body}
    ${writesEnabled ? actionForms(item, ctx) : ""}
  </div>`
}

function sessionOnlyCard(s: SessionCard, ctx: CardCtx): string {
  // A bare awakened session (no WI yet) can still be blocked on the user OR be
  // actively processing; key both badges by the session's OWN id (WI-043/044).
  const actionBadges = actionRequiredBadges(s.id, ctx)
  const statusBadge = sessionStatusBadge(s.id, ctx)
  const chips = [actionBadges, statusBadge].filter(Boolean).join(" ")
  return `<div class="card session-only" data-key="ses:${esc(s.id)}">
    <div class="cap-head">
      <span class="cap-name">${esc(truncate(s.title, 80))}</span>
      <a class="open-link" href="${esc(s.openUrl)}" target="_blank" rel="noopener">Open ↗</a>
    </div>
    ${chips ? `<div class="chips">${chips}</div>` : ""}
    <div class="cap-desc mono">${esc(s.id)}</div>
    <div class="cap-desc dim">session-only — awakened, no work item yet · updated ${fmtTime(s.updated)}</div>
  </div>`
}

function column(title: string, cardsHtml: string[], extra = ""): string {
  return `<div class="col" data-key="col:${esc(title)}" data-col="${esc(title)}">
    <div class="col-head"><button type="button" class="col-toggle" data-col-toggle="${esc(title)}" aria-pressed="false" title="collapse/expand this column (survives refresh)">${esc(title)} <span class="count">(${cardsHtml.length})</span><span class="col-toggle-icon" aria-hidden="true">▾</span></button></div>
    <div class="col-body">
      ${extra}
      ${cardsHtml.length === 0 ? '<div class="empty">—</div>' : cardsHtml.join("\n")}
    </div>
  </div>`
}

/**
 * Filter corpus — one embedded record per WORK ITEM (session-only cards stay
 * out: a bare session has no tags/body to match, so filtering them would be a
 * silent, inexplicable hide). Shipped as a JSON island inside #board-root so
 * the browser-side filter module (filter.ts) never touches BoardState or any
 * server import — render.ts is the ONLY bridge (I-192). `data-key` anchors it
 * across the poll morph (same trick as data-key="create:*") so the island
 * element survives and only its text is swapped.
 *
 * `untagged` is computed server-side and shipped verbatim: the client's
 * always-visible "N untagged" count must be the count of the FULL board, never
 * of a filtered subset — otherwise filtering would rewrite the very warning
 * that explains what the filter cannot reach (W-019/SNG-018).
 */
interface CorpusEntry {
  id: string
  status: WorkItem["status"]
  title: string
  tags: string[]
  hay: string
}

function filterCorpusJson(items: WorkItem[]): string {
  const corpus: CorpusEntry[] = items.map((i) => {
    const tags = Array.isArray(i.tags) ? i.tags : []
    return {
      id: i.id,
      status: i.status,
      title: i.title ?? "",
      tags,
      hay: `${i.id} ${i.title ?? ""} ${tags.join(" ")} ${i.body ?? ""}`.toLowerCase(),
    }
  })
  // `</` escaped exactly as jsonIsland() does for BoardState — a body string
  // must never be able to break out of the script element.
  return JSON.stringify(corpus).replaceAll("</", "<\\/")
}

export function kanbanSection(
  board: BoardColumns,
  ctx: CardCtx,
  allItems: WorkItem[],
): string {
  const card = (i: WorkItem) => itemCard(i, ctx)
  // In Progress interleaves WI cards with session-only cards into ONE
  // newest-first stream so the whole column reads consistently. Both keys are
  // comparable timestamps: WI cards by `recencyKey` — the SAME shared
  // definition data/board.ts sorts the column by, so the interleave can never
  // disagree with the column it is interleaving into — and session cards by
  // their full-ISO `updated`. Ties fall back to a stable id/session-id compare.
  //
  // recency.ts is a type-only leaf module, so importing it here keeps this file
  // browser-bundlable (the same arrangement as lineage.ts / placeholder-title.ts
  // above). The browser-purity guard asserts against the EMITTED bundle, and
  // this call is reachable from the real entry (client.ts → renderBoardBody →
  // kanbanSection), so an impure import here fails the build rather than
  // shipping (I-192).
  type ProgressEntry = { key: string; tie: string; html: string }
  const progressEntries: ProgressEntry[] = [
    ...board.inProgress.map((i) => ({ key: recencyKey(i), tie: i.id, html: card(i) })),
    ...board.sessionOnly.map((s) => ({ key: s.updated, tie: s.id, html: sessionOnlyCard(s, ctx) })),
  ]
  progressEntries.sort((a, b) => (a.key !== b.key ? b.key.localeCompare(a.key) : b.tie.localeCompare(a.tie)))
  const inProgress = progressEntries.map((e) => e.html)
  // Work-item corpus for the client-side filter (WI-084). Session-only cards
  // are deliberately EXCLUDED from the corpus — see filterCorpusJson — so the
  // island carries exactly the set the filter can reason about.
  const corpusIsland = `<script id="filter-corpus" type="application/json" data-key="filter:corpus">${filterCorpusJson(allItems)}</script>`
  return `${corpusIsland}<div class="kanban">
    ${column("Backlog", board.backlog.map(card), ctx.writesEnabled ? createForm("backlog") : "")}
    ${column("Todo", board.todo.map(card), ctx.writesEnabled ? createForm("todo") : "")}
    ${column("In Progress", inProgress)}
    ${column("Done", board.done.map(card))}
  </div>`
}

/**
 * Minimal page shell for transition results (refusals, lock retry, errors).
 *
 * It carries the same identity tags as the board — otherwise a POST result page
 * would flash a blank/default favicon and a light theme-color mid-transition,
 * and the browser would fire a doomed request for the non-existent
 * /favicon.ico. This page has no BoardState (it's a write outcome, not a
 * render of the board), so it uses the neutral dim mark deliberately: claiming
 * "active" or "dreaming" here would be inventing state, not deriving it.
 */
const QUIET_ICON: IconState = { session: "quiet", dreaming: false, count: 0 }

export function renderMessagePage(title: string, fragments: string[]): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>HELM Chart — ${esc(title)}</title>
${headIconTags(QUIET_ICON)}
<style>${CSS}</style></head>
<body><h1>${headerMark(QUIET_ICON)}${esc(title)}</h1>${fragments.join("\n")}</body></html>`
}

/**
 * The full mark, inline, at header size. This is where the richness belongs —
 * the 8-point rose and the outer dream ring are legible here in a way they
 * never are in a 16px tab, so the header gets the real drawing rather than a
 * scaled favicon.
 *
 * `animate: true` emits `class="hot"` (lit spokes + tips) / `class="dream"`
 * (the ring, while dreaming) hooks that the page stylesheet animates — the
 * spokes breathe, the dreaming ring creeps through a slow 20s rotation — but
 * only inside a `prefers-reduced-motion: no-preference` block, so motion is
 * opt-IN and a user who asked for stillness gets a static mark (see CSS). The
 * favicon is never animated at all (icon.ts header).
 */
function headerMark(icon: IconState): string {
  return `<span class="hb-mark">${fullMarkSvg(icon, {
    idPrefix: "hdr",
    animate: true,
    // 40px, kept from the ported header: at ~40px the rose's thin
    // intercardinal points read crisply inside the panel frame (the ported
    // comment's mesh-muddy-below-34 math belonged to the retired drawing; the
    // rose holds cleanly at this exact size). Still small enough to sit on the
    // 1.3rem h1 baseline.
    size: 40,
    title: `HELM Chart — ${iconLabel(icon)}`,
  })}</span>`
}

// ── Session mirror diagnostics (Phase 1.5 back-fill) ─────────────────────────

function mirrorDiagnostics(m: SessionMirror): string {
  if (!m.available) {
    return `<div class="empty">session mirror unavailable — ${esc(m.error ?? "enumeration failed")} (unknown, not empty; item cards render from cache, "Open" disabled)</div>`
  }
  return `<div class="meta">session mirror: snapshot ${fmtTime(m.computedAt)} · ${m.awakeIds} awakened ids · ${m.awakeDeleted} deleted/placeholder excluded · ${m.totalPersisted} persisted sessions in workspace · restart viewer to recompute</div>`
}

// ── Messages ─────────────────────────────────────────────────────────────────

function messageRow(m: HivemindMessage): string {
  return `<tr>
    <td class="mono dim">${fmtTime(m.timestamp)}</td>
    <td class="mono">${esc(m.sender)} → ${esc(m.recipient)}</td>
    <td><span class="mtype mtype-${esc(m.type)}">${esc(m.type)}</span></td>
    <td><span class="status ${m.status === "pending" ? "pending" : "delivered"}">${esc(m.status)}</span></td>
    <td class="intent" title="${esc(truncate(m.content, 600))}">${esc(truncate(m.content, 140))}</td>
  </tr>`
}

// ── Page ─────────────────────────────────────────────────────────────────────

export const CSS = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
body { background:#0d1117; color:#c9d1d9; font:14px/1.45 system-ui, sans-serif; margin:0; padding:1.5rem 2rem 4rem; }
h1 { font-size:1.3rem; margin:0; display:flex; align-items:center; gap:.55rem; flex-wrap:wrap; }
h1 .phase { color:#8b949e; font-weight:400; font-size:.85rem; margin-left:.6rem; }
/* The full mark beside the <h1> (icon.ts). Unlike the favicon — which is a
   static data: URI by decision, since browsers won't animate SVG favicons and
   background tabs clamp timers to ~1fps — this is a real element in the
   document, so the lit rose spokes and a dreaming ring may breathe. Motion is
   OPT-IN: everything below sits inside prefers-reduced-motion:no-preference,
   so a user who asked for stillness gets the identical mark, held still. */
.hb-mark { display:inline-flex; flex:0 0 auto; line-height:0; }
.hb-mark svg { display:block; }
@media (prefers-reduced-motion: no-preference) {
  .hb-mark svg .hot { animation:mark-breathe 2.4s ease-in-out infinite; }
  .hb-mark svg .dream { animation:mark-spin 20s linear infinite; transform-box:fill-box; transform-origin:center; }
}
@keyframes mark-breathe { 50% { opacity:.55; } }
/* The dreaming rose ring: a slow 20s rotation — the dashed ring visibly
   creeps around its centre. transform-box:fill-box pins the origin to the
   circle's own centre regardless of where the rose centre sits in the
   viewBox (30, not 32 — a touch high, as candB drew it). */
@keyframes mark-spin { to { transform:rotate(360deg); } }
h2 { font-size:1.05rem; margin:2rem 0 .8rem; border-bottom:1px solid #21262d; padding-bottom:.4rem; }
h2 .count { color:#8b949e; font-weight:400; font-size:.85rem; }
.meta { color:#8b949e; font-size:.8rem; margin-top:.3rem; }
.mono { font-family:ui-monospace, monospace; font-size:.85em; }
.dim { color:#8b949e; }
.build-badge { padding:.02rem .4rem; border-radius:10px; border:1px solid #30363d; background:#161b22; }
.build-badge.stale { color:#f85149; border-color:#f85149; background:#f8514922; font-weight:600; }
.grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(340px,1fr)); gap:.8rem; }
.cap { background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.7rem .9rem; }
.cap-head { display:flex; align-items:baseline; gap:.6rem; flex-wrap:wrap; }
.cap-name { font-weight:600; min-width:0; overflow-wrap:anywhere; }
.cap-domain { color:#8b949e; font-size:.75rem; }
.cap-energy { margin-left:auto; font-family:ui-monospace,monospace; font-size:.85rem; }
.cap-energy.dissolve { color:#f85149; } .cap-energy.split { color:#a371f7; }
.cap-energy.healthy { color:#3fb950; } .cap-energy.unknown { color:#8b949e; }
.cap-desc { color:#8b949e; font-size:.78rem; margin-top:.45rem; }
.bar { position:relative; height:8px; background:#21262d; border-radius:4px; margin-top:.55rem; overflow:hidden; }
.bar-fill { height:100%; border-radius:4px; }
.bar-fill.healthy { background:#3fb950; } .bar-fill.dissolve { background:#f85149; }
.bar-fill.split { background:#a371f7; } .bar-fill.unknown { background:#30363d; }
.bar-mark { position:absolute; top:0; bottom:0; width:1px; background:#8b949e88; }
.badge { font-size:.68rem; padding:.05rem .45rem; border-radius:10px; }
.badge-dissolve { background:#f8514922; color:#f85149; border:1px solid #f8514955; }
.badge-split { background:#a371f722; color:#a371f7; border:1px solid #a371f755; }
.tiles { display:flex; gap:.8rem; flex-wrap:wrap; margin-bottom:1rem; }
.tile { background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.6rem 1.1rem; min-width:110px; }
.tile .n { font-size:1.5rem; font-weight:700; }
.tile .l { color:#8b949e; font-size:.75rem; }
.tile.insight .n { color:#58a6ff; } .tile.warning .n { color:#d29922; }
.tile.songline .n { color:#3fb950; } .tile.shadow .n { color:#a371f7; }
table { width:100%; border-collapse:collapse; font-size:.82rem; }
th { text-align:left; color:#8b949e; font-weight:500; padding:.3rem .55rem; border-bottom:1px solid #21262d; }
td { padding:.3rem .55rem; border-bottom:1px solid #161b22; vertical-align:top; }
tr.active-dream td { background:#1c2128; }
.intent { color:#b1bac4; }
.status { font-size:.72rem; padding:.05rem .45rem; border-radius:10px; border:1px solid transparent; }
.status.complete { color:#3fb950; border-color:#3fb95055; }
.status.dreaming { color:#d29922; border-color:#d2992255; animation:pulse 1.6s infinite; }
.status.pending { color:#d29922; border-color:#d2992255; }
.status.delivered { color:#58a6ff; border-color:#58a6ff55; }
.status.unknown { color:#8b949e; border-color:#30363d; }
@keyframes pulse { 50% { opacity:.45; } }
.atype, .mtype { font-size:.72rem; padding:.05rem .45rem; border-radius:10px; background:#21262d; }
.atype-insight { color:#58a6ff; } .atype-warning { color:#d29922; }
.atype-songline { color:#3fb950; } .atype-shadow { color:#a371f7; }
.mtype-question { color:#d29922; } .mtype-result { color:#3fb950; }
.mtype-info { color:#58a6ff; } .mtype-request { color:#a371f7; }
.empty { color:#8b949e; font-style:italic; padding:.5rem 0; }
.panel { background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.8rem 1rem; margin-bottom:1rem; }
.open-link { margin-left:auto; color:#58a6ff; text-decoration:none; font-size:.8rem; white-space:nowrap; }
.open-link:hover { text-decoration:underline; }
.open-link.disabled { color:#484f58; cursor:not-allowed; }
/* ── Board controls (WI-084): filter bar + collapse strip ───────────────────
   Lives in the page shell OUTSIDE #board-root (I-219) so typed text / focus /
   chip selection survive the 15s poll morph for free. All styling is on the
   controls themselves; the board-side verdicts ride as classes on the cards
   (.filter-hidden / .collapsed above). */
#board-controls { position:sticky; top:0; z-index:50; background:#0d1117; padding:.5rem 0 .6rem; margin-bottom:.4rem; }
/* The whole-controls collapse (mobile-space follow-up): #controls-row is the
   one-line compact strip that is ALWAYS visible (toggle + search + active-
   filter summary); #controls-panel is everything below it. The client toggles
   .controls-collapsed on #board-controls; the class is shell-side so the poll
   morph cannot touch it. No fixed positioning — expanded, the panel is plain
   normal flow and the page scrolls exactly as before; collapsing simply
   returns the space. */
#controls-row { display:flex; align-items:center; gap:.45rem; }
#controls-toggle { flex:0 1 auto; min-width:0; background:#21262d; color:#8b949e; border:1px solid #30363d; border-radius:6px; font-size:.72rem; padding:.25rem .6rem; cursor:pointer; font-family:inherit; white-space:nowrap; }
#controls-toggle:hover { background:#30363d; color:#c9d1d9; }
/* When collapsed, the summary — not the search input — is the row's flexible
   element (flex:1 1 auto): it takes exactly what the toggle + input leave.
   Its own overflow is honest: children wider than the box are clipped by
   overflow:hidden (that's how the query ellipsizes). Priority INSIDE the
   summary: the query text (.summary-q) is the shrinkable element — it can
   shrink to zero and ellipsize; chips, the "+N more" fold and the N/M
   verdict are pinned flex:0 0 auto so the verdict can never be the element
   that disappears (it is the most important one). */
#board-controls.controls-collapsed #controls-row #filter-q { flex:0 1 11rem; }
#board-controls.controls-collapsed #controls-summary { flex:1 1 auto; }
#controls-summary { flex:0 1 auto; min-width:2rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:#484f58; font-size:.75rem; display:none; align-items:center; gap:.3rem; }
#controls-summary .tag-chip { cursor:default; flex:0 0 auto; }
/* The query fragment truncates with an ellipsis when space is tight (raw text
   nodes in a flex container do not ellipsize — it needs its own box). */
#controls-summary .summary-q { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
/* A lone remaining chip gets the same shrink-to-ellipsis treatment as the
   query — the verdict must never be the element clipped off the row. */
#controls-summary .tag-chip.summary-chip-shrink { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; }
/* The match count never truncates — it is the verdict. */
#controls-summary .summary-n { flex:0 0 auto; }
/* Overflowing active tags fold into this indicator (never clipped, row stays
   one line) — visually quiet, it just says "more than shown". */
#controls-summary .summary-more { flex:0 0 auto; font-size:.68rem; color:#8b949e; border:1px dashed #30363d; border-radius:10px; padding:.1rem .45rem; white-space:nowrap; }
#board-controls.controls-collapsed #controls-panel { display:none; }
#board-controls.controls-collapsed #controls-summary { display:inline-flex; }
#board-controls.controls-collapsed #controls-summary.has-filter { color:#c9d1d9; }
#board-controls:not(.controls-collapsed) #controls-row { margin-bottom:.5rem; }
#filter-bar { display:flex; flex-wrap:wrap; gap:.5rem; align-items:center; }
#filter-q { flex:1 1 220px; min-width:160px; background:#161b22; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.85rem; padding:.4rem .6rem; font-family:inherit; }
#filter-q::placeholder { color:#484f58; }
#controls-row #filter-q { flex:1 1 auto; min-width:5rem; }
#filter-tags { display:flex; flex-wrap:wrap; gap:.35rem; align-items:center; }
.tag-chip { background:#21262d; color:#8b949e; border:1px solid #30363d; border-radius:10px; font-size:.7rem; padding:.15rem .55rem; cursor:pointer; }
.tag-chip:hover { background:#30363d; color:#c9d1d9; }
.tag-chip.active { background:#1f6feb; color:#fff; border-color:#388bfd; }
/* The untagged pseudo-chip is visually distinct (dashed) — it is a STRUCTURAL
   filter ("items this corpus cannot tag-reach"), not a real tag (W-019). */
.tag-chip[data-tag="__untagged__"] { border-style:dashed; font-style:italic; }
.tag-chip[data-tag="__untagged__"].active { background:#9e6a03; border-color:#d29922; color:#fff; font-style:normal; }
#filter-clear { background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.72rem; padding:.25rem .6rem; cursor:pointer; }
#filter-clear:hover { background:#30363d; }
/* The "+N more tags" disclosure folds the long tail of a large corpus. It is
   shell-side (outside #board-root) so its open state survives the poll morph
   for free — same reason the whole control bar lives out here. */
#filter-tags-more > summary { font-size:.72rem; color:#58a6ff; cursor:pointer; min-height:auto; display:inline-flex; align-items:center; padding:.15rem .4rem; margin:0; }
#filter-tags-more[open] > summary { margin-bottom:.35rem; }
#filter-tags-more .tag-tail { display:flex; flex-wrap:wrap; gap:.35rem; }
#collapse-strip { display:flex; flex-wrap:wrap; gap:.35rem; margin-top:.5rem; }
#collapse-strip .col-toggle { width:auto; flex:0 0 auto; background:#161b22; border:1px solid #21262d; border-radius:6px; padding:.3rem .6rem; text-transform:none; letter-spacing:0; font-size:.75rem; font-weight:500; }
#collapse-strip .col-toggle .col-toggle-icon { margin-left:.35rem; }
#collapse-strip .col-toggle[aria-pressed="true"] { background:#10141a; color:#6e7681; }
.kanban { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:.8rem; align-items:start; }
.col { background:#10141a; border:1px solid #21262d; border-radius:10px; padding:.6rem; min-height:80px; min-width:0; }
.col-head { padding:.15rem .3rem .5rem; }
/* The collapse toggle is the WHOLE column header (name + count + chevron) —
   one wide, obvious tap target. Rendered as a button so it is keyboard-
   focusable and announces as an action. */
.col-toggle { display:flex; align-items:center; gap:.4rem; width:100%; background:none; border:none; padding:0; margin:0; color:#8b949e; font:inherit; font-weight:600; font-size:.85rem; text-transform:uppercase; letter-spacing:.04em; cursor:pointer; text-align:left; }
.col-toggle .count { color:#8b949e; font-weight:400; }
.col-toggle-icon { margin-left:auto; font-size:.75rem; transition:transform .15s; }
/* Collapsed state: the client toggles .collapsed on the column (and
   aria-pressed on its header button). The body is display:none'd — the column
   KEEPS its grid track and shrinks to its header, which stays readable (name +
   count). Mobile wants it tight; on desktop the collapsed column just narrows. */
.col.collapsed .col-body { display:none; }
.col.collapsed .col-toggle-icon, .col-toggle[aria-pressed="true"] .col-toggle-icon { transform:rotate(-90deg); }
/* Client-side filtering hides cards + empty shells with a class, never by
   removing them — the morph owns the tree; the filter only annotates it. */
.card.filter-hidden { display:none; }
/* All-hidden hint (mobile feedback follow-up): when the filter hides EVERY
   work-item card the board otherwise renders as bare column shells with no
   card-shaped hint. The client stamps .filter-empty on #board-root; the
   empty-shell rows and the Board heading dim so the all-hidden case reads as
   "items exist but are filtered away", not as an empty board. The heading
   text itself names the reason in words (filter.ts stampCount). */
#board-root.filter-empty > h2:first-of-type { opacity:.55; }
#board-root.filter-empty .col .empty { opacity:.3; }
.card { background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.6rem .8rem; margin-bottom:.6rem; min-width:0; overflow-wrap:anywhere; }
.card.wi { border-left:3px solid #3fb950; }
.card.wi.paused { opacity:.55; border-left-color:#8b949e; }
.card.session-only { border-left:3px solid #d29922; border-style:solid solid solid dashed; }
.chips { margin-top:.35rem; display:flex; flex-wrap:wrap; gap:.3rem; }
.chip { font-size:.68rem; padding:.05rem .45rem; border-radius:10px; background:#21262d; color:#8b949e; }
.chip-prio-high { color:#f85149; } .chip-prio-medium { color:#d29922; } .chip-prio-low { color:#58a6ff; }
.badge-paused { background:#8b949e22; color:#8b949e; border:1px solid #8b949e55; }
.badge-nodream { background:#d2992222; color:#d29922; border:1px solid #d2992255; }
.badge-problem { background:#f8514922; color:#f85149; border:1px solid #f8514955; }
/* Action-required (WI-043): pulses (reusing the DREAMING keyframe) so a session
   blocked on the user catches the eye. Two distinct states, two colours:
   question=amber (answer needed), permission=blue (approval needed). */
.badge-action { animation:pulse 1.6s infinite; font-weight:600; }
.badge-action-question { background:#d2992222; color:#d29922; border:1px solid #d2992288; }
.badge-action-permission { background:#58a6ff22; color:#58a6ff; border:1px solid #58a6ff88; }
/* Processing status (WI-044): live busy/retry/idle. busy & retry pulse (active),
   idle is static. Suppressed by the renderer when action-required is present. */
.badge-status { font-weight:600; }
.badge-status-busy { background:#3fb95022; color:#3fb950; border:1px solid #3fb95088; animation:pulse 1.6s infinite; }
.badge-status-retry { background:#db6d2822; color:#db6d28; border:1px solid #db6d2888; animation:pulse 1.6s infinite; }
.badge-status-idle { background:#8b949e22; color:#8b949e; border:1px solid #8b949e55; }
.lane { margin-top:.45rem; display:flex; gap:.5rem; align-items:baseline; }
.lane-count { font-family:ui-monospace,monospace; font-size:.72rem; color:#8b949e; white-space:nowrap; }
.lane ul { list-style:none; margin:0; padding:0; font-size:.75rem; }
.lane .st { color:#8b949e; }
.lane .st-completed { text-decoration:line-through; opacity:.6; }
.lane .st-in_progress { color:#d29922; }
.lane .st-cancelled { text-decoration:line-through; opacity:.35; }
.st-icon { display:inline-block; width:1.1em; }
.todos { margin-top:.5rem; padding-top:.45rem; border-top:1px dashed #21262d; }
.todo-head { display:flex; align-items:center; gap:.5rem; }
.todo-label { font-size:.66rem; text-transform:uppercase; letter-spacing:.05em; color:#8b949e; }
.todo-count { font-size:.72rem; color:#c9d1d9; }
.todo-cached { font-size:.6rem; padding:.02rem .35rem; border-radius:8px; background:#8b949e22; color:#8b949e; border:1px solid #8b949e44; }
.todo-bar { flex:1; height:5px; background:#21262d; border-radius:3px; overflow:hidden; min-width:40px; }
.todo-bar-fill { height:100%; background:#3fb950; border-radius:3px; transition:width .3s; }
.todo-current { margin-top:.35rem; font-size:.75rem; color:#d29922; }
.todo-current.dim { color:#8b949e; }
.todo-current .st-icon { color:#d29922; }
.todo-list > summary { font-size:.68rem; color:#8b949e; margin:.35rem 0 0; }
.todo-list ul { list-style:none; margin:.3rem 0 0; padding:0; font-size:.75rem; }
.todo-list .st { color:#8b949e; }
.todo-list .st-completed { text-decoration:line-through; opacity:.6; }
.todo-list .st-in_progress { color:#d29922; }
.todo-list .st-cancelled { text-decoration:line-through; opacity:.35; }
.lineage { margin-top:.4rem; font-size:.7rem; color:#484f58; }
.lineage a { color:#58a6ff88; }
.spec > summary { font-size:.72rem; margin:.35rem 0 0; }
.spec-body { font-size:.75rem; color:#8b949e; white-space:pre-wrap; margin-top:.3rem; }
.revisions > summary { font-size:.7rem; margin:.35rem 0 0; color:#6e7681; cursor:pointer; }
.revisions ul { margin:.25rem 0 0; padding-left:1rem; font-size:.68rem; color:#6e7681; }
.actions { margin-top:.5rem; display:flex; flex-wrap:wrap; gap:.35rem; align-items:center; }
.actions form { display:flex; gap:.25rem; align-items:center; margin:0; }
.act { background:#21262d; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.7rem; padding:.15rem .5rem; cursor:pointer; }
.act:hover { background:#30363d; }
.act-warn { color:#f85149; border-color:#f8514955; }
.act-start { background:#238636; color:#fff; border-color:#2ea043; }
.act.disabled { opacity:.45; cursor:not-allowed; }
.notices { margin:.6rem 0 1rem; }
.notice { background:#d2992218; border:1px solid #d2992255; color:#d29922; border-radius:8px; padding:.5rem .8rem; font-size:.8rem; margin-bottom:.4rem; }
.act-select { background:#0d1117; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.7rem; padding:.1rem; }
.create > summary { font-size:.75rem; color:#58a6ff; cursor:pointer; margin:.2rem .3rem .5rem; }
.create-form { display:flex; flex-direction:column; gap:.35rem; background:#161b22; border:1px solid #21262d; border-radius:8px; padding:.6rem; margin-bottom:.6rem; }
.create-form input, .create-form textarea, .create-form select { background:#0d1117; color:#c9d1d9; border:1px solid #30363d; border-radius:6px; font-size:.78rem; padding:.3rem .45rem; font-family:inherit; }
.create-form button { background:#238636; color:#fff; border:none; border-radius:6px; font-size:.75rem; padding:.35rem; cursor:pointer; }
.refusal-code { color:#f85149; font-size:1.1rem; }
body > form button, .retry button { background:#238636; color:#fff; border:none; border-radius:6px; padding:.4rem .8rem; cursor:pointer; }
details > summary { cursor:pointer; color:#8b949e; font-size:.85rem; margin:.5rem 0; }

/* ── Confirmation modal (I-206) ─────────────────────────────────────────────
   Centered dark overlay + scrim, GitHub-ish palette to match the board. Lives
   in the page shell OUTSIDE #board-root so the poll morph never touches it. */
.modal-scrim { position:fixed; inset:0; z-index:1000; display:flex;
  align-items:center; justify-content:center; padding:1rem;
  background:#010409cc; -webkit-backdrop-filter:blur(1px); backdrop-filter:blur(1px); }
.modal-scrim[hidden] { display:none; }
.modal { background:#161b22; border:1px solid #30363d; border-radius:12px;
  box-shadow:0 12px 40px #000a; padding:1.2rem 1.3rem 1.1rem; width:min(30rem,100%);
  max-height:90vh; overflow:auto; }
.modal-title { font-size:1.05rem; margin:0 0 .55rem; border:none; padding:0; color:#f0f6fc; }
.modal-body { color:#c9d1d9; font-size:.88rem; line-height:1.5; margin:0 0 1.1rem; }
.modal-body strong { color:#f0f6fc; }
.modal-actions { display:flex; justify-content:flex-end; gap:.6rem; }
.modal .act { font-size:.85rem; padding:.45rem .95rem; border-radius:6px; }
.modal-cancel { background:#21262d; color:#c9d1d9; border:1px solid #30363d; }
.modal-cancel:hover { background:#30363d; }
.modal-confirm { background:#238636; color:#fff; border:1px solid #2ea043; font-weight:600; }
.modal-confirm:hover { background:#2ea043; }
.modal-confirm.warn { background:#da3633; border-color:#f85149; }
.modal-confirm.warn:hover { background:#f85149; }

/* Dense data tables (dream archive, DRM history, HIVEmind flow) can be wider
   than a phone; keep the overflow CONTAINED to their own horizontal scroller
   instead of blowing out the whole page width. -webkit-overflow-scrolling for
   momentum on iOS Safari. */
.table-scroll { overflow-x:auto; -webkit-overflow-scrolling:touch; max-width:100%; }
.table-scroll table { min-width:max-content; }

/* ── Tablet: 641–1024px → 2 columns ─────────────────────────────────────── */
@media (max-width:1024px) {
  .kanban { grid-template-columns:repeat(2,minmax(0,1fr)); }
}

/* ── Phone: ≤640px → single stacked column ──────────────────────────────────
   Vertical stacking (not horizontal column-swipe) is deliberate (task brief /
   I-186): the board is a keyed-morph polling renderer, and the page's normal
   VERTICAL scroll already survives a poll tick (morph.ts never detaches the
   scroll container). A horizontal column scroller would need its scrollLeft
   preserved across every 15s morph or yank the user back to column 1 — the
   risk asymmetry isn't worth it. Stacking inherits the already-safe vertical
   scroll for free. Touch targets are floored to ≥44px and the tiniest labels
   are floored to ~11px, since this is the width where it actually matters. */
@media (max-width:640px) {
  body { font-size:15px; padding:1rem .8rem 3rem; }
  h1 { font-size:1.2rem; }
  h2 { margin:1.4rem 0 .7rem; }

  .kanban { grid-template-columns:1fr; gap:.7rem; }
  .grid { grid-template-columns:1fr; }
  .col { padding:.6rem .55rem; }
  .card { padding:.7rem .75rem; }

  /* Board controls (WI-084): sticky so they stay reachable while scrolling the
     stacked columns; generous 44px touch targets; the tag corpus wraps. The
     collapse strip is the mobile headline feature — a collapsed board on a
     phone is 4 tappable headers instead of a wall of cards. */
  #board-controls { padding:.4rem 0 .5rem; }
  /* The collapsed controls are ONE 44px row: toggle + search + summary. */
  #controls-toggle { min-height:44px; font-size:.8rem; padding:.45rem .7rem; }
  #controls-summary { font-size:.78rem; }
  #controls-summary .tag-chip { min-height:0; padding:.1rem .5rem; }
  #filter-q { flex-basis:100%; min-height:44px; font-size:.9rem; }
  #controls-row #filter-q { flex:1 1 auto; min-width:4rem; }
  .tag-chip { min-height:34px; padding:.3rem .7rem; font-size:.72rem; }
  #filter-clear { min-height:44px; font-size:.85rem; }
  #collapse-strip { gap:.45rem; }
  #collapse-strip .col-toggle { min-height:44px; padding:.45rem .8rem; font-size:.85rem; flex:1 1 40%; }
  /* Column header toggle is already the whole header — make it thumb-sized. */
  .col-head .col-toggle { min-height:44px; align-items:center; }

  /* Comfortable, thumb-tappable interactive controls. 44px min height is the
     iOS/Android floor. Applies to every write affordance + navigation link. */
  .act, .act-select, .create-form button, .create-form input,
  .create-form textarea, .create-form select, body > form button, .retry button,
  .modal .act {
    min-height:44px; font-size:.9rem; padding:.5rem .75rem;
  }
  .modal { padding:1.1rem; }
  .modal-actions { gap:.7rem; }
  .actions { gap:.5rem; }
  .actions form { gap:.4rem; }
  /* select carries its own line-height chrome; keep the visible box ≥44px. */
  .act-select { padding:.45rem .5rem; }

  /* Tap-friendly disclosure toggles: spec, todos, create form, DRM/artifacts. */
  details > summary, .spec > summary, .todo-list > summary,
  .create > summary { min-height:44px; display:flex; align-items:center;
    font-size:.85rem; }

  /* Bigger, easier-to-hit navigation deep links. */
  .open-link { min-height:44px; display:inline-flex; align-items:center;
    padding:0 .3rem; font-size:.85rem; }

  /* Floor the very smallest labels so nothing renders below ~11px on a phone. */
  .cap-domain, .badge, .chip, .todo-label, .todo-count, .todo-cached,
  .lane-count, .lane ul, .todo-list ul, .lineage, .spec-body,
  .todo-current, .cap-desc, .meta { font-size:.72rem; }
  .badge, .chip { padding:.15rem .5rem; }
  table { font-size:.78rem; }
}
`

/**
 * The mutable board content — everything below the page shell that changes on
 * a poll. Rendered identically by the server (initial paint) and the client
 * (each poll → morphed into #board-root, never a full-document rebuild). It is
 * a PURE function of BoardState (+ transient notices), so the client can call
 * it with a freshly-fetched /api/state and diff the result. `data-key` markers
 * anchor the morph's keyed reconciliation to stable regions and cards.
 */
export function renderBoardBody(state: BoardState, notices: Notice[] = []): string {
  const caps = state.capabilities
  const { dreams, messages } = state
  const cardCtx: CardCtx = {
    guiBaseUrl: state.guiBaseUrl,
    mirror: state.sessions,
    writesEnabled: state.writesEnabled,
    sessionBackend: state.sessionBackend,
    decisions: state.promoteDecisions,
    todoSubStates: state.todoSubStates,
    actionRequired: state.actionRequired,
    sessionStatus: state.sessionStatus,
  }
  const noticesHtml =
    notices.length === 0
      ? ""
      : `<div class="notices">${notices
          .map((n) => `<div class="notice"><span class="mono dim">${fmtTime(n.at)}</span> ${esc(n.text)}</div>`)
          .join("")}</div>`

  const activeSection =
    dreams.active.length === 0
      ? '<div class="empty">no active dream — the hive is awake</div>'
      : `<div class="panel">${dreams.active
          .map(
            (d) => `<strong class="mono">${esc(d.id)}</strong>
              <span class="status dreaming">DREAMING</span>
              <span class="dim"> depth ${d.depth ?? "?"} · ${esc(d.intentionType ?? "?")} · entered ${fmtTime(d.entryTime)}</span>
              <div class="intent" style="margin-top:.4rem">${esc(d.intention ?? "")}</div>`,
          )
          .join("<hr>")}</div>`

  const historyRows = dreams.history.map((d) => dreamRow(d, false)).join("\n")
  const recentRows = dreams.recentArtifacts.map(recentArtifactRow).join("\n")
  const messageRows = messages.map(messageRow).join("\n")

  // NOT "Phase 1 · read-only" — that was accurate only while the viewer could
  // do nothing but render. It now executes board transitions (create, start,
  // pause, demote, done) through hive-infra's shared module via POST
  // /transitions/*, so the old subtitle understated what a click here does.
  return `<h1>${headerMark(deriveIconState(state))}HELM Chart <span class="phase">HELM state · leg transitions</span></h1>
<div class="meta mono">workspace ${esc(state.workspaceRoot)} · generated ${esc(state.generatedAt)} · live refresh 15s · ${buildBadge(state.buildSha)}</div>

<h2>Board <span class="count">(${state.items.length} items · ${state.board.sessionOnly.length} session-only)</span> <span id="filter-count" class="count" title="how many work items the current filter shows / total — updated live by the filter bar"></span></h2>
${noticesHtml}
${kanbanSection(state.board, cardCtx, state.items)}
${state.writesEnabled ? "" : '<div class="meta">fixture mode — write affordances disabled (transitions only ever write the workspace board)</div>'}
${mirrorDiagnostics(state.sessions)}

<h2>Capabilities <span class="count">(${caps.length})</span></h2>
${caps.length === 0 ? '<div class="empty">no capabilities found</div>' : `<div class="grid">${caps.map(capabilityRow).join("\n")}</div>`}

<h2>Dream archive</h2>
<div class="tiles">
  <div class="tile insight"><div class="n">${dreams.artifactCounts.insight}</div><div class="l">insights</div></div>
  <div class="tile warning"><div class="n">${dreams.artifactCounts.warning}</div><div class="l">warnings</div></div>
  <div class="tile songline"><div class="n">${dreams.artifactCounts.songline}</div><div class="l">songlines</div></div>
  <div class="tile shadow"><div class="n">${dreams.artifactCounts.shadow}</div><div class="l">shadows</div></div>
  <div class="tile"><div class="n">${dreams.artifactCounts.total}</div><div class="l">total artifacts</div></div>
  <div class="tile"><div class="n">${dreams.history.length}</div><div class="l">dreams dreamt</div></div>
</div>

<h3>Active dream</h3>
${activeSection}

${
  dreams.recentArtifacts.length > 0
    ? `<details open><summary>Recent artifacts</summary>
<div class="table-scroll"><table><thead><tr><th>id</th><th>type</th><th>dream</th><th>summary</th></tr></thead>
<tbody>${recentRows}</tbody></table></div></details>`
    : ""
}

<details><summary>DRM history (${dreams.history.length})</summary>
<div class="table-scroll"><table>
<thead><tr><th>id</th><th>status</th><th>depth</th><th>type</th><th>intention</th><th>artifacts</th><th>time</th></tr></thead>
<tbody>${historyRows}</tbody>
</table></div></details>

<h2>Comms message flow <span class="count">(${messages.length} pending/delivered)</span></h2>
${
  messages.length === 0
    ? '<div class="empty">no live messages — all inboxes clear</div>'
    : `<div class="table-scroll"><table>
<thead><tr><th>time</th><th>route</th><th>type</th><th>status</th><th>content</th></tr></thead>
<tbody>${messageRows}</tbody>
</table></div>`
}`
}

/**
 * Full document shell. The board content lives in <main id="board-root">, and
 * a client module (client.js) polls /api/state and morphs that subtree in
 * place — NO meta-refresh, so no full-document rebuild (the old flicker + form
 * collapse root cause). The initial BoardState is inlined as a JSON island so
 * the client's first diff has a baseline without an extra fetch.
 *
 * The <title> and the favicon are BOTH state-derived on this first paint, so a
 * tab opened straight into an intervention already shows red + a count without
 * waiting a poll cycle. client.ts then keeps both in step (they live in the
 * shell, outside #board-root, so the morph can't reach them). The header mark
 * needs no such handling — it rides inside renderBoardBody and is re-rendered
 * by the shared renderer on every morph.
 */
export function renderPage(state: BoardState, notices: Notice[] = []): string {
  const icon = deriveIconState(state)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(boardTitle(icon))}</title>
${headIconTags(icon)}
<style>${CSS}</style>
</head>
<body>
${boardControlsHtml(state)}
<main id="board-root">${renderBoardBody(state, notices)}</main>
${confirmModalHtml()}
<script id="board-state" type="application/json">${jsonIsland(state)}</script>
<script type="module" src="/client.js"></script>
</body>
</html>`
}

/**
 * Board controls — the search/filter bar + column-collapse strip (WI-084).
 *
 * Lives in the page SHELL, OUTSIDE #board-root, for exactly the reason the
 * confirmation modal does (I-219): this is user-owned transient UI (typed
 * search text, focus, chip selection, collapse choice), and a 15s poll morph
 * must never be able to touch it. Keeping it out of the morphed subtree is the
 * guarantee — no preserve-list, no re-binding. All its events reach the board
 * via document-level DELEGATION in filter.ts, and it acts on the board by
 * toggling classes/attributes on the re-morphed cards (the morph re-renders
 * cards from BoardState and the filter re-derives its verdicts from the fresh
 * corpus island after every tick — they can never drift).
 *
 * Rendered SERVER-side (part of renderPage, not renderBoardBody) so the
 * first paint already has it; client.ts binds it once at startup. It is NOT
 * re-rendered per poll — that's the point.
 *
 * The untagged affordance (W-019/I-289/SNG-018): the "N untagged" chip is
 * ALWAYS visible — a filter over a partially-tagged corpus needs the reachable
 * / unreachable split on screen at all times, or an empty result is
 * ambiguous. The count is computed server-side from the FULL item list and is
 * re-stated by the client from each fresh corpus island (never from a filtered
 * subset).
 */
export function boardControlsHtml(state: BoardState): string {
  const tagCounts = new Map<string, number>()
  let untagged = 0
  for (const item of state.items) {
    const tags = Array.isArray(item.tags) ? item.tags : []
    if (tags.length === 0) untagged++
    for (const t of tags) tagCounts.set(t, (tagCounts.get(t) ?? 0) + 1)
  }
  const tags = [...tagCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const chip = (value: string, label: string, title: string) =>
    `<button type="button" class="tag-chip" data-tag="${esc(value)}" title="${esc(title)}">${esc(label)}</button>`
  // A large corpus renders as a wall of chips that swamps a phone. Show the
  // most-used tags and fold the long tail behind a disclosure the user expands
  // only when hunting a rare tag. The untagged pseudo-chip is ALWAYS visible
  // (it's the structural affordance, not part of the tail).
  const TOP = 12
  const top = tags.slice(0, TOP)
  const rest = tags.slice(TOP)
  return `<div id="board-controls">
  <div id="controls-row">
    <button type="button" id="controls-toggle" aria-expanded="true" aria-controls="controls-panel" title="collapse/expand the filter/tag controls">filters ▴</button>
    <input id="filter-q" type="search" placeholder="filter — id, title, tag, spec…" autocomplete="off" spellcheck="false" aria-label="filter work items">
    <span id="controls-summary" title="active filter — tap “filters” to change it"></span>
  </div>
  <div id="controls-panel">
    <div id="filter-bar" role="search">
      <div id="filter-tags" role="group" aria-label="filter by tag">
        ${top.map(([t, n]) => chip(t, `${t} ${n}`, `${n} item${n === 1 ? "" : "s"} tagged ${t} — tap to filter`)).join("\n        ")}
        ${
          rest.length > 0
            ? `<details id="filter-tags-more"><summary>+${rest.length} more tags</summary><div class="tag-tail">${rest
                .map(([t, n]) => chip(t, `${t} ${n}`, `${n} item${n === 1 ? "" : "s"} tagged ${t} — tap to filter`))
                .join("\n        ")}</div></details>`
            : ""
        }
        ${chip("__untagged__", `untagged ${untagged}`, "show ONLY items with no tags — the tagging-backlog hunting set (W-019)")}
      </div>
      <button type="button" id="filter-clear" title="clear search text and all tag filters" hidden>clear</button>
    </div>
    <div id="collapse-strip" aria-label="collapse/expand columns">
      ${["Backlog", "Todo", "In Progress", "Done"]
        .map(
          (c) =>
            `<button type="button" class="col-toggle" data-col-toggle="${esc(c)}" title="collapse/expand the ${esc(c)} column">${esc(c)} <span class="col-toggle-icon" aria-hidden="true">▾</span></button>`,
        )
        .join("\n      ")}
    </div>
  </div>
</div>`
}

/**
 * The confirmation modal (I-206) lives in the page SHELL, deliberately OUTSIDE
 * <main id="board-root"> — the only subtree the poll morph touches (client.ts /
 * morph.ts). A modal is browser-owned transient UI state the markup doesn't
 * carry (like open <details> / focus), so a poll landing while it's open would
 * rip it out mid-decision (I-186). Keeping it out of the morphed region means
 * the morph physically cannot reach it — no preserve-list entry needed, the
 * cleanest guarantee. Hidden by default; the intercept script (client.ts) fills
 * the title/body, sets the Confirm severity class, and toggles [hidden].
 */
function confirmModalHtml(): string {
  return `<div id="confirm-modal" class="modal-scrim" hidden role="dialog" aria-modal="true" aria-labelledby="confirm-title" aria-describedby="confirm-body">
  <div class="modal">
    <h2 id="confirm-title" class="modal-title"></h2>
    <p id="confirm-body" class="modal-body"></p>
    <div class="modal-actions">
      <button type="button" id="confirm-cancel" class="act modal-cancel">Cancel</button>
      <button type="button" id="confirm-ok" class="act modal-confirm">Confirm</button>
    </div>
  </div>
</div>`
}

/**
 * Serialize BoardState for the inline JSON island. `</script` is escaped so a
 * string value in the state can never break out of the script element.
 */
function jsonIsland(state: BoardState): string {
  return JSON.stringify(state).replaceAll("</", "<\\/")
}

/**
 * ── TAB ADDITION (WI-062 slice 3) — NOT present upstream ─────────────────────
 * The board SECTION of renderBoardBody, exposed separately for the DSH tab: the
 * ported tab host has no page chrome (the dsh shell owns it) and no data source
 * for the sessions/capabilities/dreams/messages sections (I-116 topology — those
 * opencode-era feeds are dead under dsh), so the tab renders exactly the lanes:
 * the filter-count heading, the #filter-corpus island, and kanbanSection — every
 * builder called here is the upstream one, byte-ported this file. The
 * fixture-mode line adapts the write-path wording: under dsh the write path is
 * SEALED (WI-062), not fixture-mode awar.
 */
export function renderBoardSection(state: BoardState, notices: Notice[] = []): string {
  const { dreams, messages } = state
  void dreams
  void messages
  const cardCtx: CardCtx = {
    guiBaseUrl: state.guiBaseUrl,
    mirror: state.sessions,
    writesEnabled: state.writesEnabled,
    sessionBackend: state.sessionBackend,
    decisions: state.promoteDecisions,
    todoSubStates: state.todoSubStates,
    actionRequired: state.actionRequired,
    sessionStatus: state.sessionStatus,
  }
  const noticesHtml =
    notices.length === 0
      ? ""
      : `<div class="notices">${notices
          .map((n) => `<div class="notice"><span class="mono dim">${fmtTime(n.at)}</span> ${esc(n.text)}</div>`)
          .join("")}</div>`

  // The meta line (workspace · generated · 15s · build badge) rides here — the
  // badge is the I-152 staleness handle (stable id="build-badge") and the tab
  // engine stamps the freshness verdict onto it after every morph. The h1 is
  // NOT ported (the dsh shell owns page chrome).
  const metaLine = `<div class="meta mono">workspace ${esc(state.workspaceRoot)} · generated ${esc(state.generatedAt)} · live refresh 15s · ${buildBadge(state.buildSha)}</div>`
  // NOT "Phase 1 · read-only" — the read-only subtitle lives in the tab shell
  // (ported visually from the slice-2 panel); this section keeps the heading +
  // live filter count + corpus island + lanes, and nothing else.
  return `${metaLine}
<h2>Board <span class="count">(${state.items.length} items · ${state.board.sessionOnly.length} session-only)</span> <span id="filter-count" class="count" title="how many work items the current filter shows / total — updated live by the filter bar"></span></h2>
${noticesHtml}
${kanbanSection(state.board, cardCtx, state.items)}
${state.writesEnabled ? "" : '<div class="meta">read-only view — the board write path stays sealed behind the hive_board_* tools (WI-062)</div>'}`
}
