// Draws a page of the preview into the PDF: every letter where the browser put
// it, boxes and drawings as shapes, pictures as pictures. The page has to stand
// in the document at 1:1; it may be out of sight.
import { type PdfFile, type PdfPage, type Picture, num } from "./pdf-file.ts";
import { PdfFont } from "./pdf-font.ts";
import { boxSegments, corners, ellipseSegments, pathSegments, times, viewMatrix, type Matrix, type Segment } from "./pdf-path.ts";
import { boxesOf, boxOf, drawnLength, paper, type Box } from "./pdf-zoom.ts";

/** A pixel in points. */
const PT = .75;
type Rgba = [number, number, number, number];
type Line = { color: Rgba; kind: "under" | "through"; offset: number; thick: number; dash: boolean };
type State = { alpha: number; lines: Line[]; link: { uri?: string; target?: string } | null };
type Window = { top: number; bottom: number } | null;

export type FaceSource = { family: string; bold: boolean; italic: boolean; url: string };
export type Face = { font: PdfFont; bold: boolean; italic: boolean };
export type Missing = { pictures: number };

/** The fonts the page can be set in, read when they are first needed. */
export class Faces {
  private readonly sources: FaceSource[];
  private readonly read = new Map<string, Promise<PdfFont>>();
  constructor(sources: FaceSource[]) { this.sources = sources; }
  async find(families: string, weight: number, italic: boolean): Promise<Face | null> {
    const wanted = families.split(",")[0].trim().replace(/^["']|["']$/g, "");
    const own = this.sources.filter(({ family }) => family === wanted);
    if (!own.length) return null;
    const bold = weight > 500, score = (face: FaceSource) => (face.bold === bold ? 2 : 0) + (face.italic === italic ? 1 : 0);
    const best = own.reduce((a, b) => score(b) > score(a) ? b : a);
    let font = this.read.get(best.url);
    if (!font) this.read.set(best.url, font = fetch(best.url).then(async (answer) => {
      if (!answer.ok) throw new Error("a font could not be read");
      return PdfFont.read(new Uint8Array(await answer.arrayBuffer()));
    }));
    return { font: await font, bold: best.bold, italic: best.italic };
  }
}

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export class PageWriter {
  private readonly pdf: PdfFile;
  private readonly faces: Faces;
  readonly missing: Missing = { pictures: 0 };
  private readonly colors = new Map<string, Rgba>();
  private readonly baselines = new Map<string, number>();
  private readonly paint = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true })!;
  private page!: PdfPage;
  private zero = { x: 0, y: 0 };
  private index = 0;
  private picture: SVGSVGElement | null = null;

  constructor(pdf: PdfFile, faces: Faces) { this.pdf = pdf; this.faces = faces; }

  async write(sheet: HTMLElement, index: number): Promise<void> {
    const box = boxOf(sheet);
    this.page = this.pdf.page(box.width * PT, box.height * PT);
    this.zero = { x: box.left, y: box.top };
    this.index = index;
    // From here on: pixels, from the top left corner, as the browser counts them.
    this.page.add(`${PT} 0 0 -${PT} 0 ${num(box.height * PT)} cm`);
    for (const child of sheet.childNodes) await this.node(child, { alpha: 1, lines: [], link: null }, null);
  }

  private async node(node: Node, state: State, window: Window): Promise<void> {
    if (node instanceof Text) return this.text(node, state, window);
    if (!(node instanceof HTMLElement || node instanceof SVGElement)) return;
    const style = getComputedStyle(node);
    if (style.display === "none") return;
    const box = boxOf(node);
    const top = box.top - this.zero.y, bottom = box.bottom - this.zero.y;
    if (window && box.height > 0 && style.display !== "contents" && (bottom <= window.top + .3 || top >= window.bottom - .3)) return;
    const shown = style.visibility === "visible", alpha = state.alpha * Number(style.opacity);
    if (alpha === 0) return;
    if (node instanceof SVGSVGElement) { if (shown) await this.drawing(node, alpha); return; }
    if (!(node instanceof HTMLElement)) return;
    if (node.classList.contains("pdf-slice")) window = { top, bottom };
    const cut = node.dataset.cut !== undefined;
    if (cut) this.page.add(`q ${num(-20)} ${num(top)} ${num(this.page.width / PT + 40)} ${num(bottom - top)} re W n`);
    this.marks(node, top, window);
    if (shown) this.frame(node, style, alpha);
    const next: State = { alpha, link: linkOf(node) ?? state.link, lines: [...state.lines, ...this.linesOf(style)] };
    if (next.link && next.link !== state.link) for (const each of boxesOf(node)) {
      if (each.width > 0 && !(window && (each.bottom - this.zero.y <= window.top + .3 || each.top - this.zero.y >= window.bottom - .3))) {
        this.page.links.push({ box: { x: (each.left - this.zero.x) * PT, y: (each.top - this.zero.y) * PT, width: each.width * PT, height: each.height * PT }, ...next.link });
      }
    }
    if (node instanceof HTMLImageElement) { if (shown) await this.image(node, style, alpha); }
    else {
      const clips = /hidden|clip/.test(style.overflowX + style.overflowY) && (node.scrollWidth > node.clientWidth + 1 || node.scrollHeight > node.clientHeight + 1) && box.width > 0 && style.display !== "inline";
      if (clips) this.page.add(`q ${num(box.left - this.zero.x)} ${num(top)} ${num(box.width)} ${num(bottom - top)} re W n`);
      for (const child of node.childNodes) await this.node(child, next, window);
      if (clips) this.page.add("Q");
    }
    if (cut) this.page.add("Q");
  }

