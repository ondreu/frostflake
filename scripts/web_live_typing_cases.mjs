// Writing in a note that another device writes in at the same time. The other
// device is a second writer on the same store, told to the page as sync tells
// it (scripts/desktop_live_typing.mjs does the same with two real apps).
import assert from "node:assert/strict";

/** Another device writes `words` one by one behind `after`, every `every` ms or so. */
function other(r, after, words, every = 260) {
  return r.page.evaluate(async ([path, after, words, every]) => {
    const { host } = window.pkmSpike;
    let behind = after;
    for (const word of words) {
      await new Promise((done) => setTimeout(done, every * (0.4 + Math.random() * 1.2)));
      for (;;) {
        const { source, revision } = await host.readNote(path);
        const at = source.indexOf(behind);
        if (at < 0) throw new Error(`${behind} is gone from ${source}`);
        const start = new TextEncoder().encode(source.slice(0, at + behind.length)).length;
        try {
          await host.editNote({ path, revision, patches: [{ startByte: start, endByte: start, replacement: ` ${word}` }] });
          break;
        } catch (error) { if (error?.kind !== "conflict") throw error; }
      }
      behind = word;
      window.pkmSpike.reread();
    }
  }, [r.path, after, words, every]);
}

/** The other device changes one text into another; the page does not hear of it. */
const replace = (r, from, to) => r.page.evaluate(async ([path, from, to]) => {
  const { host } = window.pkmSpike;
  for (;;) {
    const { source, revision } = await host.readNote(path);
    const startByte = new TextEncoder().encode(source.slice(0, source.indexOf(from))).length;
    try {
      await host.editNote({ path, revision, patches: [{ startByte, endByte: startByte + new TextEncoder().encode(from).length, replacement: to }] });
      break;
    } catch (error) { if (error?.kind !== "conflict") throw error; }
  }
}, [r.path, from, to]);

/** Selects from `from` characters into the paragraph that holds `text`, or puts the caret there. */
const select = async (r, text, from, to = from) => {
  await r.page.locator(".preview .ProseMirror").focus();
  await r.page.evaluate(([text, from, to]) => {
    const p = [...document.querySelectorAll(".preview .ProseMirror p")].find((p) => p.textContent.includes(text));
    const at = p.textContent.indexOf(text);
    getSelection().setBaseAndExtent(p.firstChild, at + from, p.firstChild, at + to);
  }, [text, from, to]);
  await r.wait(60);
};
/** Opens Source view with the caret behind `text`. */
const source = async (r, text) => {
  await r.page.getByLabel("View options").click();
  await r.page.getByRole("button", { name: "Source", exact: true }).click();
  const field = r.page.locator(".source-input");
  await field.waitFor();
  await field.evaluate((node, text) => { node.focus(); const at = node.value.indexOf(text) + text.length; node.setSelectionRange(at, at); }, text);
};
const banners = (r) => r.page.locator(".banner").allInnerTexts();
const type = (r, text, delay = 70) => r.page.keyboard.type(text, { delay });
const words = (name, count) => Array.from({ length: count }, (_unused, i) => `${name}${i + 10}`);
const NOTE = "# Plan\n\nFirst.\n\nThe middle stays.\n\nLast.\n";

