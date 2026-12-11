import {
  useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent,
} from "react";
import {
  bounds, canvasColor, edgeGeometry, fit, movedWith, newCanvasId, parseCanvas, type Canvas, type CanvasNode,
} from "./canvas";
import { errorMessage, type CanvasChange, type NoteHost, type Snapshot } from "./host";
import { useSettings } from "./settings";
import { embedForUrl } from "./web-embed-url";
import { WebEmbed } from "./web-embed";

// A JSON Canvas: cards, files, links, and groups where the file places
// them, joined by its edges. Drag the background to pan, wheel or buttons
// to zoom; a file card opens the file. With writes on, a card moves by
// dragging (or arrow keys when focused), a group with every card inside
// it; a card resizes from its corner, and a text card's text edits on
// double-click or Enter. Cards and groups are added from the toolbar,
// connected with Connect, and a focused card or connection is deleted with
// Delete. The shared core plans each change list as one byte patch that
// touches only those values.
//
// A link card to a page that embeds (YouTube, X) or any other web page shows
// the page in a frame (web-embed.tsx). The frame ignores the pointer, so
// dragging, panning, and wheel zoom work over it. It becomes interactive once
// its card is selected (with writes) or, without writes, after a click on the
// card. A click on the canvas background or Escape makes it inert again.

/** The names of the color presets "1" to "6", in order. */
const PRESET_NAMES = ["Red", "Orange", "Yellow", "Green", "Cyan", "Purple"];

/** A color select: None (null) or a preset. A hex color shows as None. */
function ColorField({ color, onChange }: { color: string | undefined; onChange: (color: string | null) => void }) {
  return (
    <label className="canvas-field">
      Color
      <select aria-label="Color" value={/^[1-6]$/.test(color ?? "") ? color : ""}
        onChange={(event) => onChange(event.currentTarget.value || null)}>
        <option value="">None</option>
        {PRESET_NAMES.map((name, index) => <option key={name} value={String(index + 1)}>{name}</option>)}
      </select>
    </label>
  );
}

/**
 * A label input that saves on Enter or when it loses focus. While the user
 * types, the file's label does not replace the text (a save in flight lands
 * later), and a label is never saved twice.
 */
function LabelField({ label, onSave }: { label: string; onSave: (label: string) => void }) {
  const [text, setText] = useState(label);
  /** Typed and not saved yet. */
  const typing = useRef(false);
  /** The label last saved, or the file's label last shown. */
  const shown = useRef(label);
  useEffect(() => {
    shown.current = label;
    if (!typing.current) setText(label);
  }, [label]);
  return (
    <label className="canvas-field">
      Label
      <input aria-label="Label" value={text}
        onChange={(event) => { typing.current = true; setText(event.currentTarget.value); }}
        onBlur={() => {
          typing.current = false;
          if (text === shown.current) return;
          shown.current = text;
          onSave(text);
        }}
        onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} />
    </label>
  );
}

type View = { scale: number; x: number; y: number };
type Box = { x: number; y: number; width: number; height: number };

