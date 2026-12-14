import assert from "node:assert/strict";
import { test } from "node:test";
import { getHabitTemplate as getHearthTemplate } from "../src/hearth-habit-template.ts";
import { parseVaultManifest } from "../src/artifact-vault-api.ts";

test("habit tracker starter declares daily-note properties, not in-card state", () => {
  const template = getHearthTemplate("habit")!;
  const manifest = parseVaultManifest(template.source);
  assert.deepEqual(manifest?.capabilities.map((item) => item.name), [
    "vault:query:daily-properties", "vault:action:set-daily-property",
  ]);
  assert.deepEqual(manifest?.capabilities[0].scope.type === "daily-notes" && manifest.capabilities[0].scope.keys, ["run:read"]);
  assert.match(template.source, /dailyProperties/);
  assert.match(template.source, /setDailyProperty/);
  assert.match(template.source, /Streak:/);
  assert.doesNotMatch(template.source, /frostflake\.state/);
  assert.doesNotMatch(template.source, /data-frostflake-state/);
});

test("habit tracker CSV starter declares a fixed CSV path and keyed columns", () => {
  const template = getHearthTemplate("habit-csv")!;
  const manifest = parseVaultManifest(template.source);
  assert.deepEqual(manifest?.capabilities.map((item) => item.name), [
    "vault:query:csv-rows", "vault:action:upsert-csv-row",
  ]);
  const scope = manifest?.capabilities[0].scope;
  assert.equal(scope?.type === "csv-file" && scope.path, "Attachments/habits.csv");
  assert.equal(scope?.type === "csv-file" && scope.keyColumn, "date");
  assert.deepEqual(scope?.type === "csv-file" && scope.columns, ["date", "run:read"]);
  assert.match(template.source, /csvRows/);
  assert.match(template.source, /upsertCsvRow/);
  assert.doesNotMatch(template.source, /frostflake\.state/);
});