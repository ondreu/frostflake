import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { contextLinks } from "../src/context-links.ts";
import { displayDeletedRow, mergeDeleted } from "../src/deleted-model.ts";
import { cardTitle, plainSnippet } from "../src/display-copy.ts";
import { forgetTitles, learnTitles, namesVersion, readTitles, shownLink, shownName, shownPath, watchNames } from "../src/note-names.ts";
import { objectFileTitle } from "../src/object-shell-model.ts";
import { plainContext } from "../src/plain-context.ts";
import { plainLink } from "../src/base-model.ts";
import { noteLabel } from "../src/search-view.ts";
import { filterMentions } from "../src/slash-menu.ts";
import { linkedObject, noteName } from "../src/tasks-model.ts";

const PATH = "Inbox/202603070905.md";
const TITLE = "Ask Jan: what does a/b mean?";
const learn = (title: unknown = TITLE, path = PATH) => learnTitles([{ path, properties: [["title", title as string]] }]);

beforeEach(() => { forgetTitles(); });

test("a capture is called by its title wherever a note is named", () => {
  learn();
  for (const named of [shownName, noteLabel, noteName, objectFileTitle, cardTitle]) assert.equal(named(PATH), TITLE, named.name);
  assert.equal(shownPath(PATH), `Inbox/${TITLE}`);
  for (const link of ["202603070905", "Inbox/202603070905", "202603070905.md"]) assert.equal(shownLink(link), TITLE, link);
  assert.equal(shownLink("202603070905#Later"), `${TITLE}#Later`);
  assert.equal(plainLink("[[202603070905]]"), TITLE);
  assert.equal(plainLink("[[202603070905|My words]]"), "My words");
  assert.equal(plainSnippet("See [[202603070905]]."), `See ${TITLE}.`);
});

test("backlinks, links and the words around them show the title", () => {
  learn("Call the bank");
  const node = (id: string) => ({ id, name: id.split("/").pop()!.replace(".md", ""), ghost: false, tags: [], degree: 1 });
  const graph = { nodes: [node("Plan.md"), node(PATH)], edges: [{ source: 0, target: 1 }, { source: 1, target: 0 }], total: 2 } as never;
  const found = contextLinks(graph, "Plan.md");
  assert.deepEqual([...found.backlinks, ...found.outgoing].map(({ name, path }) => [name, path]), [["Call the bank", PATH], ["Call the bank", PATH]]);
  const text = "First [[202603070905]] then rest";
  assert.equal(plainContext(text, 6, 22).hit, "Call the bank");
  // A title is words, not a path or a place in a note.
  learn("The 3/4 inch, issue #5");
  assert.equal(plainContext(text, 6, 22).hit, "The 3/4 inch, issue #5");
  assert.equal(plainContext("[[202603070905#Later]]", 0, 22).hit, "The 3/4 inch, issue #5 › Later");
});

test("a capture is found by its title, and linked by its file", () => {
  learn("Call the bank");
  assert.deepEqual(filterMentions(["Plan.md", PATH], "bank"), [PATH]);
  const task = { path: PATH, object: true } as never;
  assert.equal(linkedObject("202603070905", [task]), task);
});

test("other notes keep the name of their file, whatever their title says", () => {
  learn("Something else", "Notes/Plan.md");
  assert.equal(shownName("Notes/Plan.md"), "Plan");
  assert.equal(shownPath("Notes/Plan.md"), "Notes/Plan.md");
  assert.equal(shownLink("Notes/Plan"), "Plan");
  assert.equal(shownName("Notes/202603070905.base"), "202603070905");
});

test("without a title there is only the number", () => {
  learn("  ");
  assert.equal(shownName(PATH), "202603070905");
  assert.equal(shownLink("202603070905"), "202603070905");
});

test("only a title that changed draws the lists again", () => {
  let heard = 0;
  const stop = watchNames(() => { heard += 1; });
  learn("One");
  learn("One");
  assert.equal(heard, 1);
  const before = namesVersion();
  learn("Two");
  assert.equal(shownName(PATH), "Two");
  assert.notEqual(namesVersion(), before);
  stop();
});

test("only notes named by their time are read, each once", async () => {
  const read: string[] = [];
  const host = {
    readNote: async (path: string) => { read.push(path); if (path.startsWith("Gone")) throw new Error("gone"); return { path, source: path, revision: "r" }; },
    properties: async (source: string) => ({ properties: [["title", `Title of ${source}`]] }),
  } as never;
  const paths = ["Plan.md", PATH, "Notes/202603070906 2.md", "Gone/202603070907.md"];
  await readTitles(host, paths, () => true);
  assert.deepEqual(read.sort(), paths.slice(1).sort());
  assert.equal(shownName("Notes/202603070906 2.md"), "Title of Notes/202603070906 2.md");
  read.length = 0;
  await readTitles(host, paths, () => true);
  assert.deepEqual(read, ["Gone/202603070907.md"]);
});

test("the Trash says what a capture was called", () => {
  const entry = { trashPath: `.trash/${PATH}`, originalPath: PATH, originalFolder: "Inbox", name: "202603070905.md", deletedAtMs: 1, revision: "r", title: "Call the bank" };
  assert.equal(displayDeletedRow(mergeDeleted([], [entry])[0]).name, "Call the bank");
});
