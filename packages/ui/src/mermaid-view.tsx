import { useEffect, useRef, useState } from "react";
import { renderAsync } from "pele/lazy";

// A Mermaid diagram drawn by Pele (https://pele.run, the Obsidian team's
// renderer: every Mermaid 12.1 diagram type, no runtime dependencies), each
// diagram type loaded only when a note uses it. Click the figure to edit
// its text, as any block.
//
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

type Drawn = { svg: SVGSVGElement } | { error: string } | null;

export function MermaidDiagram({ code, id }: { code: string; id: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<Drawn>(null);

  useEffect(() => {
    let current = true;
    const font = frame.current ? getComputedStyle(frame.current).fontFamily : undefined;
    renderAsync(code, { idPrefix: `mermaid-${id}-`, links: false, images: false, fontFamily: font })
      .then(({ svg }) => {
        const node = svgNode(svg);
        if (current) setDrawn(node ? { svg: node } : { error: "The diagram could not be drawn." });
      }, (error: unknown) => {
        if (current) setDrawn({ error: describe(error) });
      });
    return () => { current = false; };
  }, [code, id]);

  useEffect(() => {
    const target = frame.current;
    if (!target) return;
    target.replaceChildren(...(drawn && "svg" in drawn ? [drawn.svg] : []));
  }, [drawn]);

  const error = drawn && "error" in drawn ? drawn.error : null;
  return (
    <figure className={error ? "u-code" : "mermaid"} aria-busy={drawn === null}>
      {error && <figcaption>mermaid</figcaption>}
      {error && code.trim() && <p className="diagram-note">{error}</p>}
      <div ref={frame} className="mermaid-frame" role={error ? undefined : "img"}
        aria-label={error ? undefined : `Diagram: ${code.trim().split("\n")[0]}`} hidden={Boolean(error)} />
      {error && <pre><code>{code}</code></pre>}
    </figure>
  );
}

function describe(error: unknown): string {
  const failure = error as { code?: string; message?: string } | null;
  switch (failure?.code) {
    case "unsupported-diagram": return "This kind of diagram is not supported; its text is shown.";
    case "limit": return "This diagram is too large to draw; its text is shown.";
    case "syntax": case "semantic":
      return `The diagram has a mistake, so its text is shown: ${(failure.message ?? "it could not be read").split("\n")[0].replace(/[.:]$/, "")}.`;
    default: return "The diagram could not be drawn; its text is shown.";
  }
}
