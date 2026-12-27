// A formula in a long note of lists and wikilinks, by real keys and clicks: whatever is done to it, no other
// block of the note may change by a byte (December 27, 2026: Enter on a clicked formula put a line end into nearly every block).
// Four parts: what a person does to a formula, the guard that refuses a save when the editor has lost track
// of its blocks, what becomes of the text of a refused save, and random editing with every block that was not touched compared byte for byte.
//
//   node scripts/web_formula_safety_probe.mjs [--browser chromium|webkitgtk] [--part cases|guard|refusal|random] [--seeds 1,3,10,12] [--steps 40]
//
// webkitgtk is the engine of the Linux app: MiniBrowser through WebKitWebDriver (webkit2gtk-driver), under a display.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { browserType, serve } from "./block_editor_rig.mjs";

const option = (name, fallback) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback;
const engine = option("--browser", "chromium");
const part = option("--part");
const SEEDS = option("--seeds", "1,3,10,12").split(",").map(Number);
const STEPS = Number(option("--steps", "40"));
const MINIBROWSER = process.env.PROBE_MINIBROWSER ?? "/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser";
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const FORMULA = String.raw`\begin{cases} {^{\sum_{\lim_{ \to }\begin{pmatrix} {\left( {\tau \sigma \varphi \gamma \mathbb{C}\tfrac{1}{3}} \right)} & {} \\ {} & {} \end{pmatrix}}^{}}} & {} \\ {} & {} \end{cases}`;

/** Blocks of a note, each with a name of its own (`b012`) in sight, and the blank lines between them. */
function note(parts, first = 1) {
  let at = first;
  const n = () => `b${String(at++).padStart(3, "0")}`;
  const link = (id) => `[[People/Ada Example ${id}|A person ${id}]]`;
  const list = (lines) => lines.join("\n");
  const groups = [];
  for (let i = 0; i < parts; i += 1) groups.push(`## Part ${n()}`,
    list([`- ${link(n())}`, `- ${link(n())}, met in spring`, `  - ${link(n())}`, `  - ${link(n())} and **more** words`, `- ${link(n())}`]),
    `A paragraph ${n()} with [[Places/Lodge by the lake|Lodge]], *slanted* and \`code\` words.`,
    list([`1. ${link(n())}`, `2. ${link(n())}`, `3. příliš žluť 😀 ${n()}`]),
    `$$\nx_{${n()}} = 1\n$$`, `> A quote ${n()} with [[Topics/Delta|Delta]].`, `Last line ${n()}, [[Projects/Winter plan]].`);
  return `# Synthetic note\n\n${groups.join("\n\n")}\n`;
}

// ---- One page in either engine -------------------------------------------------

const CODES = { Enter: "\uE007", Escape: "\uE00C", Backspace: "\uE003", Delete: "\uE017", Mod: "\uE009", Shift: "\uE008", Tab: "\uE004", End: "\uE010", Home: "\uE011",
  ArrowUp: "\uE013", ArrowDown: "\uE015", ArrowLeft: "\uE012", ArrowRight: "\uE014" };

async function chromium(url) {
  const browser = await browserType("chromium").launch();
  return { close: () => browser.close(), async page() {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    await page.goto(url);
    return {
      js: (code, ...args) => page.evaluate(([code, args]) => (0, eval)(`(${code})`)(...args), [code, args]),
      reload: () => page.reload(),
      press: async (...keys) => { for (const key of keys) await page.keyboard.press(key.replace("Mod", "ControlOrMeta")); },
      type: (text) => page.keyboard.type(text),
      click: (x, y, times = 1) => page.mouse.click(x, y, { clickCount: times }),
    };
  } };
}

async function webkitgtk(url) {
  const port = 4500 + process.pid % 400;
  const driver = spawn("WebKitWebDriver", [`--port=${port}`], { stdio: "ignore" });
  const ask = async (method, path, body) => {
    const answer = await (await fetch(`http://127.0.0.1:${port}${path}`, { method, body: body && JSON.stringify(body) })).json();
    if (answer.value?.error) throw new Error(`${path}: ${answer.value.message}`);
    return answer.value;
  };
  await sleep(800);
  const { sessionId, capabilities } = await ask("POST", "/session", { capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary: MINIBROWSER, args: ["--automation"] } } } });
  console.log(`${capabilities.browserName} ${capabilities.browserVersion}`);
  const at = `/session/${sessionId}`;
  await ask("POST", `${at}/window/rect`, { width: 1400, height: 900 });
  // WebKitGTK keeps no files for a page of this kind: the vault is in IndexedDB.
  await ask("POST", `${at}/url`, { url: url.replace("store=opfs", "store=indexeddb") });
  const act = (actions) => ask("POST", `${at}/actions`, { actions: [actions] });
  const press = async (...keys) => {
    const actions = [];
    for (const key of keys) {
      const chord = key.split("+").map((each) => CODES[each] ?? each);
      actions.push(...chord.map((value) => ({ type: "keyDown", value })), ...chord.reverse().map((value) => ({ type: "keyUp", value })));
    }
    await act({ type: "key", id: "keys", actions });
  };
  const page = {
    js: async (code, ...args) => {
      const answer = await ask("POST", `${at}/execute/async`, { args, script: `const done = arguments[arguments.length - 1];
        (async () => (${code})(...Array.from(arguments).slice(0, -1)))().then((value) => done({ value }), (error) => done({ error: String(error) }));` });
      if (answer.error) throw new Error(answer.error);
      return answer.value;
    },
    reload: () => ask("POST", `${at}/refresh`, {}),
    press, type: (text) => press(...text),
    click: (x, y, times = 1) => act({ type: "pointer", id: "mouse", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", x: Math.round(x), y: Math.round(y) },
      ...Array.from({ length: times }, () => [{ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }]).flat()] }),
  };
  return { close: async () => { await ask("DELETE", at).catch(() => {}); driver.kill(); }, page: async () => page };
}

