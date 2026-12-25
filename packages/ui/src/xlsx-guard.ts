// What an XLSX file may cost, found out before ExcelJS opens it. A small file
// can unpack to many gigabytes, or name a merged range of the whole sheet, and
// ExcelJS makes an object for every cell of it. Nothing is trusted here that
// the file says about its own size: every part is unpacked once and counted.
import { t } from "./i18n.ts";

export const XLSX_LIMITS = {
  /** The file itself. */
  bytes: 50 * 1024 * 1024,
  /** The files in it. */
  entries: 5_000,
  /** All of them unpacked. */
  unpacked: 256 * 1024 * 1024,
  /** Cells over all sheets, the empty ones between them included. */
  cells: 1_000_000,
  /** Characters of all cells, a text that many cells share counted for each. */
  text: 64 * 1024 * 1024,
};
export type XlsxLimits = typeof XLSX_LIMITS;

const EXCEL = { rows: 1_048_576, columns: 16_384 };

export const tooBig = () => new RangeError(t("sheets.tooBig", "This workbook is too large to import safely. Up to {megabytes} MB and {cells} cells over all sheets are read. Split it, or save the sheet you need as its own file.",
  { megabytes: XLSX_LIMITS.bytes / 1024 / 1024, cells: XLSX_LIMITS.cells.toLocaleString("en-US") }));
export const unreadable = () => new Error(t("sheets.unreadable", "This file cannot be read as an XLSX workbook. If it has a password, save a copy without it."));

type Entry = { name: string; method: number; data: Uint8Array };

/** Whether an extra field has the entry's name once more (0x7075), which goes before the plain one. */
function hasSecondName(extra: Uint8Array): boolean {
  for (let at = 0; at + 4 <= extra.length; at += 4 + extra[at + 2] + extra[at + 3] * 256) {
    if (extra[at] === 0x75 && extra[at + 1] === 0x70) return true;
  }
  return false;
}

/** The files in a ZIP archive, by its list at the end: the same list, read the same way, as JSZip goes by. */
function entriesOf(bytes: Uint8Array, limits: XlsxLimits): Entry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) throw unreadable();
  const [count, size, start] = [view.getUint16(end + 10, true), view.getUint32(end + 12, true), view.getUint32(end + 16, true)];
  // Anything before the archive, or an archive of more than 4 GB, is no workbook that a program saved.
  if (count === 0xffff || start + size !== end) throw unreadable();
  if (count > limits.entries) throw tooBig();
  const entries: Entry[] = [];
  let [at, declared] = [start, 0];
  while (at + 46 <= end && view.getUint32(at, true) === 0x02014b50) {
    const [packed, unpacked, local] = [view.getUint32(at + 20, true), view.getUint32(at + 24, true), view.getUint32(at + 42, true)];
    const [nameLength, extra, comment] = [view.getUint16(at + 28, true), view.getUint16(at + 30, true), view.getUint16(at + 32, true)];
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    // Names that JSZip would turn into others: a path with dots, or a second name in the extra field.
    if (name.split("/").some((part) => part === "." || part === "..") || name.includes("\\") || hasSecondName(bytes.subarray(at + 46 + nameLength, at + 46 + nameLength + extra))) throw unreadable();
    if (local + 30 > start || view.getUint32(local, true) !== 0x04034b50) throw unreadable();
    const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    if (from + packed > start) throw unreadable();
    declared += unpacked;
    if (declared > limits.unpacked || entries.length >= limits.entries) throw tooBig();
    entries.push({ name, method: view.getUint16(at + 10, true), data: bytes.subarray(from, from + packed) });
    at += 46 + nameLength + extra + comment;
  }
  if (at !== end || entries.length !== count) throw unreadable();
  return entries;
}

/** Gives the parts of `entry` as they unpack. */
async function* unpack({ method, data }: Entry): AsyncGenerator<Uint8Array> {
  if (method === 0) { yield data; return; }
  if (method !== 8) throw unreadable();
  const reader = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read().catch(() => { throw unreadable(); });
      if (done) return;
      yield value;
    }
  } finally {
    // Also when the reader above has had enough: nothing more is unpacked.
    void reader.cancel().catch(() => undefined);
  }
}

/** `A1` is written `&#65;1` by one who hides it. */
const plain = (text: string) => text.includes("&#") ? text.replace(/&#(x[0-9a-f]+|\d+);/gi, (all, code: string) => {
  const point = /^x/i.test(code) ? parseInt(code.slice(1), 16) : Number(code);
  return point < 0x110000 ? String.fromCodePoint(point) : all;
}) : text;

const letters = (text: string) => [...text.toUpperCase()].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);

