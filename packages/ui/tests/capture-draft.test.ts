import assert from "node:assert/strict";
import { test } from "node:test";
import { captureDraft, createCaptureDraft } from "../src/capture-draft.ts";

test("leaving the Inbox during a save and coming back cannot save twice", async () => {
  const host = {};
  const written: string[] = [];
  let finish = (_saved: boolean) => {};
  const write = (text: string) => { written.push(text); return new Promise<boolean>((done) => { finish = done; }); };
  captureDraft(host).change("Buy bulbs ");
  const first = captureDraft(host).save(write);
  // The box that is shown again finds the same draft, still being saved.
  assert.deepEqual(captureDraft(host).read(), { text: "Buy bulbs ", saving: true });
  await captureDraft(host).save(write);
  assert.deepEqual(written, ["Buy bulbs"]);
  finish(true);
  await first;
  assert.deepEqual(captureDraft(host).read(), { text: "", saving: false });
  assert.equal(captureDraft({}).read().text, "", "another notebook has its own");
});

test("text written during a save stays", async () => {
  const draft = createCaptureDraft();
  draft.change("One");
  const saving = draft.save(async () => { draft.change("Two"); return true; });
  await saving;
  assert.deepEqual(draft.read(), { text: "Two", saving: false });
});

test("a refused or failed save keeps the text and can be tried again", async () => {
  const draft = createCaptureDraft();
  draft.change("Keep me");
  await draft.save(async () => false);
  assert.deepEqual(draft.read(), { text: "Keep me", saving: false });
  await assert.rejects(draft.save(async () => { throw new Error("offline"); }));
  assert.deepEqual(draft.read(), { text: "Keep me", saving: false });
});
