import assert from "node:assert/strict";
import test from "node:test";
import { phoneNotices } from "../src/phone-notices.ts";

test("a look at the permission does not answer for the user, whom the phone still asks", async () => {
  const sent: string[] = [], said: string[] = [];
  const notices = phoneNotices((what) => sent.push(what));
  const user = notices.allowed(true).then((allowed) => said.push(`user ${allowed}`));
  const look = notices.allowed(false).then((allowed) => said.push(`look ${allowed}`));
  assert.deepEqual(sent, ["allow-reminders", "reminders"]);
  notices.heard({ reminders: false });
  await look;
  await new Promise((done) => setTimeout(done));
  assert.deepEqual(said, ["look false"], "the dialog is still there");
  notices.heard({ remindersAsked: true });
  await user;
  assert.deepEqual(said, ["look false", "user true"]);
});
