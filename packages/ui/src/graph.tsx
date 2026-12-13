import { useEffect, useId, useMemo, useRef, useState } from "react";
import { errorMessage, type GraphData, type NoteHost, type SimilarPair } from "./host";
import { layout } from "./graph-layout";
import { Icon } from "./icons";
import { t } from "./i18n";

// The note graph: notes as dots joined by their links, computed by the
// shared core and only laid out here. Local (around the open note) or the
// whole vault; a ghost is a link to a note that does not exist yet.

const SIZE = 1000;
const DEFAULT_CAMERA = { x: 0, y: 0, size: SIZE };

export function GraphView({ host, current, refresh, onOpen, onSummary }: {
  host: NoteHost;
  /** The open note, the center of the local graph. */
  current: string | null;
  refresh: number;
  onOpen: (path: string) => void;
  onSummary?: (summary: { notes: number; links: number; similar: number }) => void;
}) {
  const [scope, setScope] = useState<"local" | "vault">(current ? "local" : "vault");
  const [depth, setDepth] = useState(1);
  const [loaded, setGraph] = useState<GraphData | null>(null);
  const [pairs, setPairs] = useState<SimilarPair[]>([]);
  const [showGhosts, setShowGhosts] = useState(true);
  const [showSimilar, setShowSimilar] = useState(true);
  const [similarError, setSimilarError] = useState("");
  const [error, setError] = useState("");
  const [hover, setHover] = useState<number | null>(null);
  const [camera, setCamera] = useState(DEFAULT_CAMERA);
  const drag = useRef<{ pointer: number; x: number; y: number; scale: number; camera: typeof DEFAULT_CAMERA } | null>(null);
  const arrow = useId();
  const center = scope === "local" ? current : null;

  useEffect(() => {
    let live = true;
    setGraph(null);
    setError("");
    setHover(null);
    host.graph(center, depth).then(
      (next) => { if (live) { setGraph(next); setError(""); } },
      (problem) => { if (live) { setGraph(null); setError(errorMessage(problem)); } },
    );
    return () => { live = false; };
  }, [host, center, depth, refresh]);

  useEffect(() => {
    if (!host.similarPairs || !showSimilar) return;
    let active = true;
    setSimilarError("");
    void host.similarPairs(4, 150).then((result) => {
      if (active) setPairs(result);
    }, (problem) => {
      if (!active) return;
      setPairs([]);
      setSimilarError(errorMessage(problem));
    });
    return () => { active = false; };
  }, [host, refresh, showSimilar]);

  const graph = useMemo(() => {
    if (!loaded || showGhosts) return loaded;
    const remap = new Map<number, number>();
    const nodes = loaded.nodes.filter((node, index) => {
      if (node.ghost) return false;
      remap.set(index, remap.size);
      return true;
    });
    const edges = loaded.edges.flatMap((edge) => {
      const source = remap.get(edge.source);
      const target = remap.get(edge.target);
      return source === undefined || target === undefined ? [] : [{ ...edge, source, target }];
    });
    return { nodes, edges, total: loaded.total };
  }, [loaded, showGhosts]);
  const similar = useMemo(() => {
    if (!graph || !showSimilar) return [];
    const byName = new Map(graph.nodes.map((node, index) => [node.id, index]));
    return pairs.flatMap((pair) => {
      const source = byName.get(pair.a);
      const target = byName.get(pair.b);
      return source === undefined || target === undefined || pair.score <= 0.3 ? []
        : [{ source, target, opacity: Math.min(0.7, pair.score - 0.3) }];
    });
  }, [graph, pairs, showSimilar]);
  useEffect(() => {
    if (graph) onSummary?.({ notes: graph.nodes.length, links: graph.edges.length, similar: similar.length });
  }, [graph, similar.length, onSummary]);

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
  function zoom(factor: number) {
    setCamera((previous) => {
      const size = Math.max(220, Math.min(3200, previous.size * factor));
      const delta = (previous.size - size) / 2;
      return { x: previous.x + delta, y: previous.y + delta, size };
    });
  }

  return (
    <section className="graph-view glacier-graph" aria-label={t("graph.title", "Graph")}>
      <header className="graph-tools">
        <div className="seg" role="group" aria-label={t("graph.scope", "Graph scope")}>
          <button type="button" aria-pressed={scope === "local"} disabled={!current}
            onClick={() => { setScope("local"); setCamera(DEFAULT_CAMERA); }}>{t("graph.local", "This note")}</button>
          <button type="button" aria-pressed={scope === "vault"} onClick={() => { setScope("vault"); setCamera(DEFAULT_CAMERA); }}>
            {t("graph.vault", "Whole vault")}
          </button>
        </div>
        {scope === "local" && (
          <div className="seg" role="group" aria-label={t("graph.depth", "Link depth")}>
            {[1, 2, 3].map((level) => (
              <button key={level} type="button" aria-pressed={depth === level} onClick={() => setDepth(level)}>
                {level === 1 ? t("graph.direct", "Direct links") : t("graph.steps", "{count} steps", { count: level })}
              </button>
            ))}
          </div>
        )}
        <details className="graph-options">
          <summary className="icobtn" aria-label={t("graph.options", "Graph options")}><Icon name="dots" /></summary>
          <div className="graph-option-list">
            <label><input type="checkbox" checked={showGhosts} onChange={(event) => {
              setShowGhosts(event.currentTarget.checked);
              setHover(null);
            }} />{t("graph.ghosts", "Show ghost nodes")}</label>
            <label><input type="checkbox" checked={showSimilar && !!host.similarPairs} disabled={!host.similarPairs}
              onChange={(event) => setShowSimilar(event.currentTarget.checked)} />
              {host.similarPairs ? t("graph.similar", "Show similar notes") : t("graph.similarUnavailable", "Similar notes unavailable on this host")}
            </label>
          </div>
        </details>
        <div className="seg graph-zoom" role="group" aria-label={t("graph.zoom", "Graph zoom")}>
          <button type="button" className="icobtn" aria-label={t("graph.zoomOut", "Zoom out")} onClick={() => zoom(1.25)}><Icon name="minus" /></button>
          <button type="button" aria-label={t("graph.fit", "Fit graph")} onClick={() => setCamera(DEFAULT_CAMERA)}>{t("graph.fitLabel", "Fit")}</button>
          <button type="button" className="icobtn" aria-label={t("graph.zoomIn", "Zoom in")} onClick={() => zoom(0.8)}><Icon name="plus" /></button>
        </div>
        {graph && (
          <p className="base-count">
            {graph.total > graph.nodes.length
              ? t("graph.countShown", "{count} of {total} notes", { count: graph.nodes.length, total: graph.total })
              : graph.nodes.length === 1 ? t("graph.oneNote", "1 note") : t("graph.count", "{count} notes", { count: graph.nodes.length })}
          </p>
        )}
      </header>
      {error && <p className="notice" role="alert">{error}</p>}
      {showSimilar && similarError && <p className="instruction" role="status">{t("graph.similarError", "Similar notes could not be loaded: {error}", { error: similarError })}</p>}
      {!graph && !error && <p className="instruction" role="status">{t("graph.loading", "Loading graph…")}</p>}
      {graph && graph.nodes.length <= 1 && graph.edges.length === 0 && (
        <p className="instruction">
          {scope === "local" ? t("graph.noLinksLocal", "This note has no links yet. Link another note with [[its name]].")
            : t("graph.noLinksVault", "No links between notes yet.")}
        </p>
      )}
      {graph && graph.nodes.length > 0 && (
        <svg className="graph" viewBox={`${camera.x} ${camera.y} ${camera.size} ${camera.size}`} role="group"
          aria-label={t("graph.description", "Graph of {notes} notes and {links} links", { notes: graph.nodes.length, links: graph.edges.length })}
          onPointerDown={(event) => {
            if (event.button !== 0 || (event.target instanceof Element && event.target.closest(".graph-node"))) return;
            const rect = event.currentTarget.getBoundingClientRect();
            drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY,
              scale: camera.size / Math.max(1, Math.min(rect.width, rect.height)), camera };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (start?.pointer !== event.pointerId) return;
            setCamera({ ...start.camera, x: start.camera.x - (event.clientX - start.x) * start.scale,
              y: start.camera.y - (event.clientY - start.y) * start.scale });
          }}
          onLostPointerCapture={() => { drag.current = null; }}>
          <defs>
            <marker id={arrow} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10z" className="graph-arrow" />
            </marker>
          </defs>
          <g className="graph-similar" aria-hidden="true">
            {similar.map(({ source, target, opacity }) => <line key={`${source}:${target}`}
              opacity={opacity} x1={points[source].x * SIZE} y1={points[source].y * SIZE}
              x2={points[target].x * SIZE} y2={points[target].y * SIZE} />)}
          </g>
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
                  markerEnd={`url(#${arrow})`} />
              );
            })}
          </g>
          {graph.nodes.map((node, index) => {
            const point = points[index];
            const isCurrent = node.id === current;
            const dim = hover !== null && hover !== index && !neighbours.has(index);
            const label = !many || isCurrent || hover === index || neighbours.has(index) || node.degree >= 4;
            const nodeRadius = radius(node.degree);
            const hitRadius = Math.max(19, nodeRadius);
            const classes = ["graph-node", node.ghost ? "ghost" : "", isCurrent ? "current" : "", dim ? "dim" : ""]
              .filter(Boolean).join(" ");
            return (
              <g key={node.id} className={classes} data-id={node.id}
                transform={`translate(${point.x * SIZE} ${point.y * SIZE})`}
                role={node.ghost ? undefined : "button"} tabIndex={node.ghost ? undefined : 0}
                aria-label={node.ghost ? t("graph.ghostName", "{name}, not created yet", { name: node.name })
                  : t("graph.openNode", "Open {name}", { name: node.name })}
                onMouseEnter={() => setHover(index)} onMouseLeave={() => setHover(null)}
                onFocus={() => setHover(index)} onBlur={() => setHover(null)}
                onClick={node.ghost ? undefined : () => onOpen(node.id)}
                onKeyDown={node.ghost ? undefined : (event) => {
                  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(node.id); }
                }}>
                <title>{node.ghost ? `${node.name} (not created yet)` : node.id}</title>
                {!node.ghost && <rect x={-hitRadius} y={-hitRadius} width={2 * hitRadius}
                  height={hitRadius + (label ? nodeRadius + 23 : hitRadius)} fill="transparent" aria-hidden="true" />}
                <circle r={nodeRadius} />
                {label && <text y={nodeRadius + 18} textAnchor="middle">{node.name}</text>}
              </g>
            );
          })}
        </svg>
      )}
      {graph && graph.nodes.length > 0 && <details className="graph-relationships">
        <summary>{t("graph.relationships", "Graph relationships")}</summary>
        <ul>
          {graph.nodes.map((node, index) => {
            const related = graph.edges.flatMap(({ source, target }) => source === index ? [graph.nodes[target].name]
              : target === index ? [graph.nodes[source].name] : []);
            return <li key={node.id}>
              {node.ghost ? <span>{t("graph.ghostName", "{name}, not created yet", { name: node.name })}</span>
                : <button type="button" className="link" onClick={() => onOpen(node.id)}>{node.name}</button>}
              {!!related.length && <span>{[...new Set(related)].join(", ")}</span>}
            </li>;
          })}
        </ul>
      </details>}
    </section>
  );
}
