// What a marked-up picture is, without drawing it: its marks and crop, the
// steps Undo walks back through, the name of the edited file, and the marks
// kept inside that file so they can be changed later. Pure and self-contained,
// so `node --test` runs it.

export type Rect = { x: number; y: number; width: number; height: number };
/** All places and widths are in pixels of the whole original picture. */
export type Mark =
  | { kind: "pen" | "highlighter"; color: string; width: number; points: number[] }
  | { kind: "arrow"; color: string; width: number; from: [number, number]; to: [number, number] }
  | { kind: "box"; color: string; width: number; rect: Rect }
  /** `width` is the height of the letters; `at` is the top left of the first line. */
  | { kind: "text"; color: string; width: number; at: [number, number]; text: string }
  | { kind: "blur"; rect: Rect };
export type Picture = { marks: Mark[]; crop: Rect | null };

export const EMPTY: Picture = { marks: [], crop: null };

/** The place of the last one that fits, or -1: what was drawn last lies on top. */
export function lastIndex<T>(list: T[], fits: (one: T) => boolean): number {
  for (let index = list.length - 1; index >= 0; index -= 1) if (fits(list[index])) return index;
  return -1;
}

/** Every state since the editor opened; `at` is the one shown. */
export type Steps<T> = { states: T[]; at: number };

export const shown = <T>(steps: Steps<T>): T => steps.states[steps.at];
export const canUndo = (steps: Steps<unknown>) => steps.at > 0;
export const canRedo = (steps: Steps<unknown>) => steps.at < steps.states.length - 1;
export const undo = <T>(steps: Steps<T>): Steps<T> => canUndo(steps) ? { ...steps, at: steps.at - 1 } : steps;
export const redo = <T>(steps: Steps<T>): Steps<T> => canRedo(steps) ? { ...steps, at: steps.at + 1 } : steps;
/** One more state; what was undone before it is gone. */
export const stepTo = <T>(steps: Steps<T>, next: T): Steps<T> =>
  ({ states: [...steps.states.slice(0, steps.at + 1), next], at: steps.at + 1 });

/** A saved picture as steps, so Undo takes its marks away one by one, the crop first. */
export function stepsOf(picture: Picture): Steps<Picture> {
  const states: Picture[] = picture.marks.map((_, index) => ({ marks: picture.marks.slice(0, index), crop: null }));
  states.push({ marks: picture.marks, crop: null });
  if (picture.crop) states.push(picture);
  return { states, at: states.length - 1 };
}

/** The rectangle between two points, inside a picture `width` by `height`, on whole pixels. */
export function rectBetween(a: [number, number], b: [number, number], width: number, height: number): Rect {
  const clamp = (value: number, most: number) => Math.max(0, Math.min(most, value));
  const x = Math.floor(clamp(Math.min(a[0], b[0]), width));
  const y = Math.floor(clamp(Math.min(a[1], b[1]), height));
  return { x, y, width: Math.ceil(clamp(Math.max(a[0], b[0]), width)) - x, height: Math.ceil(clamp(Math.max(a[1], b[1]), height)) - y };
}

/** What a mark covers, with its line width; a text only roughly, for its letters are not measured here. */
export function markBounds(mark: Mark): Rect {
  if (mark.kind === "blur") return mark.rect;
  if (mark.kind === "text") {
    const lines = mark.text.split("\n");
    return { x: mark.at[0], y: mark.at[1], width: Math.max(...lines.map((line) => line.length)) * mark.width * 0.62, height: lines.length * mark.width * LINE };
  }
  const xs: number[] = [];
  const ys: number[] = [];
  if (mark.kind === "box") { xs.push(mark.rect.x, mark.rect.x + mark.rect.width); ys.push(mark.rect.y, mark.rect.y + mark.rect.height); }
  else if (mark.kind === "arrow") { xs.push(mark.from[0], mark.to[0]); ys.push(mark.from[1], mark.to[1]); }
  else for (let index = 0; index < mark.points.length; index += 2) { xs.push(mark.points[index]); ys.push(mark.points[index + 1]); }
  const room = mark.kind === "arrow" ? mark.width * 3 : mark.width / 2;
  const least = (values: number[]) => values.reduce((a, b) => Math.min(a, b), Infinity);
  const most = (values: number[]) => values.reduce((a, b) => Math.max(a, b), -Infinity);
  const x = least(xs) - room;
  const y = least(ys) - room;
  return { x, y, width: most(xs) + room - x, height: most(ys) + room - y };
}

