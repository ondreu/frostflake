import { exportToBlob, exportToCanvas, exportToSvg } from "@excalidraw/excalidraw";
import { drawingName, pictureBackground, pictureParts, type DrawingScene } from "./drawing-model";
import { downloadBytes } from "./grid-controls";

// Excalidraw's own drawing of a scene: the hand-drawn picture a note shows,
// and the files saved for use elsewhere. Loaded only when a note shows a
// drawing or one is saved.

type Opts = Parameters<typeof exportToSvg>[0];

const visible = (scene: DrawingScene) => pictureParts(scene) as unknown as { elements: Opts["elements"]; files: Opts["files"] };

/** The picture for a note, on no background when the drawing has the plain white one. */
export async function drawingPicture(scene: DrawingScene): Promise<SVGSVGElement> {
  const shown = visible(scene);
  // Drawing on a canvas registers the fonts the text needs; the picture then uses them.
  await exportToCanvas({ ...shown, files: null, maxWidthOrHeight: 1 });
  const background = pictureBackground(scene);
  const plain = /^(#fff(fff)?|white|transparent)$/i.test(background);
  const svg = await exportToSvg({ ...shown, skipInliningFonts: true, exportPadding: 16,
    appState: { exportBackground: !plain, viewBackgroundColor: plain ? "#ffffff" : background } });
  svg.querySelector(".style-fonts")?.remove();
  return svg;
}

/** Saves the drawing as a picture: light, on its own background, with its fonts. */
export async function saveDrawing(path: string, scene: DrawingScene, type: "png" | "svg"): Promise<void> {
  const shown = visible(scene);
  const appState = { exportBackground: true, viewBackgroundColor: pictureBackground(scene), exportWithDarkMode: false };
  const name = `${drawingName(path)}.${type}`;
  if (type === "svg") {
    const svg = await exportToSvg({ ...shown, appState, exportPadding: 16 });
    downloadBytes(name, new TextEncoder().encode(svg.outerHTML), "image/svg+xml");
    return;
  }
  const blob = await exportToBlob({ ...shown, appState, exportPadding: 16, mimeType: "image/png", getDimensions: (width: number, height: number) => {
    const scale = Math.min(3, 8000 / Math.max(width, height), Math.sqrt(16_000_000 / (width * height)));
    return { width: width * scale, height: height * scale, scale };
  } });
  downloadBytes(name, new Uint8Array(await blob.arrayBuffer()), "image/png");
}
