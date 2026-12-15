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
