# Harbor move — upgrade recipe for kit (tarball) machines

**Audience:** every machine that installs the cohort via **built tarballs** (`dsh-hive-dist/dsh-hive-update.sh` as the `dsh-hive-web` svcwatch pre-start) — not the source checkout.
**As-shipped state:** PR #73 (branch `helm-harbor-move`) — this replaces the earlier Wave-1 *projection*: the shipped truth keeps the `@hive/dsh-*` scope and the `hive-dsh-*.tgz` tarball prefix (no cross-package cutover, no `hivemind→comms` rename); what changes is versions, one NEW package (`@hive/dsh-helm`), one new repair row in the updater, and the state root.
**Since 2026-12-02:** the upgrade is **automatic on service restart** — the pre-start updater carries the four HELM-harbor auto-migration blocks and repairs a pre-helm machine by itself. The manual runbook below is now a *fallback*, kept for deployments where the auto-migration does not run.

---

## 0. What a kit machine has today

- dsh (pinned exact version) with a profile whose `cordis.patch.yml` carries the seven `@hive/*` loader rows (dream-archive, painpoints, hive-dream-tools, hive-agents, evolution, hivemind, board)
- `~/.dsh/hive-kit/` cache + `dsh-hive-update.sh` (tarball-transport updater; svcwatch `pre_start`)
- Workspace state root `/workspace/.opencode/` (board, dreams, hivemind, painpoints, agents, services, skills, `hive-usage.jsonl`)

## 1. The upgrade is automatic on service restart

Merge the PR first — the updater fetches kit files from the tracked ref, so the ref must carry this PR before anything below runs. Then the **only manual step**:

```sh
# svcwatch: start the dsh-hive-web service
```

The pre-start updater now does the rest, in order, all idempotent:

