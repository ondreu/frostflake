// Force-directed layout for the note graph. Deterministic (no randomness),
// so the same graph always looks the same. Self-contained so `node --test`
// runs it.

export type Point = { x: number; y: number };

/**
 * Positions for `count` nodes joined by `edges`, inside the unit square
 * with a margin: linked nodes pull together, all nodes push apart, and a
 * weak pull to the middle keeps separate parts close.
 */
export function layout(count: number, edges: { source: number; target: number }[], maxIterations = 220): Point[] {
  if (count === 0) return [];
  if (count === 1) return [{ x: 0.5, y: 0.5 }];
  // A sunflower spiral to start: even, and the same every time.
  const golden = Math.PI * (3 - Math.sqrt(5));
  const points = Array.from({ length: count }, (_, index) => {
    const radius = Math.sqrt((index + 0.5) / count);
    return { x: radius * Math.cos(index * golden), y: radius * Math.sin(index * golden) };
  });
  // A work budget, so a large graph lays out in a few hundred milliseconds.
  const iterations = Math.max(40, Math.min(maxIterations, Math.floor(12_000_000 / (count * count))));
  const ideal = 1.6 / Math.sqrt(count);
  let step = 0.1;
  for (let round = 0; round < iterations; round += 1) {
    const moves = points.map(() => ({ x: 0, y: 0 }));
    for (let a = 0; a < count; a += 1) {
      for (let b = a + 1; b < count; b += 1) {
        const dx = points[a].x - points[b].x;
        const dy = points[a].y - points[b].y;
        const distance = Math.max(Math.hypot(dx, dy), 1e-4);
        const push = (ideal * ideal) / distance;
        moves[a].x += (dx / distance) * push; moves[a].y += (dy / distance) * push;
        moves[b].x -= (dx / distance) * push; moves[b].y -= (dy / distance) * push;
      }
    }
    for (const { source, target } of edges) {
      const dx = points[source].x - points[target].x;
      const dy = points[source].y - points[target].y;
      const distance = Math.max(Math.hypot(dx, dy), 1e-4);
      const pull = (distance * distance) / ideal;
      moves[source].x -= (dx / distance) * pull; moves[source].y -= (dy / distance) * pull;
      moves[target].x += (dx / distance) * pull; moves[target].y += (dy / distance) * pull;
    }
    for (let index = 0; index < count; index += 1) {
      const move = moves[index];
      move.x -= points[index].x * 0.6;
      move.y -= points[index].y * 0.6;
      const length = Math.hypot(move.x, move.y);
      if (length > 0) {
        const limited = Math.min(length, step);
        points[index].x += (move.x / length) * limited;
        points[index].y += (move.y / length) * limited;
      }
    }
    step = Math.max(step * 0.985, 0.002);
  }
  // Fit into the unit square with a margin, keeping the aspect ratio.
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(maxX - minX, maxY - minY, 1e-6);
  const margin = 0.08;
  return points.map((point) => ({
    x: margin + ((point.x - minX + (span - (maxX - minX)) / 2) / span) * (1 - 2 * margin),
    y: margin + ((point.y - minY + (span - (maxY - minY)) / 2) / span) * (1 - 2 * margin),
  }));
}
