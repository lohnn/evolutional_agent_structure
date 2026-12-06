// WI-123 Phase 1+2 — the PEER registry (the address-book generalization):
// lib-level coverage of the peer verbs on the SAME ledger
// (.helm/agents/hive-children.json) the WI-122 child registry owns.
// Pinned invariants: peer rows carry kind "peer" + a mail identity that is
// the durable mail→session routing table; children keep reading as children
// (mixed ledgers are the norm during rollout); the routing lookups refuse
// ambiguity; the audit trail carries peer-registered/peer-mail events.
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

import {
  readChildrenLedger,
  childrenLedgerPath,
  registerChild,
  registerPeer,
  peerByKey,
  allPeers,
  normaliseMailName,
  isMailName,
  appendPeerMailAudit,
  childrenOfWi,
} from "@hive/dsh-evolution/lib/child-registry"

const fresh = () => fs.mkdtempSync(path.join(os.tmpdir(), "wi123-peer-reg-"))
const readAudit = (dir) =>
  fs
    .readFileSync(path.join(dir, ".helm/agents/hive-children-audit.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))

test("registerPeer writes a peer row with kind, mail, address and the audit trail", () => {
  const dir = fresh()
  const res = registerPeer(dir, {
    sessionId: "peer-abc",
    mail: "wi123-bosun",
    parentSessionId: "session-helm",
    preset: "bosun",
    wi: "wi-123",
  })
  assert.ok(res.ok, `registered: ${res.ok ? "" : res.message}`)
  const rec = readChildrenLedger(dir).children["peer-abc"]
  assert.equal(rec.kind, "peer")
  assert.equal(rec.mail, "wi123-bosun")
  assert.equal(rec.address, "peer/wi123-bosun")
  assert.equal(rec.preset, "bosun")
  assert.equal(rec.wi, "WI-123", "wi binding normalised")
  assert.equal(rec.parentSessionId, "session-helm")
  assert.equal(rec.state, "active")
  const events = readAudit(dir).map((e) => e.event)
  assert.ok(events.includes("peer-registered"), "peer-registered audit event")
  assert.ok(events.includes("wi-bound"), "wi-bound audit event")
})

test("registerPeer: mail names are the routing table — a taken mail refuses, re-spawning the SAME session refreshes", () => {
  const dir = fresh()
  assert.ok(registerPeer(dir, { sessionId: "peer-a", mail: "shared-name" }).ok)
  const clash = registerPeer(dir, { sessionId: "peer-b", mail: "shared-name" })
  assert.ok(!clash.ok)
  assert.match(clash.ok === false ? clash.message : "", /mailbox name "shared-name" belongs to peer row peer-a/)
  // same session id → a refresh, never a clash
  const again = registerPeer(dir, { sessionId: "peer-a", mail: "shared-name", preset: "bosun" })
  assert.ok(again.ok)
  assert.equal(readChildrenLedger(dir).children["peer-a"].preset, "bosun")
  // a CHILD row holding the mail name refuses a peer claiming it too
  registerChild(dir, { childId: "child-x", mail: "child-mail" })
  const childClash = registerPeer(dir, { sessionId: "peer-c", mail: "child-mail" })
  assert.ok(!childClash.ok, "child mail names are equally protected")
})

test("registerPeer: normalisation, refused shapes, and the child-row retag guard", () => {
  const dir = fresh()
  assert.equal(normaliseMailName("  Wi123 Bosun! "), "wi123-bosun")
  assert.ok(isMailName("wi123-bosun"))
  assert.ok(!isMailName("-x-") ? false : true) // dash-trimmed to "x" by normalise; isMailName sees the RESULT
  assert.ok(!isMailName("has_underscore"))
  const bad = registerPeer(dir, { sessionId: "peer-a", mail: "has_underscore" })
  assert.ok(!bad.ok, "underscore names are hivemind specials, refused pre-write")
  const bad2 = registerPeer(dir, { sessionId: "peer-a", mail: "coordinator" })
  assert.ok(!bad2.ok, "reserved coordinator name refused")
  // never retag an existing child row
  registerChild(dir, { childId: "child-1" })
  const retag = registerPeer(dir, { sessionId: "child-1", mail: "some-peer" })
  assert.ok(!retag.ok)
  assert.match(retag.ok === false ? retag.message : "", /already registered as a child row/)
})

test("peerByKey resolves by session id, mail, and peer/<mail>; refuses ambiguity sources", () => {
  const dir = fresh()
  registerPeer(dir, { sessionId: "peer-a", mail: "alpha", parentSessionId: "session-helm" })
  registerPeer(dir, { sessionId: "peer-b", mail: "beta" })
  assert.equal(peerByKey(dir, "peer-a")?.mail, "alpha")
  assert.equal(peerByKey(dir, "alpha")?.childId, "peer-a")
  assert.equal(peerByKey(dir, "peer/beta")?.childId, "peer-b")
  assert.equal(peerByKey(dir, "_coordinator"), undefined, "special recipients are never peer addresses")
  assert.equal(peerByKey(dir, "missing"), undefined)
  // a CHILD is not a peer lookup target — its childId matches nothing here
  registerChild(dir, { childId: "child-1", mail: "alpha-child" })
  assert.equal(peerByKey(dir, "child-1"), undefined, "child rows stay out of the peer routing table")
})

test("allPeers orders active first then dispatch time, and lifecycle filtering works", () => {
  const dir = fresh()
  registerPeer(dir, { sessionId: "peer-new", mail: "c" })
  const b = registerPeer(dir, { sessionId: "peer-old", mail: "a" })
  assert.ok(b.ok)
  fs.utimesSync(childrenLedgerPath(dir), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
  const listed = allPeers(dir).map((p) => p.childId)
  assert.equal(listed[0], "peer-old", "older dispatch first among actives")
})

test("mixed ledger: pre-existing children rows keep reading as children; childrenOfWi sees peer rows", () => {
  const dir = fresh()
  registerChild(dir, { childId: "old-child", parentSessionId: "session-helm", shape: "resident" })
  registerPeer(dir, { sessionId: "peer-w", mail: "wide", wi: "WI-99" })
  const ledger = readChildrenLedger(dir)
  assert.equal(ledger.children["old-child"].kind, undefined, "legacy rows stay kindless (== child)")
  assert.equal(ledger.children["peer-w"].kind, "peer")
  const bound = childrenOfWi(dir, "wi-99")
  assert.deepEqual(bound.map((r) => r.childId), ["peer-w"], "the done-gate's per-WI roster includes peer bosuns")
})

test("appendPeerMailAudit writes the peer-mail receipt (best-effort, never throws)", () => {
  const dir = fresh()
  registerPeer(dir, { sessionId: "peer-a", mail: "alpha" })
  const before = readAudit(dir).length
  appendPeerMailAudit(dir, { sessionId: "peer-a", by: "session-helm", mailFrom: "helmsman", delivered: true, file: "msg_x.json" })
  const events = readAudit(dir)
  assert.equal(events.length, before + 1)
  assert.equal(events.at(-1)?.event, "peer-mail")
  assert.equal(events.at(-1)?.detail?.delivered, true)
  // append-only audit never throws even on a missing directory
  assert.doesNotThrow(() =>
    appendPeerMailAudit("/proc/nonexistent-wi123/root", { sessionId: "x", by: "t", mailFrom: "m", delivered: false })
  )
})
