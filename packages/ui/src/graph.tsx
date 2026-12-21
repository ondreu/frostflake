import { useEffect, useId, useMemo, useRef, useState } from "react";
import { errorMessage, type GraphData, type NoteHost, type SimilarPair } from "./host";
import { filterGraph, folderOf, type FilterState } from "./graph-filters";
import type { Simulation } from "./graph-force";
import { Icon } from "./icons";
import { t } from "./i18n";
import "./graph.css";

// The note graph: canvas draws the moving nodes, a transparent SVG holds the
// focusable hit targets. The force engine is a lazy chunk, so neither the
// initial bundle nor pkm_web.wasm grows.

const DEFAULT_CAMERA = { x: -500, y: -500, size: 1000 };
type Camera = typeof DEFAULT_CAMERA;
type Forces = { repulsion: number; linkDistance: number; gravity: number };
const DEFAULT_FORCES: Forces = { repulsion: 5200, linkDistance: 125, gravity: 0.0035 };

const radius = (degree: number) => 7 + Math.min(14, Math.sqrt(degree) * 3.2);
const edgeOpacity = (score: number) => score <= 0.3 ? 0 : Math.min(0.7, score - 0.3);
const clampCamera = (camera: Camera): Camera => ({
  ...camera, size: Math.max(180, Math.min(3200, camera.size)),
});

