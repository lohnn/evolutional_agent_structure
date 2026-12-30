#!/usr/bin/env node
/**
 * default-model-canon — keep the `agent-default-model` row in every DSH
 * profile patch layer on this machine's default route.
 *
 * The default is machine-local, not a repo constant. It lives in
 *   $DSH_HOME/agent-default-model.local.json
 *   { "provider": "berget", "model": "zai-org/GLM-5.3-Flash", "reasoningEffort": "medium" }
 * (mode 0600, outside the repo and the kit). The repo carries no default
 * model value; each machine's operator picks one.
 *
 * Resolution order for the wanted route:
 *   1. explicit flags --provider/--model (both required together), --effort
 *      (default medium);
 *   2. the machine-local file above;
 *   3. none → explanation on stderr, exit 1.
 *
 * Targets: $DSH_HOME/profiles/<name>/cordis.patch.yml ONLY (the source of
 * truth for the composed profile; `cordis.yml` is always `[]` and is never
 * read). Legacy $DSH_HOME/settings.yaml is not touched. Files with no
 * agent-default-model row are skipped — the script never invents a row.
 *
 * Modes:
 *   (default) / --dry  report would-change per profile; writes nothing.
 *   --apply            write profile patches (and, with --set-local, the
 *                      local file first).
 *   --check            exit 0 only if every carrying profile already matches;
 *                      exit 1 on drift. Writes nothing.
 *   --set-local <provider>/<model> [--effort <e>]
 *                      write the machine-local file. Dry-run unless --apply.
 *                      Provider is the segment before the first '/', the model
 *                      is the rest (models may contain slashes).
 *
 * Safety envelope: the ONLY bytes this script writes are the `provider:` /
 * `model:` / `reasoningEffort:` lines inside the `- id: agent-default-model`
 * entry's `config:` block, plus new `.bak-<ISO-ts>` copies (mode 0600) beside
 * a touched file and the local file. It never reads credentials
 * (~/.dsh/.credentials.yaml, berget-credentials.json), other rows, or other
 * providers. Writes are atomic (tmp + rename).
 *
 * What is NOT touched: `modelRoutes` tables, `modelRoutes`/`modelTier*` env
 * vars, per-preset or per-agent `model:` pins, explicit spawn/dispatch
 * `model:` args, catalog rows (`llm-pi-ai` models, `allowedModels`). Those are
 * deliberate overrides or availability, not the default.
 *
 * Usage (from dsh-hive/):
 *   node scripts/default-model-canon.mjs [--dry|--apply|--check]
 *     [--dsh-home <dir>] [--provider <p> --model <m> [--effort <e>]]
 *   node scripts/default-model-canon.mjs --set-local <provider>/<model> [--effort <e>] [--apply]
 *
 * Exit 0 = success (dry-run report, applied, or --check all canonical).
 * Exit 1 = no route resolvable, invalid local file or flags, a carrying row
 * could not be rewritten, no profile carries the row, or --check found drift.
 */

import { readFile, writeFile, rename, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(name);
  if (i < 0) return undefined;
  const v = argv[i + 1];
  if (v === undefined || v.startsWith('--')) fail(`${name} needs a value`);
  return v;
};
const has = (name) => argv.includes(name);
const fail = (msg) => {
  console.error(`[default-model-canon] ${msg}`);
  process.exit(1);
};

const APPLY = has('--apply');
const CHECK = has('--check');
const DRY = !APPLY && !CHECK; // default and --dry
const DSH_HOME = flag('--dsh-home') ?? join(homedir(), '.dsh');
const LOCAL_FILE = join(DSH_HOME, 'agent-default-model.local.json');
const SET_LOCAL = flag('--set-local');
const FLAG_PROVIDER = flag('--provider');
const FLAG_MODEL = flag('--model');
const FLAG_EFFORT = flag('--effort');

