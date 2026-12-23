// Backlinks and outgoing links of one note, read from the local graph.
import type { BacklinkContext, GraphData } from "./host";

export type ContextLink = {
  /** The target or source note's path (for a missing target, its link name). */
  path: string;
  /** The note's name without folder and extension. */
  name: string;
  /** The folder, for example "Research"; empty at the vault root. */
  folder: string;
  /** The outgoing link's target does not exist yet. */
  missing: boolean;
  /** The block around each link from (backlinks) or to (outgoing) this note,
   * in edge order. Backlink rows show one entry per linking note with every
   * context under it. */
  contexts: BacklinkContext[];
};

export type ContextLinks = { backlinks: ContextLink[]; outgoing: ContextLink[] };

function split(id: string): { name: string; folder: string } {
  const parts = id.split("/");
  const file = parts.pop() ?? id;
  return { name: file.replace(/\.excalidraw\.md$|\.artifact\.html$|\.(md|csv|canvas|excalidraw)$/i, ""), folder: parts.join(" / ") };
}

function byName(a: ContextLink, b: ContextLink): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.path.localeCompare(b.path);
}

/**
 * Splits the edges around `path` into notes linking here and notes linked from
 * here. Self links are dropped, one entry per note, and both lists are sorted
 * by name. Each entry keeps every link's block context. Ghost nodes (links to
 * notes that do not exist) are `missing`.
 */
export function contextLinks(graph: GraphData, path: string): ContextLinks {
  const center = graph.nodes.findIndex((node) => node.id === path && !node.ghost);
  if (center < 0) return { backlinks: [], outgoing: [] };
  const back = new Map<number, ContextLink>();
  const out = new Map<number, ContextLink>();
  const make = (index: number): ContextLink | null => {
    const node = graph.nodes[index];
    if (!node) return null;
    const { name, folder } = node.ghost ? { name: node.name, folder: "" } : split(node.id);
    return { path: node.id, name, folder, missing: node.ghost, contexts: [] };
  };
  for (const { source, target, context } of graph.edges) {
    if (source === target) continue;
    if (target === center) {
      let link = back.get(source);
      if (!link) {
        const made = make(source);
        if (!made || made.missing) continue;
        link = made;
        back.set(source, link);
      }
      if (context) link.contexts.push(context);
    } else if (source === center) {
      let link = out.get(target);
      if (!link) {
        const made = make(target);
        if (!made) continue;
        link = made;
        out.set(target, link);
      }
      if (context) link.contexts.push(context);
    }
  }
  return { backlinks: [...back.values()].sort(byName), outgoing: [...out.values()].sort(byName) };
}
