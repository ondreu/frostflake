import "./reorder.css";
import { useState, type DragEvent, type KeyboardEvent } from "react";

const KEYS = { down: ["ArrowUp", "ArrowDown"], across: ["ArrowLeft", "ArrowRight"] };

/** Rows, or things beside each other, a person can put in another order: by dragging, or with Alt and the arrow keys. */
export function useReorder(count: number, onMove: (from: number, to: number) => void, way: keyof typeof KEYS = "down") {
  const [dragged, setDragged] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  return (index: number) => ({
    draggable: true, "data-over": over === index && dragged !== null && dragged !== index ? `${dragged < index ? "after" : "before"}${way === "across" ? "-across" : ""}` : undefined,
    onDragStart: (event: DragEvent) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", ""); setDragged(index); },
    onDragOver: (event: DragEvent) => { if (dragged === null) return; event.preventDefault(); setOver(index); },
    onDragEnd: () => { setDragged(null); setOver(null); },
    onDrop: (event: DragEvent) => {
      if (dragged === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (dragged !== index) onMove(dragged, index);
      setDragged(null);
      setOver(null);
    },
    onKeyDown: (event: KeyboardEvent) => {
      const to = event.altKey && event.key === KEYS[way][0] ? index - 1 : event.altKey && event.key === KEYS[way][1] ? index + 1 : -1;
      if (to < 0 || to >= count) return;
      event.preventDefault();
      event.stopPropagation();
      onMove(index, to);
    },
  });
}

export function reordered<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
