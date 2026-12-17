// The phone dock's items: which are shown and in what order. Pure, so the
// rules (hidden items, fixed order, unknown ids last) are tested.

/** The dock's order in the draft; ids not listed go after these, in the order given. */
export const DOCK_ORDER = ["home", "inbox", "capture", "tasks", "daily", "graph", "agent"] as const;

export type DockLike = { id: string; visible?: boolean };

/** The items to show: `visible` defaults to true, order follows DOCK_ORDER. */
export function dockItems<T extends DockLike>(items: readonly T[]): T[] {
  const rank = (id: string) => {
    const at = (DOCK_ORDER as readonly string[]).indexOf(id);
    return at < 0 ? DOCK_ORDER.length : at;
  };
  return items
    .filter((item) => item.visible !== false)
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item.id) - rank(b.item.id) || a.index - b.index)
    .map(({ item }) => item);
}

/** The tab to show: `wanted` when it is shown, else the first (Home). */
export function activeDock<T extends DockLike>(items: readonly T[], wanted: string): string {
  return items.some((item) => item.id === wanted) ? wanted : items[0]?.id ?? "home";
}
