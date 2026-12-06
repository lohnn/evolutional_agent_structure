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
 * WI-123 — PEER ROWS (the address-book generalization): the same ledger also
 * records TOP-LEVEL peer sessions spawned by `hive_peer_spawn` (bosun peers,
 * and the spawning Helmsman's own row). A peer row is the SAME record shape
 * with `kind: "peer"`:
 *   - `childId` holds the peer's TOP-LEVEL session id (`peer-<uuid>`) — not a
 *     subagent child id; the session is driven through `ctx.agents`
 *     (`followup`/`resume`), never the subagent runtime.
 *   - `mail` is the peer's hivemind mailbox identity — the address
 *     hive_signal(hive_peer_message) routes to; the inbox file plus this
 *     ledger row are the durable mail→session routing table.
 *   - `parentSessionId` / `address` keep their roles: the spawning session
 *     (the Helmsman) and the registry display address (`peer/<mail>`).
 * Old rows (no `kind`) read as children (`undefined` ⇒ child) so every
 * existing consumer — helm_crew_children, hat notification, the handover
 * advisory, the roster — keeps working byte-identically. The FILE NAME stays
 * `hive-children.json`: it is the crew address book, and renaming would
 * orphan every deployed install.
 *
 * Layout mirrors the awaken ledger's IO conventions exactly (an
 * `<directory>/.helm/agents/hive-children.json` JSON file, tolerant
 * fall-back-to-empty reads, mkdir -p + pretty-printed write. The audit trail
 * (`hive-children-audit.jsonl`) mirrors hive_retire's append-only JSONL:
 * every dispatch-binding, don, archive and restore event lands there.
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
  | { event: "peer-registered"; childId: string; by: string; detail: Record<string, unknown> }
  | { event: "peer-mail"; childId: string; by: string; detail: Record<string, unknown> }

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

/**
 * WI-123 — resolve a PEER row by any address form the tools accept: the
 * top-level session id, the mailbox identity (`mail`), or the exact
 * `peer/<mail>` registry address. Children are deliberately NOT matched by
 * mail here — the subagent runtime owns child delivery (hive_send), and a
 * child's agent id colliding with a peer mail name must never hand that
 * child's mail to the peer wake path. `query` starting with an underscore is
 * refused (special hivemind recipients are never peer addresses).
 */
export function peerByKey(directory: string, query: string): ChildRecord | undefined {
  const q = String(query ?? "").trim()
  if (q === "" || q.startsWith("_")) return undefined
  const ledger = readChildrenLedger(directory)
  const exact = ledger.children[q]
  if (exact !== undefined && exact.kind === "peer") return exact
  const plain = q.startsWith("peer/") ? q.slice("peer/".length) : q
  return Object.values(ledger.children).find(
    (rec) => rec.kind === "peer" && (rec.mail === plain || rec.childId === plain)
  )
}

/** Peer rows, archived last, dispatch order within a state. */
export function allPeers(directory: string): ChildRecord[] {
  const ledger = readChildrenLedger(directory)
  return Object.values(ledger.children)
    .filter((rec) => rec.kind === "peer")
    .sort((a, b) => (a.state === b.state ? a.dispatchedAt.localeCompare(b.dispatchedAt) : a.state === "active" ? -1 : 1))
}

/** Mailbox-name guard for peer spawn: lowercase letters, digits, dashes (1-64). */
export function normaliseMailName(raw: string): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
}

export const isMailName = (raw: string): boolean => /^[a-z0-9-]{1,64}$/.test(raw)

// ── peer verbs (WI-123) ───────────────────────────────────────────────────────

export interface RegisterPeerInit {
  /** The peer's TOP-LEVEL session id (the spawn minted it). */
  sessionId: string
  /** The peer's hivemind mailbox identity — the durable routing address. */
  mail: string
  /** The spawning session (the Helmsman); recorded for trace + report routing. */
  parentSessionId?: string
  label?: string
  preset?: string
  wi?: string
  hatRevs?: Record<string, number>
}

