// WI-122 — the handover checklist (read-only, artifact-composed) and the
// advisory text the board close path appends. Scene: two children bound to
// one WI wear the same hat; one completes + writes the hat delta + residues +
// archives; the other is mid-flight on a stale ingested revision.
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import {
  registerChild,
  donHat,
  archiveChild,
  writeHat,
  readHat,
  handoverChecklist,
  formatHandoverAdvisory,
  hasDreamResidue,
} from "@hive/dsh-evolution"

function tmpWorkspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "wi122-handover-"))
}

function seedScene(dir) {
  // The shared hat, authored at first engagement.
  writeHat(dir, "jarvis", {
    expectedRevision: 0,
    title: "jarvis — smart-home brain",
    body: "# jarvis\n\n- never automate off light.garderob\n",
    writer: "bosun-A",
    note: "first engagement",
  })
  // Bosun A: dispatch outfit, donned mid-task (its mailbox id known).
  registerChild(dir, { childId: "session-A", parentSessionId: "helmsman", wi: "WI-122", shape: "resident" })
  donHat(dir, { childId: "session-A", hat: "jarvis", revAtDon: 1, via: "self", mail: "mail-A" })
  // Bosun B: the same hat, also at rev 1.
  registerChild(dir, { childId: "session-B", parentSessionId: "helmsman", wi: "WI-122", shape: "resident" })
  donHat(dir, { childId: "session-B", hat: "jarvis", revAtDon: 1, via: "self", mail: "mail-B" })
}

test("handover: the stale-wearer is named with the exact re-base instruction; the closer shows clean", () => {
  const dir = tmpWorkspace()
  seedScene(dir)
  // A residue journal for B only.
  const raw = path.join(dir, ".helm/dreams/raw")
  fs.mkdirSync(raw, { recursive: true })
  fs.writeFileSync(path.join(raw, "jarvis-ops.session-B.md"), "learnings\n", "utf8")

  // Mid-flight: A is stale on nothing yet (hat still at A's ingested revision)
  // — the checklist must not manufacture an opening before any drift exists.
  let check = handoverChecklist(dir, "WI-122")
  assert.ok(!check.lines.some((l) => /hat jarvis moved to rev/.test(l)), `no drift line before B writes: ${JSON.stringify(check.lines)}`)
  // B completes: writes the handover delta (CAS 1→2) and archives.
  const fresh = readHat(dir, "jarvis")
  const w = writeHat(dir, "jarvis", {
    expectedRevision: fresh.revision,
    body: `${fresh.body}\n- mqtt broker moved (2026-12-05)\n`,
    writer: "mail-B",
    note: "handover delta: mqtt",
  })
  assert.equal(w.ok, true)
  assert.equal(archiveChild(dir, { childId: "session-B", by: "helmsman", reason: "cut done" }).ok, true)

  check = handoverChecklist(dir, "WI-122")
  // B: its delta IS the latest write → clean; residue present → clean.
  assert.ok(
    check.lines.some((l) => /this child's delta is the latest write/.test(l) && /session-/.test(l)),
    `B's write must read clean: ${JSON.stringify(check.lines)}`,
  )
  assert.ok(check.lines.some((l) => /residue journal present/.test(l)), "residue found for B")
  // A: hat moved after its ingested rev → OPEN with the exact remediation.
  const openLine = check.lines.find((l) => /hat jarvis moved to rev 2/.test(l))
  assert.ok(openLine, `A's stale line missing: ${JSON.stringify(check.lines)}`)
  assert.match(openLine, /session-A|session-A/.source ? /re-read/ : /re-read/, "the line says re-read")
  assert.match(openLine, /merge the delta/, "the line says merge")
  assert.match(openLine, /rev 1/, "the line names the ingested revision")
  assert.ok(check.open >= 1, `open items counted (${check.open})`)

  const advisory = formatHandoverAdvisory(check)
  assert.match(advisory, /OPEN item/, "the advisory names the open-item count")
  assert.match(advisory, /advisory only/, "the advisory says it did not block anything")
  assert.match(advisory, /reviewer ack/, "the reviewer-ack surface is recorded")
})

test("handover: after the stale wearer re-reads+merges, the checklist closes", () => {
  const dir = tmpWorkspace()
  seedScene(dir)
  // B completes.
  const fresh = readHat(dir, "jarvis")
  writeHat(dir, "jarvis", { expectedRevision: fresh.revision, body: `${fresh.body}\n- delta B\n`, writer: "mail-B" })
  archiveChild(dir, { childId: "session-B", by: "helmsman" })
  // A re-reads + merges (the notice's instruction); BOTH children's residue
  // journals exist (B wrote its learning when it completed, A now).
  const current = readHat(dir, "jarvis")
  writeHat(dir, "jarvis", { expectedRevision: current.revision, body: `${current.body}\n- delta A\n`, writer: "mail-A" })
  const raw = path.join(dir, ".helm/dreams/raw")
  fs.mkdirSync(raw, { recursive: true })
  fs.writeFileSync(path.join(raw, "jarvis-ops.session-A.md"), "learnings\n", "utf8")
  fs.writeFileSync(path.join(raw, "jarvis-ops.session-B.md"), "learnings B\n", "utf8")
  archiveChild(dir, { childId: "session-A", by: "helmsman" })
  const check = handoverChecklist(dir, "WI-122")
  assert.equal(check.open, 0, `all clean after both merged: ${JSON.stringify(check.lines)}`)
  assert.ok(check.lines.some((l) => /residue journal present/.test(l) && l.includes("session-A")))
  const advisory = formatHandoverAdvisory(check)
  assert.match(advisory, /no open items/, "the clean advisory reports zero")
})

test("handover: no residue journal on an archived child is an open item; active children are noted, not penalised", () => {
  const dir = tmpWorkspace()
  writeHat(dir, "solo", { expectedRevision: 0, title: "solo", body: "b", writer: "w" })
  registerChild(dir, { childId: "child-active", parentSessionId: "p", wi: "WI-050" })
  donHat(dir, { childId: "child-active", hat: "solo", revAtDon: 1, via: "dispatch" })
  const check = handoverChecklist(dir, "WI-050")
  assert.ok(check.lines.some((l) => /no residue yet \(still active — expected if the work continues\)/.test(l)), JSON.stringify(check.lines))
  // The dispatch-donned hat at the same revision reads clean (unchanged since ingest).
  assert.ok(check.lines.some((l) => /unchanged since this child ingested it/.test(l)))
  // Archive it without any residue → the missing journal becomes an open item.
  archiveChild(dir, { childId: "child-active", by: "p" })
  const after = handoverChecklist(dir, "WI-050")
  assert.ok(after.lines.some((l) => /no dream-residue journal found/.test(l)))
  assert.ok(after.open >= 1)
})

test("handover: a WI with no registry rows says so and stays advisory (no false openings)", () => {
  const dir = tmpWorkspace()
  const check = handoverChecklist(dir, "WI-999")
  assert.equal(check.open, 0)
  assert.ok(check.lines[0].includes("no child-registry records bound"))
  assert.equal(hasDreamResidue(dir, "anyone"), false, "a missing journal dir reads false, not a throw")
})

test("handover: dispatch without wi:/hat: is explicitly the manual-review path", () => {
  const dir = tmpWorkspace()
  registerChild(dir, { childId: "plain-kid", parentSessionId: "p" })
  const check = handoverChecklist(dir, "WI-011")
  assert.equal(check.open, 0)
  assert.match(check.lines[0], /no child-registry records bound/)
  assert.match(check.lines[1], /Handover review is manual/)
})
