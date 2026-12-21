import { useEffect, useRef } from "react";
import { t } from "./i18n";
import { drawDiagram } from "./mermaid-draw";
import { word } from "./mermaid-fields";
import { KINDS } from "./mermaid-kinds";
import type { Kind } from "./mermaid-parts";

/** Every kind of diagram, each with its picture. Picking one starts from it. */
export function MermaidGallery({ replaces, onPick, onCancel }: { replaces: boolean; onPick: (template: string) => void; onCancel: () => void }) {
  const groups = [...new Set(KINDS.map((kind) => kind.group))];
  return <div className="mermaid-gallery" data-mermaid-gallery-list>
    <div className="mb-row mb-wrap"><h3>{t("mermaid.pickKind", "What do you want to draw?")}</h3><span className="mb-grow" />
      <button type="button" className="btn" data-mermaid-gallery-back onClick={onCancel}>{t("mermaid.pickBack", "Back")}</button></div>
    <p className="mermaid-hint">{replaces ? t("mermaid.pickReplaces", "The example you pick replaces the diagram you have. Undo brings it back.")
      : t("mermaid.pickHint", "Pick an example and change it. You do not need to know Mermaid.")}</p>
    {groups.map((group) => <section key={group}><h4>{word(group)}</h4><div className="mermaid-kinds">
      {KINDS.filter((kind) => kind.group === group).map((kind) => <button type="button" key={kind.id} data-mermaid-template={kind.id} onClick={() => onPick(kind.template)}>
        <Thumbnail kind={kind} /><strong>{word(kind.name)}</strong><small>{word(kind.about)}</small></button>)}
    </div></section>)}
  </div>;
}

/** The kind's own example, drawn when it comes into view. */
function Thumbnail({ kind }: { kind: Kind }) {
  const frame = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const target = frame.current!;
    let current = true;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      drawDiagram(kind.template, getComputedStyle(target).fontFamily).then((svg) => { 
        if (!current) return;
        svg.removeAttribute("width");
        svg.removeAttribute("height");
        svg.style.maxWidth = "100%";
        svg.style.width = "100%";
        svg.style.height = "108px";
        target.replaceChildren(svg);
      }, () => undefined);
    }, { rootMargin: "200px" });
    seen.observe(target);
    return () => { current = false; seen.disconnect(); };
  }, [kind]);
  return <span ref={frame} className="mermaid-thumb" aria-hidden="true" />;
}
