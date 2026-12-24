// Config guard: the source-of-truth agent-default-model rows in
// every DSH profile must resolve new plain sessions and no-override peer
// spawns to DeepSeek V4.1 Flash — never silently to Kimi.
//
// Run: node --test dsh-hive/scripts/default-model-guard.test.mjs
//
// Why this reads the profile files directly: the peer-spawn fallback in
// @hive/dsh-evolution resolves `agentDefaultModel.currentSelection()` at call
// time (the same selection a plain new session gets via the session
// controller's agentOptions()). The kernel Config is composed from the
// profile's cordis.patch.yml — so a Kimi/GLM value in ANY profile's
// agent-default-model row is exactly the silent-fallback regression.
//
// The test is cwd-independent: it reads $DSH_HOME (default ~/.dsh) profiles.
// If a profile file is absent (CI without profiles) the profile is skipped.

import { test } from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"

const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), ".dsh")
const PROFILES = ["web", "hive", "headless"]
const DEEPSEEK = "deepseek-ai/DeepSeek-V4.1-Flash-1214"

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

for (const name of PROFILES) {
  test(`${name} profile: agent-default-model is DeepSeek V4.1 Flash on berget @ medium (never Kimi)`, async (t) => {
    const text = await readProfile(name)
    if (text === undefined) return t.skip(`${join(DSH_HOME, "profiles", name, "cordis.patch.yml")} not present`)
    const cfg = defaultRowConfig(text)
    assert.ok(cfg, `${name}: agent-default-model row present`)
    assert.equal(cfg.provider, "berget", `${name}: provider`)
    assert.equal(cfg.model, DEEPSEEK, `${name}: model`)
    assert.equal(cfg.reasoningEffort, "medium", `${name}: reasoningEffort`)
    assert.doesNotMatch(cfg.model, /Kimi|moonshotai/i, `${name}: must not resolve to Kimi`)
    assert.doesNotMatch(cfg.model, /GLM|zai-org/i, `${name}: must not resolve to GLM`)
  })
}

test("no profile's agent-default-model row names Kimi as the model value (the silent-fallback guard)", async (t) => {
  let seen = 0
  for (const name of PROFILES) {
    const text = await readProfile(name)
    if (text === undefined) continue
    seen++
    const cfg = defaultRowConfig(text)
    if (!cfg) continue
    assert.ok(!/Kimi|moonshotai/i.test(cfg.model), `${name}: agent-default-model.model must not be Kimi (got ${cfg.model})`)
  }
  if (seen === 0) return t.skip("no profile files on this host")
})

test("Kimi stays a selectable catalog model (the guard is about the default, not availability)", async (t) => {
  const text = await readProfile("web")
  if (text === undefined) return t.skip("web profile not present")
  // the berget catalog still lists Kimi — the fix is not a deletion
  assert.match(text, /- id: moonshotai\/Kimi-K3\.1-Pro/)
  // ...and the subagent model-selection allow-list still offers it as an opt-in
  assert.match(text, /subagent-model-selection-settings/)
})
