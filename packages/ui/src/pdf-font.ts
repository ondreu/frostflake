// The fonts of an exported PDF: read from WOFF files (zlib, which every
// engine can unpack) and cut down to the letters a document uses. Glyph
// numbers stay as they are, so a page's codes are the font's own numbers.

export async function inflate(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
}
export async function deflate(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
}

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Zero-filled so its length is a multiple of four, as the format wants tables to be. */
function joined(parts: Uint8Array[], pad = false): Uint8Array {
  const size = (part: Uint8Array) => pad ? (part.length + 3) & ~3 : part.length;
  const out = new Uint8Array(parts.reduce((sum, part) => sum + size(part), 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += size(part); }
  return out;
}

export class PdfFont {
  private readonly tables: Map<string, Uint8Array>;
  private readonly glyphs: Map<number, number>;
  private readonly loca: number[];
  private readonly widths: number[];
  readonly unitsPerEm: number;
  readonly ascent: number;
  readonly descent: number;
  readonly capHeight: number;
  readonly box: number[];

  private constructor(tables: Map<string, Uint8Array>) {
    const table = (tag: string) => {
      const found = tables.get(tag);
      if (!found) throw new Error(`the font has no ${tag}`);
      return viewOf(found);
    };
    const head = table("head"), hhea = table("hhea"), count = table("maxp").getUint16(4);
    const offsets = table("loca"), wide = head.getInt16(50) === 1;
    const hmtx = table("hmtx"), measured = hhea.getUint16(34);
    const os2 = tables.has("OS/2") ? table("OS/2") : null;
    this.tables = tables;
    this.glyphs = cmap(table("cmap"));
    this.loca = Array.from({ length: count + 1 }, (_, id) => wide ? offsets.getUint32(id * 4) : offsets.getUint16(id * 2) * 2);
    this.widths = Array.from({ length: count }, (_, id) => hmtx.getUint16(Math.min(id, measured - 1) * 4));
    this.unitsPerEm = head.getUint16(18);
    this.ascent = hhea.getInt16(4);
    this.descent = hhea.getInt16(6);
    this.capHeight = os2 && os2.getUint16(0) >= 2 ? os2.getInt16(88) : Math.round(this.ascent * .7);
    this.box = [36, 38, 40, 42].map((at) => head.getInt16(at));
  }

  static async read(file: Uint8Array): Promise<PdfFont> {
    const view = viewOf(file);
    if (view.getUint32(0) !== 0x774f4646) throw new Error("not a WOFF font");
    const tables = new Map<string, Uint8Array>();
    for (let index = 0; index < view.getUint16(12); index++) {
      const at = 44 + index * 20;
      const tag = String.fromCharCode(...file.subarray(at, at + 4));
      const start = view.getUint32(at + 4), packed = view.getUint32(at + 8), size = view.getUint32(at + 12);
      const bytes = file.subarray(start, start + packed);
      tables.set(tag, packed < size ? await inflate(bytes) : bytes);
    }
    return new PdfFont(tables);
  }

  /** The glyph of a character, or 0. */
  glyph(point: number): number { return this.glyphs.get(point) ?? 0; }
  /** In thousandths of the font size. */
  width(glyph: number): number { return (this.widths[glyph] ?? 0) * 1000 / this.unitsPerEm; }
  get glyphCount(): number { return this.widths.length; }

  /** The font file with only these glyphs drawn. */
  subset(used: ReadonlySet<number>): Uint8Array {
    const source = this.tables.get("glyf")!, view = viewOf(source);
    const kept = new Set([0, ...used]);
    // A letter with an accent can be made of two others.
    for (const id of kept) {
      const start = this.loca[id];
      if (this.loca[id + 1] === start || view.getInt16(start) >= 0) continue;
      for (let at = start + 10; ;) {
        const flags = view.getUint16(at);
        kept.add(view.getUint16(at + 2));
        at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 64 ? 4 : flags & 128 ? 8 : 0);
        if (!(flags & 32)) break;
      }
    }
    const pieces: Uint8Array[] = [], loca = new Uint8Array(this.loca.length * 4), places = viewOf(loca);
    let at = 0;
    for (let id = 0; id < this.loca.length - 1; id++) {
      places.setUint32(id * 4, at);
      if (!kept.has(id)) continue;
      const piece = source.subarray(this.loca[id], this.loca[id + 1]);
      pieces.push(piece);
      at += (piece.length + 3) & ~3;
    }
    places.setUint32((this.loca.length - 1) * 4, at);
    const head = this.tables.get("head")!.slice();
    viewOf(head).setInt16(50, 1);
    viewOf(head).setUint32(8, 0);
    const tables: [string, Uint8Array][] = [["glyf", joined(pieces, true)], ["head", head], ["loca", loca]];
    for (const tag of ["cvt ", "fpgm", "hhea", "hmtx", "maxp", "prep"]) if (this.tables.has(tag)) tables.push([tag, this.tables.get(tag)!]);
    tables.sort(([a], [b]) => a < b ? -1 : 1);
    return sfnt(tables);
  }
}

