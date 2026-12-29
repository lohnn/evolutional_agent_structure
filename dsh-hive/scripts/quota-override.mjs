#!/usr/bin/env node
/**
 * quota-override — the operator's ONLY way to create a quota-guardian grant.
 *
 * A grant lifts an allowance pause on a bucket (e.g. github-copilot) for a
 * bounded time or one session. Grants are deliberately not creatable over
 * HTTP: the guardian's route can list and revoke, never grant. This CLI shares
 * the override store with the plugin, so validation, the 24h hard cap, atomic
 * 0600 writes and the audit line are the same code the plugin reads.
 *
 *   quota-override grant --bucket github-copilot --hours N
 *   quota-override grant --bucket github-copilot --until-reset
 *   quota-override grant --bucket github-copilot --session <id>
 *   quota-override revoke --id <grant-id>
 *   quota-override revoke --all
 *   quota-override show
 *
 * --until-reset reads the bucket's last known allowance reset from the guardian
 * state file and is refused when that reset is unknown or already past. Every
 * grant is capped at 24h. Exit 0 = done, 1 = refused, 2 = usage error.
 *
 * Seams (tests / unusual layouts): DSH_QUOTA_GUARDIAN_OVERRIDE,
 * DSH_QUOTA_GUARDIAN_AUDIT, DSH_QUOTA_GUARDIAN_STATE; otherwise under $HOME/.dsh.
 * No secrets are read or printed.
 */

import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createOverrideStore, withFileLock, publicGrant, MAX_GRANT_MS } from '../packages/quota-guardian/override.js'

const USAGE = `usage:
  quota-override grant --bucket <key> (--hours N | --until-reset | --session <id>)
  quota-override revoke (--id <grant-id> | --all)
  quota-override show
  (N in hours, 0 < N <= 24; grants never last longer than 24h)`

const die = (code, msg) => { process.stderr.write(`quota-override: ${msg}\n`); process.exit(code) }
const usage = (msg) => die(2, `${msg}\n${USAGE}`)

function parse(argv) {
  const [cmd, ...rest] = argv
  const flags = {}
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (!a.startsWith('--')) usage(`unexpected argument: ${a}`)
    const key = a.slice(2)
    if (['until-reset', 'all'].includes(key)) { flags[key] = true; continue }
    if (['bucket', 'hours', 'session', 'id'].includes(key)) {
      const v = rest[i + 1]
      if (v === undefined || v.startsWith('--')) usage(`--${key} needs a value`)
      flags[key] = v
      i++
      continue
    }
    usage(`unknown flag: ${a}`)
  }
  return { cmd, flags }
}

const stateFile = () => process.env.DSH_QUOTA_GUARDIAN_STATE || join(homedir(), '.dsh', 'quota-guardian.json')

/** Last known allowance reset (ms) for a bucket, from the guardian state file. */
async function knownReset(bucket) {
  try {
    const raw = JSON.parse(await readFile(stateFile(), 'utf8'))
    const r = raw?.buckets?.[bucket]?.allowance?.resetAt
    return typeof r === 'number' && Number.isFinite(r) ? r : null
  } catch {
    return null
  }
}

async function main() {
  const { cmd, flags } = parse(process.argv.slice(2))
  const store = createOverrideStore({ lock: (path, op, fn) => withFileLock(path, op, fn) })

  if (cmd === 'show') {
    const grants = (await store.list()).map(publicGrant)
    process.stdout.write(JSON.stringify({ ok: true, grants }, null, 2) + '\n')
    return
  }

  if (cmd === 'revoke') {
    if (flags.all && flags.id) usage('revoke takes --id or --all, not both')
    if (flags.all) {
      const r = await store.revokeAll()
      process.stdout.write(JSON.stringify({ ok: true, revoked: r.revoked }) + '\n')
      return
    }
    if (!flags.id) usage('revoke needs --id <grant-id> or --all')
    const r = await store.revoke(flags.id)
    if (!r.ok) die(1, `no active grant with id ${flags.id}`)
    process.stdout.write(JSON.stringify({ ok: true, revoked: 1 }) + '\n')
    return
  }

  if (cmd === 'grant') {
    if (!flags.bucket) usage('grant needs --bucket <key>')
    const scopes = ['hours', 'until-reset', 'session'].filter((k) => flags[k] !== undefined && flags[k] !== false)
    if (scopes.length !== 1) usage('grant needs exactly one of --hours, --until-reset, --session')
    let scope
    let resetAt = null
    if (flags.hours !== undefined) {
      const h = Number(flags.hours)
      if (!/^\d+(\.\d+)?$/.test(flags.hours) || !(h > 0) || h > MAX_GRANT_MS / 3_600_000) {
        usage('--hours must be a number greater than 0 and at most 24')
      }
      scope = { kind: 'hours', hours: h }
    } else if (flags['until-reset']) {
      resetAt = await knownReset(flags.bucket)
      if (resetAt === null) die(1, `refused: no known allowance reset for bucket ${flags.bucket} in ${stateFile()}; use --hours instead`)
      if (resetAt <= Date.now()) die(1, 'refused: the recorded allowance reset has already passed; run the guardian status check or use --hours')
      scope = { kind: 'until-reset' }
    } else {
      if (!flags.session || !flags.session.trim()) usage('--session needs a non-empty session id')
      scope = { kind: 'session', sessionId: flags.session }
    }
    const r = await store.grant({ bucket: flags.bucket, scope, resetAt })
    if (!r.ok) die(1, `refused: ${r.reason}`)
    process.stdout.write(JSON.stringify({ ok: true, grant: publicGrant(r.grant) }, null, 2) + '\n')
    return
  }

  usage(cmd ? `unknown command: ${cmd}` : 'missing command')
}

main().catch((e) => die(1, `failed: ${e?.message ?? e}`))