  /** Where links inside the document lead, and its bookmarks. */
  private marks(node: HTMLElement, top: number, window: Window): void {
    if (window && top < window.top - 1) return;
    const place = { page: this.index, y: Math.max(0, top - 6) * PT };
    const names = [node.id && `#${node.id}`, node.dataset.footnoteRef && `#fnref-${node.dataset.footnoteRef}`, node.dataset.heading !== undefined && headingName(node.dataset.heading)];
    for (const name of names) if (name && !this.pdf.places.has(name)) this.pdf.places.set(name, place);
    if (node.dataset.heading) this.pdf.bookmarks.push({ title: node.dataset.heading, level: Number(node.dataset.level), place });
  }

  private color(css: string): Rgba {
    let known = this.colors.get(css);
    if (!known) {
      const plain = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(css);
      if (plain) known = [Number(plain[1]), Number(plain[2]), Number(plain[3]), plain[4] === undefined ? 1 : Number(plain[4])];
      else {
        // Mixed colours come in many notations; the browser itself reads them.
        this.paint.clearRect(0, 0, 1, 1);
        this.paint.fillStyle = "#000";
        this.paint.fillStyle = css;
        this.paint.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = this.paint.getImageData(0, 0, 1, 1).data;
        known = [r, g, b, a / 255];
      }
      this.colors.set(css, known);
    }
    return known;
  }
  private ink([r, g, b, a]: Rgba, alpha: number, stroke = false): string {
    const opacity = a * alpha;
    return `${num(r / 255)} ${num(g / 255)} ${num(b / 255)} ${stroke ? "RG" : "rg"}${opacity < .999 ? ` /${this.pdf.alpha(opacity)} gs` : ""}`;
  }

  /** The background and borders of a box; one that runs over several lines has several. */
  private frame(node: HTMLElement, style: CSSStyleDeclaration, alpha: number): void {
    const back = this.color(style.backgroundColor);
    const sides = (["Top", "Right", "Bottom", "Left"] as const).map((side) => ({
      width: style[`border${side}Style`] === "none" ? 0 : parseFloat(style[`border${side}Width`]), kind: style[`border${side}Style`], color: this.color(style[`border${side}Color`]) }));
    const lined = sides.some(({ width, color }) => width > 0 && color[3] > 0);
    if (!back[3] && !lined) return;
    const round = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(parseFloat);
    const boxes = style.display === "inline" ? boxesOf(node) : [boxOf(node)];
    for (const box of boxes) {
      if (!box.width || !box.height) continue;
      const x = box.left - this.zero.x, y = box.top - this.zero.y, percent = /%/.test(style.borderTopLeftRadius);
      const radii = percent ? round.map((each) => each / 100 * box.width) : round;
      if (back[3]) this.page.add(`q ${this.ink(back, alpha)} ${path(boxSegments(x, y, box.width, box.height, radii))} f Q`);
      if (!lined) continue;
      const [first] = sides;
      if (sides.every(({ width, kind, color }) => width === first.width && kind === first.kind && `${color}` === `${first.color}`)) {
        const half = first.width / 2;
        this.page.add(`q ${this.ink(first.color, alpha, true)} ${num(first.width)} w ${dashes(first.kind, first.width)}${path(boxSegments(x + half, y + half, box.width - first.width, box.height - first.width, radii.map((each) => Math.max(0, each - half))))} S Q`);
        continue;
      }
      sides.forEach(({ width, color, kind }, side) => {
        if (!width || !color[3]) return;
        const area = [[x, y, box.width, width], [x + box.width - width, y, width, box.height], [x, y + box.height - width, box.width, width], [x, y, width, box.height]][side];
        if (kind === "solid" || kind === "double") this.page.add(`q ${this.ink(color, alpha)} ${area.map(num).join(" ")} re f Q`);
        else {
          const [ax, ay, aw, ah] = area, flat = side % 2 === 0;
          this.page.add(`q ${this.ink(color, alpha, true)} ${num(width)} w ${dashes(kind, width)}${num(flat ? ax : ax + aw / 2)} ${num(flat ? ay + ah / 2 : ay)} m ${num(flat ? ax + aw : ax + aw / 2)} ${num(flat ? ay + ah / 2 : ay + ah)} l S Q`);
        }
      });
    }
  }