if (APPLY && CHECK) fail('--apply and --check are mutually exclusive');
if ((FLAG_PROVIDER === undefined) !== (FLAG_MODEL === undefined)) {
  fail('--provider and --model must be given together');
}
if (SET_LOCAL !== undefined && (FLAG_PROVIDER !== undefined)) {
  fail('--set-local cannot be combined with --provider/--model');
}

/** Parse "<provider>/<model>" — provider is before the first '/'. */
function parseRoute(s) {
  const i = s.indexOf('/');
  if (i <= 0 || i === s.length - 1) fail(`--set-local expects <provider>/<model>, got "${s}"`);
  return { provider: s.slice(0, i), model: s.slice(i + 1) };
}

const isNonEmptyString = (v) => typeof v === 'string' && v.trim() !== '' && !/[\n\r]/.test(v);

/** Read + validate the machine-local file. Returns null when absent; fails loudly when broken. */
async function readLocal() {
  let text;
  try {
    text = await readFile(LOCAL_FILE, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    fail(`cannot read ${LOCAL_FILE}: ${err.message}`);
  }
  let obj;
  try {
    obj = JSON.parse(text);
  } catch (err) {
    fail(`${LOCAL_FILE} is not valid JSON (${err.message}); fix or recreate it with --set-local`);
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail(`${LOCAL_FILE} must be a JSON object`);
  const allowed = new Set(['provider', 'model', 'reasoningEffort']);
  for (const k of Object.keys(obj)) if (!allowed.has(k)) fail(`${LOCAL_FILE}: unknown key "${k}"`);
  if (!isNonEmptyString(obj.provider)) fail(`${LOCAL_FILE}: "provider" must be a non-empty string`);
  if (!isNonEmptyString(obj.model)) fail(`${LOCAL_FILE}: "model" must be a non-empty string`);
  if (obj.reasoningEffort !== undefined && !isNonEmptyString(obj.reasoningEffort)) {
    fail(`${LOCAL_FILE}: "reasoningEffort" must be a non-empty string when present`);
  }
  return { provider: obj.provider, model: obj.model, reasoningEffort: obj.reasoningEffort ?? 'medium' };
}

const MISSING_HELP = `no machine-local default model set.
  Expected file: ${LOCAL_FILE}
  Create it with:  node scripts/default-model-canon.mjs --set-local <provider>/<model> [--effort medium] --apply
  e.g.:            node scripts/default-model-canon.mjs --set-local berget/zai-org/GLM-5.3-Flash --apply`;

/** Atomic write (tmp + rename), mode 0600, with a timestamped backup of any previous file. */
async function atomicWrite(path, next, { backup }) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  let bakName;
  if (backup) {
    let prev;
    try { prev = await readFile(path, 'utf8'); } catch { prev = undefined; }
    if (prev !== undefined) {
      bakName = `${basename(path)}.bak-${ts}`;
      await writeFile(join(path, '..', bakName), prev, { mode: 0o600 });
    }
  }
  const tmp = `${path}.tmp.${process.pid}`;
  await writeFile(tmp, next, { mode: 0o600 });
  await rename(tmp, path);
  return bakName;
}

// The row starts at column 0 (`- id: agent-default-model`) in a patch layer.
// `@deepseek-ai/dsh-agent-default-model` is the kernel package name that
// backs the row, not a model choice.
const PATCH_ROW =
  /(^- id: agent-default-model\n  name: ["']@deepseek-ai\/dsh-agent-default-model["']\n  config:\n)((?:    [^\n]*\n)+)/m;

function rewriteConfigBlock(block, want) {
  const out = [];
  let sawProvider = false;
  let sawModel = false;
  let sawEffort = false;
  let indent = '';
  for (const line of block.split('\n')) {
    if (line === '') continue;
    const m = line.match(/^(\s+)(provider|model|reasoningEffort):/);
    if (m) {
      if (m[2] === 'provider') { sawProvider = true; indent = m[1]; out.push(`${m[1]}provider: ${want.provider}`); continue; }
      if (m[2] === 'model') { sawModel = true; out.push(`${m[1]}model: ${want.model}`); continue; }
      if (m[2] === 'reasoningEffort') { sawEffort = true; out.push(`${m[1]}reasoningEffort: ${want.reasoningEffort}`); continue; }
    }
    out.push(line);
  }
  if (!sawProvider || !sawModel) return null;
  if (!sawEffort) out.push(`${indent}reasoningEffort: ${want.reasoningEffort}`);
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

// ---- resolve the wanted route -------------------------------------------
let want;      // { provider, model, reasoningEffort } or undefined
let setLocal;  // proposed local-file content when --set-local
if (SET_LOCAL !== undefined) {
  const r = parseRoute(SET_LOCAL);
  setLocal = { provider: r.provider, model: r.model, reasoningEffort: FLAG_EFFORT ?? 'medium' };
  if (FLAG_EFFORT !== undefined && !isNonEmptyString(FLAG_EFFORT)) fail('--effort must be non-empty');
  want = setLocal;
} else if (FLAG_PROVIDER !== undefined) {
  want = { provider: FLAG_PROVIDER, model: FLAG_MODEL, reasoningEffort: FLAG_EFFORT ?? 'medium' };
} else {
  const local = await readLocal();
  if (local === null) {
    if (SET_LOCAL === undefined) fail(MISSING_HELP);
  } else {
    want = local;
    if (FLAG_EFFORT !== undefined) want = { ...want, reasoningEffort: FLAG_EFFORT };
  }
}

// ---- --set-local: write the machine-local file first (only with --apply) --
if (setLocal !== undefined) {
  const label = LOCAL_FILE.replace(DSH_HOME, '~/.dsh');
  const body = JSON.stringify(setLocal, null, 2) + '\n';
  if (!APPLY) {
    console.log(`[default-model-canon] --dry: would write ${label} → ${setLocal.provider}/${setLocal.model} @ ${setLocal.reasoningEffort}`);
  } else {
    const bak = await atomicWrite(LOCAL_FILE, body, { backup: true });
    console.log(`[default-model-canon] wrote ${label} → ${setLocal.provider}/${setLocal.model} @ ${setLocal.reasoningEffort}${bak ? ` (backup: ${bak})` : ''}`);
  }
}

// ---- profile patches ----------------------------------------------------
const targets = await discoverTargets();
if (targets.length === 0) {
  fail(`no config carries an agent-default-model row (looked in ${DSH_HOME}/profiles/*/cordis.patch.yml)`);
}

const routeLabel = `${want.provider}/${want.model} @ ${want.reasoningEffort}`;
let drift = 0;
let failed = 0;
let changed = 0;
for (const p of targets) {
  const label = p.replace(DSH_HOME, '~/.dsh');
  const cur = await readFile(p, 'utf8');
  const m = cur.match(PATCH_ROW);
  const body = m ? rewriteConfigBlock(m[2], want) : null;
  if (body === null) {
    console.error(`[default-model-canon] ${label}: agent-default-model row lacks provider/model keys or cannot be located — refusing to rewrite`);
    failed++;
    continue;
  }
  const next = cur.slice(0, m.index) + m[1] + body + cur.slice(m.index + m[0].length);
  if (next === cur) {
    console.log(`[default-model-canon] ${label} already canonical (${routeLabel})`);
    continue;
  }
  drift++;
  if (CHECK) { console.log(`[default-model-canon] --check: drift in ${label} (want ${routeLabel})`); continue; }
  if (DRY) { console.log(`[default-model-canon] --dry: would set ${label} → ${routeLabel}`); continue; }
  const bak = await atomicWrite(p, next, { backup: true });
  console.log(`[default-model-canon] wrote ${label} → ${routeLabel} (backup: ${bak})`);
  changed++;
}

if (failed > 0) process.exit(1);
if (CHECK && drift > 0) {
  console.error(`[default-model-canon] --check: ${drift} profile(s) drift from ${routeLabel}; run with --apply to fix`);
  process.exit(1);
}
process.exit(0);
