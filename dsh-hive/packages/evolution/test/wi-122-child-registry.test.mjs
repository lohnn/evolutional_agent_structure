// WI-122 — the child registry: task/hat binding + the active→archived roster
// lifecycle ledger, and its audit trail.
// 1. Dispatch registration persists the binding (WI + hats + label) and
//    audits.
// 2. donHat extends the worn set as it grows (mid-task donning), captures the
//    wearer's mailbox identity, and refuses unknown children.
// 3. activeWearersOf is the notification subscription list: active wearers
//    only — an archived bosun gets no notice.
// 4. Archive/restore flips roster state ONLY: the record keeps its WI
//    linkage + worn hats + audit trail (resumability lives in the session
//    store and is untouched by definition).
import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import {
  readChildrenLedger,
  registerChild,
  donHat,
  archiveChild,
  restoreChild,
  appendChildAudit,
  activeWearersOf,
  childrenOfWi,
  normaliseWiId,
  childrenLedgerPath,
  childrenAuditPath,
} from "@hive/dsh-evolution"

function tmpWorkspace() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "wi122-children-"))
}

test("child registry: dispatch registration binds wi + hats and lands an audit line", () => {
  const dir = tmpWorkspace()
  registerChild(dir, {
    childId: "session-child-1",
    address: "capability/jarvis-ops",
    label: "capability/jarvis-ops · research · WI-122 · hats:jarvis",
    parentSessionId: "session-bosun",
    shape: "resident",
    wi: "wi-122", // case-forgiving input
  })
  const rec = readChildrenLedger(dir).children["session-child-1"]
  assert.ok(rec, "the ledger row exists")
  assert.equal(rec.wi, "WI-122", "the binding is normalised to the board grammar")
  assert.equal(rec.state, "active")
  const audit = fs.readFileSync(childrenAuditPath(dir), "utf8").trim().split("\n")
  const events = audit.map((l) => JSON.parse(l))
  assert.ok(events.some((e) => e.event === "registered" && e.childId === "session-child-1"))
  assert.ok(events.some((e) => e.event === "wi-bound" && e.detail.wi === "WI-122"))
})

test("child registry: dash-hat donning extends the worn set and captures the wearer's mailbox id", () => {
  const dir = tmpWorkspace()
  registerChild(dir, { childId: "session-child-2", parentSessionId: "session-bosun" })
  // First don (mid-task, self-served): mail stamped from inside the child.
  let r = donHat(dir, { childId: "session-child-2", hat: "jarvis", revAtDon: 1, via: "self", by: "session-child-2", mail: "mail-worker-A" })
  assert.equal(r.ok, true)
  // Second don (a second hat, handed by the coordinator): mail NOT overwritten.
  r = donHat(dir, { childId: "session-child-2", hat: "flutter", revAtDon: 3, via: "steered", by: "session-bosun" })
  assert.equal(r.ok, true)
  const rec = readChildrenLedger(dir).children["session-child-2"]
  assert.deepEqual(
    rec.hats.map((h) => `${h.hat}@${h.revAtDon}`),
    ["jarvis@1", "flutter@3"],
    "the worn set accumulates — handover checks every hat, dispatch-time ones included",
  )
  assert.equal(rec.mail, "mail-worker-A", "the first in-child don stamps the mailbox id")
  // Re-don refreshes the ingested revision (the membership check stays idempotent).
  r = donHat(dir, { childId: "session-child-2", hat: "jarvis", revAtDon: 2, via: "self" })
  assert.equal(r.ok, true)
  assert.deepEqual(readChildrenLedger(dir).children["session-child-2"].hats.map((h) => h.hat), ["jarvis", "flutter"])
  const jarvisEntry = readChildrenLedger(dir).children["session-child-2"].hats.find((h) => h.hat === "jarvis")
  assert.equal(jarvisEntry.revAtDon, 2)
})

test("child registry: unknown children cannot don or archive (dispatch metadata is the substrate)", () => {
  const dir = tmpWorkspace()
  const d = donHat(dir, { childId: "ghost", hat: "jarvis", revAtDon: 1, via: "self" })
  assert.equal(d.ok, false)
  assert.match(d.message, /no child-registry record/)
  const a = archiveChild(dir, { childId: "ghost", by: "someone" })
  assert.equal(a.ok, false)
  assert.equal(a.reason, "unknown-child")
})