/** The app in a page, with its notes. */
class App {
  constructor(page) { Object.assign(this, page); }
  static async open(engine, notes) {
    const app = new App(await engine.page());
    const ready = () => app.until("() => !!window.pkmSpike", "the app");
    await ready();
    await app.js(`async (files) => { for (const [path, text] of files) await window.pkmSpike.store.put(path, new TextEncoder().encode(text)); }`, Object.entries(notes));
    await app.reload();
    await sleep(300);
    await ready();
    // Every write of a note takes as long as the test says.
    await app.js(`() => { const { store } = window.pkmSpike; const edit = store.edit.bind(store); window.slow = 0; window.writes = 0;
      store.edit = async (request) => { window.writes += 1; await new Promise((done) => setTimeout(done, window.slow)); return edit(request); }; }`);
    return app;
  }
  async until(code, what, ...args) {
    for (let tries = 0; tries < 200; tries += 1) {
      if (await this.js(code, ...args).catch(() => false)) return;
      await sleep(50);
    }
    throw new Error(`waited for ${what}`);
  }
  async note(path) {
    this.path = path;
    const button = `nav[aria-label="Files"] button[title="${path}"]`;
    await this.until("(at) => !!document.querySelector(at)", `the file ${path}`, button);
    await this.js("(at) => { window.slow = 0; document.querySelector(at).click(); }", button);
    await this.until(`(path) => !!document.querySelector('.note-header[data-path="' + path + '"]') && document.querySelectorAll(".preview .ProseMirror > *").length > 10`, `the note ${path}`, path);
    await sleep(150);
  }
  source() { return this.js("async (path) => new TextDecoder().decode((await window.pkmSpike.store.read(path)).bytes)", this.path); }
  slow(ms) { return this.js("(ms) => { window.slow = ms; }", ms); }
  /** The note once nothing changes any more. */
  async settled() {
    await this.slow(0);
    let last = null;
    for (let same = 0; same < 6;) {
      await sleep(250);
      const now = await this.source();
      same = now === last ? same + 1 : 0;
      last = now;
    }
    return last;
  }
  /** The caret in a block, at its end or `back` characters before it. */
  async caret(index, back = 0) {
    await this.js(`(index, back) => {
      const block = document.querySelectorAll(".preview .ProseMirror > *")[index];
      block.scrollIntoView({ block: "center" });
      const host = block.querySelector("h1,h2,h3,h4,h5,h6,p,.u-text,blockquote,code") ?? block;
      document.querySelector(".preview .ProseMirror").focus();
      const range = document.createRange();
      range.selectNodeContents(host);
      range.collapse(false);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }`, index, back);
    await sleep(40);
    for (let i = 0; i < back; i += 1) await this.press("ArrowLeft");
  }
  /** The middle of an element on the page, scrolled into sight; null when there is none. */
  spot(selector, n = 0) {
    return this.js(`(selector, n) => { const found = document.querySelectorAll(selector)[n]; if (!found) return null;
      found.scrollIntoView({ block: "center" }); const box = found.getBoundingClientRect(); return [box.left + box.width / 2, box.top + box.height / 2]; }`, selector, n);
  }
  async clickOn(selector, n = 0, times = 1) {
    const at = await this.spot(selector, n);
    if (at) await this.click(...at, times);
    await sleep(60);
    return at !== null;
  }
  has(selector) { return this.js("(selector) => !!document.querySelector(selector)", selector); }
  formulas() { return this.js(`() => document.querySelectorAll('.preview [data-unit="math_block"]').length`); }
  async field() { await this.until(`() => document.activeElement?.matches(".block-source textarea")`, "the formula field"); }
  fill(text) {
    return this.js(`(text) => { const field = document.querySelector(".block-source textarea"); if (!field) return;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true })); }`, text);
  }
  /** The formula put under a block through the menu, its field closed again. */
  async insert(index, formula = FORMULA) {
    await this.caret(index);
    await this.press("Enter");
    await this.type("/math");
    await sleep(250);
    await this.press("Enter");
    await this.field();
    await this.fill(formula);
    await sleep(50);
    await this.press("Escape");
    await this.until(`() => !document.querySelector(".block-source")`, "the closed field");
  }
  banners() { return this.js(`() => Array.from(document.querySelectorAll(".preview .banner"), (each) => each.innerText)`); }
}

