/** The info string of a fenced block, read once by the editor and the preview. */

export type FenceKind = "mermaid" | "artifact" | "base" | "tasks" | "code";
export type ArtifactFence = {
  type: "html" | "svg" | "vega-lite" | "math" | "slides";
  legacy: boolean;
  title?: string;
  profile?: "preact-htm";
  /** Pixels, or as tall as its content. */
  height?: number | "full";
};

const ARTIFACT_TYPES = new Set(["html", "svg", "vega-lite", "math", "slides"]);

export function artifactFence(info: string): ArtifactFence | null {
  const match = /^(artefact|artifact)(?:\s+([\s\S]*))?$/i.exec(info.trim());
  if (!match) return null;
  const rest = match[2]?.trim() ?? "";
  if (match[1].toLowerCase() === "artefact" || !rest || /^[\w-]+=/.test(rest)) {
    return { type: "html", legacy: true };
  }

  const [type] = rest.split(/\s+/, 1);
  if (!ARTIFACT_TYPES.has(type)) return null;
  const fence: ArtifactFence = { type: type as ArtifactFence["type"], legacy: false };
  const attributes = rest.slice(type.length);
  for (const attr of attributes.matchAll(/(?:^|\s)([\w-]+)=(?:"([^"\r\n]*)"|([^\s"]+))(?=\s|$)/g)) {
    const value = attr[2] ?? attr[3];
    switch (attr[1]) {
      case "title": fence.title = value; break;
      case "profile": if (type === "html" && (value === "preact-htm" || value === "preact-htm@1")) fence.profile = "preact-htm"; break;
      case "height": if (value === "full") fence.height = "full"; else if (/^\d+$/.test(value)) fence.height = Math.min(800, Math.max(100, Number(value))); break;
    }
  }
  return fence;
}

export function fenceKind(info: string): FenceKind {
  const word = info.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  if (word === "mermaid") return "mermaid";
  if (artifactFence(info)) return "artifact";
  if (word === "base") return "base";
  if (word === "tasks") return "tasks";
  return "code";
}
