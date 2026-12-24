import type { DragEvent } from "react";

/**
 * What the pointer carries during a drag: a copy of the card as it looks,
 * held where it was taken. The web view makes no picture by itself of a card
 * that clips its corners inside a scrolling board, so the copy stands on its
 * own, outside all of that.
 */
export function carryCard(event: DragEvent, card = event.currentTarget as HTMLElement): void {
  const box = card.getBoundingClientRect();
  const copy = card.cloneNode(true) as HTMLElement;
  for (const node of [copy, ...Array.from(copy.querySelectorAll("[id]"))]) node.removeAttribute("id");
  copy.classList.add("drag-picture");
  copy.setAttribute("aria-hidden", "true");
  copy.inert = true;
  copy.style.width = `${box.width}px`;
  document.body.append(copy);
  event.dataTransfer.setDragImage(copy, event.clientX - box.left, event.clientY - box.top);
  // The picture is taken once this event ends; only then may the card fade in its place.
  setTimeout(() => { copy.remove(); card.dataset.carried = ""; });
  const done = () => { delete card.dataset.carried; window.removeEventListener("dragend", done, true); window.removeEventListener("drop", done, true); };
  window.addEventListener("dragend", done, true);
  window.addEventListener("drop", done, true);
}
