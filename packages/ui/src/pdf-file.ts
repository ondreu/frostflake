// Writes a PDF file: pages with text, drawings and pictures, links, and
// bookmarks. PDF 1.7, one stream per page, no library. What is on a page is
// decided in pdf-draw.ts; this only knows the file format.
import { deflate, type PdfFont } from "./pdf-font.ts";

const encoder = new TextEncoder();

/** A number as PDF takes it: never `1e-7`. */
export const num = (value: number): string => {
  const text = (Math.round(value * 1000) / 1000).toString();
  return text.includes("e") ? "0" : text;
};
/** A text string for titles and bookmarks: UTF-16, so every script works. */
export function textString(text: string): string {
  let hex = "FEFF";
  for (let at = 0; at < text.length; at++) hex += text.charCodeAt(at).toString(16).padStart(4, "0");
  return `<${hex.toUpperCase()}>`;
}
/** A link address: plain ASCII with the characters PDF treats specially marked. */
const uriString = (uri: string) => `(${encodeURI(uri).replace(/%25([0-9a-f]{2})/gi, "%$1").replace(/[\\()]/g, "\\$&")})`;

export type Box = { x: number; y: number; width: number; height: number };
/** A place in the document: a page and how far down it is, in points. */
export type Place = { page: number; y: number };
export type Bookmark = { title: string; level: number; place: Place };
type Link = { box: Box; uri?: string; target?: string };

/** Codes above every glyph number, for characters the font cannot draw: they are only for copying and searching. */
class FontUse {
  readonly glyphs = new Map<number, string>();
  private readonly unseen = new Map<string, number>();
  readonly font: PdfFont;
  readonly name: string;
  constructor(font: PdfFont, name: string) { this.font = font; this.name = name; }
  code(text: string, glyph: number): string {
    if (glyph && !this.glyphs.has(glyph)) this.glyphs.set(glyph, text);
    return glyph.toString(16).padStart(4, "0");
  }
  hidden(text: string): string {
    let code = this.unseen.get(text);
    if (code === undefined) {
      code = this.font.glyphCount + this.unseen.size;
      if (code > 0xfffe) return "0000";
      this.unseen.set(text, code);
    }
    return code.toString(16).padStart(4, "0");
  }
  get codes(): [number, string][] {
    return [...this.glyphs, ...[...this.unseen].map(([text, code]): [number, string] => [code, text])].sort((a, b) => a[0] - b[0]);
  }
}

export type Picture = {
  width: number; height: number;
  /** `jpeg` holds the file as it is, `pixels` unpacked RGB. */
  kind: "jpeg" | "pixels"; bytes: Uint8Array; components?: 1 | 3 | 4;
  /** One byte of opacity per pixel. */
  mask?: Uint8Array;
};

export class PdfPage {
  readonly parts: string[] = [];
  readonly links: Link[] = [];
  readonly images = new Set<string>();
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) { this.width = width; this.height = height; }
  add(line: string): void { this.parts.push(line); }
}

export class PdfFile {
  private readonly bodies: (Uint8Array | null)[] = [null];
  private readonly pages: PdfPage[] = [];
  private readonly fonts = new Map<PdfFont, FontUse>();
  private readonly images = new Map<string, number>();
  private readonly pictures = new Map<unknown, string>();
  private readonly alphas = new Map<string, string>();
  /** Where links inside the document lead. */
  readonly places = new Map<string, Place>();
  readonly bookmarks: Bookmark[] = [];

  page(width: number, height: number): PdfPage {
    const page = new PdfPage(width, height);
    this.pages.push(page);
    return page;
  }

  font(font: PdfFont): FontUse {
    let use = this.fonts.get(font);
    if (!use) this.fonts.set(font, use = new FontUse(font, `F${this.fonts.size + 1}`));
    return use;
  }

  /** The name of an opacity, for `gs`. */
  alpha(value: number): string {
    const text = num(value);
    let name = this.alphas.get(text);
    if (!name) this.alphas.set(text, name = `A${this.alphas.size + 1}`);
    return name;
  }

