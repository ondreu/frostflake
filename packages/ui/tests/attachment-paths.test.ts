import assert from "node:assert/strict";
import { test } from "node:test";
import { hasScheme, imageSrcToVaultPath, isImageName, isRemoteSource } from "../src/attachment-paths.ts";

test("remote and scheme sources are never vault paths", () => {
  assert.equal(imageSrcToVaultPath("Daily/n.md", "https://example.invalid/x.png"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", "//example.invalid/x.png"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", "data:image/png;base64,AAAA"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", "blob:https://x/1"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", "file:///etc/passwd"), null);
  assert.ok(isRemoteSource("HTTPS://example.invalid/x.png"));
  assert.ok(!isRemoteSource("Images/a.png"));
  assert.ok(hasScheme("javascript:alert(1)"));
  assert.ok(!hasScheme("Images/a.png"));
});

test("relative sources resolve from the note's folder", () => {
  assert.equal(imageSrcToVaultPath("Daily/2026-12-05.md", "Images/c%20d.gif"), "Daily/Images/c d.gif");
  assert.equal(imageSrcToVaultPath("Daily/2026-12-05.md", "./a.png"), "Daily/a.png");
  assert.equal(imageSrcToVaultPath("Daily/2026-12-05.md", "../Images/a.png"), "Images/a.png");
  assert.equal(imageSrcToVaultPath("Daily/2026-12-05.md", "sub//x/../y.png"), "Daily/sub/y.png");
  assert.equal(imageSrcToVaultPath("n.md", "a.png"), "a.png");
});

test("a leading slash names a path from the vault root", () => {
  assert.equal(imageSrcToVaultPath("Daily/n.md", "/Images/a.png"), "Images/a.png");
});

test("sources that leave the vault, or pass a hidden folder, are rejected", () => {
  assert.equal(imageSrcToVaultPath("n.md", "../a.png"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", "../../a.png"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", ".obsidian/a.png"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", "Images/.secret/a.png"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", "%E0%A4%A"), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", ""), null);
  assert.equal(imageSrcToVaultPath("Daily/n.md", "a\0.png"), null);
});

test("image names are recognised by extension", () => {
  for (const name of ["a.png", "b.JPG", "c.jpeg", "d.gif", "e.webp", "f.avif", "g.bmp", "h.ico", "i.svg", "j.tif", "k.tiff", "l.heic", "m.heif"]) {
    assert.ok(isImageName(name), name);
  }
  assert.ok(!isImageName("doc.pdf"));
  assert.ok(!isImageName("note.md"));
});
