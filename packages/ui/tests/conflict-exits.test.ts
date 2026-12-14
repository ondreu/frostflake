import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyExit, bannerText, planExit, siblingPath, undoExit,
  type ConflictCause, type ExitHost,
} from "../src/conflict-exits.ts";

const BASE = "budget: 10\n";
const MINE = "budget: 12\n";
const THEIRS = "budget: 15\n";
const WORKING = "budget: 12\nTyped while the banner was up.\n";
const MERGED = "budget: 12\nFrom both devices.\n";

function cause(working: string | null = WORKING): ConflictCause {
  return { path: "Plan.md", base: BASE, mine: MINE, theirs: THEIRS, working, binary: false };
}

/** A tiny vault with revision-checked writes and a snapshot stack, so the
 * exact-bytes and undo claims are tested against real state transitions. */
class MemoryHost implements ExitHost {
  files = new Map<string, { source: string; revision: string }>();
  snapLog: Array<{ path: string; source: string; revision: string; token: string }> = [];
  private seq = 0;
  constructor(source = WORKING) {
    this.files.set("Plan.md", { source, revision: "r1" });
  }
  async read(path: string) { return this.files.get(path) ?? null; }
  async has(path: string) { return this.files.has(path); }
  async snapshots() { return [...this.snapLog]; }
  async snapshot(path: string) {
    const current = this.files.get(path);
    if (!current) return "";
    const token = `s${++this.seq}`;
    this.snapLog.push({ path, ...current, token });
    return token;
  }
  async write(path: string, source: string, expectedRevision: string) {
    const current = this.files.get(path);
    if (!current) throw new Error("not_found");
    if (current.revision !== expectedRevision) throw new Error("conflict");
    const next = { source, revision: `r${++this.seq + 10}` };
    this.files.set(path, next);
    return next;
  }
  async create(path: string, source: string) {
    if (this.files.has(path)) throw new Error("exists");
    this.files.set(path, { source, revision: `r${++this.seq + 10}` });
  }
  async restore(path: string, source: string, revision: string) {
    this.files.set(path, { source, revision });
  }
}

test("the banner says the user's edits are kept safe", () => {
  assert.equal(bannerText(), "This note has a conflict. Your edits are kept safe.");
});

test("adopt mine keeps the working copy, not the original shown bytes", () => {
  const plan = planExit(cause(), "adopt_mine", null, "r1");
  assert.equal(plan.bytes, WORKING);
  assert.equal(plan.clear, true);
  assert.equal(plan.expectedRevision, "r1");
});

test("adopt theirs writes the incoming bytes exactly, checking the working revision", () => {
  const plan = planExit(cause(), "adopt_theirs", null, "r1");
  assert.equal(plan.bytes, THEIRS);
  assert.equal(plan.expectedRevision, "r1");
  assert.equal(plan.snapshot, true);
});

test("adopt merged uses the clean core merge result and refuses a dirty one", () => {
  assert.equal(planExit(cause(), "adopt_merged", MERGED, "r1").bytes, MERGED);
  assert.throws(() => planExit(cause(), "adopt_merged", null, "r1"), /no clean merge/);
});

test("keep both makes one new clearly named note and leaves mine at the path", () => {
  const plan = planExit(cause(), "keep_both", null, "r1", ["Plan.md"]);
  assert.equal(plan.bytes, null);
  assert.equal(plan.siblingPath, "Plan (incoming).md");
  assert.equal(plan.siblingBytes, THEIRS);
  assert.equal(plan.clear, true);
  assert.equal(siblingPath("Plan.md", ["Plan.md", "Plan (incoming).md"]), "Plan (incoming 2).md");
});

test("discard writes nothing and clears, later writes nothing and keeps the banner", () => {
  const discard = planExit(cause(), "discard", null, "r1");
  assert.equal(discard.bytes, null);
  assert.equal(discard.siblingPath, null);
  assert.equal(discard.clear, true);
  const later = planExit(cause(), "later", null, "r1");
  assert.equal(later.clear, false);
  assert.equal(later.bytes, null);
});

test("applying any exit writes exact bytes and undo restores the working copy", async () => {
  for (const [exit, expected] of [
    ["adopt_mine", WORKING],
    ["adopt_theirs", THEIRS],
    ["adopt_merged", MERGED],
    ["keep_both", WORKING],
    ["discard", WORKING],
  ] as const) {
    const host = new MemoryHost();
    const plan = planExit(cause(), exit, MERGED, "r1");
    const receipt = await applyExit(host, plan);
    assert.equal(host.files.get("Plan.md")?.source, expected, exit);
    if (plan.bytes !== null && plan.bytes !== WORKING) {
      assert.equal(receipt.snapshotToken, "s1", `${exit} must snapshot before overwriting`);
      assert.equal(await undoExit(host, receipt), true, exit);
      assert.equal(host.files.get("Plan.md")?.source, WORKING, `${exit} undo`);
      assert.equal(host.files.get("Plan.md")?.revision, "r1", `${exit} undo revision`);
    }
  }
});

test("a working copy survives Later and is adopted afterwards", async () => {
  const host = new MemoryHost();
  const later = await applyExit(host, planExit(cause(), "later", null, "r1"));
  assert.equal(host.files.get("Plan.md")?.source, WORKING);
  assert.equal(later.cleared, false);
  // A new edit after Later moves the revision; adoption checks the new one.
  const next = await host.write("Plan.md", `${WORKING}More typing.\n`, "r1");
  const typed = next.source;
  const plan = planExit({ ...cause(), working: typed }, "adopt_mine", null, next.revision);
  assert.equal(plan.bytes, typed);
  assert.equal(plan.expectedRevision, next.revision);
  await applyExit(host, plan);
  assert.equal(host.files.get("Plan.md")?.source, typed);
});

test("a stale working revision is refused before any write", async () => {
  const host = new MemoryHost();
  await host.write("Plan.md", `${WORKING}changed elsewhere\n`, "r1");
  const plan = planExit(cause(), "adopt_theirs", null, "r1");
  await assert.rejects(() => applyExit(host, plan), /conflict/);
  assert.notEqual(host.files.get("Plan.md")?.source, THEIRS);
});
