# Agent default model

There is no repo-wide default model. Each machine's operator chooses the default
for new plain sessions, the Helmsman and no-override peer spawns. The choice lives in
a per-machine file outside the repo and the install kit.

A machine whose operator prefers a low-cost route uses a Berget route (for example
`berget/zai-org/GLM-5.3-Flash` at `medium`). A machine with a GitHub Copilot subscription
uses `github-copilot/claude-opus-5.5` (`claude-opus-5.6` once enabled). These are examples
of intent, not a recommendation for every machine.

HELM role routing (bosun and hands, in `dsh-hive/packages/helm/src/role-routes.ts`) is
provider-anchored and independent of this default. Changing the machine default does not
change dispatch routes, and the reverse holds too.

## Where the value lives

`$DSH_HOME/agent-default-model.local.json` (mode `0600`, default `DSH_HOME` = `~/.dsh`):

```json
{ "provider": "berget", "model": "zai-org/GLM-5.3-Flash", "reasoningEffort": "medium" }
```

`provider` is required and is everything before the first `/` of the route. `model` is
required and keeps any slashes it contains. `reasoningEffort` is optional and defaults to
`medium`. Unknown keys, a non-object, or a missing field is rejected loudly and nothing is
written.

The composed profile's `agent-default-model` row is what the kernel reads. The script
writes that row from the local file. The profiles it targets are the layers
`$DSH_HOME/profiles/*/cordis.patch.yml` that carry the row (typically `web`, `hive`,
`headless`):

```yaml
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: <from local file>
    model: <from local file>
    reasoningEffort: <from local file>
```

The web model picker writes this row back through `ctx.configEditor`, so a hand-picked
model can drift it. Run `--check` after any picker change.

## Consumers

| Consumer | How it gets the default |
|---|---|
| New plain session (web/TUI/headless) | `dsh-api-session-controller` → `agentDefaultModel.currentSelection()` (the `agent-default-model` row of the composed profile) |
| Helmsman / top-level session | same `agent-default-model` row |
| `helm_peer_spawn` with no `model:` arg | `agentDefaultModel.currentSelection()` fallback (`@hive/dsh-evolution`, source `agent-default`), passed as explicit `agentOptions` |
| `helm_dispatch` bosun and hands | role routes in `dsh-hive/packages/helm` (provider-anchored, unaffected by this row) |
| Explicit `model:` / `reasoningEffort:` args (dispatch, peer spawn, per-preset pins, `modelRoutes` tables, env tier vars) | override the default; never touched by the script |

## Commands

Run from `dsh-hive/`. Flags `--dsh-home <dir>` point the script at another home (tests use a
temp dir).

```bash
# Set the machine default (dry-run: prints what would be written)
node scripts/default-model-canon.mjs --set-local berget/zai-org/GLM-5.3-Flash --effort medium
# Write the local file and apply it to the profiles in one run
node scripts/default-model-canon.mjs --set-local berget/zai-org/GLM-5.3-Flash --apply

# Report the profile rows (dry-run is the default; writes nothing)
node scripts/default-model-canon.mjs

# Write the local value into every carrying profile
node scripts/default-model-canon.mjs --apply

# Drift check: exit 0 only if every carrying profile matches; writes nothing
node scripts/default-model-canon.mjs --check

# Explicit route without a local file
node scripts/default-model-canon.mjs --apply --provider berget --model zai-org/GLM-5.3-Flash --effort medium

# Tests (temp DSH_HOME for canon; guard reads the real $DSH_HOME)
node --test scripts/*.test.mjs
```

Without a local file and without flags the script explains what to create and exits 1 in
every mode. `--apply` writes an `.bak-<ISO-ts>` copy (mode `0600`) beside each touched
file. Writes are atomic (tmp file and rename). The script never reads credentials and never
touches catalog rows, `subagent-model-selection-settings`, other rows, or other providers.

## Guard test

`dsh-hive/scripts/default-model-guard.test.mjs` reads the machine-local file. If it is absent
the guard skips with an explanation. Otherwise it asserts that each present profile's
`agent-default-model` row equals the local value (provider, model, reasoningEffort). It also
asserts that Kimi remains a selectable catalog model. Profiles absent on the host are skipped.

## Verification at the seam

Read-only composed-config check (does not boot a server). Use a temp home with fixture files:

```bash
T=$(mktemp -d); mkdir -p $T/profiles/web
cp ~/.dsh/profiles/web/{cordis.patch.yml,cordis.yml,package.json} $T/profiles/web/
DSH_HOME=$T dsh --profile web --dump-config | grep -A5 '^- id: agent-default-model'
# expect: provider, model and reasoningEffort matching $T's agent-default-model row
# (for a temp home, copy agent-default-model.local.json into $T as well)
```

Live seam after an approved restart, or after the live reload picked the patch up:

1. New plain session in the web UI with the picker untouched shows the local default.
2. `helm_peer_spawn` with no `model:` arg logs `[model] peer/<mail>: <provider>/<model> (agent-default)`.

## Restart / hot-reload boundary

- The composed profile is read at process boot. `dsh-web` (started `--profile web`) mounts
  `@deepseek-ai/dsh-hmr`, which watches `cordis.patch.yml` and calls `recomposeProfile` on
  change (`dsh.profile.patchReload: "live"`). A patch edit can take effect in the running host
  without a restart.
- Existing sessions keep the model they started with. A session picks up a new model on its
  next agent start or resume, or in a new session.
- `hive` and `headless` profiles are separate processes. An edit applies when each is next
  booted.
- After a patch edit, an approved `dsh-web` restart guarantees boot-time composition matches
  the file. Never restart from a working session without approval.