/** How a card is named to assistive technology and in connection labels. */
function nodeLabel(node: CanvasNode): string {
  return node.type === "text" ? node.text.split("\n")[0].replace(/^#+\s*/, "") || "Text card"
    : node.type === "file" ? fileName(node.file) : node.type === "link" ? node.url : node.label ?? "Group";
}

/** File types this app opens; other files are shown by name only. */
const OPENS = /\.(md|csv|base|canvas)$/i;

function fileName(path: string) {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

/** A text card's Markdown, lightly: headings, list items, and paragraphs. */
function CardText({ text }: { text: string }) {
  const blocks = text.split(/\r?\n\s*\r?\n/).filter((block) => block.trim() !== "");
  return (
    <>
      {blocks.map((block, index) => {
        const heading = /^(#{1,6})\s+(.*)$/.exec(block.trim());
        if (heading && !block.trim().includes("\n")) {
          return <p key={index} className={`canvas-h${Math.min(heading[1].length, 3)}`}>{heading[2]}</p>;
        }
        return <p key={index}>{block.replace(/^\s*[-*]\s+(\[[ xX]\]\s+)?/gm, "• ")}</p>;
      })}
    </>
  );
}

/** Writes one change list, planning it again on a newer version of the file. */
async function writeChanges(host: NoteHost, note: Snapshot, changes: CanvasChange[]): Promise<Snapshot> {
  let latest = note;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const patch = await host.planCanvasChanges(latest.source, changes);
    if (!patch) return latest;
    try {
      return await host.editNote({ path: latest.path, revision: latest.revision, patches: [patch] });
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
      latest = await host.readNote(latest.path);
    }
  }
  throw { kind: "failed", code: "conflict", message: "The canvas keeps changing; try again." };
}

export function CanvasView({ host, note, canWrite, onNote, onStatus, onOpen }: {
  host: NoteHost;
  note: Snapshot;
  canWrite: boolean;
  onNote: (note: Snapshot) => void;
  onStatus: (status: string) => void;
  onOpen: (path: string) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const pan = useRef<{ x: number; y: number; view: View } | null>(null);
  /**
   * A card being dragged or resized: where the pointer and the card started,
   * and, for a move, every card it takes along with where each started.
   */
  const grab = useRef<{
    id: string; resize: boolean; x: number; y: number; box: Box; moved: boolean; last?: Box;
    along: { id: string; box: Box }[];
  } | null>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  /** Positions and sizes shown before the file has them. */
  const [drafts, setDrafts] = useState<Record<string, Box>>({});
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  /** Connect mode: the card a new connection starts from. */
  const [connecting, setConnecting] = useState<string | null>(null);
  /** The focused card or connection, for the toolbar's Delete and Connect. */
  const [selected, setSelected] = useState<{ kind: "node" | "edge"; id: string } | null>(null);
  /** The link card whose web embed was clicked, so it takes pointer input. */
  const [activeLink, setActiveLink] = useState<string | null>(null);
  const { settings } = useSettings();
  const latest = useRef(note);
  latest.current = note;
  const queue = useRef<Promise<void>>(Promise.resolve());

  const parsed = useMemo((): { canvas: Canvas } | { error: string } => {
    try { return { canvas: parseCanvas(note.source) }; } catch (error) { return { error: (error as Error).message }; }
  }, [note.source]);
  const canvas = "canvas" in parsed ? parsed.canvas : null;
  const nodes = useMemo(
    () => (canvas?.nodes ?? []).map((node) => (drafts[node.id] ? { ...node, ...drafts[node.id] } : node)),
    [canvas, drafts]);
  const box = useMemo(() => bounds(nodes), [nodes]);
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  /** The nodes as the file has them, without drafts. */
  const saved = useMemo(() => new Map((canvas?.nodes ?? []).map((node) => [node.id, node])), [canvas]);
  const boxOf = (node: CanvasNode): Box => ({ x: node.x, y: node.y, width: node.width, height: node.height });

  const fitView = () => {
    const element = frame.current;
    if (element) setView(fit(bounds(nodes), element.clientWidth, element.clientHeight));
  };
  // Fit when the canvas opens and when the frame first gets its size; not
  // after each edit, so the view stays where the user put it.
  const fitted = useRef(false);
  useLayoutEffect(() => {
    if (!fitted.current && nodes.length) { fitted.current = true; fitView(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes.length]);
  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let first = true;
    const observer = new ResizeObserver(() => { if (first) { first = false; fitView(); } });
    observer.observe(element);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Saves one change list after any earlier one; the drafts of `drafted`
   * go once it is saved (or refused).
   */
  function save(changes: CanvasChange[], drafted: string[] = []) {
    onStatus("Saving…");
    queue.current = queue.current.then(async () => {
      try {
        const written = await writeChanges(host, latest.current, changes);
        latest.current = written;
        onNote(written);
        onStatus("Saved.");
      } catch (error) {
        onStatus(errorMessage(error));
      } finally {
        if (drafted.length) {
          setDrafts((current) => Object.fromEntries(Object.entries(current).filter(([id]) => !drafted.includes(id))));
        }
      }
    });
  }

  /** Every id in the file, so new ones never collide. */
  const takenIds = () => new Set([...(canvas?.nodes ?? []).map((node) => node.id), ...(canvas?.edges ?? []).map((edge) => edge.id)]);

  /** The middle of what the frame shows, in canvas coordinates. */
  const viewCenter = () => {
    const element = frame.current;
    return {
      x: ((element?.clientWidth ?? 0) / 2 - view.x) / view.scale,
      y: ((element?.clientHeight ?? 0) / 2 - view.y) / view.scale,
    };
  };

  function addCard() {
    const id = newCanvasId(takenIds());
    const center = viewCenter();
    save([{ op: "add", node: { id, type: "text", text: "", x: Math.round(center.x - 125), y: Math.round(center.y - 30), width: 250, height: 60 } }]);
    setEditing({ id, text: "" });
  }

  function addGroup() {
    const id = newCanvasId(takenIds());
    const center = viewCenter();
    save([{ op: "add", node: { id, type: "group", label: "Group", x: Math.round(center.x - 200), y: Math.round(center.y - 150), width: 400, height: 300 } }]);
  }

  function remove(target: { kind: "node" | "edge"; id: string }) {
    setSelected(null);
    setConnecting(null);
    save([target.kind === "node" ? { op: "remove", id: target.id } : { op: "disconnect", id: target.id }]);
    frame.current?.focus();
  }

  function connect(from: string, to: string) {
    setConnecting(null);
    if (from === to) return;
    save([{ op: "connect", edge: { id: newCanvasId(takenIds()), fromNode: from, toNode: to } }]);
  }

  /** Shows a move of `id` by (`dx`, `dy`) on it and everything it takes along. */
  function draftMove(along: { id: string; box: Box }[], dx: number, dy: number) {
    setDrafts((current) => {
      const next = { ...current };
      for (const item of along) next[item.id] = { ...item.box, x: item.box.x + dx, y: item.box.y + dy };
      return next;
    });
  }

  /** What a move of `id` takes along, with where each starts (the file's positions). */
  const alongWith = (id: string) => [...movedWith(canvas?.nodes ?? [], [id])]
    .map((item) => saved.get(item))
    .filter((node): node is CanvasNode => !!node)
    .map((node) => ({ id: node.id, box: boxOf(node) }));

  const zoom = (factor: number, at?: { x: number; y: number }) => {
    const element = frame.current;
    const point = at ?? { x: (element?.clientWidth ?? 0) / 2, y: (element?.clientHeight ?? 0) / 2 };
    setView((current) => {
      const scale = Math.min(4, Math.max(0.05, current.scale * factor));
      const ratio = scale / current.scale;
      return { scale, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio };
    });
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    zoom(Math.exp(-event.deltaY * 0.0015), { x: event.clientX - rect.left, y: event.clientY - rect.top });
  };
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("a, button, textarea")) return;
    const card = target.closest<HTMLElement>(".canvas-node");
    const node = card && byId.get(card.dataset.id ?? "");
    if (!card) setActiveLink(null);
    if (connecting && node && event.button === 0) {
      connect(connecting, node.id);
      return;
    }
    const edge = (event.target as Element).closest?.(".canvas-edge");
    if (edge instanceof SVGElement && edge.dataset.id) {
      edge.focus();
      return;
    }
    if (canWrite && node && event.button === 0) {
      const resize = !!target.closest(".canvas-resize");
      grab.current = {
        id: node.id, resize, x: event.clientX, y: event.clientY, moved: false, box: boxOf(node),
        along: resize ? [] : alongWith(node.id),
      };
    } else {
      pan.current = { x: event.clientX, y: event.clientY, view };
    }
    // The pointer is captured only once a drag starts, so clicks and
    // double-clicks still reach the card under it.
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const held = grab.current;
    if (held) {
      const dx = (event.clientX - held.x) / view.scale;
      const dy = (event.clientY - held.y) / view.scale;
      if (!held.moved && Math.hypot(event.clientX - held.x, event.clientY - held.y) < 3) return;
      if (!held.moved) event.currentTarget.setPointerCapture(event.pointerId);
      held.moved = true;
      if (held.resize) {
        const next = { ...held.box, width: Math.max(40, Math.round(held.box.width + dx)), height: Math.max(30, Math.round(held.box.height + dy)) };
        held.last = next;
        setDrafts((current) => ({ ...current, [held.id]: next }));
      } else {
        const next = { ...held.box, x: Math.round(held.box.x + dx), y: Math.round(held.box.y + dy) };
        held.last = next;
        draftMove(held.along, next.x - held.box.x, next.y - held.box.y);
      }
      return;
    }
    const start = pan.current;
    if (start && !event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.setPointerCapture(event.pointerId);
    if (start) setView({ ...start.view, x: start.view.x + event.clientX - start.x, y: start.view.y + event.clientY - start.y });
  };
  const onPointerUp = () => {
    const held = grab.current;
    grab.current = null;
    pan.current = null;
    const draft = held?.moved ? held.last : undefined;
    if (!held || !draft) return;
    if (held.resize) {
      save([{ op: "edit", id: held.id, width: draft.width, height: draft.height }], [held.id]);
    } else {
      save([{ op: "move", ids: [held.id], dx: draft.x - held.box.x, dy: draft.y - held.box.y }],
        held.along.map((item) => item.id));
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest("textarea")) return;
    const card = (event.target as HTMLElement).closest<HTMLElement>(".canvas-node");
    const node = card && byId.get(card.dataset.id ?? "");
    const edge = (event.target as Element).closest(".canvas-edge");
    const edgeId = edge instanceof SVGElement ? edge.dataset.id : undefined;
    if (event.key === "Escape" && activeLink) setActiveLink(null);
    if (event.key === "Escape" && connecting) {
      setConnecting(null);
      event.preventDefault();
      return;
    }
    if (canWrite && (event.key === "Delete" || event.key === "Backspace") && (node || edgeId)) {
      event.preventDefault();
      remove(node ? { kind: "node", id: node.id } : { kind: "edge", id: edgeId! });
      return;
    }
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    };
    if (canWrite && node && arrows[event.key]) {
      // A focused card moves; the move is saved when the key is let go.
      const step = event.shiftKey ? 50 : 10;
      const [dx, dy] = arrows[event.key];
      const start = saved.get(node.id);
      if (start) {
        // The offset so far, from the file's position, grows by one step.
        draftMove(alongWith(node.id), node.x - start.x + dx * step, node.y - start.y + dy * step);
      }
    } else if (canWrite && node?.type === "text" && event.key === "Enter") {
      setEditing({ id: node.id, text: node.text });
    } else if (arrows[event.key]) {
      const [dx, dy] = arrows[event.key];
      setView((current) => ({ ...current, x: current.x - dx * 60, y: current.y - dy * 60 }));
    } else if (event.key === "+" || event.key === "=") zoom(1.25);
    else if (event.key === "-") zoom(0.8);
    else if (event.key === "0") fitView();
    else return;
    event.preventDefault();
  };
  const onKeyUp = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!canWrite || !event.key.startsWith("Arrow")) return;
    const card = (event.target as HTMLElement).closest<HTMLElement>(".canvas-node");
    const id = card?.dataset.id;
    const draft = id ? drafts[id] : undefined;
    const start = id ? saved.get(id) : undefined;
    if (!id || !draft || !start) return;
    save([{ op: "move", ids: [id], dx: draft.x - start.x, dy: draft.y - start.y }], alongWith(id).map((item) => item.id));
  };

  if ("error" in parsed) return <p className="notice" role="alert">{parsed.error}</p>;
  const { edges, problems } = parsed.canvas;
  const selectedNode = selected?.kind === "node" ? byId.get(selected.id) : undefined;
  const selectedEdge = selected?.kind === "edge" ? edges.find((edge) => edge.id === selected.id) : undefined;

  const finishText = (commit: boolean) => {
    const current = editing;
    setEditing(null);
    if (!current || !commit) return;
    const node = byId.get(current.id);
    if (node?.type === "text" && node.text !== current.text) save([{ op: "edit", id: current.id, text: current.text }]);
    frame.current?.querySelector<HTMLElement>(`.canvas-node[data-id="${CSS.escape(current.id)}"]`)?.focus();
  };

  const card = (node: CanvasNode) => {
    const color = canvasColor(node.color);
    const style = {
      left: node.x, top: node.y, width: node.width, height: node.height,
      ...(color ? { "--card": color } : {}),
    } as CSSProperties;
    const className = `canvas-node ${node.type}${color ? " colored" : ""}${drafts[node.id] ? " moving" : ""}` +
      `${connecting === node.id ? " connecting" : ""}`;
    const label = nodeLabel(node);
    const common = {
      className, style, "data-id": node.id,
      ...(canWrite ? {
        tabIndex: 0, "aria-label": `${node.type === "group" ? "Group" : "Card"}: ${label}`,
        onFocus: () => setSelected({ kind: "node", id: node.id }),
      } : {}),
    };
    const handle = canWrite && <span className="canvas-resize" aria-hidden="true" />;
    switch (node.type) {
      case "group":
        return (
          <div key={node.id} {...common}>
            {node.label && <span className="canvas-group-label">{node.label}</span>}
            {handle}
          </div>
        );
      case "text":
        return (
          <div key={node.id} {...common} onDoubleClick={canWrite ? () => setEditing({ id: node.id, text: node.text }) : undefined}>
            {editing?.id === node.id ? (
              <textarea className="canvas-text-editor" aria-label="Card text" autoFocus value={editing.text}
                onChange={(event) => setEditing({ id: node.id, text: event.currentTarget.value })}
                onBlur={() => finishText(true)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") { event.preventDefault(); finishText(false); }
                  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); finishText(true); }
                }} />
            ) : <CardText text={node.text} />}
            {handle}
          </div>
        );
      case "link": {
        const embed = embedForUrl(node.url, location.origin);
        if (!embed) {
          return (
            <div key={node.id} {...common}>
              <a href={node.url} target="_blank" rel="noopener noreferrer">{node.url}</a>
              {handle}
            </div>
          );
        }
        const interactive = (selected?.kind === "node" && selected.id === node.id) || activeLink === node.id;
        return (
          <div key={node.id} {...common} onClick={() => setActiveLink(node.id)}>
            <WebEmbed embed={embed} load={settings.loadRemote} openUrl={(url) => void host.openUrl(url)}
              interactive={interactive} className="canvas-web" />
            {handle}
          </div>
        );
      }
      case "file": {
        const opens = OPENS.test(node.file);
        return (
          <div key={node.id} {...common}>
            {opens ? (
              <button type="button" className="canvas-file" onClick={() => onOpen(node.file + (node.subpath ?? ""))} title={node.file}>
                {fileName(node.file)}{node.subpath ?? ""}
              </button>
            ) : (
              <span className="canvas-file" title={node.file}>{fileName(node.file)}</span>
            )}
            {handle}
          </div>
        );
      }
    }
  };

  return (
    <section className="canvas-view" aria-label="Canvas">
      <header className="base-head">
        <p className="base-count">
          {nodes.length === 1 ? "1 card" : `${nodes.length} cards`}, {edges.length === 1 ? "1 connection" : `${edges.length} connections`}
        </p>
        {canWrite && !connecting && (
          <p className="canvas-hint">Drag a card to move it (a group takes its cards along), its corner to resize; double-click text to edit; Delete removes the focused card or connection.</p>
        )}
        {connecting && <p className="canvas-hint" role="status">Choose the card to connect to, or press Escape.</p>}
        <span className="grow" />
        {canWrite && (
          <div className="seg" role="group" aria-label="Edit canvas">
            <button type="button" onClick={addCard}>Add card</button>
            <button type="button" onClick={addGroup}>Add group</button>
            <button type="button" disabled={selected?.kind !== "node" || !byId.has(selected.id)}
              aria-pressed={!!connecting}
              onClick={() => setConnecting(connecting ? null : selected?.kind === "node" ? selected.id : null)}>
              Connect
            </button>
            {selectedNode && (
              <ColorField color={selectedNode.color}
                onChange={(color) => save([{ op: "edit", id: selectedNode.id, color }])} />
            )}
            {selectedEdge && (
              <>
                <ColorField color={selectedEdge.color}
                  onChange={(color) => save([{ op: "edit_edge", id: selectedEdge.id, color }])} />
                <LabelField key={selectedEdge.id} label={selectedEdge.label ?? ""}
                  onSave={(label) => save([{ op: "edit_edge", id: selectedEdge.id, label: label === "" ? null : label }])} />
              </>
            )}
            <button type="button" disabled={!selected} onClick={() => selected && remove(selected)}>Delete</button>
          </div>
        )}
        <div className="seg" role="group" aria-label="Zoom">
          <button type="button" onClick={() => zoom(0.8)} aria-label="Zoom out">−</button>
          <button type="button" onClick={fitView}>Fit</button>
          <button type="button" onClick={() => zoom(1.25)} aria-label="Zoom in">+</button>
        </div>
      </header>
      {problems.length > 0 && problems.length <= 3 && (
        <p className="notice">Some parts are not shown as in the file: {problems.join(" ")}</p>
      )}
      {problems.length > 3 && (
        <details className="notice">
          <summary>{problems.length} parts are not shown as in the file.</summary>
          <ul>{problems.map((problem, index) => <li key={index}>{problem}</li>)}</ul>
        </details>
      )}
      {nodes.length === 0 && <p className="instruction">This canvas is empty.</p>}
      <div ref={frame} className="canvas-frame" tabIndex={0} role="application"
        aria-label="Canvas, arrow keys to move, plus and minus to zoom, 0 to fit"
        onWheel={onWheel} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={onPointerUp} onPointerCancel={() => { grab.current = null; pan.current = null; }}
        onKeyDown={onKeyDown} onKeyUp={onKeyUp}>
        <div className="canvas-plane" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}>
          {nodes.filter((node) => node.type === "group").map(card)}
          {box && (
            <svg className="canvas-edges" style={{ left: box.x - 400, top: box.y - 400 }}
              width={box.width + 800} height={box.height + 800}
              viewBox={`${box.x - 400} ${box.y - 400} ${box.width + 800} ${box.height + 800}`}>
              <defs>
                <marker id="canvas-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M0 0L10 5L0 10z" fill="currentColor" />
                </marker>
              </defs>
              {edges.map((edge) => {
                const [from, to] = [byId.get(edge.fromNode)!, byId.get(edge.toNode)!];
                const { path, middle } = edgeGeometry(from, to, edge.fromSide, edge.toSide);
                const color = canvasColor(edge.color);
                return (
                  <g key={edge.id} className="canvas-edge" data-id={edge.id} style={color ? { color } : undefined}
                    {...(canWrite ? {
                      tabIndex: 0, role: "img",
                      "aria-label": `Connection: ${nodeLabel(from)} to ${nodeLabel(to)}${edge.label ? ` (${edge.label})` : ""}`,
                      onFocus: () => setSelected({ kind: "edge", id: edge.id }),
                    } : {})}>
                    <path d={path} markerEnd={edge.toArrow ? "url(#canvas-arrow)" : undefined}
                      markerStart={edge.fromArrow ? "url(#canvas-arrow)" : undefined} />
                    {edge.label && (
                      <text x={middle.x} y={middle.y} textAnchor="middle" dominantBaseline="middle">{edge.label}</text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
          {nodes.filter((node) => node.type !== "group").map(card)}
        </div>
      </div>
    </section>
  );
}