  private linesOf(style: CSSStyleDeclaration): Line[] {
    const kinds = style.textDecorationLine;
    if (!kinds || kinds === "none") return [];
    const size = parseFloat(style.fontSize), thick = parseFloat(style.textDecorationThickness) || Math.max(.6, size / 16), color = this.color(style.textDecorationColor), dash = /dashed|dotted/.test(style.textDecorationStyle);
    const offset = parseFloat(style.textUnderlineOffset) || size * .14;
    return [...(kinds.includes("underline") ? [{ kind: "under" as const, color, thick, offset, dash }] : []), ...(kinds.includes("line-through") ? [{ kind: "through" as const, color, thick, offset: size * .3, dash }] : [])];
  }

  /** How far the baseline is under the top of a line's letters. */
  private baseline(style: CSSStyleDeclaration): number {
    const key = [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle].join("|");
    let known = this.baselines.get(key);
    if (known === undefined) {
      const probe = document.createElement("span"), foot = document.createElement("span");
      probe.style.cssText = "position:fixed;left:-999px;top:0;white-space:pre;line-height:normal";
      probe.style.setProperty("zoom", `${paper.zoom}`);
      Object.assign(probe.style, { fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, fontStyle: style.fontStyle });
      foot.style.cssText = "display:inline-block;width:0;height:0";
      const letter = document.createTextNode("x");
      probe.append(letter, foot);
      document.body.append(probe);
      const range = document.createRange();
      range.selectNodeContents(letter);
      known = boxOf(foot).bottom - boxOf(range).top;
      probe.remove();
      this.baselines.set(key, known);
    }
    return known;
  }

  private async text(node: Text, state: State, window: Window): Promise<void> {
    if (!node.data) return;
    const parent = node.parentElement!, style = getComputedStyle(parent);
    if (style.visibility !== "visible") return;
    const range = document.createRange();
    range.selectNodeContents(node);
    const whole = boxOf(range);
    if (!whole.width || !whole.height || window && (whole.bottom - this.zero.y <= window.top || whole.top - this.zero.y >= window.bottom)) return;
    const face = await this.faces.find(style.fontFamily, Number(style.fontWeight), style.fontStyle !== "normal");
    const size = parseFloat(style.fontSize), base = this.baseline(style);
    type Letter = { text: string; glyph: number; x: number; right: number; top: number };
    const letters: Letter[] = [];
    for (const { segment, index } of segmenter.segment(node.data)) {
      range.setStart(node, index);
      range.setEnd(node, index + segment.length);
      let box: Box | null = null;
      for (const each of boxesOf(range)) if (!box || each.width > box.width || (each.width === box.width && each.top > box.top)) box = each;
      if (!box || (!box.width && !/\S/.test(segment))) continue;
      const top = box.top - this.zero.y, middle = top + box.height / 2;
      if (window && (middle < window.top || middle > window.bottom)) continue;
      let shown = /^[\t\n\r\u00a0 ]$/.test(segment) ? " " : segment === "\u00ad" ? "-" : segment;
      if (style.textTransform === "uppercase") shown = shown.toLocaleUpperCase(); else if (style.textTransform === "lowercase") shown = shown.toLocaleLowerCase();
      const plain = shown.normalize("NFC"), points = [...plain];
      letters.push({ text: shown, glyph: face && points.length === 1 ? face.font.glyph(plain.codePointAt(0)!) : 0, x: box.left - this.zero.x, right: box.right - this.zero.x, top });
    }
    const color = this.color(style.color);
    for (let from = 0; from < letters.length;) {
      const first = letters[from], own = first.glyph > 0;
      let to = from + 1;
      while (to < letters.length && Math.abs(letters[to].top - first.top) < 1 && (letters[to].glyph > 0) === own && letters[to].x >= letters[to - 1].x - 1) to++;
      const run = letters.slice(from, to), y = first.top + base, end = run[run.length - 1].right;
      from = to;
      const strike = (line: Line) => {
        const at = line.kind === "under" ? y + line.offset + line.thick / 2 : y - line.offset;
        this.page.add(`q ${this.ink(line.color, state.alpha, true)} ${num(line.thick)} w ${line.dash ? dashes("dashed", line.thick) : ""}${num(first.x)} ${num(at)} m ${num(end)} ${num(at)} l S Q`);
      };
      state.lines.filter(({ kind }) => kind === "under").forEach(strike);
      if (own && face) this.run(run, face, size, y, this.ink(color, state.alpha), color, state.alpha, Number(style.fontWeight) > 500 && !face.bold, style.fontStyle !== "normal" && !face.italic);
      else if (run.some(({ text }) => /[^\s\u200b-\u200f\u2060\ufeff]/.test(text))) await this.strange(run, style, size, y, state.alpha, style.color);
      state.lines.filter(({ kind }) => kind === "through").forEach(strike);
    }
  }

