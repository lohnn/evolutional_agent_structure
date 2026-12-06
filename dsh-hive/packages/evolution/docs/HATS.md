---
description: WI-122 (bosun lifecycle) — the hat contract: shared role dossiers with CAS revision control, worn-set tracking, wearer notification, and where they live.
---

# The hat contract

A **role is a hat, not a session**: a hat is one markdown dossier per domain —
domain knowledge, house rules, gotchas, pointers to deeper artifacts — that a
worker puts on by reading it. Bosuns are 1:1 with tasks: spawn on task start,
archive when the task's part is done; continuity across engagements is
read-the-hat, never a long-lived context.

This doc is the storage + tooling contract implemented by
`src/lib/hats.ts` (the store), `src/lib/child-registry.ts` (who wears what,
lifecycle) and `src/lib/handover.ts` (the close advisory).

## Where hats live

```
<workspace>/.helm/hats/<hat-id>.md
```

`.helm/hats/` sits next to the other HIVE state roots (`.helm/board/`,
`.helm/agents/`, `.helm/dreams/`, `.helm/hivemind/`): hats are runtime HIVE
state — shared across sessions, written through tools, never hand-edited
without bumping `revision:` yourself. The workspace is not a git repo and
hats are intentionally not one either: the revision metadata below is the
versioning, curated by the tool.

`<hat-id>` is a lowercase `[a-z0-9-]` slug, 1–64 chars (`jarvis`, `flutter`).
The tools normalise case and forgive a `.md` suffix.

## File format

```
---
hat: jarvis
title: jarvis — Raspberry Pi smart-home brain (Home Assistant)
revision: 2
updated: 2026-12-04T23:57:36.369Z
writers:
  - bosun (night build): seed hat: ...
  - bosun (night build): wearer-protocol step 5 reworded: ...
---

<prose body — writer-owned>
```

**The store owns the metadata block; writers own only the body.**
`helm_hat_write` takes the complete new body (a leading `---` block in the
submitted text is stripped) and re-renders frontmatter fresh, so CAS can
never desynchronise from the text. A hand edit of the file does not bump the
revision — the store cannot detect it — so hand edits must bump `revision:`
themselves, and a file whose metadata block is missing/malformed can only be
re-based with `expectedRevision: 0` (the store refuses to certify a revision
it never saw).

`revision` is a monotonic integer starting at 1; **revision 0 means "the hat
does not exist yet"**. `writers:` keeps the last 8 stamps, newest last.

## The concurrency contract (CAS)

Every read returns the revision alongside the text (`helm_hat_read` prints
`revision:` and the exact `expectedRevision:` to write against). Every write
declares `expectedRevision` — the revision the write is based on:

- `expectedRevision` === store revision → the write lands, revision +1.
- mismatch → **refused, nothing written**, and the refusal names the current
  revision. The writer re-reads, merges its delta against the fresh text,
  and retries against that revision. No blind last-writer-wins, ever.
- `expectedRevision: 0` on an existing hat is refused as a duplicate create;
  on a missing hat it authors revision 1 (a `title` is required for create).

An empty body, a body over 128 KiB, and refused writes never leave a file.
Two writers serialise through the read-modify-write; the loser's stale base
is rejected, never merged. Both acceptance scenes (the two-writer lost-update
test and the new-hat-mid-flight discovery test) run in
`test/wi-122-hat-store.test.mjs` and at the real seam in
`test/service-harness.mjs` (`wi122.*` checks).

## Wearing: the worn set rides the child registry

