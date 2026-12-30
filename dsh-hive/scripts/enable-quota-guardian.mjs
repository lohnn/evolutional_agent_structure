#!/usr/bin/env node
/**
 * enable-quota-guardian — idempotently wire the `dsh-quota-guardian` plugin
 * into the DSH **web** profile.
 *
 * Scope (the ONLY three things this script may change in the target profile):
 *   1. `package.json` → `dependencies["dsh-quota-guardian"]` = a `link:` path to
 *      the monorepo package (one key, nothing else in the file);
 *   2. `package.json` → `dsh.profile.bundles` contains `dsh-quota-guardian`
 *      (appended once, nothing else in the array reordered);
 *   3. `node_modules/dsh-quota-guardian` → a symlink to the same package dir,
 *      verified to resolve to that directory.
 *
 * Everything else is read-only to this script: credentials
 * (~/.dsh/.credentials.yaml, berget-credentials.json), model catalogs
 * (llm-pi-ai models), other dependencies, other bundles, other profiles,
 * cordis.patch.yml — never written. This is a live-machine LINK enablement:
 * other machines need the kit tarball (kit rebake is deferred until live
 * verification) and are explicitly NOT covered by this script.
 *
 * Safety envelope:
 *   - DRY-RUN BY DEFAULT. `--apply` is required to write anything.
 *   - `--check` verifies the exact enabled state and exits 0 (present, linked,
 *     resolving) or 1 (missing / drifted / broken), writing nothing.
 *   - Malformed `package.json` (bad JSON, or a non-object `shao.dsh.profile` /
 *     non-array `bundles`, or a missing `packages/quota-guardian` source) is
 *     REFUSED (exit 1) before any write.
 *   - An existing `dsh-quota-guardian` dependency value that is not this
 *     package's link target, or an existing `node_modules/dsh-quota-guardian`
 *     that is a real directory / points elsewhere, is a CONFLICT and REFUSED
 *     (never overwritten — the operator resolves it).
 *   - On apply: timestamped backup `<package.json>.bak-<ISO-ts>` (0600), then
 *     an atomic write (tmp + rename, 0600). The backup is created only when
 *     the file actually changes; an idempotent rerun changes nothing and
 *     writes no backup.
 *
 * Usage (from dsh-hive/):
 *   node scripts/enable-quota-guardian.mjs [--dsh-home <dir>] [--profile web]
 *        [--package <dir>] [--dry | --apply] [--check]
 *
 * Exit codes: 0 = ok (enabled, or would-be-enabled/checked-ok); 1 = refused,
 * conflict, malformed input, missing source, or check failed.
 */

import { readFile, writeFile, rename, lstat, readlink, symlink, unlink, mkdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, dirname, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_PACKAGE_DIR = resolve(HERE, '..', 'packages', 'quota-guardian')

const argv = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = argv.indexOf(name)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}
const hasFlag = (name) => argv.includes(name)

const DSH_HOME = flag('--dsh-home', join(homedir(), '.dsh'))
const PROFILE = flag('--profile', 'web')
const PACKAGE_DIR = resolve(flag('--package', DEFAULT_PACKAGE_DIR))
const APPLY = hasFlag('--apply')
const CHECK = hasFlag('--check')
const DRY = !APPLY || hasFlag('--dry')

const NAME = 'dsh-quota-guardian'
const PROFILE_DIR = join(DSH_HOME, 'profiles', PROFILE)
const PACKAGE_JSON = join(PROFILE_DIR, 'package.json')
const NODE_MODULES = join(PROFILE_DIR, 'node_modules')
const LINK_PATH = join(NODE_MODULES, NAME)
// `link:` value written into dependencies — absolute repo path (same shape the
// live profile already uses for every @hive package).
const LINK_VALUE = `link:${PACKAGE_DIR}`

const fail = (msg) => {
  console.error(`[enable-quota-guardian] REFUSED: ${msg}`)
  process.exit(1)
}

