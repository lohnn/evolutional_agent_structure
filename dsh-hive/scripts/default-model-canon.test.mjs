// Focused tests for scripts/default-model-canon.mjs.
//
// Run: node --test scripts/default-model-canon.test.mjs   (from dsh-hive/)
//
// Every case runs the script as a subprocess against a throwaway DSH_HOME, so
// the real ~/.dsh is never read or written. No default model is hard-coded:
// the wanted route comes from a local fixture file or from explicit flags.

import { test, after } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, "default-model-canon.mjs")

const homes = []
after(() => Promise.all(homes.map((h) => rm(h, { recursive: true, force: true }))))

/** Fake DSH_HOME with optional local file and per-profile patch files. */
async function makeHome({ profiles = {}, local } = {}) {
  const home = await mkdtemp(join(tmpdir(), "dmc-test-"))
  homes.push(home)
  for (const [name, text] of Object.entries(profiles)) {
    const dir = join(home, "profiles", name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "cordis.patch.yml"), text, { mode: 0o600 })
  }
  if (local !== undefined) {
    await writeFile(join(home, "agent-default-model.local.json"), typeof local === "string" ? local : JSON.stringify(local), { mode: 0o600 })
  }
  return home
}

/** Run the script; never throws, returns { status, stdout, stderr }. */
function run(home, ...extra) {
  const r = spawnSync(process.execPath, [SCRIPT, "--dsh-home", home, ...extra], { encoding: "utf8" })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

const LOCAL = { provider: "berget", model: "zai-org/GLM-5.3-Flash", reasoningEffort: "medium" }

const patch = (provider, model, effort) => `# header comment stays
- insert:
    - id: other-plugin
      name: '@hive/dsh-something'
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: ${provider}
    model: ${model}${effort === undefined ? "" : `\n    reasoningEffort: ${effort}`}
- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: 2026-09-28.1
`

const row = (text) => text.match(/provider: (\S+)\n {4}model: (.+)\n {4}reasoningEffort: (\S+)/).slice(1)

test("default run is a dry-run: reports would-change and writes nothing", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: LOCAL })
  const target = join(home, "profiles", "web", "cordis.patch.yml")
  const before = await readFile(target, "utf8")
  const r = run(home)
  assert.equal(r.status, 0)
  assert.match(r.stdout, /--dry: would set .*web\/cordis\.patch\.yml → berget\/zai-org\/GLM-5\.3-Flash @ medium/)
  assert.equal(await readFile(target, "utf8"), before)
  assert.deepEqual(await readdir(join(home, "profiles", "web")), ["cordis.patch.yml"])
})

test("--dry is an accepted alias of the default behaviour", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: LOCAL })
  const a = run(home)
  const b = run(home, "--dry")
  assert.equal(a.status, 0)
  assert.equal(b.status, 0)
  assert.equal(a.stdout, b.stdout)
})

test("--apply rewrites every carrying profile to the machine-local route", async () => {
  const home = await makeHome({
    profiles: {
      web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium"),
      hive: patch("berget", "zai-org/GLM-5.3-Flash"),
      plain: "# nothing here\n",
    },
    local: LOCAL,
  })
  const r = run(home, "--apply")
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /wrote .*web\/cordis\.patch\.yml/)
  assert.match(r.stdout, /wrote .*hive\/cordis\.patch\.yml/)
  for (const name of ["web", "hive"]) {
    const text = await readFile(join(home, "profiles", name, "cordis.patch.yml"), "utf8")
    assert.deepEqual(row(text), ["berget", "zai-org/GLM-5.3-Flash", "medium"], name)
    assert.match(text, /# header comment stays/)
    assert.match(text, /welcomeNoticeVersion: 2026-09-28\.1/)
  }
  // a profile without the row is never invented into
  assert.doesNotMatch(await readFile(join(home, "profiles", "plain", "cordis.patch.yml"), "utf8"), /agent-default-model/)
})

test("--apply adds reasoningEffort when the row had none", async () => {
  const home = await makeHome({ profiles: { hive: patch("berget", "moonshotai/Kimi-K3.1-Pro") }, local: LOCAL })
  assert.equal(run(home, "--apply").status, 0)
  const text = await readFile(join(home, "profiles", "hive", "cordis.patch.yml"), "utf8")
  assert.deepEqual(row(text), ["berget", "zai-org/GLM-5.3-Flash", "medium"])
})

test("--apply is idempotent: second run reports already canonical and writes no backup", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: LOCAL })
  run(home, "--apply")
  const before = await readdir(join(home, "profiles", "web"))
  const r = run(home, "--apply")
  assert.equal(r.status, 0)
  assert.match(r.stdout, /already canonical/)
  assert.deepEqual(await readdir(join(home, "profiles", "web")), before)
})

test("--check exits 0 when every carrying profile matches, writes nothing", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "zai-org/GLM-5.3-Flash", "medium") }, local: LOCAL })
  const r = run(home, "--check")
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /already canonical/)
})

