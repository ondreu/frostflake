// Spelling in what is being written. It changes nothing in the text or the
// editor: the words are found in the page and underlined with the browser's
// own highlights, as the matches of Find are, and only what is in sight is
// looked at. A word is right when any of the chosen languages knows it, or
// when the user taught it to the app.
import "./spell-check.css";
import type { NoteHost } from "./host";
import { bookOf } from "./spell-books.ts";
import { spellLanguage } from "./spell-languages.ts";
import { isTaught, speaksOf, wordsIn, type SpellSettings } from "./spell-words.ts";

const NAME = "frostflake-spelling";
/** After the last key or scroll, in milliseconds. */
const PAUSE = 180;
/** What is further than this from the window is looked at when it comes closer, in pixels. */
const NEAR = 300;
/** More words than this are forgotten and asked for again. */
const KNOWN = 50_000;
/** What is written in the page but is no text of the note. */
const SKIPPED = "code, pre, a, button, input, textarea, select, svg, [contenteditable=false], [spellcheck=false], .tag, .wikilink, .katex, .u-raw, .u-code, .u-marker, .block-controls, .phone-note-chips";
const BLOCK = "p, h1, h2, h3, h4, h5, h6, li, td, th, dt, dd, blockquote, figcaption, .u-text, .unit";

export type SpellEngine = NonNullable<NoteHost["spelling"]>;
export type Misspelled = { word: string; range: Range; suggest: () => Promise<string[]>; replace: (text: string) => void; teach: () => void };

type Running = { engine: SpellEngine; languages: string[]; taught: Set<string>; teach: (word: string) => void };
let running: Running | null = null;
const known = new Map<string, boolean>();
let timer = 0;
let round = 0;
let found: Range[] = [];

const painted = () => typeof Highlight === "undefined" || !CSS.highlights ? null : CSS.highlights as unknown as Map<string, Highlight>;
/** Whether this browser can underline words without touching the text. */
export const canMark = () => painted() !== null;
function paint(ranges: Range[]): void {
  found = ranges;
  if (ranges.length) painted()?.set(NAME, new Highlight(...ranges)); else painted()?.delete(NAME);
}

/** The blocks of an editor that are in sight. They stand one under another, so the first is found by halves. */
function inSight(root: HTMLElement): Element[] {
  const blocks = root.children;
  let low = 0; let high = blocks.length;
  while (low < high) { const middle = (low + high) >> 1; if (blocks[middle].getBoundingClientRect().bottom < -NEAR) low = middle + 1; else high = middle; }
  const seen: Element[] = [];
  for (let at = low; at < blocks.length && blocks[at].getBoundingClientRect().top < innerHeight + NEAR; at += 1) seen.push(blocks[at]);
  return seen;
}

type Piece = { node: Text; at: number };
/** The text of a block in runs: a word may be half bold, but nothing goes on past a link or a formula. */
function runsOf(block: Element): { text: string; pieces: Piece[] }[] {
  type Run = { text: string; pieces: Piece[]; of: Element | null };
  const runs: Run[] = [];
  let run: Run | null = null;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node instanceof Text) return NodeFilter.FILTER_ACCEPT;
    if (!(node as Element).matches(SKIPPED) && (node as Element).tagName !== "BR") return NodeFilter.FILTER_SKIP;
    run = null;
    return NodeFilter.FILTER_REJECT;
  });
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const of = node.parentElement?.closest(BLOCK) ?? null;
    let now = run as Run | null;
    if (!now || now.of !== of) runs.push(run = now = { text: "", pieces: [], of });
    now.pieces.push({ node, at: now.text.length });
    now.text += node.data;
  }
  return runs;
}
function rangeOf(pieces: Piece[], from: number, to: number): Range {
  const place = (at: number, end: boolean) => { let piece = pieces[0]; for (const next of pieces) if (next.at < at || (!end && next.at === at)) piece = next; return piece; };
  const range = document.createRange();
  const [start, stop] = [place(from, false), place(to, true)];
  range.setStart(start.node, from - start.at);
  range.setEnd(stop.node, to - stop.at);
  return range;
}

/** The word that is being written is not wrong yet. */
function beingWritten(): Range | null {
  const selection = getSelection();
  return selection?.isCollapsed && selection.rangeCount && document.activeElement?.closest("[contenteditable=true]") ? selection.getRangeAt(0) : null;
}
const touches = (range: Range, caret: Range | null) => !!caret && range.startContainer.isConnected && range.comparePoint(caret.startContainer, caret.startOffset) === 0;

