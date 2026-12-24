import assert from "node:assert/strict";
import { test } from "node:test";
import { t } from "../src/i18n.ts";
import {
  localSetupKey,
  localExplainKey,
  localDesktopOnlyKey,
  localSyncLabels,
} from "../src/sync-local-flow.ts";

test("local sync uses stable i18n keys and one plain English explanation", () => {
  assert.equal(localSetupKey, "sync.localSetup");
  assert.equal(localExplainKey, "sync.localExplain");
  assert.equal(localDesktopOnlyKey, "sync.localDesktopOnly");
  const labels = localSyncLabels(t, true);
  assert.equal(labels.setup, "Between my devices");
  assert.equal(labels.explain,
    "No server needed. Your notes go straight from one device to the other, encrypted end to end.");
  assert.equal(labels.webNote, null);
});

test("the browser offers a desktop-app note instead of a planned local option", () => {
  const labels = localSyncLabels(t, false);
  assert.equal(labels.setup, null);
  assert.equal(labels.webNote,
    "To use your notes on your phone or another computer, set up a sync server here, then open the join link there.");
  assert.doesNotMatch(labels.webNote ?? "", /desktop app|64-character/);
});
