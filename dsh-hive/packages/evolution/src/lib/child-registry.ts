import fs from "fs"
import path from "path"

/**
 * WI-122 — the child registry: the durable metadata ledger for HIVE children
 * (the dispatch roster's lifecycle + task/hat binding layer).
 *
 * The dsh subagent runtime owns the session facts (ids, labels, activity);
 * this ledger owns what the runtime has no field for — which work item each
 * child serves, which hats it wears as the set grows (dispatch outfit +
 * mid-task donning), and its lifecycle state (`active` → `archived`).
 * Resumability is deliberately NOT touched: archiving only flips this ledger
 * row — the child's session persists and `hive_send` still cold-resumes it.
 *
 * Layout mirrors the awaken ledger's IO conventions exactly (an
 * `<directory>/.helm/agents/hive-children.json` JSON file, tolerant
 * fall-back-to-empty reads, mkdir -p + pretty-printed write. The audit trail
 * (`hive-children-audit.jsonl`) mirrors hive_retire's append-only JSONL:
 * every dispatch-binding, don, archive and restore event lands there.
 */

export type ChildLifecycle = "active" | "archived"
export type HatDonVia = "dispatch" | "self" | "steered"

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

export function childrenAuditPath(directory: string): string {
  return path.join(directory, ".helm", "agents", "hive-children-audit.jsonl")
}

/** Board-grammar WI normalisation (case + zero-padding forgiving), shared with the dispatch param. */
export function normaliseWiId(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined
  const m = raw.trim().toUpperCase().match(/^WI-(\d+)$/)
  if (!m) return undefined
  return `WI-${String(parseInt(m[1]!, 10)).padStart(3, "0")}`
}

const WI_DISPLAY_PATTERN = /^WI-\d+$/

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

export function writeChildrenLedger(directory: string, ledger: ChildrenLedger): void {
  const file = childrenLedgerPath(directory)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), "utf8")
  fs.renameSync(tmp, file)
}

/**
 * Read-modify-write update of ONE child record. The mutator receives the
 * prior record (or a minted default); its return value is persisted. Returns
 * the new record.
 */
export function updateChild(
  directory: string,
  childId: string,
  mutate: (prior: ChildRecord) => ChildRecord
): ChildRecord {
  const ledger = readChildrenLedger(directory)
  const prior: ChildRecord = ledger.children[childId] ?? {
    childId,
    hats: [],
    state: "active",
    dispatchedAt: new Date().toISOString(),
  }
  const next = mutate(prior)
  ledger.children[childId] = next
  writeChildrenLedger(directory, ledger)
  return next
}

export type ChildAuditEvent =
  | { event: "registered"; childId: string; by: string; detail: Record<string, unknown> }
  | { event: "hat-don"; childId: string; by: string; detail: Record<string, unknown> }
  | { event: "archived"; childId: string; by: string; detail: Record<string, unknown> }
  | { event: "restored"; childId: string; by: string; detail: Record<string, unknown> }
  | { event: "wi-bound"; childId: string; by: string; detail: Record<string, unknown> }

/** Append-only audit (hive_retire's JSONL pattern). Best-effort: never throws. */
export function appendChildAudit(directory: string, entry: ChildAuditEvent): void {
  try {
    const file = childrenAuditPath(directory)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(
      file,
      `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`,
      "utf8",
    )
  } catch {
    // audit is diagnostics, never load-bearing control flow
  }
}

// ── lifecycle verbs ───────────────────────────────────────────────────────────

export interface RegisterChildInit {
  childId: string
  address?: string
  label?: string
  parentSessionId?: string
  shape?: "resident" | "one-shot"
  mail?: string
  wi?: string
  hatRevs?: Record<string, number>
}

/** Creates (or refreshes) the ledger row a dispatch produces; audit-logged. */
export function registerChild(directory: string, init: RegisterChildInit): ChildRecord {
  const wi = normaliseWiId(init.wi)
  const record = updateChild(directory, init.childId, (prior) => ({
    ...prior,
    childId: init.childId,
    ...(init.address !== undefined ? { address: init.address } : {}),
    ...(init.label !== undefined ? { label: init.label } : {}),
    ...(init.parentSessionId !== undefined && init.parentSessionId !== "" ? { parentSessionId: init.parentSessionId } : {}),
    ...(init.shape !== undefined ? { shape: init.shape } : {}),
    ...(init.mail !== undefined && init.mail !== "" ? { mail: init.mail } : {}),
    ...(wi !== undefined ? { wi } : {}),
    // re-dispatching the same coordinator label refreshes liveness, never state
    state: prior.state === "archived" ? "archived" : "active",
    dispatchedAt: prior.dispatchedAt ?? new Date().toISOString(),
  }))
  appendChildAudit(directory, {
    event: "registered",
    childId: init.childId,
    by: init.parentSessionId ?? "unknown",
    detail: { ...(wi ? { wi } : {}), ...(init.label ? { label: init.label } : {}), ...(init.address ? { address: init.address } : {}) },
  })
  if (wi !== undefined) {
    appendChildAudit(directory, { event: "wi-bound", childId: init.childId, by: init.parentSessionId ?? "unknown", detail: { wi } })
  }
  return record
}

export interface DonHatInput {
  childId: string
  hat: string
  revAtDon: number
  via: HatDonVia
  by?: string
  /** The wearer's mailbox identity — captured when the wear-altering call runs inside the child. */
  mail?: string
}

