import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  editingMenuGroups, explorerMenuItems, linkMenuItems, menuPlacement, scrollClosesMenu, tabMenuItems,
  type ExplorerMenuCaps, type ExplorerMenuItem, type ExplorerMenuKind, type MenuPlacement, type TabMenuCaps,
} from "./context-menu-model.ts";
import type { AgentProps } from "./agent-dock";
import { openAi } from "./ai-open";
import { useAiVisible, useSkills } from "./ai-view";
import { linkShapes } from "./link-shapes";
import { Icon, type IconName } from "./icons";
import { SheetMenu, type SheetItem } from "./phone-sheet";
import { noteLabel } from "./search-view.ts";
import { t } from "./i18n";

type At = { x: number; y: number };
type ExplorerRow = { kind: ExplorerMenuKind; path: string };
type TabTarget = { id: string; path: string; kind: "document" | "view"; total: number; index: number };
type LinkTarget = { target: string; element: HTMLElement };

function capsFrom(root: HTMLElement | null, noteCount: number | null): ExplorerMenuCaps {
  const fallback: ExplorerMenuCaps = {
    canWrite: false, hasDrawing: false, hasBeside: false,
    noteCount, hasFolderWrite: root?.dataset.explorerFolderWrite === "true", hasDuplicate: false,
  };
  try { return { ...fallback, ...JSON.parse(root?.dataset.explorerCaps ?? "{}"), noteCount }; }
  catch { return fallback; }
}

function tabCapsFrom(root: HTMLElement | null, tab: TabTarget): TabMenuCaps {
  const caps = capsFrom(root, 0);
  return {
    canWrite: caps.canWrite,
    hasRename: caps.canWrite,
    hasTrash: caps.canWrite,
    // Tabs have no pin state today: hide an action that truly does not apply.
    hasPin: false,
    othersCount: Math.max(0, tab.total - 1),
    rightCount: Math.max(0, tab.total - tab.index - 1),
  };
}

/** Selecting the row is the Explorer's own path: clicking the row sets its
 *  selection and the open note expands its ancestors. Nothing is written. */
function revealInExplorer(path: string) {
  const row = document.querySelector<HTMLElement>(`[data-explorer-note="${CSS.escape(path)}"]`);
  if (row) {
    row.scrollIntoView({ block: "nearest" });
    row.click();
    return;
  }
  window.dispatchEvent(new CustomEvent("pkm-explorer-command", {
    detail: { command: "open", path },
  }));
}

const SHEET_ICONS: Record<string, IconName | undefined> = {
  open: "file", openLink: "link", rename: "type", duplicate: "file", copyPath: "link", copyLink: "link", delete: "trash", newNoteHere: "file", newNote: "file",
  newFolderHere: "folder", embed: "file", card: "panel", newFolder: "folder", newDrawing: "drawing", close: "x", reveal: "folder",
};

/** The app's own right-click menu, so the webview never shows a browser menu.
 *  Explorer rows, tabs and links add their entries; other targets keep the
 *  editing entries. */
