import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { assertArtifactProfileAssetIntegrity, loadArtifactProfile } from "../src/artifact-profile.ts";

test("plain artifact profile adds no guest library code", async () => {
  assert.equal(await loadArtifactProfile(), "");
  assert.equal(await loadArtifactProfile("plain"), "");
});

test("Preact plus htm is integrity-checked and returned as guest-only UMD code", async () => {
  const source = await loadArtifactProfile("preact-htm");
  assert.match(source, /global\.preact/);
  assert.match(source, /\.preactHooks=\{\}/);
  assert.match(source, /\.htm=e\(\)/);
  assert.match(source, /global\.html=global\.htm\.bind\(global\.preact\.h\)/);
  assert.doesNotMatch(source, /\bimport\s*\(/);
  assert.doesNotMatch(source, /\bwindow\b/);
  const guest: Record<string, unknown> = {};
  guest.globalThis = guest;
  guest.self = guest;
  vm.runInNewContext(`"use strict";\n${source}`, guest, { timeout: 1_000 });
  assert.equal(typeof (guest.preact as { h?: unknown }).h, "function");
  assert.equal(typeof (guest.preactHooks as { useState?: unknown }).useState, "function");
  assert.equal(typeof guest.html, "function");
  const vnode = vm.runInNewContext('html`<p>Hello ${"Frostflake"}</p>`', guest);
  assert.equal((vnode as { type: string }).type, "p");
  assert.equal(JSON.stringify((vnode as { props: { children: string[] } }).props.children), '["Hello ","Frostflake"]');
});

test("profile asset integrity rejects changed or unverifiable source", async () => {
  await assert.rejects(assertArtifactProfileAssetIntegrity("changed", "0".repeat(64)), /integrity check/);
  await assert.rejects(assertArtifactProfileAssetIntegrity("source", "bad-digest"), /integrity check/);
});
