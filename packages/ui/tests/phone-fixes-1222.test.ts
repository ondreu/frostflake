import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { listEdit, type TextEdit } from "../src/source-tools-model.ts";

const src = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const apply = (value: string, edit: TextEdit) => value.slice(0, edit.from) + edit.text + value.slice(edit.to);

test("PR #171 review 1 (RED): the Composer keeps unsent text outside the mounted component", () => {
  const source = src("agent-dock.tsx");
  const store = source.indexOf("const composerDrafts = new Map<string, string>()");
  const composer = source.indexOf("function Composer(");
  assert.ok(store >= 0 && store < composer, "a module-level draft store lives outside Composer");
  assert.match(source, /composerDraftKey\([^)]*conversation[^)]*notePath[^)]*\)/, "the draft key includes the conversation or note");
  assert.match(source, /useState\(\(\) => readComposerDraft\(key\)\)/, "Composer restores the draft when it mounts");
  assert.match(source, /useEffect\(\(\) => \{ setTextState\(readComposerDraft\(key\)\); \}, \[key\]\)/,
    "Composer restores the draft when the conversation or note changes");
  assert.match(source, /writeComposerDraft\(key, next\)/, "typing keeps the draft in the store");
  const send = /async function send\(message = text\) \{([\s\S]*?)\n  \}/.exec(source);
  assert.ok(send, "Composer has a send function");
  assert.match(send[1], /setText\(""\)/, "sending clears the draft");
});

test("PR #171 review 2 (RED): phone capture reads its draft again when vaultKey changes", () => {
  const source = src("phone-capture.tsx");
  assert.match(source, /useEffect\(\(\) => \{\s*const saved = readDraft\(vaultKey\);\s*setDraft\(saved\);\s*setTagging\(!!saved\.tags\);\s*\}, \[vaultKey\]\);/,
    "a vaultKey change reloads the draft and tag state");
});

test("PR #171 review 2 (RED): each external folder has its own stable vaultKey", () => {
  const source = readFileSync(new URL("../../../apps/web/src/vault-app.tsx", import.meta.url), "utf8");
  assert.match(source, /vaultKey=\{vault\?\.id \?\? directory\?\.id \?\? `spike-\$\{store\.kind\}`\}/,
    "existing browser vault ids stay first, external folders use their directory id");
});

test("PR #171 review 3 (RED): line tools keep the CR of a blank CRLF line at the line end", () => {
  const value = "a\r\n\r\nb";
  const kinds = [["task", "- [ ] "], ["bullet", "- "], ["heading", "# "], ["quote", "> "]] as const;
  for (const [kind, marker] of kinds) {
    assert.equal(apply(value, listEdit(value, 3, 3, kind)), `a\r\n${marker}\r\nb`, kind);
  }
  assert.equal(apply(value, listEdit(value, 3, 3, "indent")), "a\r\n\t\r\nb", "indent");
});
