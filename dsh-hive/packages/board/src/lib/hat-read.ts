import fs from "fs"
import path from "path"

/**
 * WI-124 — the READ half of the hat store, hoisted into @hive/dsh-board.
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
 * WHY THIS LIVES IN BOARD (the import-direction fix, WI-124): the handover
 * checklist (`lib/handover.ts`) is composed on TWO close paths — the
 * evolution-side /board-close command and this package's owner-only
 * hive_board_close tool — and reads the hat store + the child registry.
 * The board cannot import @hive/dsh-evolution (evolution imports board;
 * the import would cycle the workspace), so the checker's read-only
 * dependencies moved DOWN. The CAS WRITE half stays in
 * @hive/dsh-evolution/src/lib/hats.ts next to the helm_hat_* tools that own
 * it; evolution re-exports THIS module's names, so every import site keeps
 * working byte-identically. ONE parser, two consumers.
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

export const HAT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

export function hatsDir(directory: string): string {
  return path.join(directory, ".helm", HATS_DIRNAME)
}

export function hatFilePath(directory: string, id: string): string {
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
  const file = hatFilePath(directory, id)
  let raw: string
  try {
    raw = fs.readFileSync(file, "utf8")
  } catch {
    return undefined
  }
  return parseHatFile(id, file, raw)
}
