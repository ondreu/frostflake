import assert from "node:assert/strict";
import test from "node:test";
import { readDiagram } from "../src/mermaid-check.ts";
import { dateText, daysOf, dropPart, setFields, startOf, type Drop } from "../src/mermaid-place.ts";
import { partOf, title, type Doc } from "../src/mermaid-parts.ts";

const named = (doc: Doc, name: string) => doc.parts.find((part) => title(doc, part) === name || part.id === name)!;
const drop = (source: string, part: string, where: "before" | "after" | "inside" | "connect", target: string) => {
  const doc = readDiagram(source);
  const done = dropPart(doc, named(doc, part), { where, target: named(doc, target) } as Drop)!;
  const next = readDiagram(done.texts[0]);
  if (where !== "connect" && done.focus) assert.equal(title(next, partOf(next, done.focus)!), title(doc, named(doc, part)), "the moved part stays picked");
  return done.texts[0];
};

test("a card moves to another column and to another place, with nothing else changed", () => {
  const board = "kanban\n  todo[To do]\n    c1[Paint]\n    c2[Measure]\n  done[Done]\n";
  assert.equal(drop(board, "c1", "after", "c2"), "kanban\n  todo[To do]\n    c2[Measure]\n    c1[Paint]\n  done[Done]\n");
  assert.equal(drop(board, "c1", "inside", "done"), "kanban\n  todo[To do]\n    c2[Measure]\n  done[Done]\n    c1[Paint]\n");
  assert.equal(drop(board, "done", "before", "todo"), "kanban\n  done[Done]\n  todo[To do]\n    c1[Paint]\n    c2[Measure]\n");
});

test("an idea moves under another with everything below it", () => {
  assert.equal(drop("mindmap\n  Root\n    A\n      A1\n    B\n", "A", "inside", "B"), "mindmap\n  Root\n    B\n      A\n        A1\n");
});

test("messages and people of a conversation change their order", () => {
  const talk = "sequenceDiagram\n  Anna->>Shop: One\n  Shop->>Anna: Two\n  loop Daily\n    Anna->>Shop: Three\n  end\n";
  const doc = readDiagram(talk);
  const [one, two, three] = doc.parts.filter((part) => part.kind === "message");
  assert.equal(dropPart(doc, two, { where: "before", target: one })!.texts[0], talk.replace("  Anna->>Shop: One\n  Shop->>Anna: Two\n", "  Shop->>Anna: Two\n  Anna->>Shop: One\n"));
  assert.equal(dropPart(doc, one, { where: "after", target: three })!.texts[0], "sequenceDiagram\n  Shop->>Anna: Two\n  loop Daily\n    Anna->>Shop: Three\n    Anna->>Shop: One\n  end\n");
  // Nobody is declared: the order is written out.
  const people = readDiagram(dropPart(doc, named(doc, "Shop"), { where: "before", target: named(doc, "Anna") })!.texts[0]);
  assert.deepEqual(people.parts.filter((part) => part.kind === "person").map((part) => part.id), ["Shop", "Anna"]);
});

test("blocks on one line change places", () => {
  assert.equal(drop("block-beta\n  columns 3\n  a[\"In\"] b c\n  d\n", "In", "after", "c"), "block-beta\n  columns 3\n  b c a[\"In\"]\n  d\n");
  assert.equal(drop("block-beta\n  columns 3\n  a[\"In\"] b c\n  d\n", "d", "before", "In"), "block-beta\n  columns 3\n  d a[\"In\"] b c\n");
});

test("a service dropped on a group is in it, and out of it again", () => {
  const map = "architecture-beta\n  group g(cloud)[Home]\n  service a(server)[App]\n";
  const into = drop(map, "a", "inside", "g");
  assert.equal(into, map.replace("[App]", "[App] in g"));
  const doc = readDiagram(into);
  assert.equal(dropPart(doc, named(doc, "a"), { where: "out" })!.texts[0], map);
});

test("numbers dragged on a chart change only themselves", () => {
  const chart = "xychart-beta\n  bar \"Plan\" [30, 55, 80]\n  line [1, 2, 3]\n";
  const doc = readDiagram(chart);
  assert.equal(setFields(doc, [{ key: doc.parts[0].key, values: { values: ["30", "60", "80"] } }]), chart.replace("55", "60"));
  const pie = "pie\n  \"A\" : 45\n  \"B\" : 30\n";
  const slices = readDiagram(pie);
  assert.equal(setFields(slices, [{ key: slices.parts[0].key, values: { value: "50" } }, { key: slices.parts[1].key, values: { value: "25" } }]), "pie\n  \"A\" : 50\n  \"B\" : 25\n");
});

test("a task that follows others gets a date of its own when it is moved", () => {
  const plan = "gantt\n  dateFormat YYYY-MM-DD\n  One :done, t1, 2027-01-04, 5d\n  Two :t2, after t1, 1w\n  Three :2d\n";
  const doc = readDiagram(plan);
  const [one, two, three] = doc.parts.filter((part) => part.kind === "task");
  assert.deepEqual([one, two, three].map((part) => dateText(startOf(doc, part)!)), ["2027-01-04", "2027-01-09", "2027-01-16"]);
  assert.deepEqual([one, two, three].map(daysOf), [5, 7, 2]);
  assert.equal(setFields(doc, [{ key: two.key, values: { start: "2027-01-12" } }]), plan.replace("after t1", "2027-01-12"));
});

test("a box dropped on a group takes its words along", () => {
  assert.equal(drop("flowchart LR\n  subgraph g[Home]\n    A[Start]\n  end\n  B[End]\n", "B", "inside", "g"), "flowchart LR\n  subgraph g[Home]\n    A[Start]\n    B[End]\n  end\n");
  // Words written on an arrow's line stay on it.
  assert.equal(drop("flowchart LR\n  subgraph g[Home]\n    A[Start]\n  end\n  A --> B[End]\n", "B", "inside", "g"), "flowchart LR\n  subgraph g[Home]\n    A[Start]\n    B\n  end\n  A --> B[End]\n");
});