export function GraphView({ host, current, refresh, onOpen, onSummary }: {
  host: NoteHost;
  /** The open note, the centre of the local graph. */
  current: string | null;
  refresh: number;
  onOpen: (path: string) => void;
  onSummary?: (summary: { notes: number; links: number; similar: number }) => void;
}) {
  const [scope, setScope] = useState<"local" | "vault">(current ? "local" : "vault");
  const [depth, setDepth] = useState(1);
  const [loaded, setGraph] = useState<GraphData | null>(null);
  const [pairs, setPairs] = useState<SimilarPair[]>([]);
  const [filters, setFilters] = useState<FilterState>({
    tags: [], folders: [], orphans: false, attachments: false, ghosts: true,
  });
  const [showSimilar, setShowSimilar] = useState(true);
  const [forces, setForces] = useState<Forces>(DEFAULT_FORCES);
  const [camera, setCamera] = useState<Camera>(DEFAULT_CAMERA);
  const [hover, setHover] = useState<number | null>(null);
  /** The layout module failed to load (a dropped connection, or a deploy replaced it); a retry loads it again. */
  const [engineFailed, setEngineFailed] = useState(false);
  const [engineTry, setEngineTry] = useState(0);
  const [fps, setFps] = useState(0);
  const [similarError, setSimilarError] = useState("");
  const [error, setError] = useState("");
  const arrow = useId();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const simRef = useRef<Simulation | null>(null);
  const hitsRef = useRef<(SVGCircleElement | null)[]>([]);
  const cameraRef = useRef(camera);
  const hoverRef = useRef<number | null>(null);
  const similarRef = useRef<{ source: number; target: number; opacity: number }[]>([]);
  const neighboursRef = useRef<Set<number>>(new Set());
  const dragRef = useRef<{ pointer: number; index: number; moved: boolean } | null>(null);
  const draggedRef = useRef(false);
  const panRef = useRef<{ pointer: number; x: number; y: number; camera: Camera } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; camera: Camera } | null>(null);
  const centre = scope === "local" ? current : null;

  cameraRef.current = camera;
  hoverRef.current = hover;

  useEffect(() => {
    let live = true;
    setGraph(null);
    setError("");
    setHover(null);
    host.graph(centre, depth).then(
      (next) => { if (live) { setGraph(next); setError(""); } },
      (problem) => { if (live) { setGraph(null); setError(errorMessage(problem)); } },
    );
    return () => { live = false; };
  }, [host, centre, depth, refresh]);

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

  const graph = useMemo(() => loaded ? filterGraph(loaded, filters) : null, [loaded, filters]);
  const tags = useMemo(() => [...new Set(loaded?.nodes.flatMap((node) => node.tags) ?? [])].sort(), [loaded]);
  const folders = useMemo(() =>
    [...new Set(loaded?.nodes.map((node) => folderOf(node.id)).filter(Boolean) ?? [])].sort(), [loaded]);
  const similar = useMemo(() => {
    if (!graph || !showSimilar) return [];
    const byName = new Map(graph.nodes.map((node, index) => [node.id, index]));
    return pairs.flatMap((pair) => {
      const source = byName.get(pair.a);
      const target = byName.get(pair.b);
      const value = edgeOpacity(pair.score);
      return source === undefined || target === undefined || value === 0 ? []
        : [{ source, target, opacity: value }];
    });
  }, [graph, pairs, showSimilar]);
  similarRef.current = similar;

  const neighbours = useMemo(() => {
    const near = new Set<number>();
    if (hover === null || !graph) return near;
    for (const { source, target } of graph.edges) {
      if (source === hover) near.add(target);
      if (target === hover) near.add(source);
    }
    return near;
  }, [graph, hover]);
  neighboursRef.current = neighbours;

  useEffect(() => {
    if (graph) onSummary?.({ notes: graph.nodes.length, links: graph.edges.length, similar: similar.length });
  }, [graph, similar.length, onSummary]);

  useEffect(() => {
    simRef.current?.setOptions(forces);
    simRef.current?.reheat(0.8);
  }, [forces]);

  // The engine is rebuilt only when the visible node set or centre changes.
  // Sliders use setOptions; dragging uses pin/release.
  useEffect(() => {
    if (!graph) return;
    let cancelled = false;
    let frame = 0;
    let frames = 0;
    let elapsed = 0;
    let previous = performance.now();
    simRef.current = null;
    import("./graph-force").then(({ createSimulation }) => {
      if (cancelled) return;
      const sim = createSimulation(
        graph.nodes.map((node) => ({ id: node.id, degree: node.degree })),
        graph.edges.map((edge) => ({ source: edge.source, target: edge.target })),
        { seed: 42, ...forces },
      );
      simRef.current = sim;
      const loop = (now: number) => {
        if (cancelled) return;
        const delta = now - previous;
        previous = now;
        elapsed += delta;
        frames += 1;
        if (elapsed >= 1000) {
          setFps(Math.round(frames * 1000 / elapsed));
          frames = 0; elapsed = 0;
        }
        if (document.documentElement.dataset.motion !== "reduce") sim.tick(1);
        const canvas = canvasRef.current;
        const stage = stageRef.current;
        const svg = svgRef.current;
        const camera = cameraRef.current;
        if (svg) svg.setAttribute("viewBox", `${camera.x} ${camera.y} ${camera.size} ${camera.size}`);
        if (canvas && stage) {
          const rect = stage.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const width = Math.round(rect.width * dpr);
            const height = Math.round(rect.height * dpr);
            if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
            const ctx = canvas.getContext("2d");
            if (ctx) {
              const style = getComputedStyle(canvas);
              const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
              const edgeColor = token("--color-border-strong", "#8aa3b3");
              const accent = token("--color-accent-ink", "#226082");
              const muted = token("--color-text-muted", "#607586");
              const surface = token("--color-surface", "#ffffff");
              const ink = token("--color-text-secondary", "#40586a");
              const scale = Math.min(rect.width, rect.height) / camera.size;
              const ox = rect.width / 2 - (camera.x + camera.size / 2) * scale;
              const oy = rect.height / 2 - (camera.y + camera.size / 2) * scale;
              ctx.setTransform(1, 0, 0, 1, 0, 0);
              ctx.clearRect(0, 0, width, height);
              ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * ox, dpr * oy);
              const active = hoverRef.current;
              const near = neighboursRef.current;
              for (const { source, target, opacity: value } of similarRef.current) {
                const a = sim.nodes[source]; const b = sim.nodes[target];
                if (!a || !b) continue;
                ctx.globalAlpha = value;
                ctx.strokeStyle = accent;
                ctx.lineWidth = 1.5 / scale;
                ctx.setLineDash([4 / scale, 4 / scale]);
                ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
                ctx.setLineDash([]);
              }
              ctx.globalAlpha = 1;
              for (const edge of graph.edges) {
                const a = sim.nodes[edge.source]; const b = sim.nodes[edge.target];
                if (!a || !b) continue;
                const lit = active !== null && (edge.source === active || edge.target === active);
                ctx.globalAlpha = lit ? 1 : active === null ? 0.62 : 0.14;
                ctx.strokeStyle = lit ? accent : edgeColor;
                ctx.lineWidth = (lit ? 2.2 : 1.4) / scale;
                ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
              }
              ctx.globalAlpha = 1;
              for (let index = 0; index < sim.nodes.length; index += 1) {
                const node = sim.nodes[index];
                const source = graph.nodes[index];
                if (!source) continue;
                const size = radius(node.degree);
                const chosen = index === active;
                ctx.globalAlpha = active === null || chosen || near.has(index) ? 1 : 0.24;
                ctx.beginPath(); ctx.arc(node.x, node.y, size, 0, Math.PI * 2);
                ctx.fillStyle = node.id === current || chosen ? accent : source.ghost ? surface : muted;
                ctx.fill();
                ctx.strokeStyle = source.ghost ? muted : surface;
                ctx.lineWidth = 2 / scale;
                ctx.setLineDash(source.ghost ? [3 / scale, 3 / scale] : []);
                ctx.stroke();
                ctx.setLineDash([]);
                if (graph.nodes.length <= 60 || chosen || near.has(index) || node.degree >= 4) {
                  ctx.font = `${13 / scale}px system-ui, sans-serif`;
                  ctx.textAlign = "center";
                  ctx.fillStyle = chosen ? accent : ink;
                  ctx.fillText(source.name, node.x, node.y + size + 16 / scale);
                }
                const hit = hitsRef.current[index];
                if (hit) {
                  hit.setAttribute("cx", String(node.x));
                  hit.setAttribute("cy", String(node.y));
                  hit.setAttribute("data-x", String(Math.round(node.x)));
                  hit.setAttribute("data-y", String(Math.round(node.y)));
                }
              }
              ctx.globalAlpha = 1;
            }
          }
        }
        frame = requestAnimationFrame(loop);
      };
      frame = requestAnimationFrame(loop);
    }, () => {
      // An unhandled rejection here left a blank graph and an uncaught page error.
      if (!cancelled) setEngineFailed(true);
    });
    return () => { cancelled = true; cancelAnimationFrame(frame); simRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, current, engineTry]);

  function toWorld(event: { clientX: number; clientY: number }) {
    const rect = svgRef.current?.getBoundingClientRect();
    const view = cameraRef.current;
    if (!rect) return { x: 0, y: 0 };
    const scale = Math.min(rect.width, rect.height) / view.size;
    const left = rect.left + rect.width / 2 - (view.x + view.size / 2) * scale;
    const top = rect.top + rect.height / 2 - (view.y + view.size / 2) * scale;
    return { x: (event.clientX - left) / scale, y: (event.clientY - top) / scale };
  }

  function zoom(factor: number) {
    setCamera((previous) => {
      const next = clampCamera({ ...previous, size: previous.size * factor });
      const cx = previous.x + previous.size / 2;
      const cy = previous.y + previous.size / 2;
      return { ...next, x: cx - next.size / 2, y: cy - next.size / 2 };
    });
  }

  function toggleTag(tag: string) {
    setFilters((previous) => ({ ...previous, tags: previous.tags.includes(tag)
      ? previous.tags.filter((item) => item !== tag) : [...previous.tags, tag] }));
  }
  function toggleFolder(folder: string) {
    setFilters((previous) => ({ ...previous, folders: previous.folders.includes(folder)
      ? previous.folders.filter((item) => item !== folder) : [...previous.folders, folder] }));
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
            <label><input type="checkbox" checked={filters.ghosts} onChange={(event) => {
              setFilters((previous) => ({ ...previous, ghosts: event.currentTarget.checked }));
              setHover(null);
            }} />{t("graph.ghosts", "Show ghost nodes")}</label>
            <label><input type="checkbox" checked={showSimilar && !!host.similarPairs} disabled={!host.similarPairs}
              onChange={(event) => setShowSimilar(event.currentTarget.checked)} />
              {host.similarPairs ? t("graph.similar", "Show similar notes") : t("graph.similarUnavailable", "Similar notes unavailable on this host")}
            </label>
          </div>
        </details>
        <details className="graph-filters-panel">
          <summary className="icobtn" aria-label={t("graph.filters", "Filters")}><Icon name="graph" /></summary>
          <div className="graph-filter-list">
            <h3>{t("graph.filters", "Filters")}</h3>
            {!!tags.length && <fieldset><legend>{t("graph.filterTags", "Tags")}</legend>
              {tags.map((tag) => <label key={tag} className="check">
                <input type="checkbox" checked={filters.tags.includes(tag)} onChange={() => toggleTag(tag)} />{tag}
              </label>)}
            </fieldset>}
            {!!folders.length && <fieldset><legend>{t("graph.filterFolders", "Folders")}</legend>
              {folders.map((folder) => <label key={folder} className="check">
                <input type="checkbox" checked={filters.folders.includes(folder)} onChange={() => toggleFolder(folder)} />{folder}
              </label>)}
            </fieldset>}
            <fieldset><legend>{t("graph.filterNodes", "Nodes")}</legend>
              <label className="check"><input type="checkbox" checked={filters.orphans}
                onChange={(event) => setFilters((previous) => ({ ...previous, orphans: event.currentTarget.checked }))} />
                {t("graph.hideOrphans", "Hide orphan notes")}</label>
              <label className="check"><input type="checkbox" checked={filters.attachments}
                onChange={(event) => setFilters((previous) => ({ ...previous, attachments: event.currentTarget.checked }))} />
                {t("graph.hideAttachments", "Hide attachments")}</label>
            </fieldset>
            <fieldset><legend>{t("graph.forces", "Forces")}</legend>
              <label className="graph-slider">{t("graph.repulsion", "Repulsion")}
                <input type="range" aria-label={t("graph.repulsion", "Repulsion")} min={1000} max={12000} step={200}
                  value={forces.repulsion}
                  onChange={(event) => setForces((previous) => ({ ...previous, repulsion: Number(event.currentTarget.value) }))} />
                <output>{forces.repulsion}</output>
              </label>
              <label className="graph-slider">{t("graph.linkDistance", "Link distance")}
                <input type="range" aria-label={t("graph.linkDistance", "Link distance")} min={40} max={300} step={5}
                  value={forces.linkDistance}
                  onChange={(event) => setForces((previous) => ({ ...previous, linkDistance: Number(event.currentTarget.value) }))} />
                <output>{forces.linkDistance}</output>
              </label>
              <label className="graph-slider">{t("graph.gravity", "Gravity")}
                <input type="range" aria-label={t("graph.gravity", "Gravity")} min={0} max={0.02} step={0.001}
                  value={forces.gravity}
                  onChange={(event) => setForces((previous) => ({ ...previous, gravity: Number(event.currentTarget.value) }))} />
                <output>{forces.gravity.toFixed(3)}</output>
              </label>
            </fieldset>
          </div>
        </details>
        <div className="seg graph-zoom" role="group" aria-label={t("graph.zoom", "Graph zoom")}>
          <button type="button" className="icobtn" aria-label={t("graph.zoomOut", "Zoom out")} onClick={() => zoom(1.25)}><Icon name="minus" /></button>
          <button type="button" aria-label={t("graph.fit", "Fit graph")} onClick={() => setCamera(DEFAULT_CAMERA)}>{t("graph.fitLabel", "Fit")}</button>
          <button type="button" className="icobtn" aria-label={t("graph.zoomIn", "Zoom in")} onClick={() => zoom(0.8)}><Icon name="plus" /></button>
        </div>
        <div className="graph-status">
          {graph && <p className="base-count">
            {graph.total > graph.nodes.length
              ? t("graph.countShown", "{count} of {total} notes", { count: graph.nodes.length, total: graph.total })
              : graph.nodes.length === 1 ? t("graph.oneNote", "1 note") : t("graph.count", "{count} notes", { count: graph.nodes.length })}
          </p>}
          <span className="graph-fps" aria-label={t("graph.fps", "Frames per second")}>{fps ? `${fps} fps` : ""}</span>
        </div>
      </header>
      {error && <p className="notice" role="alert">{error}</p>}
      {engineFailed && <p className="notice graph-engine-failed" role="alert">
        {t("graph.engineFailed", "The graph layout could not load.")}{" "}
        <button type="button" className="secondary" onClick={() => { setEngineFailed(false); setEngineTry((count) => count + 1); }}>
          {t("graph.retry", "Try again")}
        </button>
      </p>}
      {showSimilar && similarError && <p className="instruction" role="status">{t("graph.similarError", "Similar notes could not be loaded: {error}", { error: similarError })}</p>}
      {!graph && !error && <p className="instruction" role="status">{t("graph.loading", "Loading graph…")}</p>}
      {graph && graph.nodes.length <= 1 && graph.edges.length === 0 && (
        <p className="instruction">
          {scope === "local" ? t("graph.noLinksLocal", "This note has no links yet. Link another note with [[its name]].")
            : t("graph.noLinksVault", "No links between notes yet.")}
        </p>
      )}
      {graph && graph.nodes.length > 0 && (
        <div className="graph-stage" ref={stageRef}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            if (event.target instanceof Element && event.target.closest(".graph-node, .graph-filters-panel, .graph-options")) return;
            panRef.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, camera };
            pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const pointers = pointersRef.current;
            if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointers.size === 2) {
              const [a, b] = [...pointers.values()];
              const distance = Math.hypot(a.x - b.x, a.y - b.y);
              if (!pinchRef.current) pinchRef.current = { distance, camera: cameraRef.current };
              const start = pinchRef.current;
              setCamera(clampCamera({ ...start.camera, size: start.camera.size * start.distance / Math.max(1, distance) }));
              return;
            }
            const pan = panRef.current;
            if (pan?.pointer === event.pointerId) {
              const rect = event.currentTarget.getBoundingClientRect();
              const scale = Math.min(rect.width, rect.height) / pan.camera.size;
              setCamera({ ...pan.camera,
                x: pan.camera.x - (event.clientX - pan.x) / scale,
                y: pan.camera.y - (event.clientY - pan.y) / scale });
              return;
            }
            if (dragRef.current?.pointer === event.pointerId) return;
            const point = toWorld(event);
            let nearest: number | null = null;
            let best = 26;
            simRef.current?.nodes.forEach((node, index) => {
              const distance = Math.hypot(node.x - point.x, node.y - point.y);
              if (distance < best) { best = distance; nearest = index; }
            });
            if (nearest !== hoverRef.current) setHover(nearest);
          }}
          onPointerUp={(event) => {
            pointersRef.current.delete(event.pointerId);
            if (pointersRef.current.size < 2) pinchRef.current = null;
            panRef.current = null;
          }}
          onPointerCancel={(event) => { pointersRef.current.delete(event.pointerId); panRef.current = null; }}
          onPointerLeave={() => { if (!dragRef.current) setHover(null); }}
          onWheel={(event) => zoom(event.deltaY > 0 ? 1.1 : 0.9)}>
          <canvas className="graph-canvas" ref={canvasRef} aria-hidden="true" />
          <svg className="graph graph-hits" ref={svgRef}
            viewBox={`${camera.x} ${camera.y} ${camera.size} ${camera.size}`}
            role="group" aria-label={t("graph.description", "Graph of {notes} notes and {links} links",
              { notes: graph.nodes.length, links: graph.edges.length })}>
            <defs>
              <marker id={arrow} viewBox="0 0 10 10" refX="10" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                <path d="M0 0L10 5L0 10z" className="graph-arrow" />
              </marker>
            </defs>
            {graph.nodes.map((node, index) => {
              const isCurrent = node.id === current;
              const dim = hover !== null && hover !== index && !neighbours.has(index);
              const classes = ["graph-node", node.ghost ? "ghost" : "", isCurrent ? "current" : "", dim ? "dim" : ""]
                .filter(Boolean).join(" ");
              return <circle key={node.id} ref={(element) => { hitsRef.current[index] = element; }}
                className={classes} data-id={node.id} r={Math.max(19, radius(node.degree))}
                role={node.ghost ? undefined : "button"} tabIndex={node.ghost ? undefined : 0}
                aria-label={node.ghost ? t("graph.ghostName", "{name}, not created yet", { name: node.name })
                  : t("graph.openNode", "Open {name}", { name: node.name })}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  dragRef.current = { pointer: event.pointerId, index, moved: false };
                  draggedRef.current = false;
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={(event) => {
                  const drag = dragRef.current;
                  if (drag?.pointer !== event.pointerId) return;
                  const point = toWorld(event);
                  if (Math.abs(point.x - Number(event.currentTarget.getAttribute("cx"))) > 3
                    || Math.abs(point.y - Number(event.currentTarget.getAttribute("cy"))) > 3) drag.moved = true;
                  simRef.current?.pin(index, point.x, point.y);
                }}
                onPointerUp={(event) => {
                  if (dragRef.current?.pointer !== event.pointerId) return;
                  draggedRef.current = dragRef.current.moved;
                  simRef.current?.release(index);
                  dragRef.current = null;
                }}
                onPointerCancel={() => { simRef.current?.release(index); dragRef.current = null; }}
                onFocus={() => setHover(index)}
                onBlur={() => setHover(null)}
                onClick={() => {
                  if (node.ghost || draggedRef.current) { draggedRef.current = false; return; }
                  onOpen(node.id);
                }}
                onKeyDown={(event) => {
                  if (node.ghost) return;
                  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(node.id); }
                }}>
                <title>{node.ghost ? t("graph.ghostName", "{name}, not created yet", { name: node.name }) : node.id}</title>
              </circle>;
            })}
          </svg>
        </div>
      )}
    </section>
  );
}
