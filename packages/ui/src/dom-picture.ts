// What the browser shows of an element, drawn again as plain SVG: boxes, borders,
// words where they stand, pictures. No foreign HTML goes in, so the picture
// opens in any viewer, and it is the same as the screen because every place and
// colour is read from the screen.

const SVG = "http://www.w3.org/2000/svg";

export function put<K extends keyof SVGElementTagNameMap>(parent: Element, tag: K, attrs: Record<string, string | number | undefined>): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs)) if (value !== undefined) element.setAttribute(key, typeof value === "number" ? String(Math.round(value * 100) / 100) : value);
  parent.append(element);
  return element;
}

type Box = { x: number; y: number; width: number; height: number };
/** What is handed down to the parts of an element. */
type Around = { lines: string; clip: Box; ellipsis?: Box; clamp?: Box };

const px = (value: string) => Number.parseFloat(value) || 0;
const meets = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Attributes of an SVG on the page that its rules may have set. */
const DRAWN = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "stroke-dashoffset", "stroke-miterlimit",
  "fill-opacity", "stroke-opacity", "fill-rule", "opacity", "color", "stop-color", "stop-opacity", "paint-order", "display", "visibility",
  "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "text-anchor", "dominant-baseline", "marker-start", "marker-end", "transform", "filter", "rx", "ry"] as const;

export class DomPicture {
  private readonly ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  private readonly colors = new Map<string, { color: string; alpha: number }>();
  private readonly waits: Promise<unknown>[] = [];
  private readonly files = new Map<string, Promise<string | null>>();
  private readonly faces = new Map<string, Set<string>>();
  private ids = 0;
  private origin = { x: 0, y: 0, scale: 1 };

  constructor(private readonly defs: SVGDefsElement) {
    this.ctx.canvas.width = this.ctx.canvas.height = 1;
  }

  /** Draws `element` into `parent` with its upper left corner at 0, 0. `scale` is how much larger the screen shows it. */
  draw(element: HTMLElement, parent: SVGElement, scale = 1) {
    const at = element.getBoundingClientRect();
    this.origin = { x: at.left, y: at.top, scale };
    const all = { x: -1e6, y: -1e6, width: 2e6, height: 2e6 };
    this.element(element, parent, { lines: "", clip: all });
  }

  /** Every picture is read and every font of the words is in the file. */
  async done(): Promise<void> {
    await Promise.all(this.waits);
    const rules = await this.fontRules();
    if (rules) put(this.defs, "style", {}).textContent = rules;
  }

