import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { t } from "./i18n";

type At = { x: number; y: number };

/** The app's own right-click menu, so the webview never shows a browser menu. */
export function AppContextMenu() {
  const [at, setAt] = useState<At | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const show = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("dialog") && !target.closest("[data-native-menu]")) return;
      event.preventDefault();
      row.current = target?.closest<HTMLElement>("[data-open-path]") ?? null;
      setAt({ x: event.clientX, y: event.clientY });
    };
    const close = (event: Event) => {
      if (event instanceof PointerEvent && menu.current?.contains(event.target as Node)) return;
      setAt(null);
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setAt(null); };
    window.addEventListener("contextmenu", show);
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("contextmenu", show);
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", key);
    };
  }, []);

  if (!at) return null;
  const run = (command: "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll") => {
    const selection = window.getSelection();
    try {
      if (command === "selectAll") {
        const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
        if (active && typeof active.select === "function") active.select();
        else if (selection) {
          const range = document.createRange();
          range.selectNodeContents(document.activeElement ?? document.body);
          selection.removeAllRanges();
          selection.addRange(range);
        }
      } else if (command === "paste") {
        void navigator.clipboard?.readText().then((text) => {
          const field = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
          if (field && typeof field.setRangeText === "function") {
            field.setRangeText(text, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, "end");
          } else {
            document.execCommand("insertText", false, text);
          }
        }, () => { /* Clipboard permission refused. */ });
      } else {
        document.execCommand(command);
      }
    } catch { /* The webview may refuse clipboard commands. */ }
    setAt(null);
  };
  const item = (label: string, command: Parameters<typeof run>[0], disabled = false) =>
    <button type="button" role="menuitem" disabled={disabled} onPointerDown={(event) => event.preventDefault()}
      onClick={() => run(command)}>{label}</button>;
  const left = Math.max(8, Math.min(at.x, window.innerWidth - 220));
  const top = Math.max(8, Math.min(at.y, window.innerHeight - 240));
  const path = row.current?.dataset.openPath;
  return createPortal(
    <div ref={menu} className="app-context-menu" role="menu" aria-label={t("common.contextMenu", "Context menu")}
      style={{ left, top }} onContextMenu={(event) => event.preventDefault()}>
      {path && <>
        <button type="button" role="menuitem" onPointerDown={(event) => event.preventDefault()}
          onClick={() => { row.current?.click(); setAt(null); }}>{t("common.open", "Open")}</button>
        <button type="button" role="menuitem" onPointerDown={(event) => event.preventDefault()}
          onClick={() => { void navigator.clipboard?.writeText(path); setAt(null); }}>{t("common.copyPath", "Copy path")}</button>
        <span className="menu-divider" role="separator" />
      </>}
      {item(t("common.undo", "Undo"), "undo")}
      {item(t("common.redo", "Redo"), "redo")}
      <span className="menu-divider" role="separator" />
      {item(t("common.cut", "Cut"), "cut")}
      {item(t("common.copy", "Copy"), "copy")}
      {item(t("common.paste", "Paste"), "paste")}
      {item(t("common.selectAll", "Select all"), "selectAll")}
    </div>,
    document.body,
  );
}