test("--check exits 1 on drift and writes nothing", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: LOCAL })
  const target = join(home, "profiles", "web", "cordis.patch.yml")
  const before = await readFile(target, "utf8")
  const r = run(home, "--check")
  assert.equal(r.status, 1)
  assert.match(r.stdout, /--check: drift in .*web/)
  assert.match(r.stderr, /1 profile\(s\) drift/)
  assert.equal(await readFile(target, "utf8"), before)
  assert.deepEqual(await readdir(join(home, "profiles", "web")), ["cordis.patch.yml"])
})

test("no local file and no flags → explanatory message, exit 1 for every mode", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "zai-org/GLM-5.3-Flash", "medium") } })
  for (const mode of [[], ["--dry"], ["--check"], ["--apply"]]) {
    const r = run(home, ...mode)
    assert.equal(r.status, 1, mode.join(" "))
    assert.match(r.stderr, /no machine-local default model set/)
    assert.match(r.stderr, /--set-local/)
  }
})

test("explicit --provider/--model/--effort flags work without a local file", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") } })
  const r = run(home, "--apply", "--provider", "berget", "--model", "zai-org/GLM-5.3-Flash", "--effort", "high")
  assert.equal(r.status, 0, r.stderr)
  const text = await readFile(join(home, "profiles", "web", "cordis.patch.yml"), "utf8")
  assert.deepEqual(row(text), ["berget", "zai-org/GLM-5.3-Flash", "high"])
})

test("flags override the local file", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: LOCAL })
  const r = run(home, "--apply", "--provider", "berget", "--model", "some/other-model")
  assert.equal(r.status, 0, r.stderr)
  const text = await readFile(join(home, "profiles", "web", "cordis.patch.yml"), "utf8")
  assert.deepEqual(row(text), ["berget", "some/other-model", "medium"])
})

test("--provider without --model (or the reverse) is refused", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: LOCAL })
  const a = run(home, "--provider", "berget")
  const b = run(home, "--model", "zai-org/GLM-5.3-Flash")
  assert.equal(a.status, 1)
  assert.equal(b.status, 1)
  assert.match(a.stderr, /must be given together/)
})

test("--set-local parses provider before the first slash; model keeps its slashes", async () => {
  const home = await makeHome({ profiles: {} })
  const r = run(home, "--set-local", "berget/zai-org/GLM-5.3-Flash")
  // dry-run: prints the parsed route; no profiles here so the run then exits 1
  assert.match(r.stdout, /would write .*→ berget\/zai-org\/GLM-5\.3-Flash @ medium/)
})

test("--set-local --apply writes the local file atomically at mode 0600, then applies to profiles", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") } })
  const r = run(home, "--set-local", "berget/zai-org/GLM-5.3-Flash", "--effort", "low", "--apply")
  assert.equal(r.status, 0, r.stderr)
  const localPath = join(home, "agent-default-model.local.json")
  const saved = JSON.parse(await readFile(localPath, "utf8"))
  assert.deepEqual(saved, { provider: "berget", model: "zai-org/GLM-5.3-Flash", reasoningEffort: "low" })
  assert.equal((await stat(localPath)).mode & 0o777, 0o600)
  assert.equal((await readdir(home)).filter((f) => f.includes(".tmp.")).length, 0, "no tmp left behind")
  const text = await readFile(join(home, "profiles", "web", "cordis.patch.yml"), "utf8")
  assert.deepEqual(row(text), ["berget", "zai-org/GLM-5.3-Flash", "low"])
})

test("--set-local --apply backs up the previous local file (mode 0600)", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "zai-org/GLM-5.3-Flash", "medium") }, local: LOCAL })
  const before = await readFile(join(home, "agent-default-model.local.json"), "utf8")
  const r = run(home, "--set-local", "berget/moonshotai/Kimi-K3.1-Pro", "--apply")
  assert.equal(r.status, 0, r.stderr)
  const bak = (await readdir(home)).find((f) => f.startsWith("agent-default-model.local.json.bak-"))
  assert.ok(bak, "backup written")
  assert.equal(await readFile(join(home, bak), "utf8"), before)
  assert.equal((await stat(join(home, bak))).mode & 0o777, 0o600)
})

test("--set-local without --apply writes nothing", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "zai-org/GLM-5.3-Flash", "medium") } })
  const r = run(home, "--set-local", "berget/zai-org/GLM-5.3-Flash")
  assert.equal(r.status, 0, r.stderr)
  await assert.rejects(readFile(join(home, "agent-default-model.local.json"), "utf8"), { code: "ENOENT" })
})

test("--set-local rejects a value without a provider/model split", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "zai-org/GLM-5.3-Flash", "medium") } })
  for (const bad of ["berget", "/model", "berget/"]) {
    const r = run(home, "--set-local", bad)
    assert.equal(r.status, 1, bad)
    assert.match(r.stderr, /expects <provider>\/<model>/)
  }
})

