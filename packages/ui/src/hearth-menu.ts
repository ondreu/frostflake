/** Geometry of a card's ⋯ menu, measured in viewport coordinates. */
export type MenuRect = { top: number; left: number; right: number; bottom: number; width: number; height: number };

export type MenuPlacement = {
  top: number;
  left: number;
  width: number;
  /** Content height that remains reachable; the menu scrolls when clipped. */
  maxHeight: number;
  scrollable: boolean;
};

const EDGE = 8;
const GAP = 5;

/**
 * Place an actions menu beside its summary inside the safe viewport. On a
 * phone the bottom dock owns the lower edge: flip above the summary when the
 * dropdown would run under it, and scroll the menu when neither side fits.
 */
export function placeCardMenu(
  anchor: MenuRect,
  viewport: { width: number; height: number },
  dockTop: number,
  menu: { width: number; height: number },
): MenuPlacement {
  const safeBottom = Math.max(EDGE + 34, Math.min(viewport.height - EDGE, dockTop - EDGE));
  const width = Math.min(menu.width, viewport.width - 2 * EDGE);
  const left = Math.max(EDGE, Math.min(anchor.right - width, viewport.width - EDGE - width));
  const fitsBelow = anchor.bottom + GAP + menu.height <= safeBottom;
  const above = anchor.top - GAP - menu.height;
  if (fitsBelow || above < EDGE) {
    const top = Math.max(EDGE, Math.min(anchor.bottom + GAP, safeBottom - 34));
    const maxHeight = Math.max(34, Math.min(menu.height, safeBottom - top));
    return { top, left, width, maxHeight, scrollable: maxHeight < menu.height };
  }
  return { top: above, left, width, maxHeight: menu.height, scrollable: false };
}
