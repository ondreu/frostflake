// Excalidraw scenes (the JSON an Excalidraw drawing is made of) as the static
// SVG preview draws them: read-only, with what is not drawn named in words.
// The shared core unpacks the file; this module reads the scene JSON only.
// Self-contained so `node --test` runs it.

export type Point = [number, number];

type Base = {
  id: string; x: number; y: number; width: number; height: number; angle: number;
  stroke: string; fill: string; strokeWidth: number; strokeStyle: "solid" | "dashed" | "dotted";
  opacity: number; rounded: boolean;
};

export type DrawingElement =
  | (Base & { type: "rectangle" | "ellipse" | "diamond" | "frame"; label?: string })
  | (Base & { type: "line" | "arrow" | "freedraw"; points: Point[]; startArrow: string | null; endArrow: string | null })
  | (Base & { type: "text"; text: string; fontSize: number; align: "left" | "center" | "right"; verticalAlign: "top" | "middle"; font: number });

export type Drawing = { elements: DrawingElement[]; background?: string; problems: string[] };

/** Whether a note is an Excalidraw drawing (its front matter says so). */
export function isDrawing(source: string): boolean {
  const front = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(source);
  return !!front && /^excalidraw-plugin\s*:/m.test(front[1]);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown, fallback = 0) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);
const str = (value: unknown) => (typeof value === "string" ? value : undefined);
/** A color as CSS: Excalidraw stores CSS colors; "transparent" means none. */
export const color = (value: unknown, fallback: string) => {
  const text = str(value);
  if (!text) return fallback;
  return /^(#[0-9a-f]{3,8}|transparent|[a-z]+|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i.test(text) ? text : fallback;
};

const NAMES: Record<string, string> = {
  image: "images", embeddable: "embedded pages", iframe: "embedded pages", magicframe: "frames", "frame": "frames",
};

/** Reads the elements to draw; deleted ones are left out, others not drawn are named. */
export function parseDrawing(json: string): Drawing {
  let data: unknown;
  try { data = JSON.parse(json); } catch { throw new Error("The drawing data is not valid JSON; its text is under Source."); }
  if (!isObject(data) || !Array.isArray(data.elements)) throw new Error("The drawing data has no elements.");
  const problems = new Set<string>();
  const elements: DrawingElement[] = [];
  const byId = new Map<string, Record<string, unknown>>();
  for (const raw of data.elements) if (isObject(raw) && str(raw.id)) byId.set(str(raw.id)!, raw);
  for (const raw of data.elements) {
    if (!isObject(raw) || raw.isDeleted === true) continue;
    const type = str(raw.type);
    const id = str(raw.id) ?? `element${elements.length}`;
    const style = str(raw.strokeStyle);
    const base: Base = {
      id, x: num(raw.x), y: num(raw.y), width: num(raw.width), height: num(raw.height), angle: num(raw.angle),
      stroke: color(raw.strokeColor, "#1e1e1e"), fill: color(raw.backgroundColor, "transparent"),
      strokeWidth: Math.max(0.5, num(raw.strokeWidth, 2)),
      strokeStyle: style === "dashed" || style === "dotted" ? style : "solid",
      opacity: Math.min(1, Math.max(0, num(raw.opacity, 100) / 100)),
      rounded: isObject(raw.roundness),
    };
    if (raw.fillStyle && raw.fillStyle !== "solid" && base.fill !== "transparent") problems.add("Hatched fills are drawn solid.");
    if (num(raw.roughness, 0) > 0) problems.add("The hand-drawn look is drawn with clean lines.");
    switch (type) {
      case "rectangle": case "ellipse": case "diamond":
        elements.push({ ...base, type });
        break;
      case "frame": case "magicframe":
        elements.push({ ...base, type: "frame", fill: "transparent", label: str(raw.name) ?? "Frame" });
        break;
      case "line": case "arrow": case "freedraw": {
        const points = Array.isArray(raw.points)
          ? raw.points.filter((point): point is Point => Array.isArray(point) && point.length >= 2
            && typeof point[0] === "number" && typeof point[1] === "number").map(([px, py]) => [px, py] as Point)
          : [];
        if (points.length < 2) { problems.add("A line without points is not drawn."); break; }
        elements.push({
          ...base, type, points,
          startArrow: type === "freedraw" ? null : str(raw.startArrowhead) ?? null,
          endArrow: type === "freedraw" ? null : str(raw.endArrowhead) ?? (type === "arrow" && raw.endArrowhead === undefined ? "arrow" : null),
        });
        break;
      }
      case "text": {
        const container = str(raw.containerId) ? byId.get(str(raw.containerId)!) : undefined;
        if (container && container.isDeleted === true) break;
        const align = str(raw.textAlign);
        elements.push({
          ...base, type: "text",
          text: str(raw.originalText) ?? str(raw.text) ?? "",
          fontSize: Math.max(4, num(raw.fontSize, 20)),
          align: align === "center" || align === "right" ? align : "left",
          verticalAlign: raw.verticalAlign === "middle" ? "middle" : "top",
          font: num(raw.fontFamily, 1),
        });
        break;
      }
      default:
        problems.add(`${type ? NAMES[type] ?? `“${type}” elements` : "elements without a type"} are not shown.`.replace(/^./, (c) => c.toUpperCase()));
    }
  }
  const state = isObject(data.appState) ? data.appState : {};
  const background = str(state.viewBackgroundColor);
  return { elements, ...(background ? { background: color(background, "#ffffff") } : {}), problems: [...problems] };
}

/** The box around every element, rotation ignored, or null when empty. */
export function drawingBounds(elements: DrawingElement[]): { x: number; y: number; width: number; height: number } | null {
  if (elements.length === 0) return null;
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const element of elements) {
    if ("points" in element) {
      for (const [px, py] of element.points) {
        left = Math.min(left, element.x + px); right = Math.max(right, element.x + px);
        top = Math.min(top, element.y + py); bottom = Math.max(bottom, element.y + py);
      }
    } else {
      left = Math.min(left, element.x); right = Math.max(right, element.x + element.width);
      top = Math.min(top, element.y); bottom = Math.max(bottom, element.y + element.height);
    }
  }
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}
