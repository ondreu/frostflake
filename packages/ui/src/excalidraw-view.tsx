import { useMemo } from "react";
import { drawingBounds, parseDrawing, type Drawing, type DrawingElement, type Point } from "./excalidraw";

// An Excalidraw scene, drawn read-only as plain SVG with clean lines (the
// static preview, for embeds). In dark mode a light drawing is inverted, as
// Excalidraw does. What is not drawn is named.

const FONTS: Record<number, string> = {
  1: "'Virgil', 'Segoe Print', 'Comic Sans MS', cursive",
  2: "inherit",
  3: "ui-monospace, 'Cascadia Code', monospace",
};

function dash(element: DrawingElement) {
  if (element.strokeStyle === "dashed") return `${element.strokeWidth * 4} ${element.strokeWidth * 3}`;
  if (element.strokeStyle === "dotted") return `${element.strokeWidth * 0.5} ${element.strokeWidth * 3}`;
  return undefined;
}

/** An arrowhead at `tip`, pointing away from `from`. */
function head(kind: string, tip: Point, from: Point, width: number, color: string, key: string) {
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const size = 12 + width * 2.5;
  const at = (turn: number, length = size): Point =>
    [tip[0] - Math.cos(angle + turn) * length, tip[1] - Math.sin(angle + turn) * length];
  switch (kind) {
    case "triangle": case "triangle_outline": {
      const [a, b] = [at(0.45), at(-0.45)];
      return <polygon key={key} points={`${tip.join(",")} ${a.join(",")} ${b.join(",")}`}
        fill={kind === "triangle" ? color : "none"} stroke={color} strokeWidth={width} strokeLinejoin="round" />;
    }
    case "bar": {
      const [a, b] = [at(Math.PI / 2, size / 2), at(-Math.PI / 2, size / 2)];
      return <path key={key} d={`M${a.join(" ")}L${b.join(" ")}`} stroke={color} strokeWidth={width} transform={`translate(${Math.cos(angle) * size / 2} ${Math.sin(angle) * size / 2})`} />;
    }
    case "dot": case "circle": case "circle_outline": case "diamond": case "diamond_outline":
      return <circle key={key} cx={tip[0] - Math.cos(angle) * size / 3} cy={tip[1] - Math.sin(angle) * size / 3} r={size / 3}
        fill={kind.endsWith("outline") ? "none" : color} stroke={color} strokeWidth={width} />;
    default: {
      const [a, b] = [at(0.45), at(-0.45)];
      return <path key={key} d={`M${a.join(" ")}L${tip.join(" ")}L${b.join(" ")}`} fill="none" stroke={color}
        strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />;
    }
  }
}

function shape(element: DrawingElement) {
  const { x, y, width: w, height: h } = element;
  const common = {
    stroke: element.stroke, fill: element.fill === "transparent" ? "none" : element.fill,
    strokeWidth: element.strokeWidth, strokeDasharray: dash(element), strokeLinecap: "round" as const,
  };
  switch (element.type) {
    case "rectangle": {
      const radius = element.rounded ? Math.min(32, Math.min(w, h) * 0.25) : 0;
      return <rect x={x} y={y} width={w} height={h} rx={radius} {...common} />;
    }
    case "ellipse": return <ellipse cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} {...common} />;
    case "diamond":
      return <polygon points={`${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`} {...common} strokeLinejoin="round" />;
    case "frame":
      return (
        <g>
          <rect x={x} y={y} width={w} height={h} rx={6} fill="none" stroke="#999" strokeWidth={1.5} />
          <text x={x} y={y - 8} className="drawing-frame-label">{element.label}</text>
        </g>
      );
    case "line": case "arrow": case "freedraw": {
      const points = element.points.map(([px, py]): Point => [x + px, y + py]);
      const closed = element.type === "line" && points.length > 2
        && Math.hypot(points[0][0] - points[points.length - 1][0], points[0][1] - points[points.length - 1][1]) < 1;
      const d = `M${points.map((point) => point.join(" ")).join("L")}${closed ? "Z" : ""}`;
      const last = points.length - 1;
      return (
        <g>
          <path d={d} {...common} fill={closed ? common.fill : "none"} strokeLinejoin="round"
            strokeWidth={element.type === "freedraw" ? element.strokeWidth * 1.5 : element.strokeWidth} />
          {element.endArrow && head(element.endArrow, points[last], points[last - 1], element.strokeWidth, element.stroke, "end")}
          {element.startArrow && head(element.startArrow, points[0], points[1], element.strokeWidth, element.stroke, "start")}
        </g>
      );
    }
    case "text": {
      const lineHeight = element.fontSize * 1.25;
      const anchor = element.align === "center" ? "middle" : element.align === "right" ? "end" : "start";
      const left = element.align === "center" ? x + w / 2 : element.align === "right" ? x + w : x;
      const lines = element.text.split("\n");
      return (
        <text x={left} y={y} fill={element.stroke} fontSize={element.fontSize} textAnchor={anchor}
          fontFamily={FONTS[element.font] ?? "inherit"} style={{ whiteSpace: "pre" }}>
          {lines.map((line, index) => (
            <tspan key={index} x={left} y={y + element.fontSize * 0.95 + index * lineHeight}>{line || " "}</tspan>
          ))}
        </text>
      );
    }
  }
}

/** Whether a CSS color is light (an unknown color counts as light). */
function light(background: string | undefined) {
  const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(background ?? "#ffffff")?.[1];
  if (!hex) return true;
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 140;
}

/** What a screen reader says of a drawing's picture. */
export function drawingLabel(elements: DrawingElement[]): string {
  const texts = elements.flatMap((element) => element.type === "text" ? [element.text] : []);
  return `Drawing of ${elements.length} elements${texts.length ? `: ${texts.join(", ").slice(0, 300)}` : ""}`;
}

/** A drawing's static SVG from its scene JSON text (the shared core unpacks the file). */
export function DrawingView({ scene, simplified = false }: { scene: string; /** Say what is left out: nothing better is coming. */ simplified?: boolean }) {
  const parsed = useMemo((): { drawing: Drawing } | { error: string } => {
    try { return { drawing: parseDrawing(scene) }; } catch (error) { return { error: (error as Error).message }; }
  }, [scene]);
  if ("error" in parsed) return <p className="notice" role="alert">{parsed.error}</p>;
  const { elements, background, problems } = parsed.drawing;
  const box = drawingBounds(elements);
  const pad = 24;
  return (
    <section className="drawing-view" aria-label="Drawing">
      {simplified && problems.length > 0 && <p className="notice">Shown simplified: {problems.join(" ")}</p>}
      {!box && <p className="instruction">This drawing is empty.</p>}
      {box && (
        <div className={light(background) ? "drawing-frame light" : "drawing-frame"}
          style={background && background !== "transparent" ? { background } : undefined}>
          <svg className="drawing" viewBox={`${box.x - pad} ${box.y - pad} ${box.width + 2 * pad} ${box.height + 2 * pad}`}
            width={box.width + 2 * pad} role="img"
            aria-label={drawingLabel(elements)}>
            {elements.map((element) => {
              const cx = element.x + element.width / 2, cy = element.y + element.height / 2;
              return (
                <g key={element.id} data-id={element.id} opacity={element.opacity < 1 ? element.opacity : undefined}
                  transform={element.angle ? `rotate(${(element.angle * 180) / Math.PI} ${cx} ${cy})` : undefined}>
                  {shape(element)}
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </section>
  );
}
