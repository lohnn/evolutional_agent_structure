// Event-catalog guard — every event this plugin LISTENS on must be a real
// published event in the dsh runtime's catalog for the pinned harness
// version. This is the regression guard for the `agent/session-start`
// incident: the energy tick was bound to an event name the dsh runtime does
// not publish, the tick sat dead live for days, and the suite stayed green
// because the tests emitted the phantom event name themselves.
//
// Technique: these sources are TypeScript and this repo's tests are plain
// `.mjs` that must NOT import TS — so the test reads the SOURCE TEXT as
// strings and extracts every `ctx.on("<name>"` / `this.ctx.on("<name"`
// binding with a regex. That is deliberately crude: it catches any listener
// binding regardless of the surrounding code shape.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "node:url"

const SRC_DIR = fileURLToPath(new URL("../src", import.meta.url))

// Events the plugin may LISTEN on. Allowlist discipline:
//
// (a) every name here must exist as a PUBLISHED event in the dsh runtime
//     catalog for the pinned harness version (0.1.7-alpha.2, re-derived
//     2026-09-22 per clause (c) against `@deepseek-ai/dsh-agent@0.1.7-alpha.2`
//     runtime-types.d.ts:227 (`agent/created`) and :240 (`agent/disposed`);
//     carried to 0.1.7-rc.2 in the rc.2 cohort bump — the dsh-agent lib/ is
//     byte-identical alpha.2→rc.2 (npm-mode audit), so the derivation holds;
//     see the peerDependencies pin in package.json for the corridor). `agent/created`
//     (serial: payload `{ agent, source, signal }`, fires once per agent
//     publication — startup, resume, clear, compact) is real there;
//     `agent/session-start` is NOT — binding to that invented name cost us a
//     silent live failure (hive-state.json's lastTick frozen for 5+ days
//     while usage was recorded).
// (b) `ctx.emit(...)` names are CUSTOM hive events (hive/capability-used,
//     hive/tick) — this plugin declares and emits them itself. They are not
//     runtime events and must NEVER be added to this allowlist.
// (c) when the harness pin bumps, re-derive the real event names from the
//     harness event catalog for the NEW pinned version (the dsh runtime's
//     Event.listEvents inspect catalog, or the Events interfaces in the
//     @deepseek-ai/dsh-* shipped .d.ts) — never trust this list across a
//     version boundary.
const LISTENED_EVENTS_ALLOWLIST = [
  "agent/created",
  "agent/disposed",
  // WI-123 Phase 2 — the peer-mail wake. NOT a dsh-runtime event: it is the
  // hivemind plugin's own published event (declared in the @hive/dsh-hivemind
  // Events augmentation — src/index.ts:69
  // `"hivemind/message"(msg: HiveMessage, filename: string): void` — and
  // emitted on the root context by its send path). Those two are the only
  // in-repo sites; the guard's rule still applies: bound names must point at
  // a REAL publisher, and the peer wake's publisher is re-derivable from the
  // hivemind package sources above.
  "hivemind/message",
  // Re-derived against the pinned corridor (0.2.2-rc.2) per clause (c):
  // `@deepseek-ai/dsh-agent-preset-registry` ships the event in its Events
  // augmentation (lib/types/types.d.ts: `'agent-preset/selected'(sessionId:
  // SessionId, agentPreset: string)`; the d.ts source declares
  // `@mode emit`) and publishes it from its session-event listener
  // (src/index.ts:76-77) on every COMMITTED preset selection, i.e. after
  // `session.append('agent-preset/selected', ...)` in select(). The
  // HELM role-presets reconciliation (§2.4) consumes that committed truth —
  // it cannot veto (session observers are contained after commit) and
  // recomposes the gate/holds instead.
  "agent-preset/selected",
]

