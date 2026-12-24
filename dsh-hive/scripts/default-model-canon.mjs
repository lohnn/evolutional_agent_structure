#!/usr/bin/env node
/**
 * default-model-canon — keep the `agent-default-model` row in every DSH
 * profile patch layer on the canonical default route.
 *
 * Scope: DeepSeek-V4.1-Flash-1214 on
 * berget at reasoningEffort medium is the cost/quota-safe default for all new
 * plain sessions, the Helmsman, and no-override peer spawns (the
 * agent-default fallback in @hive/dsh-evolution). The row is the kernel
 * `provider`/`model`/`reasoningEffort` config; the model picker in the web UI
 * writes it back through ctx.configEditor, so a human can drift it by hand —
 * this script is the drift eraser, run on demand or at restart windows.
 *
 * Targets: $DSH_HOME/profiles/<name>/cordis.patch.yml ONLY (the source of
 * truth for the composed profile; `cordis.yml` is always `[]` and is never
 * read). Legacy $DSH_HOME/settings.yaml is not touched by this script (the
 * pre-profile settings store owns its schema; hand-edit it there if needed).
 * Files with no agent-default-model row are skipped — the script never
 * invents a row in a profile that doesn't have one.
 *
 * Safety envelope: the ONLY bytes this script ever writes are the
 * `provider:` / `model:` / `reasoningEffort:` lines inside the
 * `- id: agent-default-model` entry's `config:` block, plus new backup files
 * (`cordis.patch.yml.bak-<ISO-ts>`) beside a touched file. It reads no file
 * outside the target patch files, so it can never touch credentials
 * (~/.dsh/.credentials.yaml, berget-credentials.json), other rows, or other
 * providers.
 *
 * What is rewritten, and what is NOT:
 *   - the `agent-default-model` row's config: `provider`, `model`, and
 *     `reasoningEffort` (inserted at the row's own indent when absent — see
 *     below);
 *   - `modelRoutes` tables, `modelRoutes`/`modelTier*` env vars, per-preset or
 *     per-agent `model:` pins, explicit spawn/dispatch `model:` args: never
 *     touched — those are deliberate overrides and win over the default.
 *   - catalog rows (`llm-pi-ai` models list, `subagent-model-selection-settings`
 *     allowedModels): never touched — Kimi stays a selectable, opt-in model.
 *
 * `reasoningEffort` semantics: the kernel Config's `reasoningEffort` is
 * optional (`AgentDefaultModelConfig` in @deepseek-ai/dsh-agent-default-model:
 * provider/model required, reasoningEffort `z.string().volatile()`). Without
 * it the default route carries no effort selection and the model's own
 * default applies, so the script writes `reasoningEffort: medium` into the
 * patch row whether or not the row carried one. The kernel reads the COMPOSED
 * profile (bundle layers + the patch row, the patch config replacing the
 * row's whole config) — this is the shape the script targets.
 *
 * Usage (from dsh-hive/):
 *   node scripts/default-model-canon.mjs [--dry]
 *     [--dsh-home <dir>] [--provider berget]
 *     [--model deepseek-ai/DeepSeek-V4.1-Flash-1214] [--effort medium]
 *
 * Exit 0 = every carrier is canonical (whether or not anything was written).
 * Exit 1 = a carrying file could not be matched/rewritten, or no file in
 * $DSH_HOME carries an agent-default-model row at all. --dry reports and
 * writes nothing. Writes are atomic (tmp + rename) and every touched file
 * gets a timestamped `.bak-` copy beside it (mode 0600).
 */

import { readFile, writeFile, rename, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
};
const DRY = argv.includes('--dry');
const DSH_HOME = flag('--dsh-home', join(homedir(), '.dsh'));
const PROVIDER = flag('--provider', 'berget');
const MODEL = flag('--model', 'deepseek-ai/DeepSeek-V4.1-Flash-1214');
const EFFORT = flag('--effort', 'medium');

// The row starts at column 0 (`- id: agent-default-model`) in a patch layer.
// `config:` is the nested block; provider/model/reasoningEffort sit one level
// under it. Replace only those two/three lines; leave comments and any sibling
// keys in the block intact. The block capture stops at the first line indented
// no deeper than the config block's own 4-space level.
const PATCH_ROW =
  /(^- id: agent-default-model\n  name: ["']@deepseek-ai\/dsh-agent-default-model["']\n  config:\n)((?:    [^\n]*\n)+)/m;

function rewriteConfigBlock(block, { addEffort }) {
  const lines = block.split('\n');
  const out = [];
  let sawProvider = false;
  let sawModel = false;
  let sawEffort = false;
  let indent = '';
  for (const line of lines) {
    if (line === '') continue; // trailing empty from split
    const m = line.match(/^(\s+)(provider|model|reasoningEffort):/);
    if (m) {
      if (m[2] === 'provider') { sawProvider = true; indent = m[1]; out.push(`${m[1]}provider: ${PROVIDER}`); continue; }
      if (m[2] === 'model') { sawModel = true; out.push(`${m[1]}model: ${MODEL}`); continue; }
      if (m[2] === 'reasoningEffort') { sawEffort = true; out.push(`${m[1]}reasoningEffort: ${EFFORT}`); continue; }
    }
    out.push(line);
  }
  if (!sawProvider || !sawModel) return null;
  if (addEffort && !sawEffort) out.push(`${indent}reasoningEffort: ${EFFORT}`);
  return out.join('\n') + '\n';
}

async function discoverTargets() {
  const candidates = [];
  try {
    for (const n of (await readdir(join(DSH_HOME, 'profiles'))).sort()) {
      candidates.push(join(DSH_HOME, 'profiles', n, 'cordis.patch.yml'));
    }
  } catch {} // no profiles dir
  const out = [];
  for (const p of candidates) {
    let text;
    try { text = await readFile(p, 'utf8'); } catch { continue; }
    if (PATCH_ROW.test(text)) out.push(p);
  }
  return out;
}

let changed = 0;
let failed = 0;
const targets = await discoverTargets();
if (targets.length === 0) {
  console.error('[default-model-canon] no config carries an agent-default-model row (looked in $DSH_HOME/profiles/*/cordis.patch.yml)');
  process.exit(1);
}
for (const p of targets) {
  const cur = await readFile(p, 'utf8');
  const m = cur.match(PATCH_ROW);
  if (!m) { console.error(`[default-model-canon] could not locate the agent-default-model row in ${p}`); failed++; continue; }
  const body = rewriteConfigBlock(m[2], { addEffort: true });
  if (body === null) { console.error(`[default-model-canon] ${p}: agent-default-model row lacks provider/model keys — refusing to rewrite`); failed++; continue; }
  const next = cur.slice(0, m.index) + m[1] + body + cur.slice(m.index + m[0].length);
  const label = p.replace(DSH_HOME, '~/.dsh');
  if (next === cur) { console.log(`[default-model-canon] ${label} already canonical`); continue; }
  if (DRY) { console.log(`[default-model-canon] --dry: would set ${label} → ${PROVIDER}/${MODEL} @ ${EFFORT}`); changed++; continue; }
  const bak = `${p}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  await writeFile(bak, cur, { mode: 0o600 });
  const tmp = `${p}.tmp.${process.pid}`;
  await writeFile(tmp, next, { mode: 0o600 });
  await rename(tmp, p);
  console.log(`[default-model-canon] wrote ${label} (backup: ${basename(bak)})`);
  changed++;
}
if (failed > 0) process.exit(1);
process.exit(0);