function sfnt(tables: [string, Uint8Array][]): Uint8Array {
  const count = tables.length, power = Math.floor(Math.log2(count));
  const top = new Uint8Array(12 + count * 16), view = viewOf(top);
  view.setUint32(0, 0x00010000);
  view.setUint16(4, count);
  view.setUint16(6, 16 << power);
  view.setUint16(8, power);
  view.setUint16(10, count * 16 - (16 << power));
  let offset = top.length;
  tables.forEach(([tag, bytes], index) => {
    const at = 12 + index * 16;
    for (let letter = 0; letter < 4; letter++) top[at + letter] = tag.charCodeAt(letter);
    view.setUint32(at + 4, checksum(bytes));
    view.setUint32(at + 8, offset);
    view.setUint32(at + 12, bytes.length);
    offset += (bytes.length + 3) & ~3;
  });
  return joined([top, ...tables.map(([, bytes]) => bytes)], true);
}

function checksum(bytes: Uint8Array): number {
  let sum = 0;
  for (let at = 0; at < bytes.length; at += 4) {
    sum = (sum + ((bytes[at] << 24 | (bytes[at + 1] ?? 0) << 16 | (bytes[at + 2] ?? 0) << 8 | (bytes[at + 3] ?? 0)) >>> 0)) >>> 0;
  }
  return sum;
}

/** Character to glyph, from the font's Unicode table (format 12 or 4). */
function cmap(view: DataView): Map<number, number> {
  const found = new Map<number, number>();
  const read = (at: number) => {
    const format = view.getUint16(at);
    if (format === 12) {
      for (let group = 0; group < view.getUint32(at + 12); group++) {
        const place = at + 16 + group * 12, first = view.getUint32(place), last = view.getUint32(place + 4), glyph = view.getUint32(place + 8);
        for (let point = first; point <= last; point++) found.set(point, glyph + point - first);
      }
    } else if (format === 4) {
      const pairs = view.getUint16(at + 6);
      for (let segment = 0; segment < pairs; segment += 2) {
        const last = view.getUint16(at + 14 + segment), first = view.getUint16(at + 16 + pairs + segment);
        const delta = view.getUint16(at + 16 + pairs * 2 + segment), where = at + 16 + pairs * 3 + segment, range = view.getUint16(where);
        for (let point = first; point <= last && point < 0xffff; point++) {
          const glyph = range ? view.getUint16(where + range + (point - first) * 2) : point;
          if (range && !glyph) continue;
          found.set(point, (glyph + delta) & 0xffff);
        }
      }
    }
  };
  for (let index = 0; index < view.getUint16(2); index++) {
    const platform = view.getUint16(4 + index * 8);
    if (platform === 0 || platform === 3) read(view.getUint32(8 + index * 8));
  }
  return found;
}
