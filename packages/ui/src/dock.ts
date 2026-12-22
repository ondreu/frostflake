// The phone dock's items: which are shown and in what order. Pure, so the
// rules (hidden items, fixed order, unknown ids last) are tested.

/** Home and the notes stay; the next two are the first of these the vault has. */
export const DOCK_ORDER = ["home", "files", "tasks", "daily", "inbox", "agent", "graph"] as const;
/** The dock holds four screens around the add button; the rest are tiles on Home. */
export const DOCK_SIZE = 4;
const TILE_ORDER = ["inbox", "agent", "graph", "tasks", "daily"];

export type DockLike = { id: string; visible?: boolean };

const ranked = <T extends DockLike>(items: readonly T[], order: readonly string[]): T[] => {
  const rank = (id: string) => { const at = order.indexOf(id); return at < 0 ? order.length : at; };
  return items.map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item.id) - rank(b.item.id) || a.index - b.index).map(({ item }) => item);
};

/** The items to show: `visible` defaults to true, order follows DOCK_ORDER. */
export function dockItems<T extends DockLike>(items: readonly T[]): T[] {
  return ranked(items.filter((item) => item.visible !== false), DOCK_ORDER);
}

/** Shown items split into the dock and Home's tiles: with Tasks or Daily off, Inbox takes the free place. */
export function splitDock<T extends DockLike>(items: readonly T[]): { dock: T[]; tiles: T[] } {
  const shown = dockItems(items);
  return { dock: shown.slice(0, DOCK_SIZE), tiles: ranked(shown.slice(DOCK_SIZE), TILE_ORDER) };
}

/** The tab to show: `wanted` when it is shown, else the first (Home). */
export function activeDock<T extends DockLike>(items: readonly T[], wanted: string): string {
  return items.some((item) => item.id === wanted) ? wanted : items[0]?.id ?? "home";
}
