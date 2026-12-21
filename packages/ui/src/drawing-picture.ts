import { exportToBlob, exportToCanvas, exportToSvg } from "@excalidraw/excalidraw";
import { drawingName, type DrawingScene } from "./drawing-model";
import { downloadBytes } from "./grid-controls";

// Excalidraw's own drawing of a scene: the hand-drawn picture a note shows,
// and the files saved for use elsewhere. Loaded only when a note shows a
// drawing or one is saved.

type Opts = Parameters<typeof exportToSvg>[0];

/** What is drawn: nothing deleted, no links inside the picture, and no image from the network. */
function visible(scene: Pick<DrawingScene, "elements" | "files">) {
  const elements = (scene.elements as { isDeleted?: boolean }[]).filter((element) => !element.isDeleted).map((element) => ({ ...element, link: null }));
  const files = Object.fromEntries(Object.entries(scene.files).filter(([, file]) =>
    /^data:image\//i.test(String((file as { dataURL?: unknown } | null)?.dataURL))));
  return { elements: elements as unknown as Opts["elements"], files: files as Opts["files"] };
}

/** The picture for a note, on no background when the drawing has the plain white one. */
export async function drawingPicture(scene: DrawingScene): Promise<SVGSVGElement> {
  const shown = visible(scene);
  // Drawing on a canvas registers the fonts the text needs; the picture then uses them.
  await exportToCanvas({ ...shown, files: null, maxWidthOrHeight: 1 });
  const background = scene.appState.viewBackgroundColor;
  const plain = typeof background !== "string" || /^(#fff(fff)?|white|transparent)$/i.test(background);
  const svg = await exportToSvg({ ...shown, skipInliningFonts: true, exportPadding: 16,
    appState: { exportBackground: !plain, viewBackgroundColor: plain ? "#ffffff" : background } });
  svg.querySelector(".style-fonts")?.remove();
  return svg;
}

/** Saves the drawing as a picture: light, on its own background, with its fonts. */
export async function saveDrawing(path: string, scene: DrawingScene, type: "png" | "svg"): Promise<void> {
  const shown = visible(scene);
  const background = scene.appState.viewBackgroundColor;
  const appState = { exportBackground: true, viewBackgroundColor: typeof background === "string" ? background : "#ffffff", exportWithDarkMode: false };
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