export function AppContextMenu({ agent }: { agent?: AgentProps } = {}) {
  const [at, setAt] = useState<At | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  /** Counts how often its skills were shown or hidden, to measure it again. */
  const [grown, setGrown] = useState(0);
  const menu = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLElement | null>(null);
  const explorer = useRef<ExplorerRow | null>(null);
  const tab = useRef<TabTarget | null>(null);
  const link = useRef<LinkTarget | null>(null);
  // Editing Undo means text inside an editor and a named Explorer action
  // everywhere else; the right-click target decides which one this menu is.
  const editorFocus = useRef(false);
  const openedAt = useRef(0);
  /** Text selected in the note under the pointer; null outside a note. */
  const selected = useRef<string | null>(null);

  // Measure the menu's natural size once per open, before paint, then place it
  // inside the viewport and above the phone dock. scrollHeight keeps a capped
  // menu from shrinking the measurement on the next open. The scroll listener
  // below must ignore scrolling inside the menu itself.
  useLayoutEffect(() => {
    if (!at) { setPlacement(null); return; }
    const rect = menu.current?.getBoundingClientRect();
    const dock = document.querySelector<HTMLElement>(".phone-dock");
    const dockRect = dock?.getBoundingClientRect();
    const inset = dockRect && dockRect.height > 0 && dockRect.top < window.innerHeight
      ? Math.max(0, window.innerHeight - dockRect.top) + 8 : 0;
    setPlacement(menuPlacement(at,
      { width: window.innerWidth, height: window.innerHeight },
      { width: rect?.width ?? 240, height: Math.max(rect?.height ?? 520, menu.current ? menu.current.scrollHeight + menu.current.offsetHeight - menu.current.clientHeight : 0) }, inset));
  }, [at, grown]);

  useEffect(() => {
    const show = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("dialog") && !target.closest("[data-native-menu]")) return;
      // A touch drag suppresses the browser's own long-press context menu;
      // the gesture opens this menu itself on release in place.
      const explorerRoot = target?.closest<HTMLElement>("[data-explorer-caps]");
      // Still prevent the browser menu: returning alone leaves Android's own
      // long-press menu on screen under our drag/gesture menu.
      // During the hold the browser's own long-press menu must not appear;
      // after release our synthetic menu and a later native copy are the same
      // menu, so no time-based suppression is needed.
      if (explorerRoot?.dataset.touchDrag === "active") { event.preventDefault(); return; }
      editorFocus.current = !!target?.closest('.ProseMirror, [contenteditable="true"], [contenteditable=""], textarea, input, select, .doc-scroll');
      event.preventDefault();
      row.current = target?.closest<HTMLElement>("[data-open-path]") ?? null;
      const note = target?.closest<HTMLElement>("[data-explorer-note]");
      const folder = target?.closest<HTMLElement>("[data-explorer-folder]");
      const empty = target?.closest<HTMLElement>("[data-explorer-empty]");
      explorer.current = note ? { kind: "note", path: note.dataset.explorerNote ?? "" }
        : folder ? { kind: "folder", path: folder.dataset.explorerFolder ?? "" }
          : empty ? { kind: "empty", path: "" } : null;
      const tabEl = target?.closest<HTMLElement>("[data-workspace-tab]");
      tab.current = tabEl ? {
        id: tabEl.dataset.workspaceTab ?? "",
        path: tabEl.dataset.tabPath ?? "",
        kind: tabEl.dataset.tabPath ? "document" : "view",
        total: Number(tabEl.dataset.tabTotal ?? 1),
        index: Number(tabEl.dataset.tabIndex ?? 0),
      } : null;
      const linkEl = target?.closest<HTMLElement>("[data-menu-link], a[href], button.wikilink, button.base-wikilink");
      const linkTarget = linkEl?.dataset.menuLink ?? linkEl?.getAttribute("title") ?? linkEl?.getAttribute("href") ?? "";
      link.current = linkEl && linkTarget ? { target: linkTarget, element: linkEl } : null;
      openedAt.current = performance.now();
      const field = target?.closest("textarea");
      const inNote = !!target?.closest(".ProseMirror, textarea[data-markdown-source]");
      selected.current = !inNote ? null : field ? field.value.slice(field.selectionStart, field.selectionEnd) : window.getSelection()?.toString() ?? "";
      setAt({ x: event.clientX, y: event.clientY });
    };
    const close = (event: Event) => {
      if (event instanceof PointerEvent && menu.current?.contains(event.target as Node)) return;
      if (event.type === "scroll" && menu.current?.contains(event.target as Node)) return;
      // The phone's sheet closes itself: outside tap, swipe, back.
      if ((event.target as HTMLElement | null)?.closest?.(".phone-sheet-layer")) return;
      // Focusing a right-clicked row near the panel's edge scrolls it into
      // view just after the menu opens; that scroll must not close the menu.
      if (event.type === "scroll" && !scrollClosesMenu(openedAt.current, performance.now())) return;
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
  const place = placement ?? menuPlacement(at,
    { width: window.innerWidth, height: window.innerHeight }, { width: 240, height: 520 });
  const path = row.current?.dataset.openPath;
  const target = explorer.current;
  const root = target ? document.querySelector<HTMLElement>("[data-explorer-caps]") : null;
  const known = target?.kind === "folder"
    ? Array.from(document.querySelectorAll<HTMLElement>("[data-explorer-folder]"))
      .find((element) => element.dataset.explorerFolder === target.path)?.dataset.noteCount
    : undefined;
  const count = known === undefined ? null : Number(known);
  const clickedTab = tab.current;
  const clickedLink = link.current;
  const shapes = (clickedLink && linkShapes.get(clickedLink.element)?.().filter((item) => !item.checked)) || [];
  const entries: ExplorerMenuItem[] = clickedTab ? tabMenuItems(clickedTab.kind, tabCapsFrom(
    document.querySelector<HTMLElement>("[data-explorer-caps]"), clickedTab))
    : clickedLink ? [...linkMenuItems(), ...shapes.map(({ id, label }) => ({ id: id!, label, disabled: false }))]
      : target ? explorerMenuItems(target.kind, capsFrom(root, Number.isFinite(count) ? count : null)) : [];
  const runEntry = (command: string) => {
    if (clickedTab) {
      if (command === "copyPath") void navigator.clipboard?.writeText(clickedTab.path);
      else if (command === "reveal") revealInExplorer(clickedTab.path);
      else if (command === "rename" || command === "delete") {
        window.dispatchEvent(new CustomEvent("pkm-explorer-command", {
          detail: { command, path: clickedTab.path },
        }));
      } else {
        window.dispatchEvent(new CustomEvent("pkm-tab-command", {
          detail: { command, id: clickedTab.id, path: clickedTab.path },
        }));
      }
    } else if (clickedLink) {
      const shape = shapes.find(({ id }) => id === command);
      if (shape) shape.run!();
      else if (command === "openLink") clickedLink.element.click();
      else if (command === "openLinkBeside") {
        window.dispatchEvent(new CustomEvent("pkm-menu-link-command", {
          detail: { command, target: clickedLink.target },
        }));
      } else if (command === "copyLink") void navigator.clipboard?.writeText(clickedLink.target);
    } else if (target) {
      window.dispatchEvent(new CustomEvent("pkm-explorer-command", {
        detail: { command, path: target.path ?? "" },
      }));
    }
    setAt(null);
  };
  // On the phone a row's actions are a bottom sheet named after the row; text keeps the small menu.
  if (document.querySelector(".phone-shell") && (entries.length > 0 || path)) {
    const of = target?.path || clickedTab?.path || clickedLink?.target || path || "";
    const undo = target ? document.querySelector<HTMLElement>("[data-explorer-caps]")?.dataset.explorerUndoLabel : "";
    const items: SheetItem[] = [
      ...entries.map((entry): SheetItem => ({ id: entry.id, label: entry.label, icon: SHEET_ICONS[entry.id], hint: entry.hint, disabled: entry.disabled,
        danger: entry.id === "delete", onSelect: () => runEntry(entry.id) })),
      ...(!entries.length && path ? [
        { id: "open", label: t("common.open", "Open"), icon: "file" as const, onSelect: () => { row.current?.click(); setAt(null); } },
        { id: "copyPath", label: t("common.copyPath", "Copy path"), icon: "link" as const, onSelect: () => { void navigator.clipboard?.writeText(path); setAt(null); } },
      ] : []),
      ...(undo ? [{ id: "explorerUndo", label: undo, icon: "undo" as const, onSelect: () => { window.dispatchEvent(new CustomEvent("pkm-explorer-undo")); setAt(null); } }] : []),
    ].filter((item) => !(item.id === "openBeside" || item.id === "openLinkBeside"));
    return <SheetMenu title={of ? noteLabel(of) : undefined} label={t("common.contextMenu", "Context menu")} items={items} onClose={() => setAt(null)} />;
  }
  return createPortal(
    <div ref={menu} className="app-context-menu" role="menu" aria-label={t("common.contextMenu", "Context menu")}
      style={{ left: place.left, top: place.top, maxHeight: place.maxHeight, overflowY: "auto" }}
      onContextMenu={(event) => event.preventDefault()}>
      {entries.length > 0 && <>
        {entries.map((entry) => <button key={entry.id} type="button" role="menuitem"
          data-menu-command={entry.id} data-explorer-command={clickedTab ? undefined : entry.id}
          aria-label={entry.label} aria-keyshortcuts={entry.shortcut}
          disabled={entry.disabled}
          style={entry.hint ? { flexDirection: "column", alignItems: "flex-start", gap: 2,
            height: "auto", minHeight: "var(--control-height)", paddingBlock: 4 } : undefined}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => runEntry(entry.id)}>
          <span className="menu-entry-label"><span>{entry.label}</span>
            {entry.shortcut && <kbd className="menu-shortcut">{entry.shortcut}</kbd>}</span>
          {entry.hint && <small className="menu-hint"
            style={{ display: "block", opacity: 0.75, fontSize: 11, lineHeight: 1.2, whiteSpace: "normal" }}>{entry.hint}</small>}</button>)}
      </>}
      {path && !target && !clickedTab && !clickedLink && <>
        <button type="button" role="menuitem" aria-label={t("common.open", "Open")}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => { row.current?.click(); setAt(null); }}>{t("common.open", "Open")}</button>
        <button type="button" role="menuitem" aria-label={t("common.copyPath", "Copy path")}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => { void navigator.clipboard?.writeText(path); setAt(null); }}>{t("common.copyPath", "Copy path")}</button>
      </>}
      <span className="menu-divider" role="separator" data-menu-divider="app-editing" />
      {editingMenuGroups({
        undoLabel: editorFocus.current ? "" : document.querySelector<HTMLElement>("[data-explorer-caps]")?.dataset.explorerUndoLabel ?? "",
        editorFocus: editorFocus.current,
      }).map((group, index) => <Fragment key={index}>
        {index > 0 && <span className="menu-divider" role="separator" data-menu-divider="undo-cut" />}
        {group.map((row) => <button key={row.id} type="button" role="menuitem"
          data-menu-command={row.id} aria-label={row.label}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => {
            if (row.id === "explorerUndo") {
              window.dispatchEvent(new CustomEvent("pkm-explorer-undo"));
            } else {
              run(row.id as Parameters<typeof run>[0]);
            }
            setAt(null);
          }}>{row.label}</button>)}
      </Fragment>)}
      {agent && selected.current !== null && /\.md$/i.test(agent.notePath ?? "") && <SkillRows agent={agent} selection={selected.current} onGrow={() => setGrown((count) => count + 1)} onClose={() => setAt(null)} />}
    </div>,
    document.body,
  );
}

