import type { Point, Rect } from "./canvas";
import type { View } from "./canvas-glide";

// Where things stand on the canvas's frame, in screen pixels: the formatting
// toolbar beside the card being edited, and which cards are in sight.

/** Room kept to the frame's edges and between the bar and its card. */
const EDGE = 8;
const GAP = 12;

/** The part of the frame a card takes up. */
export function onScreen(box: Rect, view: View): Rect {
  return { x: view.x + box.x * view.scale, y: view.y + box.y * view.scale, width: box.width * view.scale, height: box.height * view.scale };
}

/**
 * Where the formatting toolbar floats: above the card, or below it when there
 * is no room, or at the frame's top edge for a card that fills the frame. It
 * is centred on the card as far as the frame and `taken` (the zoom buttons)
 * allow, and never on the card while there is another place.
 */
export function toolbarPlace(card: Rect, bar: { width: number; height: number }, frame: { width: number; height: number }, taken?: Rect): Point {
  const x = Math.round(Math.max(EDGE, Math.min(frame.width - EDGE - bar.width, card.x + card.width / 2 - bar.width / 2)));
  const above = card.y - GAP - bar.height;
  const below = card.y + card.height + GAP;
  const y = Math.round(above >= EDGE && above + bar.height <= frame.height - EDGE ? above
    : below >= EDGE && below + bar.height <= frame.height - EDGE ? below
      : above < EDGE ? EDGE : frame.height - EDGE - bar.height);
  if (!taken || y >= taken.y + taken.height + EDGE || y + bar.height + EDGE <= taken.y || x + bar.width + EDGE <= taken.x) return { x, y };
  return { x: Math.round(Math.max(EDGE, taken.x - EDGE - bar.width)), y };
}

/** How far outside the frame a card already counts as in sight, and how wide it must be to be read. */
const MARGIN = 160;
const READABLE = 48;

/** The cards in or near the frame that are drawn large enough to show what is in them. */
export function inSight(nodes: Iterable<Rect & { id: string }>, view: View, frame: { width: number; height: number }): Set<string> {
  const found = new Set<string>();
  for (const node of nodes) {
    const box = onScreen(node, view);
    if (box.width >= READABLE && box.x < frame.width + MARGIN && box.x + box.width > -MARGIN
      && box.y < frame.height + MARGIN && box.y + box.height > -MARGIN) found.add(node.id);
  }
  return found;
}
