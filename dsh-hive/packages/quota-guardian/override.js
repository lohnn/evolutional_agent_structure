/**
 * dsh-quota-guardian — operator override store (grants that lift an
 * allowance pause) and the audit trail behind it.
 *
 * Files (operator-owned, 0600):
 *   ~/.dsh/quota-guardian-override.json   { version: 1, grants: [...] }
 *   ~/.dsh/quota-guardian-audit.jsonl     one JSON object per line
 *
 * A grant is { id, bucket, scope, grantedAt, expiresAt } with
 *   scope = {kind:'hours',hours} | {kind:'until-reset'} | {kind:'session',sessionId}
 * Every grant lives at most MAX_GRANT_MS. Expiry is evaluated on read
 * (gate and status calls) and expired grants are pruned and audited.
 *
 * GRANTS ARE OPERATOR-ONLY BY PLACEMENT. The only code that calls grant() is
 * the operator CLI (dsh-hive/scripts/quota-override.mjs). The HTTP route can
 * list grants (GET) and revoke one (DELETE); it cannot create one. ~/.dsh sits
 * outside the hands workspace-write sandbox, so an agent's file tools cannot
 * reach it either. Revoke is the safe direction and is allowed over HTTP.
 *
 * Shell access as the operator user can still write the file; the audit line
 * and status visibility are the control for that case.
 * Audit lines carry ids, bucket keys, scope kinds and timestamps only — never
 * tokens or prompt text.
 */

import { readFile, writeFile, appendFile, mkdir, rename, chmod } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'

export const MAX_GRANT_MS = 24 * 60 * 60_000
// Test/operator seams: DSH_QUOTA_GUARDIAN_OVERRIDE / DSH_QUOTA_GUARDIAN_AUDIT
// relocate the files; otherwise they live under the operator's HOME.
export const OVERRIDE_FILE = () => process.env.DSH_QUOTA_GUARDIAN_OVERRIDE || join(homedir(), '.dsh', 'quota-guardian-override.json')
export const AUDIT_FILE = () => process.env.DSH_QUOTA_GUARDIAN_AUDIT || join(homedir(), '.dsh', 'quota-guardian-audit.jsonl')
export const POLICY_FILE = () => join(homedir(), '.dsh', 'quota-guardian-policy.json')

/** Cross-process lock on `${path}.lock` (same wx/stale protocol as the plugin's
 *  state lock). Used by the operator CLI so a grant cannot interleave with the
 *  plugin's prune-and-rewrite. */
export async function withFileLock(path, op, fn, { deadlineMs = 8000, staleMs = 30000 } = {}) {
  const { openSync, writeSync, closeSync, unlinkSync, statSync } = await import('node:fs')
  const lockFile = `${path}.lock`
  const deadline = Date.now() + deadlineMs
  await mkdir(dirname(path), { recursive: true })
  for (;;) {
    const nonce = randomUUID()
    try {
      const fd = openSync(lockFile, 'wx', 0o600)
      try { writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), op, nonce })) } finally { closeSync(fd) }
      try {
        return await fn()
      } finally {
        try {
          const holder = JSON.parse(await readFile(lockFile, 'utf8'))
          if (holder && holder.nonce === nonce) unlinkSync(lockFile)
        } catch {}
      }
    } catch (e) {
      if (e?.code !== 'EEXIST') throw e
      let ageMs = 0
      try { ageMs = Date.now() - statSync(lockFile).mtimeMs } catch { continue }
      if (ageMs > staleMs) { try { unlinkSync(lockFile) } catch {} ; continue }
      if (Date.now() >= deadline) throw new Error('quota-guardian override lock busy')
      await new Promise((r) => setTimeout(r, 25))
    }
  }
}

const BUCKET_RE = /^[a-z0-9][a-z0-9._-]{0,63}(\/[a-z0-9][a-z0-9._-]{0,63})?$/

/** Operator-owned policy: {version:1, copilot:{reserveFraction}}. Absent or
 *  invalid -> defaults (reserveFraction undefined = core default). No env. */
export async function readPolicy(path = POLICY_FILE()) {
  try {
    const raw = JSON.parse(await readFile(path, 'utf8'))
    if (!raw || raw.version !== 1 || !raw.copilot || typeof raw.copilot !== 'object') return { copilot: {} }
    const f = raw.copilot.reserveFraction
    return { copilot: typeof f === 'number' && Number.isFinite(f) && f >= 0 && f <= 1 ? { reserveFraction: f } : {} }
  } catch {
    return { copilot: {} }
  }
}

async function writeAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  await rename(tmp, path)
  await chmod(path, 0o600).catch(() => {})
}

async function appendAudit(path, entry) {
  await mkdir(dirname(path), { recursive: true })
  await appendFile(path, JSON.stringify(entry) + '\n', { mode: 0o600 })
  await chmod(path, 0o600).catch(() => {})
}

function sanitizeGrant(g) {
  if (!g || typeof g !== 'object') return null
  if (typeof g.id !== 'string' || typeof g.bucket !== 'string') return null
  if (!Number.isFinite(g.grantedAt) || !Number.isFinite(g.expiresAt)) return null
  const s = g.scope && typeof g.scope === 'object' ? g.scope : {}
  let scope
  if (s.kind === 'hours' && Number.isFinite(s.hours)) scope = { kind: 'hours', hours: s.hours }
  else if (s.kind === 'until-reset') scope = { kind: 'until-reset' }
  else if (s.kind === 'session' && typeof s.sessionId === 'string' && s.sessionId) scope = { kind: 'session', sessionId: s.sessionId }
  else return null
  return { id: g.id, bucket: g.bucket, scope, grantedAt: g.grantedAt, expiresAt: Math.min(g.expiresAt, g.grantedAt + MAX_GRANT_MS) }
}

