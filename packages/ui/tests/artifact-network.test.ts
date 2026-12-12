import assert from "node:assert/strict";
import { test } from "node:test";
import { artifactNetworkUrl, fetchArtifactText } from "../src/artifact-network.ts";

test("artifact network permits exact HTTPS public hosts and refuses app origins", () => {
  const app = "https://app.example.org";
  assert.equal(artifactNetworkUrl("https://data.example.org:8443/path?q=1", app)?.host, "data.example.org:8443");
  for (const url of ["https://app.example.org:8443/", "https://ipc.localhost/", "https://asset.localhost./",
    "https://127.0.0.1/", "https://[::1]/", "https://user@data.example.org/", "http://data.example.org/"]) {
    assert.equal(artifactNetworkUrl(url, app), null, url);
  }
});

test("artifact network refuses a request before any fetch without a grant", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = () => { throw new Error("unexpected fetch"); };
  try {
    await assert.rejects(fetchArtifactText(new URL("https://data.example.org/"), () => false), /permission_denied/);
  } finally {
    globalThis.fetch = original;
  }
});