/** The user's skills, on the selected text or else on the whole note. Nothing for people without AI or skills. */
function SkillRows({ agent, selection, onGrow, onClose }: { agent: AgentProps; selection: string; onGrow: () => void; onClose: () => void }) {
  const skills = useSkills(agent.host);
  const answers = useAiVisible(agent.host);
  const [open, setOpen] = useState(false);
  if (!answers || !skills.length) return null;
  const choose = (run: () => void) => { onClose(); run(); };
  return <>
    <span className="menu-divider" role="separator" />
    <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open} data-menu-command="skills" onPointerDown={(event) => event.preventDefault()} onClick={() => { setOpen(!open); onGrow(); }}>
      <span className="menu-entry-label"><span>{t("ai.skills", "Skills")}</span><Icon name="chevron" className={open ? "menu-open" : ""} /></span></button>
    {open && <div role="group" className="menu-nested" aria-label={selection.trim() ? t("skills.onSelection", "Run on the selected text") : t("skills.onNote", "Run on this note")}>
      <small>{selection.trim() ? t("skills.onSelection", "Run on the selected text") : t("skills.onNote", "Run on this note")}</small>
      {skills.slice(0, 12).map((skill) => <button key={skill.path} type="button" role="menuitem" title={skill.description} onPointerDown={(event) => event.preventDefault()}
        onClick={() => choose(() => openAi({ skill: skill.name, ...(selection.trim() ? { selection } : {}) }))}>{skill.name}</button>)}
      <button type="button" role="menuitem" onPointerDown={(event) => event.preventDefault()} onClick={() => choose(() => openAi({ page: "skills" }))}>{t("skills.edit", "Edit skills…")}</button>
    </div>}
  </>;
}
