import { renderAsync } from "pele/lazy";

// The strict content security policy (`style-src 'self'`) refuses style
// attributes in markup parsed into the page, and Pele's SVG carries some.
// So the SVG is parsed apart from the page, scripts, event handlers, and
// outside links are dropped, and each style attribute is applied through
// the CSSOM, which the policy allows in every engine. (Chromium also lets
// attributes of imported nodes through; the web checks watch for any
// violation.) Colors come from the theme (`--pele-*` in
// ui.css).

const DROP = new Set(["script", "foreignobject", "iframe", "object", "embed"]);

/** The SVG text as page nodes, without anything that runs or loads. */
export function svgNode(markup: string): SVGSVGElement | null {
  const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.nodeName !== "svg" || parsed.getElementsByTagName("parsererror").length) return null;
  const styles: string[] = [];
  for (const element of [root, ...Array.from(root.querySelectorAll("*"))]) {
    if (DROP.has(element.nodeName.toLowerCase())) {
      element.remove();
      continue;
    }
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      if (name.startsWith("on") || ((name === "href" || name === "xlink:href") && !value.startsWith("#"))) {
        element.removeAttribute(attribute.name);
      }
    }
    styles.push(element.getAttribute("style") ?? "");
    element.removeAttribute("style");
  }
  const svg = document.importNode(root, true) as unknown as SVGSVGElement;
  // Elements kept, in the same document order as `styles`.
  const kept = [svg, ...Array.from(svg.querySelectorAll("*"))] as (SVGElement)[];
  kept.forEach((element, index) => {
    if (styles[index]) element.style.cssText = styles[index];
  });
  return svg;
}

let drawn = 0;
/** Draws a diagram, or throws the renderer's reason. Each picture has its own ids. */
export async function drawDiagram(code: string, font?: string): Promise<SVGSVGElement> {
  const { svg } = await renderAsync(code, { idPrefix: `mermaid-e${(drawn += 1)}-`, links: false, images: false, fontFamily: font });
  const node = svgNode(svg);
  if (!node) throw new Error("no picture");
  return node;
}

/** The words of a picture, or null when the text does not draw. */
export async function drawnWords(code: string): Promise<string | null> {
  try {
    const { svg } = await renderAsync(code, { links: false, images: false });
    return new DOMParser().parseFromString(svg, "image/svg+xml").documentElement.textContent ?? "";
  } catch {
    return null;
  }
}
