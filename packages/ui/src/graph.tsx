import { useEffect, useMemo, useState } from "react";
import { errorMessage, type GraphData, type NoteHost } from "./host";
import { layout } from "./graph-layout";

// The note graph: notes as dots joined by their links, computed by the
// shared core and only laid out here. Local (around the open note) or the
// whole vault; a ghost is a link to a note that does not exist yet.

const SIZE = 1000;

export function GraphView({ host, current, refresh, onOpen }: {
  host: NoteHost;
  /** The open note, the center of the local graph. */
  current: string | null;
  refresh: number;
  onOpen: (path: string) => void;
}) {
  const [scope, setScope] = useState<"local" | "vault">(current ? "local" : "vault");
  const [depth, setDepth] = useState(1);
  const [graph, setGraph] = useState<GraphData | null>(null);
  const [error, setError] = useState("");
  const [hover, setHover] = useState<number | null>(null);
  const center = scope === "local" ? current : null;

  useEffect(() => {
    let live = true;
    host.graph(center, depth).then(
      (next) => { if (live) { setGraph(next); setError(""); } },
      (problem) => { if (live) { setGraph(null); setError(errorMessage(problem)); } },
    );
    return () => { live = false; };
  }, [host, center, depth, refresh]);

  const points = useMemo(() => graph ? layout(graph.nodes.length, graph.edges) : [], [graph]);
  const neighbours = useMemo(() => {
    const near = new Set<number>();
    if (hover === null || !graph) return near;
    for (const { source, target } of graph.edges) {
      if (source === hover) near.add(target);
      if (target === hover) near.add(source);
    }
    return near;
  }, [graph, hover]);

  const radius = (degree: number) => 7 + Math.min(14, Math.sqrt(degree) * 3.2);
  const many = (graph?.nodes.length ?? 0) > 60;

  return (
    <section className="graph-view" aria-label="Graph">
      <header className="base-head">
        <div className="seg" role="group" aria-label="Graph scope">
          <button type="button" aria-pressed={scope === "local"} disabled={!current}
            onClick={() => setScope("local")}>This note</button>
          <button type="button" aria-pressed={scope === "vault"} onClick={() => setScope("vault")}>Whole vault</button>
        </div>
        {scope === "local" && (
          <div className="seg" role="group" aria-label="Link depth">
            {[1, 2, 3].map((level) => (
              <button key={level} type="button" aria-pressed={depth === level} onClick={() => setDepth(level)}>
                {level === 1 ? "Direct links" : `${level} steps`}
              </button>
            ))}
          </div>
        )}
        <span className="grow" />
        {graph && (
          <p className="base-count">
            {graph.total > graph.nodes.length
              ? `${graph.nodes.length} of ${graph.total} notes, best connected first`
              : graph.nodes.length === 1 ? "1 note" : `${graph.nodes.length} notes`}
          </p>
        )}
      </header>
      {error && <p className="notice" role="alert">{error}</p>}
      {!graph && !error && <p className="instruction">Loading…</p>}
      {graph && graph.nodes.length <= 1 && graph.edges.length === 0 && (
        <p className="instruction">
          {scope === "local" ? "This note has no links yet. Link another note with [[its name]]." : "No links between notes yet."}
        </p>
      )}
      {graph && graph.nodes.length > 0 && (
        <svg className="graph" viewBox={`0 0 ${SIZE} ${SIZE}`} role="img"
          aria-label={`Graph of ${graph.nodes.length} notes and ${graph.edges.length} links`}>
          <defs>
            <marker id="graph-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" className="graph-arrow" />
            </marker>
          </defs>
          <g className="graph-edges">
            {graph.edges.map(({ source, target }, index) => {
              const [a, b] = [points[source], points[target]];
              const length = Math.hypot(b.x - a.x, b.y - a.y) * SIZE || 1;
              const back = radius(graph.nodes[target].degree) + 2;
              const lit = hover !== null && (source === hover || target === hover);
              return (
                <line key={index} className={lit ? "lit" : undefined}
                  x1={a.x * SIZE} y1={a.y * SIZE}
                  x2={b.x * SIZE - ((b.x - a.x) * SIZE / length) * back}
                  y2={b.y * SIZE - ((b.y - a.y) * SIZE / length) * back}
                  markerEnd="url(#graph-arrow)" />
              );
            })}
          </g>
          {graph.nodes.map((node, index) => {
            const point = points[index];
            const isCurrent = node.id === current;
            const dim = hover !== null && hover !== index && !neighbours.has(index);
            const label = !many || isCurrent || hover === index || neighbours.has(index) || node.degree >= 4;
            const classes = ["graph-node", node.ghost ? "ghost" : "", isCurrent ? "current" : "", dim ? "dim" : ""]
              .filter(Boolean).join(" ");
            return (
              <g key={node.id} className={classes} data-id={node.id}
                transform={`translate(${point.x * SIZE} ${point.y * SIZE})`}
                role={node.ghost ? undefined : "button"} tabIndex={node.ghost ? undefined : 0}
                aria-label={node.ghost ? `${node.name}, not created yet` : `Open ${node.name}`}
                onMouseEnter={() => setHover(index)} onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(index)} onBlur={() => setHover(null)}
                onClick={node.ghost ? undefined : () => onOpen(node.id)}
                onKeyDown={node.ghost ? undefined : (event) => {
                  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(node.id); }
                }}>
                <title>{node.ghost ? `${node.name} (not created yet)` : node.id}</title>
                <circle r={radius(node.degree)} />
                {label && <text y={radius(node.degree) + 18} textAnchor="middle">{node.name}</text>}
              </g>
            );
          })}
        </svg>
      )}
    </section>
  );
}
