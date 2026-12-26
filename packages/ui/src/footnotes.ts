// Footnotes as standard Markdown: `[^1]` in the text, `[^1]: its text` below.
// No React here, so `node --test` runs it.
import { footnoteDefinitions, lineEnding, type Inline, type Patch, type Unit } from "./units.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** The next free number: one more than the highest in the note, also where only one half of a footnote is there. */
export function nextFootnote(source: string): string {
  let highest = 0;
  for (const [, digits] of source.matchAll(/\[\^(\d{1,9})\]/g)) highest = Math.max(highest, Number(digits));
  return String(highest + 1);
}

const isSpace = (byte: number) => byte === 10 || byte === 13 || byte === 32 || byte === 9;
/** The end of the text before `end`, without the empty lines after it. */
function textEnd(bytes: Uint8Array, end: number): number {
  while (end > 0 && isSpace(bytes[end - 1])) end -= 1;
  return end;
}

const textOf = (bytes: Uint8Array, unit: Unit) => decoder.decode(bytes.subarray(unit.start, unit.end));
const definitionIds = (bytes: Uint8Array, unit: Unit): string[] =>
  unit.kind === "paragraph" || unit.kind === "footnote_definition" ? footnoteDefinitions(textOf(bytes, unit)).map(({ id }) => id) : [];

/** Whether the note gives this footnote a text. */
export function hasFootnoteText(source: string, units: Unit[], id: string): boolean {
  const bytes = encoder.encode(source);
  return units.some((unit) => definitionIds(bytes, unit).includes(id));
}

/**
 * Writes a footnote: the reference at the byte `at` (null when it is there already) and its text after the other
 * footnotes, or at the end of the note. Nothing else changes. `caret` is the byte after the reference in the new text.
 */
export function planFootnote(source: string, units: Unit[], at: number | null, id: string, text: string): { patches: Patch[]; caret: number | null } {
  const bytes = encoder.encode(source);
  const eol = lineEnding(source);
  const reference = `[^${id}]`;
  let last = units.reduce((found, unit, index) => definitionIds(bytes, unit).length ? index : found, -1);
  const first = last < 0;
  // Lines further in belong to the footnote above them.
  const further = (unit: Unit | undefined) => unit !== undefined && /^(?: {4}|\t)/.test(textOf(bytes, unit));
  while (!first && further(units[last + 1]?.kind === "blank" ? units[last + 2] : units[last + 1])) last += 1;
  const end = textEnd(bytes, first ? bytes.length : units[last].end);
  const definition = `${first ? eol + eol : eol}${reference}: ${text.replace(/\s+/g, " ").trim()}`;
  if (at === null) return { patches: [{ startByte: end, endByte: end, replacement: definition }], caret: null };
  // At the very end of the note both go into one place.
  const patches = at === end ? [{ startByte: at, endByte: at, replacement: reference + definition }]
    : [{ startByte: at, endByte: at, replacement: reference }, { startByte: end, endByte: end, replacement: definition }].sort((a, b) => a.startByte - b.startByte);
  return { patches, caret: at + reference.length + (end < at ? encoder.encode(definition).length : 0) };
}

/** Whether a note that is read again has both halves of the footnote: in code or a link it would stay plain text. */
export function footnoteReads(source: string, units: Unit[], id: string): boolean {
  const within = (nodes: Inline[]): boolean => nodes.some((node) => (node.t === "footnote" && node.id === id)
    || ("children" in node && Array.isArray(node.children) && within(node.children as Inline[])));
  return hasFootnoteText(source, units, id) && units.some((unit) => within(unit.inline) || unit.cells?.some((row) => row.some((cell) => within(cell.inline))));
}

// ---------- Going between a reference and its text ----------

const cssText = (text: string) => typeof CSS === "undefined" ? text : CSS.escape(text);
/** The reference that was followed last: the way back leads there, also when a footnote is used twice. */
let followed: WeakRef<Element> | null = null;

/** Goes from `from` to the text of a footnote or back to its reference, in the same note. False when it is not there. */
export function jumpToFootnote(from: Element, id: string, to: "text" | "reference"): boolean {
  const selector = to === "text" ? `.footnote-def#fn-${cssText(id)}` : `[data-footnote-ref="${cssText(id)}"]`;
  if (to === "text") {
    const reference = from.closest("[data-footnote-ref]");
    followed = reference && new WeakRef(reference);
  }
  // Another note may be open beside this one, with footnotes of the same numbers.
  for (let near = from.parentElement; near; near = near.parentElement) {
    const found = Array.from(near.querySelectorAll(selector));
    if (!found.length) continue;
    const back = to === "reference" ? followed?.deref() : undefined;
    const target = back && found.includes(back) ? back : found[0];
    const block = target.closest<HTMLElement>(".unit") ?? target as HTMLElement;
    target.scrollIntoView({ block: "center" });
    block.classList.add("anchored");
    window.setTimeout(() => block.classList.remove("anchored"), 1600);
    return true;
  }
  return false;
}