  /** Puts a picture into the file once per `key`; returns its name on a page. */
  async picture(page: PdfPage, key: unknown, make: () => Promise<Picture | null>): Promise<string | null> {
    let name = this.pictures.get(key);
    if (!name) {
      const picture = await make();
      if (!picture) return null;
      name = `I${this.pictures.size + 1}`;
      const mask = picture.mask && await this.stream(`/Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} /ColorSpace /DeviceGray /BitsPerComponent 8`, picture.mask);
      const space = picture.components === 1 ? "/DeviceGray" : picture.components === 4 ? "/DeviceCMYK /Decode [1 0 1 0 1 0 1 0]" : "/DeviceRGB";
      const head = `/Type /XObject /Subtype /Image /Width ${picture.width} /Height ${picture.height} /ColorSpace ${space} /BitsPerComponent 8${mask ? ` /SMask ${mask} 0 R` : ""}`;
      this.images.set(name, picture.kind === "jpeg" ? this.object(`<< ${head} /Filter /DCTDecode /Length ${picture.bytes.length} >>`, picture.bytes) : await this.stream(head, picture.bytes));
      this.pictures.set(key, name);
    }
    page.images.add(name);
    return name;
  }

  private object(head: string, stream?: Uint8Array): number {
    this.bodies.push(encode(head, stream));
    return this.bodies.length - 1;
  }
  private async stream(head: string, bytes: Uint8Array): Promise<number> {
    const packed = await deflate(bytes);
    return this.object(`<< ${head} /Filter /FlateDecode /Length ${packed.length} >>`, packed);
  }
  private reserve(): number { return this.bodies.push(null) - 1; }

