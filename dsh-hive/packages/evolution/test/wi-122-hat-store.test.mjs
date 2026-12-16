// WI-122 — the hat store (shared role dossiers with CAS revision control):
// 1. THE CONCURRENCY ACCEPTANCE TEST (spec "Done when"): two bosuns wear the
//    same hat, both read rev 1; one completes and writes (rev 2); the other's
//    handover write (based on rev 1) is REFUSED until it re-reads, merges its
//    delta against the fresh text, and writes against rev 2. No update is
//    lost in either direction.
// 2. Creation is expectedRevision 0 → revision 1; a second creator is refused.
// 3. Reads return the revision alongside the text; writes stamp writer/note.
// 4. A malformed metadata block can only be re-based (the store cannot
//    certify a revision it never saw).
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import {
  readHat,
  writeHat,
  listHats,
  normaliseHatId,
  isHatId,
  hatsDir,
} from "@hive/dsh-evolution"

function tmpWorkspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "wi122-hats-"))
}

test("hat store: CAS lost-update refusal — both writers' work survives after re-read + merge", () => {
  const dir = tmpWorkspace()
  // Bosun A authors the jarvis hat (first engagement). 0 = does not exist.
  const create = writeHat(dir, "jarvis", {
    expectedRevision: 0,
    title: "jarvis — smart-home brain",
    body: "# jarvis\n\n- never automate off light.garderob\n",
    writer: "bosun-A",
    note: "first engagement",
  })
  assert.equal(create.ok, true, `create refused: ${JSON.stringify(create)}`)
  assert.equal(create.revision, 1)

  // Both wearers read the SAME revision (the lost-update setup).
  const byA = readHat(dir, "jarvis")
  const byB = readHat(dir, "jarvis")
  assert.equal(byA.revision, 1)
  assert.equal(byB.revision, 1)

  // Bosun B finishes first: writes its handover delta against rev 1.
  const bWrite = writeHat(dir, "jarvis", {
    expectedRevision: 1,
    body: `${byB.body}\n- MQTT broker moved to ha-core addon (2026-12-05)\n`,
    writer: "bosun-B",
    note: "handover delta: mqtt",
  })
  assert.equal(bWrite.ok, true, `B's write refused: ${JSON.stringify(bWrite)}`)
  assert.equal(bWrite.revision, 2)

  // Bosun A's handover write is STILL based on rev 1 — refused, nothing written.
  const aStale = writeHat(dir, "jarvis", {
    expectedRevision: 1,
    body: `${byA.body}\n- sector alarm integration added\n`,
    writer: "bosun-A",
    note: "handover delta: alarm",
  })
  assert.equal(aStale.ok, false, "A's stale-base write must be refused")
  assert.equal(aStale.reason, "stale")
  assert.match(aStale.message, /revision 2/, "the refusal names the current revision to re-base on")
  // Refusal left the store exactly as B left it.
  assert.equal(readHat(dir, "jarvis").revision, 2)

  // The re-read-before-write contract: A re-reads, MERGES both deltas, writes
  // against the fresh revision.
  const fresh = readHat(dir, "jarvis")
  assert.match(fresh.body, /MQTT broker moved/, "B's delta is in the fresh text")
  const aMerged = writeHat(dir, "jarvis", {
    expectedRevision: fresh.revision,
    body: `${fresh.body}\n- sector alarm integration added\n`,
    writer: "bosun-A",
    note: "handover delta: alarm (merged against rev 2)",
  })
  assert.equal(aMerged.ok, true, `A's merged write refused: ${JSON.stringify(aMerged)}`)
  assert.equal(aMerged.revision, 3)

  // No update was lost in EITHER direction: both deltas are in the dossier.
  const merged = readHat(dir, "jarvis").body
  assert.match(merged, /light\.garderob/, "B's read base survives")
  assert.match(merged, /MQTT broker moved/, "B's delta survives")
  assert.match(merged, /sector alarm integration added/, "A's delta survives")
  const stamped = readHat(dir, "jarvis")
  assert.ok(stamped.writers.some((w) => w.startsWith("bosun-B:")), "B's writer stamp recorded")
  assert.ok(stamped.writers.some((w) => w.startsWith("bosun-A:")), "A's writer stamp recorded")
})

test("hat store: expectedRevision 0 creates; a second creator is refused; reads carry the revision", () => {
  const dir = tmpWorkspace()
  const first = writeHat(dir, "flutter", {
    expectedRevision: 0,
    title: "flutter — build discipline",
    body: "# flutter\n\n- branch the working SDK\n",
    writer: "bosun-C",
  })
  assert.equal(first.ok, true)
  assert.equal(first.revision, 1)
  const second = writeHat(dir, "flutter", {
    expectedRevision: 0,
    title: "flutter — a parallel discovery",
    body: "# flutter\n\n- duplicate flavor\n",
    writer: "boson-D",
  })
  assert.equal(second.ok, false)
  assert.equal(second.reason, "exists")
  const read = readHat(dir, "flutter")
  assert.equal(read.revision, 1)
  assert.equal(read.title, "flutter — build discipline", "the FIRST author's title wins (rejected later, created earlier)")
})

