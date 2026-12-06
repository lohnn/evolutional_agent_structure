import fs from "fs"
import path from "path"

import { readHat } from "./hat-read.js"
import { childrenOfWi, type ChildRecord } from "./child-registry-read.js"

/**
 * WI-122 — the handover checklist ("done means three things"), read-only.
 * WI-124 — hoisted from @hive/dsh-evolution/src/lib/handover.ts INTO the
 * board package, byte-for-byte IDENTICAL in behavior: the close verb is now
 * written on TWO paths (the evolution /board-close command and the board's
 * owner-only hive_board_close tool), both must compose the SAME advisory,
 * and the board cannot import evolution (it would cycle the workspace —
 * evolution imports board). One checker lives here; evolution's module
 * re-exports it, so its public surface and its /board-close verdict text
 * stay untouched. The hoist also completes the follow-up the WI-122 night
 * build logged: the tools package (hive_dream_complete) CAN import board,
 * so the dream-path close now prints the checklist too.
 *
 * Composed from artifacts only (never transcripts): the child registry's
 * task/hat binding, the hat store's current revisions + writer stamps, and
 * the per-session dream-residue journals. The board close path surfaces this
 * as an ADVISORY — it never blocks a transition (spec decision: advisory-
 * with-log first). The reviewer ack is the close/reason line the reviewer
 * signs; it is not machine-checkable and the checklist says so.
 */

export interface HandoverCheck {
  wi: string
  /** Human-readable lines; every line begins ✓ / ⚠ / ✗ / —. */
  lines: string[]
  /** Count of ⚠/✗ lines — the advisory's "open items" number. */
  open: number
}

/**
 * Head+tail truncation: ids that share a long prefix (session-…) must stay
 * Distinguishable in the checklist rows — a head-only cut turned two
 * different children into identical "session-…" labels (caught by test).
 */
function shortId(id: string): string {
  return id.length > 16 ? `${id.slice(0, 12)}…${id.slice(-4)}` : id
}

function hatLastWriter(hatWriters: readonly string[]): string {
  const last = hatWriters[hatWriters.length - 1]
  if (last === undefined) return "unknown"
  return last.split(":")[0]?.trim() || "unknown"
}

function writerIsChild(hatWriters: readonly string[], child: ChildRecord): string | undefined {
  for (let i = hatWriters.length - 1; i >= 0; i--) {
    const entry = hatWriters[i]!
    const who = entry.split(":")[0]?.trim()
    if (who === child.childId || (child.mail !== undefined && who === child.mail)) return entry
  }
  return undefined
}

/** Does this child's session have a dream-residue journal on disk? */
export function hasDreamResidue(directory: string, childId: string): boolean {
  const rawDir = path.join(directory, ".helm", "dreams", "raw")
  let entries: string[]
  try {
    entries = fs.readdirSync(rawDir)
  } catch {
    return false
  }
  return entries.some((f) => f.includes(childId))
}

export function handoverChecklist(directory: string, wi: string): HandoverCheck {
  const lines: string[] = []
  let open = 0
  const open_ = (text: string) => {
    lines.push(text)
    open++
  }
  const children = childrenOfWi(directory, wi)
  if (children.length === 0) {
    return {
      wi,
      open: 0,
      lines: [
        `— (no child-registry records bound to ${wi}: dispatched before the registry, or dispatched without wi:)`,
        `Handover review is manual for this close — hat deltas: verify wearers updated their dossiers; dreams: verify residue exists; reviewer ack: the close reason line is the record.`,
      ],
    }
  }
  const active = children.filter((c) => c.state === "active")
  for (const child of children) {
    const state = child.state === "archived" ? "archived" : "ACTIVE (still on the roster)"
    const head = `child ${shortId(child.childId)} · ${state}${child.label ? ` — ${child.label}` : ""}`
    if (child.hats.length === 0) {
      lines.push(`— ${head}: no hats recorded (dispatched without hat:/donned none)`)
    }
    for (const worn of child.hats) {
      const read = readHat(directory, worn.hat)
      if (!read) {
        open_(`✗ ${head}: hat "${worn.hat}" in the worn set but missing from the wardrobe — remove or recreate before relying on it`)
        continue
      }
      const writerEntry = writerIsChild(read.writers, child)
      if (writerEntry !== undefined) {
        lines.push(`✓ ${head}: hat ${worn.hat} @ rev ${read.revision} — this child's delta is the latest write (${writerEntry})`)
      } else if (read.revision === worn.revAtDon) {
        lines.push(`✓ ${head}: hat ${worn.hat} @ rev ${read.revision} — unchanged since this child ingested it`)
      } else {
        const mover = hatLastWriter(read.writers)
        open_(
          `⚠ ${head}: hat ${worn.hat} moved to rev ${read.revision} (last writer ${shortId(mover)}) after this child ingested rev ${worn.revAtDon} — ` +
            `re-read ${worn.hat}.md, merge the delta, write against the fresh revision`,
        )
      }
    }
    const residue = hasDreamResidue(directory, child.childId)
    if (residue) {
      lines.push(`✓ ${head}: dream residue journal present`)
    } else if (child.state === "archived") {
      open_(`⚠ ${head}: no dream-residue journal found for this child's session — write it (helm_dream_residue) before retire`)
    } else {
      lines.push(`— ${head}: no residue yet (still active — expected if the work continues)`)
    }
  }
  const stillActive = active.length
  if (stillActive > 0) {
    lines.push(`— ${stillActive} child(ren) of ${wi} still active on the roster — archive each with helm_crew_archive when its part is done (roster hygiene, not a gate)`)
  }
  lines.push(`— reviewer ack: not machine-checkable — the close/release reason line is the recorded ack (advisory gate, per spec)`)
  return { wi, lines, open }
}

/** The compact advisory block the close paths append (spec: advisory-with-log). */
export function formatHandoverAdvisory(check: HandoverCheck): string {
  const head = check.open === 0
    ? `Handover advisory for ${check.wi}: ${check.lines.length} check(s), no open items — review from artifacts; the close reason line is the reviewer ack.`
    : `Handover advisory for ${check.wi}: ${check.open} OPEN item(s) — repository review expected before the task is called done:`
  const body = check.lines.map((l) => `  ${l}`).join("\n")
  return `${head}\n${body}\n  (advisory only — the transition proceeded; the checklist is hidden from no one)`
}
