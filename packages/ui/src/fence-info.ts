/** The info string of a fenced block, read once by the editor and the preview. */

export type FenceKind = "mermaid" | "artifact" | "base" | "tasks" | "code";

/**
 * Obsidian spells the HTML-embed fence `artifact`; older Frostflake notes use
 * `artefact`. Both name the same sandboxed HTML embed. An inline `base` fence
 * names a `.base` file, one path per fence.
 */
export function fenceKind(info: string): FenceKind {
  const word = info.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (word === "mermaid") return "mermaid";
  if (word === "artifact" || word === "artefact") return "artifact";
  if (word === "base") return "base";
  if (word === "tasks") return "tasks";
  return "code";
}
