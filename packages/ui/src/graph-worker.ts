// The layout of a large graph, off the main thread: it takes seconds of work,
// and the app must answer to typing and clicks meanwhile.

import { createSimulation, type ForceOptions, type Simulation } from "./graph-force.ts";

/** The layout has come to rest. */
export const RESTED = 0.012;

export type ToGraphWorker =
  | { op: "start"; degree: Int32Array; links: Int32Array; places: Float32Array | null; options: Partial<ForceOptions> }
  | { op: "options"; options: Partial<ForceOptions> }
  | { op: "reheat"; alpha: number }
  | { op: "alpha"; alpha: number }
  | { op: "pin"; index: number; x: number; y: number }
  | { op: "release"; index: number };
export type FromGraphWorker = { places: Float32Array; alpha: number };

/** Places the notes have when half or more of them are known; NaN for the others. */
export function simulationFor(message: Extract<ToGraphWorker, { op: "start" }>): Simulation {
  const { degree, links, places, options } = message;
  const start = new Map<string, { x: number; y: number }>();
  if (places) for (let index = 0; index < degree.length; index += 1) {
    if (!Number.isNaN(places[index * 2])) start.set(String(index), { x: places[index * 2], y: places[index * 2 + 1] });
  }
  const sim = createSimulation(
    Array.from(degree, (value, index) => ({ id: String(index), degree: value })),
    Array.from({ length: links.length / 2 }, (_, at) => ({ source: links[at * 2], target: links[at * 2 + 1] })),
    { ...options, start },
  );
  // Its groups are in place already, or it was laid out before.
  sim.alpha = start.size > degree.length / 2 ? 0.2 : 0.4;
  return sim;
}

if (typeof document === "undefined" && typeof postMessage === "function" && typeof self !== "undefined") {
  let sim: Simulation | null = null;
  let running = false;
  const send = () => {
    if (!sim) return;
    const places = new Float32Array(sim.nodes.length * 2);
    sim.nodes.forEach((node, index) => { places[index * 2] = node.x; places[index * 2 + 1] = node.y; });
    self.postMessage({ places, alpha: sim.alpha } satisfies FromGraphWorker, { transfer: [places.buffer] });
  };
  const work = () => {
    if (!sim || sim.alpha <= RESTED) { running = false; return; }
    const until = performance.now() + 40;
    do sim.tick(1); while (sim.alpha > RESTED && performance.now() < until);
    send();
    // Between two rounds the messages of the view get their turn.
    setTimeout(work, 0);
  };
  self.onmessage = ({ data }: MessageEvent<ToGraphWorker>) => {
    if (data.op === "start") { sim = simulationFor(data); send(); }
    if (!sim) return;
    if (data.op === "options") sim.setOptions(data.options);
    else if (data.op === "reheat") sim.reheat(data.alpha);
    else if (data.op === "alpha") sim.alpha = data.alpha;
    else if (data.op === "pin") sim.pin(data.index, data.x, data.y);
    else if (data.op === "release") sim.release(data.index);
    if (!running) { running = true; work(); }
  };
}
