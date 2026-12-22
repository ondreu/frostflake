import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Icon } from "./icons";
import { t } from "./i18n";
import { readDiagram } from "./mermaid-check";
import { drawDiagram } from "./mermaid-draw";
import { SHAPE_ICONS, word } from "./mermaid-fields";
import { handles, type Handle, type Spot } from "./mermaid-handles";
import { canConnect, canHold, canMove, canStandBy, dragsToConnect, setFields, type Drop } from "./mermaid-place";
import { childrenOf, partOf, pictureMap, ruleOf, text, title, type Doc, type Field, type Part, type Values } from "./mermaid-parts";

// The rendered diagram, the same one the note shows, as the thing to edit.
// Click picks, double click types, the small bar changes what is picked.
// Dragging connects, moves into a group, puts in another order, or changes a
// number where the picture shows one (bars, points, slices, tasks).

type Frame = { left: number; top: number; width: number; height: number };
/** A text on the picture and where it is written. */
export type TextSpot = { key: string; field: string; index?: number };
type Drag =
  | { mode: "wait"; id: number; from: Spot; part: Part | null; handle: Handle | null; link: boolean; end: "from" | "to" | null }
  | { mode: "value"; id: number; from: Spot; handle: Handle; doc: Doc; last: { key: string; values: Values }[] }
  | { mode: "carry"; id: number; from: Spot; part: Part; link: boolean; end: "from" | "to" | null }
  | { mode: "pan"; id: number; last: Spot };