1. **Fetch + install** — the new kit files + all 12 tarballs (incl. `hive-dsh-helm-0.0.4.tgz`, helm's **first bake**) from the ref → `dsh plugin add/update` installs them.
2. **State-root move** — `/workspace/.opencode` → `/workspace/.helm`, with a compatibility symlink at the old path and a ballast copy at `/workspace/.opencode.pre-helm-backup`. Skips (logs) when the symlink or `.helm` already exists.
3. **Svcwatch preservation + entrypoint remediation** — if svcwatch.py exists neither at the (retired) repo path nor on `/opt/toolbox/svcwatch`, the preserved snapshot is materialized onto the toolbox volume (`install -m 0755` semantics). Then `/entrypoint.sh` is rewritten in place (temp + atomic mv, exec bit preserved): the `SVCDIR="$WORKSPACE/.opencode/services"` hardcode becomes `.helm/services`, and every `src/svcwatch/svcwatch.py` reference — **both** the guard test and the assignment — is repointed to `/opt/toolbox/svcwatch/svcwatch.py`. Warn-not-die: a missing entrypoint or preserved copy logs and continues.
4. **Picker bundle row** — `@hive/dsh-agents` spliced into the profile's `dsh.profile.bundles`, after `@deepseek-ai/dsh-web-app` when that anchor exists. Ships the Helmsman / Bosun / Hands picker rows at the next compose.
5. **Loader rows** — the profile's `cordis.patch.yml` gains the `helm` and `hive-agents` load rows (idempotent; insert at END OF THE INSERT REGION, never at EOF — hand-tuned column-0 entries after the block are preserved).

The fresh dsh then boots with the whole HELM stack. Registry default stays whatever it is; the picker is opt-in per session.

**Notes that still matter:**

- **Keep the `.opencode` symlink one full release cycle** — it covers any other old-path reader. Remove it only after a cycle with zero symlink-dependent hits.
- The updater edits `/entrypoint.sh` **in place**; the file is baked into the container image, so a `--force-recreate`/image rebuild resets it. Copy the same change into your compose/Dockerfile entrypoint source when you next touch the image, or the trap returns on recreate only.
- Ballast: the auto-migration keeps the pre-move state at **`.opencode.pre-helm-backup`** (the manual fallback below used `.opencode.pre-move-backup`; same idea).

### Verify (boot-warning discipline, §I-145/I-146)

1. The booting PID postdates your edits; capture the fresh `?token=` from the service log (tokens rotate per boot).
2. **Zero boot warnings** about skipped/duplicate/disabled plugins; `helm (@hive/dsh-helm)` must NOT appear as pending or disabled.
3. **Picker**: a new session shows Helmsman / Bosun / Hands among the modes (Hands is visible until the upstream `dispatchOnly` leg — dispatch-time composition already enforces Hands' no-dispatch surface).
4. **Tool census**: 40 `helm_*` aliases + the six `helm_dispatch/status/prompt/collect/resume/cancel` beside their `hive_*` twins — both spellings callable.
5. **State counts**: board WI count, dream DRM count, capability roster, comms inbox — all equal pre-move numbers.
6. Chart ops through both paths (one `hive_board_list` per spelling) return the same inventory.

## 2. Fallback / manual (only if the auto-migration is skipped in your deployment)

Use this when the updater predates the auto-migration blocks, the machine fetches kit files by hand, or the auto-migration logged a skip you chose not to run. Do it in this order, with services stopped.

### Step 1 — profile bundle row (BEFORE the restart)

Add `@hive/dsh-agents` to the profile's `dsh.profile.bundles` (after `@deepseek-ai/dsh-web-app`). This ships the three picker rows (Helmsman / Bosun / Hands) at the next compose.

```sh
# in ~/.dsh/profiles/<your-profile>/package.json → dsh.profile.bundles:
"@hive/dsh-agents"
```

### Step 2 — state-root move (BEFORE the restart, services down)

The **new** cohort reads `.helm/` natively — the state must be at its new home (or behind the symlink) before the first boot on the new cohort, or archives/board/comms look empty:

```sh
# quiesce the only writer: stop the dsh-hive-web svcwatch service
cp -a /workspace/.opencode /workspace/.opencode.pre-helm-backup   # safety ballast
mv /workspace/.opencode /workspace/.helm
ln -s .helm /workspace/.opencode                                  # compatibility symlink
```

- ids (WI/DRM/I/W/SNG/SHADOW), capability slugs, message filenames: byte-identical after the move.
- **Keep the symlink one full release cycle** — see §1.

### Step 3 — svcwatch relocation + entrypoint fix (REQUIRED when restarting after pulling this PR)

The retirement **deleted the repo's `src/svcwatch/svcwatch.py`**. Any deployment whose container
entrypoint resolves its supervisor from that repo path (source-checkout deployments — this
includes an in-place `docker compose restart`, which re-executes the entrypoint in the same
filesystem) will boot with **no supervision at all**: both the `[ -f <path> ]` guard AND the
assignment must be repointed, not just one of them (the guard is the one that silently fails
first — the resolved path still exists in some line but never gets selected).

**The failing signature** (after the repo pull):

```sh
# entrypoint still testing a path the retirement deleted:
if [ -f "$WORKSPACE/projects/evolutional_agent_structure/src/svcwatch/svcwatch.py" ]; then
  SVCWATCH="$WORKSPACE/projects/evolutional_agent_structure/src/svcwatch/svcwatch.py"
```

**The fix** (promote the preserved copy to the persistent toolbox volume, then point BOTH the
guard and the assignment at it):

```sh
cp -r <repo>/svcwatch-preserved /opt/toolbox/svcwatch   # python + svcwatchctl + examples
```

```sh
SVCWATCH=""
if [ -f /opt/toolbox/svcwatch/svcwatch.py ]; then
  SVCWATCH=/opt/toolbox/svcwatch/svcwatch.py
fi
```

Plus a guard-failure log line (`svcwatch.py not found at /opt/toolbox/svcwatch —`) so the next
failure names the path. Also flip the `SVCDIR` hardcode: `SVCDIR="$WORKSPACE/.opencode/services"`
→ `$WORKSPACE/.helm/services` — on a source-checkout deployment, where the state root itself
may still be moved by Step 2, the Step-2 symlink also covers it.

**Recreate note (host/Mac side):** the entrypoint file is **baked into the image** — an in-place
edit survives `docker compose restart`, but a `--force-recreate`/image rebuild resets it. Copy
the same change into your compose/Dockerfile entrypoint source when you next touch the image,
or the trap returns on recreate only.

### Step 4 — restart `dsh-hive-web`

```sh
# svcwatch: start the dsh-hive-web service
```

The pre-start updater fetches the new kit files + all 12 tarballs from the ref and installs them; the loader-row repairs run automatically (§1 step 5). The fresh dsh boots with the whole HELM stack. Then run the **Verify** checklist in §1.

## 3. OPTIONAL — OpenCode-era retirement (operator-signed only)

Only if the machine still runs opencode-era pieces. Ordered, each step reversible:

1. Stop `opencode serve` (port 4096) if running.
2. Remove `oc-browser-bridge.toml` + `hive-board.toml` from `/workspace/.helm/services/` (svcwatch hot-reload stops them).
3. Delete `/workspace/opencode.json`.
4. The repo-side engine deletion is already done in this PR — nothing to do locally.

The 2026-09-19 "hive-board viewer KEPT on 4400" decision remains each deployment's own call; the removal is a signed operator act, never an inference.

## 4. What does NOT change

- Package scope stays `@hive/dsh-*`; tarball names stay `hive-dsh-*.tgz`.
- The `hive_*` tool names stay live (alias cycle); removal is a later, validated cut.
- Profile `directory:` configs, `.dsh` profile state, and session archives are untouched.
- Dream/comms/board ids are the cargo — never deleted, only relocated.

## 5. Rollback

Quiesce services, `rm /workspace/.opencode` (the symlink), `mv /workspace/.helm /workspace/.opencode`, restore the prior cohort via `dsh plugin update` at the previous ref (or re-add the old tarballs) — the ballast copy from §1 step 2 / fallback Step 2 (`.opencode.pre-helm-backup`) is the ballast of last resort.
