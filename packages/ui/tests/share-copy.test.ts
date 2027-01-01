import assert from "node:assert/strict";
import { test } from "node:test";
import { isPlainNote, lastsText, linkLine, linkTime, linkUrl, LINK_TIMES, notMadeText, type MapLink } from "../src/share-copy.ts";

const t = (_key: string, english: string, values: Record<string, unknown> = {}) => english.replace(/\{(\w+)\}/g, (_, name) => String(values[name]));
const link: MapLink = { fingerprint: "ab", title: "Lake", files: 1, issued: 0, expires: 7200, read_only: true, protection: "none", mine: true, locked: false, guests: [], asking: [] };

test("the secret of a link stands behind the # and nowhere else", () => {
  const url = new URL(linkUrl("the-secret"));
  assert.equal(url.hash, "#the-secret");
  assert.ok(!(url.origin + url.pathname + url.search).includes("the-secret"));
});

test("a link on the list says what it gives, and to whom", () => {
  assert.match(linkLine(link, 0, t), /^This note only · only reads · anybody with the link · ends in 2 h/);
  assert.match(linkLine({ ...link, files: null, read_only: false, protection: "confirm" }, 0, t), /^Whole notebook · reads and writes · you allow each guest · /);
  assert.match(linkLine({ ...link, files: 3, protection: "password" }, 0, t), /^3 files · only reads · password · /);
});

test("times are said in hours, then in days", () => {
  assert.deepEqual(LINK_TIMES.map((seconds) => lastsText(seconds, t)), ["1 hour", "1 day", "7 days", "30 days"]);
  assert.equal(linkTime(86400 * 2 + 3600 * 5, t), "2 d 5 h");
  assert.equal(linkTime(86400 * 7, t), "7 d");
});

test("only a note can be shared by itself", () => {
  assert.ok(isPlainNote("A/Plan.md"));
  for (const path of ["Map.excalidraw.md", "Board.canvas", "Books.base", "photo.png"]) assert.ok(!isPlainNote(path), path);
});

test("every reason a link was not made has its own words", () => {
  const codes = ["missing", "too_many_files", "too_many_links", "password", "not_a_member", "no_relay", "not_saved"];
  assert.equal(new Set(codes.map((code) => notMadeText(code, t))).size, codes.length);
});