const EDGE = "path:not(.pele-marker), line, polyline";
const squeeze = (value: string) => value.replace(/[\s:[\]"]/g, "");
/** A label belongs to what it names, and the space between them does too. */
const within = (element: Element, at: Spot) => { const box = element.getBoundingClientRect(); return at.x >= box.left && at.x <= box.right && at.y >= box.top && at.y <= box.bottom; };
const coarse = () => window.matchMedia("(pointer: coarse)").matches;
const isLink = (part: Part | undefined) => Boolean(part && part.values.from !== undefined && part.values.to !== undefined);

export function MermaidPicture({ doc, picked, joining, canWrite, typing, tip, asking, onPick, onText, onField, onDrop, onValues, onNext, onBeside, onClear, onRemove, onMore, onNoText }: {
  doc: Doc | null; picked: string | null; joining: boolean; canWrite: boolean;
  /** Goes up when the picked part should be typed into. */
  typing: number;
  /** What to do next, and whether the editor waits for it. */
  tip: string;
  asking: boolean;
  onPick: (key: string | null) => void;
  onText: (at: TextSpot, value: string) => void;
  onField: (key: string, field: string, value: string) => void;
  onDrop: (key: string, drop: Drop) => void;
  onValues: (changes: { key: string; values: Values }[]) => void;
  onNext?: { label: string; run: () => void };
  /** One more beside the picked part, where "+" puts one inside it. */
  onBeside?: () => void;
  /** Leaves one part of the example that was started from. */
  onClear?: () => void;
  onRemove: () => void;
  /** Opens the rest of the picked part's fields. */
  onMore?: () => void;
  /** The picked part has no text on the picture. */
  onNoText: () => void;
}) {
  const outer = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  /** Null fits the picture to the space. */
  const [zoom, setZoom] = useState<number | null>(null);
  const [space, setSpace] = useState({ width: 0, height: 0 });
  const [drawn, setDrawn] = useState<{ doc: Doc; keys: Map<string, string> } | null>(null);
  const [preview, setPreview] = useState<Doc | null>(null);
  const [moved, setMoved] = useState(0);
  const [marks, setMarks] = useState<{ frame: Frame | null; middle: Spot | null; ends: { from: Spot; to: Spot } | null; dots: Handle[] }>({ frame: null, middle: null, ends: null, dots: [] });
  const [carry, setCarry] = useState<{ rope?: { x1: number; y1: number; x2: number; y2: number }; ghost?: Frame; target?: Frame; line?: Frame; say?: { at: Spot; text: string } } | null>(null);
  const [write, setWrite] = useState<{ at: TextSpot; frame: Frame; value: string } | null>(null);
  const [shapes, setShapes] = useState(false);
  const drag = useRef<Drag | null>(null);
  const skipClick = useRef(false);
  const asked = useRef(typing);
  const shown = preview ?? doc;

  useEffect(() => {
    if (!shown) return;
    let current = true;
    const wait = setTimeout(() => {
      if (!stage.current) return;
      drawDiagram(shown.text, getComputedStyle(stage.current).fontFamily).then((svg) => {
        if (!current || !holder.current) return;
        const box = svg.viewBox.baseVal;
        setSize({ width: box.width || 300, height: box.height || 200 });
        svg.removeAttribute("width");
        svg.removeAttribute("height");
        svg.style.width = "100%";
        svg.style.height = "100%";
        svg.style.maxWidth = "none";
        holder.current.replaceChildren(svg);
        // A thin line is hard to hit, so each has a wide unseen one on top.
        for (const item of Array.from(svg.querySelectorAll<SVGElement>("g.pele-edge[data-id]"))) {
          for (const line of Array.from(item.querySelectorAll<SVGElement>(EDGE))) {
            const wide = line.cloneNode(false) as SVGElement;
            for (const name of ["id", "style", "marker-end", "marker-start", "stroke-dasharray"]) wide.removeAttribute(name);
            wide.setAttribute("class", "mermaid-hit");
            line.after(wide);
          }
        }
        setDrawn({ doc: shown, keys: pictureMap(shown, Array.from(svg.querySelectorAll("[data-id]")).map((item) => item.getAttribute("data-id")!)) });
        setError(null);
      }, (cause: unknown) => {
        if (current) setError(((cause as { message?: string })?.message ?? "").split("\n")[0].replace(/[.:]$/, ""));
      });
    }, preview ? 0 : 60);
    return () => { current = false; clearTimeout(wait); };
  }, [shown, preview]);

  useLayoutEffect(() => {
    const target = stage.current!;
    const watch = new ResizeObserver(() => setSpace({ width: target.clientWidth, height: target.clientHeight }));
    watch.observe(target);
    return () => watch.disconnect();
  }, []);

  const narrow = space.width < 600;
  // On a phone the room under the picture belongs to the bar and the "+".
  const fit = size ? Math.min((space.width - 48) / size.width, (space.height - (narrow ? 230 : 100)) / size.height, 1.6) : 1;
  const scale = Math.max(zoom ?? Math.max(fit, .35), .1);

  /** Places are kept relative to the outer box, so nothing on top moves the scroll area. */
  const local = useCallback((at: Spot): Spot => { const box = outer.current!.getBoundingClientRect(); return { x: at.x - box.left, y: at.y - box.top }; }, []);
  const frameOf = useCallback((element: Element): Frame => {
    const box = element.getBoundingClientRect();
    const at = local({ x: box.left, y: box.top });
    return { left: at.x, top: at.y, width: box.width, height: box.height };
  }, [local]);
  const svgOf = () => holder.current?.querySelector("svg") ?? null;

  /** Where a part's words stand on the picture. */
  const textOf = useCallback((from: Doc, element: Element | null, own: Part | undefined): { at: TextSpot; value: string } | null => {
    const words = squeeze(element?.closest("text")?.textContent ?? "");
    if (!words) return null;
    const near = own ? [own, ...childrenOf(from, own.key)] : [];
    const head = from.head?.values.title && squeeze(text(from.head.values.title)) === words ? { at: { key: "head", field: "title" }, value: text(from.head.values.title) } : null;
    if (head) return head;
    for (const part of [...near, ...from.parts.filter((item) => !near.includes(item))]) {
      for (const field of ruleOf(from, part.kind)?.fields ?? []) {
        if (field.type !== "text" && (field.type !== "list" || field.numeric || field.refs)) continue;
        const value = part.values[field.name];
        if (Array.isArray(value)) {
          const index = value.findIndex((item) => squeeze(item) === words);
          if (index >= 0) return { at: { key: part.key, field: field.name, index }, value: value[index] };
        } else if (value && squeeze(value) === words) return { at: { key: part.key, field: field.name }, value };
      }
      // A box without words of its own shows its name.
      if (part === own && part.id && squeeze(title(from, part)) === words) return { at: { key: part.key, field: textField(from, part)?.name ?? "label" }, value: title(from, part) };
    }
    return null;
  }, []);

  /** The part under an element of the picture: by its place in the text, then by its words. */
  const partAt = useCallback((element: Element | null): Part | null => {
    if (!drawn || !element || !holder.current?.contains(element)) return null;
    const id = element.closest("[data-id]")?.getAttribute("data-id");
    const own = partOf(drawn.doc, (id && drawn.keys.get(id)) || null);
    const words = textOf(drawn.doc, element, own);
    if (words && words.at.key !== "head") return partOf(drawn.doc, words.at.key) ?? null;
    return own ?? null;
  }, [drawn, textOf]);

  const elementsOf = useCallback((part: Part): SVGElement[] => {
    const svg = svgOf();
    if (!svg || !drawn) return [];
    const byId = Array.from(svg.querySelectorAll<SVGElement>("[data-id]")).filter((item) => drawn.keys.get(item.getAttribute("data-id")!) === part.key);
    if (byId.length) return byId;
    const parent = partOf(drawn.doc, part.parent);
    const places = parent ? Array.from(svg.querySelectorAll<SVGElement>("[data-id]")).filter((item) => drawn.keys.get(item.getAttribute("data-id")!) === parent.key) : [];
    const within = places.length ? places : [svg];
    const texts = within.flatMap((place) => Array.from(place.querySelectorAll<SVGElement>("text")));
    const found = texts.filter((item) => { const words = textOf(drawn.doc, item, part); return words?.at.key === part.key; });
    return found.length ? found : [];
  }, [drawn, textOf]);
  /** The one element that stands for a part: its box and not its lifeline or label. */
  const mainOf = useCallback((part: Part): Element | null => {
    const all = elementsOf(part);
    return all.find((item) => item.matches(".pele-node, .pele-cluster, .pele-note, .pele-task, .pele-point, .pele-slice")) ?? all.find((item) => !item.matches(".pele-lifeline, .pele-edge")) ?? all[0] ?? null;
  }, [elementsOf]);

  // What is on top of the picture for the picked part.
  useLayoutEffect(() => {
    const svg = svgOf();
    if (!svg || !drawn) return;
    svg.querySelectorAll(".is-picked").forEach((item) => item.classList.remove("is-picked"));
    const part = partOf(drawn.doc, picked);
    const all = part ? elementsOf(part) : [];
    if (!part || !all.length) { setMarks({ frame: null, middle: null, ends: null, dots: [] }); return; }
    all.forEach((item) => item.classList.add("is-picked"));
    const line = all.map((item) => item.querySelector<SVGPathElement>(".mermaid-hit")).find(Boolean) ?? null;
    let middle: Spot | null = null;
    let ends: { from: Spot; to: Spot } | null = null;
    if (line) {
      const matrix = line.getScreenCTM()!;
      const at = (place: number) => { const point = line.getPointAtLength(place).matrixTransform(matrix); return local(point); };
      const length = line.getTotalLength();
      middle = at(length / 2);
      const [a, b] = [at(0), at(length)];
      const source = drawn.doc.parts.find((item) => item.id === part.values.from);
      const box = source && mainOf(source);
      const near = box ? frameOf(box) : null;
      const far = (spot: Spot) => near ? Math.hypot(spot.x - near.left - near.width / 2, spot.y - near.top - near.height / 2) : 0;
      if (drawn.doc.kind?.link?.make === part.kind) ends = far(a) <= far(b) ? { from: a, to: b } : { from: b, to: a };
    }
    const main = line ? null : mainOf(part);
    setMarks({ frame: main ? frameOf(main) : null, middle, ends, dots: canWrite ? handles(drawn.doc, svg).filter((item) => item.key === part.key) : [] });
  }, [picked, drawn, scale, space, moved, canWrite, elementsOf, mainOf, frameOf, local]);

  const startText = useCallback((part: Part, element?: Element | null) => {
    if (!drawn || !canWrite) return false;
    const words = element ? textOf(drawn.doc, element, part) : null;
    const field = textField(drawn.doc, part);
    const place = element?.closest("text") ?? elementsOf(part).map((item) => (item.matches("text") ? item : item.querySelector("text"))).find(Boolean) ?? mainOf(part);
    if (words) { setWrite({ at: words.at, frame: frameOf(place ?? element!), value: words.value }); return true; }
    if (!field || !place) return false;
    const line = place.querySelector?.<SVGPathElement>(".mermaid-hit");
    const frame = line ? (() => { const at = local(line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM()!)); return { left: at.x - 60, top: at.y - 14, width: 120, height: 28 }; })() : frameOf(place);
    setWrite({ at: { key: part.key, field: field.name }, frame, value: text(part.values[field.name]) || (field.optional ? "" : title(drawn.doc, part)) });
    return true;
  }, [drawn, canWrite, textOf, elementsOf, mainOf, frameOf, local]);

  // A part that was just added is typed into where it stands.
  useEffect(() => {
    if (typing === asked.current || !drawn || drawn.doc !== doc) return;
    asked.current = typing;
    const part = partOf(drawn.doc, picked);
    if (part && !startText(part)) onNoText();
  }, [typing, drawn, doc, picked, startText, onNoText]);
  useEffect(() => { setShapes(false); }, [picked]);

  /** Parts under a point, the innermost first. */
  function partsAt(at: Spot): Part[] {
    const out: Part[] = [];
    for (const element of document.elementsFromPoint(at.x, at.y)) {
      for (let item: Element | null = element.closest("[data-id]"); item && holder.current?.contains(item); item = item.parentElement?.closest("[data-id]") ?? null) {
        const part = drawn && partOf(drawn.doc, drawn.keys.get(item.getAttribute("data-id")!) ?? null);
        if (part && !out.includes(part)) out.push(part);
      }
    }
    return out;
  }

  /** What letting go here would do. */
  function dropAt(part: Part, at: Spot, link: boolean): { drop: Drop; target?: Frame; line?: Frame } | null {
    const from = drawn!.doc;
    const here = local(at);
    const under = partsAt(at).filter((item) => item.key !== part.key);
    const box = (item: Part) => { const main = mainOf(item); return main ? frameOf(main) : undefined; };
    if (link || dragsToConnect(from)) {
      const other = under.find((item) => canConnect(from, part, item) && item.kind !== "group") ?? (link ? under.find((item) => canConnect(from, part, item)) : undefined);
      if (other) return { drop: { where: "connect", target: other }, target: box(other) };
      if (link) return null;
      const group = under.find((item) => canHold(from, part, item));
      if (group) return { drop: { where: "inside", target: group }, target: box(group) };
      const own = part.parent ?? from.parts.find((item) => item.id && item.id === part.values.group)?.key;
      return own && !under.some((item) => item.key === own) ? { drop: { where: "out" } } : null;
    }
    const beside = (item: Part): { drop: Drop; line?: Frame } => {
      const frame = box(item)!;
      const row = from.parts.filter((other) => other.parent === item.parent && canStandBy(from, item, other) || other === item).map(box).filter((other) => other !== undefined);
      const spread = (pick: (frame: Frame) => number) => Math.max(...row.map(pick)) - Math.min(...row.map(pick));
      const across = row.length > 1 && spread((one) => one.left + one.width / 2) > spread((one) => one.top + one.height / 2);
      const after = across ? here.x > frame.left + frame.width / 2 : here.y > frame.top + frame.height / 2;
      return { drop: { where: after ? "after" : "before", target: item }, line: across ? { left: frame.left + (after ? frame.width + 4 : -7), top: frame.top - 4, width: 3, height: frame.height + 8 }
        : { left: frame.left - 4, top: frame.top + (after ? frame.height + 4 : -7), width: frame.width + 8, height: 3 } };
    };
    for (const item of under) {
      const [stand, hold] = [canStandBy(from, part, item), canHold(from, part, item)];
      const frame = box(item);
      if (!frame || (!stand && !hold)) continue;
      const edge = (here.y - frame.top) / Math.max(frame.height, 1);
      if (hold && (!stand || (edge > .25 && edge < .75))) return { drop: { where: "inside", target: item }, target: frame };
      if (stand) return beside(item);
    }
    const near = from.parts.filter((item) => item.key !== part.key && canStandBy(from, part, item)).map((item) => ({ item, frame: box(item) })).filter((one) => one.frame !== undefined)
      .map(({ item, frame }) => ({ item, far: Math.hypot(Math.max(frame!.left - here.x, 0, here.x - frame!.left - frame!.width), Math.max(frame!.top - here.y, 0, here.y - frame!.top - frame!.height)) })).sort((a, b) => a.far - b.far)[0];
    return near && near.far < 160 ? beside(near.item) : null;
  }

  function down(event: ReactPointerEvent) {
    skipClick.current = false;
    const target = event.target as Element;
    if (event.button !== 0 || !drawn || target.closest(".mermaid-bar, .mermaid-type, .mermaid-zoom")) return;
    const from = { x: event.clientX, y: event.clientY };
    const touch = event.pointerType === "touch";
    const end = target.closest<HTMLElement>("[data-mermaid-end]")?.dataset.mermaidEnd as "from" | "to" | undefined;
    const link = target.closest("[data-mermaid-plus]") !== null;
    const on = end || link ? partOf(drawn.doc, picked) ?? null : partAt(target);
    // A finger scrolls the picture until something is picked; then it drags that.
    if (touch && !end && !link && !target.closest("[data-mermaid-dot]") && on?.key !== picked) {
      // With something picked the browser leaves the finger to us, so the picture is moved here.
      if (picked && stage.current!.contains(target)) drag.current = { mode: "pan", id: event.pointerId, last: from };
      return;
    }
    const svg = svgOf();
    const near = canWrite && svg && !end && !link ? handles(drawn.doc, svg).filter((item) => (item.body && within(item.body, from)) || ((item.key === picked || item.body) && Math.hypot(item.at.x - from.x, item.at.y - from.y) < 14))
      .sort((a, b) => Math.hypot(a.at.x - from.x, a.at.y - from.y) - Math.hypot(b.at.x - from.x, b.at.y - from.y))[0] ?? null : null;
    if (!on && !near) {
      if (!touch && stage.current!.contains(target)) drag.current = { mode: "pan", id: event.pointerId, last: from };
      return;
    }
    if (!canWrite) return;
    drag.current = { mode: "wait", id: event.pointerId, from, part: on, handle: near, link, end: end ?? null };
    if (!link) event.preventDefault();
    // The field that had the focus saves what was typed.
    (document.activeElement as HTMLElement | null)?.blur?.();
    outer.current!.focus({ preventScroll: true });
  }

  function move(event: ReactPointerEvent) {
    const now = drag.current;
    if (!now || now.id !== event.pointerId) return;
    const at = { x: event.clientX, y: event.clientY };
    if (now.mode === "pan") {
      if (Math.hypot(at.x - now.last.x, at.y - now.last.y) < 3) return;
      stage.current!.scrollBy(now.last.x - at.x, now.last.y - at.y);
      now.last = at;
      skipClick.current = true;
      return;
    }
    if (now.mode === "wait") {
      if (Math.hypot(at.x - now.from.x, at.y - now.from.y) < 6) return;
      outer.current!.setPointerCapture(event.pointerId);
      skipClick.current = true;
      // A task moves in time sideways and in the list up and down.
      if (now.handle?.id.startsWith("task:") && Math.abs(at.y - now.from.y) > Math.abs(at.x - now.from.x)) now.handle = null;
      if (now.handle) drag.current = { mode: "value", id: now.id, from: now.from, handle: now.handle, doc: drawn!.doc, last: [] };
      else if (now.part && (now.end || !isLink(now.part) || !dragsToConnect(drawn!.doc))) drag.current = { mode: "carry", id: now.id, from: now.from, part: now.part, link: now.link, end: now.end };
      else { drag.current = null; return; }
    }
    const next = drag.current!;
    if (next.mode === "value") {
      next.last = next.handle.change(next.from, at);
      setPreview(next.last.length ? readDiagram(setFields(next.doc, next.last)) : null);
      setCarry({ say: { at: local(at), text: next.handle.say(next.last) } });
    } else if (next.mode === "carry") {
      const here = local(at);
      if (next.end) {
        const other = marks.ends?.[next.end === "from" ? "to" : "from"];
        const target = partsAt(at).find((item) => item.id && drawn!.doc.kind?.link?.kinds.includes(item.kind));
        const box = target && mainOf(target);
        setCarry({ rope: other && { x1: other.x, y1: other.y, x2: here.x, y2: here.y }, target: box ? frameOf(box) : undefined });
        return;
      }
      const drop = dropAt(next.part, at, next.link);
      const start = local(next.from);
      const box = mainOf(next.part);
      const own = box ? frameOf(box) : null;
      const connects = next.link || dragsToConnect(drawn!.doc);
      setCarry({ target: drop?.target, line: drop?.line,
        rope: connects && own && drop?.drop.where !== "inside" && drop?.drop.where !== "out" ? { x1: own.left + own.width / 2, y1: own.top + own.height / 2, x2: here.x, y2: here.y } : undefined,
        ghost: !next.link && own && canMove(drawn!.doc, next.part) && drop?.drop.where !== "connect" ? { ...own, left: own.left + here.x - start.x, top: own.top + here.y - start.y } : undefined });
    }
  }

  function up(event: ReactPointerEvent) {
    const now = drag.current;
    if (!now || now.id !== event.pointerId) return;
    drag.current = null;
    setCarry(null);
    const at = { x: event.clientX, y: event.clientY };
    if (now.mode === "value") {
      if (now.last.length) { onPick(now.handle.key); onValues(now.last); }
      else setPreview(null);
    } else if (now.mode === "carry") {
      if (now.end) {
        const target = partsAt(at).find((item) => item.id && drawn!.doc.kind?.link?.kinds.includes(item.kind));
        if (target && target.id !== text(now.part.values[now.end])) onField(now.part.key, now.end, target.id!);
        return;
      }
      const drop = dropAt(now.part, at, now.link);
      if (drop) onDrop(now.part.key, drop.drop);
    }
  }
  const stop = () => { drag.current = null; setCarry(null); setPreview(null); };
  // The text that was dragged to is the diagram now, or it was refused.
  useEffect(() => { setPreview(null); }, [doc]);

  const part = drawn && partOf(drawn.doc, picked);
  const rule = part && drawn ? ruleOf(drawn.doc, part.kind) : undefined;
  const shape = rule?.fields.find((field) => field.name === "shape" && (field.options ?? []).filter(([option]) => SHAPE_ICONS[option]).length > 3);
  const quick = rule?.fields.filter((field) => !field.more && (field.type === "choice" && field !== shape || field.type === "number")).slice(0, 2) ?? [];
  const anchor = marks.frame ? { x: marks.frame.left + marks.frame.width / 2, top: marks.frame.top, bottom: marks.frame.top + marks.frame.height }
    : marks.middle ? { x: marks.middle.x, top: marks.middle.y - 10, bottom: marks.middle.y + 10 } : null;
  const above = anchor !== null && anchor.top > 64;
  // Next to an upright arrow, so that both its ends stay free to hold.
  const beside = marks.ends !== null && Math.abs(marks.ends.from.y - marks.ends.to.y) > Math.abs(marks.ends.from.x - marks.ends.to.x);
  const still = !carry && !write;

  return <div ref={outer} className="mermaid-picture" data-mermaid-picture data-joining={joining || undefined} data-carrying={carry !== null || undefined} tabIndex={-1}
    onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={stop}
    onClick={(event) => {
      if (skipClick.current) { skipClick.current = false; event.preventDefault(); return; }
      if ((event.target as Element).closest("button, input, select, .mermaid-bar, .mermaid-type")) return;
      onPick(partAt(event.target as Element)?.key ?? null);
    }}
    onDoubleClick={(event) => {
      const element = event.target as Element;
      if (!canWrite || !drawn || element.closest("button, input, select, .mermaid-bar")) return;
      const own = partAt(element);
      if (own) { onPick(own.key); if (!startText(own, element)) onNoText(); return; }
      const words = textOf(drawn.doc, element, undefined);
      if (words) setWrite({ at: words.at, frame: frameOf(element.closest("text")!), value: words.value });
    }}
    onKeyDown={(event) => {
      if (event.target !== event.currentTarget || !part || !canWrite) return;
      if (event.key === "Tab" && onNext && !event.shiftKey) { event.preventDefault(); onNext.run(); return; }
      if (event.key === "Delete" || event.key === "Backspace") { event.preventDefault(); onRemove(); }
      else if (event.key === "Enter" || event.key === "F2") { event.preventDefault(); if (!startText(part)) onNoText(); }
      else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onPick(null); }
    }}>
    <div ref={stage} className="mermaid-stage" data-held={picked !== null || undefined} data-broken={error !== null || undefined} onScroll={() => { setMoved((count) => count + 1); setWrite(null); }}>
      <div className="mermaid-sheet" style={size ? { width: size.width * scale, height: size.height * scale } : undefined}>
        <div ref={holder} className="mermaid-svg" role="img" aria-label={t("mermaid.picture", "The diagram")} />
      </div>
    </div>
    <div className="mermaid-over">
      {marks.frame && still && <div className="mermaid-picked" style={marks.frame} />}
      {still && marks.dots.map((dot) => { const at = local(dot.at); return <i key={dot.id} data-mermaid-dot={dot.id} style={{ left: at.x, top: at.y, cursor: dot.cursor }} />; })}
      {still && canWrite && marks.ends && (["from", "to"] as const).map((end) => <i key={end} data-mermaid-end={end} style={{ left: marks.ends![end].x, top: marks.ends![end].y, cursor: "grab" }} />)}
      {still && canWrite && onNext && marks.frame && <button type="button" className="mermaid-plus" data-mermaid-plus aria-label={onNext.label}
        title={drawn?.doc.kind?.link ? t("mermaid.plusHint", "{what}. Drag to connect.", { what: onNext.label }) : onNext.label}
        style={{ left: marks.frame.left + marks.frame.width / 2, top: marks.frame.top + marks.frame.height + 6 }} onClick={() => { if (!skipClick.current) onNext.run(); }}><Icon name="plus" /></button>}
      {still && canWrite && part && rule && anchor && <div className="mermaid-bar" data-mermaid-bar role="toolbar" aria-label={title(drawn!.doc, part) || word(rule.name)}
        style={narrow ? { left: space.width / 2, bottom: 64, transform: "translateX(-50%)" } : beside && marks.middle ? { left: Math.min(marks.middle.x + 28, Math.max(space.width - 270, 8)), top: marks.middle.y, transform: "translateY(-50%)" } : { left: Math.min(Math.max(anchor.x, 130), Math.max(space.width - 130, 130)), top: above ? anchor.top - 12 : anchor.bottom + (onNext ? 44 : 12), transform: `translate(-50%, ${above ? "-100%" : "0"})` }}>
        {textField(drawn!.doc, part) && <button type="button" className="icobtn" data-mermaid-type aria-label={t("mermaid.typeText", "Change the text")} title={t("mermaid.typeText", "Change the text")} onClick={() => { if (!startText(part)) onNoText(); }}><Icon name="type" /></button>}
        {shape && <button type="button" className="icobtn" data-mermaid-shapes aria-expanded={shapes} aria-label={word(shape.label)} title={word(shape.label)} onClick={() => setShapes(!shapes)}><ShapeIcon shape={text(part.values.shape)} /></button>}
        {quick.map((field) => (field.type === "choice"
          ? <select key={field.name} data-mermaid-quick={field.name} aria-label={word(field.label)} title={word(field.label)} value={text(part.values[field.name])} onChange={(event) => onField(part.key, field.name, event.target.value)}>
            {(field.options ?? []).map(([option, name]) => <option key={option} value={option}>{word(name)}</option>)}</select>
          : <QuickNumber key={field.name} field={field} value={text(part.values[field.name])} onDone={(value) => onField(part.key, field.name, value)} />))}
        <button type="button" className="icobtn danger" data-mermaid-bar-remove aria-label={t("mermaid.delete", "Delete")} title={t("mermaid.delete", "Delete")} onClick={onRemove}><Icon name="trash" /></button>
        {onMore && <button type="button" className="icobtn" data-mermaid-bar-more aria-label={t("mermaid.moreFields", "More about this")} title={t("mermaid.moreFields", "More about this")} onClick={onMore}><Icon name="dots" /></button>}
        {shapes && shape && <div className="mermaid-shapes" role="group" aria-label={word(shape.label)}>{(shape.options ?? []).filter(([option]) => SHAPE_ICONS[option]).map(([option, name]) =>
          <button type="button" key={option} data-mermaid-shape={option} aria-pressed={part.values.shape === option} aria-label={word(name)} title={word(name)} onClick={() => { setShapes(false); onField(part.key, "shape", option); }}><ShapeIcon shape={option} /></button>)}</div>}
      </div>}
      {carry?.target && <div className="mermaid-target" style={carry.target} />}
      {carry?.line && <div className="mermaid-place" style={carry.line} />}
      {carry?.ghost && <div className="mermaid-ghost" style={carry.ghost} />}
      {carry?.rope && <svg className="mermaid-rope" aria-hidden="true"><line {...carry.rope} /></svg>}
      {carry?.say?.text && <output className="mermaid-say" style={{ left: carry.say.at.x, top: carry.say.at.y }}>{carry.say.text}</output>}
      {write && <TextInput key={`${write.at.key}.${write.at.field}.${write.at.index ?? ""}`} frame={write.frame} value={write.value}
        onDone={(value, then) => {
          setWrite(null);
          if (value !== null && value !== write.value) onText(write.at, value);
          outer.current?.focus({ preventScroll: true });
          if (then === "next") onNext?.run();
          if (then === "beside") (onBeside ?? onNext?.run)?.();
        }} />}
    </div>
    {error !== null && <p className="mermaid-broken" role="status" data-mermaid-broken>{t("mermaid.mistake", "The source has a mistake: {reason}. This is the last picture that worked.", { reason: error })}</p>}
    {error === null && canWrite && <p className="mermaid-tip" data-mermaid-tip data-asking={asking || undefined} role="status">
      <span>{write ? [t("mermaid.tipEnter", "Enter saves"), onNext && !coarse() && t("mermaid.tipTab", "Tab: {what}", { what: onNext.label.toLowerCase() }), onBeside && !coarse() && t("mermaid.tipBeside", "Shift+Enter: one more beside it")].filter(Boolean).join(" · ") : tip}</span>
      {onClear && !write && <button type="button" className="btn" data-mermaid-clear onClick={onClear}>{t("mermaid.clear", "Clear the example")}</button>}
    </p>}
    <div className="mermaid-zoom mb-row">
      <button type="button" className="icobtn" aria-label={t("mermaid.smaller", "Smaller")} onClick={() => setZoom(scale / 1.25)}><Icon name="minus" /></button>
      <button type="button" className="btn" aria-pressed={zoom === null} onClick={() => setZoom(null)}>{t("mermaid.fit", "Fit")}</button>
      <button type="button" className="icobtn" aria-label={t("mermaid.larger", "Larger")} onClick={() => setZoom(Math.min(scale * 1.25, 6))}><Icon name="plus" /></button>
    </div>
  </div>;
}