test("hat store: stale create against an existing hat names the wardrobe; missing hat refuses expectedRevision > 0", () => {
  const dir = tmpWorkspace()
  const missing = writeHat(dir, "podcasts", { expectedRevision: 3, body: "x", writer: "w" })
  assert.equal(missing.ok, false)
  assert.equal(missing.reason, "stale")
  assert.match(missing.message, /revision 0/, "the refusal teaches that 0 creates")
})

test("hat store: empty body refused; oversized body refused as a dossier-size cap", () => {
  const dir = tmpWorkspace()
  const empty = writeHat(dir, "empty", { expectedRevision: 0, title: "t", body: "   \n", writer: "w" })
  assert.equal(empty.ok, false)
  assert.equal(empty.reason, "bad-body")
  const huge = writeHat(dir, "huge", { expectedRevision: 0, title: "t", body: "x".repeat(129 * 1024), writer: "w" })
  assert.equal(huge.ok, false)
  assert.equal(huge.reason, "bad-body")
  assert.equal(fs.existsSync(path.join(hatsDir(dir), "huge.md")), false, "refused writes never leave a file")
})

test("hat store: malformed frontmatter can only be re-based (expectedRevision 0), never CAS'd", () => {
  const dir = tmpWorkspace()
  fs.mkdirSync(hatsDir(dir), { recursive: true })
  fs.writeFileSync(path.join(hatsDir(dir), "broken.md"), "no frontmatter at all, just text\n", "utf8")
  const casAttempt = writeHat(dir, "broken", { expectedRevision: 1, body: "x", writer: "w" })
  assert.equal(casAttempt.ok, false, "cannot certify a revision for hand-edited metadata")
  const rebase = writeHat(dir, "broken", { expectedRevision: 0, title: "recovered", body: "rebuilt body\n", writer: "w" })
  assert.equal(rebase.ok, true, "the re-base is the documented recovery path")
  assert.equal(rebase.revision, 1)
  assert.equal(readHat(dir, "broken").title, "recovered")
})

test("hat store: the self-serve list reflects hats authored mid-flight (discovery is not one-shot)", () => {
  const dir = tmpWorkspace()
  assert.deepEqual(listHats(dir), [], "empty wardrobe reads empty")
  writeHat(dir, "alpha", { expectedRevision: 0, title: "alpha", body: "a", writer: "w1" })
  assert.deepEqual(listHats(dir).map((h) => h.id), ["alpha"])
  // A different bosun authors a NEW hat while the first bosun is mid-task:
  writeHat(dir, "beta", { expectedRevision: 0, title: "beta", body: "b", writer: "w2" })
  const wardrobe = listHats(dir)
  assert.deepEqual(wardrobe.map((h) => h.id), ["alpha", "beta"], "the list always reflects the current wardrobe")
})

test("hat store: id normalisation and validation", () => {
  assert.equal(normaliseHatId("Jarvis.md"), "jarvis")
  assert.equal(normaliseHatId("  jarvis  "), "jarvis")
  assert.equal(isHatId("jarvis"), true)
  assert.equal(isHatId("Hat Chat"), false)
  assert.equal(isHatId("-nope"), false)
  assert.equal(isHatId("a".repeat(65)), false)
})

test("hat store: onWrite callback carries the CAS event (the notification seam)", () => {
  const dir = tmpWorkspace()
  const events = []
  const r1 = writeHat(dir, "alarm", {
    expectedRevision: 0,
    title: "alarm",
    body: "b1",
    writer: "writer-A",
    note: "n1",
    onWrite: (ev) => events.push(ev),
  })
  assert.equal(r1.ok, true)
  writeHat(dir, "alarm", { expectedRevision: 1, body: "b2", writer: "writer-B", onWrite: (ev) => events.push(ev) })
  writeHat(dir, "alarm", { expectedRevision: 1, body: "stale", writer: "writer-C", onWrite: (ev) => events.push(ev) })
  assert.equal(events.length, 2, "a REFUSED write notifies no one")
  assert.deepEqual(events[0], { hatId: "alarm", fromRev: 0, toRev: 1, writer: "writer-A", note: "n1" })
  assert.deepEqual(events[1], { hatId: "alarm", fromRev: 1, toRev: 2, writer: "writer-B", note: "" })
})
