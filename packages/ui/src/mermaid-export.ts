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
  const url = URL.createObjectURL(new Blob([file.text], { type: "image/svg+xml" }));
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = scaleFor(file.width, file.height);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(file.width * scale);
    canvas.height = Math.round(file.height * scale);
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
    if (!blob) throw new Error("no picture");
    downloadBytes(name, new Uint8Array(await blob.arrayBuffer()), "image/png");
  } finally { URL.revokeObjectURL(url); }
}