/** The formula last put in: the one without a name. */
const OWN = ".mine";
const mark = (app) => app.js(`() => { document.querySelectorAll(".mine").forEach((each) => each.classList.remove("mine"));
  for (const each of document.querySelectorAll('.preview [data-unit="math_block"]')) if (!/b\\d{3}/.test(each.textContent)) each.classList.add("mine"); }`);

// ---- What a person does to a formula ------------------------------------------------

const NOTE = note(4);
/** `NOTE` with something under its first heading. */
const under = (text) => NOTE.replace("## Part b001\n\n", (head) => head + text);
const block = (formula) => `$$\n${formula}\n$$\n\n`;
const AT = 1;
const chosen = async (app) => { await mark(app); await app.clickOn(OWN); };
const backs = async (app, count, pause = 0) => { for (let i = 0; i < count; i += 1) { await app.press("Backspace"); if (pause) await sleep(pause); } };
const openField = async (app) => { await mark(app); await app.clickOn(`${OWN} .u-math-display`, 0, 2); await app.field(); await app.press("Mod+End"); };
CODES["Mod+End"] = CODES.End;
const cases = [
  ["Enter on the clicked formula", async (app) => { await chosen(app); await app.press("Enter"); }, under(block(FORMULA))],
  ["Enter on the clicked formula, then words", async (app) => { await chosen(app); await app.press("Enter"); await app.type("new"); }, under(`${block(FORMULA)}new\n\n`)],
  ["Enter twice, then words", async (app) => { await chosen(app); await app.press("Enter", "Enter"); await sleep(1300); await app.type("new"); await sleep(1300); await app.type("er"); }, null],
  ["Enter on the clicked formula during a slow save", async (app) => { await app.caret(AT, 0); await app.type(" typed"); await app.slow(900); await sleep(1100); await chosen(app); await app.press("Enter"); await app.type("new"); },
    under(`${block(FORMULA)}new\n\n`).replace("Part b001", "Part b001 typed")],
  ["Backspace on the clicked formula", async (app) => { await chosen(app); await app.press("Backspace"); }, NOTE],
  ["Delete on the clicked formula", async (app) => { await chosen(app); await app.press("Delete"); }, NOTE],
  ["Backspace, then taken back", async (app) => { await chosen(app); await app.press("Backspace"); await sleep(400); await app.press("Mod+z"); }, under(block(FORMULA))],
  ["the formula's end deleted by characters", async (app) => { await openField(app); await backs(app, 5); await app.press("Escape"); }, under(block(FORMULA.slice(0, -5)))],
  ["deleted by characters during saves", async (app) => { await app.slow(400); for (let i = 0; i < 3; i += 1) { await openField(app); await backs(app, 2, 60); await app.press("Escape"); await app.until(`() => !document.querySelector(".block-source")`, "the closed field"); } }, under(block(FORMULA.slice(0, -6)))],
  ["emptied in the field", async (app) => { await openField(app); await app.press("Mod+a", "Backspace", "Escape"); }, null],
  ["the formula and the blocks beside it", async (app) => { await chosen(app); await app.press("Shift+ArrowDown", "Shift+ArrowDown", "Backspace"); }, null],
  ["other blocks deleted while the field is open", async (app) => { await openField(app); await backs(app, 1); await app.caret(AT + 3); await app.press("Shift+ArrowDown", "Shift+ArrowDown", "Backspace"); }, null],
  ["the whole note, then taken back", async (app) => { await chosen(app); await app.press("Mod+a", "Backspace"); await sleep(1300); await app.press("Mod+z"); }, under(block(FORMULA))],
  ["the whole note under its title", async (app) => { await chosen(app); await app.press("Mod+a", "Delete"); }, "# Synthetic note\n"],
];

/** The blocks of `was` that are not in `touched`, with the bytes between neighbours, each once and in its order. */
function untouched(was, now, touched, what) {
  const spans = [];
  const units = was.match(/\$\$\n[^]*?\n\$\$|[^\n]+/g);
  let at = 0;
  for (const text of units) {
    const start = was.indexOf(text, at);
    at = start + text.length;
    const name = /b\d{3}/.exec(text)?.[0];
    if (!name || touched.has(name)) { spans.push(null); continue; }
    const last = spans.at(-1);
    if (last) last.end = at; else spans.push({ start, end: at, name });
  }
  let from = 0;
  for (const span of spans) {
    if (!span) continue;
    const text = was.slice(span.start, span.end);
    const found = now.indexOf(text, from);
    if (found < 0) assert.fail(`${what}: blocks nobody touched changed, from ${span.name}\n  was ${JSON.stringify(text)}\n  now ${JSON.stringify(now)}`);
    from = found + text.length;
  }
}