test("child registry: activeWearersOf is the subscription list — archived bosuns get no notice", () => {
  const dir = tmpWorkspace()
  for (const [id, state] of [["w-kid-1", "active"], ["w-kid-2", "active"], ["w-kid-3", "archived"], ["w-kid-4", "active"]]) {
    registerChild(dir, { childId: id, parentSessionId: "p", wi: "WI-001" })
    donHat(dir, { childId: id, hat: "jarvis", revAtDon: 1, via: "self" })
    if (state === "archived") archiveChild(dir, { childId: id, by: "p" })
  }
  registerChild(dir, { childId: "w-kid-5", parentSessionId: "p" })
  donHat(dir, { childId: "w-kid-5", hat: "other-hat", revAtDon: 1, via: "self" })
  const wearers = activeWearersOf(dir, "jarvis")
  assert.deepEqual(wearers.map((w) => w.childId).sort(), ["w-kid-1", "w-kid-2", "w-kid-4"], "active wearers only")
  assert.ok(wearers.every((w) => w.wi === "WI-001" || w.wi === undefined), "the row carries the binding for the notice")
})

test("child registry: archive → roster-only lifecycle; restore keeps WI + worn hats; audit records both", () => {
  const dir = tmpWorkspace()
  registerChild(dir, { childId: "done-kid", parentSessionId: "session-bosun", wi: "WI-122" })
  donHat(dir, { childId: "done-kid", hat: "jarvis", revAtDon: 2, via: "self", mail: "mail-done" })
  const arch = archiveChild(dir, { childId: "done-kid", by: "session-bosun", reason: "task part done" })
  assert.equal(arch.ok, true)
  let rec = readChildrenLedger(dir).children["done-kid"]
  assert.equal(rec.state, "archived")
  assert.equal(rec.archivedBy, "session-bosun")
  assert.equal(rec.archiveReason, "task part done")
  assert.equal(rec.wi, "WI-122", "the WI linkage survives archiving")
  assert.equal(rec.hats.length, 1, "worn hats survive archiving (the handover checklist still reads them)")
  // Double archive refused; wrong-state restore refused.
  assert.equal(archiveChild(dir, { childId: "done-kid", by: "session-bosun" }).ok, false)
  const ret = restoreChild(dir, { childId: "done-kid", by: "session-bosun", reason: "reopened" })
  assert.equal(ret.ok, true)
  rec = readChildrenLedger(dir).children["done-kid"]
  assert.equal(rec.state, "active")
  assert.equal(rec.hats.length, 1)
  assert.equal(rec.wi, "WI-122")
  assert.equal(restoreChild(dir, { childId: "done-kid", by: "session-bosun" }).ok, false)
  const events = fs.readFileSync(childrenAuditPath(dir), "utf8").trim().split("\n").map((l) => JSON.parse(l))
  assert.ok(events.some((e) => e.event === "archived" && e.childId === "done-kid"))
  assert.ok(events.some((e) => e.event === "restored" && e.childId === "done-kid"))
})

test("child registry: childrenOfWi returns the bound children, active first", () => {
  const dir = tmpWorkspace()
  registerChild(dir, { childId: "old", parentSessionId: "p", wi: "WI-009" })
  archiveChild(dir, { childId: "old", by: "p" })
  registerChild(dir, { childId: "live", parentSessionId: "p", wi: "wi-9" }) // sloppy case input still binds to the same item
  const rows = childrenOfWi(dir, "WI-009")
  assert.deepEqual(rows.map((r) => r.childId), ["live", "old"], "active first, then archived")
})

test("child registry: a corrupt ledger degrades to empty (tolerant read, like the awaken ledger)", () => {
  const dir = tmpWorkspace()
  fs.mkdirSync(path.dirname(childrenLedgerPath(dir)), { recursive: true })
  fs.writeFileSync(childrenLedgerPath(dir), "{not json", "utf8")
  assert.deepEqual(Object.keys(readChildrenLedger(dir).children), [])
  appendChildAudit(dir, { event: "registered", childId: "x", by: "y", detail: {} })
  assert.doesNotThrow(() => readChildrenLedger(dir))
})

test("child registry: normaliseWiId mirrors the board grammar (case + zero padding)", () => {
  assert.equal(normaliseWiId("wi-122"), "WI-122")
  assert.equal(normaliseWiId("WI-7"), "WI-007")
  assert.equal(normaliseWiId("WI-007"), "WI-007")
  assert.equal(normaliseWiId("nope"), undefined)
  assert.equal(normaliseWiId(undefined), undefined)
})
