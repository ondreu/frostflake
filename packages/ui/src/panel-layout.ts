/**
 * The right side panel's sections and what the device remembers about them
 * (docs/design/side-panel.md). The state lives in the shell's localStorage
 * key `pkm-layout`, under `sections`; array order is display order.
 */

export const LAYOUT_KEY = "pkm-layout";

export type SectionId = "properties" | "outline" | "backlinks" | "outgoing" | "similar" | "info";
export type SectionState = { id: SectionId; hidden?: boolean; collapsed?: boolean };

const SECTION_IDS: readonly SectionId[] = ["properties", "outline", "backlinks", "outgoing", "similar", "info"];

/** Default order; Info starts collapsed. */
export const DEFAULT_SECTIONS: readonly SectionState[] = [
  { id: "properties" }, { id: "outline" }, { id: "backlinks" }, { id: "outgoing" }, { id: "similar" },
  { id: "info", collapsed: true },
];

/** Saved sections from untrusted JSON: known ids only, each once, booleans only. */
export function readSections(raw: unknown): SectionState[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<SectionId>();
  const sections: SectionState[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const id = (entry as { id?: unknown }).id;
    if (typeof id !== "string" || !SECTION_IDS.includes(id as SectionId) || seen.has(id as SectionId)) continue;
    seen.add(id as SectionId);
    const state: SectionState = { id: id as SectionId };
    const { hidden, collapsed } = entry as { hidden?: unknown; collapsed?: unknown };
    if (typeof hidden === "boolean") state.hidden = hidden;
    if (typeof collapsed === "boolean") state.collapsed = collapsed;
    sections.push(state);
  }
  return sections;
}

/** Whether a section is collapsed: the saved choice, else its default. */
export function isCollapsed(sections: readonly SectionState[], id: SectionId): boolean {
  const saved = sections.find((entry) => entry.id === id)?.collapsed;
  if (saved !== undefined) return saved;
  return DEFAULT_SECTIONS.find((entry) => entry.id === id)?.collapsed ?? false;
}

/**
 * The full saved list (every id, so the order is explicit) with one section's
 * collapse changed; order and other choices are kept. Saving only the touched
 * section would make it count as placed first.
 */
export function withCollapsed(sections: readonly SectionState[], id: SectionId, collapsed: boolean): SectionState[] {
  return resolveSections(sections, SECTION_IDS).map((entry) => entry.id === id ? { ...entry, collapsed } : entry);
}

/** Every section id, in the default order. */
export const ALL_SECTIONS: readonly SectionId[] = SECTION_IDS;

/**
 * The sections to show, in display order: the saved order of the ids the host
 * can provide, with any id missing from the saved list placed after its
 * nearest default predecessor; unknown ids are dropped (readSections), ids the
 * host cannot provide are left out. Collapse takes its default when unsaved.
 */
export function resolveSections(saved: readonly SectionState[] | undefined, available: readonly SectionId[]): SectionState[] {
  const known = readSections(saved ?? []);
  const order: SectionState[] = known.filter((entry) => available.includes(entry.id));
  for (const id of SECTION_IDS) {
    if (!available.includes(id) || order.some((entry) => entry.id === id)) continue;
    const before = SECTION_IDS.slice(0, SECTION_IDS.indexOf(id)).reverse()
      .map((prior) => order.findIndex((entry) => entry.id === prior)).find((index) => index >= 0);
    order.splice(before === undefined ? 0 : before + 1, 0, { id });
  }
  return order.map((entry) => ({ ...entry, collapsed: entry.collapsed ?? isCollapsed([], entry.id) }));
}

/** The full saved list (every id, so the order is explicit) with one section's hidden flag changed. */
export function withHidden(sections: readonly SectionState[], id: SectionId, hidden: boolean): SectionState[] {
  return resolveSections(sections, SECTION_IDS).map((entry) => entry.id === id ? { ...entry, hidden } : entry);
}

