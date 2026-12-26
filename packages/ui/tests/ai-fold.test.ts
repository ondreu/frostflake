import assert from "node:assert/strict";
import { test } from "node:test";
import type { Entry } from "../src/ai-chat-store.ts";
import type { AgentEvent } from "../src/ai-files.ts";
import { foldEvents, foldText, foldTurns, type Shown } from "../src/ai-fold.ts";

const user = (id: string): Entry => ({ kind: "user", id, text: id });
const said = (id: string, streaming = false): Entry => ({ kind: "assistant", id, text: id, ...(streaming ? { streaming } : {}) });
const read = (id: string): Entry => ({ kind: "activity", id, label: "Read", paths: ["A.md"] });
const change = (id: string, status: string, more = {}): Entry => ({ kind: "change", id, title: id, preview: { path: "A.md", before: "", after: "" }, status, ...more }) as Entry;
const search = (id: string, status: string): Entry => ({ kind: "search", id, query: "q", destination: "d", status }) as Entry;
const share = (id: string, status: string): Entry => ({ kind: "share", id, destination: "d", items: [], status }) as Entry;
const error = (id: string): Entry => ({ kind: "error", id, text: id });
const rows = (shown: Shown<{ id: string }>[]) => shown.map((row) => "fold" in row ? row.fold.map((entry) => entry.id) : row.one.id);

test("a finished turn shows its question, one line and its answer", () => {
  const turn = [user("u"), said("i1"), read("r1"), share("s", "sent"), change("c", "applied"), search("w", "allowed"), said("i2"), said("answer")];
  const shown = foldTurns(turn, false);
  assert.deepEqual(rows(shown), ["u", ["i1", "r1", "c", "w", "i2"], "answer"]);
  assert.equal(foldText((shown[1] as { fold: Entry[] }).fold), "5 steps, 1 change");
});

test("nothing folds while the turn runs; earlier turns stay folded", () => {
  const entries = [user("u1"), read("a"), read("b"), said("one"), user("u2"), said("i"), read("c"), said("two", true)];
  assert.deepEqual(rows(foldTurns(entries, true)), ["u1", ["a", "b"], "one", "u2", "i", "c", "two"]);
  assert.deepEqual(rows(foldTurns(entries.map((entry) => entry.kind === "assistant" ? { ...entry, streaming: false } : entry), false)), ["u1", ["a", "b"], "one", "u2", ["i", "c"], "two"]);
});

test("errors and whatever waits for the user never fold, nor do results", () => {
  const chart = { kind: "chart", id: "chart", chart: {} } as unknown as Entry, artifact = { kind: "artifact", id: "art", title: "", source: "" } as Entry;
  const stay = [change("p", "pending"), change("w", "applying"), change("f", "failed"), change("d", "declined"), change("z", "undone"), change("n", "applied", { note: "changed after" }), change("x", "applied", { problem: "broken" }),
    search("s", "pending"), share("q", "pending"), error("e"), chart, artifact];
  assert.deepEqual(rows(foldTurns([user("u"), read("a"), read("b"), ...stay, said("answer")], false)), ["u", ["a", "b"], ...stay.map((entry) => entry.id), "answer"]);
});

test("a stopped turn keeps its last words and says that it stopped", () => {
  assert.deepEqual(rows(foldTurns([user("u"), said("first"), read("a"), said("last"), read("b"), error("Stopped.")], false)), ["u", ["first", "a", "b"], "last", "Stopped."]);
});

test("a single line is not put under a line, a single card is", () => {
  assert.deepEqual(rows(foldTurns([user("u"), read("a"), said("answer")], false)), ["u", "a", "answer"]);
  assert.deepEqual(rows(foldTurns([user("u"), change("c", "applied"), said("answer")], false)), ["u", ["c"], "answer"]);
});

test("an outside agent's notes on the way fold once it is done; a question or a failure never does", () => {
  const event = (id: string, from: "user" | "agent", more = {}): AgentEvent => ({ id, v: 1, at: 0, from, agent: "claude", text: id, ...more });
  const going = [event("m", "user"), event("a", "agent", { re: "m", state: "working" }), event("b", "agent", { re: "m", state: "working" })];
  assert.deepEqual(rows(foldEvents(going)), ["m", "a", "b"]);
  assert.deepEqual(rows(foldEvents([...going, event("asks", "agent", { re: "m", state: "needs_you" }), event("done", "agent", { re: "m", state: "done" })])), ["m", ["a", "b"], "asks", "done"]);
});
