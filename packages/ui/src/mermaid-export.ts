import { svgPng } from "./svg-png";
import { downloadBytes } from "./grid-controls";
import { svgNode } from "./mermaid-draw";
import { renderAsync } from "pele/lazy";
import { plainSvg, pictureName } from "./mermaid-svg-file";

/** Large enough for print, small enough for every browser's canvas. */
const scaleFor = (width: number, height: number) => Math.min(3, 8000 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));

/**
 * Saves the diagram as a picture for use elsewhere: light on white in either
 * theme, with the colours and the font written out, so that any program shows it alike.
 */
export async function saveDiagram(code: string, type: "svg" | "png"): Promise<void> {
  const { svg } = await renderAsync(code, { links: false, images: false, fontFamily: "Arial, Helvetica, sans-serif" });
  const file = plainSvg(svg);
  if (!svgNode(file.text)) throw new Error("no picture");
  const name = `${pictureName(code)}.${type}`;
  if (type === "svg") { downloadBytes(name, new TextEncoder().encode(file.text), "image/svg+xml"); return; }
  const scale = scaleFor(file.width, file.height);
  const bytes = await svgPng(file.text, Math.round(file.width * scale), Math.round(file.height * scale));
  downloadBytes(name, bytes, "image/png");
}