/** The height of a line of text, in letter heights. */
export const LINE = 1.25;

const meet = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The marks that can be seen: one wholly outside the crop is not kept in the file. */
export function withoutHidden(picture: Picture): Picture {
  const { crop } = picture;
  return crop ? { crop, marks: picture.marks.filter((mark) => meet(markBounds(mark), crop)) } : picture;
}

/**
 * The side of a blurred cell. Each is one flat colour about as tall as the
 * covered line, so no letter keeps its shape; the picture's own size sets the least.
 */
export function blurCell(rect: Rect, longSide: number): number {
  return Math.max(8, Math.round(Math.max(longSide / 60, Math.min(rect.width, rect.height) * 0.75)));
}

/**
 * The mean colour of each cell of `data` (RGBA, `width` by `height`), as a
 * small RGBA picture. Their brightness is rounded, so the exact mean
 * is not given away either.
 */
export function cellMeans(data: Uint8ClampedArray, width: number, height: number, cell: number): { data: Uint8ClampedArray<ArrayBuffer>; width: number; height: number } {
  const across = Math.max(1, Math.round(width / cell));
  const down = Math.max(1, Math.round(height / cell));
  const means = new Uint8ClampedArray(across * down * 4);
  for (let row = 0; row < down; row += 1) {
    const top = Math.floor(row * height / down);
    const bottom = Math.max(top + 1, Math.floor((row + 1) * height / down));
    for (let column = 0; column < across; column += 1) {
      const left = Math.floor(column * width / across);
      const right = Math.max(left + 1, Math.floor((column + 1) * width / across));
      const sum = [0, 0, 0, 0];
      let count = 0;
      for (let y = top; y < Math.min(bottom, height); y += 1) {
        for (let at = (y * width + left) * 4; at < (y * width + Math.min(right, width)) * 4; at += 4) {
          sum[0] += data[at]; sum[1] += data[at + 1]; sum[2] += data[at + 2]; sum[3] += data[at + 3];
          count += 1;
        }
      }
      const [red, green, blue, alpha] = sum.map((value) => value / count);
      // The brightness is rounded and the hue stays, so a grey line does not come out tinted.
      const light = red * 0.299 + green * 0.587 + blue * 0.114;
      const shift = Math.round(light / 16) * 16 - light;
      means.set([red + shift, green + shift, blue + shift, Math.round(alpha / 17) * 17], (row * across + column) * 4);
    }
  }
  return { data: means, width: across, height: down };
}

// ---- Names ----

const EDITED = /^(.*?) \(edited\)(?: \d+)?\.(png|jpg|webp)$/i;

/** The name an edited picture asks for beside its original. */
export function editedName(name: string, type: PictureType): string {
  const stem = EDITED.exec(name)?.[1] ?? name.replace(/\.[^.]+$/, "");
  return `${stem} (edited).${type === "image/jpeg" ? "jpg" : type.slice(6)}`;
}

/** Whether a file's name says it is an edited picture. */
export const isEditedName = (name: string) => EDITED.test(name);

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * What an embed must name to show `path` in place of what it named before:
 * the same folder part when it had one, in its own spelling (wiki link or address).
 */
