import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, type GraphData, type NoteHost, type SimilarPair } from "./host";
import { filterGraph, folderOf, type FilterState } from "./graph-filters";
import type { Simulation } from "./graph-force";
import type { FarSimulation } from "./graph-far";
import {
  DEFAULT_LOOK, LARGE, LOOK_RANGE, RESTED, colorSlots, fitCamera, forcesOf, groupOf, keepPlace, readLook, zoomAt,
  type Camera, type GraphColor, type GraphLook, type GraphNames, type LookSlider,
} from "./graph-look";
import { Icon } from "./icons";
import { stillness } from "./motion";
import { useDarkMode, useSettings } from "./settings";
import { t } from "./i18n";
import "./graph.css";

// The note graph: canvas draws the moving notes, a transparent SVG holds the
// focusable hit targets. The force engine and the drawing are lazy chunks, so
// neither the initial bundle nor pkm_web.wasm grows.

const LOOK_KEY = "pkm-graph";
const savedLook = () => {
  try { return readLook(localStorage.getItem(LOOK_KEY)); } catch { return DEFAULT_LOOK; }
};
const edgeOpacity = (score: number) => score <= 0.3 ? 0 : Math.min(0.7, score - 0.3);
/** In a large graph only the best linked notes are stops for the keyboard; the pointer finds every one. */
const STOPS = 200;
type Point = { x: number; y: number };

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
  const [look, setLook] = useState<GraphLook>(savedLook);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [folderFilter, setFolderFilter] = useState<string[]>([]);
  /** The color group picked in the legend; the others go faint. */
  const [picked, setPicked] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  /** The layout module failed to load (a dropped connection, or a deploy replaced it); a retry loads it again. */
  const [engineFailed, setEngineFailed] = useState(false);
  const [engineTry, setEngineTry] = useState(0);
  /** A large graph has no first picture yet. */
  const [arranging, setArranging] = useState(false);
  const [similarError, setSimilarError] = useState("");
  const [error, setError] = useState("");

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const simRef = useRef<Simulation | null>(null);
  const hitsRef = useRef<(SVGCircleElement | null)[]>([]);
  // The camera moves on every frame, so it stays out of React's state.
  const cameraRef = useRef<Camera>({ x: -500, y: -500, size: 1000 });
  /** Every note is kept in view until the person zooms, pans or moves a note. */
  const followRef = useRef(true);
  const legendRef = useRef<HTMLDivElement | null>(null);
  const dirtyRef = useRef(true);
  const fadesUntil = useRef(0);
  // The canvas takes its colours from the page, which says nothing when they change.
  useEffect(() => {
    const changed = () => { fadesUntil.current = performance.now() + 1500; };
    changed();
    const seen = new MutationObserver(changed);
    seen.observe(document.documentElement, { attributes: true });
    seen.observe(document.body, { attributes: true });
    seen.observe(document.head, { childList: true, subtree: true, characterData: true });
    const scheme = matchMedia("(prefers-color-scheme: dark)");
    scheme.addEventListener("change", changed);
    document.fonts?.addEventListener("loadingdone", changed);
    return () => {
      seen.disconnect();
      scheme.removeEventListener("change", changed);
      document.fonts?.removeEventListener("loadingdone", changed);
    };
  }, []);
  const { settings } = useSettings();
  const dark = useDarkMode();
  /** Where a button sends the camera; the picture glides there. */
  const goalRef = useRef<Camera | null>(null);
  const placesRef = useRef(new Map<string, Point>());
  const colorsRef = useRef<{ by: GraphColor; known: Map<string, number> }>({ by: look.color, known: new Map() });
  const dragRef = useRef<{ pointer: number; index: number; x: number; y: number; moved: boolean } | null>(null);
  const draggedRef = useRef(false);
  const panRef = useRef<{ pointer: number; x: number; y: number; camera: Camera } | null>(null);
  /** Where the last press on the empty stage began, to tell a tap from a pan. */
  const pannedRef = useRef<Point | null>(null);
  const pointersRef = useRef(new Map<number, Point>());
  const pinchRef = useRef<{ distance: number; at: Point; camera: Camera } | null>(null);
  const centre = scope === "local" ? current : null;

  function change(next: Partial<GraphLook>) {
    const value = { ...look, ...next };
    setLook(value);
    try { localStorage.setItem(LOOK_KEY, JSON.stringify(value)); } catch { /* Private mode: kept until the app closes. */ }
  }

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
    if (!host.similarPairs || !look.similar) return;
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
  }, [host, refresh, look.similar]);

  const filters = useMemo<FilterState>(() => ({
    tags: tagFilter, folders: folderFilter, orphans: !look.lonely, attachments: !look.attachments, ghosts: look.ghosts,
  }), [tagFilter, folderFilter, look.lonely, look.attachments, look.ghosts]);
  const graph = useMemo(() => loaded ? filterGraph(loaded, filters) : null, [loaded, filters]);
  const tags = useMemo(() => [...new Set(loaded?.nodes.flatMap((node) => node.tags) ?? [])].sort(), [loaded]);
  const folders = useMemo(() =>
    [...new Set(loaded?.nodes.map((node) => folderOf(node.id)).filter(Boolean) ?? [])].sort(), [loaded]);
  const similar = useMemo(() => {
    if (!graph || !look.similar) return [];
    const byName = new Map(graph.nodes.map((node, index) => [node.id, index]));
    return pairs.flatMap((pair) => {
      const source = byName.get(pair.a);
      const target = byName.get(pair.b);
      const value = edgeOpacity(pair.score);
      return source === undefined || target === undefined || value === 0 ? []
        : [{ source, target, opacity: value }];
    });
  }, [graph, pairs, look.similar]);
  const groups = useMemo(() => graph?.nodes.map((node) => groupOf(node, look.color)) ?? [], [graph, look.color]);
  const slots = useMemo(() => {
    if (colorsRef.current.by !== look.color) colorsRef.current = { by: look.color, known: new Map() };
    return colorSlots(groups, colorsRef.current.known);
  }, [groups, look.color]);
  const shownGroup = picked !== null && slots.has(picked) ? picked : null;

  const neighbours = useMemo(() => {
    const near = new Set<number>();
    if (hover === null || !graph) return near;
    for (const { source, target } of graph.edges) {
      if (source === hover) near.add(target);
      if (target === hover) near.add(source);
    }
    return near;
  }, [graph, hover]);

  // What the animation reads; a new value is drawn on the next frame.
  const viewRef = useRef({ look, hover, neighbours, similar, groups, slots, shownGroup });
  viewRef.current = { look, hover, neighbours, similar, groups, slots, shownGroup };
  useEffect(() => { dirtyRef.current = true; }, [look, hover, similar, slots, shownGroup, settings, dark]);

  useEffect(() => {
    if (graph) onSummary?.({ notes: graph.nodes.length, links: graph.edges.length, similar: similar.length });
  }, [graph, similar.length, onSummary]);

  const { repulsion, linkLength, linkStrength, gravity } = look;
  useEffect(() => {
    simRef.current?.setOptions(forcesOf(viewRef.current.look));
    simRef.current?.reheat(0.8);
  }, [repulsion, linkLength, linkStrength, gravity]);

  // The engine is rebuilt only when the visible notes or the centre change.
  // Sliders use setOptions; dragging uses pin/release.
  useEffect(() => {
    if (!graph) return;
    let cancelled = false;
    let frame = 0;
    let drawnAt = 0;
    let ratio = devicePixelRatio;
    let seen: DOMRect | null = null;
    let settling = false;
    simRef.current = null;
    const large = graph.nodes.length > LARGE;
    let far: FarSimulation | null = null;
    let ready = !large;
    setArranging(large);
    Promise.all([large ? import("./graph-far") : import("./graph-force"), import("./graph-draw")]).then(([engine, { drawGraph, noteRadius }]) => {
      if (cancelled) return;
      const places = placesRef.current;
      const kept = graph.nodes.filter((node) => places.has(node.id)).length;
      const specs = graph.nodes.map((node) => ({ id: node.id, degree: node.degree }));
      const links = graph.edges.map((edge) => ({ source: edge.source, target: edge.target }));
      const options = { seed: 42, start: places, ...forcesOf(viewRef.current.look) };
      let sim: Simulation;
      if ("farSimulation" in engine) {
        sim = far = engine.farSimulation(specs, links, options, () => {
          ready = true;
          if (!cancelled) setArranging(false);
        }, () => { if (!cancelled) setEngineFailed(true); });
      } else {
        sim = engine.createSimulation(specs, links, options);
        if (kept > graph.nodes.length / 2) sim.alpha = 0.35;
      }
      simRef.current = sim;
      // The first picture is already roughly in shape instead of a cloud.
      const work = (budget: number) => {
        if (far) { sim.tick(1); return; }
        const until = performance.now() + budget;
        do sim.tick(1); while (sim.alpha > RESTED && performance.now() < until);
      };
      work(60);
      const loop = (now: number) => {
        if (cancelled) return;
        frame = requestAnimationFrame(loop);
        const canvas = canvasRef.current;
        const svg = svgRef.current;
        const rect = stageRef.current?.getBoundingClientRect();
        if (!ready) return;
        // Behind another tab nothing moves and nothing is drawn.
        if (!canvas || !svg || !rect?.width || !rect.height) return;
        const still = stillness();
        const moving = sim.alpha > RESTED && !(still && dragRef.current);
        if (moving) work(still ? 24 : 0);
        // With reduced motion only the finished layout is shown.
        if (still && sim.alpha > RESTED && !dragRef.current) return;
        const resized = !seen || rect.width !== seen.width || rect.height !== seen.height;
        // A panel beside it opened or closed: every note stays where it was on
        // the screen, and the picture then glides to fit the new room.
        if (seen && resized) cameraRef.current = keepPlace(cameraRef.current, seen, rect);
        seen = rect;
        if (goalRef.current || (followRef.current && (moving || resized || settling || dirtyRef.current))) {
          const goal = goalRef.current ?? fitCamera(sim.nodes, rect.width, rect.height, legendRef.current?.offsetHeight);
          const from = cameraRef.current;
          const step = still || !drawnAt ? 1 : 1 - Math.exp(-Math.min(64, now - drawnAt) / 90);
          const near = Math.max(Math.abs(goal.x - from.x), Math.abs(goal.y - from.y), Math.abs(goal.size - from.size)) < goal.size / 4000;
          cameraRef.current = near ? goal : { x: from.x + (goal.x - from.x) * step, y: from.y + (goal.y - from.y) * step,
            size: from.size + (goal.size - from.size) * step };
          settling = !near && step < 1;
          if (near || step === 1) goalRef.current = null;
        } else settling = false;
        // At rest nothing is drawn: a large graph costs a phone its battery.
        // A new theme fades in, so it is followed for a moment.
        const fading = now < fadesUntil.current && now - drawnAt > 100;
        if (!moving && !resized && !settling && !dirtyRef.current && !fading && ratio === devicePixelRatio) return;
        ratio = devicePixelRatio;
        dirtyRef.current = false;
        drawnAt = now;
        const camera = cameraRef.current;
        const view = viewRef.current;
        drawGraph(canvas, {
          graph, at: sim.nodes, similar: view.similar, look: view.look, camera, current,
          slots: view.groups.map((group) => group === null ? -1 : view.slots.get(group) ?? -1),
          active: view.hover, near: view.neighbours,
          faint: (index) => view.shownGroup !== null && view.groups[index] !== view.shownGroup,
          width: rect.width, height: rect.height,
        });
        svg.setAttribute("viewBox", `${camera.x} ${camera.y} ${camera.size} ${camera.size}`);
        const reach = (matchMedia("(pointer: coarse)").matches ? 18 : 12) * camera.size / Math.min(rect.width, rect.height);
        sim.nodes.forEach((node, index) => {
          const place = places.get(node.id);
          if (place) { place.x = node.x; place.y = node.y; } else places.set(node.id, { x: node.x, y: node.y });
          const hit = hitsRef.current[index];
          if (!hit) return;
          hit.setAttribute("cx", String(node.x));
          hit.setAttribute("cy", String(node.y));
          hit.setAttribute("r", String(Math.max(reach, noteRadius(node.degree, view.look))));
          hit.setAttribute("data-x", String(Math.round(node.x)));
          hit.setAttribute("data-y", String(Math.round(node.y)));
        });
      };
      frame = requestAnimationFrame(loop);
    }, () => {
      // An unhandled rejection here left a blank graph and an uncaught page error.
      if (!cancelled) setEngineFailed(true);
    });
    return () => { cancelled = true; cancelAnimationFrame(frame); far?.stop(); simRef.current = null; };
  }, [graph, current, engineTry]);

  /** The notes with an element of their own to focus, drag and click. */
  const stops = useMemo(() => {
    const all = graph?.nodes.map((_, index) => index) ?? [];
    if (!graph || all.length <= LARGE) return all;
    return all.sort((a, b) => graph.nodes[b].degree - graph.nodes[a].degree || a - b)
      .filter((index, at) => at < STOPS || graph.nodes[index].id === current);
  }, [graph, current]);
  const shownStops = hover === null || stops.length === graph?.nodes.length || stops.includes(hover) ? stops : [...stops, hover];

  function nearestTo(event: { clientX: number; clientY: number }, reach: number): number | null {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const point = toWorld(event);
    let nearest: number | null = null;
    let best = reach * cameraRef.current.size / Math.min(rect.width, rect.height);
    simRef.current?.nodes.forEach((node, index) => {
      const distance = Math.hypot(node.x - point.x, node.y - point.y);
      if (distance < best) { best = distance; nearest = index; }
    });
    return nearest;
  }
  function toWorld(event: { clientX: number; clientY: number }, view = cameraRef.current) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    const scale = Math.min(rect.width, rect.height) / view.size;
    return { x: view.x + view.size / 2 + (event.clientX - rect.left - rect.width / 2) / scale,
      y: view.y + view.size / 2 + (event.clientY - rect.top - rect.height / 2) / scale };
  }
  function moveCamera(camera: Camera) {
    followRef.current = false;
    goalRef.current = null;
    cameraRef.current = camera;
    dirtyRef.current = true;
  }
  function zoom(factor: number) {
    const from = goalRef.current ?? cameraRef.current;
    followRef.current = false;
    goalRef.current = zoomAt(from, factor, { x: from.x + from.size / 2, y: from.y + from.size / 2 });
    dirtyRef.current = true;
  }
  function fit() {
    goalRef.current = null;
    followRef.current = true;
    dirtyRef.current = true;
  }
  function letGo(index: number) {
    simRef.current?.release(index);
    // With reduced motion a note stays where it was put, and nothing else moves.
    if (stillness() && simRef.current) simRef.current.alpha = RESTED;
    dirtyRef.current = true;
  }
  /** Another set of notes: a new picture, seen as a whole. */
  function restart() {
    placesRef.current.clear();
    goalRef.current = null;
    followRef.current = true;
  }

  // React listens to the wheel passively, and the page would scroll as well.
  const hasStage = !!graph && graph.nodes.length > 0;
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 32 : 1);
      moveCamera(zoomAt(cameraRef.current, Math.exp(Math.max(-120, Math.min(120, pixels)) * (event.ctrlKey ? 0.01 : 0.0018)), toWorld(event)));
    };
    stage.addEventListener("wheel", wheel, { passive: false });
    return () => stage.removeEventListener("wheel", wheel);
  }, [hasStage]);

  const flip = (list: string[], item: string) => list.includes(item) ? list.filter((other) => other !== item) : [...list, item];
  const slider = (key: LookSlider, label: string) => <label className="graph-slider">{label}
    <input type="range" aria-label={label} min={LOOK_RANGE[key][0]} max={LOOK_RANGE[key][1]} step={10} value={look[key]}
      aria-valuetext={`${look[key]} %`} onChange={(event) => change({ [key]: Number(event.currentTarget.value) })} />
    <output>{look[key]} %</output>
  </label>;
  const check = (key: "ghosts" | "similar" | "lonely" | "attachments" | "arrows", label: string, disabled = false) =>
    <label className="check"><input type="checkbox" checked={look[key] && !disabled} disabled={disabled}
      onChange={(event) => { change({ [key]: event.currentTarget.checked }); setHover(null); }} />{label}</label>;
  function choice<T extends string>(label: string, value: T, options: [T, string][], pick: (value: T) => void) {
    return <div className="graph-choice"><span>{label}</span><div className="seg" role="group" aria-label={label}>
      {options.map(([id, name]) => <button key={id} type="button" aria-pressed={value === id} onClick={() => pick(id)}>{name}</button>)}
    </div></div>;
  }
  const filtered = tagFilter.length + folderFilter.length;
  const changed = JSON.stringify(look) !== JSON.stringify(DEFAULT_LOOK) || filtered > 0;
  const legend = [...slots].filter(([, slot]) => slot >= 0);
  const others = [...slots].some(([, slot]) => slot < 0) || groups.some((group, index) => group === null && !graph?.nodes[index].ghost);

  return (
    <section className="graph-view glacier-graph" aria-label={t("graph.title", "Graph")}>
      <header className="graph-tools">
        <div className="seg" role="group" aria-label={t("graph.scope", "Graph scope")}>
          <button type="button" aria-pressed={scope === "local"} disabled={!current}
            onClick={() => { setScope("local"); restart(); }}>{t("graph.local", "This note")}</button>
          <button type="button" aria-pressed={scope === "vault"} onClick={() => { setScope("vault"); restart(); }}>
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
        <div className="seg graph-zoom" role="group" aria-label={t("graph.zoom", "Graph zoom")}>
          <button type="button" className="icobtn" aria-label={t("graph.zoomOut", "Zoom out")} onClick={() => zoom(1.25)}><Icon name="minus" /></button>
          <button type="button" aria-label={t("graph.fit", "Fit graph")} onClick={fit}>{t("graph.fitLabel", "Fit")}</button>
          <button type="button" className="icobtn" aria-label={t("graph.zoomIn", "Zoom in")} onClick={() => zoom(0.8)}><Icon name="plus" /></button>
        </div>
        <div className="graph-status">
          {graph && <p className="base-count">
            {graph.total > graph.nodes.length
              ? t("graph.countShown", "{count} of {total} notes", { count: graph.nodes.length, total: graph.total })
              : graph.nodes.length === 1 ? t("graph.oneNote", "1 note") : t("graph.count", "{count} notes", { count: graph.nodes.length })}
          </p>}
        </div>
        <button type="button" className="secondary graph-customize" aria-label={t("graph.customize", "Customize")} aria-expanded={customizing} aria-controls="graph-panel"
          onClick={() => setCustomizing(!customizing)}><Icon name="palette" /><span>{t("graph.customize", "Customize")}</span></button>
      </header>
      {error && <p className="notice" role="alert">{error}</p>}
      {engineFailed && <p className="notice graph-engine-failed" role="alert">
        {t("graph.engineFailed", "The graph layout could not load.")}{" "}
        <button type="button" className="secondary" onClick={() => { setEngineFailed(false); setEngineTry((count) => count + 1); }}>
          {t("graph.retry", "Try again")}
        </button>
      </p>}
      {look.similar && similarError && <p className="instruction" role="status">{t("graph.similarError", "Similar notes could not be loaded: {error}", { error: similarError })}</p>}
      {!graph && !error && <p className="instruction" role="status">{t("graph.loading", "Loading graph…")}</p>}
      {graph && graph.nodes.length <= 1 && graph.edges.length === 0 && (
        <p className="instruction">
          {scope === "local" ? t("graph.noLinksLocal", "This note has no links yet. Link another note with [[its name]].")
            : t("graph.noLinksVault", "No links between notes yet.")}
        </p>
      )}
      {(hasStage || customizing) && <div className="graph-body">
      {graph && hasStage && (
        <div className="graph-stage" ref={stageRef}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            if (event.target instanceof Element && event.target.closest(".graph-node, .graph-legend")) return;
            pannedRef.current = { x: event.clientX, y: event.clientY };
            panRef.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, camera: cameraRef.current };
            pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const pointers = pointersRef.current;
            if (pointers.has(event.pointerId)) pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            const rect = event.currentTarget.getBoundingClientRect();
            if (pointers.size === 2) {
              const [a, b] = [...pointers.values()];
              const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
              const middle = { clientX: (a.x + b.x) / 2, clientY: (a.y + b.y) / 2 };
              pinchRef.current ??= { distance, at: toWorld(middle), camera: cameraRef.current };
              const start = pinchRef.current;
              // The place between the fingers stays between them.
              const zoomed = zoomAt(start.camera, start.distance / distance, start.at);
              const now = toWorld(middle, zoomed);
              moveCamera({ ...zoomed, x: zoomed.x + start.at.x - now.x, y: zoomed.y + start.at.y - now.y });
              return;
            }
            const pan = panRef.current;
            if (pan?.pointer === event.pointerId) {
              const scale = Math.min(rect.width, rect.height) / pan.camera.size;
              if (followRef.current && Math.hypot(event.clientX - pan.x, event.clientY - pan.y) < 4) return;
              moveCamera({ ...pan.camera,
                x: pan.camera.x - (event.clientX - pan.x) / scale,
                y: pan.camera.y - (event.clientY - pan.y) / scale });
              return;
            }
            if (dragRef.current?.pointer === event.pointerId) return;
            const nearest = nearestTo(event, 22);
            if (nearest !== hover) setHover(nearest);
          }}
          onPointerUp={(event) => {
            pointersRef.current.delete(event.pointerId);
            pinchRef.current = null;
            panRef.current = null;
          }}
          onPointerCancel={(event) => { pointersRef.current.delete(event.pointerId); pinchRef.current = null; panRef.current = null; }}
          onPointerLeave={() => { if (!dragRef.current) setHover(null); }}
          onClick={(event) => {
            // A finger does not hover, so in a large graph a note may have no element to tap.
            if (stops.length === graph.nodes.length || event.target !== svgRef.current && event.target !== event.currentTarget) return;
            const pan = pannedRef.current;
            if (pan && Math.hypot(event.clientX - pan.x, event.clientY - pan.y) >= 4) return;
            const index = nearestTo(event, 18);
            if (index !== null && !graph.nodes[index].ghost) onOpen(graph.nodes[index].id);
          }}>
          {arranging && !engineFailed && <p className="instruction graph-arranging" role="status">{t("graph.arranging", "Arranging {count} notes…", { count: graph.nodes.length })}</p>}
          <canvas className="graph-canvas" ref={canvasRef} aria-hidden="true" />
          <svg className="graph graph-hits" ref={svgRef}
            role="group" aria-label={t("graph.description", "Graph of {notes} notes and {links} links",
              { notes: graph.nodes.length, links: graph.edges.length })}>
            {shownStops.map((index) => {
              const node = graph.nodes[index];
              const dim = hover !== null && hover !== index && !neighbours.has(index);
              const classes = ["graph-node", node.ghost ? "ghost" : "", node.id === current ? "current" : "", dim ? "dim" : ""]
                .filter(Boolean).join(" ");
              return <circle key={node.id} ref={(element) => { hitsRef.current[index] = element; }}
                className={classes} data-id={node.id}
                role={node.ghost ? undefined : "button"} tabIndex={node.ghost ? undefined : 0}
                aria-label={node.ghost ? t("graph.ghostName", "{name}, not created yet", { name: node.name })
                  : t("graph.openNode", "Open {name}", { name: node.name })}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  dragRef.current = { pointer: event.pointerId, index, x: event.clientX, y: event.clientY, moved: false };
                  draggedRef.current = false;
                  event.currentTarget.setPointerCapture(event.pointerId);
                }}
                onPointerMove={(event) => {
                  const drag = dragRef.current;
                  if (drag?.pointer !== event.pointerId) return;
                  if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
                  drag.moved = true;
                  followRef.current = false;
                  dirtyRef.current = true;
                  const point = toWorld(event);
                  simRef.current?.pin(index, point.x, point.y);
                }}
                onPointerUp={(event) => {
                  const drag = dragRef.current;
                  if (drag?.pointer !== event.pointerId) return;
                  draggedRef.current = drag.moved;
                  if (drag.moved) letGo(index);
                  dragRef.current = null;
                }}
                onPointerCancel={() => { if (dragRef.current?.moved) letGo(index); dragRef.current = null; }}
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
          {legend.length > 0 && <div className="graph-legend" ref={legendRef} role="group" aria-label={t("graph.legend", "Color groups")}>
            {legend.map(([name, slot]) => <button key={name} type="button" className="ghost" aria-pressed={shownGroup === name}
              onClick={() => setPicked(shownGroup === name ? null : name)}>
              <i style={{ background: `var(--graph-${slot + 1})` }} aria-hidden="true" />{name}</button>)}
            {others && <span><i aria-hidden="true" />{t("graph.otherNotes", "Other notes")}</span>}
          </div>}
        </div>
      )}
      {customizing && <div className="graph-panel" id="graph-panel" role="region" aria-label={t("graph.customizeTitle", "Customize graph")}
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setCustomizing(false); } }}>
        <header><h3>{t("graph.customizeTitle", "Customize graph")}</h3>
          <button type="button" className="icobtn" aria-label={t("graph.closeCustomize", "Close")} onClick={() => setCustomizing(false)}><Icon name="x" /></button>
        </header>
        <fieldset><legend>{t("graph.look", "Look")}</legend>
          {choice<GraphColor>(t("graph.colorBy", "Color by"), look.color, [["folder", t("graph.byFolder", "Folder")],
            ["tag", t("graph.byTag", "Tag")], ["none", t("graph.byNothing", "None")]], (color) => { change({ color }); setPicked(null); })}
          {choice<GraphNames>(t("graph.names", "Names"), look.names, [["auto", t("graph.namesAuto", "Auto")],
            ["all", t("graph.namesAll", "All")], ["hover", t("graph.namesHover", "On hover")]], (names) => change({ names }))}
          {slider("noteSize", t("graph.noteSize", "Note size"))}
          {slider("linkWidth", t("graph.linkWidth", "Link width"))}
          {check("arrows", t("graph.arrows", "Arrows on links"))}
        </fieldset>
        <fieldset><legend>{t("graph.show", "Show")}</legend>
          {check("similar", host.similarPairs ? t("graph.similar", "Similar notes")
            : t("graph.similarUnavailable", "Similar notes unavailable on this host"), !host.similarPairs)}
          {check("ghosts", t("graph.ghosts", "Notes not created yet"))}
          {check("lonely", t("graph.lonely", "Notes without links"))}
          {check("attachments", t("graph.attachments", "Attachments"))}
        </fieldset>
        <fieldset><legend>{t("graph.layout", "Layout")}</legend>
          {slider("repulsion", t("graph.repulsion", "Repulsion"))}
          {slider("linkLength", t("graph.linkLength", "Link length"))}
          {slider("linkStrength", t("graph.linkStrength", "Link strength"))}
          {slider("gravity", t("graph.gravity", "Pull to center"))}
        </fieldset>
        {!!folders.length && <details><summary>{folderFilter.length ? t("graph.onlyFoldersCount", "Only these folders ({count})", { count: folderFilter.length })
          : t("graph.onlyFolders", "Only these folders")}</summary>
          {folders.map((folder) => <label key={folder} className="check"><input type="checkbox" checked={folderFilter.includes(folder)}
            onChange={() => setFolderFilter(flip(folderFilter, folder))} />{folder}</label>)}
        </details>}
        {!!tags.length && <details><summary>{tagFilter.length ? t("graph.onlyTagsCount", "Only these tags ({count})", { count: tagFilter.length })
          : t("graph.onlyTags", "Only these tags")}</summary>
          {tags.map((tag) => <label key={tag} className="check"><input type="checkbox" checked={tagFilter.includes(tag)}
            onChange={() => setTagFilter(flip(tagFilter, tag))} />{tag}</label>)}
        </details>}
        <button type="button" className="secondary" disabled={!changed} onClick={() => {
          change(DEFAULT_LOOK); setTagFilter([]); setFolderFilter([]); setPicked(null);
        }}>{t("graph.reset", "Back to the usual look")}</button>
      </div>}
      </div>}
    </section>
  );
}
