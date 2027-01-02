import assert from "node:assert/strict";
import test from "node:test";
import { photoIntoNote, stillOnPhone, type PhoneNative } from "../src/phone-native.ts";

function phone(taken = true) {
  const log: string[] = [];
  const native: PhoneNative = {
    capture: async () => {}, addWidget: async () => true, widgetRecords: async (choice) => choice ?? false,
    takePhoto: async (path) => taken ? { embed: `![[${path}.jpg]]`, kept: async () => { log.push("kept"); }, toInbox: async () => { log.push("inbox"); } } : null,
  };
  return { native, log };
}

test("a photo the note saved leaves the phone's queue", async () => {
  const { native, log } = phone();
  assert.equal(await photoIntoNote(native, "a", async (embed) => { log.push(embed); return true; }), "note");
  assert.deepEqual(log, ["![[a.jpg]]", "kept"]);
});

test("a photo the note could not take goes to the Inbox, also when inserting fails", async () => {
  for (const insert of [async () => false, async () => { throw new Error("closed"); }]) {
    const { native, log } = phone();
    assert.equal(await photoIntoNote(native, "a", insert), "inbox");
    assert.deepEqual(log, ["inbox"]);
  }
});

test("no photo changes nothing", async () => {
  const { native, log } = phone(false);
  assert.equal(await photoIntoNote(native, "a", async () => { log.push("insert"); return true; }), null);
  assert.deepEqual(log, []);
});

test("a photo that still waits on the phone is not called saved", async () => {
  const { native } = phone();
  const none = { saved: [], waiting: 0, onScreen: 0, problem: null, refused: [] };
  assert.equal(stillOnPhone(none), "");
  assert.match(stillOnPhone({ ...none, waiting: 1, problem: "vault_away: x" }), /until their notebook/);
  assert.match(stillOnPhone({ ...none, waiting: 1, problem: "storage_full" }), /moved to the Inbox later/);
  const refused = stillOnPhone({ ...none, saved: ["Inbox/Photo.md"], refused: [{ name: "Photo.jpg" }] });
  assert.match(refused, /Photo\.jpg is only on this phone/);
  const waits: PhoneNative = { ...native, takePhoto: async () => ({ embed: "x", kept: async () => {}, toInbox: async () => { throw new Error(refused); } }) };
  await assert.rejects(photoIntoNote(waits, "a", async () => false), /only on this phone/);
});
