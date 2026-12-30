// Config guard: the agent-default-model rows in every DSH profile must match
// this machine's local default (see $DSH_HOME/agent-default-model.local.json),
// so new plain sessions and no-override peer spawns resolve to the route the
// operator chose — never silently to some other model.
//
// Run: node --test scripts/default-model-guard.test.mjs   (from dsh-hive/)
//
// Why this reads the profile files directly: the peer-spawn fallback in
// @hive/dsh-evolution resolves `agentDefaultModel.currentSelection()` at call
// time. The kernel Config is composed from the profile's cordis.patch.yml, so
// a row that drifts from the local value is exactly the silent-fallback
// regression.
//
// Cwd-independent: reads $DSH_HOME (default ~/.dsh). If the local file is
// absent the whole guard skips with an explanation (no machine default chosen
// yet). A profile file that is absent is skipped too.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), ".dsh")
const LOCAL_FILE = join(DSH_HOME, "agent-default-model.local.json")
const PROFILES = ["web", "hive", "headless"]

async function readLocal() {
  try {
    return JSON.parse(await readFile(LOCAL_FILE, "utf8"))
  } catch (err) {
    if (err.code === "ENOENT") return undefined
    throw err
  }
}

/** Extract the config block of the agent-default-model row from a patch text. */
function defaultRowConfig(text) {
  const m = text.match(/^- id: agent-default-model\n  name: ["']@deepseek-ai\/dsh-agent-default-model["']\n  config:\n((?:    [^\n]*\n)+)/m)
  if (!m) return undefined
  const out = {}
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^    (provider|model|reasoningEffort): (.+)$/)
    if (kv) out[kv[1]] = kv[2].trim()
  }
  return out
}

async function readProfile(name) {
  try {
    return await readFile(join(DSH_HOME, "profiles", name, "cordis.patch.yml"), "utf8")
  } catch {
    return undefined
  }
}

const local = await readLocal()

test("machine-local default is set (guard skips with an explanation otherwise)", async (t) => {
  if (local === undefined) return t.skip(`${LOCAL_FILE} absent — no machine default chosen; run default-model-canon.mjs --set-local <provider>/<model> --apply`)
  assert.equal(typeof local.provider, "string", "provider present")
  assert.equal(typeof local.model, "string", "model present")
})

for (const name of PROFILES) {
  test(`${name} profile: agent-default-model row equals the machine-local default`, async (t) => {
    if (local === undefined) return t.skip("no machine-local default file")
    const text = await readProfile(name)
    if (text === undefined) return t.skip(`${join(DSH_HOME, "profiles", name, "cordis.patch.yml")} not present`)
    const cfg = defaultRowConfig(text)
    assert.ok(cfg, `${name}: agent-default-model row present`)
    assert.equal(cfg.provider, local.provider, `${name}: provider`)
    assert.equal(cfg.model, local.model, `${name}: model`)
    assert.equal(cfg.reasoningEffort, local.reasoningEffort ?? "medium", `${name}: reasoningEffort`)
  })
}

test("Kimi stays a selectable catalog model (the guard is about the default, not availability)", async (t) => {
  const text = await readProfile("web")
  if (text === undefined) return t.skip("web profile not present")
  // the berget catalog still lists Kimi — the fix is not a deletion
  assert.match(text, /- id: moonshotai\/Kimi-K3\.1-Pro/)
  // ...and the subagent model-selection allow-list still offers it as an opt-in
  assert.match(text, /subagent-model-selection-settings/)
})
