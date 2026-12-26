import { useEffect, useId, useRef, useState } from "react";
import { renderAsync } from "pele/lazy";
import { Icon } from "./icons";
import { t } from "./i18n";
import { svgNode } from "./mermaid-draw";
import { SavePicture } from "./mermaid-save";
import { MermaidDialog, type MermaidEditorApi } from "./mermaid-editor";

// A Mermaid diagram drawn by Pele (https://pele.run, the Obsidian team's
// renderer: every Mermaid 12.1 diagram type, no runtime dependencies), each
// diagram type loaded only when a note uses it. Its block has an Edit source action.
//
// The picture is made safe for the page in mermaid-draw.ts.

type Drawn = { svg: SVGSVGElement } | { error: string } | null;

export function MermaidDiagram({ code, id, editor, autoOpen, onAutoOpened }: {
  code: string; id: string; editor?: MermaidEditorApi;
  autoOpen?: boolean; onAutoOpened?: () => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  // The same diagram can stand on a page twice: in a note and in an embed of it.
  const own = useId().replace(/\W/g, "");
  const [drawn, setDrawn] = useState<Drawn>(null);
  const [open, setOpen] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!autoOpen) return;
    setOpen(true);
    onAutoOpened?.();
    // The request is one-shot; clearing it must not reopen the dialog.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpen]);

  useEffect(() => {
    let current = true;
    setDrawn(null);
    const font = frame.current ? getComputedStyle(frame.current).fontFamily : undefined;
    renderAsync(code, { idPrefix: `mermaid-${id}-${own}-`, links: false, images: false, fontFamily: font })
      .then(({ svg }) => {
        const node = svgNode(svg);
        if (current) setDrawn(node ? { svg: node } : { error: t("mermaid.failed", "The diagram could not be drawn.") });
      }, (error: unknown) => {
        if (current) setDrawn({ error: describe(error) });
      });
    return () => { current = false; };
  }, [code, id, own]);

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
      {(editor || !error) && <details className="diagram-options">
        <summary className="icobtn" aria-label={t("mermaid.options", "Diagram options")}><Icon name="dots" /></summary>
        <div className="diagram-menu">
        {editor && <button type="button" className="menu-action" data-mermaid-visual
          onClick={() => {
            const summary = document.activeElement?.closest("details");
            if (summary && "open" in summary) (summary as HTMLDetailsElement).open = false;
            setOpen(true);
          }}><Icon name="drawing" /> {t("mermaid.editDiagram", "Edit diagram")}</button>}
        {editor && <button type="button" className="menu-action" data-mermaid-source-edit onClick={() => editor.openSource()}>
          <Icon name="file" /> {t("mermaid.editSource", "Edit source")}</button>}
        {!error && <SavePicture code={code} onProblem={setProblem} />}
        </div>
      </details>}
      {problem && <p className="diagram-note" role="alert">{problem}</p>}
      {open && editor && <MermaidDialog api={editor} onClose={() => setOpen(false)} />}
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