// A formula in a long note of lists and wikilinks, by real keys and clicks: whatever is done to it, no other
// block of the note may change by a byte (December 27, 2026: Enter on a clicked formula put a line end into nearly every block).
// Three parts: what a person does to a formula, the guard that refuses a save when the editor has lost track
// of its blocks, and random editing with every block that was not touched compared byte for byte.
//
//   node scripts/web_formula_safety_probe.mjs [--browser chromium|webkitgtk] [--part cases|guard|random] [--seeds 1,3,10,12] [--steps 40]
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
    await app.js(`() => { const { store } = window.pkmSpike; const edit = store.edit.bind(store); window.slow = 0;
      store.edit = async (request) => { await new Promise((done) => setTimeout(done, window.slow)); return edit(request); }; }`);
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
if (wanted("random")) for (const seed of SEEDS) jobs.push(() => runRandom(running, seed));
const failed = [];
await Promise.all(Array.from({ length: lanes }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job().catch((error) => { failed.push(error); console.error(`FAIL ${error.message}`); });
}));
await running.close();
close();
assert.equal(failed.length, 0, `${failed.length} parts failed`);
console.log(`Formula safety (${engine}): all passed.`);
