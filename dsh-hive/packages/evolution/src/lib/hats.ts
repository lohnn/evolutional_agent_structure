import fs from "fs"
import path from "path"

/**
 * WI-122 — the hat store: shared role dossiers with CAS revision control.
 *
 * A hat is one markdown dossier per domain at `<directory>/.helm/hats/<id>.md`.
 * The TOOL owns the frontmatter (metadata block); writers own only the body —
 * every write passes the new body text plus `expectedRevision`, the revision
 * the write is based on:
 *
 *     ---
 *     hat: jarvis
 *     title: Home-lab brain (jarvis, Raspberry Pi 4)
 *     revision: 3
 *     updated: 2026-12-05T01:23:45.678Z
 *     writers:
 *       - <writer>: <one-line note>
 *     ---
 *     <free-form prose body>
 *
 * Revision semantics (spec invariant 2 — no blind last-writer-wins, ever):
 *   - the revision is a monotonic integer; revision 0 means "hat does not
 *     exist yet", so creating a hat is expectedRevision 0 → revision 1;
 *   - a write whose expectedRevision ≠ the store's current revision is
 *     REFUSED with the current revision named — the writer re-reads, merges
 *     its delta against the fresh text, and retries (the re-read-before-write
 *     contract for handover deltas); and
 *   - every successful write bumps the revision by exactly one and stamps
 *     `updated` + a `writers:` entry, so reads always know who last moved it.
 *
 * Reader/writer notifications are NOT this module's concern: `writeHat`
 * accepts an optional `onWrite` callback (hatId, fromRev, toRev, writer,
 * note) and the tool layer bridges it to the hivemind mailbox + the
 * worn-hat registry (`lib/child-registry.ts`). Keeping the transport out of
 * the store is what makes the CAS logic testable without a mailbox.
 *
 * The frontmatter parser is regex-line style — the same deliberate no-YAML-
 * dependency convention as lib/material.ts and the roster readers. A hand
 * edit of a hat file must bump `revision:` itself (the store cannot detect a
 * same-revision hand edit; the tools print the advisory).
 */

export const HATS_DIRNAME = "hats"

export interface HatFrontmatter {
  hat: string
  title: string
  revision: number
  updated: string
  writers: string[]
}

export interface HatRead extends HatFrontmatter {
  file: string
  /** The dossier prose — everything after the frontmatter block, trimmed. */
  body: string
  /**
   * True when the frontmatter is missing or malformed — the file is shown,
   * the report names it, and the next CAS write REBUILDS the metadata block.
   */
  malformed?: boolean
}

export interface HatSummary {
  id: string
  title: string
  revision: number
  updated: string
  writers: string[]
  /** First paragraph of the body (~2 sentences) for list views. */
  excerpt: string
  malformed?: boolean
}

export interface HatWriteInput {
  /** The revision this write is based on. 0 = create. REQUIRED by the CAS contract. */
  expectedRevision: number
  /** The COMPLETE new body (everything after the frontmatter). The store owns metadata. */
  body: string
  /** Who is writing (session/agent identity) — stamped in the `writers:` list. */
  writer: string
  /** One-line note recorded alongside the writer. */
  note?: string
  /** New title — only applied when provided (create REQUIRES it). */
  title?: string
  /** Optional recipient callback (see module comment). */
  onWrite?: (event: HatWriteEvent) => void
}

export interface HatWriteEvent {
  hatId: string
  fromRev: number
  toRev: number
  writer: string
  note: string
}

export type HatWriteResult =
  | { ok: true; hatId: string; revision: number; file: string }
  | { ok: false; reason: "bad-id" | "bad-body" | "not-found" | "exists" | "stale" | "io"; message: string }

const HAT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/
const MAX_BODY_BYTES = 128 * 1024
const MAX_TITLE_BYTES = 200
const WRITER_HISTORY_MAX = 8

export function hatsDir(directory: string): string {
  return path.join(directory, ".helm", HATS_DIRNAME)
}

function hatFile(directory: string, id: string): string {
  return path.join(hatsDir(directory), `${id}.md`)
}

/** Normalise a user-typed hat id: trim, strip a .md suffix, lowercase. */
export function normaliseHatId(id: string): string {
  return String(id ?? "").trim().replace(/\.md$/i, "").toLowerCase()
}

