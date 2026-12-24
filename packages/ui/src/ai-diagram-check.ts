// Draws the diagrams a change adds, before it is proposed: a diagram that
// cannot be drawn goes back to the model with the renderer's own reason.
import { needs } from "./ai-change.ts";

/** The text of each ```mermaid block. */
export function mermaidBlocks(source: string): string[] {
  const found: string[] = [];
  let open: { fence: string; lines: string[] } | null = null;
  for (const line of source.split(/\r?\n/)) {
    if (open) {
      const close = line.trim();
      if (close.startsWith(open.fence) && /^(`+|~+)$/.test(close)) { found.push(open.lines.join("\n")); open = null; } else open.lines.push(line);
      continue;
    }
    const start = /^\s{0,3}(?:>\s?)*(`{3,}|~{3,})\s*mermaid\b/i.exec(line);
    if (start) open = { fence: start[1], lines: [] };
  }
  return found;
}

/** Refuses a change whose new or changed diagrams do not draw. Those that were there already are left alone. */
export async function checkDiagrams(before: string, after: string): Promise<void> {
  if (!/mermaid/i.test(after)) return;
  const were = new Set(mermaidBlocks(before));
  // In a quote or callout every line starts with >, which is not part of the diagram.
  const fresh = mermaidBlocks(after).filter((block) => !were.has(block)).map((block) => block.split("\n").every((line) => /^\s*>/.test(line)) ? block.replace(/^\s*>\s?/gm, "") : block);
  if (!fresh.length) return;
  const { renderAsync } = await import("pele/lazy");
  for (const code of fresh) {
    const wrong = await renderAsync(code, { links: false, images: false }).then(() => null, (error: Error) => error.message);
    needs(wrong === null, `The Mermaid diagram “${code.trim().split("\n")[0]}” cannot be drawn, so nothing was written: ${String(wrong).slice(0, 400)}. Correct it and call the tool again; load_tools with diagrams tells the kinds and rules.`);
  }
}
