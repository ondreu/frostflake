import {
  useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent,
} from "react";
import { bounds, canvasColor, edgeGeometry, fit, parseCanvas, type Canvas, type CanvasNode } from "./canvas";

// A JSON Canvas, drawn read-only: cards, files, links, and groups where the
// file places them, joined by its edges. Drag to pan, wheel or buttons to
// zoom; a file card opens the file.

type View = { scale: number; x: number; y: number };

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

export function CanvasView({ source, onOpen }: { source: string; onOpen: (path: string) => void }) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; view: View } | null>(null);
  const [view, setView] = useState<View>({ scale: 1, x: 0, y: 0 });
  const parsed = useMemo((): { canvas: Canvas } | { error: string } => {
    try { return { canvas: parseCanvas(source) }; } catch (error) { return { error: (error as Error).message }; }
  }, [source]);
  const canvas = "canvas" in parsed ? parsed.canvas : null;
  const box = useMemo(() => (canvas ? bounds(canvas.nodes) : null), [canvas]);
  const byId = useMemo(() => new Map((canvas?.nodes ?? []).map((node) => [node.id, node])), [canvas]);

  const fitView = () => {
    const element = frame.current;
    if (element) setView(fit(box, element.clientWidth, element.clientHeight));
  };
  useLayoutEffect(fitView, [box]);
  useEffect(() => {
    const element = frame.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    // Fit again when the frame first gets its size.
    let first = true;
    const observer = new ResizeObserver(() => { if (first) { first = false; fitView(); } });
    observer.observe(element);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box]);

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
    if ((event.target as HTMLElement).closest("a, button")) return;
    drag.current = { x: event.clientX, y: event.clientY, view };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start) return;
    setView({ ...start.view, x: start.view.x + event.clientX - start.x, y: start.view.y + event.clientY - start.y });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = 60;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step],
    };
    if (moves[event.key]) {
      const [dx, dy] = moves[event.key];
      setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }));
    } else if (event.key === "+" || event.key === "=") zoom(1.25);
    else if (event.key === "-") zoom(0.8);
    else if (event.key === "0") fitView();
    else return;
    event.preventDefault();
  };

  if ("error" in parsed) return <p className="notice" role="alert">{parsed.error}</p>;
  const { nodes, edges, problems } = parsed.canvas;

  const card = (node: CanvasNode) => {
    const color = canvasColor(node.color);
    const style = {
      left: node.x, top: node.y, width: node.width, height: node.height,
      ...(color ? { "--card": color } : {}),
    } as CSSProperties;
    const className = `canvas-node ${node.type}${color ? " colored" : ""}`;
    switch (node.type) {
      case "group":
        return (
          <div key={node.id} className={className} style={style} data-id={node.id}>
            {node.label && <span className="canvas-group-label">{node.label}</span>}
          </div>
        );
      case "text":
        return <div key={node.id} className={className} style={style} data-id={node.id}><CardText text={node.text} /></div>;
      case "link":
        return (
          <div key={node.id} className={className} style={style} data-id={node.id}>
            <a href={node.url} target="_blank" rel="noopener noreferrer">{node.url}</a>
          </div>
        );
      case "file": {
        const opens = OPENS.test(node.file);
        return (
          <div key={node.id} className={className} style={style} data-id={node.id}>
            {opens ? (
              <button type="button" className="canvas-file" onClick={() => onOpen(node.file)} title={node.file}>
                {fileName(node.file)}{node.subpath ?? ""}
              </button>
            ) : (
              <span className="canvas-file" title={node.file}>{fileName(node.file)}</span>
            )}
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
        <span className="grow" />
        <div className="seg" role="group" aria-label="Zoom">
          <button type="button" onClick={() => zoom(0.8)} aria-label="Zoom out">−</button>
          <button type="button" onClick={fitView}>Fit</button>
          <button type="button" onClick={() => zoom(1.25)} aria-label="Zoom in">+</button>
        </div>
      </header>
      {problems.length > 0 && (
        <p className="notice">Some parts are not shown: {problems.slice(0, 3).join(" ")}{problems.length > 3 ? ` And ${problems.length - 3} more.` : ""}</p>
      )}
      {nodes.length === 0 && <p className="instruction">This canvas is empty.</p>}
      <div ref={frame} className="canvas-frame" tabIndex={0} role="application"
        aria-label="Canvas, arrow keys to move, plus and minus to zoom, 0 to fit"
        onWheel={onWheel} onPointerDown={onPointerDown} onPointerMove={onPointerMove}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
        onKeyDown={onKeyDown}>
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
                  <g key={edge.id} className="canvas-edge" data-id={edge.id} style={color ? { color } : undefined}>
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
