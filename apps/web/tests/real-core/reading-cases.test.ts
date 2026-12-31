// What a note says, in one list of cases that every reader must agree with.
// The core's own readers run over the same file
// (`crates/pkm-retrieval/tests/reading_cases.rs`); here it is everything in
// the app that shows, names or uses a piece of a note.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { Inline } from "../../../../packages/ui/src/units.ts";
import { realVault } from "./host.ts";

const UI = "../../../../packages/ui/src";
const { allInline, codeOf, firstPicture, inlineOf, linesOf, partsOf, propertiesOf, snippetOf, titleHeading, unitsOf, wordsOf, cellInline } = await import(`${UI}/note-parts.ts`) as typeof import("../../../../packages/ui/src/note-parts.ts");
const { outlineOf } = await import(`${UI}/outline.ts`) as typeof import("../../../../packages/ui/src/outline.ts");
const { csvFences } = await import(`${UI}/csv-fence.ts`) as typeof import("../../../../packages/ui/src/csv-fence.ts");
const { embedsIn } = await import(`${UI}/embed-places.ts`) as typeof import("../../../../packages/ui/src/embed-places.ts");
const { readTokens } = await import(`${UI}/markdown-source-highlight.ts`) as typeof import("../../../../packages/ui/src/markdown-source-highlight.ts");

type Link = { kind: "wiki" | "embed" | "link" | "image"; target: string; alias?: string; subpath?: string };
type Expect = {
  properties?: Record<string, unknown>; title?: string; headings?: { level: number; text: string }[]; links?: Link[]; tags?: string[];
  tasks?: { mark: string; text: string }[]; tables?: string[][][]; fences?: { info: string; code: string }[]; pictures?: string[];
};
const cases = JSON.parse(readFileSync(new URL("../../../../crates/pkm-retrieval/tests/fixtures/reading-cases.json", import.meta.url), "utf8")) as { name: string; source: string; expect: Expect }[];
const { host } = await realVault({});

/** Runs over every case and names each that reads another way. */
function agree(part: string, check: (source: string, expect: Expect) => Promise<void>) {
  test(`the app reads as the core does: ${part}`, async (context) => {
    for (const { name, source, expect } of cases) await context.test(name, () => check(source, expect));
  });
}

const pieces = async (source: string) => (await partsOf(host, source)).flatMap(({ unit }) => allInline(inlineOf(unit)));

agree("properties", async (source, expect) => {
  const { properties } = await host.properties(source);
  assert.deepEqual(Object.fromEntries(properties ?? []), expect.properties ?? {});
  assert.equal(!!await propertiesOf(host, source).then((text) => text.replace(/^\uFEFF/, "")), !!expect.properties);
});

agree("the title and the outline", async (source, expect) => {
  const units = await unitsOf(host, source);
  assert.equal(titleHeading(units), expect.title ?? null);
  const outline = outlineOf(units, source);
  assert.deepEqual(outline.map(({ level, text }) => ({ level, text })), expect.headings ?? []);
  // Each stands where the Source field has it.
  const field = source.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  for (const { offset, text } of outline) assert.ok(field.slice(offset).replace(/[\\*`[\]]/g, "").includes(text.split(" ")[0].replace(/[\\*`[\]]/g, "")), text);
});

agree("links and tags", async (source, expect) => {
  const found = await pieces(source);
  const whole = ({ target, subpath }: Link) => subpath === undefined ? target : `${target}#${subpath}`;
  const links = found.flatMap((node: Inline) => node.t === "wikilink" ? [`wiki ${node.target}`] : node.t === "embed" ? [`embed ${node.target}`]
    : node.t === "link" ? [`link ${node.href}`] : node.t === "image" ? [`image ${node.src}`] : []);
  assert.deepEqual(links, (expect.links ?? []).map((link) => `${link.kind} ${whole(link)}`));
  for (const node of found) if (node.t === "wikilink" || node.t === "embed") {
    const { alias } = expect.links!.find((link) => whole(link) === node.target)!;
    if (alias && !/^\d+$/.test(alias)) assert.equal(node.label, alias);
  }
  assert.deepEqual(found.flatMap((node) => node.t === "tag" ? [node.tag] : []), expect.tags ?? []);
});

agree("pictures", async (source, expect) => {
  assert.deepEqual((await embedsIn(host, source)).map(({ target }) => target), (expect.links ?? []).filter(({ kind }) => kind === "embed" || kind === "image")
    .map(({ target, subpath }) => subpath ? `${target}#${subpath}` : target));
  const first = firstPicture(await partsOf(host, source), source);
  assert.equal(!!first, !!expect.pictures);
  if (first) assert.ok(first.includes(expect.pictures![0]), first);
});

agree("tasks", async (source, expect) => {
  const units = (await partsOf(host, source)).filter(({ unit }) => unit.task);
  assert.deepEqual(units.map(({ unit }) => unit.task!.mark), (expect.tasks ?? []).map(({ mark }) => mark));
  // The Tasks list and a card say the same of them.
  const tasks = (await (await realVault({ "A.md": source })).host.listTasks!({ globalFilter: "" })).sort((one, other) => one.start_byte - other.start_byte);
  const { plainTitle } = await import(`${UI}/tasks-model.ts`) as typeof import("../../../../packages/ui/src/tasks-model.ts");
  assert.deepEqual(tasks.map((task) => plainTitle(task)), (expect.tasks ?? []).map(({ text }) => text));
  assert.deepEqual(units.map(({ unit }) => wordsOf(unit.inline)), (expect.tasks ?? []).map(({ text }) => text));
});

agree("tables and code", async (source, expect) => {
  const parts = await partsOf(host, source), top = parts.filter(({ depth }) => !depth);
  const cells = parts.filter(({ unit }) => unit.kind === "table").map(({ unit }) => unit.cells.map((row) => row.map((cell) => wordsOf(cellInline(cell.inline)))));
  assert.deepEqual(cells, expect.tables ?? []);
  const fences = top.filter(({ unit }) => unit.kind === "fence").map(({ unit }) => codeOf(unit, source));
  assert.deepEqual(fences, expect.fences ?? []);
  assert.deepEqual(csvFences(source, await unitsOf(host, source)).length, (expect.fences ?? []).filter(({ info }) => /^(csv|tsv)$/.test(info)).length);
});

agree("cards never show Markdown or what is hidden", async (source, expect) => {
  const words = await snippetOf(host, source, { limit: 10_000 });
  for (const { text } of expect.headings ?? []) assert.ok(words.includes(text), text);
  for (const { text } of expect.tasks ?? []) assert.ok(words.includes(text), text);
  assert.doesNotMatch(words, /%%|<!--|\]\]\(|^---/);
  for (const { code } of expect.fences ?? []) for (const line of code.split("\n")) if (line.length > 12) assert.ok(!words.includes(line), line);
  assert.equal(linesOf(await partsOf(host, source)).some(({ kind }) => kind === "code"), false);
});

agree("the Source view's colours change no text", async (source, expect) => {
  const tokens = await readTokens(host, source);
  assert.equal(tokens.map(({ text }) => text).join(""), source);
  assert.deepEqual(tokens.filter(({ kind }) => kind === "tag").map(({ text }) => text.slice(1)), expect.tags ?? []);
});
