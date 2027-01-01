// The simulation of a large graph as the view sees it: the worker computes,
// and here every note glides to the place it sent last.

import type { ForceNode, ForceOptions, Simulation } from "./graph-force.ts";
import { RESTED } from "./graph-look.ts";
import type { FromGraphWorker, ToGraphWorker } from "./graph-worker.ts";

export type FarSimulation = Simulation & { stop(): void };

export function farSimulation(
  specs: { id: string; degree: number }[],
  links: { source: number; target: number }[],
  options: Partial<ForceOptions>,
  onReady: () => void,
  onFailed: () => void,
  worker = new Worker(new URL("./graph-worker.ts", import.meta.url), { type: "module" }),
): FarSimulation {
  const known = options.start ?? new Map<string, { x: number; y: number }>();
  const nodes: ForceNode[] = specs.map(({ id, degree }) => ({ id, degree, x: 0, y: 0, vx: 0, vy: 0, pinned: false }));
  let goal: Float32Array | null = null;
  let alpha = 1;
  let arrived = false;
  const tell = (message: ToGraphWorker) => worker.postMessage(message);
  worker.onmessage = ({ data }: MessageEvent<FromGraphWorker>) => {
    alpha = data.alpha;
    const first = !goal;
    goal = data.places;
    arrived = false;
    if (!first) return;
    nodes.forEach((node, index) => { node.x = data.places[index * 2]; node.y = data.places[index * 2 + 1]; });
    onReady();
  };
  worker.onerror = () => { worker.terminate(); onFailed(); };
  const places = new Float32Array(specs.length * 2).fill(Number.NaN);
  specs.forEach(({ id }, index) => { const at = known.get(id); if (at) { places[index * 2] = at.x; places[index * 2 + 1] = at.y; } });
  const { start: _start, ...forces } = options;
  tell({ op: "start", degree: Int32Array.from(specs, ({ degree }) => degree), options: forces, places: known.size ? places : null,
    links: Int32Array.from(links.flatMap(({ source, target }) => [source, target])) });
  return {
    nodes,
    /** Above `RESTED` until the worker is done and every note has arrived. */
    get alpha() { return Math.max(alpha, arrived ? 0 : RESTED * 1.5); },
    set alpha(value) { alpha = value; tell({ op: "alpha", alpha: value }); },
    /** One step for the `times` frames since the last one. */
    tick(times = 1) {
      if (!goal) return;
      const part = 1 - 0.7 ** times;
      let left = 0;
      nodes.forEach((node, index) => {
        if (node.pinned) return;
        const dx = goal![index * 2] - node.x;
        const dy = goal![index * 2 + 1] - node.y;
        node.x += dx * part; node.y += dy * part;
        left = Math.max(left, Math.abs(dx), Math.abs(dy));
      });
      arrived = left < 1;
    },
    reheat(value = 1) { alpha = Math.max(alpha, value); tell({ op: "reheat", alpha: value }); },
    pin(index, x, y) {
      Object.assign(nodes[index], { x, y, pinned: true });
      arrived = false;
      tell({ op: "pin", index, x, y });
    },
    release(index) {
      nodes[index].pinned = false;
      arrived = false;
      tell({ op: "release", index });
    },
    energy: () => alpha,
    setOptions(next) { const { start: _none, ...rest } = next; tell({ op: "options", options: rest }); },
    stop() { worker.terminate(); },
  };
}
