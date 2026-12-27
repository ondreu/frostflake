import assert from "node:assert/strict";
import { test } from "node:test";
import { mediaPropertyFor, addressOf, linkToPicture, mediaOf, mediaProperties, mediaRole, mediaValue, ownPicture } from "../src/object-media.ts";

test("the name of a property says whether it is a cover or a picture", () => {
  assert.equal(mediaRole("cover"), "cover");
  assert.equal(mediaRole("Photo"), "picture");
  assert.equal(mediaRole("note.logo"), "picture");
  assert.equal(mediaRole("poster"), "picture");
  assert.equal(mediaRole("covers"), null);
  assert.equal(mediaRole("file"), null);
});

test("every way a picture is written reads as one, and other words do not", () => {
  assert.deepEqual(mediaOf("[[dune.jpg]]"), { kind: "file", target: "dune.jpg" });
  assert.deepEqual(mediaOf("![[Covers/a b.webp|300]]"), { kind: "file", target: "Covers/a b.webp" });
  assert.deepEqual(mediaOf("Attachments/face.PNG"), { kind: "file", target: "Attachments/face.PNG" });
  assert.deepEqual(mediaOf(["[[manual.pdf]]"]), { kind: "file", target: "manual.pdf" });
  assert.deepEqual(mediaOf("![x](https://example.com/a.png)"), { kind: "url", url: "https://example.com/a.png" });
  assert.deepEqual(mediaOf("https://example.com/cover?id=1"), { kind: "url", url: "https://example.com/cover?id=1" });
  assert.deepEqual(mediaOf("#8CD9E8"), { kind: "color", color: "#8cd9e8" });
  assert.deepEqual(mediaOf("frostflake:dawn"), { kind: "ready", name: "dawn" });
  for (const other of ["hardback", "[[The cover]]", "frostflake:nothing", "javascript:alert(1)", "data:image/png;base64,AA", "", "  ", null, 5, true, {}, "#12", "#draft"]) {
    assert.equal(mediaOf(other as never), null, JSON.stringify(other));
  }
});

test("what is chosen is written so that it reads back the same", () => {
  for (const media of [{ kind: "color", color: "#a596dc" }, { kind: "ready", name: "aurora" }, { kind: "url", url: "https://example.com/a.png" }] as const) {
    assert.deepEqual(mediaOf(mediaValue(media)), media);
  }
  assert.equal(addressOf(" example.com/a.png "), "https://example.com/a.png");
  assert.equal(addressOf("//example.com/a.png"), "https://example.com/a.png");
  for (const wrong of ["a.png", "javascript:alert(1)", "file:///etc/passwd", "hello", ""]) assert.equal(addressOf(wrong), null, wrong);
});

test("a picture is linked by its name only where the name leads to it", async () => {
  const vault = ["Attachments/a.png", "Covers/a.png", "Covers/b.png"];
  const resolve = async (target: string) => { const path = vault.find((each) => each === target || each.endsWith(`/${target}`)); return path ? { path } : null; };
  assert.equal(await linkToPicture("Covers/b.png", resolve), "[[b.png]]");
  assert.equal(await linkToPicture("Covers/a.png", resolve), "[[Covers/a.png]]");
  const odd = await linkToPicture("Attachments/x [1] #2.png", resolve);
  assert.equal(odd, "/Attachments/x%20%5B1%5D%20%232.png");
  assert.deepEqual(mediaOf(odd), { kind: "file", target: odd });
});

test("a note shows the picture it has, and offers the one its type declares", () => {
  const declared = [{ key: "cover", kind: "text" }, { key: "photo", kind: "text" }];
  assert.deepEqual(mediaProperties([], declared), { cover: { key: "cover", value: null, media: null }, picture: { key: "photo", value: null, media: null } });
  assert.deepEqual(mediaProperties([["title", "x"]]), {});
  assert.equal(mediaProperties([["logo", "[[l.svg]]"], ["photo", null]], declared).picture?.key, "logo", "one that has something goes first");
  assert.deepEqual(mediaProperties([["cover", "hardback"]], declared).cover, undefined, "other words stay an ordinary property");
  assert.deepEqual(mediaProperties([["cover", ["[[a.png]]", "[[b.png]]"]]]).cover, undefined, "a list of several is not taken over");
  assert.deepEqual(mediaProperties([["poster", "#8cd9e8"]]).picture, undefined);
  assert.deepEqual(mediaProperties([], [{ key: "cover", kind: "text", choices: ["soft", "hard"] }]), {}, "a choice is no picture");
});

test("a card falls back on the note's own picture, then on the file it is about", () => {
  assert.deepEqual(ownPicture('---\ntype: File\nfile: "[[Attachments/a.png]]"\n---\n'), { key: "file", value: "[[Attachments/a.png]]" });
  assert.deepEqual(ownPicture("---\r\nfile: '[[it''s.docx]]'\r\n---\r\n"), { key: "file", value: "[[it's.docx]]" });
  assert.deepEqual(ownPicture('---\nphoto: "[[me.jpg]]"\ncover: "#8cd9e8"\n---\n'), { key: "cover", value: "#8cd9e8" });
  assert.equal(ownPicture("---\ncover:\nfile: report\n---\ncover: x.png\n"), null);
  assert.equal(ownPicture("# No properties\n"), null);
});

test("a cover or a picture can go to any note, and over nothing that is there", () => {
  assert.equal(mediaPropertyFor("cover", [["type", "Note"]])?.key, "cover");
  assert.equal(mediaPropertyFor("cover", [["cover", "frostflake:dusk"]])?.key, "cover");
  const taken = mediaPropertyFor("picture", [["Picture", 12]]);
  assert.ok(taken && taken.key !== "picture" && taken.value === null);
  assert.notEqual(mediaPropertyFor("cover", [], [{ key: "cover", kind: "number" }])?.key, "cover");
});