  private run(run: { text: string; glyph: number; x: number }[], { font }: Face, size: number, y: number, ink: string, color: Rgba, alpha: number, bold: boolean, slant: boolean): void {
    const use = this.pdf.font(font), parts: string[] = [];
    let codes = "", pen = run[0].x;
    for (const { text, glyph, x } of run) {
      const move = Math.round((pen - x) / size * 1000);
      if (Math.abs(move) >= 2) { if (codes) parts.push(`<${codes}>`); parts.push(`${move}`); codes = ""; pen -= move * size / 1000; }
      codes += use.code(text, glyph);
      pen += font.width(glyph) * size / 1000;
    }
    if (codes) parts.push(`<${codes}>`);
    // No bold of its own: the letters get an outline in the same ink.
    const thick = bold ? ` 2 Tr ${num(size * .03)} w ${this.ink(color, alpha, true)}` : "";
    this.page.add(`q BT ${ink}${thick} /${use.name} ${num(size)} Tf 1 0 ${slant ? ".2" : "0"} -1 ${num(run[0].x)} ${num(y)} Tm [${parts.join(" ")}] TJ ET Q`);
  }

  /** Letters no font of ours has (emoji, other scripts): a sharp picture, with the words under it to find and copy. */
  private async strange(run: { text: string; x: number; right: number }[], style: CSSStyleDeclaration, size: number, y: number, alpha: number, color: string, matrix: Matrix = [1, 0, 0, 1, 0, 0]): Promise<void> {
    const text = run.map((each) => each.text).join(""), x = run[0].x, width = run[run.length - 1].right - x;
    const scale = Math.min(6, 8000 / (width + size)), wide = Math.ceil((width + size) * scale), high = Math.ceil(size * 1.8 * scale);
    const font = `${style.fontStyle} ${style.fontWeight} ${size}px ${style.fontFamily}`;
    const name = await this.pdf.picture(this.page, `${font}|${color}|${text}`, async () => {
      const canvas = Object.assign(document.createElement("canvas"), { width: wide, height: high }), pen = canvas.getContext("2d")!;
      pen.scale(scale, scale);
      pen.font = font;
      pen.fillStyle = color;
      pen.textBaseline = "alphabetic";
      // Where the browser put each part, not where the canvas would.
      for (const { text: part, x: at } of run) pen.fillText(part, at - x + size / 2, size * 1.25);
      return pixels(pen.getImageData(0, 0, wide, high));
    });
    if (name) this.page.add(`q ${matrix.map(num).join(" ")} cm ${alpha < .999 ? `/${this.pdf.alpha(alpha)} gs ` : ""}${num(wide / scale)} 0 0 ${num(-high / scale)} ${num(x - size / 2)} ${num(y - size * 1.25 + high / scale)} cm /${name} Do Q`);
    const face = await this.faces.find("Frostflake Print", 400, false);
    if (!face) return;
    const use = this.pdf.font(face.font);
    for (const { text: part, x: at, right } of run) {
      if (!part.trim()) continue;
      // The code has no width of its own; a space after it carries it to the end of the letter.
      const space = face.font.glyph(32), stretch = (right - at) / (face.font.width(space) * size / 1000) * 100;
      this.page.add(`q ${matrix.map(num).join(" ")} cm BT 3 Tr /${use.name} ${num(size)} Tf ${num(stretch)} Tz 1 0 0 -1 ${num(at)} ${num(y)} Tm <${use.hidden(part)}> Tj ET Q`);
    }
  }

  private async image(image: HTMLImageElement, style: CSSStyleDeclaration, alpha: number): Promise<void> {
    const box = boxOf(image);
    if (!box.width || !box.height) return;
    const edge = [style.paddingLeft, style.paddingTop, style.paddingRight, style.paddingBottom].map(parseFloat);
    const left = box.left - this.zero.x + edge[0], top = box.top - this.zero.y + edge[1], width = box.width - edge[0] - edge[2], height = box.height - edge[1] - edge[3];
    const name = await this.pdf.picture(this.page, `${image.currentSrc || image.src}`, () => pictureOf(image, width, height)).catch(() => null);
    if (!name) { this.missing.pictures++; return this.gap(left, top, width, height); }
    const round = parseFloat(style.borderTopLeftRadius);
    this.page.add(`q ${round ? `${path(boxSegments(left, top, width, height, [round, round, round, round]))} W n ` : ""}${alpha < .999 ? `/${this.pdf.alpha(alpha)} gs ` : ""}${num(width)} 0 0 ${num(-height)} ${num(left)} ${num(top + height)} cm /${name} Do Q`);
  }
  /** Where a picture should be that could not be read. */
  private gap(x: number, y: number, width: number, height: number): void {
    this.page.add(`q .8 .85 .88 RG 1 w ${dashes("dashed", 1)}${path(boxSegments(x + .5, y + .5, width - 1, height - 1))} S Q`);
  }

  // ---- SVG ----

  private async drawing(svg: SVGSVGElement, alpha: number): Promise<void> {
    const box = boxOf(svg), style = getComputedStyle(svg);
    if (!box.width || !box.height) return;
    const clip = style.overflow !== "visible";
    if (clip) this.page.add(`q ${num(box.left - this.zero.x)} ${num(box.top - this.zero.y)} ${num(box.width)} ${num(box.height)} re W n`);
    const back = this.color(style.backgroundColor);
    if (back[3]) this.page.add(`q ${this.ink(back, alpha)} ${num(box.left - this.zero.x)} ${num(box.top - this.zero.y)} ${num(box.width)} ${num(box.height)} re f Q`);
    this.picture = svg;
    for (const child of svg.children) await this.shape(child, alpha);
    if (clip) this.page.add("Q");
  }

