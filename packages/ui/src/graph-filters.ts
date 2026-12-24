// Pure graph filtering, shared by the toolbar and its tests. The paths come
// from note ids (vault-relative), so no host API is needed to classify them.

export type FilterState = {
  tags: string[];
  folders: string[];
  orphans: boolean;
  attachments: boolean;
  ghosts: boolean;
};

export type GraphNodeLike = { id: string; tags: string[]; ghost: boolean; degree: number };
export type GraphLike<N extends GraphNodeLike> = {
  nodes: N[];
  edges: { source: number; target: number; [key: string]: unknown }[];
};

const ATTACHMENT = /\.(png|jpe?g|gif|svg|webp|avif|pdf|mp3|wav|ogg|mp4|webm|mov|docx?|xlsx?|pptx?|excalidraw|canvas)$/i;

export function folderOf(path: string): string {
  const parts = path.split("/");
  parts.pop();
  return parts.join("/");
}

export function isAttachment(path: string): boolean {
  return ATTACHMENT.test(path.split("/").pop() ?? "");
}

export function filterGraph<N extends GraphNodeLike, T extends GraphLike<N>>(graph: T, filter: FilterState): T {
  const keep = graph.nodes.map((node) => {
    if (node.ghost && !filter.ghosts) return false;
    if (filter.orphans && node.degree === 0) return false;
    if (filter.attachments && isAttachment(node.id)) return false;
    if (filter.tags.length && !filter.tags.some((tag) => node.tags.includes(tag))) return false;
    if (filter.folders.length && !filter.folders.includes(folderOf(node.id))) return false;
    return true;
  });
  return { ...graph, ...only(graph, keep) } as T;
}

/** The nodes to keep, and the edges between them. */
function only<N extends GraphNodeLike>(graph: GraphLike<N>, keep: boolean[]) {
  const remap = new Map<number, number>();
  const nodes: N[] = [];
  keep.forEach((yes, index) => { if (yes) { remap.set(index, nodes.length); nodes.push(graph.nodes[index]); } });
  const edges = graph.edges.flatMap((edge) => {
    const source = remap.get(edge.source);
    const target = remap.get(edge.target);
    return source === undefined || target === undefined ? [] : [{ ...edge, source, target }];
  });
  return { nodes, edges };
}

/** The graph without these notes and their links; they are not counted in the total either. */
export function withoutNodes<N extends GraphNodeLike, T extends GraphLike<N> & { total: number }>(graph: T, ids: ReadonlySet<string>): T {
  const left = only(graph, graph.nodes.map((node) => !ids.has(node.id)));
  return { ...graph, ...left, total: graph.total - (graph.nodes.length - left.nodes.length) };
}
