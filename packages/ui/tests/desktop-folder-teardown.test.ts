// The desktop folder harness closes the WebDriver session before WebKit has
// necessarily finished writing its shader cache; one recursive rm can then hit
// ENOTEMPTY during teardown after every scenario already passed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const harness = readFileSync(new URL("../../../scripts/desktop_folder_operations.mjs", import.meta.url), "utf8");

test("desktop folder teardown retries an ENOTEMPTY cache write", () => {
  assert.match(harness, /ENOTEMPTY/, "the teardown must recognise the WebKit cache race");
  assert.match(harness, /rm\(workspace, \{ recursive: true, force: true \}\)/, "the same removal is retried");
  assert.match(harness, /setTimeout\(/, "teardown waits briefly before retrying");
});
