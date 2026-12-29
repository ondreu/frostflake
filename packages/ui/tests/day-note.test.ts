import assert from "node:assert/strict";
import { test } from "node:test";
import { dayOfNote, dayType, plainOfDay, saysOnlyDay, withDay } from "../src/day-note.ts";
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

test("a title that is only the day's date says nothing new, any other word does", () => {
  for (const title of ["2026-12-29", "29. 12. 2026", "Tuesday, December 29, 2026", "Dec 29", "29th December", "20261229", "**2026-12-29**"])
    assert.ok(saysOnlyDay(title, "2026-12-29"), title);
  for (const title of ["", "2026-12-28", "The day the pond froze", "2026-12-29 Oslo", "December 2026", "29", "Wednesday, December 29", "2026-12-29 2"])
    assert.ok(!saysOnlyDay(title, "2026-12-29"), title);
});

test("what repeats the day or is kept by the app is folded, what a person gave it is not", () => {
  const day = "2026-12-29";
  for (const [key, value] of [["date", day], ["date", null], ["created", `${day}T08:00`], ["updated", null], ["frostflake", {}], ["type", "Daily"]] as const)
    assert.ok(plainOfDay(key, value as never, day), key);
  for (const [key, value] of [["mood", ""], ["mood", null], ["date", "2026-12-01"], ["type", "Trip"], ["tags", ["a"]]] as const)
    assert.ok(!plainOfDay(key, value as never, day), key);
  assert.ok(plainOfDay("changed", "x", day, true), "a date the type keeps by itself");
});