export function newTarget(old: string, path: string, wiki: boolean): string {
  const name = nameOf(path);
  if (wiki) return `${folderOf(old.split("#")[0])}${name}`;
  return `${folderOf(old.split(/[?#]/)[0])}${addressOf(name)}`;
}

/** A vault path as the address of a Markdown image, safe between its brackets. */
export function addressOf(path: string): string {
  return path.split("/").map((part) => encodeURIComponent(part).replace(/[()']/g, (sign) => `%${sign.charCodeAt(0).toString(16).toUpperCase()}`)).join("/");
}

// ---- The marks inside the edited file ----

/** What an edited picture remembers: which file it was made from, and how. */
export type Edit = Picture & {
  /** The original's vault path when it was saved; its name counts beside the edited file first. */
  original: string;
  /** The first 16 hex digits of the original's SHA-256. */
  hash: string;
  width: number;
  height: number;
};

const KEYWORD = "frostflake-edit";
const JPEG_SIGN = "Frostflake-edit\0";
const JPEG_PART = 65_000;
const encoder = new TextEncoder();

let table: Uint32Array | null = null;
function crc(bytes: Uint8Array): number {
  if (!table) {
    table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
  }
  let c = 0xFFFFFFFF;
  for (const byte of bytes) c = table[(c ^ byte) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function joined(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

const isPng = (bytes: Uint8Array) => bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47;
const isJpeg = (bytes: Uint8Array) => bytes[0] === 0xFF && bytes[1] === 0xD8;
const latin = (bytes: Uint8Array) => String.fromCharCode(...bytes);
const isWebp = (bytes: Uint8Array) => latin(bytes.subarray(0, 4)) === "RIFF" && latin(bytes.subarray(8, 12)) === "WEBP";

/** The formats a marked picture can be written in. */
export type PictureType = "image/png" | "image/jpeg" | "image/webp";

/** The chunks of a WebP: where each one's name, and where its content, starts and ends. */
function webpChunks(bytes: Uint8Array): { name: string; at: number; from: number; to: number }[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true);
    if (at + 8 + size > bytes.length) break;
    chunks.push({ name: latin(bytes.subarray(at, at + 4)), at, from: at + 8, to: at + 8 + size });
    at += 8 + size + (size & 1);
  }
  return chunks;
}

/**
 * The format of a picture's own bytes, whatever its name says, when a marked
 * picture can take its place in the same file. Null for the others, and for
 * one that moves: written again it would stand still.
 */
export function writableType(bytes: Uint8Array): PictureType | null {
  if (isJpeg(bytes)) return "image/jpeg";
  if (isWebp(bytes)) return webpChunks(bytes).some(({ name }) => name === "ANIM") ? null : "image/webp";
  if (!isPng(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 12 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = latin(bytes.subarray(at + 4, at + 8));
    if (type === "acTL") return null;
    if (type === "IDAT") break;
  }
  return "image/png";
}

const WEBP_CHUNK = "FFed";
/** A WebP with one more chunk after the picture. Only its extended form may have others, so a simple one is put into that. */
function webpWith(bytes: Uint8Array, content: Uint8Array): Uint8Array<ArrayBuffer> {
  const chunk = (name: string, body: Uint8Array) => {
    const head = new Uint8Array(8);
    head.set(encoder.encode(name));
    new DataView(head.buffer).setUint32(4, body.length, true);
    return [head, body, new Uint8Array(body.length & 1)];
  };
  const [first] = webpChunks(bytes);
  if (!first) throw new Error("Not a WebP.");
  const parts: Uint8Array[] = [];
  if (first.name !== "VP8X") {
    const view = new DataView(bytes.buffer, bytes.byteOffset + first.from, first.to - first.from);
    const lossless = first.name === "VP8L";
    const packed = lossless ? view.getUint32(1, true) : 0;
    const [width, height] = lossless ? [packed & 0x3FFF, packed >>> 14 & 0x3FFF] : [(view.getUint16(6, true) & 0x3FFF) - 1, (view.getUint16(8, true) & 0x3FFF) - 1];
    parts.push(...chunk("VP8X", Uint8Array.of(packed >>> 28 & 1 ? 0x10 : 0, 0, 0, 0, width & 255, width >> 8, 0, height & 255, height >> 8, 0)));
  }
  const all = joined([bytes.subarray(0, 12), ...parts, bytes.subarray(12), new Uint8Array(bytes.length & 1), ...chunk(WEBP_CHUNK, content)]);
  new DataView(all.buffer).setUint32(4, all.length - 8, true);
  return all;
}

/** `bytes` (a PNG, JPEG or WebP just written, without marks inside) with `edit` in it; other programs pass it by. */
export function withEdit(bytes: Uint8Array, edit: Edit): Uint8Array<ArrayBuffer> {
  const round = (value: number) => Math.round(value * 10) / 10;
  const text = encoder.encode(JSON.stringify({ v: 1, ...edit }, (_key, value) => typeof value === "number" ? round(value) : value));
  if (isPng(bytes)) {
    // iTXt: keyword, not compressed, no language, no translated keyword, the text. It stands right after IHDR.
    const body = joined([encoder.encode(`iTXt${KEYWORD}\0\0\0\0\0`), text]);
    const chunk = new Uint8Array(body.length + 8);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, body.length - 4);
    chunk.set(body, 4);
    view.setUint32(4 + body.length, crc(body));
    return joined([bytes.subarray(0, 33), chunk, bytes.subarray(33)]);
  }
  if (isWebp(bytes)) return webpWith(bytes, text);
  if (!isJpeg(bytes)) throw new Error("Not a PNG, JPEG or WebP.");
  // APP9 segments after the picture's first ones (JFIF must stay first).
  let at = 2;
  while (bytes[at] === 0xFF && bytes[at + 1] === 0xE0) at += 2 + bytes[at + 2] * 256 + bytes[at + 3];
  const total = Math.ceil(text.length / JPEG_PART);
  const segments: Uint8Array[] = [];
  for (let part = 0; part < total; part += 1) {
    const body = joined([encoder.encode(JPEG_SIGN), Uint8Array.of(part >> 8, part & 255, total >> 8, total & 255), text.subarray(part * JPEG_PART, (part + 1) * JPEG_PART)]);
    segments.push(Uint8Array.of(0xFF, 0xE9, (body.length + 2) >> 8, (body.length + 2) & 255), body);
  }
  return joined([bytes.subarray(0, at), ...segments, bytes.subarray(at)]);
}

/** The text of the edit in a PNG, JPEG or WebP, or null. */
function editText(bytes: Uint8Array): string | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts: Uint8Array[] = [];
  if (isPng(bytes)) {
    for (let at = 8; at + 12 <= bytes.length;) {
      const size = view.getUint32(at);
      const type = latin(bytes.subarray(at + 4, at + 8));
      if (at + 12 + size > bytes.length || type === "IDAT") return null;
      const head = KEYWORD.length + 5;
      if (type === "iTXt" && latin(bytes.subarray(at + 8, at + 8 + head)) === `${KEYWORD}\0\0\0\0\0`) {
        parts.push(bytes.subarray(at + 8 + head, at + 8 + size));
        break;
      }
      at += 12 + size;
    }
  } else if (isWebp(bytes)) {
    const own = webpChunks(bytes).find(({ name }) => name === WEBP_CHUNK);
    if (own) parts.push(bytes.subarray(own.from, own.to));
  } else if (isJpeg(bytes)) {
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xFF && bytes[at + 1] !== 0xDA;) {
      const size = view.getUint16(at + 2);
      if (size < 2 || at + 2 + size > bytes.length) return null;
      const from = at + 4;
      const head = JPEG_SIGN.length + 4;
      if (bytes[at + 1] === 0xE9 && size > head + 2 && latin(bytes.subarray(from, from + JPEG_SIGN.length)) === JPEG_SIGN) {
        if (view.getUint16(from + JPEG_SIGN.length) !== parts.length) return null;
        parts.push(bytes.subarray(from + head, at + 2 + size));
        if (parts.length === view.getUint16(from + JPEG_SIGN.length + 2)) break;
      }
      at += 2 + size;
    }
  }
  if (!parts.length) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(joined(parts)); } catch { return null; }
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e6;
const pair = (value: unknown): value is [number, number] => Array.isArray(value) && value.length === 2 && value.every(finite);
function rectOf(value: unknown): Rect | null {
  const { x, y, width, height } = (value ?? {}) as Rect;
  return [x, y, width, height].every(finite) && width > 0 && height > 0 ? { x, y, width, height } : null;
}

function markOf(value: unknown): Mark | null {
  const mark = (value ?? {}) as Record<string, unknown>;
  if (mark.kind === "blur") { const rect = rectOf(mark.rect); return rect && { kind: "blur", rect }; }
  const { color, width } = mark;
  if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color) || !finite(width) || width <= 0) return null;
  switch (mark.kind) {
    case "pen": case "highlighter": {
      const { points } = mark;
      return Array.isArray(points) && points.length >= 2 && points.length % 2 === 0 && points.every(finite) ? { kind: mark.kind, color, width, points } : null;
    }
    case "arrow": return pair(mark.from) && pair(mark.to) ? { kind: "arrow", color, width, from: mark.from, to: mark.to } : null;
    case "box": { const rect = rectOf(mark.rect); return rect && { kind: "box", color, width, rect }; }
    case "text": return pair(mark.at) && typeof mark.text === "string" && mark.text ? { kind: "text", color, width, at: mark.at, text: mark.text } : null;
    default: return null;
  }
}

