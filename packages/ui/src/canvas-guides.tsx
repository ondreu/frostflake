import { useLayoutEffect, useRef } from "react";
import type { Gap, Guide } from "./canvas";
import type { BoardView } from "./use-canvas-glide";
import type { View } from "./canvas-glide";

/** A guide as a line a little longer than what it lines up. */
const guidePath = (guide: Guide | undefined) => !guide ? "" : guide.axis === "x" ? `M${guide.at} ${guide.from - 20}V${guide.to + 20}` : `M${guide.from - 20} ${guide.at}H${guide.to + 20}`;

function gapPath({ axis, at, from, to }: Gap, tick: number) {
  return axis === "x" ? `M${from} ${at - tick}V${at + tick}M${from} ${at}H${to}M${to} ${at - tick}V${at + tick}`
    : `M${at - tick} ${from}H${at + tick}M${at} ${from}V${to}M${at - tick} ${to}H${at + tick}`;
}

/**
 * The lines that show what a dragged card stands in line with. They stand over
 * the board, as large as the frame, and not among the cards: a line right
 * across a large board has WebKit draw all of the board again.
 */
export function CanvasGuides({ board, lines, gaps }: { board: BoardView; lines: Guide[]; gaps: Gap[] }) {
  const group = useRef<SVGGElement>(null);
  /** So many lines have been shown at once. They stay: an element that comes or goes has the browser work out the style of every card again. */
  const room = useRef(6);
  room.current = Math.max(room.current, lines.length);
  useLayoutEffect(() => {
    const place = ({ x, y, scale }: View) => group.current?.setAttribute("transform", `translate(${x} ${y}) scale(${scale})`);
    place(board.shown.current);
    return board.follow(place);
  }, [board]);
  return (
    <svg className="canvas-guides" aria-hidden="true" data-shown={lines.length + gaps.length > 0 || undefined}>
      <g ref={group}>
        {Array.from({ length: room.current }, (_, at) => <path key={at} className="canvas-guide" d={guidePath(lines[at])} />)}
        <path className="canvas-gap" d={gaps.map((gap) => gapPath(gap, 6 / board.shown.current.scale)).join("")} />
      </g>
    </svg>
  );
}
