import type { ForceNode } from "./graph-force";
import { GROUP_COLORS, MANY, drawnRadius, namesAt, roomForNames, slotToken, type Camera, type GraphLook, type LabelBox } from "./graph-look.ts";

// Draws one frame of the graph. Loaded with the layout, on the first open.

export type DrawnGraph = {
  nodes: { id: string; name: string; ghost: boolean }[];
  edges: { source: number; target: number }[];
};
export type Frame = {
  graph: DrawnGraph;
  /** Color numbers by node; -1 for none. */
  slots: number[];
  at: ForceNode[];
  similar: { source: number; target: number; opacity: number }[];
  look: GraphLook;
  camera: Camera;
  current: string | null;
  /** The note open in the side panel. */
  beside: string | null;
  /** The note under the pointer, and the ones linked to it. */
  active: number | null;
  near: Set<number>;
  /** Notes to show faintly, for example outside the chosen group. */
  faint: (index: number) => boolean;
  width: number;
  height: number;
};

const NAME = 12;
const LONGEST = 30;
/** So many links go into one stroke; one path with all of them is slower. */
const STROKE = 400;
const short = (name: string) => name.length > LONGEST ? `${name.slice(0, LONGEST - 1).trimEnd()}…` : name;

export function drawGraph(canvas: HTMLCanvasElement, frame: Frame): void {
  const { graph, slots, at, similar, look, camera, current, beside, active, near, faint, width: w, height: h } = frame;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.round(w * dpr);
  const height = Math.round(h * dpr);
  if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const line = token("--color-border-strong");
  const accent = token("--color-accent-ink");
  const plain = token("--graph-plain");
  const back = token("--color-surface-2");
  const ink = token("--color-text");
  const colors = Array.from({ length: GROUP_COLORS + 1 }, (_, slot) => token(slotToken(slot)));
  const colorOf = (index: number) => slots[index] >= 0 ? colors[slots[index]] : plain;

  const scale = Math.min(w, h) / camera.size;
  const px = 1 / scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale,
    dpr * (w / 2 - (camera.x + camera.size / 2) * scale), dpr * (h / 2 - (camera.y + camera.size / 2) * scale));
  ctx.lineCap = "round";
  const many = at.length > MANY;
  const size = (index: number) => drawnRadius(at[index].degree, look, px, many);
  /** The open notes are always shown as themselves. */
  const open = (index: number) => at[index].id === current || at[index].id === beside;
  const left = camera.x + camera.size / 2 - w / 2 * px; const right = left + w * px;
  const top = camera.y + camera.size / 2 - h / 2 * px; const bottom = top + h * px;
  const stroke = (a: ForceNode, b: ForceNode) => { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); };

  /** Close enough that an arrow or an outline can be made out. */
  const close = !many || scale > 0.35;

  ctx.setLineDash([2 * px, 5 * px]);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.4 * px * look.linkWidth / 100;
  for (const { source, target, opacity } of similar) {
    if (!at[source] || !at[target]) continue;
    // From far they would only cross the whole picture.
    if (!close && source !== active && target !== active) continue;
    const off = (active !== null && source !== active && target !== active) || faint(source) || faint(target);
    ctx.globalAlpha = off ? 0.06 : opacity;
    stroke(at[source], at[target]);
  }
  ctx.setLineDash([]);

  // Many links would turn into one grey patch: the more there are, the lighter each is.
  const calm = Math.max(0.28, Math.min(0.6, 0.62 - graph.edges.length / 3000));
  if (many) {
    const off: ForceNode[] = []; const usual: ForceNode[] = [];
    for (const { source, target } of graph.edges) {
      const a = at[source]; const b = at[target];
      if (!a || !b || (active !== null && (source === active || target === active)) || close && look.arrows) continue;
      if (Math.max(a.x, b.x) < left || Math.min(a.x, b.x) > right || Math.max(a.y, b.y) < top || Math.min(a.y, b.y) > bottom) continue;
      (active !== null || faint(source) || faint(target) ? off : usual).push(a, b);
    }
    ctx.strokeStyle = line;
    ctx.lineWidth = px * look.linkWidth / 100;
    for (const [list, alpha] of [[off, 0.08], [usual, close ? 0.45 : 0.3]] as const) {
      ctx.globalAlpha = alpha;
      for (let from = 0; from < list.length; from += STROKE * 2) {
        ctx.beginPath();
        for (let index = from; index < Math.min(list.length, from + STROKE * 2); index += 2) {
          ctx.moveTo(list[index].x, list[index].y); ctx.lineTo(list[index + 1].x, list[index + 1].y);
        }
        ctx.stroke();
      }
    }
  }
  for (const { source, target } of graph.edges) {
    const a = at[source]; const b = at[target];
    if (!a || !b) continue;
    if (many && !(close && look.arrows) && !(active !== null && (source === active || target === active))) continue;
    const lit = active !== null && (source === active || target === active);
    const off = !lit && (active !== null || faint(source) || faint(target));
    ctx.globalAlpha = lit ? 1 : off ? 0.1 : calm;
    ctx.strokeStyle = ctx.fillStyle = lit ? accent : line;
    ctx.lineWidth = (lit ? 2 : 1.2) * px * look.linkWidth / 100;
    stroke(a, b);
    if (look.arrows && close) {
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const tip = size(target) + 2 * px;
      const arm = Math.min((6 + look.linkWidth / 50) * px, size(target) * 1.1);
      const x = b.x - Math.cos(angle) * tip;
      const y = b.y - Math.sin(angle) * tip;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - Math.cos(angle - 0.45) * arm, y - Math.sin(angle - 0.45) * arm);
      ctx.lineTo(x - Math.cos(angle + 0.45) * arm, y - Math.sin(angle + 0.45) * arm);
      ctx.fill();
    }
  }

  const dimmed = (index: number) => active !== null ? index !== active && !near.has(index) : faint(index);
  if (many) {
    // One shape for all the notes of one color.
    const batches = new Map<string, number[]>();
    for (let index = 0; index < at.length; index += 1) {
      const { x, y } = at[index];
      const r = size(index);
      if (x + r < left || x - r > right || y + r < top || y - r > bottom || open(index) || index === active || near.has(index)) continue;
      const key = `${dimmed(index) ? 0.18 : 1} ${graph.nodes[index].ghost ? -2 : slots[index]}`;
      const batch = batches.get(key);
      if (batch) batch.push(index); else batches.set(key, [index]);
    }
    for (const [key, batch] of batches) {
      const [alpha, slot] = key.split(" ").map(Number);
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (const index of batch) {
        const { x, y } = at[index]; const r = size(index);
        ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, Math.PI * 2);
      }
      ctx.fillStyle = slot === -2 ? back : slot >= 0 ? colors[slot] : plain;
      ctx.fill();
      if (slot !== -2 && !close) continue;
      ctx.strokeStyle = slot === -2 ? plain : back;
      ctx.lineWidth = (close ? 1.5 : 1) * px;
      ctx.stroke();
    }
  }
  for (let index = 0; index < at.length; index += 1) {
    const node = at[index];
    if (many && !open(index) && index !== active && !near.has(index)) continue;
    const ghost = graph.nodes[index].ghost;
    const r = size(index);
    ctx.globalAlpha = dimmed(index) ? 0.18 : 1;
    if (node.id === beside) {
      // The note in the side panel stands in a filled halo, the open one in a ring.
      const alpha = ctx.globalAlpha;
      ctx.fillStyle = accent;
      ctx.globalAlpha = alpha * 0.28;
      ctx.beginPath(); ctx.arc(node.x, node.y, r + 9 * px, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = alpha;
    }
    if (open(index) || index === active) {
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2 * px;
      ctx.beginPath(); ctx.arc(node.x, node.y, r + 4 * px, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.beginPath(); ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
    ctx.fillStyle = ghost ? back : colorOf(index);
    ctx.fill();
    ctx.strokeStyle = ghost ? plain : back;
    ctx.lineWidth = 1.5 * px;
    ctx.setLineDash(ghost ? [3 * px, 3 * px] : []);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Names: the open note and the ones in focus first, then the best linked.
  ctx.font = `500 ${NAME * px}px ${style.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  ctx.lineJoin = "round";
  const rank = (index: number) => index === active ? 3e6 : near.has(index) ? 2e6 + at[index].degree
    : open(index) ? 1e6 : at[index].degree;
  let wanted = at.map((_, index) => index);
  if (active !== null) wanted = wanted.filter((index) => index === active || near.has(index));
  else if (look.names === "hover" || (look.names === "auto" && !namesAt(scale))) wanted = wanted.filter(open);
  else wanted = wanted.filter((index) => !faint(index));
  if (many) wanted = wanted.filter((index) => {
    const { x, y } = at[index];
    return x > left - 80 * px && x < right + 80 * px && y > top - 40 * px && y < bottom;
  });
  wanted.sort((a, b) => rank(b) - rank(a) || a - b);
  if (look.names === "auto" || many) wanted.length = Math.min(wanted.length, 400);
  const boxes = wanted.flatMap((index): LabelBox[] => {
    const node = at[index];
    const y = node.y + size(index) + (node.id === beside ? 12 : index === active || open(index) ? 9 : 5) * px;
    const shown = node.x > camera.x + camera.size / 2 - (w / 2 + 80) * px && node.x < camera.x + camera.size / 2 + (w / 2 + 80) * px
      && y > camera.y + camera.size / 2 - (h / 2 + 20) * px && y < camera.y + camera.size / 2 + (h / 2) * px;
    if (!shown) return [];
    const text = ctx.measureText(short(graph.nodes[index].name)).width + 8 * px;
    return [{ index, x: node.x - text / 2, y, width: text, height: (NAME + 3) * px }];
  });
  // An overview needs the name of each topic, not of each note that has room.
  if (!close && active === null) for (const box of boxes) {
    box.x -= 28 * px; box.width += 56 * px; box.y -= 16 * px; box.height += 32 * px;
  }
  for (const { index, y: from } of look.names === "all" && !many ? boxes : roomForNames(boxes)) {
    const name = short(graph.nodes[index].name);
    const clear = look.names === "auto" && active === null && !open(index) ? namesAt(scale) : 1;
    ctx.globalAlpha = 0.85 * clear;
    ctx.strokeStyle = back;
    ctx.lineWidth = 3.5 * px;
    const y = !close && active === null ? from + 16 * px : from;
    ctx.strokeText(name, at[index].x, y);
    ctx.globalAlpha = (graph.nodes[index].ghost ? 0.7 : 1) * clear;
    ctx.fillStyle = index === active ? accent : ink;
    ctx.fillText(name, at[index].x, y);
  }
  ctx.globalAlpha = 1;
}
