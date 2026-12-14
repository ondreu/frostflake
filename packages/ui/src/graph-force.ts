// Stub for the red phase: the real seeded force simulation replaces this.
export type ForceOptions = {
  seed?: number;
  repulsion?: number;
  linkDistance?: number;
  gravity?: number;
  collision?: number;
  damping?: number;
};
export type ForceNode = {
  id: string; x: number; y: number; vx: number; vy: number; pinned: boolean; degree: number;
};
export type Simulation = {
  nodes: ForceNode[];
  alpha: number;
  tick(times?: number): void;
  reheat(value?: number): void;
  pin(index: number, x: number, y: number): void;
  release(index: number): void;
  energy(): number;
  setOptions(next: Partial<ForceOptions>): void;
};
export function seededRandom(_seed: number): () => number { return () => 0.5; }
export function createSimulation(
  _specs: { id: string; degree?: number }[],
  _edges: { source: number; target: number }[],
  _options: ForceOptions = {},
): Simulation {
  return {
    nodes: [], alpha: 1, tick() {}, reheat() {}, pin() {}, release() {},
    energy: () => 0, setOptions() {},
  };
}