async function ask(now: Running, words: string[]): Promise<void> {
  const right = new Set(words.filter((word) => isTaught(now.taught, word)));
  for (const id of now.languages) {
    const script = spellLanguage(id)?.script;
    const open = words.filter((word) => !right.has(word) && speaksOf(script, word));
    if (!open.length) continue;
    const answers = await now.engine.check(id, open);
    open.forEach((word, index) => { if (answers[index]) right.add(word); });
  }
  if (running !== now) return;
  if (known.size > KNOWN) known.clear();
  // Of a word in a script none of the languages has, nothing is known: it is left alone.
  for (const word of words) known.set(word, right.has(word) || !now.languages.some((id) => speaksOf(spellLanguage(id)?.script, word)));
}

async function look(): Promise<void> {
  const now = running;
  if (!now || document.hidden) return;
  const mine = ++round;
  const here: { range: Range; word: string }[] = [];
  for (const root of Array.from(document.querySelectorAll<HTMLElement>(".ProseMirror[contenteditable=true]"))) {
    if (root.closest("[data-layer], [data-moving]") && !root.closest(".canvas-card-editor")) continue;
    for (const block of inSight(root)) for (const { text, pieces } of runsOf(block)) for (const { from, to, text: word } of wordsIn(text)) here.push({ word, range: rangeOf(pieces, from, to) });
  }
  const open = [...new Set(here.flatMap(({ word }) => known.has(word) ? [] : [word]))];
  if (open.length) { try { await ask(now, open); } catch { return; } }
  if (mine !== round || running !== now) return;
  const caret = beingWritten();
  paint(here.flatMap(({ word, range }) => known.get(word) === false && range.startContainer.isConnected && !touches(range, caret) ? [range] : []));
}
function soon(): void { clearTimeout(timer); timer = window.setTimeout(() => void look(), PAUSE); }

/** The misspelled word at a place of the window; null when there is none. */
export function misspelledAt(x: number, y: number): Misspelled | null {
  const now = running;
  if (!now) return null;
  const range = found.find((each) => each.startContainer.isConnected && Array.from(each.getClientRects()).some((box) => x >= box.left - 1 && x <= box.right + 1 && y >= box.top && y <= box.bottom));
  if (!range) return null;
  const word = range.toString();
  return {
    word, range,
    async suggest() {
      const lists = await Promise.all(now.languages.filter((id) => speaksOf(spellLanguage(id)?.script, word)).map((id) => now.engine.suggest(id, word).catch(() => [])));
      // The best of each language first.
      const all = lists.flatMap((list, language) => list.map((text, place) => ({ text, place, language }))).sort((a, b) => a.place - b.place || a.language - b.language);
      return [...new Set(all.map(({ text }) => text))].slice(0, 6);
    },
    replace(text) {
      const root = range.startContainer.parentElement?.closest<HTMLElement>("[contenteditable=true]");
      if (!root || range.toString() !== word) return;
      root.focus({ preventScroll: true });
      const selection = getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      // As if it was typed: the editor saves it and takes it back with Undo.
      document.execCommand("insertText", false, text);
      soon();
    },
    teach: () => now.teach(word),
  };
}

/** Checks from now on, with these languages and words; call what it returns to stop. The dictionaries are loaded already. */
export function startSpelling(engine: SpellEngine, { languages, words }: SpellSettings, teach: (word: string) => void): () => void {
  const mine: Running = { engine, languages, taught: new Set(words), teach };
  running = mine;
  known.clear();
  const watcher = new MutationObserver(soon);
  watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
  const events = ["scroll", "keyup", "pointerup", "focusin", "resize"] as const;
  for (const name of events) window.addEventListener(name, soon, { capture: true, passive: true });
  soon();
  return () => {
    watcher.disconnect();
    for (const name of events) window.removeEventListener(name, soon, { capture: true });
    if (running !== mine) return;
    running = null;
    clearTimeout(timer);
    paint([]);
  };
}

const loaded = new WeakMap<SpellEngine, Map<string, Promise<void>>>();
/** Gives a dictionary to the engine, once. */
export function loadLanguage(engine: SpellEngine, id: string): Promise<void> {
  const all = loaded.get(engine) ?? new Map<string, Promise<void>>();
  loaded.set(engine, all);
  let one = all.get(id);
  if (!one) {
    one = bookOf(id).then(({ aff, dic }) => engine.load(id, aff, dic));
    all.set(id, one);
    one.catch(() => all.delete(id));
  }
  return one;
}
export function forgetLanguage(engine: SpellEngine, id: string): void {
  if (loaded.get(engine)?.delete(id)) void engine.forget(id).catch(() => undefined);
}
