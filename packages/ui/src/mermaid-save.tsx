import type { MouseEvent } from "react";
import { Icon } from "./icons";
import { t } from "./i18n";

/** The two ways a diagram is saved as a picture, for a menu. */
export function SavePicture({ code, onProblem }: { code: string; onProblem: (message: string | null) => void }) {
  const save = (type: "png" | "svg") => (event: MouseEvent) => {
    event.currentTarget.closest("details")?.removeAttribute("open");
    onProblem(null);
    import("./mermaid-export").then(({ saveDiagram }) => saveDiagram(code, type))
      .catch(() => onProblem(t("mermaid.saveFailed", "The picture could not be saved. Check that the diagram draws, then try again.")));
  };
  return <>
    <button type="button" className="menu-action" data-mermaid-save="png" onClick={save("png")}><Icon name="image" /> {t("mermaid.savePng", "Save as PNG")}</button>
    <button type="button" className="menu-action" data-mermaid-save="svg" onClick={save("svg")}><Icon name="image" /> {t("mermaid.saveSvg", "Save as SVG")}</button>
  </>;
}
