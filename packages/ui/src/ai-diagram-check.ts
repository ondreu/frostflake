// Draws the diagrams a change adds, before it is proposed: a diagram that
// cannot be drawn goes back to the model with the renderer's own reason.
import { needs } from "./ai-change.ts";
import { codeOf, partsOf, type Reader } from "./note-parts.ts";

/** The text of each ```mermaid block, those in quotes and callouts too. */
export async function mermaidBlocks(host: Reader, source: string): Promise<string[]> {
  if (!/mermaid/i.test(source)) return [];
  return (await partsOf(host, source)).filter(({ unit }) => unit.kind === "fence").map(({ unit, source: own }) => codeOf(unit, own))
    .filter(({ info }) => /^mermaid\b/i.test(info)).map(({ code }) => code);
}

/** Refuses a change whose new or changed diagrams do not draw. Those that were there already are left alone. */
export async function checkDiagrams(host: Reader, before: string, after: string): Promise<void> {
  if (!/mermaid/i.test(after)) return;
  const were = new Set(await mermaidBlocks(host, before));
  const fresh = (await mermaidBlocks(host, after)).filter((block) => !were.has(block));
  if (!fresh.length) return;
  const { renderAsync } = await import("pele/lazy");
  for (const code of fresh) {
    const wrong = await renderAsync(code, { links: false, images: false }).then(() => null, (error: Error) => error.message);
    needs(wrong === null, `The Mermaid diagram “${code.trim().split("\n")[0]}” cannot be drawn, so nothing was written: ${String(wrong).slice(0, 400)}. Correct it and call the tool again; load_tools with diagrams tells the kinds and rules.`);
  }
}
