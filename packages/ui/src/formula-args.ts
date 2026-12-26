// The formula helper's own rules: which boxes a function has, what is written
// for what the user puts in them, and which functions a search finds.
// No React here, so `node --test` runs it.
import { FORMULA_FUNCTIONS, type FormulaFunction } from "./formula-functions.ts";
import { FORMULA_TOKEN, isFormula, rangeReference, referencePlace } from "./grid-formula.ts";
import type { Position } from "./grid-parity.ts";

/** One box of a function: `id` names its hint, `group` is the repeat it belongs to (0: always there). */
export type Slot = { id: string; optional: boolean; group: number; number?: number };

/** These repeat in pairs: a range and its condition, a condition and its value. */
const PAIRS = new Set(["SUMIFS", "AVERAGEIFS", "COUNTIFS", "MINIFS", "MAXIFS", "IFS", "SWITCH"]);
export const repeats = (fn: FormulaFunction) => fn.args.at(-1) === "…";
const repeatSize = (fn: FormulaFunction) => PAIRS.has(fn.name) ? 2 : 1;

/** The boxes of a function when its last ones were repeated `more` times. */
export function slotsOf(fn: FormulaFunction, more = 0): Slot[] {
  const own = fn.args.filter((arg) => arg !== "…");
  const slots: Slot[] = own.map((arg) => ({ id: arg.replace(/[[\]]/g, ""), optional: arg.startsWith("["), group: 0 }));
  if (repeats(fn)) {
    const group = slots.slice(-repeatSize(fn));
    for (let i = 1; i <= more; i += 1) slots.push(...group.map((slot) => ({ ...slot, optional: true, group: i })));
  }
  const total = (id: string) => slots.filter((slot) => slot.id === id).length;
  const seen: Record<string, number> = {};
  return slots.map((slot) => total(slot.id) < 2 ? slot : { ...slot, number: seen[slot.id] = (seen[slot.id] ?? 0) + 1 });
}

// ---------- What is written for a box ----------

/** Here a condition is a text the function compares with (`">5"`), not a comparison of its own (`B2>5`). */
const CRITERIA = /^(SUM|AVERAGE|COUNT|MIN|MAX)IFS?$/;
/** Here signs and spaces are meant as they stand. */
const LITERAL = new Set(["between", "mark", "old", "new", "wanted", "decimal mark", "group mark"]);
/** Left empty, these mean an empty text. */
const EMPTY_TEXT = new Set(["between", "new"]);

const CELL = /^\$?[A-Za-z]{1,3}\$?[1-9]\d*$/;
const COLUMN = /^\$?[A-Za-z]{1,3}$/;
const NAME = /^[A-Za-z][A-Za-z0-9.]*$/;
const known = (name: string) => FORMULA_FUNCTIONS.some((fn) => fn.name === name.toUpperCase() || fn.alias === name.toUpperCase());

/** Whether the text reads as an expression by itself: references, numbers, texts and functions with operators between them. */
export function isExpression(text: string): boolean {
  const tokens = [...text.matchAll(FORMULA_TOKEN)].filter(([token]) => token.trim() !== "").map(([token, sheet]) => ({ token, sheet: sheet !== undefined }));
  const open: ("group" | "call")[] = [];
  let due = true;
  for (let i = 0; i < tokens.length; i += 1) {
    const { token, sheet } = tokens[i];
    const next = tokens[i + 1]?.token ?? "";
    if (!due) {
      if (token === "%") continue;
      if (token === ")" && open.length) { open.pop(); continue; }
      if (token === "," && open.at(-1) === "call") { due = true; continue; }
      if (!/^[-+*/^&=<>]$/.test(token)) return false;
      if ((token === "<" && /^[>=]$/.test(next)) || (token === ">" && next === "=")) i += 1;
      due = true;
      continue;
    }
    if (token === "+" || token === "-") continue;
    if (token === "(") { open.push("group"); continue; }
    if (open.at(-1) === "call" && token === ",") continue;
    if (open.at(-1) === "call" && token === ")") { open.pop(); due = false; continue; }
    if (sheet) {
      if (!CELL.test(next) && !COLUMN.test(next)) return false;
      continue;
    }
    if (next === "(" && NAME.test(token)) {
      if (!known(token)) return false;
      open.push("call");
      i += 1;
      continue;
    }
    if (next === ":") {
      const last = tokens[i + 2]?.token ?? "";
      if (!(CELL.test(token) && CELL.test(last)) && !(COLUMN.test(token) && COLUMN.test(last))) return false;
      i += 2;
    } else if (!CELL.test(token) && !/^\d/.test(token) && !/^(true|false)$/i.test(token)
      && !/^"(?:""|[^"])*"$/.test(token) && !/^\[(?:\]\]|[^\]])+\]$/.test(token)) return false;
    due = false;
  }
  return !due && !open.length;
}

