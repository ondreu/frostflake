import { KnownObjects } from "./file-icon";
import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, type GraphData, type NoteHost, type SimilarPair } from "./host";
import { filterGraph, folderOf, withoutNodes, type FilterState } from "./graph-filters";
import { useTemplates } from "./templates";
import type { Simulation } from "./graph-force";
import type { FarSimulation } from "./graph-far";
import {
  DEFAULT_LOOK, LARGE, LOOK_RANGE, RESTED, colorSlots, slotToken, typeSlots, fitCamera, forcesOf, groupOf, keepPlace, noteAt, reachOf, readLook, withoutLinks, zoomAt,
  type Camera, type GraphColor, type GraphLook, type GraphNames, type GraphShape, type GraphSimilar, type LookSlider,
} from "./graph-look";
import { answerAfter, createMotion, type Motion } from "./graph-motion";
import { Icon } from "./icons";
import { stillness } from "./motion";
import { useDarkMode, useSettings } from "./settings";
import { t } from "./i18n";
import "./graph.css";
import { shownPath, titleOf } from "./note-names.ts";
import { useNames } from "./use-note-names.ts";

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
/** How fast the picture glides to where it is sent, in milliseconds. */
const GLIDE = 90;
type Point = { x: number; y: number };

export function GraphView({ host, current: open, beside = null, refresh, onOpen, onSummary }: {
  host: NoteHost;
  /** The open note, the centre of the local graph. */
  current: string | null;
  /** The note open in the side panel, marked in the graph. */
  beside?: string | null;
  refresh: number;
  onOpen: (path: string) => void;
  onSummary?: (summary: { notes: number; links: number; similar: number }) => void;
}) {
  // A canvas, a table or a picture has no place among the notes: the whole vault then.
  const current = open && /\.md$/i.test(open) ? open : null;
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
  /** The note right under the pointer; its links light up once the pointer rests there. */
  const overRef = useRef<number | null>(null);
  const answerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hoverRef = useRef<number | null>(null);
  hoverRef.current = hover;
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
  const { types } = useContext(KnownObjects);
  const colorsRef = useRef<{ by: GraphColor; known: Map<string, number> }>({ by: look.color, known: new Map() });
  const dragRef = useRef<{ pointer: number; index: number; x: number; y: number; moved: boolean } | null>(null);
  const draggedRef = useRef(false);
  const panRef = useRef<{ pointer: number; x: number; y: number; camera: Camera; last: Point & { at: number }; speed: Point } | null>(null);
  /** Whether the last press was a finger's. */
  const touchRef = useRef(false);
  /** The note the last tap showed. */
  const tappedRef = useRef<number | null>(null);
  /** Where the last press on the empty stage began, to tell a tap from a pan. */
  const pannedRef = useRef<{ x: number; y: number; moved: boolean } | null>(null);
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
    tappedRef.current = null;
    host.graph(centre, depth).then(
      (next) => { if (live) { setGraph(next); setError(""); } },
      (problem) => { if (live) { setGraph(null); setError(errorMessage(problem)); } },
    );
    return () => { live = false; };
  }, [host, centre, depth, refresh]);

  useEffect(() => {
    if (!host.similarPairs || !look.similar) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setSimilarError("");
    const reading = async () => {
      const model = await host.searchModel?.status().catch(() => null);
      return model?.state === "opening" || (model?.state === "ready" && (!model.read || model.read.done < model.read.total));
    };
    const ask = async (again: boolean) => {
      const early = await reading();
      // While the model reads, words alone decide; once it has read all notes, what they mean does.
      if (active && !(again && early)) {
        // Among the most similar notes many are linked: to show the others, more are asked for.
        const result = await host.similarPairs!(look.unlinked ? 20 : 4, look.unlinked ? 2000 : 150);
        if (active) setPairs(result);
      }
      if (active && early) timer = setTimeout(() => void ask(true).catch(failed), 1_500);
    };
    const failed = (problem: unknown) => {
      if (!active) return;
      setPairs([]);
      setSimilarError(errorMessage(problem));
    };
    void ask(false).catch(failed);
    return () => { active = false; clearTimeout(timer); };
  }, [host, refresh, look.similar, look.unlinked]);

  const filters = useMemo<FilterState>(() => ({
    tags: tagFilter, folders: folderFilter, orphans: !look.lonely, attachments: !look.attachments, ghosts: look.ghosts,
  }), [tagFilter, folderFilter, look.lonely, look.attachments, look.ghosts]);
  const templates = useTemplates(host);
  const names = useNames();
  const graph = useMemo(() => {
    if (!loaded) return null;
    // A template is a form for notes, not one of them; its own neighbourhood still shows it.
    const forms = new Set((templates?.templates ?? []).map(({ path }) => path).filter((path) => path !== centre));
    const shown = filterGraph(forms.size ? withoutNodes(loaded, forms) : loaded, filters);
    return { ...shown, nodes: shown.nodes.map((node) => ({ ...node, name: titleOf(node.id) ?? node.name })) };
  }, [loaded, filters, templates, centre, names]);
  const tags = useMemo(() => [...new Set(loaded?.nodes.flatMap((node) => node.tags) ?? [])].sort(), [loaded]);
  const folders = useMemo(() =>
    [...new Set(loaded?.nodes.map((node) => folderOf(node.id)).filter(Boolean) ?? [])].sort(), [loaded]);
  const similar = useMemo(() => {
    if (!graph || !look.similar) return [];
    const byName = new Map(graph.nodes.map((node, index) => [node.id, index]));
    const found = pairs.flatMap((pair) => {
      const source = byName.get(pair.a);
      const target = byName.get(pair.b);
      const value = edgeOpacity(pair.score);
      return source === undefined || target === undefined || value === 0 ? []
        : [{ source, target, opacity: value, score: pair.score }];
    });
    // Best first, so these are the closest.
    return look.unlinked ? withoutLinks(found, graph.edges).slice(0, 150) : found;
  }, [graph, pairs, look.similar, look.unlinked]);
  /** The links that are drawn. */
  const links = useMemo(() => graph && look.links ? graph.edges : [], [graph, look.links]);
  const groups = useMemo(() => graph?.nodes.map((node) => groupOf(node, look.color)) ?? [], [graph, look.color]);
  const slots = useMemo(() => {
    if (colorsRef.current.by !== look.color) colorsRef.current = { by: look.color, known: new Map() };
    return colorSlots(groups, colorsRef.current.known, look.color === "folder" ? typeSlots(types) : undefined);
  }, [groups, look.color, types]);
  /** Which notes stand together: those of one color group. */
  const together = useMemo(() => {
    if (!look.areas || look.color === "none") return null;
    const order = new Map([...slots.keys()].map((name, index) => [name, index]));
    return groups.map((group) => group === null ? -1 : order.get(group) ?? -1);
  }, [groups, slots, look.areas, look.color]);
  const shownGroup = picked !== null && slots.has(picked) ? picked : null;

  const near = (note: number) => {
    const found = new Set<number>();
    for (const { source, target } of [...links, ...similar]) {
      if (source === note) found.add(target);
      if (target === note) found.add(source);
    }
    return found;
  };
  const neighbours = useMemo(() => hover === null || !graph ? new Set<number>() : near(hover), [graph, links, similar, hover]);
  /** What is lit: the note pointed at with its neighbours, else the picked group, else the links of the note in the side panel. */
  const lights = useMemo(() => {
    if (!graph) return { lit: null, one: null, dims: false };
    if (hover !== null) return { lit: new Set([hover, ...neighbours]), one: hover, dims: look.dim };
    if (shownGroup !== null) return { lit: new Set(groups.flatMap((group, index) => group === shownGroup ? [index] : [])), one: null, dims: true };
    const shown = beside === null ? -1 : graph.nodes.findIndex((node) => node.id === beside);
    return shown < 0 ? { lit: null, one: null, dims: false } : { lit: new Set([shown, ...near(shown)]), one: shown, dims: false };
  }, [graph, links, similar, hover, neighbours, shownGroup, groups, beside, look.dim]);

  // What the animation reads; a new value is drawn on the next frame.
  const viewRef = useRef({ look, links, similar, groups, slots, beside, lights, together });
  viewRef.current = { look, links, similar, groups, slots, beside, lights, together };
  useEffect(() => { dirtyRef.current = true; }, [look, lights, links, similar, slots, beside, settings, dark]);

  useEffect(() => {
    if (graph) onSummary?.({ notes: graph.nodes.length, links: links.length, similar: similar.length });
  }, [graph, links.length, similar.length, onSummary]);

  const { shape, repulsion, linkLength, linkStrength, gravity } = look;
  useEffect(() => {
    const sim = simRef.current;
    if (!sim) return;
    sim.setOptions({ ...forcesOf(viewRef.current.look, sim.nodes.length > LARGE), groups: viewRef.current.together });
    sim.reheat(0.8);
  }, [together, shape, repulsion, linkLength, linkStrength, gravity]);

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
    Promise.all([large ? import("./graph-far") : import("./graph-force"), import("./graph-draw"), import("./graph-areas")])
      .then(([engine, { drawGraph }, { areaKeeper }]) => {
      if (cancelled) return;
      const places = placesRef.current;
      const kept = graph.nodes.filter((node) => places.has(node.id)).length;
      const specs = graph.nodes.map((node) => ({ id: node.id, degree: node.degree }));
      const links = graph.edges.map((edge) => ({ source: edge.source, target: edge.target }));
      const options = { seed: 42, start: places, ...forcesOf(viewRef.current.look, large), groups: viewRef.current.together };
      const areasOf = areaKeeper(links, graph.nodes.map((node) => node.ghost));
      let motion: Motion | null = null;
      let moved: { links: unknown; similar: unknown } = { links: null, similar: null };
      let steppedAt = 0;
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
          const step = still || !drawnAt ? 1 : 1 - Math.exp(-Math.min(64, now - drawnAt) / GLIDE);
          const near = Math.max(Math.abs(goal.x - from.x), Math.abs(goal.y - from.y), Math.abs(goal.size - from.size)) < goal.size / 4000;
          cameraRef.current = near ? goal : { x: from.x + (goal.x - from.x) * step, y: from.y + (goal.y - from.y) * step,
            size: from.size + (goal.size - from.size) * step };
          settling = !near && step < 1;
          if (near || step === 1) goalRef.current = null;
        } else settling = false;
        const view = viewRef.current;
        if (!motion || moved.links !== view.links || moved.similar !== view.similar) {
          const before = motion;
          motion = createMotion(graph.nodes.length, view.links, view.similar);
          if (before) { motion.focus = before.focus; motion.lit.set(before.lit); motion.over.set(before.over); motion.names.set(before.names); motion.wanted.set(before.wanted); }
          moved = { links: view.links, similar: view.similar };
        }
        // Lighting up and stepping back is a slow fade, with reduced motion as well: nothing flashes.
        const passed = Math.min(50, now - steppedAt);
        steppedAt = now;
        const lighting = motion.busy || dirtyRef.current || moving || settling || resized ? motion.step(passed, { ...view.lights, over: overRef.current }) : false;
        // At rest nothing is drawn: a large graph costs a phone its battery.
        // A new theme fades in, so it is followed for a moment.
        const fading = now < fadesUntil.current && now - drawnAt > 100;
        if (!moving && !resized && !settling && !lighting && !dirtyRef.current && !fading && ratio === devicePixelRatio) return;
        ratio = devicePixelRatio;
        dirtyRef.current = false;
        drawnAt = now;
        const camera = cameraRef.current;
        const found = view.together && view.look.shape === "free" ? areasOf(sim.nodes, view.groups, view.slots, moving) : null;
        const areas = found === "unfinished" ? null : found;
        if (found === "unfinished" || areas?.gliding) dirtyRef.current = true;
        drawGraph(canvas, {
          graph: { nodes: graph.nodes, edges: view.links }, at: sim.nodes, similar: view.similar, look: view.look, camera, current, beside: view.beside,
          slots: view.groups.map((group) => group === null ? -1 : view.slots.get(group) ?? -1),
          lit: view.lights.lit, active: view.lights.one, over: overRef.current, motion,
          areas,
          width: rect.width, height: rect.height,
        });
        svg.setAttribute("viewBox", `${camera.x} ${camera.y} ${camera.size} ${camera.size}`);
        const px = camera.size / Math.min(rect.width, rect.height);
        const finger = matchMedia("(pointer: coarse)").matches;
        sim.nodes.forEach((node, index) => {
          const place = places.get(node.id);
          if (place) { place.x = node.x; place.y = node.y; } else places.set(node.id, { x: node.x, y: node.y });
          const hit = hitsRef.current[index];
          if (!hit) return;
          hit.setAttribute("cx", String(node.x));
          hit.setAttribute("cy", String(node.y));
          hit.setAttribute("r", String(reachOf(node.degree, view.look, px, large, finger)));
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

  function noteUnder(event: { clientX: number; clientY: number }, finger = touchRef.current): number | null {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || !simRef.current) return null;
    return noteAt(simRef.current.nodes, toWorld(event), look, cameraRef.current.size / Math.min(rect.width, rect.height), finger);
  }
  /** The note under the pointer has its ring at once; its links wait until the pointer rests, so crossing the graph changes nothing. */
  function point(index: number | null) {
    if (index === overRef.current) return;
    overRef.current = index;
    dirtyRef.current = true;
    if (stageRef.current) stageRef.current.style.cursor = index === null ? "" : "pointer";
    clearTimeout(answerRef.current);
    answerRef.current = setTimeout(() => setHover(index), answerAfter(index, hoverRef.current));
  }
  useEffect(() => () => clearTimeout(answerRef.current), []);
  /** A click or a tap on a note. A finger cannot hover: its first tap shows the note and its links, the next one opens it. */
  function press(index: number) {
    const first = touchRef.current && tappedRef.current !== index;
    tappedRef.current = index;
    clearTimeout(answerRef.current);
    setHover(index);
    if (!first && graph && !graph.nodes[index].ghost) onOpen(graph.nodes[index].id);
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
      // The picture glides to where the wheel sends it; turns add up on the way.
      followRef.current = false;
      goalRef.current = zoomAt(goalRef.current ?? cameraRef.current, Math.exp(Math.max(-120, Math.min(120, pixels)) * (event.ctrlKey ? 0.01 : 0.0022)), toWorld(event));
      dirtyRef.current = true;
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
  const check = (key: "areas" | "dim" | "ghosts" | "links" | "similar" | "unlinked" | "lonely" | "attachments" | "arrows", label: string, disabled = false) =>
    <label className="check"><input type="checkbox" checked={look[key] && !disabled && (key !== "unlinked" || look.similar)} disabled={disabled}
      onChange={(event) => { const on = event.currentTarget.checked;
        change({ [key]: on, ...(key === "unlinked" && on ? { similar: true } : {}) }); setHover(null); tappedRef.current = null; }} />{label}</label>;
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
    <section className="graph-view glacier-graph" aria-label={t("graph.title", "Flake")}>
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
          onPointerDownCapture={(event) => { touchRef.current = event.pointerType === "touch"; }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            if (event.target instanceof Element && event.target.closest(".graph-node, .graph-legend")) return;
            pannedRef.current = { x: event.clientX, y: event.clientY, moved: false };
            // A press stops the picture where it is.
            if (goalRef.current) moveCamera(cameraRef.current);
            panRef.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, camera: cameraRef.current,
              last: { x: event.clientX, y: event.clientY, at: event.timeStamp }, speed: { x: 0, y: 0 } };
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
              const time = Math.max(1, event.timeStamp - pan.last.at);
              pan.speed = { x: pan.speed.x * 0.6 + (event.clientX - pan.last.x) / time * 0.4, y: pan.speed.y * 0.6 + (event.clientY - pan.last.y) / time * 0.4 };
              pan.last = { x: event.clientX, y: event.clientY, at: event.timeStamp };
              moveCamera({ ...pan.camera,
                x: pan.camera.x - (event.clientX - pan.x) / scale,
                y: pan.camera.y - (event.clientY - pan.y) / scale });
              return;
            }
            if (dragRef.current?.pointer === event.pointerId) return;
            if (event.pointerType === "touch") return;
            const under = event.target instanceof Element && event.target.closest(".graph-legend") ? null : noteUnder(event, false);
            point(under);
          }}
          onPointerUp={(event) => {
            pointersRef.current.delete(event.pointerId);
            const pan = panRef.current;
            const pressed = pannedRef.current;
            if (pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) >= 4) pressed.moved = true;
            // Let go while moving, the picture runs out softly.
            if (pan?.pointer === event.pointerId && !pinchRef.current && !stillness() && event.timeStamp - pan.last.at < 60 && Math.hypot(pan.speed.x, pan.speed.y) > 0.1) {
              const unit = cameraRef.current.size / Math.min(event.currentTarget.clientWidth, event.currentTarget.clientHeight);
              goalRef.current = { ...cameraRef.current, x: cameraRef.current.x - pan.speed.x * GLIDE * unit, y: cameraRef.current.y - pan.speed.y * GLIDE * unit };
            }
            pinchRef.current = null;
            panRef.current = null;
          }}
          onPointerCancel={(event) => { pointersRef.current.delete(event.pointerId); pinchRef.current = null; panRef.current = null; }}
          onPointerLeave={(event) => { if (!dragRef.current && event.pointerType !== "touch") point(null); }}
          onClick={(event) => {
            // In a large graph a note may have no element of its own to press.
            if (event.target !== svgRef.current && event.target !== event.currentTarget) return;
            const pan = pannedRef.current;
            if (pan?.moved) return;
            // The browser moves the click of a finger to something near it, so where the finger was counts.
            const index = noteUnder(pan ? { clientX: pan.x, clientY: pan.y } : event);
            if (index !== null) press(index);
            else { tappedRef.current = null; setHover(null); }
          }}>
          {arranging && !engineFailed && <p className="instruction graph-arranging" role="status">{t("graph.arranging", "Arranging {count} notes…", { count: graph.nodes.length })}</p>}
          <canvas className="graph-canvas" ref={canvasRef} aria-hidden="true" />
          <svg className="graph graph-hits" ref={svgRef}
            role="group" aria-label={t("graph.description", "Graph of {notes} notes and {links} links",
              { notes: graph.nodes.length, links: links.length })}>
            {shownStops.map((index) => {
              const node = graph.nodes[index];
              const dim = hover !== null && hover !== index && !neighbours.has(index);
              const classes = ["graph-node", node.ghost ? "ghost" : "", node.id === current ? "current" : "", node.id === beside ? "beside" : "", dim ? "dim" : ""]
                .filter(Boolean).join(" ");
              return <circle key={node.id} ref={(element) => { hitsRef.current[index] = element; }}
                className={classes} data-id={node.id} data-note-path={node.ghost ? undefined : node.id}
                role={node.ghost ? undefined : "button"} tabIndex={node.ghost ? undefined : 0}
                aria-label={node.ghost ? t("graph.ghostName", "{name}, not created yet", { name: node.name })
                  : node.id === beside ? t("graph.besideNode", "{name}, open in the side panel", { name: node.name })
                    : t("graph.openNode", "Open {name}", { name: node.name })}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.stopPropagation();
                  // Where circles overlap the topmost has the press; the note is the one nearest to it.
                  const held = noteUnder(event) ?? index;
                  dragRef.current = { pointer: event.pointerId, index: held, x: event.clientX, y: event.clientY, moved: false };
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
                  simRef.current?.pin(drag.index, point.x, point.y);
                }}
                onPointerUp={(event) => {
                  const drag = dragRef.current;
                  if (drag?.pointer !== event.pointerId) return;
                  draggedRef.current = drag.moved;
                  if (drag.moved) letGo(drag.index);
                  dragRef.current = null;
                }}
                onPointerCancel={() => { if (dragRef.current?.moved) letGo(dragRef.current.index); dragRef.current = null; }}
                onFocus={(event) => { if (event.currentTarget.matches(":focus-visible")) setHover(index); }}
                onBlur={() => {
                  // Only its own mark: a press on another note moves the focus before the click arrives there.
                  setHover((shown) => shown === index ? null : shown);
                  if (tappedRef.current === index) tappedRef.current = null;
                }}
                onClick={(event) => {
                  if (draggedRef.current) { draggedRef.current = false; return; }
                  press(event.detail === 0 ? index : noteUnder(event) ?? index);
                }}
                onKeyDown={(event) => {
                  if (node.ghost) return;
                  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onOpen(node.id); }
                }}>
                <title>{node.ghost ? t("graph.ghostName", "{name}, not created yet", { name: node.name }) : shownPath(node.id)}</title>
              </circle>;
            })}
          </svg>
          {legend.length > 0 && <div className="graph-legend" ref={legendRef} role="group" aria-label={t("graph.legend", "Color groups")}>
            {legend.map(([name, slot]) => <button key={name} type="button" className="ghost" aria-pressed={shownGroup === name}
              onClick={() => setPicked(shownGroup === name ? null : name)}>
              <i style={{ background: `var(${slotToken(slot)})` }} aria-hidden="true" />{name}</button>)}
            {others && <span><i aria-hidden="true" />{t("graph.otherNotes", "Other notes")}</span>}
          </div>}
        </div>
      )}
      {customizing && <div className="graph-panel" id="graph-panel" role="region" aria-label={t("graph.customizeTitle", "Customize Flake")}
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setCustomizing(false); } }}>
        <header><h3>{t("graph.customizeTitle", "Customize Flake")}</h3>
          <button type="button" className="icobtn" aria-label={t("graph.closeCustomize", "Close")} onClick={() => setCustomizing(false)}><Icon name="x" /></button>
        </header>
        <fieldset><legend>{t("graph.look", "Look")}</legend>
          {choice<GraphColor>(t("graph.colorBy", "Color by"), look.color, [["folder", t("graph.byFolder", "Folder")],
            ["tag", t("graph.byTag", "Tag")], ["none", t("graph.byNothing", "None")]], (color) => { change({ color }); setPicked(null); })}
          {choice<GraphNames>(t("graph.names", "Names"), look.names, [["auto", t("graph.namesAuto", "Zoomed in")],
            ["all", t("graph.namesAll", "All")], ["hover", t("graph.namesHover", "On hover")]], (names) => change({ names }))}
          {slider("noteSize", t("graph.noteSize", "Note size"))}
          {slider("linkWidth", t("graph.linkWidth", "Link width"))}
          {check("areas", t("graph.areas", "Areas of color groups"), look.color === "none")}
          {check("dim", t("graph.dim", "Dim other notes when pointing"))}
          {check("arrows", t("graph.arrows", "Arrows on links"))}
        </fieldset>
        <fieldset><legend>{t("graph.show", "Show")}</legend>
          {check("links", t("graph.links", "Links between notes"))}
          {check("similar", host.similarPairs ? t("graph.similar", "Similar notes")
            : t("graph.similarUnavailable", "Similar notes unavailable on this host"), !host.similarPairs)}
          {host.similarPairs && look.similar && !look.unlinked && choice(t("graph.similarWhen", "Lines to similar notes"), look.similarWhen,
            [["focus", t("graph.similarFocus", "When pointing")], ["always", t("graph.similarAlways", "Always")]] as [GraphSimilar, string][], (similarWhen) => change({ similarWhen }))}
          {check("unlinked", t("graph.unlinked", "Only similar but not linked"), !host.similarPairs)}
          {check("ghosts", t("graph.ghosts", "Notes not created yet"))}
          {check("lonely", t("graph.lonely", "Notes without links"))}
          {check("attachments", t("graph.attachments", "Attachments"))}
        </fieldset>
        <fieldset><legend>{t("graph.layout", "Layout")}</legend>
          {choice<GraphShape>(t("graph.shape", "Shape"), look.shape, [["free", t("graph.shapeFree", "Free")],
            ["flake", t("graph.shapeFlake", "Snowflake")]], (next) => { change({ shape: next }); fit(); })}
          {look.shape === "free" && <>
            {slider("repulsion", t("graph.repulsion", "Repulsion"))}
            {slider("linkLength", t("graph.linkLength", "Link length"))}
            {slider("linkStrength", t("graph.linkStrength", "Link strength"))}
            {slider("gravity", t("graph.gravity", "Pull to center"))}
          </>}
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
