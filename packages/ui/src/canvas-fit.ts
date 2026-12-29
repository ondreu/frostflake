import { bounds, MIN_CARD, movedWith, type CanvasNode, type Corner, type Rect } from "./canvas.ts";
import { findInCard } from "./float-rooms.ts";

// A double click on a card's corner fits the card to what is in it. A card of
// words takes the width of its longest line, as far as it had that width, and
// the height of all its lines; a picture, a drawing, a canvas and a video take
// the height that belongs to their width; a group goes around its cards.

type Size = { width: number; height: number };

/** The tallest a card gets by itself: a long note stays a card that scrolls. */
const TALLEST = 1600;
/** The widest a long word makes a card. */
const WIDEST = 1200;
/** Room between a group and its cards, as a new group has it. */
const ROOM = 40;

/** A box of another size whose corner opposite `corner` stays where it is. */
export function anchored(box: Rect, corner: Corner, size: Size): Rect {
  const width = Math.max(MIN_CARD.width, Math.ceil(size.width));
  const height = Math.max(MIN_CARD.height, Math.ceil(size.height));
  return {
    x: corner === "nw" || corner === "sw" ? box.x + box.width - width : box.x,
    y: corner === "nw" || corner === "ne" ? box.y + box.height - height : box.y,
    width, height,
  };
}

/** The box around what stands in a group, or null for a group with nothing in it. */
export function groupFit(nodes: CanvasNode[], group: CanvasNode): Rect | null {
  const inside = movedWith(nodes, [group.id]);
  const box = bounds(nodes.filter((node) => node.id !== group.id && inside.has(node.id)));
  return box && { x: box.x - ROOM, y: box.y - ROOM, width: box.width + 2 * ROOM, height: box.height + 2 * ROOM };
}

/** What a picture is wide for each unit it is high, or null for no picture or one not yet read. */
function shapeOf(card: HTMLElement): { ratio: number; part: HTMLElement | SVGElement } | null {
  const image = card.querySelector<HTMLImageElement>(":scope > .canvas-image");
  if (image) return image.naturalWidth ? { ratio: image.naturalWidth / image.naturalHeight, part: image } : null;
  const video = findInCard<HTMLVideoElement>(card, ".canvas-media video", "video");
  if (video) return video.videoWidth ? { ratio: video.videoWidth / video.videoHeight, part: video } : null;
  const drawn = card.querySelector<SVGSVGElement>(":scope > .canvas-file-body > .canvas-mini, .canvas-file-body > .canvas-picture .drawing-picture > svg");
  const box = drawn?.viewBox.baseVal;
  if (drawn && box?.width && box.height) return { ratio: box.width / box.height, part: drawn };
  const player = card.querySelector<HTMLElement>(":is([data-web-embed$='youtube.com'], [data-web-embed='youtu.be']) > :is(iframe, .canvas-float-room)");
  return player && { ratio: 16 / 9, part: player };
}

/**
 * The size that fits a drawn card to what is in it, in canvas units; null for
 * something that has no size of its own, such as a web page. The card is
 * measured as it stands: its styles are changed for the moment and put back
 * before anything is painted.
 */
export function fitSize(element: HTMLElement): Size | null {
  const card = element.querySelector<HTMLElement>(":scope > .canvas-card");
  if (!card) return null;
  const now = { width: element.offsetWidth, height: element.offsetHeight };
  const shape = shapeOf(card);
  if (shape) {
    // Whatever is around the picture keeps its height.
    const width = shape.part instanceof SVGElement ? shape.part.parentElement!.clientWidth : shape.part.offsetWidth;
    const height = shape.part instanceof SVGElement ? shape.part.parentElement!.clientHeight : shape.part.offsetHeight;
    const pad = shape.part instanceof SVGElement ? padding(shape.part.parentElement!) : { x: 0, y: 0 };
    return { width: now.width, height: Math.min(TALLEST, now.height - (height - pad.y) + (width - pad.x) / shape.ratio) };
  }
  if (card.querySelector(":scope > .web-embed, :scope > .canvas-file-body iframe")) return null;
  const words = card.querySelector(":scope > .canvas-md");
  const before = element.getAttribute("style");
  const look = (width: string, most: string) => {
    Object.assign(element.style, { width, maxWidth: most, height: "auto" });
    // Widths come in whole units; the part cut off would break the longest line.
    return { width: element.offsetWidth + 1, height: element.offsetHeight };
  };
  element.classList.add("fitting");
  try {
    if (!words) return { width: now.width, height: Math.min(TALLEST, look(`${now.width}px`, "none").height) };
    // The longest word is never broken: a narrow card grows for it.
    element.classList.add("whole-words");
    const word = look("min-content", "none").width;
    element.classList.remove("whole-words");
    const most = Math.min(WIDEST, Math.max(now.width, word));
    const width = Math.min(most, look("max-content", `${most}px`).width);
    return { width, height: Math.min(TALLEST, look(`${width}px`, "none").height) };
  } finally {
    element.classList.remove("fitting", "whole-words");
    if (before === null) element.removeAttribute("style"); else element.setAttribute("style", before);
  }
}

function padding(element: HTMLElement) {
  const { paddingLeft, paddingRight, paddingTop, paddingBottom } = getComputedStyle(element);
  return { x: parseFloat(paddingLeft) + parseFloat(paddingRight), y: parseFloat(paddingTop) + parseFloat(paddingBottom) };
}
