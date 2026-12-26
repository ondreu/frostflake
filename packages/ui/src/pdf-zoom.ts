// The paper is laid out at its own size, one CSS pixel for each pixel of the
// page. Some engines (WebKitGTK on a usual screen) round the width of every
// letter to a whole screen pixel, which spreads small text unevenly. There the
// paper is laid out much larger with CSS `zoom`, so that the rounding is too
// small to see. Boxes read from the page come back magnified; everything that
// measures the paper reads them through here. Computed styles are not magnified;
// inside an SVG, which is not magnified itself, WebKit even gives them too small.

export const paper = { zoom: 1, svg: 1 };
/** A length from the computed style of something inside an SVG. */
export const drawnLength = (value: string) => parseFloat(value) * paper.svg;
export const layoutZoom = () => paper.zoom;
const LARGE = 8;

export type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number };
const shrink = ({ left, top, right, bottom, width, height }: DOMRect): Box => {
  const by = paper.zoom;
  return { left: left / by, top: top / by, right: right / by, bottom: bottom / by, width: width / by, height: height / by };
};
export const boxOf = (of: Element | Range): Box => shrink(of.getBoundingClientRect());
export const boxesOf = (of: Element | Range): Box[] => Array.from(of.getClientRects(), shrink);

/** Finds out whether this window rounds the letters. The fonts of the paper have to be loaded. */
export function chooseZoom(): void {
  const width = (zoom: number) => {
    const line = document.createElement("span");
    line.style.cssText = `position:fixed;left:-9999px;top:0;white-space:pre;font:400 13.3px "Frostflake Print";text-rendering:geometricPrecision;zoom:${zoom}`;
    line.textContent = "Never trust ice you have not measured yourself, today; it illustrates little.";
    document.body.append(line);
    const found = line.getBoundingClientRect().width / zoom;
    line.remove();
    return found;
  };
  const usual = width(1), exact = width(LARGE);
  paper.zoom = Math.abs(usual / exact - 1) > .0015 ? LARGE : 1;
  const holder = document.createElement("div");
  holder.style.cssText = `position:fixed;left:-9999px;top:0;zoom:${paper.zoom}`;
  holder.innerHTML = '<svg width="16" height="16" viewBox="0 0 16 16"><text style="font-size:16px">x</text></svg>';
  document.body.append(holder);
  paper.svg = 16 / (parseFloat(getComputedStyle(holder.querySelector("text")!).fontSize) || 16);
  holder.remove();
}
