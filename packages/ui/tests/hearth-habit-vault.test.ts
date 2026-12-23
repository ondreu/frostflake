import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { habit, habitCsv } from "../src/hearth-habit-template.ts";
import { parseVaultManifest } from "../src/artifact-vault-api.ts";

const getHearthTemplate = (id: string) => ({ source: id === "habit" ? habit : habitCsv });

test("habit tracker starter declares daily-note properties, not in-card state", () => {
  const template = getHearthTemplate("habit");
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
  const template = getHearthTemplate("habit-csv");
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

test("guest camelCase bridge names map to the vault capabilities", () => {
  const worker = readFileSync(new URL("../src/artifact-guest-dom.ts", import.meta.url), "utf8");
  for (const [call, request] of [
    ["dailyProperties: args => request(\"query.daily-properties\"", "dailyProperties"],
    ["setDailyProperty: args => request(\"action.set-daily-property\"", "setDailyProperty"],
    ["csvRows: args => request(\"query.csv-rows\"", "csvRows"],
    ["upsertCsvRow: args => request(\"action.upsert-csv-row\"", "upsertCsvRow"],
  ] as const) {
    assert.ok(worker.includes(call), `guest bridge is missing ${request}`);
  }
});

test("habit starters show a read-only state instead of stopping or prompting", () => {
  for (const id of ["habit", "habit-csv"]) {
    const source = getHearthTemplate(id).source;
    assert.match(source, /frostflake\.host\.canWrite\(\)/);
    assert.match(source, /This vault is read-only/);
    assert.doesNotMatch(source, /Stopped: this card stopped responding/);
  }
});
