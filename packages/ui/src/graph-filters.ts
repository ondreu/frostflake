// Stub for the red phase: the real filter model replaces this.
export type FilterState = {
  tags: string[];
  folders: string[];
  orphans: boolean;
  attachments: boolean;
  ghosts: boolean;
};
export type GraphNodeLike = { id: string; tags: string[]; ghost: boolean; degree: number };
export type GraphLike<N extends GraphNodeLike> = { nodes: N[]; edges: { source: number; target: number; [key: string]: unknown }[] };
export function folderOf(_path: string): string { return ""; }
export function isAttachment(_path: string): boolean { return false; }
export function filterGraph<N extends GraphNodeLike>(graph: GraphLike<N>, _filter: FilterState): GraphLike<N> {
  return graph;
}