function parsePackageJson(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (e) {
    fail(`${PACKAGE_JSON} is not valid JSON (${e.message}) — refusing to touch it`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    fail(`${PACKAGE_JSON} is not a JSON object — refusing to touch it`)
  }
  if (parsed.dsh === undefined) parsed.dsh = { profile: { bundles: [] } }
  if (parsed.dsh === null || typeof parsed.dsh !== 'object' || Array.isArray(parsed.dsh)) {
    fail(`${PACKAGE_JSON}: dsh is not an object — refusing`)
  }
  if (parsed.dsh.profile === undefined) parsed.dsh.profile = { bundles: [] }
  if (parsed.dsh.profile === null || typeof parsed.dsh.profile !== 'object' || Array.isArray(parsed.dsh.profile)) {
    fail(`${PACKAGE_JSON}: dsh.profile is not an object — refusing`)
  }
  if (parsed.dsh.profile.bundles === undefined) parsed.dsh.profile.bundles = []
  if (!Array.isArray(parsed.dsh.profile.bundles)) {
    fail(`${PACKAGE_JSON}: dsh.profile.bundles is not an array — refusing`)
  }
  if (parsed.dependencies === undefined) parsed.dependencies = {}
  if (parsed.dependencies === null || typeof parsed.dependencies !== 'object' || Array.isArray(parsed.dependencies)) {
    fail(`${PACKAGE_JSON}: dependencies is not an object — refusing`)
  }
  return parsed
}

async function inspectSource() {
  let st
  try { st = await lstat(PACKAGE_DIR) } catch { fail(`package source not found: ${PACKAGE_DIR}`) }
  if (!st.isDirectory()) fail(`package source is not a directory: ${PACKAGE_DIR}`)
  let pj
  try { pj = JSON.parse(await readFile(join(PACKAGE_DIR, 'package.json'), 'utf8')) } catch { fail(`package source has no readable package.json: ${PACKAGE_DIR}`) }
  if (pj.name !== NAME) fail(`package source ${PACKAGE_DIR} is named "${pj.name ?? '(missing)'}", expected ${NAME}`)
  let real
  try { real = await realpath(PACKAGE_DIR) } catch { fail(`package source cannot be resolved: ${PACKAGE_DIR}`) }
  return { dir: PACKAGE_DIR, real, version: pj.version ?? null }
}

/** What `node_modules/dsh-quota-guardian` currently is: absent | ok | wrong-link | non-link. */
async function inspectLink() {
  let st
  try { st = await lstat(LINK_PATH) } catch { return { state: 'absent' } }
  if (st.isSymbolicLink()) {
    const target = await readlink(LINK_PATH)
    const resolved = resolve(dirname(LINK_PATH), target)
    return { state: 'link', target, resolved }
  }
  return { state: 'non-link', isDirectory: st.isDirectory() }
}

/** Relative link target from node_modules/ to the package dir, using POSIX separators. */
function relativeTarget(fromDir, toDir) {
  return relative(fromDir, toDir).split('\\').join('/')
}

async function main() {
  const source = await inspectSource()
  let text
  try { text = await readFile(PACKAGE_JSON, 'utf8') } catch { fail(`cannot read ${PACKAGE_JSON} (is ${DSH_HOME} the right DSH home?)`) }
  const original = text
  const parsed = parsePackageJson(text)

  // ── pre-flight conflict detection (before any change) ─────────────────────
  const existingDep = parsed.dependencies[NAME]
  if (existingDep !== undefined && existingDep !== LINK_VALUE) {
    fail(`dependencies["${NAME}"] is already "${existingDep}" (expected "${LINK_VALUE}") — a different link is a conflict, not overwritten`)
  }
  const bundles = parsed.dsh.profile.bundles
  const bundlePresent = bundles.includes(NAME)
  const linkInfo = await inspectLink()
  if (linkInfo.state === 'non-link') {
    fail(`node_modules/${NAME} exists and is NOT a symlink (directory=${linkInfo.isDirectory}) — refusing to overwrite something unrelated`)
  }
  if (linkInfo.state === 'link' && linkInfo.resolved !== source.real) {
    fail(`node_modules/${NAME} already links to ${linkInfo.resolved}, not ${source.real} — a different link is a conflict, not overwritten`)
  }

  const needDep = existingDep === undefined
  const needBundle = !bundlePresent
  const needLink = linkInfo.state === 'absent'

  // Compute the next package.json only when needed; preserve formatting of the
  // untouched content by editing the parsed object and re-serializing with the
  // file's existing 2-space indentation (the live profile uses 2 spaces).
  let nextText = original
  if (needDep || needBundle) {
    const next = structuredClone(parsed)
    if (needDep) next.dependencies[NAME] = LINK_VALUE
    if (needBundle) next.dsh.profile.bundles.push(NAME)
    nextText = JSON.stringify(next, null, 2) + '\n'
  }

  const summary = {
    profile: PROFILE,
    packageJson: PACKAGE_JSON,
    packageDir: source.dir,
    changes: {
      dependency: needDep ? 'add' : 'present',
      bundle: needBundle ? 'add' : 'present',
      symlink: needLink ? 'add' : (linkInfo.state === 'link' ? 'present' : 'missing'),
    },
    linkTarget: relativeTarget(NODE_MODULES, source.dir),
  }

  if (CHECK) {
    const ok = !needDep && !needBundle && (linkInfo.state === 'link')
    console.log(`[enable-quota-guardian] check ${ok ? 'OK' : 'NOT ENABLED'}: ` +
      `dependency=${summary.changes.dependency} bundle=${summary.changes.bundle} symlink=${summary.changes.symlink}`)
    if (ok) {
      // resolve check: the link must actually resolve to the package dir
      let resolved = null
      try { resolved = await realpath(LINK_PATH) } catch { resolved = null }
      if (resolved !== source.real) {
        console.error(`[enable-quota-guardian] check FAILED: ${LINK_PATH} does not resolve to ${source.real}`)
        process.exit(1)
      }
      console.log(`[enable-quota-guardian] link resolves: ${resolved}`)
    }
    process.exit(ok ? 0 : 1)
  }

  if (DRY) {
    console.log('[enable-quota-guardian] DRY RUN (no writes; pass --apply to write):')
    console.log(`  profile:      ${PROFILE_DIR}`)
    console.log(`  dependency:   ${needDep ? `would add "${NAME}": "${LINK_VALUE}"` : 'already present'}`)
    console.log(`  bundle:       ${needBundle ? `would append "${NAME}" to dsh.profile.bundles` : 'already present'}`)
    console.log(`  symlink:      ${needLink ? `would create node_modules/${NAME} -> ${summary.linkTarget}` : `already links to ${linkInfo.resolved}`}`)
    console.log('  nothing else is read or written (credentials, models, other deps/bundles untouched)')
    process.exit(0)
  }

  // ── apply ────────────────────────────────────────────────────────────────
  if (!needDep && !needBundle && !needLink) {
    console.log(`[enable-quota-guardian] already enabled — nothing to do (idempotent)`)
    process.exit(0)
  }

  if (nextText !== original) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const bak = `${PACKAGE_JSON}.bak-${stamp}`
    await writeFile(bak, original, { mode: 0o600 })
    const tmp = `${PACKAGE_JSON}.tmp.${process.pid}`
    await writeFile(tmp, nextText, { mode: 0o600 })
    await rename(tmp, PACKAGE_JSON)
    console.log(`[enable-quota-guardian] wrote ${PACKAGE_JSON} (backup: ${bak})`)
  }

  if (needLink) {
    await mkdir(NODE_MODULES, { recursive: true })
    const target = relativeTarget(NODE_MODULES, source.dir)
    await symlink(target, LINK_PATH)
    // verify the link resolves to the exact package dir
    let resolved = null
    try { resolved = await realpath(LINK_PATH) } catch { resolved = null }
    if (resolved !== source.real) {
      await unlink(LINK_PATH).catch(() => {})
      fail(`created link ${LINK_PATH} does not resolve to ${source.real} (got ${resolved}) — rolled back the link`)
    }
    console.log(`[enable-quota-guardian] created node_modules/${NAME} -> ${target} (resolves to ${resolved})`)
  }

  console.log('[enable-quota-guardian] ENABLED (restart dsh-web with operator approval to load the plugin)')
  process.exit(0)
}

main().catch((e) => {
  console.error(`[enable-quota-guardian] unexpected error: ${e && e.message ? e.message : e}`)
  process.exit(1)
})
