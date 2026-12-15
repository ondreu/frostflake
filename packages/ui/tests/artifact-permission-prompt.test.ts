import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(new URL("../src/artifact-view.tsx", import.meta.url), "utf8");

test("a card asks for permission in the app with a plain Allow button", () => {
  assert.doesNotMatch(source, /window\.confirm\(/, "native confirms are not shown as permission questions in the app");
  assert.match(source, /artifact-permission-dialog/, "the card owns an in-app permission dialog");
  assert.match(source, /t\("artifact\.allow", "Allow"\)/, "the dialog answers with a plain Allow");
  assert.match(source, /permissionText\(/, "the question uses the plain artifact permission copy");
});
