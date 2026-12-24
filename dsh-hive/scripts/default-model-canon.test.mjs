// Focused tests for scripts/default-model-canon.mjs.
//
// Run: node --test dsh-hive/scripts/default-model-canon.test.mjs
//
// The script is invoked as a subprocess against a throwaway DSH_HOME so the
// real ~/.dsh profiles are never touched by the test suite.

import { test, after } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { execFileSync } from "node:child_process"

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = join(HERE, "default-model-canon.mjs")
const DEEPSEEK = "deepseek-ai/DeepSeek-V4.1-Flash-1214"

const homes = []
after(() => Promise.all(homes.map((h) => rm(h, { recursive: true, force: true }))))

/** Build a fake DSH_HOME with the given per-profile patch files. */
async function makeHome(profiles) {
  const home = await mkdtemp(join(tmpdir(), "dmc-test-"))
  homes.push(home)
  for (const [name, text] of Object.entries(profiles)) {
    const dir = join(home, "profiles", name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, "cordis.patch.yml"), text, { mode: 0o600 })
  }
  return home
}

function run(home, ...extra) {
  return execFileSync(process.execPath, [SCRIPT, "--dsh-home", home, ...extra], { encoding: "utf8" })
}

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

test("rewrites every profile's agent-default-model row to the canonical DeepSeek route", async () => {
  const home = await makeHome({
    web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium"),
    hive: patch("berget", "zai-org/GLM-5.3-Flash"),
    headless: patch("berget", "zai-org/GLM-5.3-Flash"),
  })
  const out = run(home)
  assert.match(out, /wrote .*web\/cordis\.patch\.yml/)
  assert.match(out, /wrote .*hive\/cordis\.patch\.yml/)
  assert.match(out, /wrote .*headless\/cordis\.patch\.yml/)

  for (const name of ["web", "hive", "headless"]) {
    const text = await readFile(join(home, "profiles", name, "cordis.patch.yml"), "utf8")
    assert.match(text, new RegExp(`provider: berget\\n    model: ${DEEPSEEK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n    reasoningEffort: medium`), name)
    assert.doesNotMatch(text, /moonshotai\/Kimi-K3\.1-Pro|zai-org\/GLM-5\.3-Flash/, `${name} keeps no old default`)
    // comments and sibling rows are untouched
    assert.match(text, /# header comment stays/)
    assert.match(text, /welcomeNoticeVersion: 2026-09-28\.1/)
  }
})

test("adds reasoningEffort: medium to a patch row that had none (hive/headless shape)", async () => {
  const home = await makeHome({ hive: patch("berget", "zai-org/GLM-5.3-Flash") })
  run(home)
  const text = await readFile(join(home, "profiles", "hive", "cordis.patch.yml"), "utf8")
  assert.match(text, new RegExp(`model: ${DEEPSEEK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n    reasoningEffort: medium`))
})

test("is idempotent: a second run reports already canonical and writes nothing", async () => {
  const home = await makeHome({ web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") })
  run(home)
  const before = await readdir(join(home, "profiles", "web"))
  const out2 = run(home)
  assert.match(out2, /already canonical/)
  const out3 = run(home, "--dry")
  assert.match(out3, /already canonical/)
  assert.deepEqual(await readdir(join(home, "profiles", "web")), before, "no backup written on an idempotent run")
})

test("--dry reports the would-change and writes nothing", async () => {
  const home = await makeHome({ web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") })
  const target = join(home, "profiles", "web", "cordis.patch.yml")
  const before = await readFile(target, "utf8")
  const out = run(home, "--dry")
  assert.match(out, /--dry: would set/)
  assert.match(out, /DeepSeek-V4\.1-Flash-1214 @ medium/)
  assert.equal(await readFile(target, "utf8"), before)
  assert.deepEqual(await readdir(join(home, "profiles", "web")), ["cordis.patch.yml"])
})

test("model catalog rows and other model mentions (Kimi stays selectable) are untouched", async () => {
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
  const home = await makeHome({ web: text })
  run(home)
  const after = await readFile(join(home, "profiles", "web", "cordis.patch.yml"), "utf8")
  assert.equal(after.match(/moonshotai\/Kimi-K3\.1-Pro/g).length, 2, "catalog + allowedModels Kimi rows survive")
  assert.equal(after.match(new RegExp(DEEPSEEK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")).length, 1, "only the default row rewritten")
})

test("sibling rows after the default row survive byte-for-byte; only the 3 config lines change", async () => {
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
  const home = await makeHome({ web: text })
  run(home)
  const after = await readFile(join(home, "profiles", "web", "cordis.patch.yml"), "utf8")
  assert.equal(
    after,
    text
      .replace("model: moonshotai/Kimi-K3.1-Pro\n    reasoningEffort", `model: ${DEEPSEEK}\n    reasoningEffort`),
    "Only the default row's model line differs; the sibling row's `model: zai-org/GLM-5.3-Flash` stays",
  )
  assert.match(after, /welcomeNoticeVersion: 2026-09-28\.1/)
})

test("credentials files in $DSH_HOME are never read or modified", async () => {
  const home = await makeHome({ web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") })
  const creds = join(home, ".credentials.yaml")
  const berget = join(home, "berget-credentials.json")
  await writeFile(creds, "providerToken: SECRET-1\n")
  await writeFile(berget, '{"access":"SECRET-2"}')
  const before = { creds: await readFile(creds, "utf8"), berget: await readFile(berget, "utf8") }
  run(home)
  assert.equal(await readFile(creds, "utf8"), before.creds)
  assert.equal(await readFile(berget, "utf8"), before.berget)
  // and the output never echoes credential content
  const out = run(home)
  assert.doesNotMatch(out, /SECRET/)
})

test("a backup copy of the pre-change patch is written beside the file (mode 0600)", async () => {
  const home = await makeHome({ web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") })
  const dir = join(home, "profiles", "web")
  const before = await readFile(join(dir, "cordis.patch.yml"), "utf8")
  run(home)
  const files = await readdir(dir)
  const bak = files.find((f) => f.startsWith("cordis.patch.yml.bak-"))
  assert.ok(bak, "backup written")
  assert.equal(await readFile(join(dir, bak), "utf8"), before)
  const { stat } = await import("node:fs/promises")
  assert.equal((await stat(join(dir, bak))).mode & 0o777, 0o600)
})

test("a profile without an agent-default-model row is left alone (never invents a row)", async () => {
  const home = await makeHome({
    web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium"),
    plain: "# nothing here\n- insert:\n    - id: x\n      name: '@hive/x'\n",
  })
  const target = join(home, "profiles", "plain", "cordis.patch.yml")
  const before = await readFile(target, "utf8")
  run(home)
  assert.equal(await readFile(target, "utf8"), before)
})

test("no target carries a row → loud error, exit 1, nothing written", async () => {
  const home = await makeHome({ plain: "# nothing here\n" })
  assert.throws(() => run(home), (err) => err.status === 1 && /no config carries an agent-default-model row/.test(String(err.stderr)))
})

test("custom --model/--effort/--provider values are honoured", async () => {
  const home = await makeHome({ web: patch("berget", "moonshotai/Kimi-K3.1-Pro", "medium") })
  run(home, "--model", "zai-org/GLM-5.3-Flash", "--effort", "high")
  const text = await readFile(join(home, "profiles", "web", "cordis.patch.yml"), "utf8")
  assert.match(text, /model: zai-org\/GLM-5\.3-Flash/)
  assert.match(text, /reasoningEffort: high/)
})

test("a carrying row missing provider/model refuses to rewrite and exits 1", async () => {
  const home = await makeHome({ broken: `- id: agent-default-model\n  name: "@deepseek-ai/dsh-agent-default-model"\n  config:\n    reasoningEffort: medium\n` })
  assert.throws(() => run(home), (err) => err.status === 1)
  const text = await readFile(join(home, "profiles", "broken", "cordis.patch.yml"), "utf8")
  assert.match(text, /reasoningEffort: medium/)
  assert.doesNotMatch(text, new RegExp(DEEPSEEK.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
})