/** The cells of every `A1:C9` in a text, and one for each single cell. */
function area(text: string): number {
  let sum = 0;
  for (const [, left, top, right = left, bottom = top] of text.matchAll(/\$?([a-z]+)\$?(\d+)(?:\s*:\s*\$?([a-z]+)\$?(\d+))?/gi)) {
    sum += (Math.abs(letters(right) - letters(left)) + 1) * (Math.abs(Number(bottom) - Number(top)) + 1);
  }
  return sum;
}

/** The rest of a tag after its name. No `<` can stand in it, and a `>` only between quotes. */
const REST = `(?:"[^"<]*"|'[^'<]*'|[^>"'<])*`;
const SHEET_TAG = new RegExp(`<(?:c|row|mergeCell|col|(?:\\w+:)?dataValidation)(?=[\\s>/])${REST}`, "g");
const NAME_TAG = new RegExp(`<definedName(?=[\\s>])${REST}>([^<]*)`, "g");

function attribute(tag: string, name: string): string {
  for (const [, key, double, single] of tag.matchAll(/([^\s=<>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) if (key === name) return plain(double ?? single);
  return "";
}

/** The most characters one tag, or the names of a workbook, may have. */
const TAG = 1024 * 1024;

export type XlsxFacts = {
  /** The font that a cell has unless it was given another. */
  font: { name: string; size: number } | null;
  /** Some sheet has rules for what a cell accepts. */
  rules: boolean;
};

/** Refuses a file that would cost too much to open, or that is no workbook; ExcelJS may have it after that. */
export async function checkXlsx(bytes: Uint8Array, limits: XlsxLimits = XLSX_LIMITS): Promise<XlsxFacts> {
  if (bytes.length > limits.bytes) throw tooBig();
  if (typeof DecompressionStream === "undefined") {
    throw new Error(t("sheets.noUnpack", "This browser is too old to check a workbook before opening it. Update it, or import a CSV file."));
  }
  const facts: XlsxFacts = { font: null, rules: false };
  // `made`: rows, columns, merged cells and named ones, each an object as well.
  let [unpacked, cells, made, columns] = [0, 0, 0, 0];
  const make = (count: number) => { made += count; if (!(made <= limits.cells)) throw tooBig(); };

  /** What ExcelJS makes for one tag of a sheet. */
  const sheetTag = (tag: string) => {
    if (/^<c(?![a-z])/i.test(tag)) {
      cells += 1;
      if (cells > limits.cells) throw tooBig();
    } else if (tag.startsWith("<row")) {
      if (Number(attribute(tag, "r")) > EXCEL.rows) throw unreadable();
      make(1);
    } else if (tag.startsWith("<mergeCell")) make(area(attribute(tag, "ref")));
    else if (tag.startsWith("<col")) {
      const last = Number(attribute(tag, "max"));
      if (last > EXCEL.columns) throw unreadable();
      // One described column makes all the columns before it, once in each sheet.
      if (last > columns) { make(last - columns); columns = last; }
    } else facts.rules = true;
  };

  for (const entry of entriesOf(bytes, limits)) {
    const sheet = /xl\/worksheets\/.*\.xml/i.test(entry.name);
    const workbook = /(^|\/)xl\/workbook\.xml$/i.test(entry.name);
    const styles = /(^|\/)xl\/styles\.xml$/i.test(entry.name);
    const decoder = new TextDecoder();
    let rest = "";
    columns = 0;
    for await (const part of unpack(entry)) {
      unpacked += part.length;
      if (unpacked > limits.unpacked) throw tooBig();
      if (!sheet && !workbook && !(styles && !facts.font)) continue;
      rest += decoder.decode(part, { stream: true });
      if (sheet) {
        const until = rest.lastIndexOf("<");
        if (until > 0) for (const [tag] of rest.slice(0, until).matchAll(SHEET_TAG)) sheetTag(tag);
        rest = rest.slice(until < 0 ? rest.length : until);
      } else if (styles) {
        const font = /<font>([\s\S]*?)<\/font>/.exec(rest)?.[1];
        if (font !== undefined) {
          facts.font = { name: attribute(/<name\s[^>]*/.exec(font)?.[0] ?? "", "val"), size: Number(attribute(/<sz\s[^>]*/.exec(font)?.[0] ?? "", "val")) };
          rest = "";
        }
      }
      if (rest.length > TAG) throw tooBig();
    }
    if (sheet) for (const [tag] of rest.matchAll(SHEET_TAG)) sheetTag(tag);
    // A name of a range is kept cell by cell.
    if (workbook) for (const [, text] of rest.replace(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>/g, "").matchAll(NAME_TAG)) make(area(plain(text)));
  }
  return facts;
}