  /** From an element's own units to the page. Under CSS zoom engines disagree on the way to the screen, so only the way to the outermost picture is asked for; that one's place comes from its box. */
  private matrixOf(element: SVGGraphicsElement): Matrix | null {
    const found = element.getScreenCTM(), picture = this.picture, whole = picture?.getScreenCTM();
    if (!found || !picture || !whole) return null;
    const own = whole.inverse().multiply(found), box = boxOf(picture), view = picture.viewBox.baseVal, how = picture.preserveAspectRatio.baseVal;
    const place = { x: box.left - this.zero.x, y: box.top - this.zero.y, width: box.width, height: box.height };
    return times(viewMatrix(view?.width && view.height ? view : { ...place, x: 0, y: 0 }, place, how.align || 6, how.meetOrSlice === 2), [own.a, own.b, own.c, own.d, own.e, own.f]);
  }

  private async shape(element: Element, outer: number): Promise<void> {
    if (!(element instanceof SVGElement) || /^(defs|marker|symbol|mask|clipPath|title|desc|metadata|style|linearGradient|radialGradient|pattern|filter)$/.test(element.nodeName)) return;
    const style = getComputedStyle(element);
    if (style.display === "none") return;
    const alpha = outer * Number(style.opacity);
    if (alpha === 0) return;
    const limits = element instanceof SVGGraphicsElement ? this.limits(element, style) : null;
    if (limits) this.page.add(`q ${limits}`);
    if (element instanceof SVGTextElement) { if (style.visibility === "visible") await this.words(element, alpha); }
    else if (element instanceof SVGGeometryElement) { if (style.visibility === "visible") this.geometry(element, style, alpha); }
    else if (element instanceof SVGImageElement) await this.svgImage(element, element, alpha);
    else if (element instanceof SVGUseElement) await this.used(element, alpha);
    else if (element instanceof SVGSVGElement || element instanceof SVGGElement || element instanceof SVGAElement) {
      if (element instanceof SVGAElement && element.href.baseVal) {
        const box = boxOf(element), uri = webAddress(element.href.baseVal);
        if (uri) this.page.links.push({ box: { x: (box.left - this.zero.x) * PT, y: (box.top - this.zero.y) * PT, width: box.width * PT, height: box.height * PT }, uri });
      }
      for (const child of element.children) await this.shape(child, alpha);
    }
    if (limits) this.page.add("Q");
  }