/** The edit inside a picture, or null when it has none or it cannot be trusted whole: files come from elsewhere. */
export function editIn(bytes: Uint8Array): Edit | null {
  const text = editText(bytes);
  if (text === null) return null;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    if (raw.v !== 1 || typeof raw.original !== "string" || typeof raw.hash !== "string" || !Array.isArray(raw.marks)
      || !finite(raw.width) || !finite(raw.height)) return null;
    if (!raw.original || raw.original.split("/").some((part) => !part || part.startsWith(".")) || /[\\\0]/.test(raw.original)) return null;
    const marks = raw.marks.map(markOf);
    const crop = raw.crop === null ? null : rectOf(raw.crop);
    if (marks.some((mark) => mark === null) || (raw.crop !== null && !crop)) return null;
    return { original: raw.original, hash: raw.hash, width: raw.width, height: raw.height, marks: marks as Mark[], crop };
  } catch { return null; }
}

/** Where the original of an edited picture may be: beside it, then where it was. */
export function originalPlaces(path: string, original: string): string[] {
  return [...new Set([folderOf(path) + nameOf(original), original])].filter((place) => place !== path);
}

/** Text of a PDF as a quote in a note, with a link to its page. */
export function quoteMarkdown(text: string, path: string, page: number, place = `page=${page}`): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim()).filter(Boolean);
  // What would be a heading, list, table or link in the note stays plain text.
  const plain = (line: string) => line.replace(/([\\`*_[\]<>|~$])/g, "\\$1").replace(/^([#+-]|\d+[.)])(?=\s)/, (sign) => sign.length > 1 ? `${sign.slice(0, -1)}\\${sign.at(-1)}` : `\\${sign}`)
    .replace(/#(?=[\p{L}\p{N}])/gu, "\\#");
  const name = nameOf(path).replace(/\.pdf$/i, "").replace(/[[\]|]/g, " ").trim();
  return `${lines.map((line) => `> ${plain(line)}`).join("\n")}\n>\n> — [[${path}#${place}|${name}, page ${page}]]\n`;
}
