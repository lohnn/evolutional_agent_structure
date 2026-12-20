# dsh-hive plugins — install kit (0.0.1 / 0.1.0)

The DSH plugins live in `../dsh-hive/packages/`; this directory is the
**install kit**: ready-made tarballs plus a dsh profile scaffold. Three ways
to install on a new machine, pick one:

| Way | Best for | What you need |
|---|---|---|
| **A. `dsh plugin add` from git** | the normal case — auto-managed, re-run to upgrade | a checkout of this repo (or this branch, pre-merge) |
| **B. tarballs + scaffold (this dir)** | offline / pinned-freeze installs | this directory |
| **C. `link:` to a checkout** | development on the plugins themselves | a built monorepo checkout |

## Release identity: reversion requirement

Tarball names **are** the release identity. Tarball-mode updates
(`dsh plugin add file:./…` — Way B, and the service pre-start's default
transport) resolve an installed `pkg@version` as satisfied **even when the
archive's contents changed**: a same-name repack ships to nobody (hit for
real during the 0.1.7-rc.2 bump, PR #50 — kit machines resolved nothing as
new). So before repacking the kit for ANY content change:

1. bump the changed packages' versions in `dsh-hive/packages/*/package.json`
   (e.g. `0.0.1` → `0.0.2`), *then* `pnpm pack:all`;
2. re-point `KIT_TARBALLS` + `SPECS` in `dsh-hive-update.sh` and the names
   the `.pnpmfile.cjs` hook rewrites to the new tarball names;
3. commit the refreshed tarballs in the same PR.

Way A (git) re-resolves by moving ref — unaffected. Full cohort-bump
checklist: `../docs/DSH-UPDATE-RUNBOOK.md`.

Steps 1–3 are scripted since 2026-10-14: `pnpm --dir dsh-hive rebake <pkg…|--all>`
(bump → build → pack → drop the old tarball → repoint every reference site → run
the updater-bootstrap + kit-freshness gates). CI fails a PR whose package sources
are newer than their committed tarball — the #59/#60 board-buttons miss (source
merged twice, no repack, kit machines sat on 0.1.5).

Prereqs for all ways: **Node ≥ 24.22.3 (24.x) or ≥ 26.13.1, pnpm 10.x or ≥ 12, git** (Way A's cohort is
git-hosted; pnpm `dlx` likewise needs it. The node floor follows the dsh
0.3.0-rc.2 cohort's `engines` requirement on the CLI package — was node ≥ 24.9
through the 0.2.2 corridor, node 22+ before that), and a model-provider credential —
see "Shared notes" (the step people miss).

Avoid pnpm 11: its `allowBuilds` matcher rejects even the exact keys it prints,
so the updater's git fallback cannot approve the cohort's builds (it warns when
it detects 11.x). Use the major the profile was first installed with — pnpm 10
refuses to reuse a `node_modules` that pnpm 12 created.

## Way A — `dsh plugin add` from git (recommended)

The repo declares `workspaces` and each package self-builds on install
(`prepare`), so git-hosted installs carry a built `dist/`. Run ONE add
command with all nine packages (they are one cohort; tools needs its
siblings in the same install):

```sh
mkdir -p ~/.dsh/profiles/hive
cp <repo>/dsh-hive-dist/{.pnpmfile.cjs,cordis.yml,cordis.patch.yml} ~/.dsh/profiles/hive/

# first add: put a pnpm-workspace.yaml in the profile (dsh's template plus
# the two settings the git cohort needs — see "Profile pnpm-workspace.yaml"
# below). Then:
REF=main   # or a branch/tag
for p in agents dream-archive evolution hivemind painpoints tools; do
  SPECS+=("github:lohnn/evolutional_agent_structure#$REF&path:dsh-hive/packages/$p")
done
SPECS+=("github:lohnn/evolutional_agent_structure#$REF&path:dsh-hive/packages/berget-refresh")
SPECS+=("github:lohnn/evolutional_agent_structure#$REF&path:dsh-hive/packages/berget-usage")
SPECS+=("github:lohnn/evolutional_agent_structure#$REF&path:dsh-hive/packages/provider-usage")
SPECS+=("github:lohnn/evolutional_agent_structure#$REF&path:dsh-hive/packages/web-search-searxng")

DSH_HIVE_REF=$REF pnpm dlx --allow-build @deepseek-ai/dsh-subprocess-local --allow-build @google/genai --allow-build koffi --allow-build node-pty --allow-build protobufjs @deepseek-ai/dsh plugin --profile hive add "${SPECS[@]}"
```

