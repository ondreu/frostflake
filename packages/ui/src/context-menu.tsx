import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { explorerMenuItems, menuPlacement, type ExplorerMenuCaps, type ExplorerMenuKind, type MenuPlacement } from "./context-menu-model.ts";
import { t } from "./i18n";

type At = { x: number; y: number };
type ExplorerRow = { kind: ExplorerMenuKind; path: string };

function capsFrom(root: HTMLElement | null, noteCount: number): ExplorerMenuCaps {
  const fallback: ExplorerMenuCaps = {
    canWrite: false, hasDrawing: false, hasBeside: false,
    noteCount, hasFolderWrite: false, hasDuplicate: false,
  };
  try { return { ...fallback, ...JSON.parse(root?.dataset.explorerCaps ?? "{}"), noteCount }; }
  catch { return fallback; }
}

/** The app's own right-click menu, so the webview never shows a browser menu.
 *  Explorer rows add their entries; other targets keep the editing entries. */
export function AppContextMenu() {
  const [at, setAt] = useState<At | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLElement | null>(null);
  const explorer = useRef<ExplorerRow | null>(null);

  // Measure the menu's natural size once per open, before paint, then place
  // it inside the viewport and above the phone dock. The scroll listener below
  // must ignore scrolling inside the menu itself.
  useLayoutEffect(() => {
    if (!at) { setPlacement(null); return; }
    const rect = menu.current?.getBoundingClientRect();
    const dock = document.querySelector<HTMLElement>(".phone-dock");
    const dockRect = dock?.getBoundingClientRect();
    const inset = dockRect && dockRect.height > 0 && dockRect.top < window.innerHeight
      ? Math.max(0, window.innerHeight - dockRect.top) + 8 : 0;
    setPlacement(menuPlacement(at,
      { width: window.innerWidth, height: window.innerHeight },
      { width: rect?.width ?? 240, height: rect?.height ?? 520 }, inset));
  }, [at]);

  useEffect(() => {
    const show = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("dialog") && !target.closest("[data-native-menu]")) return;
      event.preventDefault();
      row.current = target?.closest<HTMLElement>("[data-open-path]") ?? null;
      const note = target?.closest<HTMLElement>("[data-explorer-note]");
      const folder = target?.closest<HTMLElement>("[data-explorer-folder]");
      const empty = target?.closest<HTMLElement>("[data-explorer-empty]");
      explorer.current = note ? { kind: "note", path: note.dataset.explorerNote ?? "" }
        : folder ? { kind: "folder", path: folder.dataset.explorerFolder ?? "" }
          : empty ? { kind: "empty", path: "" } : null;
      setAt({ x: event.clientX, y: event.clientY });
    };
    const close = (event: Event) => {
      if (event instanceof PointerEvent && menu.current?.contains(event.target as Node)) return;
      if (event.type === "scroll" && menu.current?.contains(event.target as Node)) return;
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
  const place = placement ?? menuPlacement(at,
    { width: window.innerWidth, height: window.innerHeight }, { width: 240, height: 520 });
  const path = row.current?.dataset.openPath;
  const target = explorer.current;
  const root = target ? document.querySelector<HTMLElement>("[data-explorer-caps]") : null;
  const count = Number(target?.kind === "folder"
    ? Array.from(document.querySelectorAll<HTMLElement>("[data-explorer-folder]"))
      .find((element) => element.dataset.explorerFolder === target.path)?.dataset.noteCount ?? 0
    : 0);
  const entries = target ? explorerMenuItems(target.kind, capsFrom(root, Number.isFinite(count) ? count : 0)) : [];
  return createPortal(
    <div ref={menu} className="app-context-menu" role="menu" aria-label={t("common.contextMenu", "Context menu")}
      style={{ left: place.left, top: place.top, maxHeight: place.maxHeight,
        overflowY: place.scrollable ? "auto" : "visible" }}
      onContextMenu={(event) => event.preventDefault()}>
      {entries.length > 0 && <>
        {entries.map((entry) => <button key={entry.id} type="button" role="menuitem"
          data-explorer-command={entry.id} disabled={entry.disabled}
          style={entry.hint ? { flexDirection: "column", alignItems: "flex-start", gap: 2,
            height: "auto", minHeight: "var(--control-height)", paddingBlock: 4 } : undefined}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            window.dispatchEvent(new CustomEvent("pkm-explorer-command", {
              detail: { command: entry.id, path: target?.path ?? "" },
            }));
            setAt(null);
          }}><span>{entry.label}</span>{entry.hint && <small className="menu-hint"
            style={{ display: "block", opacity: 0.75, fontSize: 11, lineHeight: 1.2, whiteSpace: "normal" }}>{entry.hint}</small>}</button>)}
        <span className="menu-divider" role="separator" />
      </>}
      {path && !target && <>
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
