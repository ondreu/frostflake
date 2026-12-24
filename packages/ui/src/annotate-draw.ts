import { blurCell, cellMeans, LINE, type Mark, type Picture, type PictureType, type Rect } from "./annotate-model.ts";

// Marks drawn on a canvas: the same strokes on the screen and in the saved file.

export const TEXT_FONT = "Inter, system-ui, sans-serif";
/** How strongly a highlighter covers: what it covers stays readable on light and on dark pictures. */
export const HIGHLIGHTER = 0.4;

const luminous = (color: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 140;
};
/** The thin edge around letters, so they are read on any picture. */
export const edgeOf = (color: string) => luminous(color) ? "#1B1B1B" : "#FFFFFF";

/** A line through `points`, rounded between them. From `from` on it is only the part not drawn before. */
export function strokePoints(context: CanvasRenderingContext2D, points: number[], width: number, color: string, from = 0): void {
  context.lineWidth = width;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.strokeStyle = color;
  const count = points.length / 2;
  const at = (index: number): [number, number] => [points[index * 2], points[index * 2 + 1]];
  const mid = (index: number): [number, number] => [(points[index * 2] + points[index * 2 + 2]) / 2, (points[index * 2 + 1] + points[index * 2 + 3]) / 2];
  if (count === 1) {
    context.fillStyle = color;
    context.beginPath();
    context.arc(points[0], points[1], width / 2, 0, Math.PI * 2);
    context.fill();
    return;
  }
  const first = Math.max(0, from - 2);
  context.beginPath();
  context.moveTo(...(first === 0 ? at(0) : mid(first)));
  for (let index = first + 1; index < count - 1; index += 1) context.quadraticCurveTo(...at(index), ...mid(index));
  context.lineTo(...at(count - 1));
  context.stroke();
}

/** One mark; `context` counts in pixels of the original picture. A blur is not a mark on top (see `drawBlur`). */
export function drawMark(context: CanvasRenderingContext2D, mark: Mark): void {
  context.save();
  if (mark.kind === "pen" || mark.kind === "highlighter") {
    if (mark.kind === "highlighter") context.globalAlpha = HIGHLIGHTER;
    strokePoints(context, mark.points, mark.width, mark.color);
  } else if (mark.kind === "box") {
    context.lineWidth = mark.width;
    context.lineJoin = "round";
    context.strokeStyle = mark.color;
    context.strokeRect(mark.rect.x, mark.rect.y, mark.rect.width, mark.rect.height);
  } else if (mark.kind === "arrow") {
    const [x, y] = mark.to;
    const angle = Math.atan2(y - mark.from[1], x - mark.from[0]);
    const length = Math.min(mark.width * 4.5, Math.hypot(x - mark.from[0], y - mark.from[1]));
    context.lineWidth = mark.width;
    context.lineCap = "round";
    context.lineJoin = "round";
    context.strokeStyle = context.fillStyle = mark.color;
    context.beginPath();
    context.moveTo(...mark.from);
    context.lineTo(x - Math.cos(angle) * length * 0.7, y - Math.sin(angle) * length * 0.7);
    context.stroke();
    context.beginPath();
    context.moveTo(x, y);
    for (const side of [-1, 1]) context.lineTo(x - Math.cos(angle + side * 0.45) * length, y - Math.sin(angle + side * 0.45) * length);
    context.closePath();
    context.fill();
  } else if (mark.kind === "text") {
    context.font = `600 ${mark.width}px ${TEXT_FONT}`;
    context.textBaseline = "alphabetic";
    context.lineJoin = "round";
    context.lineWidth = mark.width * 0.16;
    context.strokeStyle = edgeOf(mark.color);
    context.fillStyle = mark.color;
    mark.text.split("\n").forEach((line, index) => {
      const y = mark.at[1] + mark.width * (0.98 + index * LINE);
      context.strokeText(line, mark.at[0], y);
      context.fillText(line, mark.at[0], y);
    });
  }
  context.restore();
}

/**
 * Replaces the pixels in `rect` (of the original picture) by a few flat
 * colours, softly joined: nothing finer than a cell is left in the canvas.
 * `context` shows `region` at `scale`, without a transform.
 */
function drawBlur(context: CanvasRenderingContext2D, rect: Rect, region: Rect, scale: number, longSide: number): void {
  const left = Math.max(0, Math.floor((rect.x - region.x) * scale));
  const top = Math.max(0, Math.floor((rect.y - region.y) * scale));
  const width = Math.min(context.canvas.width, Math.ceil((rect.x + rect.width - region.x) * scale)) - left;
  const height = Math.min(context.canvas.height, Math.ceil((rect.y + rect.height - region.y) * scale)) - top;
  if (width <= 0 || height <= 0) return;
  const means = cellMeans(context.getImageData(left, top, width, height).data, width, height, blurCell(rect, longSide) * scale);
  const small = document.createElement("canvas");
  small.width = means.width;
  small.height = means.height;
  small.getContext("2d")!.putImageData(new ImageData(means.data, means.width, means.height), 0, 0);
  context.save();
  context.clearRect(left, top, width, height);
  // Hard cells first: the soft ones may leave the edge a little see-through.
  context.imageSmoothingEnabled = false;
  context.drawImage(small, left, top, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.beginPath();
  context.rect(left, top, width, height);
  context.clip();
  context.drawImage(small, left, top, width, height);
  context.restore();
}

/** `region` of the picture at `scale` with its blurred parts, and no other marks. */
export function drawBase(canvas: HTMLCanvasElement, image: HTMLImageElement, marks: Mark[], region: Rect, scale: number, white: boolean): void {
  canvas.width = Math.max(1, Math.round(region.width * scale));
  canvas.height = Math.max(1, Math.round(region.height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: false });
  if (!context) throw new Error("No canvas.");
  if (white) { context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height); }
  context.imageSmoothingQuality = "high";
  context.drawImage(image, region.x, region.y, region.width, region.height, 0, 0, canvas.width, canvas.height);
  for (const mark of marks) if (mark.kind === "blur") drawBlur(context, mark.rect, region, scale, Math.max(image.naturalWidth, image.naturalHeight));
}

/** Makes `context` count in pixels of the original picture. */
export const place = (context: CanvasRenderingContext2D, region: Rect, scale: number) =>
  context.setTransform(scale, 0, 0, scale, -region.x * scale, -region.y * scale);

/** This device cannot write pictures of a format. */
export class UnwritableType extends Error {}

/** The edited picture's bytes at full size, or null when this device cannot draw one that large. */
export async function exportPicture(image: HTMLImageElement, picture: Picture, type: PictureType): Promise<Uint8Array | null> {
  const region = picture.crop ?? { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight };
  const canvas = document.createElement("canvas");
  drawBase(canvas, image, picture.marks, region, 1, type === "image/jpeg");
  const context = canvas.getContext("2d")!;
  place(context, region, 1);
  for (const mark of picture.marks) drawMark(context, mark);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.92));
  // Its memory goes at once, not when the garbage is next collected.
  canvas.width = canvas.height = 0;
  // A browser that cannot write a format writes a PNG and says so.
  if (blob && blob.type !== type) throw new UnwritableType(type);
  return blob && new Uint8Array(await blob.arrayBuffer());
}
