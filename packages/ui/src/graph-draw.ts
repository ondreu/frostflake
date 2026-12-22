import type { ForceNode } from "./graph-force";
import { GROUP_COLORS, roomForNames, type Camera, type GraphLook, type LabelBox } from "./graph-look.ts";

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
  /** The note under the pointer, and the ones linked to it. */
  active: number | null;
  near: Set<number>;
  /** Notes to show faintly, for example outside the chosen group. */
  faint: (index: number) => boolean;
  width: number;
  height: number;
};

export const noteRadius = (degree: number, look: GraphLook) => (6 + Math.min(16, Math.sqrt(degree) * 3.2)) * look.noteSize / 100;

const NAME = 12;
const LONGEST = 30;
const short = (name: string) => name.length > LONGEST ? `${name.slice(0, LONGEST - 1).trimEnd()}…` : name;

export function drawGraph(canvas: HTMLCanvasElement, frame: Frame): void {
  const { graph, slots, at, similar, look, camera, current, active, near, faint, width: w, height: h } = frame;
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
  const colors = Array.from({ length: GROUP_COLORS }, (_, slot) => token(`--graph-${slot + 1}`));
  const colorOf = (index: number) => slots[index] >= 0 ? colors[slots[index]] : plain;

  const scale = Math.min(w, h) / camera.size;
  const px = 1 / scale;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale,
    dpr * (w / 2 - (camera.x + camera.size / 2) * scale), dpr * (h / 2 - (camera.y + camera.size / 2) * scale));
  ctx.lineCap = "round";
  const size = (index: number) => Math.max(noteRadius(at[index].degree, look), 3 * px);
  const stroke = (a: ForceNode, b: ForceNode) => { ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); };

  ctx.setLineDash([2 * px, 5 * px]);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.4 * px * look.linkWidth / 100;
  for (const { source, target, opacity } of similar) {
    if (!at[source] || !at[target]) continue;
    const off = (active !== null && source !== active && target !== active) || faint(source) || faint(target);
    ctx.globalAlpha = off ? 0.06 : opacity;
    stroke(at[source], at[target]);
  }
  ctx.setLineDash([]);

  // Many links would turn into one grey patch: the more there are, the lighter each is.
  const calm = Math.max(0.28, Math.min(0.6, 0.62 - graph.edges.length / 3000));
  for (const { source, target } of graph.edges) {
    const a = at[source]; const b = at[target];
    if (!a || !b) continue;
    const lit = active !== null && (source === active || target === active);
    const off = !lit && (active !== null || faint(source) || faint(target));
    ctx.globalAlpha = lit ? 1 : off ? 0.1 : calm;
    ctx.strokeStyle = ctx.fillStyle = lit ? accent : line;
    ctx.lineWidth = (lit ? 2 : 1.2) * px * look.linkWidth / 100;
    stroke(a, b);
    if (look.arrows) {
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
  for (let index = 0; index < at.length; index += 1) {
    const node = at[index];
    const ghost = graph.nodes[index].ghost;
    const r = size(index);
    ctx.globalAlpha = dimmed(index) ? 0.18 : 1;
    if (node.id === current || index === active) {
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
    : at[index].id === current ? 1e6 : at[index].degree;
  let wanted = at.map((_, index) => index);
  if (active !== null) wanted = wanted.filter((index) => index === active || near.has(index));
  else if (look.names === "hover") wanted = wanted.filter((index) => at[index].id === current);
  else wanted = wanted.filter((index) => !faint(index));
  wanted.sort((a, b) => rank(b) - rank(a) || a - b);
  if (look.names === "auto") wanted.length = Math.min(wanted.length, 400);
  const boxes = wanted.flatMap((index): LabelBox[] => {
    const node = at[index];
    const y = node.y + size(index) + (index === active || node.id === current ? 9 : 5) * px;
    const shown = node.x > camera.x + camera.size / 2 - (w / 2 + 80) * px && node.x < camera.x + camera.size / 2 + (w / 2 + 80) * px
      && y > camera.y + camera.size / 2 - (h / 2 + 20) * px && y < camera.y + camera.size / 2 + (h / 2) * px;
    if (!shown) return [];
    const text = ctx.measureText(short(graph.nodes[index].name)).width + 8 * px;
    return [{ index, x: node.x - text / 2, y, width: text, height: (NAME + 3) * px }];
  });
  for (const { index, y } of look.names === "all" ? boxes : roomForNames(boxes)) {
    const name = short(graph.nodes[index].name);
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = back;
    ctx.lineWidth = 3.5 * px;
    ctx.strokeText(name, at[index].x, y);
    ctx.globalAlpha = graph.nodes[index].ghost ? 0.7 : 1;
    ctx.fillStyle = index === active ? accent : ink;
    ctx.fillText(name, at[index].x, y);
  }
  ctx.globalAlpha = 1;
}