const quoted = (text: string) => `"${text.replaceAll('"', '""')}"`;

/**
 * What a box gives the formula. A reference, a number or a calculation stays; anything else is a text and gets its
 * quotes, so nobody has to know about them. Empty for a box left empty.
 */
export function argumentText(raw: string, fn: string, id: string): string {
  const text = raw.trim();
  if (LITERAL.has(id)) {
    if (!raw) return EMPTY_TEXT.has(id) ? '""' : "";
    return text && isExpression(text) ? text : quoted(raw);
  }
  if (!text) return "";
  // 2026-12-25 would be a subtraction.
  if (/^\d{4}-\d{1,2}-\d{1,2}$/.test(text)) return quoted(text);
  if (/^[-+]?\d*[.,]\d+\s*%?$/.test(text)) return text.replace(",", ".").replace(/^([-+]?)\./, "$10.");
  if (id === "condition" && CRITERIA.test(fn)) {
    const compare = /^(<=|>=|<>|<|>|=)\s*(.+)$/.exec(text);
    // `>B2` compares with what B2 holds.
    if (compare) return /[A-Za-z[]/.test(compare[2]) && isExpression(compare[2]) ? `${quoted(compare[1])}&${compare[2]}`
      : quoted(compare[1] + compare[2].replace(/^([-+]?\d+),(\d+)$/, "$1.$2"));
    return isExpression(text) ? text : quoted(text);
  }
  // Typed as in a cell, with the equals sign.
  const inner = text.replace(/^=\s*/, "");
  return isExpression(inner) ? inner : quoted(text);
}

/** The whole formula, and the boxes that still have to be filled in. */
export function buildFormula(fn: FormulaFunction, slots: Slot[], values: readonly string[]): { formula: string; missing: number[] } {
  const texts = slots.map((slot, i) => argumentText(values[i] ?? "", fn.name, slot.id));
  const missing = slots.flatMap((slot, i) => {
    if (texts[i] || (slot.optional && slot.group === 0)) return [];
    if (slot.group === 0) return [i];
    // A repeated pair is there as a whole or not at all; SWITCH may end with one value for all else.
    const size = repeatSize(fn);
    const from = i - (i - slots.findIndex((one) => one.group === slot.group)) % size;
    const partly = texts.slice(from, from + size).some(Boolean);
    const ends = fn.name === "SWITCH" && i > from && texts.slice(i).every((text) => !text);
    const later = texts.slice(from + size).some(Boolean);
    return (partly && !ends) || (!partly && later) ? [i] : [];
  });
  while (texts.length && !texts.at(-1)) texts.pop();
  return { formula: `=${fn.name}(${texts.join(", ")})`, missing };
}

// ---------- A reference picked in the grid ----------

export type Picked = { start: number; end: number; from: Position };

/** The box after a click or drag over cells: the reference goes where one is due, else in the place of all it held. */
export function pickInto(value: string, caret: number, picked: Picked | null, from: Position, to: Position, whole: boolean): { value: string; picked: Picked } {
  const text = rangeReference(from, to, whole);
  // As if the box was a formula by itself.
  const place = isFormula(value) ? null
    : referencePlace(`=${value}`, caret + 1, picked && { start: picked.start + 1, end: picked.end + 1 });
  const [start, end] = place ? [place.start - 1, place.end - 1] : [0, value.length];
  return { value: value.slice(0, start) + text + value.slice(end), picked: { start, end: start + text.length, from } };
}

// ---------- Finding a function ----------

/** What people call things that the names and descriptions do not. */
const WORDS: Readonly<Record<string, string>> = {
  SUM: "total plus add", AVERAGE: "mean", COUNTA: "how many filled", COUNTIF: "how many", MAX: "largest highest biggest", MIN: "smallest lowest",
  ROUND: "decimals", PRODUCT: "times", QUOTIENT: "divide", SQRT: "root", IF: "condition choose", IFERROR: "hide error", VLOOKUP: "find search table", XLOOKUP: "find search table",
  CONCAT: "join merge text", TEXTJOIN: "merge list", LEN: "length characters", UPPER: "capitals", LOWER: "small letters", TODAY: "now current date",
  NOW: "current time", DAYS: "difference between dates", DATEDIF: "age difference between dates", NETWORKDAYS: "working days", WORKDAY: "working days deadline",
  PMT: "loan mortgage instalment", STDEV: "spread deviation", SUBSTITUTE: "replace", TRIM: "spaces",
};
export const functionWords = Object.keys(WORDS);

/** Functions that a search finds, the best first; all of them, in their own order, without one. */
export function searchFunctions(query: string): readonly FormulaFunction[] {
  const words = query.trim().replace(/^=/, "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return FORMULA_FUNCTIONS;
  const rank = (fn: FormulaFunction) => {
    const names = [fn.name, fn.alias ?? ""].map((name) => name.toLowerCase());
    const [about, extra] = [fn.about.toLowerCase(), (WORDS[fn.name] ?? "").toLowerCase()];
    let worst = 0;
    for (const word of words) {
      const found = names.includes(word) ? 0 : names.some((name) => name.startsWith(word)) ? 1
        : ` ${extra}`.includes(` ${word}`) ? 2 : ` ${about}`.includes(` ${word}`) ? 3 : names.some((name) => name.includes(word)) ? 4 : about.includes(word) ? 5 : -1;
      if (found < 0) return -1;
      worst = Math.max(worst, found);
    }
    return worst;
  };
  return FORMULA_FUNCTIONS.map((fn) => ({ fn, at: rank(fn) })).filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at).map(({ fn }) => fn);
}

// ---------- The helper's state ----------

/** The helper, open for the cell `at`; without `fn` a function is being chosen. */
export type HelperState = {
  at: Position;
  fn: FormulaFunction | null;
  values: string[];
  more: number;
  active: number;
  caret: number;
  picked: Picked | null;
};

export const openHelper = (at: Position): HelperState => ({ at, fn: null, values: [], more: 0, active: 0, caret: 0, picked: null });
export const chooseFunction = (state: HelperState, fn: FormulaFunction | null): HelperState => ({ ...openHelper(state.at), fn });
/** Goes to another box, with the caret at its end. */
export const goTo = (state: HelperState, active: number): HelperState =>
  ({ ...state, active, caret: (state.values[active] ?? "").length, picked: null });
export function typeValue(state: HelperState, active: number, value: string, caret: number): HelperState {
  const values = [...state.values];
  values[active] = value;
  return { ...state, values, active, caret, picked: null };
}
export function addMore(state: HelperState): HelperState {
  const first = slotsOf(state.fn!, state.more).length;
  return goTo({ ...state, more: state.more + 1 }, first);
}
export function pickReferenceInto(state: HelperState, from: Position, to: Position, whole: boolean): HelperState {
  const { value, picked } = pickInto(state.values[state.active] ?? "", state.caret, state.picked, from, to, whole);
  return { ...typeValue(state, state.active, value, picked.end), picked };
}
/** What the formula comes to now, for the grid to mark what it reads. */
export function helperFormula(state: HelperState): { formula: string; missing: number[]; slots: Slot[] } | null {
  if (!state.fn) return null;
  const slots = slotsOf(state.fn, state.more);
  return { ...buildFormula(state.fn, slots, state.values), slots };
}