async function runCases(engine, only) {
  const picked = cases.filter((_each, i) => only(i));
  const app = await App.open(engine, Object.fromEntries(picked.map((_each, i) => [`case${i}.md`, NOTE])));
  for (const [i, [name, run, want]] of picked.entries()) {
    await app.note(`case${i}.md`);
    await app.insert(AT);
    assert.equal(await app.settled(), under(block(FORMULA)), `${name}: the formula put in`);
    await run(app);
    const now = await app.settled();
    if (want !== null) assert.equal(now, want, name);
    else untouched(NOTE, now, new Set(["b001", "b002", "b003", "b004", "b005"]), name);
    // What is written next is where the damage used to come.
    const words = await app.js(`() => Array.from(document.querySelectorAll(".preview .ProseMirror > *")).findIndex((each) => each.textContent.includes("b014"))`);
    if (words >= 0) {
      for (const letter of "xyz") { await app.caret(words); await app.type(letter); await sleep(1100); }
      assert.equal(await app.settled(), now.replace("Part b014", "Part b014xyz"), `${name}: written on`);
    }
    assert.deepEqual(await app.banners(), [], `${name}: a banner`);
    console.log(`ok ${name}`);
  }
}

// ---- The guard -----------------------------------------------------------------------

/** Takes a block from the page behind the editor's back: the state in which it wrote line ends into every block. */
const breakIt = (app, index) => app.js(`(index) => {
  const editor = document.querySelector(".preview .ProseMirror").editor;
  const { state, view } = editor;
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += state.doc.child(i).nodeSize;
  const next = state.applyInner(state.tr.delete(pos, pos + state.doc.child(index).nodeSize));
  editor.editorState = next;
  view.updateState(next);
}`, index);

/** Two neighbours change places behind the editor's back: as many blocks as before, and what is typed in one counts as the other's. */
const swapIt = (app, index) => app.js(`(index) => {
  const editor = document.querySelector(".preview .ProseMirror").editor;
  const { state, view } = editor;
  let pos = 0;
  for (let i = 0; i < index; i += 1) pos += state.doc.child(i).nodeSize;
  const [one, two] = [state.doc.child(index), state.doc.child(index + 1)];
  const next = state.applyInner(state.tr.replaceWith(pos, pos + one.nodeSize + two.nodeSize, [two, one]));
  editor.editorState = next;
  view.updateState(next);
}`, index);

async function runGuard(engine) {
  const app = await App.open(engine, { "guard.md": NOTE });
  await app.note("guard.md");
  await app.caret(1);
  await breakIt(app, 3);
  await app.type(" my own words");
  await app.until(`() => document.querySelector(".preview .banner")?.innerText.includes("my own words")`, "the banner with what was typed");
  assert.equal(await app.settled(), NOTE, "a save of an editor out of step is not written");
  assert.ok((await app.banners()).join().includes("## Part b001 my own words"), "the banner holds the block as it was typed");
  assert.ok((await app.banners()).join().includes("changed text you did not edit"), "and says why");
  // The editor is whole again: the next words are saved, and nothing else.
  await app.caret(1);
  await app.type(" again");
  assert.equal(await app.settled(), NOTE.replace("Part b001", "Part b001 again"), "writing goes on");
  // Nothing of the broken state was kept as a draft either.
  await app.reload();
  await sleep(300);
  await app.until("() => !!window.pkmSpike", "the app");
  await app.note("guard.md");
  assert.equal(await app.settled(), NOTE.replace("Part b001", "Part b001 again"), "opened again");
  console.log("ok the guard refuses a save of what was not edited, keeps the words, and goes on");
}

// ---- After a refused save ---------------------------------------------------------------

const again = async (app) => { await app.reload(); await sleep(300); await app.until("() => !!window.pkmSpike", "the app"); };
const banner = (app, text) => app.until(`(text) => document.querySelector(".preview .banner")?.innerText.includes(text)`, `the banner with ${text}`, text);
const press = (app, name) => app.js(`(name) => Array.from(document.querySelectorAll(".preview .banner button")).find((each) => each.textContent === name).click()`, name);
/** Reads of a note by the editor wait from the `first`th on, until they are let go. */
const holdReads = (app, path, first = 1) => app.js(`(path, first) => { const { host } = window.pkmSpike; const read = host.readNote.bind(host);
  window.reads = 0; const held = new Promise((done) => { window.releaseReads = () => { host.readNote = read; done(); }; });
  host.readNote = async (asked) => { if (asked === path && (window.reads += 1) >= first) await held; return read(asked); }; }`, path, first);
const readsHeld = (app, count) => app.until("(count) => window.reads >= count", "a read that waits", count);
/** Another device changes the note; the page hears of it as from sync. */
const outside = (app, path, from, to) => app.js(`async (path, from, to) => { const { host } = window.pkmSpike; const { source, revision } = await host.readNote(path);
  const size = (text) => new TextEncoder().encode(text).length; const startByte = size(source.slice(0, source.indexOf(from)));
  await host.editNote({ path, revision, patches: [{ startByte, endByte: startByte + size(from), replacement: to }] }); }`, path, from, to);
