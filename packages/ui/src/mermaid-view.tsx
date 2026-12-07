import { useMemo } from "react";
import { diagramKind, layoutFlowchart, parseFlowchart, tooLarge, type End, type Placed, type Route } from "./mermaid";

// A Mermaid flowchart drawn as plain SVG; other diagram kinds show their
// code with a note in words. Click the figure to edit its text, as any block.

function shapeOf(node: Placed) {
  const { x, y, width: w, height: h } = node;
  switch (node.shape) {
    case "round": return <rect x={x} y={y} width={w} height={h} rx={10} />;
    case "stadium": return <rect x={x} y={y} width={w} height={h} rx={h / 2} />;
    case "circle": return <circle cx={x + w / 2} cy={y + h / 2} r={w / 2} />;
    case "double-circle":
      return <g><circle cx={x + w / 2} cy={y + h / 2} r={w / 2} /><circle cx={x + w / 2} cy={y + h / 2} r={w / 2 - 5} /></g>;
    case "diamond":
      return <polygon points={`${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`} />;
    case "hexagon":
      return <polygon points={`${x + 12},${y} ${x + w - 12},${y} ${x + w},${y + h / 2} ${x + w - 12},${y + h} ${x + 12},${y + h} ${x},${y + h / 2}`} />;
    case "parallelogram":
      return <polygon points={`${x + 12},${y} ${x + w},${y} ${x + w - 12},${y + h} ${x},${y + h}`} />;
    case "parallelogram-alt":
      return <polygon points={`${x},${y} ${x + w - 12},${y} ${x + w},${y + h} ${x + 12},${y + h}`} />;
    case "trapezoid":
      return <polygon points={`${x + 12},${y} ${x + w - 12},${y} ${x + w},${y + h} ${x},${y + h}`} />;
    case "trapezoid-alt":
      return <polygon points={`${x},${y} ${x + w},${y} ${x + w - 12},${y + h} ${x + 12},${y + h}`} />;
    case "flag":
      return <polygon points={`${x},${y} ${x + w},${y} ${x + w},${y + h} ${x},${y + h} ${x + 12},${y + h / 2}`} />;
    case "cylinder":
      return (
        <g>
          <path d={`M${x},${y + 6} a${w / 2},6 0 0 0 ${w},0 a${w / 2},6 0 0 0 ${-w},0 v${h - 12} a${w / 2},6 0 0 0 ${w},0 v${-(h - 12)}`} />
        </g>
      );
    case "subroutine":
      return (
        <g>
          <rect x={x} y={y} width={w} height={h} />
          <path d={`M${x + 8},${y} v${h} M${x + w - 8},${y} v${h}`} />
        </g>
      );
    default: return <rect x={x} y={y} width={w} height={h} rx={3} />;
  }
}

function path(points: Route["points"]) {
  if (points.length <= 2) return `M ${points.map((p) => `${p.x} ${p.y}`).join(" L ")}`;
  // Through the middle points with smooth corners.
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length - 1; i += 1) {
    const [a, b, c] = [points[i - 1], points[i], points[i + 1]];
    const before = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const after = { x: (b.x + c.x) / 2, y: (b.y + c.y) / 2 };
    d += ` L ${before.x} ${before.y} Q ${b.x} ${b.y} ${after.x} ${after.y}`;
  }
  const last = points[points.length - 1];
  return `${d} L ${last.x} ${last.y}`;
}

export function MermaidDiagram({ code, id }: { code: string; id: string }) {
  const chart = useMemo(() => parseFlowchart(code), [code]);
  const large = chart ? tooLarge(chart) : null;
  const layout = useMemo(() => (chart && chart.nodes.length && !large ? layoutFlowchart(chart) : null), [chart, large]);
  if (!chart || !layout) {
    const kind = diagramKind(code);
    return (
      <figure className="u-code">
        <figcaption>mermaid</figcaption>
        {code.trim() && (
          <p className="diagram-note">
            {large ?? (chart ? "This flowchart has no nodes yet."
              : `${kind ? `“${kind}” diagrams are` : "This diagram is"} shown as text for now; flowcharts are drawn.`)}
          </p>
        )}
        <pre><code>{code}</code></pre>
      </figure>
    );
  }
  const marker = (end: End) => end === "none" ? undefined : `url(#mermaid-${end}-${id})`;
  const steps = layout.nodes.map((node) => node.label.replace(/\n/g, " ")).join(", ");
  const lines = (label: string) => label.split("\n");
  return (
    <figure className="u-diagram">
      <svg className="mermaid" viewBox={`0 0 ${layout.width} ${layout.height}`} width={layout.width}
        role="img" aria-label={chart.title ? `${chart.title}: flowchart of ${layout.nodes.length} steps: ${steps}`
          : `Flowchart of ${layout.nodes.length} steps: ${steps}`}
        aria-description={chart.description}>
        <defs>
          <marker id={`mermaid-arrow-${id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="11" markerHeight="11" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M0 0L10 5L0 10z" className="mermaid-head" />
          </marker>
          <marker id={`mermaid-circle-${id}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <circle cx="5" cy="5" r="4" className="mermaid-end" />
          </marker>
          <marker id={`mermaid-cross-${id}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="10" markerHeight="10" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
            <path d="M2 1L8 9M8 1L2 9" className="mermaid-cross" />
          </marker>
        </defs>
        {layout.groups.map((group, index) => (
          <g key={index} className="mermaid-group">
            <rect x={group.x} y={group.y} width={group.width} height={group.height} rx={8} />
            {group.label && <text x={group.x + 10} y={group.y + 16}>{group.label}</text>}
          </g>
        ))}
        {layout.edges.filter((edge) => edge.line !== "invisible").map((edge, index) => (
          <g key={index} className={`mermaid-edge ${edge.line}`}>
            <path d={path(edge.points)} markerEnd={marker(edge.end)} markerStart={marker(edge.start)} />
            {edge.label && (
              <text x={edge.labelAt.x} y={edge.labelAt.y} textAnchor="middle" dominantBaseline="middle">{edge.label}</text>
            )}
          </g>
        ))}
        {layout.nodes.map((node) => (
          <g key={node.id} className="mermaid-node" data-id={node.id}>
            {shapeOf(node)}
            <text x={node.x + node.width / 2} y={node.y + node.height / 2 - ((lines(node.label).length - 1) * 18) / 2}
              textAnchor="middle" dominantBaseline="middle">
              {lines(node.label).map((line, index) => (
                <tspan key={index} x={node.x + node.width / 2} dy={index === 0 ? 0 : 18}>{line}</tspan>
              ))}
            </text>
          </g>
        ))}
      </svg>
      {chart.skipped.length > 0 && <figcaption className="diagram-note">Not drawn: {chart.skipped.join(" ")}</figcaption>}
    </figure>
  );
}