test("garbage local json is rejected loudly, exit 1, nothing written", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: "{not json" })
  const target = join(home, "profiles", "web", "cordis.patch.yml")
  const before = await readFile(target, "utf8")
  const r = run(home, "--apply")
  assert.equal(r.status, 1)
  assert.match(r.stderr, /not valid JSON/)
  assert.equal(await readFile(target, "utf8"), before)
})

test("partial local json (missing model) is rejected loudly", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: { provider: "berget" } })
  const r = run(home, "--apply")
  assert.equal(r.status, 1)
  assert.match(r.stderr, /"model" must be a non-empty string/)
})

test("local json with unknown keys or a non-object is rejected", async () => {
  const p = patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium")
  const extra = await makeHome({ profiles: { web: p }, local: { ...LOCAL, apiKey: "x" } })
  assert.match(run(extra, "--apply").stderr, /unknown key "apiKey"/)
  const arr = await makeHome({ profiles: { web: p }, local: "[1,2]" })
  assert.match(run(arr, "--apply").stderr, /must be a JSON object/)
})

test("credentials files in $DSH_HOME are never read or modified", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: LOCAL })
  const creds = join(home, ".credentials.yaml")
  const berget = join(home, "berget-credentials.json")
  await writeFile(creds, "providerToken: SECRET-1\n")
  await writeFile(berget, '{"access":"SECRET-2"}')
  const before = { creds: await readFile(creds, "utf8"), berget: await readFile(berget, "utf8") }
  const r = run(home, "--apply")
  assert.equal(await readFile(creds, "utf8"), before.creds)
  assert.equal(await readFile(berget, "utf8"), before.berget)
  assert.doesNotMatch(r.stdout + r.stderr, /SECRET/)
})

test("a backup of the pre-change patch is written beside the file (mode 0600)", async () => {
  const home = await makeHome({ profiles: { web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") }, local: LOCAL })
  const dir = join(home, "profiles", "web")
  const before = await readFile(join(dir, "cordis.patch.yml"), "utf8")
  run(home, "--apply")
  const bak = (await readdir(dir)).find((f) => f.startsWith("cordis.patch.yml.bak-"))
  assert.ok(bak, "backup written")
  assert.equal(await readFile(join(dir, bak), "utf8"), before)
  assert.equal((await stat(join(dir, bak))).mode & 0o777, 0o600)
})

test("catalog rows and allowedModels mentions of other models are untouched", async () => {
  const text = `- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      berget:
        models:
          - id: moonshotai/Kimi-K3.1-Pro
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: berget
    model: moonshotai/Kimi-K3.1-Pro
    reasoningEffort: medium
- id: subagent-model-selection-settings
  config:
    allowedModels:
      - provider: berget
        model: moonshotai/Kimi-K3.1-Pro
`
  const home = await makeHome({ profiles: { web: text }, local: LOCAL })
  assert.equal(run(home, "--apply").status, 0)
  const after = await readFile(join(home, "profiles", "web", "cordis.patch.yml"), "utf8")
  assert.equal(after.match(/moonshotai\/Kimi-K3\.1-Pro/g).length, 2, "catalog + allowedModels rows survive")
  assert.equal(after.match(/zai-org\/GLM-5\.3-Flash/g).length, 1, "only the default row rewritten")
})

test("sibling rows after the default row survive byte-for-byte; only the config lines change", async () => {
  const text = `- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: berget
    model: moonshotai/Kimi-K3.1-Pro
    reasoningEffort: medium
- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: 2026-09-28.1
    model: zai-org/GLM-5.3-Flash
`
  const home = await makeHome({ profiles: { web: text }, local: LOCAL })
  assert.equal(run(home, "--apply").status, 0)
  const after = await readFile(join(home, "profiles", "web", "cordis.patch.yml"), "utf8")
  assert.equal(after, text.replace("model: moonshotai/Kimi-K3.1-Pro", "model: zai-org/GLM-5.3-Flash"))
})

test("a carrying row missing provider/model refuses to rewrite and exits 1", async () => {
  const broken = `- id: agent-default-model\n  name: "@deepseek-ai/dsh-agent-default-model"\n  config:\n    reasoningEffort: medium\n`
  const home = await makeHome({ profiles: { broken }, local: LOCAL })
  const r = run(home, "--apply")
  assert.equal(r.status, 1)
  assert.match(r.stderr, /refusing to rewrite/)
  assert.equal(await readFile(join(home, "profiles", "broken", "cordis.patch.yml"), "utf8"), broken)
})

test("no target carries a row → loud error, exit 1, nothing written", async () => {
  const home = await makeHome({ profiles: { plain: "# nothing here\n" }, local: LOCAL })
  const r = run(home, "--apply")
  assert.equal(r.status, 1)
  assert.match(r.stderr, /no config carries an agent-default-model row/)
})
