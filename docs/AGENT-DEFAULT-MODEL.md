# Agent default model

**Canonical default for all new sessions: `berget` / `deepseek-ai/DeepSeek-V4.1-Flash-1214` @
`reasoningEffort: medium`.** Kimi-K3.1-Pro is an opt-in model that requires explicit per-task
operator approval (cost/quota decision). This is a cost-safe default, not a quality claim.

## What reads the default

| Consumer | How it gets the default |
|---|---|
| New plain session (web/TUI/headless) | `dsh-api-session-controller` → `agentDefaultModel.currentSelection()` (the `agent-default-model` row of the composed profile) |
| Helmsman / top-level session | same `agent-default-model` row (the only default for the web profile) |
| `helm_peer_spawn` with no `model:` arg | `agentDefaultModel.currentSelection()` fallback (`@hive/dsh-evolution`, source `agent-default`), passed as explicit `agentOptions` |
| `helm_dispatch` bosun → DeepSeek `medium`; hands → DeepSeek `low` | static constants in `dsh-hive/packages/helm/src/index.ts` — unaffected by the profile row |
| Explicit `model:` / `reasoningEffort:` args (dispatch, peer spawn, per-preset pins, `modelRoutes` tables, env tier vars) | override the default; never touched |

## Where it lives (source of truth)

The composed profile is `dsh.profile.bundles` layers + the profile's user patch:

- `$DSH_HOME/profiles/web/cordis.patch.yml` (the live web profile, every active session)
- `$DSH_HOME/profiles/hive/cordis.patch.yml` (hive dual-run profile)
- `$DSH_HOME/profiles/headless/cordis.patch.yml` (headless one-shot profile)

Each carries one `- id: agent-default-model` row:

```yaml
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: berget
    model: deepseek-ai/DeepSeek-V4.1-Flash-1214
    reasoningEffort: medium
```

The web model picker writes this row back through `ctx.configEditor` (live), so a hand-picked
model can drift the row — re-run the canon check after any picker change.

## Canon script (drift eraser)

`dsh-hive/scripts/default-model-canon.mjs` rewrites ONLY the `provider` / `model` /
`reasoningEffort` lines of the `agent-default-model` row in every
`$DSH_HOME/profiles/*/cordis.patch.yml` that carries one. Never touches catalog rows
(Kimi stays selectable), `subagent-model-selection-settings`, other rows, or credentials;
leaves a timestamped `.bak-<ISO>` beside each touched file; atomic tmp+rename write.

```bash
cd dsh-hive
node scripts/default-model-canon.mjs --dry   # report only: "already canonical" ×N per profile
node scripts/default-model-canon.mjs         # apply canonical values
node --test "scripts/*.test.mjs"             # canon + guard tests
```

Exit 0 = every carrying profile is canonical. Needs write access to `$DSH_HOME` (run it
from a shell that can write there).

## Guard test (the no-silent-Kimi contract)

`dsh-hive/scripts/default-model-guard.test.mjs` reads each live profile's
`agent-default-model` row (via `$DSH_HOME`, default `~/.dsh`) and asserts:
`provider: berget`, `model: deepseek-ai/DeepSeek-V4.1-Flash-1214`, `reasoningEffort: medium`,
and that the model is not Kimi/GLM. It also asserts Kimi remains a selectable catalog model.
Profiles absent on the host are skipped (CI-safe).

## Verification at the seam

Read-only composed-config check (does not boot a server):

```bash
T=$(mktemp -d); mkdir -p $T/profiles/web
cp ~/.dsh/profiles/web/{cordis.patch.yml,cordis.yml,package.json} $T/profiles/web/
DSH_HOME=$T dsh --profile web --dump-config | grep -A5 '^- id: agent-default-model'
# expect: provider berget / model deepseek-ai/DeepSeek-V4.1-Flash-1214 / reasoningEffort medium
```

Live seam after an approved restart (or after the live-reload picked the patch up):

1. New plain session in the web UI with the picker untouched → header shows DeepSeek V4.1 Flash.
2. `helm_peer_spawn` with no `model:` arg → its log line reads
   `[model] peer/<mail>: berget/deepseek-ai/DeepSeek-V4.1-Flash-1214 (agent-default)`.
3. `helm_dispatch` bosun → route `{"provider":"berget","model":"deepseek-ai/DeepSeek-V4.1-Flash-1214","reasoningEffort":"medium"}`;
   hands → same model, `"reasoningEffort":"low"`.

## Restart / hot-reload boundary

- The composed profile is read at process boot. `dsh-web` (started `--profile web`) also
  mounts `@deepseek-ai/dsh-hmr` (from the dsh-base bundle), which watches the profile's
  `cordis.patch.yml` and calls `recomposeProfile` when it changes — the `dsh.profile.patchReload: "live"`
  behaviour. So a patch-file edit can take effect in the **running** host without a restart:
  the `agent-default-model` entry's config is replaced and `currentSelection()` returns the new
  value for the next session/peer spawn.
- **Existing sessions keep the model they started with.** Changing the default row does not
  retroactively change an open session's `agentOptions`; a session only picks up a new model on
  its next agent start/resume (resume reads `agentOptions()` fresh) or a new session.
- `hive` and `headless` profiles are separate processes: the edit applies when each is next
  booted (they are not watched by the running web host's hmr instance).
- Belt-and-braces: after the patch edit, an approved `dsh-web` restart guarantees the
  boot-time composition matches the file. Never restart from a working session
  without approval.
