// Focused tests for scripts/enable-quota-guardian.mjs.
//
// Run: node --test dsh-hive/scripts/enable-quota-guardian.test.mjs
//
// The script is invoked as a subprocess against a throwaway DSH_HOME so the
// real ~/.dsh profile is never touched. A fake package source dir is created
// with package.json {name:"dsh-quota-guardian"} so the script's source check
// runs without the real monorepo path.

import { test, after } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, symlink, lstat, readlink, realpath, chmod } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, "enable-quota-guardian.mjs")
const NAME = "dsh-quota-guardian"

const temps = []
after(() => Promise.all(temps.map((h) => rm(h, { recursive: true, force: true }))))

/** Create a fake monorepo package dir named dsh-quota-guardian. */
async function makePackage() {
  const root = await mkdtemp(join(tmpdir(), "eqg-pkg-"))
  temps.push(root)
  await writeFile(join(root, "package.json"), JSON.stringify({ name: NAME, version: "0.1.0" }), { mode: 0o600 })
  return { dir: root, name: NAME }
}

const FULL_PROFILE = {
  name: "dsh-profile-web",
  private: true,
  dependencies: {
    "@deepseek-ai/dsh-web-search-exa": "0.2.2-rc.1",
    "@hive/dsh-helm": "link:/some/other/path/helm",
    "dsh-berget-refresh": "link:/elsewhere/berget-refresh",
  },
  dsh: {
    profile: {
      bundles: ["@deepseek-ai/dsh-base", "dsh-berget-refresh", "@deepseek-ai/dsh-session-auto-resume"],
      patchReload: "live",
    },
  },
}

/** Build a fake DSH_HOME with a web profile package.json and node_modules. */
async function makeHome({ pkg = FULL_PROFILE, raw = null, nodeModules = true } = {}) {
  const home = await mkdtemp(join(tmpdir(), "eqg-home-"))
  temps.push(home)
  const dir = join(home, "profiles", "web")
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, "package.json"), raw !== null ? raw : JSON.stringify(pkg, null, 2) + "\n", { mode: 0o600 })
  if (nodeModules) await mkdir(join(dir, "node_modules"), { recursive: true })
  return home
}

function run(home, pkgDir, ...extra) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT, "--dsh-home", home, "--package", pkgDir, ...extra], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
    return { code: 0, out }
  } catch (e) {
    return { code: e.status ?? 1, out: (e.stdout ?? "") + (e.stderr ?? "") }
  }
}

const readPkg = (home) => readFile(join(home, "profiles", "web", "package.json"), "utf8")

test("fresh enable: dry-run writes nothing; --apply adds dependency+bundle+symlink and a backup", async () => {
  const pkg = await makePackage()
  const home = await makeHome()
  const before = await readPkg(home)
  const dry = run(home, pkg.dir) // dry-run default
  assert.equal(dry.code, 0, dry.out)
  assert.match(dry.out, /DRY RUN/)
  assert.equal(await readPkg(home), before, "dry run wrote nothing")
  assert.deepEqual(await readdir(join(home, "profiles", "web")), ["node_modules", "package.json"], "no backup/tmp on dry run")

  const apply = run(home, pkg.dir, "--apply")
  assert.equal(apply.code, 0, apply.out)
  const afterText = await readPkg(home)
  const parsed = JSON.parse(afterText)
  assert.equal(parsed.dependencies[NAME], `link:${pkg.dir}`)
  assert.equal(parsed.dsh.profile.bundles.includes(NAME), true)
  // unrelated content preserved verbatim
  assert.deepEqual(parsed.dependencies["@hive/dsh-helm"], "link:/some/other/path/helm")
  assert.deepEqual(parsed.dsh.profile.bundles.slice(0, 3), ["@deepseek-ai/dsh-base", "dsh-berget-refresh", "@deepseek-ai/dsh-session-auto-resume"])
  assert.equal(parsed.dsh.profile.patchReload, "live")
  assert.equal(parsed.name, "dsh-profile-web")
  // symlink resolves to the package dir
  const link = join(home, "profiles", "web", "node_modules", NAME)
  assert.equal((await lstat(link)).isSymbolicLink(), true)
  assert.equal(await realpath(link), await realpath(pkg.dir))
  // timestamped backup exists with the original content
  const files = await readdir(join(home, "profiles", "web"))
  const baks = files.filter((f) => f.startsWith("package.json.bak-"))
  assert.equal(baks.length, 1, `one backup (${files.join(", ")})`)
  assert.equal(await readFile(join(home, "profiles", "web", baks[0]), "utf8"), before)
  // no tmp left behind
  assert.equal(files.some((f) => f.includes(".tmp.")), false)
})

test("idempotent rerun: second --apply changes nothing and writes no new backup", async () => {
  const pkg = await makePackage()
  const home = await makeHome()
  assert.equal(run(home, pkg.dir, "--apply").code, 0)
  const after1 = await readPkg(home)
  const files1 = await readdir(join(home, "profiles", "web"))
  const second = run(home, pkg.dir, "--apply")
  assert.equal(second.code, 0, second.out)
  assert.match(second.out, /already enabled/)
  assert.equal(await readPkg(home), after1, "package.json unchanged")
  assert.deepEqual((await readdir(join(home, "profiles", "web"))).sort(), files1.sort(), "no new backup/tmp")
})