`.helm/agents/hive-children.json` (mirrors the awaken ledger's conventions)
tracks per dispatched child: the bound work item (`wi`), the mailbox identity
(`mail`, stamped by the first in-child call), and the worn-hat set as it
grows:

```json
"hats": [ { "hat": "jarvis", "revAtDon": 2, "at": "...", "via": "self" } ]
```

- **Dispatch-time** (`helm_crew_dispatch hat:"jarvis, flutter"`): the initial
  outfit — validated in preflight (a missing hat id refuses the whole
  dispatch before anything starts, like a bad preset does), stamped into the
  registry and the durable label, and pointed to in the child's brief.
  Dispatch-time hats are the initial outfit, never a ceiling.
- **Mid-task self-serve** (`helm_hat_don` from inside the child): records the
  worn set and the ingress revision; no respawn, same session. Donning again
  after a change notice refreshes `revAtDon` (the "ingested up to" marker)
  without reordering the set.
- **Steered** (`helm_hat_don hat:… child:<sessionId>`): a coordinator hands a
  newly-authored hat to a running child. Only the dispatching session may.
- `via` records which of the three it was; every don is audit-logged to
  `.helm/agents/hive-children-audit.jsonl` (append-only, like the comms
  retirement trail).

## Wearer notification

A successful CAS write computes the active wearers from the registry (never
the writer itself; archived bosuns get no notice) and queues each a hivemind
mailbox notice: hat x moved rev 3→5; re-read before relying on it and before
your handover write (the notice includes the fresh `expectedRevision`). The
mailbox is file-first and cross-restart, so the notice survives even when the
wearer is idle. A composition without the hivemind service degrades the
notice (reported in the write result) without failing the completed write.

Live nudge (steering the running child so it reads the notice immediately)
is deliberately not in this contract yet — it needs a parent→child adjacency
handle the registry does not carry; the notice plus the child's natural next
turn is the baseline (logged as follow-up).

## Handover: done means three things

The close path (`/board-close` in `@hive/dsh-evolution`) appends a read-only
**handover advisory** composed from artifacts only — never transcripts:
for every child bound to the item and every hat it wore

- ✓ its own delta is the latest hat write, or the hat is unchanged since it
  ingested it;
- ⚠ the hat moved past its ingested revision — the line names the last
  writer, both revisions, and the re-read + merge remediation;
- ✓/⚠ the dream-residue journal (`.helm/dreams/raw/*.session-<id>.md`)
  exists — missing residue on an archived child is an open item;
- children still active are listed as roster hygiene (archive them —
  `helm_crew_archive`), not as a gate.

Advisory with log: the transition is never blocked; the close reason line is
the recorded reviewer ack.

## Tool surface

P5 naming (2026-12-06): the `helm_*` spelling is the CANONICAL name; the
`hive_*` spelling is a live compat alias of the same tool until the P5 alias
retirement (frozen → one telemetry release counts actual tool-name usage →
legacy spelling drops).

| Legacy name (compat alias) | Canonical | Contract |
|---|---|---|
| `hive_hat_list` | `helm_hat_list` | live wardrobe — new hats authored mid-task appear immediately; discovery is never one-shot at spawn |
| `hive_hat_read` | `helm_hat_read` | full dossier + its revision (every read carries it) |
| `hive_hat_write` | `helm_hat_write` | CAS write (`expectedRevision` required; 0 creates); stores stamp metadata; notifies wearers |
| `hive_hat_don` | `helm_hat_don` | self-serve don (+ `child:` = coordinator hands a hat to a running child) |
| `hive_crew_archive` | `helm_crew_archive` | active → archived: roster state only; session stays resumable, WI + worn hats stay on the record |
| `hive_crew_restore` | `helm_crew_restore` | archived → active (task reopened) |

All six are in the dual-name census with their `helm_` twins on the same
definition (`HELM_TOOL_ALIASES`, pinned by `test/tool-gate-sync.test.mjs`).

## Known limits (decisions, not oversights)

- Live-poke of a notified child is not wired (see Wearer notification).
- The dream-close path (`helm_dream_complete` → board done) does not yet
  append the advisory: the checker lives in `@hive/dsh-evolution`, whose
  import direction the tools package cannot reverse — the dream flow already
  produces residue + reviewer-visible artifacts, so the gap is only the hat
  line (follow-up: hoist the checker to a lib both can import).
- Pre-registry children (dispatched before the registry existed) carry no
  binding; `helm_crew_children` marks them `untracked` and archive tools refuse
  them rather than guess.