/** Public (sanitized) view of a grant. */
export const publicGrant = (g) => ({ id: g.id, bucket: g.bucket, scope: g.scope, grantedAt: g.grantedAt, expiresAt: g.expiresAt })

/**
 * @param {object} o
 * @param {() => number} [o.clock]
 * @param {(path:string, op:string, fn:Function)=>Promise<any>} [o.lock] cross-process lock
 * @param {() => string} [o.overridePath] @param {() => string} [o.auditPath]
 */
export function createOverrideStore({ clock = Date.now, lock = null, overridePath = OVERRIDE_FILE, auditPath = AUDIT_FILE } = {}) {
  const locked = (op, fn) => (lock ? lock(overridePath(), op, fn) : fn())
  let chain = Promise.resolve()
  const serial = (fn) => {
    const run = chain.then(fn, fn)
    chain = run.catch(() => {})
    return run
  }

  async function readGrants() {
    try {
      const raw = JSON.parse(await readFile(overridePath(), 'utf8'))
      if (!raw || raw.version !== 1 || !Array.isArray(raw.grants)) return []
      return raw.grants.map(sanitizeGrant).filter(Boolean)
    } catch {
      return []
    }
  }
  const writeGrants = (grants) => writeAtomic(overridePath(), { version: 1, grants })

  /** Active grants; expired ones are pruned from the file and audited once. */
  function list() {
    return serial(() => locked('override-list', async () => {
      const now = clock()
      const all = await readGrants()
      const active = all.filter((g) => g.expiresAt > now)
      const expired = all.filter((g) => g.expiresAt <= now)
      if (expired.length > 0) {
        await writeGrants(active)
        for (const g of expired) {
          await appendAudit(auditPath(), { at: now, event: 'expire', id: g.id, bucket: g.bucket, scope: g.scope.kind, expiresAt: g.expiresAt })
        }
      }
      return active
    }))
  }

  /** Create a grant. `resetAt` (ms) is the bucket's known allowance reset, for until-reset. */
  function grant({ bucket, scope, resetAt = null } = {}) {
    return serial(() => locked('override-grant', async () => {
      if (typeof bucket !== 'string' || !BUCKET_RE.test(bucket)) return { ok: false, reason: 'bad-bucket' }
      const s = scope && typeof scope === 'object' ? scope : {}
      const now = clock()
      let normScope
      let expiresAt
      if (s.kind === 'hours') {
        const h = Number(s.hours)
        if (!Number.isFinite(h) || h <= 0) return { ok: false, reason: 'bad-hours' }
        normScope = { kind: 'hours', hours: Math.min(h, 24) }
        expiresAt = now + normScope.hours * 3_600_000
      } else if (s.kind === 'until-reset') {
        normScope = { kind: 'until-reset' }
        const cap = now + MAX_GRANT_MS
        expiresAt = typeof resetAt === 'number' && Number.isFinite(resetAt) && resetAt > now ? Math.min(resetAt, cap) : cap
      } else if (s.kind === 'session') {
        if (typeof s.sessionId !== 'string' || !s.sessionId.trim() || s.sessionId.length > 200) return { ok: false, reason: 'bad-session' }
        normScope = { kind: 'session', sessionId: s.sessionId.trim() }
        expiresAt = now + MAX_GRANT_MS
      } else {
        return { ok: false, reason: 'bad-scope' }
      }
      const g = { id: randomUUID(), bucket, scope: normScope, grantedAt: now, expiresAt }
      const all = (await readGrants()).filter((x) => x.expiresAt > now)
      all.push(g)
      await writeGrants(all)
      await appendAudit(auditPath(), { at: now, event: 'grant', id: g.id, bucket, scope: normScope.kind, ...(normScope.kind === 'session' ? { sessionId: normScope.sessionId } : {}), expiresAt })
      return { ok: true, grant: g }
    }))
  }

  function revoke(id) {
    return serial(() => locked('override-revoke', async () => {
      const now = clock()
      const all = await readGrants()
      const hit = all.find((g) => g.id === id)
      if (!hit) return { ok: false, reason: 'not-found' }
      await writeGrants(all.filter((g) => g.id !== id && g.expiresAt > now))
      await appendAudit(auditPath(), { at: now, event: 'revoke', id: hit.id, bucket: hit.bucket, scope: hit.scope.kind })
      return { ok: true }
    }))
  }

  /** Revoke every active grant (operator CLI `revoke --all`). */
  function revokeAll() {
    return serial(() => locked('override-revoke-all', async () => {
      const now = clock()
      const all = (await readGrants()).filter((g) => g.expiresAt > now)
      await writeGrants([])
      for (const g of all) {
        await appendAudit(auditPath(), { at: now, event: 'revoke', id: g.id, bucket: g.bucket, scope: g.scope.kind })
      }
      return { ok: true, revoked: all.length }
    }))
  }

  return { list, grant, revoke, revokeAll }
}

/** Does any grant in `grants` lift the pause on `bucket` for `sessionId`? */
export function grantCovers(grants, bucket, sessionId = null, now = Date.now()) {
  return grants.some((g) => g.bucket === bucket && g.expiresAt > now
    && (g.scope.kind !== 'session' || (sessionId !== null && g.scope.sessionId === sessionId)))
}

/** A grant that applies to the whole bucket (not one session). */
export function bucketWideGrant(grants, bucket, now = Date.now()) {
  return grants.some((g) => g.bucket === bucket && g.expiresAt > now && g.scope.kind !== 'session')
}
