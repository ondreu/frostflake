import assert from "node:assert/strict";
import { test } from "node:test";
import { localNow, sendsNothing, type ReminderChoices } from "../src/reminders.ts";

test("the device's own clock, as the core takes it", () => {
  assert.equal(localNow(new Date(2026, 11, 31, 8, 5, 59)), "2026-12-31 08:05");
  assert.equal(localNow(new Date(2027, 0, 1, 0, 0)), "2027-01-01 00:00");
});

test("says why nothing would be sent", () => {
  const all: ReminderChoices = { on: true, due: true, scheduled: false, start: false, summary: true, summaryAt: "08:00", each: false, eachAt: "09:00", timed: false };
  assert.equal(sendsNothing(all), null);
  assert.equal(sendsNothing({ ...all, due: false }), "dates");
  assert.equal(sendsNothing({ ...all, due: false, start: true }), null);
  assert.equal(sendsNothing({ ...all, summary: false }), "kinds");
  assert.equal(sendsNothing({ ...all, summary: false, timed: true }), null);
  assert.equal(sendsNothing({ ...all, summary: false, on: false }), null);
});