/** The field a double click types into. */
export const textField = (doc: Doc, part: Part): Field | undefined => ruleOf(doc, part.kind)?.fields.find((field) => field.type === "text" && !field.more);

const ShapeIcon = ({ shape }: { shape: string }) => <svg className="mermaid-shape-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={SHAPE_ICONS[shape] ?? SHAPE_ICONS.rect} /></svg>;

/** Typing where the words stand. Enter or leaving saves, Escape does not. */
function TextInput({ frame, value, onDone }: { frame: Frame; value: string; onDone: (value: string | null, then?: "next" | "beside") => void }) {
  const input = useRef<HTMLInputElement>(null);
  const closed = useRef(false);
  const [typed, setTyped] = useState(value);
  useLayoutEffect(() => { input.current!.focus({ preventScroll: true }); input.current!.select(); }, []);
  const done = (next: string | null, then?: "next" | "beside") => { if (closed.current) return; closed.current = true; onDone(next, then); };
  // A text of several lines keeps them.
  const many = value.includes("\n");
  const rows = typed.split("\n");
  const height = many ? rows.length * 22 + 14 : 36;
  const width = Math.max(frame.width + 32, 150, Math.max(...rows.map((row) => row.length)) * 9 + 32);
  const Tag = (many ? "textarea" : "input") as "input";
  return <Tag ref={input} className="mermaid-type" data-mermaid-typing value={typed} aria-label={t("mermaid.text", "Text")} autoComplete="off"
    style={{ left: Math.max(frame.left + frame.width / 2 - width / 2, 4), top: frame.top + frame.height / 2 - height / 2, width, height }}
    onChange={(event) => setTyped(event.target.value)} onBlur={() => done(typed.trim())}
    onKeyDown={(event) => {
      if (event.key === "Enter") { event.preventDefault(); done(typed.trim(), event.shiftKey ? "beside" : undefined); }
      if (event.key === "Tab" && !event.shiftKey) { event.preventDefault(); done(typed.trim(), "next"); }
      if (event.key === "Escape") { event.preventDefault(); done(null); }
      event.stopPropagation();
    }} />;
}

function QuickNumber({ field, value, onDone }: { field: Field; value: string; onDone: (value: string) => void }) {
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  const done = () => { const next = typed.trim(); if (next !== value && (/^-?\d+(\.\d+)?$/.test(next) || (!next && field.optional))) onDone(next); else setTyped(value); };
  return <input data-mermaid-quick={field.name} inputMode="decimal" aria-label={word(field.label)} title={word(field.label)} placeholder={word(field.label)} value={typed} onChange={(event) => setTyped(event.target.value)} onBlur={done}
    onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); done(); } event.stopPropagation(); }} />;
}