/** The full saved list with one section moved by one place (-1 up, 1 down); at an end nothing changes. */
export function moveSection(sections: readonly SectionState[], id: SectionId, by: -1 | 1): SectionState[] {
  const order = resolveSections(sections, SECTION_IDS);
  const from = order.findIndex((entry) => entry.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= order.length) return order;
  [order[from], order[to]] = [order[to]!, order[from]!];
  return order;
}

/** Whether a section is hidden on this device. */
export function isHidden(sections: readonly SectionState[], id: SectionId): boolean {
  return sections.find((entry) => entry.id === id)?.hidden === true;
}

function parse(text: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? "null");
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

type Store = Pick<Storage, "getItem" | "setItem">;

/** The saved sections, or none when storage is unavailable or unreadable. */
export function loadSections(store: Store): SectionState[] {
  try { return readSections(parse(store.getItem(LAYOUT_KEY)).sections); }
  catch { return []; }
}

/** Saves the sections and keeps every other layout field as stored. */
export function saveSections(store: Store, sections: readonly SectionState[]): void {
  try { store.setItem(LAYOUT_KEY, JSON.stringify({ ...parse(store.getItem(LAYOUT_KEY)), sections })); }
  catch { /* Device storage unavailable: the choice lasts for this page. */ }
}

/**
 * The shell's layout as it should be stored: its own fields from `layout`,
 * and `sections` from storage, which the panel's sections write directly.
 * The shell's copy of `sections` is stale after a section is toggled.
 */
export function layoutForStorage(layout: object, stored: string | null): string {
  const { sections: _stale, ...own } = layout as Record<string, unknown>;
  const sections = parse(stored).sections;
  return JSON.stringify(sections === undefined ? own : { ...own, sections });
}

/** The inspector's two remembered widths: normal, and while a note is peeked. */
export type WidthKind = "ctx" | "peek";
export const WIDTH_DEFAULTS: Readonly<Record<WidthKind, number>> = { ctx: 300, peek: 480 };
const WIDTH_RULES: Readonly<Record<WidthKind, { min: number; cap: number; share: number }>> = {
  ctx: { min: 240, cap: 520, share: 0.4 },
  peek: { min: 360, cap: 720, share: 0.5 },
};
/** Below this window width the inspector keeps its minimum, leaving room for the document. */
export const NARROW_WINDOW = 1050;

/** What the document needs beside the panels, with the gaps between them. With less, the inspector folds away. */
export const DOCUMENT_ROOM = 465;

/**
 * The grip's range for a width at this window width: the minimum, and the cap or a share of the window, but never so
 * much that the document has no room beside the left panel and the inspector would fold away under the pointer.
 */
export function widthLimits(kind: WidthKind, windowWidth: number, leftWidth = 0): [number, number] {
  const { min, cap, share } = WIDTH_RULES[kind];
  return [min, Math.max(min, Math.min(cap, Math.floor(windowWidth * share), windowWidth - leftWidth - DOCUMENT_ROOM))];
}

/** The width to show: the saved one (or the default) within the limits; the minimum in a narrow window. */
export function shownWidth(kind: WidthKind, saved: unknown, windowWidth: number, leftWidth = 0): number {
  const [min, max] = widthLimits(kind, windowWidth, leftWidth);
  if (windowWidth <= NARROW_WINDOW) return min;
  const value = typeof saved === "number" && Number.isFinite(saved) ? saved : WIDTH_DEFAULTS[kind];
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** What the right column shows: the inspector (with the AI dock below), the AI dock alone, or the rail. */
export type RightColumn = "inspector" | "ai" | "rail";
export function rightColumn(inspectorOpen: boolean, aiOpen: boolean): RightColumn {
  return inspectorOpen ? "inspector" : aiOpen ? "ai" : "rail";
}

/** What the note's sections need fetched: hidden sections fetch nothing (Similar queries the index). */
export function linkRequests(sections: readonly SectionState[]): { links: boolean; similar: boolean } {
  return {
    links: !isHidden(sections, "backlinks") || !isHidden(sections, "outgoing"),
    similar: !isHidden(sections, "similar"),
  };
}