export const isHatId = (id: string): boolean => HAT_ID_PATTERN.test(id)

// ── frontmatter (regex-line style — no YAML dependency) ──────────────────────

export function renderHatFrontmatter(fm: HatFrontmatter): string {
  const lines = [
    "---",
    `hat: ${fm.hat}`,
    `title: ${fm.title}`,
    `revision: ${fm.revision}`,
    `updated: ${fm.updated}`,
    "writers:",
    ...fm.writers.map((w) => `  - ${w}`),
    "---",
  ]
  return `${lines.join("\n")}\n`
}

/**
 * Parse one hat file. Tolerant: a malformed frontmatter block still returns
 * the body with `malformed: true` (and a zero revision, so the file can only
 * be re-based via expectedRevision 0 — a deliberate safety property: a
 * corrupted metadata block cannot silently claim a revision it never had).
 */
export function parseHatFile(id: string, filePath: string, raw: string): HatRead {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) {
    return { hat: id, title: id, revision: 0, updated: "", writers: [], file: filePath, body: raw.trim(), malformed: true }
  }
  let hat = id
  let title = ""
  let revision = 0
  let updated = ""
  const writers: string[] = []
  let currentList: string[] | undefined
  for (const line of m[1]!.split(/\r?\n/)) {
    const listMatch = line.match(/^\s+-\s+(.*)$/)
    if (listMatch) {
      currentList?.push(listMatch[1]!.trim())
      continue
    }
    currentList = undefined
    const kv = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/)
    if (!kv) continue
    const [, key, value] = kv as unknown as [string, string, string]
    if (key === "hat") { hat = value.trim(); currentList = undefined }
    else if (key === "title") { title = value.trim(); currentList = undefined }
    else if (key === "revision") { const n = parseInt(value.trim(), 10); if (Number.isFinite(n)) revision = n; currentList = undefined }
    else if (key === "updated") { updated = value.trim(); currentList = undefined }
    else if (key === "writers") { currentList = writers }
  }
  const body = raw.slice(m[0].length).trim()
  return {
    hat,
    title: title || id,
    revision,
    updated,
    writers: writers.filter((w) => w !== ""),
    file: filePath,
    body,
    ...(m[1]!.length === 0 ? { malformed: true } : {}),
  }
}

// ── reads ─────────────────────────────────────────────────────────────────────

export function readHat(directory: string, rawId: string): HatRead | undefined {
  const id = normaliseHatId(rawId)
  if (!isHatId(id)) return undefined
  const file = hatFile(directory, id)
  let raw: string
  try {
    raw = fs.readFileSync(file, "utf8")
  } catch {
    return undefined
  }
  return parseHatFile(id, file, raw)
}

function excerptOf(body: string): string {
  const firstPara = body.split(/\n\s*\n/).find((p) => p.trim() !== "") ?? ""
  const flat = firstPara.replace(/\s+/g, " ").trim()
  return flat.length > 140 ? `${flat.slice(0, 137)}…` : flat
}

export function hatSummary(id: string, read: HatRead): HatSummary {
  return {
    id: read.hat,
    title: read.title,
    revision: read.revision,
    updated: read.updated,
    writers: read.writers,
    excerpt: excerptOf(read.body),
    ...(read.malformed ? { malformed: true } : {}),
  }
}

/** The full wardrobe, sorted by hat id. */
export function listHats(directory: string): HatSummary[] {
  let entries: string[]
  try {
    entries = fs.readdirSync(hatsDir(directory))
  } catch {
    return []
  }
  const reads: HatRead[] = []
  for (const entry of entries) {
    if (!entry.endsWith(".md")) continue
    const id = normaliseHatId(entry)
    if (!isHatId(id)) continue
    const read = readHat(directory, id)
    if (read) reads.push(read)
  }
  return reads.sort((a, b) => a.hat.localeCompare(b.hat)).map((read) => hatSummary(read.hat, read))
}

// ── writes (CAS) ──────────────────────────────────────────────────────────────

/**
 * The CAS write. Never throws for contract reasons — refusals are values,
 * only an unexpected IO failure returns `reason: "io"`.
 */