The Berget/usage trio ships its own `dsh.bundle.patch` rows — the add above
joins them into the profile's `dsh.profile.bundles` automatically, so do NOT
hand-insert them into the profile's `cordis.patch.yml` (a bundle row and a
patch row with the same id hard-fail the compose as a duplicate loader
entry id). The kit's scaffold patch carries only the six `@hive` rows;
`dsh-hive-update.sh` also strips legacy hand rows for the trio from
profiles installed by older kit versions.

Notes:

- **All eight in ONE add command.** The `.pnpmfile.cjs` hook rewrites the
  inter-package specs to the same repo+ref; installing one alone leaves its
  siblings unresolved.
- **`DSH_HIVE_REF`** seeds the hook's default template on the first add (the
  profile's own manifest doesn't have the specs yet while pnpm resolves).
  You can skip it once `REF=main`.
- **Re-running the same `add` command upgrades** the whole cohort to the new
  commit of `$REF`.
- Verify: `pnpm dlx --allow-build @deepseek-ai/dsh-subprocess-local --allow-build @google/genai --allow-build koffi --allow-build node-pty --allow-build protobufjs @deepseek-ai/dsh --profile hive --dump-config` → exit 0,
  8 plugin rows.

### Profile pnpm-workspace.yaml

pnpm 11.24 blocks two things this cohort legitimately needs; both are
opt-outable in the profile's `pnpm-workspace.yaml`:

```yaml
packages:
  - .
nodeLinker: hoisted
autoInstallPeers: false
dangerouslyAllowAllBuilds: true   # lets the git-hosted packages run their prepare (tsc)
blockExoticSubdeps: false         # lets tools' sibling deps resolve to the same git repo
```

- `dangerouslyAllowAllBuilds` is the blanket switch. The strict alternative
  is `allowBuilds:` entries keyed by the exact id pnpm prints on failure —
  but those keys embed the resolved commit hash, so every upgrade needs
  re-approval. In a dsh profile whose deps you chose, the blanket switch is
  the practical choice.
- `blockExoticSubdeps: false` is needed because `@hive/dsh-tools` depends on
  sibling `@hive/*` packages that can only come from the same git repo. The
  `allowBuilds`-style strict option does not exist for this one.

Do NOT delete `.pnpmfile.cjs` from the profile — without it, tools' sibling
`workspace:*` specs cannot resolve outside the monorepo.

## Way B — tarballs + scaffold (this directory, offline)

1. In a repo checkout: `cd dsh-hive && pnpm pack:all` regenerates the 8
   tarballs into this directory.
2. Copy this whole directory to `~/.dsh/profiles/hive/` on the other machine
   — tarballs + scaffold (`.pnpmfile.cjs`, `cordis.yml`, `cordis.patch.yml`,
   `package.json`).
3. There: `pnpm install`, then the same `--dump-config` verify.

No `pnpm-workspace.yaml` edits needed here: no prepare runs (tarballs carry a
built `dist/`), and tarball deps are not "exotic".

## Way C — `link:` to a checkout (development)

Build the monorepo (`cd dsh-hive && pnpm install && pnpm -r build`), then
make the profile depend on the package DIRECTORIES with absolute `link:`
paths (no `.pnpmfile.cjs` needed — sibling deps resolve via the monorepo's
own workspace install), same `cordis.*.yml` scaffold, `pnpm install`, verify.

## Shared notes

- **Run dsh from your workspace root** — the dir containing `.opencode/`.
  The service plugins default their `directory` config to the process cwd;
  `cordis.patch.yml` shows how to pin it explicitly.
- **Setup is copy-paste now**: in `dsh-hive-web.toml`, the five `>>> EDIT`
  values (workspace root, trusted host, hive ref, dsh version, kit path) are
  the only edits; workspace root/host/dsh-version/reach svcwatch's children
  through the service `env` — no other placeholders. `cwd` stays `.` because
  svcwatch chdirs literally (no env expansion); the command `cd`s to
  `DSH_WORKSPACE_ROOT` itself.
