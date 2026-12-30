import { test } from "node:test";
import assert from "node:assert/strict";
import { guestLine, PRIVATE_HOURS, PRIVATE_USUAL, shortTime } from "../src/private-copy.ts";
import { t } from "../src/i18n.ts";

test("a private session's time is told in hours and minutes", () => {
  assert.equal(shortTime(8 * 3600, t), "8 h");
  assert.equal(shortTime(8 * 3600 - 1, t), "7 h 59 min");
  assert.equal(shortTime(12 * 60 + 5, t), "12 min");
  assert.equal(shortTime(59, t), "less than a minute");
  assert.equal(shortTime(0, t), "less than a minute");
});

test("eight hours is offered as the usual time, and a day as the longest", () => {
  assert.equal(PRIVATE_USUAL, 8);
  assert.ok((PRIVATE_HOURS as readonly number[]).includes(PRIVATE_USUAL));
  assert.equal(Math.max(...PRIVATE_HOURS), 24);
});

test("the list says whether a session is open here, when it ends, and that it only reads", () => {
  const guest = { name: "Firefox on Windows", fingerprint: "0123456789abcdef", issued: 0, expires: 7200, read_only: false, here: true };
  assert.equal(guestLine(guest, 0, t), "Open now · ends in 2 h");
  assert.equal(guestLine({ ...guest, here: false, read_only: true }, 7000, t), "Not connected to this device · ends in 3 min · only reads");
  assert.equal(guestLine(guest, 9000, t), "Open now · ends in less than a minute");
});