const OTHER = "# Other note\n\nIts words.\n\n- one\n- two\n- three\n- four\n- five\n- six\n- seven\n- eight\n- nine\n";
const TASKS = NOTE.replace("## Part b001\n\n", (head) => `${head}- [ ] a task\n- other\n\n`);

/** Text put in at once, over what is selected: a redraw does not fall between its letters. */
const put = (app, text) => app.js(`(text) => { document.execCommand("insertText", false, text); }`, text);
/** Selects a block's text. It takes a while: before the editor is broken, or it is whole again by then. */
const selectText = async (app, index) => {
  await app.caret(index);
  await app.js(`() => { const at = getSelection().anchorNode; const range = document.createRange();
    range.selectNodeContents(at.nodeType === 3 ? at : at.firstChild ?? at); getSelection().removeAllRanges(); getSelection().addRange(range); }`);
  await sleep(60);
};
/** Each with a note of its own: in WebKitGTK they share one window and its vault. */
const refusals = (a) => [
  ["kept over a reload until it is dismissed", { [a]: NOTE }, async (app) => {
    await app.note(a);
    await app.caret(1);
    await breakIt(app, 3);
    await put(app, " my own words");
    await banner(app, "my own words");
    assert.equal(await app.settled(), NOTE);
    // Other words are typed and saved: they take nothing of it away.
    await app.caret(1);
    await app.type(" more");
    const now = await app.settled();
    assert.equal(now, NOTE.replace("Part b001", "Part b001 more"));
    await again(app);
    await app.note(a);
    await banner(app, "my own words");
    assert.equal(await app.settled(), now, "it is never written by itself");
    await press(app, "Dismiss");
    assert.deepEqual(await app.banners(), []);
    await sleep(300);
    await again(app);
    await app.note(a);
    await sleep(500);
    assert.deepEqual(await app.banners(), [], "dismissed for good");
    assert.equal(await app.settled(), now);
  }],
  ["kept when the page goes before the save", { [a]: NOTE }, async (app) => {
    await app.note(a);
    await app.caret(1);
    await breakIt(app, 3);
    await put(app, " at the last moment");
    await again(app);
    await app.note(a);
    await banner(app, "at the last moment");
    assert.equal(await app.settled(), NOTE);
  }],
  ["let go once it is copied, and only then", { [a]: NOTE }, async (app) => {
    await app.note(a);
    await app.caret(1);
    await breakIt(app, 3);
    await put(app, " to copy");
    await banner(app, "to copy");
    const clipboard = (code) => app.js(`() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: ${code} } }); }`);
    await clipboard(`async () => { throw new Error("no") }`);
    await press(app, "Copy my text");
    await sleep(300);
    await again(app);
    await app.note(a);
    await banner(app, "to copy");
    await clipboard("async (text) => { window.copied = text; }");
    await press(app, "Copy my text");
    await app.until(`() => window.copied?.includes("to copy")`, "the copy");
    await sleep(300);
    await again(app);
    await app.note(a);
    await sleep(500);
    assert.deepEqual(await app.banners(), []);
  }],
  ["answered before the note is drawn again, it does not come back", { [a]: NOTE }, async (app) => {
    await app.note(a);
    for (const answer of ["Dismiss", "Copy my text"]) {
      await app.caret(1);
      await holdReads(app, a);
      await breakIt(app, 3);
      await put(app, " said once");
      await banner(app, "said once");
      await readsHeld(app, 1);
      await app.js(`() => { Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.copied = text; } } }); }`);
      await press(app, answer);
      await sleep(100);
      await app.js("() => window.releaseReads()");
      await sleep(700);
      assert.equal(await app.settled(), NOTE);
      const times = (await app.banners()).join().split("said once").length - 1;
      assert.equal(times, answer === "Dismiss" ? 0 : 1, `${answer}: in the banner ${times} times`);
    }
    assert.ok((await app.js("() => window.copied")).includes("said once"));
    await press(app, "Dismiss");
    assert.deepEqual(await app.banners(), []);
    // What is typed after the answer is kept all the same.
    await app.caret(1);
    await holdReads(app, a);
    await breakIt(app, 3);
    await put(app, " first");
    await banner(app, "first");
    await readsHeld(app, 1);
    await press(app, "Dismiss");
    await put(app, " second");
    await app.js("() => window.releaseReads()");
    await banner(app, "second");
    assert.equal(await app.settled(), NOTE);
  }],
  ["under its own note when another is opened meanwhile", { [a]: NOTE, "other.md": OTHER }, async (app) => {
    await app.note(a);
    await app.caret(1);
    await holdReads(app, a);
    await breakIt(app, 3);
    await put(app, " words of a");
    await readsHeld(app, 1);
    await app.note("other.md");
    await app.js("() => window.releaseReads()");
    await sleep(700);
    assert.deepEqual(await app.banners(), [], "nothing under the other note");
    assert.equal(await app.settled(), OTHER);
    await app.note(a);
    await banner(app, "words of a");
    assert.equal(await app.settled(), NOTE);
  }],
  ["under its own note when another is opened at once", { [a]: NOTE, "other.md": OTHER }, async (app) => {
    await app.note(a);
    await app.caret(1);
    await breakIt(app, 3);
    await put(app, " words of a");
    await app.note("other.md");
    await sleep(700);
    assert.deepEqual(await app.banners(), []);
    assert.equal(await app.settled(), OTHER);
    await app.note(a);
    await banner(app, "words of a");
    assert.equal(await app.settled(), NOTE);
  }],
  ["a change from another device while the editor is out of step", { [a]: NOTE }, async (app) => {
    await app.note(a);
    await app.caret(1);
    await outside(app, a, "Part b001", "Part b001 theirs");
    // The shell reads the note, then the editor: it is broken while its own read waits.
    await holdReads(app, a, 2);
    await app.js("() => { window.pkmSpike.reread(); }");
    await readsHeld(app, 2);
    await breakIt(app, 3);
    // Below the block that is gone: what is typed there counts as its neighbour's.
    await put(app, " mine");
    await app.caret(await app.js(`() => Array.from(document.querySelectorAll(".preview .ProseMirror > *")).findIndex((each) => each.textContent.includes("Part b014"))`));
    await put(app, " below");
    await app.js("() => window.releaseReads()");
    await banner(app, "Part b001 mine");
    await banner(app, "Part b014 below");
    assert.equal(await app.settled(), NOTE.replace("Part b001", "Part b001 theirs"), "the note is the other device's");
    await app.caret(1);
    await app.type(" on");
    assert.equal(await app.settled(), NOTE.replace("Part b001", "Part b001 theirs on"), "writing goes on");
  }],
  ["a change from another device to the formula that the block typed in counts as", { [a]: NOTE }, async (app) => {
    await app.note(a);
    await app.caret(1);
    await outside(app, a, "x_{b011} = 1", "x_{b011} = 2");
    await holdReads(app, a, 2);
    await app.js("() => { window.pkmSpike.reread(); }");
    await readsHeld(app, 2);
    const formula = await app.js(`() => Array.from(document.querySelectorAll(".preview .ProseMirror > *")).findIndex((each) => each.querySelector(".u-math-display"))`);
    await swapIt(app, formula);
    await app.caret(formula);
    await put(app, " mine");
    await app.js("() => window.releaseReads()");
    await banner(app, "mine");
    assert.equal(await app.settled(), NOTE.replace("x_{b011} = 1", "x_{b011} = 2"), "the note is the other device's");
  }],
  ["a sound draft from before is not lost", { [a]: NOTE }, async (app) => {
    await app.note(a);
    await app.caret(1);
    await app.type(" before");
    await breakIt(app, 3);
    await app.caret(7);
    await put(app, " after");
    await banner(app, "after");
    assert.equal(await app.settled(), NOTE.replace("Part b001", "Part b001 before"), "the draft is put back as on opening");
    await app.caret(1);
    await app.type("!");
    assert.equal(await app.settled(), NOTE.replace("Part b001", "Part b001 before!"));
    assert.ok(!(await app.banners()).join().includes("before"), "what is saved is not said to be lost");
  }],
  ["a draft made while a save was written is not put in twice", { [a]: NOTE }, async (app) => {
    await app.note(a);
    await app.slow(1500);
    await app.caret(1);
    await put(app, " befor");
    await app.until(`() => window.writes > 0`, "the save under way");
    await put(app, "e");
    await breakIt(app, 3);
    await put(app, " and after");
    await banner(app, "and after");
    assert.equal(await app.settled(), NOTE.replace("Part b001", "Part b001 before"));
  }],
  ["a level, a checkbox and markers alone are in it", { [a]: TASKS }, async (app) => {
    await app.note(a);
    await selectText(app, 3);
    await app.js(`() => { const { view } = document.querySelector(".preview .ProseMirror").editor;
      const set = (index, attrs) => { let pos = 0; for (let i = 0; i < index; i += 1) pos += view.state.doc.child(i).nodeSize;
        view.dispatch(view.state.tr.setNodeMarkup(pos, null, { ...view.state.doc.child(index).attrs, ...attrs }).setMeta("frostflake", "local")); };
      set(1, { level: 4 }); set(2, { checked: true }); }`);
    await breakIt(app, 5);
    await put(app, "-");
    await banner(app, "#### Part b001");
    await app.settled();
    const said = (await app.banners()).join();
    assert.match(said, /- \[x\] a task\n- \\?-/, said);
    assert.equal(await app.settled(), TASKS);
  }],
  ["markers and nothing else are kept", { [a]: TASKS }, async (app) => {
    await app.note(a);
    await selectText(app, 3);
    await breakIt(app, 5);
    await put(app, "7");
    await app.until(`() => /saved:\\s*- 7/.test(document.querySelector(".preview .banner")?.innerText)`, "the banner with the marker");
    assert.equal(await app.settled(), TASKS);
  }],
  ["pasted blocks are in it, a formula like one the note has too", { [a]: NOTE }, async (app) => {
    const paste = (text) => app.js(`(text) => { const data = new DataTransfer(); data.setData("text/plain", text);
      document.querySelector(".preview .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); }`, text);
    await app.note(a);
    await app.caret(1);
    await breakIt(app, 3);
    await paste("$$\nx_{b011} = 1\n$$\n\nwords pasted");
    await banner(app, "words pasted");
    await banner(app, "x_{b011} = 1");
    assert.equal(await app.settled(), NOTE);
    await app.caret(1);
    await breakIt(app, 3);
    await paste("one\n\nanother paragraph");
    await banner(app, "another paragraph");
    assert.equal(await app.settled(), NOTE);
    // A word that stands somewhere in the note already is still one that was pasted.
    await press(app, "Dismiss");
    await app.caret(1);
    await breakIt(app, 3);
    await paste("!\n\nslanted\n\nlast one");
    await banner(app, "last one");
    assert.equal(await app.settled(), NOTE);
    assert.match((await app.banners()).join(), /\n\nslanted\n\n/);
  }],
  ["formulas and a table's cell are in the note or in it", { [a]: NOTE.replace("## Part b001\n\n", (head) => `${head}| h | k |\n| - | - |\n| cell | z |\n\n${block("own")}`) }, async (app) => {
    const paste = (text) => app.js(`(text) => { const data = new DataTransfer(); data.setData("text/plain", text);
      document.querySelector(".preview .ProseMirror").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); }`, text);
    const kept = async (text) => { const [now, said] = [await app.settled(), (await app.banners()).join()];
      assert.ok(now.includes(text) || said.includes(text), `${text} is gone\n  banner ${said}\n  note ${now.slice(0, 300)}`); };
    await app.note(a);
    // Pasted before and after.
    await app.caret(1);
    await paste("x\n\n$$\np^{2}\n$$\n\ny");
    await breakIt(app, 8);
    await paste("x\n\n$$\nq^{2}\n$$\n\ny");
    await put(app, " typed");
    await kept("p^{2}");
    await kept("q^{2}");
    await kept("typed");
    // Changed in its field.
    await mark(app);
    const at = await app.js(`() => Array.from(document.querySelectorAll('.preview .u-math-display')).findIndex((each) => each.textContent.includes("own"))`);
    await app.clickOn(".preview .u-math-display", at, 2);
    await app.field();
    await app.fill("changed^{3}");
    await breakIt(app, 9);
    await app.press("Escape");
    await kept("changed^{3}");
    // A cell of a table.
    const cell = await app.js(`() => { const all = Array.from(document.querySelectorAll(".preview [role=gridcell], .preview td")); return all.findIndex((each) => each.textContent.trim() === "cell"); }`);
    await app.clickOn(".preview [role=gridcell], .preview td", cell, 2);
    await app.type("grown");
    await breakIt(app, 9);
    await app.press("Enter");
    await kept("grown");
  }],
];