  /** The finished file. */
  async bytes(info: { title: string; author?: string; lang: string; made: Date }): Promise<Uint8Array> {
    const tree = this.reserve();
    const fonts: string[] = [];
    for (const use of this.fonts.values()) fonts.push(`/${use.name} ${await this.fontObject(use)} 0 R`);
    const states = [...this.alphas].map(([value, name]) => `/${name} << /Type /ExtGState /ca ${value} /CA ${value} >>`);
    const shared = this.object(`<< /Font << ${fonts.join(" ")} >> /ExtGState << ${states.join(" ")} >> /XObject << ${[...this.images].map(([name, id]) => `/${name} ${id} 0 R`).join(" ")} >> >>`);
    const ids = this.pages.map(() => this.reserve());
    const goTo = ({ page, y }: Place) => `[${ids[page]} 0 R /XYZ null ${num(this.pages[page].height - y)} null]`;
    for (const [index, page] of this.pages.entries()) {
      const content = await this.stream("", encoder.encode(page.parts.join("\n")));
      const links = page.links.flatMap(({ box, uri, target }) => {
        const place = target === undefined ? undefined : this.places.get(target);
        const action = uri ? `/A << /S /URI /URI ${uriString(uri)} >>` : place ? `/Dest ${goTo(place)}` : null;
        return action ? [`<< /Type /Annot /Subtype /Link /Border [0 0 0] /F 4 /Rect [${[box.x, page.height - box.y - box.height, box.x + box.width, page.height - box.y].map(num).join(" ")}] ${action} >>`] : [];
      });
      this.bodies[ids[index]] = encode(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Resources ${shared} 0 R /Contents ${content} 0 R${links.length ? ` /Annots [${links.join("\n")}]` : ""} >>`);
    }
    this.bodies[tree] = encode(`<< /Type /Pages /Count ${ids.length} /Kids [${ids.map((id) => `${id} 0 R`).join(" ")}] >>`);
    const outline = this.outline(goTo);
    const catalog = this.object(`<< /Type /Catalog /Pages ${tree} 0 R /Lang ${textString(info.lang)} /ViewerPreferences << /DisplayDocTitle true >>${outline ? ` /Outlines ${outline} 0 R /PageMode /UseOutlines` : ""} >>`);
    const stamp = info.made.toISOString().replace(/[-:T]/g, "").slice(0, 14);
    const about = this.object(`<< /Title ${textString(info.title)}${info.author ? ` /Author ${textString(info.author)}` : ""} /Creator (Frostflake) /Producer (Frostflake) /CreationDate (D:${stamp}Z) >>`);

    const parts: Uint8Array[] = [encoder.encode("%PDF-1.7\n"), Uint8Array.of(37, 226, 227, 207, 211, 10)];
    let at = parts[0].length + parts[1].length;
    const offsets: number[] = [];
    for (let id = 1; id < this.bodies.length; id++) {
      offsets.push(at);
      for (const part of [encoder.encode(`${id} 0 obj\n`), this.bodies[id]!, encoder.encode("\nendobj\n")]) { parts.push(part); at += part.length; }
    }
    parts.push(encoder.encode(`xref\n0 ${this.bodies.length}\n0000000000 65535 f \n${offsets.map((offset) => `${`${offset}`.padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${this.bodies.length} /Root ${catalog} 0 R /Info ${about} 0 R >>\nstartxref\n${at}\n%%EOF\n`));
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let place = 0;
    for (const part of parts) { out.set(part, place); place += part.length; }
    return out;
  }

  /** The bookmarks as a tree: a heading holds the smaller ones after it. */
  private outline(goTo: (place: Place) => string): number | null {
    if (!this.bookmarks.length) return null;
    type Node = { id: number; title: string; place: Place; level: number; children: Node[] };
    const root: Node = { id: this.reserve(), title: "", place: { page: 0, y: 0 }, level: 0, children: [] };
    const open = [root];
    for (const { title, level, place } of this.bookmarks) {
      while (open.length > 1 && open[open.length - 1].level >= level) open.pop();
      const node: Node = { id: this.reserve(), title, place, level, children: [] };
      open[open.length - 1].children.push(node);
      open.push(node);
    }
    const count = (node: Node): number => node.children.reduce((sum, child) => sum + 1 + count(child), 0);
    const inside = (node: Node) => node.children.length ? ` /First ${node.children[0].id} 0 R /Last ${node.children[node.children.length - 1].id} 0 R /Count ${count(node)}` : "";
    const write = (node: Node) => node.children.forEach((child, index) => {
      const before = node.children[index - 1], after = node.children[index + 1];
      this.bodies[child.id] = encode(`<< /Title ${textString(child.title)} /Parent ${node.id} 0 R${before ? ` /Prev ${before.id} 0 R` : ""}${after ? ` /Next ${after.id} 0 R` : ""} /Dest ${goTo(child.place)}${inside(child)} >>`);
      write(child);
    });
    this.bodies[root.id] = encode(`<< /Type /Outlines${inside(root)} >>`);
    write(root);
    return root.id;
  }

  private async fontObject(use: FontUse): Promise<number> {
    const { font } = use, scale = (value: number) => num(value * 1000 / font.unitsPerEm);
    const file = font.subset(new Set(use.glyphs.keys()));
    const program = await this.stream(`/Length1 ${file.length}`, file);
    // Six capitals mark a font that holds only some of its letters.
    const name = `FROSTF+Print${use.name}`;
    const descriptor = this.object(`<< /Type /FontDescriptor /FontName /${name} /Flags 4 /FontBBox [${font.box.map(scale).join(" ")}] /ItalicAngle 0 /Ascent ${scale(font.ascent)} /Descent ${scale(font.descent)} /CapHeight ${scale(font.capHeight)} /StemV 80 /FontFile2 ${program} 0 R >>`);
    const codes = use.codes;
    const widths = codes.map(([code]) => `${code} [${num(code < font.glyphCount ? font.width(code) : 0)}]`).join(" ");
    const child = this.object(`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /DW 1000 /W [${widths}] /CIDToGIDMap /Identity >>`);
    const hex = (text: string) => { let out = ""; for (let at = 0; at < text.length; at++) out += text.charCodeAt(at).toString(16).padStart(4, "0"); return out; };
    const lines: string[] = [];
    for (let at = 0; at < codes.length; at += 100) {
      const some = codes.slice(at, at + 100);
      lines.push(`${some.length} beginbfchar`, ...some.map(([code, text]) => `<${code.toString(16).padStart(4, "0")}> <${hex(text)}>`), "endbfchar");
    }
    const unicode = await this.stream("", encoder.encode(`/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${lines.join("\n")}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`));
    return this.object(`<< /Type /Font /Subtype /Type0 /BaseFont /${name} /Encoding /Identity-H /DescendantFonts [${child} 0 R] /ToUnicode ${unicode} 0 R >>`);
  }
}

function encode(head: string, stream?: Uint8Array): Uint8Array {
  if (!stream) return encoder.encode(head);
  const top = encoder.encode(`${head}\nstream\n`), end = encoder.encode("\nendstream");
  const out = new Uint8Array(top.length + stream.length + end.length);
  out.set(top);
  out.set(stream, top.length);
  out.set(end, top.length + stream.length);
  return out;
}