  /** A clip, or a mask that is a box with holes in it (as an arrow has for its label). */
  private limits(element: SVGGraphicsElement, style: CSSStyleDeclaration): string | null {
    const out: string[] = [];
    for (const [kind, value] of [["clip", style.clipPath], ["mask", style.mask || element.getAttribute("mask") || ""]] as const) {
      const id = /url\(["']?#([^"')]+)/.exec(value)?.[1];
      const source = id ? element.ownerSVGElement?.querySelector(`#${CSS.escape(id)}`) : null, matrix = source && this.matrixOf(element);
      if (!source || !matrix) continue;
      const shapes = [...source.children].filter((child): child is SVGGeometryElement => child instanceof SVGGeometryElement);
      const segments = shapes.flatMap((child) => segmentsOf(child).map((segment) => moved(segment, matrix)));
      if (segments.length) out.push(`${path(segments)} ${kind === "mask" ? "W*" : "W"} n`);
    }
    return out.length ? out.join(" ") : null;
  }

  private geometry(element: SVGGeometryElement, style: CSSStyleDeclaration, alpha: number): void {
    const matrix = this.matrixOf(element), segments = matrix ? segmentsOf(element) : [];
    if (!matrix || !segments.length) return;
    const fill = this.fillOf(element, style.fill), stroke = this.fillOf(element, style.stroke), width = drawnLength(style.strokeWidth);
    const filled = fill && !(element instanceof SVGLineElement), stroked = stroke && width > 0;
    const drawn = path(segments), at = `${matrix.map(num4).join(" ")} cm`;
    if (filled) this.page.add(`q ${at} ${this.ink(fill, alpha * Number(style.fillOpacity))} ${drawn} ${style.fillRule === "evenodd" ? "f*" : "f"} Q`);
    if (stroked) {
      const gaps = style.strokeDasharray.split(/[\s,]+/).map(drawnLength).filter((each) => each >= 0);
      const cap = { butt: 0, round: 1, square: 2 }[style.strokeLinecap] ?? 0, join = { miter: 0, round: 1, bevel: 2 }[style.strokeLinejoin] ?? 0;
      this.page.add(`q ${at} ${this.ink(stroke, alpha * Number(style.strokeOpacity), true)} ${num4(width)} w ${cap} J ${join} j${gaps.some(Boolean) ? ` [${gaps.map(num).join(" ")}] ${num(drawnLength(style.strokeDashoffset) || 0)} d` : ""} ${drawn} S Q`);
    }
    this.heads(element, style, segments, matrix, width, alpha);
  }

  private heads(element: SVGGeometryElement, style: CSSStyleDeclaration, segments: Segment[], matrix: Matrix, width: number, alpha: number): void {
    const wanted = { start: style.markerStart, mid: style.markerMid, end: style.markerEnd };
    if (Object.values(wanted).every((value) => !value || value === "none")) return;
    for (const { x, y, angle, at } of corners(segments)) {
      const id = /#([^"')]+)/.exec(wanted[at] ?? "")?.[1], marker = id && element.ownerSVGElement?.querySelector(`#${CSS.escape(id)}`);
      if (!(marker instanceof SVGMarkerElement)) continue;
      const orient = marker.getAttribute("orient") ?? "0", turn = orient.startsWith("auto") ? angle + (orient !== "auto" && at === "start" ? Math.PI : 0) : (parseFloat(orient) || 0) * Math.PI / 180;
      const view = marker.viewBox.baseVal, scale = (marker.markerUnits.baseVal === 1 ? 1 : width) * (view?.width ? Math.min(marker.markerWidth.baseVal.value / view.width, marker.markerHeight.baseVal.value / view.height) : 1);
      const spot = times(matrix, times([Math.cos(turn) * scale, Math.sin(turn) * scale, -Math.sin(turn) * scale, Math.cos(turn) * scale, x, y], [1, 0, 0, 1, -marker.refX.baseVal.value, -marker.refY.baseVal.value]));
      for (const child of marker.querySelectorAll<SVGGeometryElement>("path, polygon, polyline, circle, rect, line")) {
        const own = getComputedStyle(child), fill = this.fillOf(child, own.fill), stroke = this.fillOf(child, own.stroke), drawn = path(segmentsOf(child));
        if (fill) this.page.add(`q ${spot.map(num4).join(" ")} cm ${this.ink(fill, alpha)} ${drawn} f Q`);
        if (stroke) this.page.add(`q ${spot.map(num4).join(" ")} cm ${this.ink(stroke, alpha, true)} ${num4(drawnLength(own.strokeWidth))} w ${drawn} S Q`);
      }
    }
  }

  /** A colour, or null for none. A gradient is given as the middle of its colours. */
  private fillOf(element: SVGElement, value: string): Rgba | null {
    if (!value || value === "none") return null;
    const id = /url\(["']?#([^"')]+)/.exec(value)?.[1];
    if (!id) { const color = this.color(value); return color[3] ? color : null; }
    const stops = [...element.ownerSVGElement?.querySelectorAll(`#${CSS.escape(id)} stop`) ?? []].map((stop) => this.color(getComputedStyle(stop).stopColor));
    return stops.length ? [0, 1, 2, 3].map((part) => stops.reduce((sum, stop) => sum + stop[part], 0) / stops.length) as Rgba : null;
  }

  private async words(text: SVGTextElement, alpha: number): Promise<void> {
    const matrix = this.matrixOf(text), total = text.getNumberOfChars();
    if (!matrix || !total) return;
    // Spaces the browser folds together have no place of their own.
    let index = 0, space = true;
    const kept = getComputedStyle(text).whiteSpace.startsWith("pre") || (text.textContent ?? "").length === total;
    const texts = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
      const style = getComputedStyle(node.parentElement!), size = drawnLength(style.fontSize), fill = this.fillOf(node.parentElement as unknown as SVGElement, style.fill);
      const weight = Number(style.fontWeight), slanted = style.fontStyle !== "normal", face = await this.faces.find(style.fontFamily, weight, slanted);
      let strange: { text: string; x: number; right: number }[] = [], spot: Matrix | null = null, origin = { x: 0, y: 0 };
      const flush = async () => {
        if (strange.length && spot) await this.strange(strange, style, size, 0, alpha, style.fill, spot);
        strange = []; spot = null;
      };
      let run: { text: string; glyph: number; x: number }[] = [], start: { x: number; y: number; angle: number } | null = null;
      const finish = () => {
        if (run.length && start && face && fill) {
          const turn = start.angle * Math.PI / 180, to = times(matrix, [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), start.x, start.y]);
          this.page.add(`q ${to.map(num4).join(" ")} cm`);
          this.run(run, face, size, 0, this.ink(fill, alpha), fill, alpha, weight > 500 && !face.bold, slanted && !face.italic);
          this.page.add("Q");
        }
        run = []; start = null;
      };
      for (const { segment } of segmenter.segment(node.data)) {
        const blank = /^\s+$/.test(segment);
        if (!kept && blank && space) continue;
        space = blank;
        if (index >= total) break;
        const from = text.getStartPositionOfChar(index), to = text.getEndPositionOfChar(index + segment.length - 1 < total ? index + segment.length - 1 : index), angle = text.getRotationOfChar(index);
        index += segment.length;
        const shown = blank ? " " : segment, points = [...shown], glyph = face && points.length === 1 ? face.font.glyph(shown.codePointAt(0)!) : 0;
        const along = start && ((x: number, y: number, turn: number) => ({ x: x * Math.cos(turn) + y * Math.sin(turn), y: y * Math.cos(turn) - x * Math.sin(turn) }))(from.x - start.x, from.y - start.y, start.angle * Math.PI / 180);
        if (glyph) {
          await flush();
          if (!start || Math.abs(along!.y) > .5 || Math.abs(angle - start.angle) > .5) { finish(); start = { x: from.x, y: from.y, angle }; run.push({ text: shown, glyph, x: 0 }); }
          else run.push({ text: shown, glyph, x: along!.x });
        } else {
          finish();
          if (!spot) { const turn = angle * Math.PI / 180; spot = times(matrix, [Math.cos(turn), Math.sin(turn), -Math.sin(turn), Math.cos(turn), from.x, from.y]); strange.push({ text: shown, x: 0, right: Math.hypot(to.x - from.x, to.y - from.y) }); origin = { x: from.x, y: from.y }; }
          else { const x = Math.hypot(from.x - origin.x, from.y - origin.y); strange.push({ text: shown, x, right: x + Math.hypot(to.x - from.x, to.y - from.y) }); }
        }
      }
      finish();
      await flush();
    }
  }

  private async used(use: SVGUseElement, alpha: number): Promise<void> {
    const target = use.ownerSVGElement?.querySelector(`#${CSS.escape(use.href.baseVal.slice(1))}`);
    const image = target instanceof SVGImageElement ? target : target?.querySelector("image");
    if (image) await this.svgImage(use, image, alpha);
  }

  private async svgImage(place: SVGUseElement | SVGImageElement, image: SVGImageElement, alpha: number): Promise<void> {
    const matrix = this.matrixOf(place), width = place.width.baseVal.value, height = place.height.baseVal.value, href = image.href.baseVal;
    if (!matrix || !width || !height) return;
    const x = place.x.baseVal.value, y = place.y.baseVal.value;
    const name = await this.pdf.picture(this.page, href, async () => {
      const loaded = new Image();
      loaded.src = href;
      await loaded.decode();
      return pictureOf(loaded, width * Math.hypot(matrix[0], matrix[1]), height * Math.hypot(matrix[2], matrix[3]));
    }).catch(() => null);
    if (!name) { this.missing.pictures++; return; }
    this.page.add(`q ${matrix.map(num4).join(" ")} cm ${alpha < .999 ? `/${this.pdf.alpha(alpha)} gs ` : ""}${num(width)} 0 0 ${num(-height)} ${num(x)} ${num(y + height)} cm /${name} Do Q`);
  }
}

const num4 = (value: number) => { const text = (Math.round(value * 100000) / 100000).toString(); return text.includes("e") ? "0" : text; };
const dashes = (kind: string, width: number) => kind === "dashed" ? `[${num(width * 3)} ${num(width * 2)}] 0 d ` : kind === "dotted" ? `1 J [0 ${num(width * 2)}] 0 d ` : "";

function path(segments: Segment[]): string {
  return segments.map((segment) => segment[0] === "Z" ? "h" : `${segment.slice(1).map((value) => num4(value as number)).join(" ")} ${segment[0].toLowerCase()}`).join(" ");
}
function moved(segment: Segment, [a, b, c, d, e, f]: Matrix): Segment {
  const out: (string | number)[] = [segment[0]];
  for (let at = 1; at < segment.length; at += 2) { const x = segment[at] as number, y = segment[at + 1] as number; out.push(a * x + c * y + e, b * x + d * y + f); }
  return out as Segment;
}

function segmentsOf(element: SVGGeometryElement): Segment[] {
  const value = (name: string) => (element as unknown as Record<string, SVGAnimatedLength>)[name].baseVal.value;
  switch (element.nodeName) {
    case "path": return pathSegments(element.getAttribute("d") ?? "");
    case "rect": {
      // `rx` may come from the style, as Mermaid's rounded boxes have it.
      const style = getComputedStyle(element), radius = drawnLength(style.rx) || value("rx") || value("ry");
      return boxSegments(value("x"), value("y"), value("width"), value("height"), [radius, radius, radius, radius]);
    }
    case "circle": return ellipseSegments(value("cx"), value("cy"), value("r"), value("r"));
    case "ellipse": return ellipseSegments(value("cx"), value("cy"), value("rx"), value("ry"));
    case "line": return [["M", value("x1"), value("y1")], ["L", value("x2"), value("y2")]];
    default: {
      const numbers = (element.getAttribute("points") ?? "").match(/[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/gi)?.map(Number) ?? [], out: Segment[] = [];
      for (let at = 0; at + 1 < numbers.length; at += 2) out.push([at ? "L" : "M", numbers[at], numbers[at + 1]]);
      if (out.length && element.nodeName === "polygon") out.push(["Z"]);
      return out;
    }
  }
}

export const headingName = (text: string) => `heading:${text.trim().toLowerCase().replace(/\s+/g, " ")}`;

function webAddress(href: string): string | null { return /^(https?:|mailto:)/i.test(href.trim()) ? href.trim() : null; }
function linkOf(node: HTMLElement): { uri?: string; target?: string } | null {
  if (node instanceof HTMLAnchorElement) {
    const href = node.getAttribute("href") ?? "", uri = webAddress(href);
    return uri ? { uri } : href.startsWith("#") ? { target: href } : null;
  }
  const to = node.dataset.pdfLink;
  return to ? { target: to } : null;
}

// ---- pictures ----

async function bytesOf(src: string): Promise<Uint8Array | null> {
  if (src.startsWith("data:")) {
    const comma = src.indexOf(",");
    if (!src.slice(0, comma).endsWith(";base64")) return null;
    return Uint8Array.from(atob(src.slice(comma + 1)), (letter) => letter.charCodeAt(0));
  }
  const answer = await fetch(src, { credentials: "omit", referrerPolicy: "no-referrer" });
  return answer.ok ? new Uint8Array(await answer.arrayBuffer()) : null;
}

/** The size and kind of a JPEG that can go into the file as it is, or null: it is turned, or of a rare kind. */
export function plainJpeg(bytes: Uint8Array): { width: number; height: number; components: 1 | 3 } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 2; at + 9 < bytes.length;) {
    if (bytes[at] !== 0xff) return null;
    const kind = bytes[at + 1], size = view.getUint16(at + 2);
    if (kind === 0xff) { at++; continue; }
    if (kind === 0xe1 && String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === "Exif") {
      const base = at + 10, little = bytes[base] === 0x49, dir = base + view.getUint32(base + 4, little);
      for (let entry = 0; entry < view.getUint16(dir, little); entry++) {
        const field = dir + 2 + entry * 12;
        if (field + 10 > bytes.length) return null;
        if (view.getUint16(field, little) === 0x0112 && view.getUint16(field + 8, little) !== 1) return null;
      }
    }
    if (kind === 0xc0 || kind === 0xc1 || kind === 0xc2) {
      const components = bytes[at + 9];
      return components === 1 || components === 3 ? { height: view.getUint16(at + 5), width: view.getUint16(at + 7), components } : null;
    }
    if (kind === 0xda) return null;
    at += 2 + size;
  }
  return null;
}

/** Sharp enough for print: 300 dots to the inch. */
const DOTS = 300 / 96;

async function pictureOf(image: HTMLImageElement, width: number, height: number): Promise<Picture | null> {
  const src = image.currentSrc || image.src, bytes = await bytesOf(src).catch(() => null);
  if (!bytes) return null;
  const jpeg = plainJpeg(bytes);
  if (jpeg && jpeg.width <= width * DOTS * 1.6) return { kind: "jpeg", bytes, ...jpeg };
  // Read again from the bytes: a picture from another site must not lock the canvas.
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: isSvg(bytes) ? "image/svg+xml" : "" }));
  try {
    const own = new Image();
    own.src = url;
    await own.decode();
    const vector = isSvg(bytes), scale = vector ? DOTS : Math.min(1, width * DOTS / own.naturalWidth);
    const wide = Math.max(1, Math.round((vector ? width : own.naturalWidth) * scale)), high = Math.max(1, Math.round((vector ? height : own.naturalHeight) * scale));
    const canvas = Object.assign(document.createElement("canvas"), { width: wide, height: high }), pen = canvas.getContext("2d", { willReadFrequently: true })!;
    pen.imageSmoothingQuality = "high";
    pen.drawImage(own, 0, 0, wide, high);
    const data = pen.getImageData(0, 0, wide, high), picture = pixels(data);
    // A photo is far smaller as a JPEG; a screenshot or drawing keeps its exact pixels.
    if (picture.mask || (!jpeg && (wide * high < 1_500_000 || !photo(data)))) return picture;
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", .9));
    const packed = blob?.type === "image/jpeg" ? new Uint8Array(await blob.arrayBuffer()) : null, made = packed && plainJpeg(packed);
    return packed && made ? { kind: "jpeg", bytes: packed, ...made } : picture;
  } finally { URL.revokeObjectURL(url); }
}

const isSvg = (bytes: Uint8Array) => /<svg[\s>]/i.test(new TextDecoder().decode(bytes.subarray(0, 1024)));

/** Many colours close together: taken with a camera. */
function photo({ data }: ImageData): boolean {
  const seen = new Set<number>(), step = Math.max(4, Math.floor(data.length / 4 / 4096) * 4);
  for (let at = 0; at < data.length; at += step) seen.add(data[at] << 16 | data[at + 1] << 8 | data[at + 2]);
  return seen.size > 1200;
}

function pixels({ data, width, height }: ImageData): Picture {
  const colors = new Uint8Array(width * height * 3), mask = new Uint8Array(width * height);
  let clear = false;
  for (let from = 0, to = 0, at = 0; at < mask.length; at++, from += 4) {
    colors[to++] = data[from]; colors[to++] = data[from + 1]; colors[to++] = data[from + 2];
    mask[at] = data[from + 3];
    if (mask[at] !== 255) clear = true;
  }
  return { kind: "pixels", width, height, bytes: colors, ...(clear && { mask }) };
}
