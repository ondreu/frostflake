import assert from "node:assert/strict";
import { test } from "node:test";
import { dayOfNote, dayType, withDay } from "../src/day-note.ts";
import { conflictLines, valueFitsKind } from "../src/property-types.ts";
import type { ObjectType, Properties } from "../src/host.ts";

const daily = { name: "Daily", properties: [{ key: "created", kind: "date", auto: true }, { key: "updated", kind: "date", auto: true }] } as unknown as ObjectType;
const place = { folder: "Daily", format: "YYYY-MM-DD" };
const props = (properties: Properties["properties"]) => ({ properties, error: null }) as unknown as Properties;

test("a day is read from the name, by the vault's own place and format", () => {
  assert.equal(dayOfNote("Daily/2026-03-05.md", null, place), "2026-03-05");
  assert.equal(dayOfNote("Notes/2026-03-05.md", null, place), null);
  assert.equal(dayOfNote("Notes/2026-03-05.md", "Daily", place), "2026-03-05");
  assert.equal(dayOfNote("J/2026/03/Thu 5.3.2026.md", null, { folder: "J", format: "YYYY/MM/ddd D.M.YYYY" }), "2026-03-05");
  assert.equal(dayOfNote("J/2026/04/Thu 5.3.2026.md", null, { folder: "J", format: "YYYY/MM/ddd D.M.YYYY" }), null);
  assert.equal(dayOfNote("Daily/2026-02-30.md", null, place), null);
});

test("a daily note without its dates shows them, and what it says itself stays", () => {
  assert.deepEqual(withDay(props([["type", "Daily"], ["mood", 3], ["created", null]]), "2026-03-05", daily, "2026-03-06T10:00").properties,
    [["type", "Daily"], ["date", "2026-03-05"], ["created", "2026-03-05"], ["updated", "2026-03-06T10:00"], ["mood", 3]]);
  const full = props([["date", "2020-01-01"], ["created", "2020-01-01"], ["updated", "2020-01-01"]]);
  assert.equal(withDay(full, "2026-03-05", daily, null), full);
  const other = props([["type", "Note"]]);
  assert.equal(withDay(other, null, daily, null), other);
  assert.deepEqual(withDay(props([]), "2026-03-05", undefined, null).properties, [["date", "2026-03-05"]]);
});

test("the day is a property of the type, never one that is only here", () => {
  assert.equal(dayType(daily, "2026-03-05").properties[0].key, "date");
  assert.equal(dayType(daily, null), daily);
});

test("a moment in a date property is a date", () => {
  assert.ok(valueFitsKind("2026-03-05T10:00:00+01:00", "date"));
  assert.ok(valueFitsKind("2026-03-05", "datetime"));
  assert.ok(!valueFitsKind("soon", "date"));
  assert.equal(typeof conflictLines, "function");
});
