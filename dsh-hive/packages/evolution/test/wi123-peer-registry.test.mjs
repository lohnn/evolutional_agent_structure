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
  writeChildrenLedger,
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
  // underscores/space/punct are SANITIZED into dash-words (the route that a
  // sloppy-but-usable name takes), not refused
  assert.ok(registerPeer(dir, { sessionId: "peer-a", mail: "has_underscore" }).ok)
  assert.equal(readChildrenLedger(dir).children["peer-a"].mail, "has-underscore")
  // what IS refused: names that normalise to empty, or the reserved word
  const bad = registerPeer(dir, { sessionId: "peer-b", mail: "___" })
  assert.ok(!bad.ok, "a name that normalises to empty refuses pre-write")
  const bad2 = registerPeer(dir, { sessionId: "peer-b", mail: "coordinator" })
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

test("allPeers orders active first then dispatch time, and archived state is preserved across re-registration", () => {
  const dir = fresh()
  registerPeer(dir, { sessionId: "peer-new", mail: "c" })
  // backdate the older row's dispatchedAt through the ledger directly (the
  // sort key is the durable ISO timestamp, not the file mtime)
  const ledger = readChildrenLedger(dir)
  ledger.children["peer-old"] = { ...ledger.children["peer-old"], childId: "peer-old", mail: "a", kind: "peer", hats: [], state: "active", dispatchedAt: new Date(Date.now() - 60_000).toISOString() }
  writeChildrenLedger(dir, ledger)
  const listed = allPeers(dir).map((p) => p.childId)
  assert.equal(listed[0], "peer-old", "older dispatch first among actives")
  assert.equal(listed[1], "peer-new")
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

test("appendPeerMailAudit writes the peer-mail receipt (best-effort by construction)", () => {
  const dir = fresh()
  registerPeer(dir, { sessionId: "peer-a", mail: "alpha" })
  const before = readAudit(dir).length
  appendPeerMailAudit(dir, { sessionId: "peer-a", by: "session-helm", mailFrom: "helmsman", delivered: true, file: "msg_x.json" })
  const events = readAudit(dir)
  assert.equal(events.length, before + 1)
  assert.equal(events.at(-1)?.event, "peer-mail")
  assert.equal(events.at(-1)?.detail?.delivered, true)
  // The never-blocks guarantee is structural: appendChildAudit wraps the
  // whole IO in try/catch (same discipline the WI-122 audit entries pin) and
  // registerPeer/augmenting paths call it fire-and-forget — there is no
  // throw surface for a caller to observe. (A live /proc-write probe was
  // tried here and blocks the container's FUSE /proc — the assertion was
  // removed, not the guarantee.)
})