- **Model provider + credentials** (the step people miss): dsh needs a model
  route. For the Berget setup these plugins were gated with:
  `~/.dsh/berget-credentials.json` (login/token file, rotated in place by
  `dsh-berget-refresh`), a hand-declared `llm-pi-ai.providers.berget` models
  block in `~/.dsh/settings.yaml` — refresh it with
  `node dsh-hive/scripts/berget-models-sync.mjs` from a checkout — and
  `BERGET_API_KEY` UNSET in the service environment (a set var shadows the
  credential ref). Any other OpenAI-compatible provider works the same way
  via a settings.yaml route; only the refresh plugin and the usage panel
  (`dsh-berget-usage`, the web sidebar panel showing rolling seat budgets,
  per-model caps, subscription period and API credits) are Berget-specific.
  **Bonus:** if the machine already has a Berget Code login (opencode's
  `auth login` — `~/.local/share/opencode/auth.json`, key `"berget"`), the
  update script seeds `~/.dsh/berget-credentials.json` from it on first run
  (copy only — the refresh endpoint rotates tokens, so the script never
  calls it; the plugin takes over from there). Never overwrites an existing
  state file; source path overridable with `BERGET_AUTH_SOURCE`; debug with
  `dsh-hive-update.sh --berget-only`.
- **Catalog refresh:** the refresh plugin runs the fetched catalog sync once
  per day. Metadata refreshes do not generate completion tokens; reasoning
  probes run only until each model has a conclusive result. Quota limits,
  timeouts, and server errors remain pending and retry on the next daily run;
  completed per-model probe state is kept in
  `~/.dsh/berget-reasoning-probes.json`.
- **HIVE state survives nothing by accident**: the plugins create their
  state dirs on demand (`.opencode/dreams|hivemind|…` in the workspace,
  `mkdir -p` on first write), so a fresh machine starts empty. To carry
  history over, copy those dirs from an existing workspace BEFORE first
  boot.
- **Dreamcatcher preset (OPTIONAL — only for standalone named-agent use):**
  `hive_dispatch(capability: "builtin/dreamcatcher")` is fully self-contained —
  the dispatch composes the full Recall/Audit persona from the
  `@hive/dsh-agents` package and enforces read-only via the request
  `toolFilter` (I-070); no preset install and no orchestrator-side method
  spec are needed for it. Copy `node_modules/@hive/dsh-agents/presets/dreamcatcher/`
  into `~/.dsh/.agent-presets/dreamcatcher/` ONLY if you also want to spawn
  dreamcatcher as a named dsh agent (a persona session outside the HIVE
  dispatcher).
- **Capability names:** `dreamcatcher` is reserved for the built-in
  dream-archive agent — `/spawn` refuses to manifest it. hive_dispatch
  addresses are namespaced: `capability/<name>` for workspace workers,
  `builtin/<id>` for plugin-owned agents (currently only `builtin/dreamcatcher`),
  bare `<name>` as compat for `capability/<name>` — a bare built-in name
  refuses with the canonical form, so the two namespaces never collide.
- **Dispatch shapes:** `resident` (default — background child, report arrives
  as a message, `send_message` steers, cold-resumes across restarts) and
  `one-shot` (synchronous consult — the finished output returns inline as the
  tool result; no resident session). Dispatches always start a NEW instance —
  continuing existing work is `send_message` to the child's durable id
  (`list_agents` lists live instances). The per-builtin rule lives in the
  plugin: dreamcatcher Recall may run one-shot (short, read-only, inline
  dossier); everything else (incl. Audit) stays resident.
- **Web client:** `dsh-hive-update.sh` configures the profile with
  `"@deepseek-ai/dsh-web-app"` and repairs earlier service profiles that used
  `"@deepseek-ai/dsh-headless"`.
- The `@deepseek-ai/*` versions the plugins were built and live-gated
  against: `0.2.0-rc.2` (earlier gates: `0.1.7-rc.2`, `0.1.7-alpha.2`,
  `0.1.6-alpha.2`, `0.1.6-alpha.1`, `0.1.2-rc.1`), cordis `^4.0.1`. `dsh-hive-update.sh` defaults its
  `DSH_VERSION` pin to `0.2.0-rc.2` — the service TOML's `env` remains the
  single version source when present.

## Run it as a service (the other machine)

`dsh-hive-web.toml` (and the optional `dsh-hive-relay.toml`) are svcwatch
service templates: copy them into the target machine's
`<workspace-root>/.opencode/services/` and fill in the `env` line. The
watcher hot-reloads them; the HIVE stack then survives reboots and container
recreations exactly like `dsh-web` + `dsh-relay` do on the dev machine. The
relay is optional — only for exposing dsh beyond the machine (dsh refuses
`--host 0.0.0.0` by design).