test("--check: reports NOT ENABLED before, OK after, and fails on a broken link", async () => {
  const pkg = await makePackage()
  const home = await makeHome()
  const before = run(home, pkg.dir, "--check")
  assert.equal(before.code, 1)
  assert.match(before.out, /NOT ENABLED/)
  assert.equal(run(home, pkg.dir, "--apply").code, 0)
  const ok = run(home, pkg.dir, "--check")
  assert.equal(ok.code, 0, ok.out)
  assert.match(ok.out, /check OK/)
  assert.match(ok.out, /link resolves/)
  // break the link → check fails (drift detection)
  const link = join(home, "profiles", "web", "node_modules", NAME)
  await rm(link)
  const broken = run(home, pkg.dir, "--check")
  assert.equal(broken.code, 1)
  assert.match(broken.out, /NOT ENABLED/)
})

test("conflict refusal: a different existing dependency value is refused, untouched", async () => {
  const pkg = await makePackage()
  const conflict = structuredClone(FULL_PROFILE)
  conflict.dependencies[NAME] = "link:/some/other/dsh-quota-guardian"
  const home = await makeHome({ pkg: conflict })
  const before = await readPkg(home)
  const r = run(home, pkg.dir, "--apply")
  assert.equal(r.code, 1)
  assert.match(r.out, /REFUSED: dependencies\["dsh-quota-guardian"\] is already "link:\/some\/other\/dsh-quota-guardian"/)
  assert.equal(await readPkg(home), before, "conflict file untouched")
})

test("conflict refusal: a non-link node_modules entry or a link to elsewhere is refused", async () => {
  const pkg = await makePackage()
  // real directory at node_modules/dsh-quota-guardian
  const home = await makeHome()
  await mkdir(join(home, "profiles", "web", "node_modules", NAME), { recursive: true })
  const before = await readPkg(home)
  const r = run(home, pkg.dir, "--apply")
  assert.equal(r.code, 1)
  assert.match(r.out, /REFUSED: node_modules\/dsh-quota-guardian exists and is NOT a symlink/)
  assert.equal(await readPkg(home), before, "nothing written on refusal")

  // symlink pointing elsewhere
  const other = await mkdtemp(join(tmpdir(), "eqg-other-"))
  temps.push(other)
  const home2 = await makeHome()
  await symlink(other, join(home2, "profiles", "web", "node_modules", NAME))
  const r2 = run(home2, pkg.dir, "--apply")
  assert.equal(r2.code, 1)
  assert.match(r2.out, /already links to .* not .*a different link is a conflict/)
  assert.equal(await readlink(join(home2, "profiles", "web", "node_modules", NAME)), other, "foreign link preserved")
})

test("malformed JSON is refused before any change", async () => {
  const pkg = await makePackage()
  const home = await makeHome({ raw: "{ \"name\": \"dsh-profile-web\", " })
  const r = run(home, pkg.dir, "--apply")
  assert.equal(r.code, 1)
  assert.match(r.out, /REFUSED: .* is not valid JSON/)
  assert.equal(await readPkg(home), "{ \"name\": \"dsh-profile-web\", ", "malformed file untouched")
})

test("a bundles array that is not an array is refused", async () => {
  const pkg = await makePackage()
  const bad = structuredClone(FULL_PROFILE)
  bad.dsh.profile.bundles = "not-an-array"
  const home = await makeHome({ pkg: bad })
  const r = run(home, pkg.dir, "--apply")
  assert.equal(r.code, 1)
  assert.match(r.out, /dsh\.profile\.bundles is not an array/)
})

test("missing package source is refused", async () => {
  const home = await makeHome()
  const r = run(home, join(tmpdir(), "eqg-does-not-exist-xyz"), "--apply")
  assert.equal(r.code, 1)
  assert.match(r.out, /package source not found/)
})

test("preserves unrelated content: comments in JSON not applicable, but every other dep/bundle/field survives", async () => {
  const pkg = await makePackage()
  const rich = structuredClone(FULL_PROFILE)
  rich.dsh.profile.extra = { keep: true }
  rich.otherTopLevel = { nested: [1, 2, 3] }
  rich.dependencies["@hive/dsh-evolution"] = "link:/x/evolution"
  const home = await makeHome({ pkg: rich })
  assert.equal(run(home, pkg.dir, "--apply").code, 0)
  const parsed = JSON.parse(await readPkg(home))
  assert.deepEqual(parsed.otherTopLevel, { nested: [1, 2, 3] })
  assert.deepEqual(parsed.dsh.profile.extra, { keep: true })
  assert.equal(parsed.dependencies["@hive/dsh-evolution"], "link:/x/evolution")
  assert.equal(parsed.dependencies["@hive/dsh-helm"], "link:/some/other/path/helm")
  assert.equal(parsed.dsh.profile.bundles.filter((b) => b === NAME).length, 1, "bundle appended exactly once")
})

test("atomic write: no tmp file remains after a successful apply", async () => {
  const pkg = await makePackage()
  const home = await makeHome()
  assert.equal(run(home, pkg.dir, "--apply").code, 0)
  const files = await readdir(join(home, "profiles", "web"))
  assert.equal(files.some((f) => f.includes(".tmp.")), false)
  // package.json is valid JSON after the atomic rename
  JSON.parse(await readPkg(home))
})
