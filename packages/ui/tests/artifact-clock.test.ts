import assert from "node:assert/strict";
import test from "node:test";
import { cities, clock } from "../src/artifact-clock.ts";

test("time zones follow summer time and an unknown zone is said, not guessed", () => {
  const zones = ["Europe/Prague", "Asia/Kolkata", "America/New_York", "No/Such"];
  assert.deepEqual(clock({ zones }, Date.UTC(2026, 0, 15, 12)).offsets, { "Europe/Prague": 60, "Asia/Kolkata": 330, "America/New_York": -300, "No/Such": null });
  assert.deepEqual(clock({ zones: ["Europe/Prague", "America/New_York"] }, Date.UTC(2026, 6, 15, 12, 0, 59)).offsets, { "Europe/Prague": 120, "America/New_York": -240 });
  for (const input of [null, {}, { zones: "Europe/Prague" }, { zones: [1, {}] }]) assert.deepEqual(clock(input).offsets, {});
  assert.equal(Object.keys(clock({ zones: Array.from({ length: 50 }, (_, at) => `Zone/${at}`) }).offsets).length, 8);
});

test("a city is found by how people write it", () => {
  const first = (text: string) => cities({ text })[0];
  assert.deepEqual(first("tok"), { name: "Tokyo", zone: "Asia/Tokyo" });
  assert.deepEqual(first("krakow"), { name: "Kraków", zone: "Europe/Warsaw" });
  assert.deepEqual(first("San Fr"), { name: "San Francisco", zone: "America/Los_Angeles" });
  assert.equal(first("york").name, "New York");
  assert.deepEqual(cities({ text: " " }), []);
  assert.ok(cities({ text: "a" }).length <= 6);
  for (const { zone } of ["Kyiv", "Kolkata", "Hanoi", "Mumbai"].map(first)) assert.notEqual(clock({ zones: [zone] }).offsets[zone], null, zone);
});
