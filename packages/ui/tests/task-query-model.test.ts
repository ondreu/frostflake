import assert from "node:assert/strict";
import { test } from "node:test";
import { DETAILS, RULE_FIELDS, needsValue, newLevels, opsOf, parseQuery, parseRule, queryText, ruleFor, ruleLine } from "../src/task-query-model.ts";

test("every condition the builder offers reads back as itself", () => {
  for (const { id } of RULE_FIELDS) for (const op of opsOf(id)) {
    const rule = { ...ruleFor(id), op };
    if (!needsValue(rule)) rule.value = "";
    else if (!rule.value) rule.value = "Some Words";
    assert.deepEqual(parseRule(ruleLine(rule)), rule, ruleLine(rule));
  }
});

test("a query written by hand keeps what the builder has no control for, in its order", () => {
  const source = ["# What is left", "not done", "filter by function task.file.path.includes('x')", "(due before tomorrow) OR (priority is high)",
    "NOT (path includes Old)", "", "# a note to myself", "sort by due reverse", "group by filename", "limit to 20 tasks", "hide tags", "hide task count"].join("\n");
  const draft = parseQuery(source);
  assert.equal(draft.title, "What is left");
  assert.deepEqual(draft.items.map((item) => item.kind), ["rule", "other", "group", "other", "other", "other", "other"]);
  assert.deepEqual([draft.sort, draft.sortReverse, draft.group, draft.limit, draft.hide], ["due", true, "filename", "20", ["tags"]]);
  assert.equal(queryText(draft), ["# What is left", "not done", "filter by function task.file.path.includes('x')", "(due before tomorrow) OR (priority is high)",
    "NOT (path includes Old)", "", "# a note to myself", "hide task count", "sort by due reverse", "group by filename", "limit 20", "hide tags"].join("\n"));
  assert.deepEqual(parseQuery(queryText(draft)).items.length, draft.items.length);
});

test("lines whose order matters stay as they were written", () => {
  for (const source of ["sort by due\nsort by priority", "group by due\ngroup by path", "preset mine\nsort by due\nhide tags", "limit 5\nlimit 3",
    "description includes one \\\ntwo", "(done) OR (due today) AND (is recurring)", "sort by function task.due", "due 2026-12-01 2026-12-31"]) {
    assert.equal(queryText(parseQuery(source)), source);
  }
});

test("a value cannot break out of its line, its group or the block", () => {
  const rule = (value: string) => ({ field: "description" as const, op: "includes" as const, value });
  const draft = (items: unknown[]) => ({ ...parseQuery(""), items }) as ReturnType<typeof parseQuery>;
  assert.equal(queryText(draft([{ kind: "rule", rule: rule("a\nnot done\\") }])), "description includes a not done");
  const line = queryText(draft([{ kind: "group", join: "OR", rules: [rule("a) OR (b"), rule("c")] }]));
  assert.equal(line, '"description includes a) OR (b" OR "description includes c"');
  assert.deepEqual(parseQuery(line).items, [{ kind: "group", join: "OR", rules: [rule("a) OR (b"), rule("c")] }]);
  assert.equal(queryText(draft([{ kind: "other", line: "```" }, { kind: "rule", rule: rule(" ") }])), "");
});

test("hidden details and the levels of nested groups", () => {
  assert.equal(DETAILS.length, 11);
  assert.deepEqual(newLevels(["a", "x"], undefined), [{ level: 0, key: "a" }, { level: 1, key: "x" }]);
  assert.deepEqual(newLevels(["a", "y"], ["a", "x"]), [{ level: 1, key: "y" }]);
  assert.deepEqual(newLevels(["b", "x"], ["a", "x"]), [{ level: 0, key: "b" }, { level: 1, key: "x" }]);
});
