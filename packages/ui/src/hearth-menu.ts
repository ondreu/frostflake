/** Geometry of a card's ⋯ menu, measured in viewport coordinates. */
export type MenuRect = { top: number; left: number; right: number; bottom: number; width: number; height: number };

export type MenuPlacement = {
  top: number;
  left: number;
  /** Content height that remains reachable; the menu scrolls when clipped. */
  maxHeight: number;
  scrollable: boolean;
};

/**
 * Place an actions menu next to its summary. The current rule is a plain
 * `top: calc(100% + 5px); right: 0` dropdown; this helper is the executable
 * form of that rule so the phone regression can be pinned with real numbers.
 */
export function placeCardMenu(
  anchor: MenuRect,
  viewport: { width: number; height: number },
  dockTop: number,
  menu: { width: number; height: number },
): MenuPlacement {
  return { top: anchor.bottom + 5, left: anchor.right - menu.width, maxHeight: menu.height, scrollable: false };
}