export const cases = [
  ...[1, 2, 3].flatMap((run) => [
    {
      name: `live: writing at the start of a paragraph while its end grows (${run})`,
      notes: { "P.md": NOTE },
      async run(r) {
        await r.note("P.md");
        await select(r, "The middle", 0);
        const theirs = words("theirs", 14);
        const mine = "Mine at the start of the line, going on and on. ";
        await Promise.all([other(r, "The middle stays.", theirs, 200 + run * 40), type(r, mine, 60 + run * 10)]);
        await r.saved(NOTE.replace("The middle stays.", `${mine}The middle stays. ${theirs.join(" ")}`));
        assert.deepEqual(await banners(r), []);
        await type(r, "Here. ");
        await r.saved(NOTE.replace("The middle stays.", `${mine}Here. The middle stays. ${theirs.join(" ")}`), "the caret stayed");
      },
    },
    {
      name: `live: writing at one place at once keeps every word (${run})`,
      notes: { "P.md": NOTE },
      async run(r) {
        await r.note("P.md");
        await select(r, "The middle stays.", 17);
        const [mine, theirs] = [words("mine", 14), words("theirs", 14)];
        await Promise.all([other(r, "The middle stays.", theirs, 180 + run * 50), type(r, ` ${mine.join(" ")}`, 50 + run * 15)]);
        await r.wait(2000);
        const now = await r.source();
        const found = now.split(/\s+/);
        for (const word of [...mine, ...theirs]) assert.equal(found.filter((each) => each === word).length, 1, `${word} in ${now}`);
        assert.deepEqual(await banners(r), []);
      },
    },
  ]),
  // A slow device: every key falls into a merge that is still being written.
  // "t" and "th" are also how the other's words begin.
  ...["mine", "that"].map((word) => ({
    name: `live: writing at one place at once keeps every letter while saves are slow (${word})`,
    notes: { "P.md": NOTE },
    async run(r) {
      await r.note("P.md");
      await r.page.evaluate(() => {
        const { host } = window.pkmSpike;
        const { editNote } = host;
        host.editNote = async (request) => {
          if (!/^ theirs/.test(request.patches[0]?.replacement ?? "")) await new Promise((done) => setTimeout(done, 90));
          return editNote.call(host, request);
        };
      });
      await select(r, "The middle stays.", 17);
      const [mine, theirs] = [words(word, 14), words("theirs", 14)];
      await Promise.all([other(r, "The middle stays.", theirs, 230), type(r, ` ${mine.join(" ")}`, 45)]);
      await r.wait(2500);
      const now = await r.source();
      const found = now.split(/\s+/);
      for (const each of [...mine, ...theirs]) assert.equal(found.filter((one) => one === each).length, 1, `${each} in ${now}`);
      assert.deepEqual(await banners(r), []);
    },
  })),
  {
    // As when a task becomes a link to its object while one types on.
    name: "live: what is written below a block stays below the one that takes its place",
    notes: { "P.md": "# Plan\n\nFirst.\n\nThe middle goes.\n" },
    async run(r) {
      await r.note("P.md");
      await select(r, "The middle goes.", 16);
      await r.page.keyboard.press("Enter");
      await type(r, "Mine, not saved yet", 5);
      await replace(r, "The middle goes.", "[[Another one]]");
      await r.page.evaluate(() => window.pkmSpike.reread());
      await type(r, ", and going on.", 40);
      await r.saved("# Plan\n\nFirst.\n\n[[Another one]]\n\nMine, not saved yet, and going on.\n");
      assert.deepEqual(await banners(r), []);
    },
  },
  {
    name: "live: what is typed without a pause is saved as it is written",
    notes: { "P.md": NOTE },
    async run(r) {
      await r.note("P.md");
      await select(r, "First.", 6);
      const typing = type(r, " word".repeat(16), 60);
      typing.catch(() => {}); // a failed check below ends the case first
      await r.wait(2600);
      assert.match(await r.source(), /First\. word word/, "saved in the middle of typing");
      await typing;
      await r.saved(NOTE.replace("First.", `First.${" word".repeat(16)}`));
    },
  },
  {
    name: "live: the selection stays on its words, and undo takes back only one's own",
    notes: { "P.md": NOTE },
    async run(r) {
      await r.note("P.md");
      await select(r, "The middle stays.", 17);
      await type(r, " Mine.");
      await r.saved(NOTE.replace("stays.", "stays. Mine."));
      await select(r, "middle stays", 0, 12);
      await other(r, "First.", ["above", "more"], 60);
      await other(r, "Mine.", ["behind"], 60);
      await r.shows(["h1:Plan", "paragraph:First. above more", "paragraph:The middle stays. Mine. behind", "paragraph:Last."]);
      assert.equal(await r.page.evaluate(() => getSelection().toString()), "middle stays");
      await r.page.keyboard.press("Control+z");
      await r.saved("# Plan\n\nFirst. above more\n\nThe middle stays. behind\n\nLast.\n");
      await r.page.keyboard.press("Control+Shift+z");
      await r.saved("# Plan\n\nFirst. above more\n\nThe middle stays. Mine. behind\n\nLast.\n");
    },
  },
  ...[false, true].map((phone) => ({
    name: `live: one word changed two ways waits for an answer while writing goes on (${phone ? "phone" : "desktop"})`,
    phone,
    notes: { "P.md": NOTE },
    async run(r) {
      await r.note("P.md");
      await select(r, "middle", 0, 6);
      // The other device was first; this one has not heard of it when it saves.
      await replace(r, "middle", "heart");
      await type(r, "centre", 20);
      const banner = r.page.locator(".draft-conflict");
      await banner.waitFor();
      assert.match(await banner.innerText(), /The centre stays\./);
      await select(r, "Last.", 5);
      await type(r, " And on.");
      await select(r, "The heart stays.", 16);
      await type(r, " Beside it.");
      const now = NOTE.replace("middle", "heart").replace("stays.", "stays. Beside it.").replace("Last.", "Last. And on.");
      await r.saved(now);
      await r.wait(1500);
      assert.match(await banner.innerText(), /The centre stays\./, "typing on does not take the held text away");
      await r.shot(`live-conflict-${phone ? "phone" : "desktop"}`);
      await banner.getByRole("button", { name: "Keep mine" }).click();
      await r.saved(now.replace("heart", "centre"), "my word, and what was written since");
      await banner.waitFor({ state: "detached" });
    },
  })),
  {
    name: "live: a word being composed (IME, phone keyboards) is finished before a change to its paragraph shows",
    notes: { "P.md": NOTE },
    async run(r) {
      await r.note("P.md");
      await select(r, "The middle", 0);
      const keys = await r.page.context().newCDPSession(r.page);
      for (const text of ["ni", "nih", "nihon"]) await keys.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
      await other(r, "The middle stays.", ["theirs10", "theirs11"], 60);
      await other(r, "First.", ["elsewhere"], 60);
      await r.wait(1500);
      await keys.send("Input.imeSetComposition", { text: "nihongo", selectionStart: 7, selectionEnd: 7 });
      await keys.send("Input.insertText", { text: "Japanese " });
      await r.saved(NOTE.replace("First.", "First. elsewhere").replace("The middle stays.", "Japanese The middle stays. theirs10 theirs11"));
      assert.deepEqual(await banners(r), []);
      await type(r, "words. ");
      await r.saved(NOTE.replace("First.", "First. elsewhere").replace("The middle stays.", "Japanese words. The middle stays. theirs10 theirs11"), "the caret stayed");
    },
  },
  {
    name: "live: Source view keeps its caret and both texts",
    notes: { "P.md": NOTE },
    async run(r) {
      await r.note("P.md");
      await source(r, "stays.");
      const mine = " Written in the source, on and on.";
      await Promise.all([other(r, "First.", words("theirs", 8), 250), type(r, mine)]);
      const wanted = NOTE.replace("First.", `First. ${words("theirs", 8).join(" ")}`).replace("stays.", `stays.${mine}`);
      await r.saved(wanted);
      await other(r, "theirs17", ["quiet"], 20);
      await r.wait(300);
      await type(r, " End.");
      await r.saved(wanted.replace("theirs17", "theirs17 quiet").replace(mine, `${mine} End.`), "the caret stayed");
      assert.deepEqual(await banners(r), []);
    },
  },
  {
    name: "live: Source view is never in conflict with its own slow saves",
    notes: { "P.md": NOTE },
    async run(r) {
      await r.note("P.md");
      await source(r, "stays.");
      await r.page.evaluate(() => {
        const { host } = window.pkmSpike;
        const { editNote } = host;
        host.editNote = async (request) => { await new Promise((done) => setTimeout(done, 1900)); return editNote.call(host, request); };
      });
      const mine = " One person writes on and on while every save takes its time, and nobody else is here.";
      await type(r, mine);
      await r.wait(6500);
      assert.equal(await r.source(), NOTE.replace("stays.", `stays.${mine}`));
      assert.deepEqual(await banners(r), []);
    },
  },
  {
    name: "live: Source view merges two places of one line",
    notes: { "P.md": NOTE },
    async run(r) {
      await r.note("P.md");
      await source(r, "stays.");
      const mine = " Mine at its end, on and on.";
      await Promise.all([other(r, "The", words("theirs", 8), 250), type(r, mine)]);
      await r.saved(NOTE.replace("The middle stays.", `The ${words("theirs", 8).join(" ")} middle stays.${mine}`));
      assert.deepEqual(await banners(r), []);
    },
  },
];
