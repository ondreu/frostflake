/** The patch that puts a note's earlier text back over its current one, for the revision our own write left. */
export function restorePatch(current: string, earlier: string): { startByte: number; endByte: number; replacement: string } {
  return { startByte: 0, endByte: new TextEncoder().encode(current).length, replacement: earlier };
}