  /** A colour every viewer knows: the browser's own words for mixed colours are not read elsewhere. */
  private color(value: string) {
    let known = this.colors.get(value);
    if (!known) {
      // How thin it is stands apart: a thin colour loses its hue in one pixel.
      const parts = /^rgba\(([^,]+),([^,]+),([^,]+),([^)]+)\)$/.exec(value), slash = /\s*\/\s*([\d.]+)(%?)\s*\)$/.exec(value);
      this.ctx.clearRect(0, 0, 1, 1);
      this.ctx.fillStyle = "#000";
      this.ctx.fillStyle = parts ? `rgb(${parts.slice(1, 4)})` : slash ? value.slice(0, slash.index) + ")" : value;
      this.ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = this.ctx.getImageData(0, 0, 1, 1).data;
      known = { color: `rgb(${r},${g},${b})`, alpha: parts ? Number(parts[4]) : slash ? Number(slash[1]) / (slash[2] ? 100 : 1) : a / 255 };
      this.colors.set(value, known);
    }
    return known;
  }

  private ink(name: "fill" | "stroke", value: string) {
    const { color, alpha } = this.color(value);
    return { [name]: color, ...(alpha < 1 ? { [`${name}-opacity`]: String(Math.round(alpha * 1000) / 1000) } : {}) };
  }

  private box(rect: DOMRect): Box {
    const { x, y, scale } = this.origin;
    return { x: (rect.left - x) / scale, y: (rect.top - y) / scale, width: rect.width / scale, height: rect.height / scale };
  }

  private element(element: Element, parent: SVGElement, around: Around) {
    const style = getComputedStyle(element);
    if (style.display === "none" || style.opacity === "0") return;
    if (style.display === "contents") { this.children(element, style, parent, around); return; }
    const box = this.box(element.getBoundingClientRect());
    const cut = style.overflowX !== "visible" || style.overflowY !== "visible";
    // Out of the card, or words only a screen reader has.
    if (cut && (box.width <= 1.5 || box.height <= 1.5) && style.position === "absolute") return;
    if (cut && !meets(box, around.clip)) return;
    if (box.width && box.y > around.clip.y + around.clip.height) return;
    let into = parent;
    if (Number(style.opacity) < 1 || style.filter !== "none") {
      into = put(parent, "g", { opacity: Number(style.opacity) < 1 ? style.opacity : undefined });
      if (style.filter !== "none") into.style.filter = style.filter;
    }
    if (style.visibility === "visible") {
      if (element instanceof SVGSVGElement) { this.svg(element, style, box, into, around); return; }
      const boxes = style.display === "inline" ? [...element.getClientRects()].map((rect) => this.box(rect)) : [box];
      for (const one of boxes) this.ground(element, style, one, into);
      if (this.replaced(element, style, box, into)) return;
      if (style.display === "list-item") this.marker(element as HTMLLIElement, style, box, into);
    }
    let inner = around;
    if (cut) {
      const [left, top] = [px(style.borderLeftWidth), px(style.borderTopWidth)];
      const room = { x: box.x + left, y: box.y + top, width: box.width - left - px(style.borderRightWidth), height: box.height - top - px(style.borderBottomWidth) };
      const id = `clip${this.ids++}`;
      put(put(this.defs, "clipPath", { id }), "rect", { ...room, rx: Math.max(0, px(style.borderTopLeftRadius) - left) || undefined });
      into = put(into, "g", { "clip-path": `url(#${id})` });
      const [x, y] = [Math.max(room.x, around.clip.x), Math.max(room.y, around.clip.y)];
      inner = { ...around, ellipsis: style.textOverflow === "ellipsis" ? room : undefined,
        clamp: Number(style.webkitLineClamp) > 0 && element.scrollHeight > element.clientHeight + 1 ? room : undefined,
        clip: { x, y, width: Math.min(room.x + room.width, around.clip.x + around.clip.width) - x, height: Math.min(room.y + room.height, around.clip.y + around.clip.height) - y } };
    }
    if (style.textDecorationLine !== "none") {
      inner = { ...inner, lines: `${around.lines}${style.textDecorationLine} ${style.textDecorationStyle === "solid" ? "" : style.textDecorationStyle};text-underline-offset:${style.textUnderlineOffset}` };
    }
    this.children(element, style, into, inner);
  }

  private children(element: Element, style: CSSStyleDeclaration, parent: SVGElement, around: Around) {
    const parts: { node: Node; level: number }[] = [];
    for (const node of (element.shadowRoot ?? element).childNodes) {
      if (node instanceof Text) { parts.push({ node, level: 0 }); continue; }
      if (!(node instanceof Element) || /^(SCRIPT|STYLE|TEMPLATE|LINK)$/i.test(node.tagName)) continue;
      const { position, zIndex } = getComputedStyle(node);
      parts.push({ node, level: zIndex !== "auto" && zIndex !== "0" ? Number(zIndex) : position === "static" ? 0 : .5 });
    }
    parts.sort((a, b) => a.level - b.level);
    this.pseudo(element, "::before", parent, around);
    for (const { node } of parts) {
      if (node instanceof Text) { if (style.visibility === "visible") this.words(node, style, parent, around); }
      else this.element(node as Element, parent, around);
    }
    this.pseudo(element, "::after", parent, around);
  }

  /** What a rule puts before or after an element has no place to ask for, so an element like it stands in for a moment. */
  private pseudo(element: Element, which: "::before" | "::after", parent: SVGElement, around: Around) {
    const style = getComputedStyle(element, which);
    if (!style.content || style.content === "none" || style.content === "normal" || style.display === "none") return;
    const stand = document.createElement("span");
    for (const name of style) stand.style.setProperty(name, style.getPropertyValue(name), "important");
    stand.style.setProperty("animation", "none", "important");
    stand.style.setProperty("transition", "none", "important");
    stand.textContent = /^"((?:[^"\\]|\\.)*)"/.exec(style.content)?.[1].replace(/\\(.)/g, "$1") ?? "";
    element.setAttribute("data-stand-in", which.slice(2));
    if (which === "::before") element.prepend(stand); else element.append(stand);
    try { this.element(stand, parent, around); }
    finally { stand.remove(); element.removeAttribute("data-stand-in"); }
  }

  /** The shadow, the background and the borders of a box. */
  private ground(element: Element, style: CSSStyleDeclaration, box: Box, parent: SVGElement) {
    if (!box.width || !box.height) return;
    const round = (corner: string) => Math.min(corner.endsWith("%") ? Number.parseFloat(corner) / 100 * Math.min(box.width, box.height) : px(corner), box.width / 2, box.height / 2);
    const corners = [style.borderTopLeftRadius, style.borderTopRightRadius, style.borderBottomRightRadius, style.borderBottomLeftRadius].map(round);
    const same = corners.every((one) => one === corners[0]);
    const shape = (at: Box, less: number, attrs: Record<string, string | number | undefined>) => {
      if (at.width <= 0 || at.height <= 0) return;
      if (same) { put(parent, "rect", { ...at, rx: Math.max(0, corners[0] - less) || undefined, ...attrs }); return; }
      const [a, b, c, d] = corners.map((one) => Math.max(0, one - less)), { x, y, width, height } = at;
      put(parent, "path", { d: `M${x + a} ${y}H${x + width - b}a${b} ${b} 0 0 1 ${b} ${b}V${y + height - c}a${c} ${c} 0 0 1 ${-c} ${c}H${x + d}a${d} ${d} 0 0 1 ${-d} ${-d}V${y + a}a${a} ${a} 0 0 1 ${a} ${-a}z`, ...attrs });
    };
    const grown = (by: number, dx = 0, dy = 0): Box => ({ x: box.x - by + dx, y: box.y - by + dy, width: box.width + 2 * by, height: box.height + 2 * by });
    if (style.boxShadow !== "none") {
      for (const shadow of style.boxShadow.split(/,(?![^(]*\))/).reverse()) {
        const ink = /^\s*((?:rgba?|color|oklab|oklch|lab|lch|hsla?)\([^)]*\)|#\w+)/.exec(shadow)?.[1];
        const [dx, dy, blur, spread] = shadow.replace(ink ?? "", "").match(/-?[\d.]+px/g)?.map(px) ?? [];
        if (!ink || !this.color(ink).alpha) continue;
        if (/\binset\b/.test(shadow)) { if (!blur && spread > 0) shape(grown(-spread / 2), spread / 2, { fill: "none", "stroke-width": spread, ...this.ink("stroke", ink) }); continue; }
        let filter: string | undefined;
        if (blur) {
          filter = `blur${blur}`.replace(".", "_");
          if (!this.defs.querySelector(`#${filter}`)) put(put(this.defs, "filter", { id: filter, x: "-50%", y: "-50%", width: "200%", height: "200%" }), "feGaussianBlur", { stdDeviation: blur / 2 });
        }
        shape(grown(spread || 0, dx, dy), -(spread || 0), { ...this.ink("fill", ink), filter: filter && `url(#${filter})` });
      }
    }
    if (this.color(style.backgroundColor).alpha) shape(box, 0, this.ink("fill", style.backgroundColor));
    if (style.backgroundImage !== "none") this.backdrop(style, box, corners[0], parent);

    const collapsed = /^table-cell$/.test(style.display) && style.borderCollapse === "collapse";
    const sides = (["Top", "Right", "Bottom", "Left"] as const).map((side) => ({ side, width: px(style[`border${side}Width`]),
      color: style[`border${side}Color`], line: style[`border${side}Style`] })).map((one) => ({ ...one, shown: one.width > 0 && one.line !== "none" && one.line !== "hidden" && this.color(one.color).alpha > 0 }));
    const dash = (line: string, width: number) => (line === "dashed" ? `${width * 3} ${width * 3}` : line === "dotted" ? `${width} ${width}` : undefined);
    if (!collapsed && element.tagName !== "TABLE" && sides.every((one) => one.shown && one.width === sides[0].width && one.color === sides[0].color && one.line === sides[0].line)) {
      const { width, color, line } = sides[0];
      shape(grown(-width / 2), width / 2, { fill: "none", "stroke-width": width, "stroke-dasharray": dash(line, width), ...this.ink("stroke", color) });
      return;
    }
    if (element.tagName === "TABLE" && style.borderCollapse === "collapse") return;
    for (const { side, width, color, line, shown } of sides) {
      if (!shown) continue;
      // Cells beside each other share their line: it lies on the edge, half in each.
      const half = collapsed ? 0 : width / 2, [right, bottom] = [box.x + box.width, box.y + box.height];
      const end = collapsed ? width / 2 : 0;
      const [x1, y1, x2, y2] = side === "Top" ? [box.x - end, box.y + half, right + end, box.y + half] : side === "Bottom" ? [box.x - end, bottom - half, right + end, bottom - half]
        : side === "Left" ? [box.x + half, box.y, box.x + half, bottom] : [right - half, box.y, right - half, bottom];
      put(parent, "line", { x1, y1, x2, y2, "stroke-width": width, "stroke-dasharray": dash(line, width), ...this.ink("stroke", color) });
    }
  }

  private backdrop(style: CSSStyleDeclaration, box: Box, rx: number, parent: SVGElement) {
    const url = /url\("((?:[^"\\]|\\.)*)"\)/.exec(style.backgroundImage)?.[1];
    if (!url) {
      const [, words] = /^linear-gradient\((.*)\)$/.exec(style.backgroundImage) ?? [];
      const parts = words?.split(/,(?![^(]*\))/).map((one) => one.trim()) ?? [];
      const sides: Record<string, number> = { "to right": 90, "to left": 270, "to top": 0, "to bottom": 180 };
      const turn = parts[0] in sides ? sides[parts.shift()!] : /deg$/.test(parts[0] ?? "") ? Number.parseFloat(parts.shift()!) : 180;
      const stops = parts.map((one) => /^(.*?)(?:\s+(-?[\d.]+)%)?$/.exec(one)!);
      if (stops.length < 2 || stops.some(([, color]) => !CSS.supports("color", color))) return;
      const [id, angle] = [`shade${this.ids++}`, (turn - 90) * Math.PI / 180];
      const [dx, dy] = [Math.cos(angle) / 2, Math.sin(angle) / 2];
      const shade = put(this.defs, "linearGradient", { id, x1: .5 - dx, y1: .5 - dy, x2: .5 + dx, y2: .5 + dy });
      stops.forEach(([, color, place], at) => {
        const ink = this.color(color);
        put(shade, "stop", { offset: `${place ?? at / (stops.length - 1) * 100}%`, "stop-color": ink.color, "stop-opacity": ink.alpha });
      });
      put(parent, "rect", { ...box, rx: rx || undefined, fill: `url(#${id})` });
      return;
    }
    const size = style.backgroundSize, clip = `clip${this.ids++}`;
    put(put(this.defs, "clipPath", { id: clip }), "rect", { ...box, rx: rx || undefined });
    const place = put(parent, "g", { "clip-path": `url(#${clip})` });
    this.waits.push(this.file(url).then(async (href) => {
      if (!href) return;
      const image = new Image();
      image.src = href;
      await image.decode().catch(() => {});
      if (!style.backgroundRepeat.startsWith("repeat") || !image.naturalWidth) {
        put(place, "image", { ...box, href, preserveAspectRatio: size === "cover" ? "xMidYMid slice" : "xMidYMid meet" });
        return;
      }
      const tile = { width: image.naturalWidth, height: image.naturalHeight }, id = `tile${this.ids++}`;
      // The middle tile stands in the middle, as the board's own does.
      const x = box.x + (box.width - tile.width) / 2, y = box.y + (box.height - tile.height) / 2;
      put(put(this.defs, "pattern", { id, patternUnits: "userSpaceOnUse", x, y, ...tile }), "image", { ...tile, href });
      put(place, "rect", { ...box, fill: `url(#${id})` });
    }));
  }

  /** The bytes behind an address, in words; null when they cannot be read. */
  private file(url: string): Promise<string | null> {
    let found = this.files.get(url);
    if (!found) {
      found = url.startsWith("data:") ? Promise.resolve(url) : fetch(url).then(async (answer) => (answer.ok ? dataUrl(await answer.blob()) : null)).catch(() => null);
      this.files.set(url, found);
    }
    return found;
  }

  /** What has a picture of its own instead of parts. True when it was drawn. */
  private replaced(element: Element, style: CSSStyleDeclaration, box: Box, parent: SVGElement): boolean {
    const edge = (side: "Top" | "Right" | "Bottom" | "Left") => px(style[`border${side}Width`]) + px(style[`padding${side}`]);
    const inner = { x: box.x + edge("Left"), y: box.y + edge("Top"), width: box.width - edge("Left") - edge("Right"), height: box.height - edge("Top") - edge("Bottom") };
    const fit = style.objectFit === "cover" ? "xMidYMid slice" : style.objectFit === "fill" ? "none" : "xMidYMid meet";
    const picture = (href: string | null, before: Node | null) => {
      if (!href) return;
      const image = put(parent, "image", { ...inner, href, preserveAspectRatio: fit });
      const rx = px(style.borderTopLeftRadius);
      if (rx) {
        const id = `clip${this.ids++}`;
        put(put(this.defs, "clipPath", { id }), "rect", { ...box, rx });
        image.setAttribute("clip-path", `url(#${id})`);
      }
      parent.insertBefore(image, before);
    };
    if (element instanceof HTMLImageElement) {
      if (!element.naturalWidth) return !element.alt;
      const place = parent.appendChild(document.createComment(""));
      this.waits.push(this.file(element.currentSrc || element.src).then((href) => picture(href ?? still(element, element.naturalWidth, element.naturalHeight), place)).then(() => place.remove()));
      return true;
    }
    if (element instanceof HTMLCanvasElement) { picture(still(element, element.width, element.height), null); return true; }
    if (element instanceof HTMLVideoElement) {
      picture(element.videoWidth ? still(element, element.videoWidth, element.videoHeight) : null, null);
      return true;
    }
    if (element instanceof HTMLIFrameElement) { this.frame(element, inner, parent); return true; }
    if (element instanceof HTMLInputElement && /^(checkbox|radio)$/.test(element.type)) {
      if (style.appearance === "none") return false;
      this.tick(element, style, box, parent);
      return true;
    }
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
      const value = element instanceof HTMLSelectElement ? element.selectedOptions[0]?.textContent ?? "" : element.value;
      const text = value || (element instanceof HTMLSelectElement ? "" : element.placeholder);
      const step = px(style.lineHeight) || px(style.fontSize) * 1.3;
      const lines = element instanceof HTMLTextAreaElement ? text.split("\n") : [text];
      const top = element instanceof HTMLTextAreaElement ? inner.y : inner.y + (inner.height - step) / 2;
      lines.forEach((line, at) => { if (line) this.line(line, style, { x: inner.x, y: top + at * step, width: 0, height: step }, parent, "", value ? undefined : .6); });
      return true;
    }
    return false;
  }

  /** A page kept in the vault is read again without its scripts; a page of the internet lets nobody look into it, so its address stands there. */
  private frame(frame: HTMLIFrameElement, box: Box, parent: SVGElement) {
    const words = (text: string) => {
      const style = getComputedStyle(frame.parentElement ?? frame);
      this.ctx.font = fontOf(style);
      const width = Math.min(box.width - 16, this.ctx.measureText(text).width);
      this.line(this.short(text, style, box.width - 16), style, { x: box.x + (box.width - width) / 2, y: box.y + box.height / 2 - 12, width: 0, height: 24 }, parent, "");
    };
    if (!frame.srcdoc) { words(frame.src.replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "")); return; }
    const place = put(parent, "g", {});
    this.waits.push((async () => {
      const page = document.createElement("iframe");
      page.setAttribute("sandbox", "allow-same-origin");
      page.referrerPolicy = "no-referrer";
      page.style.cssText = `position:fixed;left:0;top:0;border:0;opacity:0;pointer-events:none;width:${box.width}px;height:${box.height}px`;
      page.srcdoc = frame.srcdoc;
      try {
        await new Promise((done) => { page.onload = done; window.setTimeout(done, 3000); document.body.append(page); });
        const body = page.contentDocument?.documentElement;
        if (!body) return;
        const id = `clip${this.ids++}`;
        put(put(this.defs, "clipPath", { id }), "rect", { ...box });
        place.setAttribute("clip-path", `url(#${id})`);
        const inside = put(place, "g", { transform: `translate(${box.x} ${box.y})` });
        put(inside, "rect", { width: box.width, height: box.height, fill: "#fff" });
        const origin = this.origin;
        this.origin = { x: 0, y: 0, scale: 1 };
        try { this.element(body, inside, { lines: "", clip: { x: 0, y: 0, width: box.width, height: box.height } }); } finally { this.origin = origin; }
      } finally { page.remove(); }
    })());
  }

  /** A box to tick, as the browser draws it. */
  private tick(input: HTMLInputElement, style: CSSStyleDeclaration, box: Box, parent: SVGElement) {
    const size = Math.min(box.width, box.height), rx = input.type === "radio" ? size / 2 : size * .16;
    const accent = style.accentColor === "auto" ? "rgb(0,117,255)" : style.accentColor;
    const tint = input.disabled ? "rgba(118,118,118,0.4)" : input.checked ? accent : "rgb(118,118,118)";
    if (!input.checked) { put(parent, "rect", { x: box.x + .5, y: box.y + .5, width: size - 1, height: size - 1, rx, fill: "none", ...this.ink("stroke", tint) }); return; }
    put(parent, "rect", { x: box.x, y: box.y, width: size, height: size, rx, ...this.ink("fill", tint) });
    put(parent, "path", { d: `M${box.x + size * .22} ${box.y + size * .52}l${size * .2} ${size * .2}l${size * .36} ${-size * .42}`, fill: "none", stroke: "#fff", "stroke-width": size * .14 });
  }

  /** The point or the number of a list. */
  private marker(item: HTMLLIElement, style: CSSStyleDeclaration, box: Box, parent: SVGElement) {
    const kind = style.listStyleType;
    if (kind === "none" || style.listStylePosition === "inside") return;
    const first = document.createRange();
    first.selectNodeContents(item);
    const line = [...first.getClientRects()].find((rect) => rect.width && rect.height);
    const size = px(style.fontSize), mark = getComputedStyle(item, "::marker").color || style.color;
    const row = line ? this.box(line) : { ...box, height: px(style.lineHeight) || size * 1.5 };
    if (/^(disc|circle|square)$/.test(kind)) {
      const r = size * .17, [cx, cy] = [box.x - size * .9, row.y + row.height / 2 + size * .06];
      if (kind === "square") put(parent, "rect", { x: cx - r, y: cy - r, width: 2 * r, height: 2 * r, ...this.ink("fill", mark) });
      else put(parent, "circle", { cx, cy, r: kind === "disc" ? r : r - .5, ...(kind === "disc" ? this.ink("fill", mark) : { fill: "none", ...this.ink("stroke", mark) }) });
      return;
    }
    const letters = (n: number): string => (n > 0 ? letters(Math.floor((n - 1) / 26)) + String.fromCharCode(97 + (n - 1) % 26) : "");
    const place = item.value || [...item.parentElement!.children].filter((one) => one.tagName === "LI").indexOf(item) + ((item.parentElement as HTMLOListElement).start || 1);
    const text = `${/alpha|latin/.test(kind) ? (/upper/.test(kind) ? letters(place).toUpperCase() : letters(place)) : place}. `;
    this.ctx.font = fontOf(style);
    this.line(text, style, { ...row, x: box.x - this.ctx.measureText(text).width, width: 0 }, parent, "");
  }

  /** The lines of a piece of text, each where it stands. */
  private words(node: Text, style: CSSStyleDeclaration, parent: SVGElement, around: Around) {
    if (!node.data.trim()) return;
    const kept = /^(pre|break-spaces)/.test(style.whiteSpaceCollapse || style.whiteSpace) && style.whiteSpace !== "pre-line";
    const range = document.createRange();
    const lines: { text: string; box: Box; end: number }[] = [];
    const take = (from: number, to: number): boolean => {
      range.setStart(node, from);
      range.setEnd(node, to);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);
      if (!rects.length) return true;
      if (rects.length > 1 && to - from > 1) {
        // A long word over two lines.
        for (let at = from; at < to;) {
          const step = node.data.codePointAt(at)! > 0xffff ? 2 : 1;
          if (!take(at, at + step)) return false;
          at += step;
        }
        return true;
      }
      const box = this.box(rects[0]), last = lines[lines.length - 1], word = node.data.slice(from, to);
      if (box.y > around.clip.y + around.clip.height) return false;
      const gap = last && node.data.slice(last.end, from);
      if (last && Math.abs(last.box.y - box.y) < 2 && box.x >= last.box.x + last.box.width - 1 && !gap!.includes("\t")) {
        last.text += (kept ? gap! : gap ? " " : "") + word;
        last.box.width = box.x + box.width - last.box.x;
        last.end = to;
      } else lines.push({ text: word, box, end: to });
      return true;
    };
    for (const word of node.data.matchAll(/[^\s\u200b]+/g)) if (!take(word.index, word.index + word[0].length)) break;
    for (const [at, { text, box }] of lines.entries()) {
      if (!meets(box, around.clip)) continue;
      let shown = around.ellipsis && box.x + box.width > around.ellipsis.x + around.ellipsis.width + .5
        ? this.short(text, style, around.ellipsis.x + around.ellipsis.width - box.x) : text;
      const under = lines[at + 1];
      if (around.clamp && under && under.box.y >= around.clamp.y + around.clamp.height - 2) shown = this.short(`${shown} ${under.text}`, style, around.clamp.x + around.clamp.width - box.x);
      this.line(shown, style, shown === text ? box : { ...box, width: 0 }, parent, around.lines);
    }
  }

  /** As much of a line as there is room for, and the three points. */
  private short(text: string, style: CSSStyleDeclaration, room: number): string {
    this.ctx.font = fontOf(style);
    if (this.ctx.measureText(text).width <= room) return text;
    let end = text.length;
    while (end > 0 && this.ctx.measureText(`${text.slice(0, end)}…`).width > room) end -= 1;
    return `${text.slice(0, end)}…`;
  }

  private line(text: string, style: CSSStyleDeclaration, box: Box, parent: SVGElement, lines: string, opacity?: number) {
    this.ctx.font = fontOf(style);
    const { fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = this.ctx.measureText(text);
    const cased = style.textTransform === "uppercase" ? text.toLocaleUpperCase() : style.textTransform === "lowercase" ? text.toLocaleLowerCase()
      : style.textTransform === "capitalize" ? text.replace(/(^|\s)(\p{L})/gu, (whole) => whole.toLocaleUpperCase()) : text;
    this.uses(style, cased);
    // The two halves of the room a line has beside its letters.
    const y = box.y + (box.height - up - down) / 2 + up;
    const mark = put(parent, "text", { x: box.x, y, "font-family": style.fontFamily, "font-size": px(style.fontSize),
      "font-weight": style.fontWeight === "400" ? undefined : style.fontWeight, "font-style": style.fontStyle === "normal" ? undefined : style.fontStyle,
      "letter-spacing": style.letterSpacing === "normal" ? undefined : style.letterSpacing,
      textLength: box.width && cased.length > 1 ? box.width : undefined, opacity, ...this.ink("fill", style.color) });
    let more = /\s{2}|^\s/.test(cased) ? "white-space:pre;" : "";
    if (style.fontVariantNumeric !== "normal") more += `font-variant-numeric:${style.fontVariantNumeric};`;
    if (style.fontFeatureSettings !== "normal") more += `font-feature-settings:${style.fontFeatureSettings};`;
    if (lines) more += `text-decoration:${lines}`;
    if (more) mark.setAttribute("style", more);
    mark.textContent = cased;
  }

  /** A drawing of the page itself, with what the page's rules say of it written into it. */
  private svg(from: SVGSVGElement, style: CSSStyleDeclaration, box: Box, parent: SVGElement, around: Around) {
    if (!box.width || !box.height) return;
    const copy = from.cloneNode(true) as SVGSVGElement, prefix = `s${this.ids++}-`;
    const [was, now] = [[from, ...from.querySelectorAll("*")], [copy, ...copy.querySelectorAll("*")]] as [Element[], Element[]];
    const html: Element[] = [];
    was.forEach((one, at) => {
      const to = now[at];
      if (one.tagName === "foreignObject") html.push(...one.children);
      if (!(one instanceof SVGElement) || one.closest("foreignObject")) return;
      const look = getComputedStyle(one), words = one.tagName === "text" || one.tagName === "tspan";
      to.removeAttribute("class");
      to.removeAttribute("style");
      for (const name of to.getAttributeNames()) if (name.startsWith("data-") || name.startsWith("aria-") || name.startsWith("on") || name === "tabindex") to.removeAttribute(name);
      for (const name of DRAWN) {
        if (one === from && /^(transform|opacity|filter|display)$/.test(name)) continue;
        if (!words && /^(font|letter|text-|dominant)/.test(name)) continue;
        const value = look.getPropertyValue(name);
        if (!value || (value === "none" && !/^(fill|stroke|display)$/.test(name)) || value === "normal" || value === "auto") { if (name !== "transform") to.removeAttribute(name); continue; }
        if (name === "transform") { if (!to.hasAttribute("transform") && one.namespaceURI === SVG) to.setAttribute(name, value.replace(/px/g, "")); continue; }
        if (/^(fill|stroke|color|stop-color)$/.test(name) && !/^(none|url|context)/.test(value)) {
          const ink = this.color(value);
          to.setAttribute(name, ink.color);
          if (ink.alpha < 1 && name !== "color") {
            const thin = name === "stop-color" ? "stop-opacity" : `${name}-opacity`;
            to.setAttribute(thin, String(ink.alpha * Number(look.getPropertyValue(thin) || 1)));
          }
          continue;
        }
        if (to.hasAttribute(name) && /-opacity$/.test(name) && Number(to.getAttribute(name)) < Number(value)) continue;
        to.setAttribute(name, value.replace(/url\("?#([^")]+)"?\)/g, `url(#${prefix}$1)`));
      }
      if (words) this.uses(look, one.textContent ?? "");
      if (to.id) to.id = prefix + to.id;
      for (const attr of [...to.attributes]) {
        if (attr.localName === "href" && attr.value.startsWith("#")) attr.value = `#${prefix}${attr.value.slice(1)}`;
        else if (attr.localName === "href" && /^(blob|https?):/.test(attr.value)) this.waits.push(this.file(attr.value).then((href) => { if (href) attr.value = href; else to.remove(); }));
        else if (attr.value.includes("url(#") && !attr.value.includes(prefix)) attr.value = attr.value.replaceAll("url(#", `url(#${prefix}`);
      }
    });
    // An arrow has the colour of its line; few viewers know the word for that, so each line has an arrow of its own.
    for (const line of copy.querySelectorAll("[marker-start], [marker-end]")) for (const end of ["marker-start", "marker-end"]) {
      const id = /url\(#([^)]+)\)/.exec(line.getAttribute(end) ?? "")?.[1], arrow = id && copy.querySelector(`[id="${id}"]`);
      if (!arrow || !arrow.querySelector('[fill^="context"], [stroke^="context"]')) continue;
      const own = arrow.cloneNode(true) as Element;
      own.id = `${prefix}${this.ids++}`;
      for (const part of own.querySelectorAll("*")) for (const name of ["fill", "stroke"]) {
        if (!part.getAttribute(name)?.startsWith("context")) continue;
        part.setAttribute(name, line.getAttribute("stroke") ?? "none");
        const thin = line.getAttribute("stroke-opacity");
        if (thin) part.setAttribute(`${name}-opacity`, thin);
      }
      arrow.after(own);
      line.setAttribute(end, `url(#${own.id})`);
    }
    for (const part of copy.querySelectorAll("foreignObject, script, title, desc")) part.remove();
    for (const part of copy.querySelectorAll("style")) if (!/@font-face/.test(part.textContent ?? "")) part.remove();
    const turned = style.transform === "none" ? null : new DOMMatrix(style.transform);
    const place = turned && (Math.abs(turned.b) > .001 || turned.a < 0) ? { width: px(style.width), height: px(style.height) } : { width: box.width, height: box.height };
    const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
    const at = { x: cx - place.width / 2, y: cy - place.height / 2, ...place };
    for (const [key, value] of Object.entries(at)) copy.setAttribute(key, String(Math.round(value * 100) / 100));
    copy.setAttribute("overflow", style.overflowX === "visible" ? "visible" : "hidden");
    const into = place.width !== box.width || (turned && turned.a < 0) ? put(parent, "g", { transform: `translate(${cx} ${cy}) matrix(${turned!.a} ${turned!.b} ${turned!.c} ${turned!.d} 0 0) translate(${-cx} ${-cy})` }) : parent;
    into.append(copy);
    for (const part of html) this.scaled(part, from, parent, around);
  }

  /** Words inside a drawing are as large on the screen as the drawing makes them. */
  private scaled(part: Element, svg: SVGSVGElement, parent: SVGElement, around: Around) {
    const matrix = (part.parentElement as unknown as SVGGraphicsElement).getScreenCTM() ?? svg.getScreenCTM();
    if (!matrix) return;
    const [origin, rect] = [this.origin, part.getBoundingClientRect()], grow = matrix.a / origin.scale;
    const place = this.box(rect), group = put(parent, "g", { transform: `translate(${place.x} ${place.y}) scale(${grow})` });
    this.origin = { x: rect.left, y: rect.top, scale: matrix.a };
    try { this.element(part, group, { ...around, clip: { x: 0, y: 0, width: place.width / grow, height: place.height / grow } }); } finally { this.origin = origin; }
  }

  private uses(style: CSSStyleDeclaration, text: string) {
    for (const name of style.fontFamily.split(",")) {
      const family = name.trim().replace(/^["']|["']$/g, "");
      let known = this.faces.get(family);
      if (!known) this.faces.set(family, (known = new Set()));
      known.add(`${style.fontStyle === "normal" ? "normal" : "italic"} ${style.fontWeight}`);
      // The first family that has the letters is the one that is shown; the others are for viewers without it.
      if (document.fonts.check(`${style.fontWeight} 16px "${family}"`, text.slice(0, 40))) break;
    }
  }

  /** The app's own fonts that the words are written in, so they look the same where those are not installed. */
  private async fontRules(): Promise<string> {
    const wanted: Promise<string>[] = [];
    const read = (rules: CSSRuleList, base: string) => {
      for (const rule of rules) {
        if (!(rule instanceof CSSFontFaceRule)) { if ("cssRules" in rule && rule.cssRules) read(rule.cssRules as CSSRuleList, base); continue; }
        const family = rule.style.getPropertyValue("font-family").replace(/^["']|["']$/g, ""), uses = this.faces.get(family);
        if (!uses) continue;
        const [weight, slant] = [rule.style.getPropertyValue("font-weight") || "400", rule.style.getPropertyValue("font-style") || "normal"];
        const [low, high = low] = weight.replace("normal", "400").replace("bold", "700").split(" ").map(Number);
        // The nearest one is used for a weight nobody made; a font with a single face is used for all.
        const only = [...uses].every((one) => !one.startsWith(slant)) && slant !== "normal";
        if (only || (slant === "normal" && high < 600 && [...uses].every((one) => Number(one.split(" ")[1]) >= 600) && family.startsWith("KaTeX"))) continue;
        if (family.startsWith("KaTeX") && low >= 600 && ![...uses].some((one) => Number(one.split(" ")[1]) >= 600)) continue;
        const source = /url\(\s*["']?([^"')]+)["']?\s*\)/.exec(rule.style.getPropertyValue("src"))?.[1];
        if (!source) continue;
        const url = source.startsWith("data:") ? source : new URL(source, base).href;
        wanted.push(this.file(url).then((data) => (data ? `@font-face{font-family:"${family}";font-weight:${weight};font-style:${slant};src:url("${data}")}` : "")));
      }
    };
    for (const sheet of document.styleSheets) {
      try { read(sheet.cssRules, sheet.href ?? document.baseURI); } catch { /* another site's rules cannot be read */ }
    }
    return [...new Set(await Promise.all(wanted))].join("");
  }
}

function fontOf(style: CSSStyleDeclaration): string {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

/** What something shows right now, as a picture; null when the browser does not let it be read. */
function still(from: HTMLCanvasElement | HTMLVideoElement | HTMLImageElement, width: number, height: number): string | null {
  if (!width || !height) return null;
  try {
    const canvas = document.createElement("canvas"), less = Math.min(1, 2400 / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * less));
    canvas.height = Math.max(1, Math.round(height * less));
    canvas.getContext("2d")!.drawImage(from, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } catch { return null; }
}

/** Waits until what an element shows has come: its pictures are read and nothing in it changes any more. */
export async function settled(root: HTMLElement, longest = 8000): Promise<void> {
  let changed = performance.now();
  const seen = new MutationObserver(() => { changed = performance.now(); });
  seen.observe(root, { subtree: true, childList: true, characterData: true, attributes: true });
  const end = changed + longest;
  try {
    await document.fonts.ready;
    while (performance.now() < end) {
      const busy = [...root.querySelectorAll("img")].some((image) => !image.complete)
        || [...root.querySelectorAll("video")].some((video) => !video.error && video.networkState === 2 && video.readyState < 2)
        || !!root.querySelector('[aria-busy="true"], .canvas-md.pending');
      if (!busy && performance.now() - changed > 300) return;
      await new Promise((done) => window.setTimeout(done, 50));
    }
  } finally { seen.disconnect(); }
}