async function runRefusal(engine, i) {
  const path = `refused${i}.md`;
  const [name, notes, run] = refusals(path)[i];
  const app = await App.open(engine, notes);
  try { await run(app); } catch (error) {
    const seen = await app.js(`async (path) => ({ banners: Array.from(document.querySelectorAll(".preview .banner"), (each) => each.innerText),
      blocks: Array.from(document.querySelectorAll(".preview .ProseMirror > *"), (each) => each.textContent).slice(0, 8), note: document.querySelector(".note-header")?.dataset.path,
      kept: (await window.pkmSpike.host.getDraft(path + "\\u0000refused"))?.text ?? null, copies: Object.keys(localStorage).filter((key) => key.includes("draft")) })`, path).catch(String);
    error.message = `${name}: ${error.message}\n  seen ${JSON.stringify(seen)}`;
    throw error;
  }
  console.log(`ok refused text: ${name}`);
}

// ---- Random editing --------------------------------------------------------------------

async function runRandom(engine, seed) {
  let state = seed * 7919;
  const random = () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(random() * n);
  const pick = (list) => list[below(list.length)];
  const was = note(5);
  const app = await App.open(engine, { "random.md": was });
  await app.note("random.md");
  const touched = new Set();
  const done = [];
  /** The blocks a key can reach now, by name: the selected ones, or the one with the caret, and their neighbours. */
  const reach = async () => {
    const names = await app.js(`() => {
      const blocks = Array.from(document.querySelectorAll(".preview .ProseMirror > *"));
      const at = getSelection().anchorNode;
      const mine = (each) => each.matches(".block-selected") || !!each.querySelector(".block-selected, .block-source") || (!!at && at.nodeName !== "DIV" && each.contains(at));
      const name = (each) => /b\\d{3}/.exec((each?.querySelector("annotation") ?? each)?.textContent ?? "")?.[0];
      // Beside a block without a name stand those a person put in: on to the next that has one.
      const beyond = (i, step) => { for (i += step; blocks[i]; i += step) if (name(blocks[i])) return name(blocks[i]); };
      return blocks.flatMap((each, i) => mine(each) ? [name(each), beyond(i, -1), beyond(i, 1)] : []).filter(Boolean);
    }`);
    names.forEach((each) => touched.add(each));
  };
  const count = () => app.js(`() => document.querySelectorAll(".preview .ProseMirror > *").length`);
  // A part of the note, so that most of it is left alone.
  const somewhere = async () => 2 + below(Math.min(14, await count() - 2));
  const keys = (...list) => async () => { await reach(); for (const key of list) { await app.press(key); await reach(); } };
  const acts = {
    async caret() { await app.caret(await somewhere(), below(4)); },
    async insert() { await app.caret(await somewhere()); await reach(); await app.press("Enter"); await app.type("/math"); await sleep(200); await app.press("Enter"); await sleep(below(400)); await app.fill(FORMULA); await app.press("Escape"); },
    async choose() { const n = await app.formulas(); if (n) await app.clickOn(`.preview [data-unit="math_block"]`, below(Math.min(n, 2))); },
    async open() { const n = await app.formulas(); if (n) await app.clickOn(`.preview [data-unit="math_block"] .u-math-display`, below(Math.min(n, 2)), 2); await reach(); },
    async erase() { if (await app.has(".block-source")) { await reach(); await app.press("End"); await backs(app, 1 + below(6), pick([0, 40])); } },
    async refill() { if (await app.has(".block-source")) { await reach(); await app.fill(pick(["", "$", "\\frac{", "a\n\nb", "$$", FORMULA.slice(0, below(FORMULA.length))])); } },
    enter: keys("Enter"), backspace: keys("Backspace"), delete: keys("Delete"), escape: keys("Escape"), cut: keys("Mod+x"),
    more: keys("Shift+ArrowDown", "Shift+ArrowDown"), less: keys("Shift+ArrowUp"), down: keys("ArrowDown"), up: keys("ArrowUp"), tab: keys("Tab"), untab: keys("Shift+Tab"),
    async type() { await reach(); await app.type(pick(["x", "ab c ", "- ", "$$", "**b** ", "> "])); },
    async undo() { if (!await app.has(".block-source")) for (let i = below(3); i >= 0; i -= 1) await app.press("Mod+z"); },
    async slow() { await app.slow(pick([0, 300, 900])); },
    async wait() { await sleep(pick([40, 300, 1200])); },
  };
  const often = ["choose", "choose", "open", "open", "erase", "erase", "enter", "wait"];
  try {
    await acts.insert();
    for (let step = 0; step < STEPS; step += 1) {
      // What is chosen or open is used at once more often than not, as a person does.
      const next = { choose: ["enter", "enter", "backspace", "delete", "cut", "type", "more"], open: ["erase", "erase", "refill"], erase: ["escape", "erase"], refill: ["escape", "erase"], enter: ["type", "wait"] }[done.at(-1)];
      const name = pick(next && random() < 0.7 ? next : [...often, ...Object.keys(acts)]);
      done.push(name);
      await acts[name]();
      await reach();
      if (step % 10 === 9) untouched(was, await app.source(), touched, `after ${step + 1} steps`);
    }
    if (await app.has(".block-source")) await app.press("Escape");
    const now = await app.settled();
    untouched(was, now, touched, "at the end");
    const names = new Set(was.match(/b\d{3}/g));
    assert.ok(names.size - touched.size > 20, `most of the note was left alone (${touched.size} of ${names.size} touched)`);
    const banners = await app.banners();
    assert.ok(!banners.length, `a banner: ${banners.join()}`);
  } catch (error) {
    error.message = `seed ${seed}: ${done.join(" ")}\n${error.message}`;
    throw error;
  }
  console.log(`ok random seed ${seed}: ${STEPS} steps, ${touched.size} blocks touched, the others byte for byte`);
}

// ---- Run ---------------------------------------------------------------------------------

const { url, close } = await serve();
const running = await (engine === "webkitgtk" ? webkitgtk : chromium)(url);
const jobs = [];
const wanted = (name) => !part || part === name;
// One window in WebKitGTK: there the parts follow one another.
const lanes = engine === "webkitgtk" ? 1 : 3;
if (wanted("cases")) for (let lane = 0; lane < lanes; lane += 1) jobs.push(() => runCases(running, (i) => i % lanes === lane));
if (wanted("guard")) jobs.push(() => runGuard(running));
if (wanted("refusal")) for (const i of refusals("").keys()) jobs.push(() => runRefusal(running, i));
if (wanted("random")) for (const seed of SEEDS) jobs.push(() => runRandom(running, seed));
const failed = [];
await Promise.all(Array.from({ length: lanes }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job().catch((error) => { failed.push(error); console.error(`FAIL ${error.message}`); });
}));
await running.close();
close();
assert.equal(failed.length, 0, `${failed.length} parts failed`);
console.log(`Formula safety (${engine}): all passed.`);
