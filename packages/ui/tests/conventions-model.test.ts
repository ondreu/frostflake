import assert from "node:assert/strict";
import test from "node:test";
import type { Conventions } from "../src/host.ts";
import {
  APPLIED_CONVENTIONS_PATH, appliedDailySettings, appliedText, changePreview,
  detectedTaskSyntax, fromDetected, parseApplied,
} from "../src/conventions-model.ts";

function found(): Conventions {
  return {
    daily: {
      folder: "Diary", date_format: "DD.MM.YYYY", template: "Templates/Day.md",
      confidence: "configured", matched_notes: 4, sampled_notes: 5, match_share: 0.8,
    },
    templates_folder: "Templates",
    tasks: { checkboxes: 5, tasks_plugin: 4, dataview: 1, plain: 0 },
    object_candidates: [{ name: "book", folder: "Books", common_properties: [], template: null, note_count: 3 }],
    bases: ["All.base"],
    read_files: [], skipped_files: [],
  };
}

test("applying changes only config: the plan holds the vault's own daily format", () => {
  const applied = fromDetected(found());
  assert.equal(APPLIED_CONVENTIONS_PATH, ".frostflake/conventions.json");
  assert.deepEqual(appliedDailySettings(applied), {
    folder: "Diary", format: "DD.MM.YYYY", template: "Templates/Day.md", carryOver: false,
  });
  assert.equal(detectedTaskSyntax(found()), "tasks_plugin");
  const text = appliedText(applied);
  assert.ok(text.endsWith("\n"));
  assert.deepEqual(parseApplied(text), applied);
});

test("the preview lists what changes and nothing is written twice", () => {
  const first = changePreview(found(), null);
    assert.ok(first.some((line) => line.key === "conventions.previewDaily"
    && line.values.daily === "Diary/ · DD.MM.YYYY"));
    assert.ok(first.some((line) => line.key === "conventions.previewObjects"
    && line.values.types === "book"));
  assert.deepEqual(changePreview(found(), fromDetected(found())), []);
});

test("malformed config is ignored instead of changing new notes", () => {
  assert.equal(parseApplied("{not json"), null);
  assert.equal(parseApplied('{"version":2}'), null);
  assert.equal(appliedDailySettings(parseApplied('{"version":1,"daily_folder":null,"daily_format":null,"daily_template":null,"templates_folder":null,"task_syntax":"none","object_types":[],"bases":[]}')!), null);
});
