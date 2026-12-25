// Floating menus belong under the control that opened them, not at the left
// edge of their toolbar. Pure geometry so the same rule is tested and shared
// by the slash card and the toolbar menus on desktop and phone.

export type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
export type Size = { width: number; height: number };
export type Viewport = { width: number; height: number };
export type Anchor = { left: number; top: number; placement: "below" | "above" };

/**
 * Places a menu of `size` under `trigger`, clamped to the viewport and flipped
 * above it when it would not fit below. Both axes stay inside `margin` of the
 * viewport; a menu larger than the viewport starts at the margin and scrolls.
 */
export function anchorFloating(
  trigger: Box,
  size: Size,
  viewport: Viewport,
  gap = 4,
  margin = 8,
): Anchor {
  const maxLeft = Math.max(margin, viewport.width - size.width - margin);
  const left = Math.min(Math.max(trigger.left, margin), maxLeft);
  const below = trigger.bottom + gap;
  const above = trigger.top - gap - size.height;
  const fitsBelow = below + size.height + margin <= viewport.height;
  const fitsAbove = above >= margin;
  const top = fitsBelow || !fitsAbove ? below : above;
  const clampedTop = Math.min(Math.max(top, margin), Math.max(margin, viewport.height - size.height - margin));
  return { left, top: clampedTop, placement: clampedTop === below ? "below" : "above" };
}

/** The part of the window a card may use: under the status bar, above the phone's toolbar and the keyboard. */
export type Free = { width: number; top: number; bottom: number };
export type Card = { left: number; top: number; maxHeight: number; transform?: string };

/** The least height worth showing: two rows. */
const LEAST = 96;

/**
 * Places a card that scrolls at the line it belongs to (`top` to `bottom`),
 * whole inside `free`: under the line when it fits there, else above it, else
 * on the side with more room and as high as that room. Above, its lower edge
 * stands on the line, however few rows it has.
 */
export function placeCard(line: { x: number; top: number; bottom: number }, size: Size, free: Free, gap = 4, margin = 8): Card {
  const left = Math.min(Math.max(line.x, margin), Math.max(margin, free.width - size.width - margin));
  // A line that has scrolled away still leaves the card on screen.
  const within = (y: number) => Math.min(Math.max(y, free.top + margin), free.bottom - margin);
  const under = within(line.bottom + gap);
  const over = within(line.top - gap);
  const below = free.bottom - margin - under;
  const above = over - margin - free.top;
  if (below >= size.height || (above < size.height && below >= above)) {
    const maxHeight = Math.max(Math.min(size.height, below), LEAST);
    return { left, top: Math.max(free.top, Math.min(under, free.bottom - margin - maxHeight)), maxHeight };
  }
  const maxHeight = Math.max(Math.min(size.height, above), LEAST);
  return { left, top: Math.max(over, free.top + margin + maxHeight), maxHeight, transform: "translateY(-100%)" };
}