// The lookbehind excludes longer identifiers ending in `ctx` (e.g.
// `agentCtx.on(...)`); the group accepts both `ctx.on(...)` and the service
// methods' `this.ctx.on(...)`.
const LISTENER_RE = /(?<![\w.$])(?:this\.)?ctx\.on\(\s*(["'])([^"']+)\1/g

// The CASTED-call form: a plugin-internal custom event is not in the runtime
// Events keyof map, so the listener binds through a type cast —
// `(ctx.on as unknown as FN)(<name>, ...)`. The contract still deserves
// extraction: the cast changes the CALL SYNTAX, not the contract.
const CASTED_LISTENER_RE = /(?<![\w.$])(?:this\.)?ctx\.on as unknown as [^\n]*?\)\(\s*(["'])([^"']+)\1/g

function collectListenedEvents() {
  const relFiles = [
    "index.ts",
    ...fs
      .readdirSync(path.join(SRC_DIR, "lib"))
      .filter((f) => f.endsWith(".ts"))
      .sort()
      .map((f) => path.join("lib", f)),
  ]
  const names = new Set()
  for (const rel of relFiles) {
    const text = fs.readFileSync(path.join(SRC_DIR, rel), "utf8")
    for (const m of text.matchAll(LISTENER_RE)) names.add(m[2])
    for (const m of text.matchAll(CASTED_LISTENER_RE)) names.add(m[2])
  }
  return { relFiles, names: [...names].sort() }
}

test("every ctx.on listener name is an allowlisted dsh runtime event", () => {
  const { relFiles, names } = collectListenedEvents()
  // Guard the guard: the extraction must have found at least one listener.
  // A regex that silently matched nothing (layout change, typo in the
  // pattern) would otherwise make this assertion vacuously green — the
  // exact failure mode this file exists to prevent.
  assert.ok(relFiles.includes("index.ts"), `src/index.ts must be scanned (scanned: ${relFiles.join(", ")})`)
  assert.ok(
    names.length >= 1,
    `no ctx.on listeners extracted from ${relFiles.join(", ")} — the extraction regex or source layout changed; fix the guard, do not delete it`
  )
  // Plugin-INTERNAL pairs (listener here ⇔ emitter in a sibling @hive
  // package) are exempt from the RUNTIME allowlist — but only because the
  // pair test below pins both sides; a name in PLUGIN_INTERNAL_EVENT_PAIRS
  // without a live emitter partner still fails this file.
  const unexpected = names.filter(
    (n) => !LISTENED_EVENTS_ALLOWLIST.includes(n) && !PLUGIN_INTERNAL_EVENT_PAIRS.has(n)
  )
  assert.deepEqual(
    unexpected,
    [],
    `listener(s) bound to non-allowlisted event name(s): ${unexpected.join(", ") || "(none)"}. ` +
      `Allowlist entries must exist as published events in the dsh runtime catalog for the pinned version; ` +
      `custom ctx.emit() hive/* names never belong there (see the allowlist comment).`
  )
})

// Plugin-internal event pairs: listener name → the @hive package that must
// emit it. These are NOT dsh runtime events (clause (b) of the allowlist
// comment) and never belong in LISTENED_EVENTS_ALLOWLIST; instead, BOTH sides
// of the contract are pinned by source scan here — the phantom-incident
// protection made structural: a listener without an emitter (or an emitter
// whose listener was removed) is a one-sided contract and fails this file.
const PLUGIN_INTERNAL_EVENT_PAIRS = new Map([["hive/dream-complete", "../../tools/src/index.ts"]])

test("plugin-internal event pairs are two-sided: every internal listener has a live emitter partner", () => {
  const { names } = collectListenedEvents()
  for (const [name, emitterRelPath] of PLUGIN_INTERNAL_EVENT_PAIRS) {
    assert.ok(
      names.includes(name),
      `pair contract drift: "${name}" is registered as a plugin-internal pair but no listener parsed from src — remove it from PLUGIN_INTERNAL_EVENT_PAIRS or restore the listener`
    )
    const emitterFile = path.resolve(SRC_DIR, emitterRelPath)
    assert.ok(fs.existsSync(emitterFile), `emitter partner file missing: ${emitterFile}`)
    const emitterSrc = fs.readFileSync(emitterFile, "utf8")
    // Both call forms: the plain `ctx.emit(<name>` and the casted
    // `(... as unknown as F).emit(\n  <name>` — same contract, either syntax.
    // Both call forms count: plain `ctx.emit(<name>` and the casted
    // `(... as unknown as F).emit(\n  <name>` — the contract is the same.
    const emitRe = /emit\(\s*(["'])hive\/dream-complete\1/
    assert.ok(
      emitRe.test(emitterSrc),
      `one-sided contract: evolution listens on "${name}" but ${emitterRelPath} never emit()s it — ` +
        `the auto-close (or whatever the pair drives) would sit dead live while the suite stays green, ` +
        `the exact agent/session-start incident class this file exists to prevent`
    )
  }
})

test("the allowlist itself carries only runtime events, never custom hive/* emissions", () => {
  for (const name of LISTENED_EVENTS_ALLOWLIST) {
    assert.ok(
      !name.startsWith("hive/"),
      `allowlist entry "${name}" is a custom hive event emitted via ctx.emit(), not a dsh runtime event — remove it`
    )
  }
})