export function writeHat(directory: string, rawId: string, input: HatWriteInput): HatWriteResult {
  const id = normaliseHatId(rawId)
  if (typeof id !== "string" || !isHatId(id)) {
    return {
      ok: false,
      reason: "bad-id",
      message:
        "Refused: hat ids are lowercase [a-z0-9] with dashes, 1-64 chars (e.g. \"jarvis\"). Nothing was written.",
    }
  }
  const body = typeof input.body === "string" ? input.body : ""
  if (body.trim() === "") {
    return { ok: false, reason: "bad-body", message: "Refused: an empty dossier body is not a write. Nothing was written." }
  }
  if (Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) {
    return {
      ok: false,
      reason: "bad-body",
      message: `Refused: body exceeds ${MAX_BODY_BYTES} bytes (${Buffer.byteLength(body, "utf8")}). A hat is a dossier, not an archive — keep the fat facts and point at deeper artifacts instead.`,
    }
  }
  const writer = (typeof input.writer === "string" ? input.writer.trim() : "") || "unknown"
  const note = (typeof input.note === "string" ? input.note.trim() : "") || ""
  const title =
    typeof input.title === "string" && input.title.trim() !== ""
      ? input.title.trim().slice(0, MAX_TITLE_BYTES)
      : undefined

  const current = readHat(directory, id)
  // A malformed metadata block cannot certify a revision, so its effective
  // revision is 0 — the ONLY safe write is a full re-base at expectedRevision
  // 0 (re-establishes revision 1). A valid write with the wrong base is the
  // ordinary stale refusal below.
  const rebase = current?.malformed === true
  const currentRev = !current || rebase ? 0 : current.revision

  if (typeof input.expectedRevision !== "number" || !Number.isInteger(input.expectedRevision) || input.expectedRevision < 0) {
    return {
      ok: false,
      reason: "stale",
      message:
        "Refused: expectedRevision must be a non-negative integer — the revision this write is based on, " +
        "0 = the hat does not exist yet. Nothing was written.",
    }
  }
  // CAS check. Single-threaded fs + the rename-write below make this atomic
  // enough for tonight's hat store: two writers must serialise through the
  // read-modify-write, and the loser's stale base is refused, never merged.
  if (input.expectedRevision !== currentRev) {
    return {
      ok: false,
      reason: input.expectedRevision === 0 && !rebase && current !== undefined ? "exists" : "stale",
      message: rebase
        ? `Refused: ${id}.md has a malformed/absent metadata block — the store cannot certify a revision for it. ` +
          `The only safe write is a full re-base: write with expectedRevision 0 (plus a title) to re-establish revision 1. ` +
          `Nothing was written.`
        : `Refused: stale base — your write is based on revision ${input.expectedRevision}, the store holds revision ${currentRev}. ` +
          `Re-read the hat (it returns the current text + revision), merge your delta against THAT text, and write again with expectedRevision ${currentRev}. ` +
          `No update was lost; nothing was written.`,
    }
  }
  if (current === undefined && !title) {
    return {
      ok: false,
      reason: "not-found",
      message:
        `Refused: hat "${id}" does not exist and no title was given — creating a hat requires a title (expectedRevision 0). ` +
        `Nothing was written. Run list first: another bosun may have authored it mid-task.`,
    }
  }

  const toRev = currentRev + 1
  const now = new Date().toISOString()
  const prevWriters = (current?.writers ?? []).slice(-(WRITER_HISTORY_MAX - 1))
  const fm: HatFrontmatter = {
    hat: id,
    title: title ?? current?.title ?? id,
    revision: toRev,
    updated: now,
    writers: [...prevWriters, `${writer}: ${note || `(revision ${currentRev} → ${toRev})`}`],
  }
  const file = hatFile(directory, id)
  const rendered = `${renderHatFrontmatter(fm)}\n${body.trim()}\n`
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
    fs.writeFileSync(tmp, rendered, "utf8")
    fs.renameSync(tmp, file)
  } catch (err) {
    return {
      ok: false,
      reason: "io",
      message: `Write failed (nothing changed): ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  const event: HatWriteEvent = { hatId: id, fromRev: currentRev, toRev, writer, note }
  try {
    input.onWrite?.(event)
  } catch {
    // a failing notify must never fail a completed CAS write
  }
  return { ok: true, hatId: id, revision: toRev, file }
}