The relay template publishes the **boot-URL convenience**: `/_/boot-url`
serves the current boot's `?token=` URL rewritten to your `DSH_ORIGIN`, so a
new tailnet browser logs in with one click. It also replaced the earlier
socat-only example of the same name — same service name, so overwriting the
old `dsh-hive-relay.toml` hot-swaps it (only relay connections drop). The
relay is **not a profile plugin**: its `pre_start` fetches `relay.js` from
this repo (same rail as the kit bootstrap; see
`../dsh-hive/packages/dsh-hive-relay/`). Pin `DSH_HIVE_REF` the same way you
pin the web service's ref.

**The TOML is the only locally maintained artifact.** Its `pre_start` is a
short fetcher: on every (re)start it syncs the text kit
(`dsh-hive-update.sh`, `.pnpmfile.cjs`, both cordis ymls) from this repo at
the pinned `DSH_HIVE_REF` into `~/.dsh/hive-kit` (repo is public;
raw.githubusercontent, TLS), then execs the freshly fetched script. The
updater fetches any missing committed cohort tarballs from that same ref before
installing. This lets an older locally maintained TOML self-heal when a cohort
release adds a package. So the kit itself is always-current too — hand-copying
`dsh-hive-dist/` is only needed for the offline tarball flow (Way B).
Consequences, verified from a cold fake-HOME:

- cold bootstrap: kit fetch + profile scaffold + cohort from the public
  GitHub transport in ~25s, then `--dump-config` exit 0 / 7 rows
- offline with a cached kit → boots on the cached copy (stale-but-up)
- offline with nothing fetched yet → pre_start fails, start backs off until
  egress works
- `DSH_HIVE_REF=main` runs the repo's latest on every restart — the intent;
  pin a tag/SHA (or set `DSH_HIVE_RAW` for forks) to freeze

Future road (when wanted): the TOML itself can move into the repo the same
way — the pre_start chain is already built so the TOML is the only moving
part.

## Stay up to date (pre_start)

`dsh-hive-web.toml` declares a `pre_start` that runs on every (re)start of
the service: first it syncs the kit from the repo (see above), then
`dsh-hive-update.sh` re-runs the one-command `dsh plugin add` for the cohort
against the configured `DSH_HIVE_REF` (`env` in the TOML; default `main`).
So:

- svcwatch boot, crash-restart, or def-change ⇒ plugins re-resolve first,
  and the fresh dsh web boots on what it just updated.
- `svcwatchctl restart dsh-hive-web` is the manual "pull now".
- The dsh version pin lives ONCE, in the service's `env`
  (`DSH_VERSION`): `pre_start` inherits it from svcwatch, the main command
  expands `${DSH_VERSION:?...}` from it (bash fails loudly if the line is
  removed) — bump in one place, both sides follow.
- First run also bootstraps the profile scaffold from the kit dir next to
  the script. The Cordis files remain user-owned after that first write; the
  managed `.pnpmfile.cjs` is refreshed on every run because it encodes the
  cohort's private dependency graph and tarball names.
- Offline with a complete board-capable install ⇒ keeps it and boots anyway
  (stale-but-up beats down). An incomplete install, including a pre-board
  cohort, aborts and backs off until it succeeds rather than silently serving
  a boardless profile.
- Requires a svcwatch with `pre_start` support (this plugin version); a
  running old watcher must be restarted once (or the container recreated).
  `svcwatch pre_start` also fixed a latent marker bug: ctl-stop of a
  first-boot service could resurrect it; stops now always stay down.

## Verification already done

- `pnpm -r typecheck` / `build` / `test`: all green (35/35 incl. service harnesses)
- Tarball flow (Way B): install OK (pnpm hook and npm overrides), all 7
  entries import cleanly (incl. the `agents` SKILL.md asset read at module
  load), `dsh --dump-config` exit 0 with all 7 rows
- Git flow (Way A): all 7 installed with one `dsh plugin add` from
  git-hosted specs; each package self-built via `prepare` in pnpm's
  bun-based prepare runner (incl. tools' sibling-build step and the
  `workspaces`-field + `norewrite` fixes it required); `--dump-config`
  exit 0 with all 7 rows
- Update path: `dsh-hive-update.sh` exercised cold (bootstrap + install,
  15s), idempotent re-run, offline-tolerant (bogus ref + existing install ⇒
  warn + exit 0) and fail-closed (bogus ref + fresh profile ⇒ exit 1)
- svcwatch `pre_start`: 18-check behavioral driver over the real classes
  (success gates main, failure + backoff, timeout SIGKILL + retry,
  stop-during-pre resolves down, ctl-stop stays down, restart comes back)
