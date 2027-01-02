import assert from "node:assert/strict";
import { test } from "node:test";
import { SPELL_LANGUAGES } from "../src/spell-languages.ts";
import { isTaught, readSpelling, speaksOf, spellingText, wordsIn } from "../src/spell-words.ts";

const words = (text: string) => wordsIn(text).map((word) => word.text);

test("what is a word, and where it stands", () => {
  assert.deepEqual(wordsIn("Dobrý  den, světe!"), [{ from: 0, to: 5, text: "Dobrý" }, { from: 7, to: 10, text: "den" }, { from: 12, to: 17, text: "světe" }]);
  assert.deepEqual(words("don't l’été modro-bílý - 'quoted' “slova”"), ["don't", "l’été", "modro-bílý", "quoted", "slova"]);
});

test("names of code, addresses, tags and shortcuts are no words", () => {
  assert.deepEqual(words("See https://example.com/some-page and www.example.org, me@example.com or src/main/file.ts."), ["See", "and", "or"]);
  assert.deepEqual(words("#tagged @someone NATO iPhone camelCase abc123 4th snake_case a I node.js v2"), []);
  assert.deepEqual(words("plain #tag/below words"), ["plain", "words"]);
});

test("a language answers only for its own script", () => {
  assert.equal(speaksOf("Cyrl", "привет"), true);
  assert.equal(speaksOf("Cyrl", "hello"), false);
  assert.equal(speaksOf(undefined, "hello"), true);
  assert.equal(speaksOf(undefined, "привет"), false);
});

test("the vault keeps its languages and words, and what another version wrote", () => {
  assert.deepEqual(readSpelling(null), { languages: [], words: [] });
  for (const bad of ["{oops", "[]", '{"languages":5,"words":[1,""]}']) assert.deepEqual(readSpelling(bad), { languages: [], words: [] }, bad);
  const text = spellingText('{"version":1,"later":true,"languages":["cs"],"words":["Žofín"]}', { words: ["Žofín", "Anna", "Anna"] });
  assert.deepEqual(JSON.parse(text), { version: 1, later: true, languages: ["cs"], words: ["Anna", "Žofín"] });
  assert.throws(() => spellingText("{oops", { words: [] }));
  const taught = new Set(["snowbox", "Žofín"]);
  assert.ok(isTaught(taught, "Snowbox") && isTaught(taught, "Žofín") && !isTaught(taught, "žofín"));
});

test("each language has a pinned dictionary", () => {
  for (const { id, version, aff, dic, license, size } of SPELL_LANGUAGES) {
    assert.match(version, /^\d+\.\d+\.\d+$/, id);
    assert.match(aff + dic, /^[0-9a-f]{128}$/, id);
    assert.ok(license && size > 10_000, id);
  }
  assert.equal(new Set(SPELL_LANGUAGES.map(({ id }) => id)).size, SPELL_LANGUAGES.length);
});