/** Adds the hat to the child's worn set (re-don refreshes the ingested revision). */
export function donHat(directory: string, input: DonHatInput): { ok: true; record: ChildRecord } | { ok: false; message: string } {
  const ledger = readChildrenLedger(directory)
  const known = ledger.children[input.childId]
  if (known === undefined) {
    return {
      ok: false,
      message:
        `Refused: session ${input.childId} has no child-registry record — hats ride dispatch metadata ` +
        `(children dispatched via helm_crew_dispatch). Nothing was recorded.`,
    }
  }
  const entry: WornHat = { hat: input.hat, revAtDon: input.revAtDon, at: new Date().toISOString(), via: input.via }
  const record = updateChild(directory, input.childId, (prior) => ({
    ...prior,
    // The mailbox identity rides the first don that runs INSIDE the child
    // (dispatch cannot know it — the runtime mints the child's agent id).
    ...(input.mail !== undefined && input.mail !== "" && input.mail !== "_coordinator" ? { mail: input.mail } : {}),
    // Map-replace keeps the worn set's first-don order stable; a re-don
    // refreshes the ingested revision in place instead of reordering.
    hats: prior.hats.some((h) => h.hat === input.hat)
      ? prior.hats.map((h) => (h.hat === input.hat ? entry : h))
      : [...prior.hats, entry],
  }))
  appendChildAudit(directory, {
    event: "hat-don",
    childId: input.childId,
    by: input.by ?? input.childId,
    detail: { hat: input.hat, revAtDon: input.revAtDon, via: input.via },
  })
  return { ok: true, record }
}

export interface ArchiveInput {
  childId: string
  by: string
  reason?: string
}

export type ArchiveResult =
  | { ok: true; record: ChildRecord }
  | { ok: false; reason: "unknown-child" | "already-archived" | "already-active"; message: string }

/**
 * Archive = roster state only. The child's session persists on disk; a later
 * hive_send cold-resumes it exactly as before, with the WI linkage intact.
 */
export function archiveChild(directory: string, input: ArchiveInput): ArchiveResult {
  const ledger = readChildrenLedger(directory)
  const known = ledger.children[input.childId]
  if (known === undefined) {
    return {
      ok: false,
      reason: "unknown-child",
      message:
        `Refused: session ${input.childId} has no child-registry record (children dispatched before the registry keep roster-only entries). Nothing was archived.`,
    }
  }
  if (known.state === "archived") {
    return { ok: false, reason: "already-archived", message: `Refused: ${input.childId} is already archived.` }
  }
  const record = updateChild(directory, input.childId, (prior) => ({
    ...prior,
    state: "archived",
    archivedAt: new Date().toISOString(),
    archivedBy: input.by,
    ...(input.reason !== undefined && input.reason.trim() !== "" ? { archiveReason: input.reason.trim() } : {}),
    restoredAt: undefined,
  }))
  appendChildAudit(directory, {
    event: "archived",
    childId: input.childId,
    by: input.by,
    detail: { ...(input.reason ? { reason: input.reason } : {}), wi: record.wi ?? null },
  })
  return { ok: true, record }
}

export function restoreChild(directory: string, input: ArchiveInput): ArchiveResult {
  const ledger = readChildrenLedger(directory)
  const known = ledger.children[input.childId]
  if (known === undefined) {
    return {
      ok: false,
      reason: "unknown-child",
      message: `Refused: session ${input.childId} has no child-registry record. Nothing was restored.`,
    }
  }
  if (known.state === "active") {
    return { ok: false, reason: "already-active", message: `Refused: ${input.childId} is already active on the roster.` }
  }
  const record = updateChild(directory, input.childId, (prior) => ({
    ...prior,
    state: "active",
    restoredAt: new Date().toISOString(),
    archivedAt: undefined,
    archivedBy: undefined,
    archiveReason: undefined,
  }))
  appendChildAudit(directory, { event: "restored", childId: input.childId, by: input.by, detail: { wi: record.wi ?? null } })
  return { ok: true, record }
}

// ── queries ───────────────────────────────────────────────────────────────────

/** Active children wearing a given hat — the wearer-notification subscription list. */
export function activeWearersOf(
  directory: string,
  hatId: string
): Array<{ childId: string; mail?: string; wi?: string; revAtDon: number }> {
  const ledger = readChildrenLedger(directory)
  const out: Array<{ childId: string; mail?: string; wi?: string; revAtDon: number }> = []
  for (const rec of Object.values(ledger.children)) {
    if (rec.state === "archived") continue // archived bosuns get no notice
    const worn = rec.hats.find((h) => h.hat === hatId)
    if (worn) out.push({ childId: rec.childId, ...(rec.mail ? { mail: rec.mail } : {}), ...(rec.wi ? { wi: rec.wi } : {}), revAtDon: worn.revAtDon })
  }
  return out
}

/** Children bound to a work item, active first, then by dispatch time. */
export function childrenOfWi(directory: string, wi: string): ChildRecord[] {
  const normalised = normaliseWiId(wi)
  if (!normalised) return []
  const ledger = readChildrenLedger(directory)
  return Object.values(ledger.children)
    .filter((rec) => rec.wi === normalised)
    .sort((a, b) => (a.state === b.state ? a.dispatchedAt.localeCompare(b.dispatchedAt) : a.state === "active" ? -1 : 1))
}

export function isWiId(raw: string | undefined): boolean {
  return WI_DISPLAY_PATTERN.test(String(raw ?? ""))
}
