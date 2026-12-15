import { useEffect, useRef, useState } from "react";
import { renderAsync } from "pele/lazy";
import { FullScreen } from "./fullscreen";
import { Icon } from "./icons";
import { t } from "./i18n";
import { MermaidEditor, type MermaidEditorApi } from "./mermaid-editor";

// A Mermaid diagram drawn by Pele (https://pele.run, the Obsidian team's
// renderer: every Mermaid 12.1 diagram type, no runtime dependencies), each
// diagram type loaded only when a note uses it. Its block has an Edit source action.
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

export function MermaidDiagram({ code, id, editor, autoOpen, onAutoOpened }: {
  code: string; id: string; editor?: MermaidEditorApi;
  autoOpen?: boolean; onAutoOpened?: () => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<Drawn>(null);
  const [open, setOpen] = useState(false);
  async function openVisual() {
    if (!editor) return;
    const result = await editor.host.mermaidModel?.(editor.source, editor.index);
    const fence = result?.fences.find((item) => item.index === editor.index);
    if (fence?.kind === "flowchart") setOpen(true);
    else {
      editor.status(t("mermaid.visualUnsupported",
        "The visual editor supports flowcharts. The source of this diagram is open and unchanged."));
      requestAnimationFrame(() => editor.openSource());
    }
  }
  useEffect(() => {
    if (!autoOpen) return;
    void openVisual();
    onAutoOpened?.();
    // The request is one-shot; clearing it must not reopen the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpen]);

  useEffect(() => {
    let current = true;
    setDrawn(null);
    const font = frame.current ? getComputedStyle(frame.current).fontFamily : undefined;
    renderAsync(code, { idPrefix: `mermaid-${id}-`, links: false, images: false, fontFamily: font })
      .then(({ svg }) => {
        const node = svgNode(svg);
        if (current) setDrawn(node ? { svg: node } : { error: t("mermaid.failed", "The diagram could not be drawn.") });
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
      {drawn === null && <p role="status" className="diagram-note">{t("mermaid.loading", "Rendering diagram…")}</p>}
      {error && code.trim() && <p className="diagram-note" role="status">{error}</p>}
      <div ref={frame} className="mermaid-frame" role={error ? undefined : "img"}
        aria-label={error ? undefined : t("mermaid.diagram", "Diagram: {type}", { type: code.trim().split("\n")[0] })} hidden={Boolean(error)} />
      {error && <pre><code>{code}</code></pre>}
      <details className="diagram-options">
        <summary className="icobtn" aria-label={t("mermaid.options", "Diagram options")}><Icon name="dots" /></summary>
        {editor && <button type="button" className="menu-action" data-mermaid-visual
          onClick={() => {
            const summary = document.activeElement?.closest("details");
            if (summary && "open" in summary) (summary as HTMLDetailsElement).open = false;
            void openVisual();
          }}><Icon name="drawing" /> {t("mermaid.visualEditor", "Visual editor")}</button>}
        <button type="button" className="menu-action" data-mermaid-source-edit onClick={() => editor?.openSource()}>
          <Icon name="file" /> {t("mermaid.editSource", "Edit source")}</button>
      </details>
      {open && editor && <FullScreen title={t("mermaid.visualEditor", "Visual diagram editor")} onClose={() => setOpen(false)}>
        <MermaidEditor api={editor} onClose={() => setOpen(false)} />
      </FullScreen>}
    </figure>
  );
}

function describe(error: unknown): string {
  const failure = error as { code?: string; message?: string } | null;
  switch (failure?.code) {
    case "unsupported-diagram": return t("mermaid.unsupported", "This kind of diagram is not supported; its text is shown.");
    case "limit": return t("mermaid.limit", "This diagram is too large to draw; its text is shown.");
    case "syntax": case "semantic":
      return t("mermaid.syntax", "The diagram has a mistake, so its text is shown: {reason}.", {
        reason: (failure.message ?? t("mermaid.unreadable", "it could not be read")).split("\n")[0].replace(/[.:]$/, ""),
      });
    default: return t("mermaid.failedWithSource", "The diagram could not be drawn; its text is shown.");
  }
}