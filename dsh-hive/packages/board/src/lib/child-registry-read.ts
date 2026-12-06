import fs from "fs"
import path from "path"

/**
 * WI-124 — the READ half of the child registry, hoisted into @hive/dsh-board.
 *
 * The dsh subagent runtime owns the session facts (ids, labels, activity);
 * this ledger owns what the runtime has no field for — which work item each
 * child serves and its lifecycle state (`active` → `archived`). The file is
 * `<directory>/.helm/agents/hive-children.json` (an "agents" IO convention
 * shared with the awaken ledger; tolerant fall-back-to-empty reads).
 *
 * WHY THIS LIVES IN BOARD (the import-direction fix, WI-124): the handover
 * checklist (`lib/handover.ts`) is composed on TWO close paths — the
 * evolution-side /board-close command and this package's owner-only
 * hive_board_close tool — and reads this ledger. The board cannot import
 * @hive/dsh-evolution (evolution imports board; the import would cycle the
 * workspace), so the checker's read-only dependency moved DOWN. The WRITE
 * half (register/don/archive/restore + the peer address book + the audit
 * JSONL) stays in @hive/dsh-evolution/src/lib/child-registry.ts next to the
 * crew/peer tools that own it; evolution re-exports THIS module's names, so
 * every import site keeps working byte-identically.
 */

export type ChildLifecycle = "active" | "archived"
export type HatDonVia = "dispatch" | "self" | "steered"
/** WI-123 — what the row binds: a dispatched subagent child, or a top-level peer session. */
export type CrewKind = "child" | "peer"

export interface WornHat {
  hat: string
  /** The hat revision at the moment of donning — the "ingested" marker. */
  revAtDon: number
  at: string
  via: HatDonVia
}

export interface ChildRecord {
  childId: string
  /** The dispatch address the label is prefixed by ("capability/x", "builtin/y", role preset). */
  address?: string
  label?: string
  parentSessionId?: string
  shape?: "resident" | "one-shot"
  /** The privileged caller identity the hivemind mailbox addresses (the child's agent id or a capability name). */
  mail?: string
  /**
   * WI-123 — the row's crew kind. Absent = "child" (every pre-WI-123 row).
   * "peer" marks a TOP-LEVEL session spawned by helm_peer_spawn (driven via
   * ctx.agents, not the subagent runtime).
   */
  kind?: CrewKind
  /** WI-123 (peers) — the agent preset the peer session was composed with. */
  preset?: string
  /** The bound work item, normalised ("WI-012") — the 1:1 task binding. */
  wi?: string
  hats: WornHat[]
  state: ChildLifecycle
  dispatchedAt: string
  archivedAt?: string
  archivedBy?: string
  archiveReason?: string
  restoredAt?: string
}

export interface ChildrenLedger {
  v: 1
  children: Record<string, ChildRecord>
}

export function childrenLedgerPath(directory: string): string {
  return path.join(directory, ".helm", "agents", "hive-children.json")
}

/** Board-grammar WI normalisation (case + zero-padding forgiving), shared with the dispatch param. */
export function normaliseWiId(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const m = raw.trim().toUpperCase().match(/^WI-(\d+)$/)
  if (!m) return undefined
  return `WI-${String(parseInt(m[1]!, 10)).padStart(3, "0")}`
}

/** Tolerant read: any parse failure degrades to a fresh empty ledger. */
export function readChildrenLedger(directory: string): ChildrenLedger {
  try {
    const raw = JSON.parse(fs.readFileSync(childrenLedgerPath(directory), "utf8"))
    if (raw && typeof raw === "object" && raw.children && typeof raw.children === "object" && raw.children !== null) {
      return { v: 1, children: raw.children as Record<string, ChildRecord> }
    }
    return { v: 1, children: {} }
  } catch {
    // A FRESH object every time: callers mutate the returned ledger in place
    // (updateChild), and a shared module-level constant would leak state
    // across directories and reads (caught by wi-122-child-registry tests).
    return { v: 1, children: {} }
  }
}

/** Every child record bound to a work item, archived rows last, oldest first. */
export function childrenOfWi(directory: string, wi: string): ChildRecord[] {
  const normalised = normaliseWiId(wi)
  if (!normalised) return []
  const ledger = readChildrenLedger(directory)
  return Object.values(ledger.children)
    .filter((rec) => rec.wi === normalised)
    .sort((a, b) => (a.state === b.state ? a.dispatchedAt.localeCompare(b.dispatchedAt) : a.state === "active" ? -1 : 1))
}
