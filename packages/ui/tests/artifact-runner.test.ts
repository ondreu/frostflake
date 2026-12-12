import assert from "node:assert/strict";
import { test } from "node:test";
import { ARTIFACT_INLINE_MAX_BYTES, artifactSourceBytes } from "../src/artifact-runner-policy.ts";

test("artifact source cap counts UTF-8 bytes, not JavaScript characters", () => {
  const within = "é".repeat(ARTIFACT_INLINE_MAX_BYTES / 2);
  assert.equal(artifactSourceBytes(within), ARTIFACT_INLINE_MAX_BYTES);
  assert.equal(artifactSourceBytes(within + "a"), ARTIFACT_INLINE_MAX_BYTES + 1);
});