const PEER_MAIL_TAKEN = (mail: string, holder: ChildRecord): string =>
  `Refused: the mailbox name "${mail}" belongs to ${holder.kind === "peer" ? `peer row ${holder.childId}` : `child ${holder.childId}`} — ` +
  `mailbox identities are the durable routing table (hive-children mail fields must stay 1:1). ` +
  `Pick another mail name, or reuse the existing row's address.`

/**
 * Register a TOP-LEVEL peer session (or refresh its wi/hat/label fields on a
 * re-spawn of the same session id — never a lifecycle flip). Refuses a mail
 * name already bound to another row: the mail identity IS the routing table.
 */
export function registerPeer(
  directory: string,
  init: RegisterPeerInit
): { ok: true; record: ChildRecord } | { ok: false; reason: "mail-taken" | "not-a-peer"; message: string } {
  const mail = normaliseMailName(init.mail)
  if (!isMailName(mail) || mail === "coordinator") {
    return { ok: false, reason: "not-a-peer", message: `Refused: "${mail}" is not a legal peer mail name — use lowercase letters, digits, dashes (reserved names and underscores are hivemind specials). Nothing was registered.` }
  }
  const ledger = readChildrenLedger(directory)
  const holder = Object.values(ledger.children).find((rec) => rec.mail === mail && rec.childId !== init.sessionId)
  if (holder !== undefined) {
    return { ok: false, reason: "mail-taken", message: PEER_MAIL_TAKEN(mail, holder) }
  }
  const wi = normaliseWiId(init.wi)
  const prior = ledger.children[init.sessionId]
  if (prior !== undefined && prior.kind !== "peer") {
    return {
      ok: false,
      reason: "not-a-peer",
      message: `Refused: session ${init.sessionId} is already registered as a child row — peer registration never retags an existing child. Nothing was registered.`,
    }
  }
  const record = updateChild(directory, init.sessionId, (p) => ({
    ...p,
    childId: init.sessionId,
    kind: "peer",
    mail,
    address: `peer/${mail}`,
    ...(init.label !== undefined ? { label: init.label } : {}),
    ...(init.parentSessionId !== undefined && init.parentSessionId !== "" ? { parentSessionId: init.parentSessionId } : {}),
    ...(init.preset !== undefined ? { preset: init.preset } : {}),
    ...(wi !== undefined ? { wi } : {}),
    ...(init.hatRevs !== undefined
      ? {
          hats: Object.entries(init.hatRevs).map(([hat, revAtDon]) => {
            const existing = p.hats.find((h) => h.hat === hat)
            return existing ?? { hat, revAtDon, at: new Date().toISOString(), via: "dispatch" as HatDonVia }
          }),
        }
      : {}),
    // A re-registration (same session id) never un-archives a row the
    // crew archived: liveness flips only from fresh.
    state: p.state === "archived" ? "archived" : "active",
    dispatchedAt: p.dispatchedAt ?? new Date().toISOString(),
  }))
  appendChildAudit(directory, {
    event: "peer-registered",
    childId: init.sessionId,
    by: init.parentSessionId ?? "unknown",
    detail: { mail, ...(wi ? { wi } : {}), ...(init.preset ? { preset: init.preset } : {}), ...(init.label ? { label: init.label } : {}) },
  })
  if (wi !== undefined) {
    appendChildAudit(directory, { event: "wi-bound", childId: init.sessionId, by: init.parentSessionId ?? "unknown", detail: { wi } })
  }
  return { ok: true, record }
}

/** Audit-bookkeeping for one admitted peer mail (the wake receipt, not the mail file). */
export function appendPeerMailAudit(directory: string, input: { sessionId: string; by: string; mailFrom: string; delivered: boolean; file?: string }): void {
  appendChildAudit(directory, {
    event: "peer-mail",
    childId: input.sessionId,
    by: input.by,
    detail: { mailFrom: input.mailFrom, delivered: input.delivered, ...(input.file ? { file: input.file } : {}) },
  })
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
