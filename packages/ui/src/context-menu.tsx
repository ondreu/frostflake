import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  canRename, canTrash, explorerMenuItems, linkMenuItems, menuPlacement, objectRowItems, pickedMenuItems, scrollClosesMenu, tabMenuItems, textMenuGroups,
  type ExplorerMenuCaps, type ExplorerMenuItem, type MenuPlacement,
} from "./context-menu-model.ts";
import type { AgentProps } from "./agent-dock";
import { openAi } from "./ai-open";
import { useAiVisible, useSkills } from "./ai-view";
import { canPaste, copyPicture, pasteInto } from "./menu-clipboard";
import type { SelectedBytes } from "./ai-selection";
import { misspelledAt, type Misspelled } from "./spell-check.ts";
import { appMenu, EDIT_LINK_EVENT, embedMenus, linkShapes, openMenu, rowMenus, spokenFor, textMenus, thingMenus } from "./menu-targets";
import { Icon, type IconName } from "./icons";
import type { PopItem } from "./pop-menu";
import { SheetMenu, type SheetItem } from "./phone-sheet";
import { noteLabel } from "./search-view.ts";
import { linkName } from "./link-name";
import { shownLink } from "./note-names.ts";
import { t } from "./i18n";
import { linksFrom } from "./follow-link.ts";
import { isPlainNote } from "./share-copy.ts";

// The app's one right-click menu. What is under the pointer decides what is in
// it: a link, an embed, a tab, a file, text, a field or an empty place. Each
// says what it can do (menu-targets.ts); nothing else is listed. Tables in a
// note, tasks and the canvas have menus of their own and stop the event.

type Entry = Exclude<PopItem, "-"> & {
  id: string; shortcut?: string;
  /** An entry of the Explorer's, which tests and its own handler name so. */
  explorer?: boolean;
};
type Menu = {
  x: number; y: number;
  groups: Entry[][];
  /** Named on the phone, where the menu is a sheet; text keeps the small menu there too. */
  title?: string;
  sheet: boolean;
  /** Where it is drawn: over an open dialog, or over the page. */
  into: Element;
  /** What had the focus: it has it again before an entry runs. */
  focus: HTMLElement | null;
  /** Text selected in the note under the pointer; null outside a note's text. */
  selection: Picked | null;
};
/** The text a skill would run on, and how to find it in the note; no text means the whole note. */
type Picked = { text: string; before?: string; bytes?: () => Promise<SelectedBytes | null> };

const ICONS: Record<string, IconName | undefined> = {
  open: "file", openBeside: "panel", openLink: "link", openLinkBeside: "panel", rename: "type", copyPath: "link", copyLink: "link", editLink: "type", delete: "trash",
  newNoteHere: "file", newNote: "file", newFolderHere: "folder", newFolder: "folder", newDrawing: "drawing", close: "x", share: "people", reveal: "folder", showInFolder: "external",
  groupMove: "folder", groupCopy: "link", groupClear: "x", groupDelete: "trash", select: "checkbox",
  create: "plus", moveUp: "arrowUp", moveDown: "arrowDown", typeSettings: "gear",
  closeOthers: "x", closeToRight: "arrowRight", undo: "undo", redo: "redo", cut: "cut", copy: "copy", paste: "paste", selectAll: "checkbox",
};
const CONTROLS = "button, summary, label, select, option, a, [role='button'], [role='tab'], [role='menuitem'], [role='option'], [role='slider'], [role='separator'], input[type='checkbox'], input[type='radio'], input[type='range'], input[type='color'], input[type='file']";

const explorerRoot = () => document.querySelector<HTMLElement>("[data-explorer-caps]");
const copy = (text: string) => () => {
  void navigator.clipboard?.writeText(text).catch(() => appMenu.current?.say(t("common.copyFailed", "The clipboard could not be written.")));
};
/** "Show in folder", where the system has a file manager to show it in. */
const inFolder = (): ExplorerMenuItem[] => appMenu.current?.showInFolder ? [{ id: "showInFolder", label: t("embed.reveal", "Show in folder") }] : [];
const withFolder = (items: ExplorerMenuItem[]) => items.flatMap((item) => item.id === "copyPath" ? [item, ...inFolder()] : [item]);
/** "Share…", for a note where a link to it can be made. */
const canShare = (path: string) => !!appMenu.current?.share && isPlainNote(path);
const sharing = (path: string): ExplorerMenuItem[] => canShare(path) ? [{ id: "share", label: t("share.menu", "Share…") }] : [];
const share = (path: string) => () => appMenu.current?.share?.(path);
const showInFolder = (path: string) => () => appMenu.current?.showInFolder?.(path);
const send = (name: string, detail?: object) => () => { window.dispatchEvent(new CustomEvent(name, { detail })); };

function explorerCaps(noteCount: number | null): ExplorerMenuCaps {
  const fallback: ExplorerMenuCaps = { canWrite: false, hasDrawing: false, hasBeside: false, noteCount, hasFolderWrite: false, hasRename: false, hasTrash: false };
  try { return { ...fallback, ...JSON.parse(explorerRoot()?.dataset.explorerCaps ?? "{}"), noteCount }; }
  catch { return fallback; }
}

/** The file's row in the Explorer, where it can be seen. */
const explorerRow = (path: string) => {
  const row = document.querySelector<HTMLElement>(`[data-explorer-note="${CSS.escape(path)}"]`);
  // A closed side panel keeps its rows laid out, out of sight.
  return row?.checkVisibility({ visibilityProperty: true }) ? row : null;
};
/** Clicking the row is the Explorer's own way to select it; opening the file opens its folders. */
function reveal(path: string) {
  const row = explorerRow(path);
  if (!row) { send("pkm-explorer-command", { command: "open", path })(); return; }
  row.scrollIntoView({ block: "nearest" });
  row.click();
}

function of(items: ExplorerMenuItem[], run: (id: string) => () => void, explorer = false): Entry[] {
  return items.map((item) => ({ ...item, icon: ICONS[item.id], danger: item.id === "delete" || item.id === "groupDelete", explorer, run: run(item.id) }));
}
/** A bar's or a page's own list, split where it has its lines. */
function groupsOf(items: PopItem[]): Entry[][] {
  const groups: Entry[][] = [[]];
  for (const item of items) {
    if (item === "-") groups.push([]);
    else if (!item.disabled) groups[groups.length - 1].push({ ...item, id: item.id ?? item.label });
  }
  return groups.filter((group) => group.length > 0);
}

const fieldOf = (target: Element) => {
  const field = target.closest<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  return field && !field.matches(CONTROLS) ? field : null;
};
const selectedIn = (field: HTMLInputElement | HTMLTextAreaElement) => {
  // A number or a date field has no selection to read.
  try { return field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0); } catch { return ""; }
};
const command = (name: string) => () => { document.execCommand(name); };

function textGroups(target: Element): { groups: Entry[][]; selection: Picked | null } | null {
  const field = fieldOf(target);
  if (field) {
    if (field.disabled) return { groups: [], selection: null };
    const selected = selectedIn(field);
    const here = document.activeElement === field;
    return {
      groups: textMenuGroups({ pastes: canPaste(), editable: !field.readOnly, selected: selected !== "", readable: field.type !== "password", hasText: field.value !== "",
        canUndo: here && !field.readOnly && document.queryCommandEnabled("undo"), canRedo: here && !field.readOnly && document.queryCommandEnabled("redo") })
        .map((group) => of(group, (id) => id === "paste" ? () => void pasteInto(field) : id === "selectAll" ? () => { field.focus(); field.select(); } : command(id))),
      selection: field.matches("[data-markdown-source]") ? { text: selected, before: field.value.slice(0, field.selectionStart ?? 0) } : null,
    };
  }
  const page = target.closest<HTMLElement>(".ProseMirror");
  const chosen = window.getSelection();
  const words = chosen && !chosen.isCollapsed ? chosen.toString() : "";
  const text = page && spokenFor(textMenus, page)?.();
  if (page && text) {
    const editable = text.canWrite && page.isContentEditable;
    const selected = words !== "" && page.contains(chosen!.anchorNode);
    const groups = textMenuGroups({ pastes: canPaste(), editable, selected, readable: true, canUndo: !!text.undo, canRedo: !!text.redo, hasText: !!page.textContent })
      .map((group) => of(group, (id) => id === "undo" ? text.undo! : id === "redo" ? text.redo! : id === "paste" ? () => void pasteInto(page)
        : id === "selectAll" ? editable ? text.selectAll : () => chosen?.selectAllChildren(page) : command(id)));
    if (editable && selected) groups.push([
      { id: "format", icon: "type", label: t("menu.format", "Format"), items: ([
        ["strong", "bold", t("format.bold", "Bold")], ["em", "italic", t("format.italic", "Italic")], ["del", "strike", t("format.strike", "Strikethrough")],
        ["mark", "highlighter", t("format.highlight", "Highlight")], ["code", "code", t("format.inlineCode", "Inline code")],
      ] as const).map(([name, icon, label]) => ({ id: name, icon, label, checked: text.active.includes(name), run: () => text.mark(name) })) },
      ...(text.comment ? [{ id: "comment", icon: "comment" as const, label: t("comments.onSelection", "Comment on selection"), run: text.comment }] : []),
    ]);
    return { groups, selection: { text: selected ? words : text.blocks ?? "", bytes: text.selectedBytes } };
  }
  // Words of the app itself, or of an answer: they can be copied when they are selected.
  if (words && chosen!.getRangeAt(0).intersectsNode(target)) return { groups: [of([{ id: "copy", label: t("common.copy", "Copy") }], command)], selection: null };
  return null;
}

/** What the phone's menu is about: a link to a capture says its title too, though it names the file. */
const menuTitle = (named: string) => shownLink(named) === linkName(named) ? noteLabel(named) : shownLink(named);

/** Everything that opens a note names it: a row by its path, a link by its target. */
const NOTE_OPENER = "[data-open-path], [data-note-path]";
const openerPath = (element: HTMLElement) => element.dataset.openPath ?? element.dataset.notePath ?? "";
const INTERNAL_LINK = "[data-menu-link], button.wikilink";

/** Opens what is under the pointer in the side panel; null where that is no note, or there is no side panel. */
function besideOf(target: Element): (() => void) | null {
  const menu = appMenu.current;
  const opener = target.closest<HTMLElement>(`${NOTE_OPENER}, ${INTERNAL_LINK}`);
  // In the Explorer Ctrl and a click picks the row; Ctrl+Enter and the menu open it in the side panel.
  if (!menu || !opener || opener.matches("[data-explorer-note]")) return null;
  if (opener.matches(NOTE_OPENER)) {
    const path = openerPath(opener), open = menu.openBeside;
    return open && /\.md$/i.test(path) ? () => open(path) : null;
  }
  const address = opener.dataset.menuLink ?? opener.getAttribute("title") ?? "", open = menu.openLinkBeside;
  return open && address ? () => open(address, linksFrom(opener)) : null;
}

/** Opens what is under the pointer in a tab of its own, which stays behind; null where that is no file. */
function behindOf(target: Element): (() => void) | null {
  const menu = appMenu.current;
  const opener = target.closest<HTMLElement>(`${NOTE_OPENER}, ${INTERNAL_LINK}`);
  if (!menu?.openBehind || !opener) return null;
  if (opener.matches(NOTE_OPENER)) {
    const path = openerPath(opener);
    return path ? () => menu.openBehind!(path) : null;
  }
  const address = opener.dataset.menuLink ?? opener.getAttribute("title") ?? "";
  return address ? () => menu.openBehind!(address, true, linksFrom(opener)) : null;
}

/** What the menu says about the place under the pointer; null where there is nothing to say. */
function menuFor(target: Element): Pick<Menu, "groups" | "title" | "sheet" | "selection"> | null {
  const sheet = !!document.querySelector(".phone-shell");
  const chosen = window.getSelection();
  const copySelected: Entry[][] = chosen && !chosen.isCollapsed && chosen.getRangeAt(0).intersectsNode(target)
    ? [of([{ id: "copy", label: t("common.copy", "Copy") }], command)] : [];

  const thing = spokenFor(thingMenus, target)?.();
  if (thing) return { title: thing.title, sheet: window.matchMedia("(max-width: 820px)").matches, selection: null, groups: groupsOf(thing.items) };

  const tab = target.closest<HTMLElement>("[data-workspace-tab]");
  if (tab) {
    const id = tab.dataset.workspaceTab ?? "", path = tab.dataset.tabPath ?? "";
    const { rename, remove } = appMenu.current?.tab({ id, path }) ?? {};
    const beside = !sheet && /\.md$/i.test(path) ? appMenu.current?.moveBeside : undefined;
    const explorer = explorerRoot();
    const items = withFolder(tabMenuItems(path ? "document" : "view", {
      hasRename: !!rename, hasTrash: !!remove, hasReveal: !!explorer, hasBeside: !!beside, hasShare: canShare(path),
      othersCount: Math.max(0, Number(tab.dataset.tabTotal ?? 1) - 1),
      rightCount: Math.max(0, Number(tab.dataset.tabTotal ?? 1) - Number(tab.dataset.tabIndex ?? 0) - 1),
    }));
    return { title: path || tab.textContent?.trim() || undefined, sheet, selection: null, groups: [of(items, (entry) => {
      if (entry === "copyPath") return copy(path);
      if (entry === "showInFolder") return showInFolder(path);
      if (entry === "openBeside") return () => beside!(id);
      if (entry === "reveal") return () => reveal(path);
      if (entry === "share") return share(path);
      // In the tree where the row can be seen; else in the note's own dialog.
      if (entry === "rename") return explorerRow(path) ? send("pkm-explorer-command", { command: entry, path }) : rename!;
      if (entry === "delete") return explorer ? send("pkm-explorer-command", { command: entry, path }) : remove!;
      return send("pkm-tab-command", { command: entry, id, path });
    })] };
  }

  const link = target.closest<HTMLElement>(`${INTERNAL_LINK}, a[href]`);
  if (link && !link.closest("[data-explorer-note]")) {
    const external = link.matches("a[href]") && !link.dataset.menuLink;
    const address = link.dataset.menuLink ?? (external ? link.getAttribute("href") : link.getAttribute("title")) ?? "";
    const beside = appMenu.current?.openLinkBeside;
    const shapes = (linkShapes.get(link)?.() ?? []).filter((item) => !item.checked).map((item) => ({ ...item, checked: undefined }));
    const page = external ? link.closest<HTMLElement>(".ProseMirror[contenteditable=true]") : null;
    const canEdit = !!page && page.contains(link) && !link.closest("[contenteditable=false]");
    if (address) return { title: address, sheet, selection: null, groups: [
      of(linkMenuItems(external ? "external" : "internal", !!beside && !sheet, canEdit), (id) => id === "editLink" ? () => link.dispatchEvent(new CustomEvent(EDIT_LINK_EVENT, { bubbles: true }))
        : id === "openLink" ? () => link.click()
        : id === "openLinkBeside" ? () => beside!(address, linksFrom(link)) : copy(address)),
      ...groupsOf(shapes), ...copySelected,
    ] };
  }

  const row = target.closest<HTMLElement>("[data-explorer-note], [data-explorer-folder], [data-explorer-empty]");
  if (row) {
    const { explorerNote: note, explorerFolder: folder } = row.dataset;
    const known = folder === undefined || row.dataset.noteCount === undefined ? NaN : Number(row.dataset.noteCount);
    const path = note ?? folder ?? "";
    const caps = explorerCaps(Number.isFinite(known) ? known : null);
    const picked = explorerRoot()?.querySelectorAll("[data-picked]").length ?? 0;
    if (picked > 1 && row.dataset.picked) return { title: t("explorer.pickedCount", "{count} selected", { count: picked }), sheet, selection: null,
      groups: [of(pickedMenuItems(picked, caps), (id) => send("pkm-explorer-command", { command: id, path }), true)] };
    const items = withFolder(explorerMenuItems(note !== undefined ? "note" : folder !== undefined ? "folder" : "empty", caps)
      .filter((item) => note === undefined || (item.id === "openBeside" ? !sheet && /\.md$/i.test(path)
        : item.id === "rename" ? canRename(path, caps.hasFolderWrite) : item.id !== "delete" || canTrash(path, caps.hasFolderWrite))));
    if (note !== undefined) items.splice(items.findIndex((item) => item.id === "copyPath") + 1, 0, ...sharing(path));
    const undo = explorerRoot()?.dataset.explorerUndoLabel;
    // With a mouse Ctrl and Shift do it; a finger starts here.
    if (sheet && path && caps.canWrite) items.splice(items[0]?.id === "open" ? 1 : 0, 0, { id: "select", label: t("explorer.select", "Select") });
    const groups = [of(items, (id) => id === "showInFolder" ? showInFolder(path) : id === "share" ? share(path) : send("pkm-explorer-command", { command: id, path }), true),
      ...(undo ? [[{ id: "explorerUndo", icon: "undo" as const, label: undo, run: send("pkm-explorer-undo") }]] : [])];
    if (path || items.length || undo) return { title: path || undefined, sheet, selection: null, groups };
  }

  const listed = target.closest<HTMLElement>(".object-item")?.querySelector<HTMLElement>("[data-object-row]");
  if (listed) {
    const { objectRow: id = "", objectName: label = "", objectCreate: create, objectPlace, openPath: path } = listed.dataset;
    const [at, count] = objectPlace?.split("/").map(Number) ?? [-1, 0];
    const settings = appMenu.current?.typeSettings;
    return { title: label, sheet, selection: null, groups: [of(objectRowItems({ label, create, hasPath: !!path, at, count, hasSettings: !!settings }), (entry) =>
      entry === "open" ? () => listed.click() : entry === "copyPath" ? copy(path!)
        : entry === "create" ? send("pkm-object-row", { id, create: true })
          : entry === "typeSettings" ? () => settings!(id.startsWith("type:") ? id.slice(5) : `files:${id}`)
            : send("pkm-object-row", { id, by: entry === "moveUp" ? -1 : 1 }))] };
  }

  // A row with a menu of its own has it all over, not on its name alone.
  const ofRow = spokenFor(rowMenus, target);
  const listRow = ofRow && target.closest<HTMLElement>("[data-path]");
  // A link in a cell means the file it leads to: that is not the row's.
  const rowPath = listRow?.dataset.path;
  const file = target.closest<HTMLElement>(NOTE_OPENER) ?? listRow?.querySelector<HTMLElement>(NOTE_OPENER) ?? null;
  const typeName = target.closest<HTMLElement>("[data-object-type]")?.dataset.objectType;
  const typeSettings = typeName ? appMenu.current?.typeSettings : undefined;
  if (file) {
    const path = openerPath(file);
    const beside = !sheet && /\.md$/i.test(path) ? appMenu.current?.openBeside : undefined;
    return { title: path, sheet, selection: null, groups: [of([
      { id: "open", label: t("common.open", "Open") },
      ...(beside ? [{ id: "openBeside", label: t("explorer.openBeside", "Open in side panel") }] : []),
      { id: "copyPath", label: t("common.copyPath", "Copy path") }, ...sharing(path), ...inFolder(),
      ...(explorerRoot() ? [{ id: "reveal", label: t("tab.reveal", "Reveal in Explorer") }] : []),
      ...(typeSettings ? [{ id: "typeSettings", label: t("objects.typeSettings", "Settings of {type}", { type: typeName! }) }] : []),
    ], (id) => id === "typeSettings" ? () => typeSettings!(typeName!) : id === "open" ? () => file.click() : id === "openBeside" ? () => beside!(path) : id === "reveal" ? () => reveal(path) : id === "showInFolder" ? showInFolder(path) : id === "share" ? share(path) : copy(path)), ...groupsOf(path === rowPath && ofRow ? ofRow(path) : [])] };
  }

  const field = fieldOf(target);
  if (!field) {
    const picture = target.closest<HTMLImageElement>("img");
    const embed = spokenFor(embedMenus, target);
    // A table or a note shown in the note is text too: words selected in it can be copied.
    if (embed || picture) return { title: picture?.dataset.name || picture?.alt || undefined, sheet, selection: null, groups: [
      ...(picture && copyPicture.can(picture) ? [[{ id: "copyImage", icon: "image" as const, label: t("menu.copyImage", "Copy image"),
        run: () => { copyPicture(picture).catch(() => appMenu.current?.say(t("menu.copyImageFailed", "The image could not be copied."))); } }]] : []),
      ...copySelected, ...groupsOf(embed?.() ?? []),
    ] };
    if (target.closest(CONTROLS)) return null;
  }

  const text = textGroups(target);
  if (text) return { ...text, sheet: false };
  // A dialog or the settings are not an empty place of the vault.
  if (target.closest("dialog, [popover], [role='dialog'], .settings, .app-context-menu, .pop-menu, .phone-sheet-layer")) return null;
  const empty = appMenu.current?.empty();
  return empty ? { sheet, selection: null, groups: groupsOf(empty) } : null;
}

export function AppContextMenu({ agent }: { agent?: AgentProps } = {}) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [placement, setPlacement] = useState<MenuPlacement | null>(null);
  /** Counts how often a part of it was opened or closed, to measure it again. */
  const [grown, setGrown] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const openedAt = useRef(0);
  const close = () => { setMenu(null); setOpenId(null); };

  // Measure the menu's natural size before paint, then place it inside the
  // viewport and above the phone dock. scrollHeight keeps a capped menu from
  // shrinking the measurement.
  useLayoutEffect(() => {
    if (!menu) { setPlacement(null); return; }
    const element = box.current;
    const dock = document.querySelector<HTMLElement>(".phone-dock")?.getBoundingClientRect();
    const inset = dock && dock.height > 0 && dock.top < window.innerHeight ? Math.max(0, window.innerHeight - dock.top) + 8 : 0;
    const rect = element?.getBoundingClientRect();
    setPlacement(menuPlacement(menu, { width: window.innerWidth, height: window.innerHeight },
      { width: rect?.width ?? 240, height: Math.max(rect?.height ?? 520, element ? element.scrollHeight + element.offsetHeight - element.clientHeight : 0) }, inset));
  }, [menu, grown, openId]);

  // Ctrl and a click opens any note in the side panel, before the row or the link does its own.
  useEffect(() => {
    const click = (event: MouseEvent) => {
      if (event.button !== 0 || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || !(event.target instanceof Element)) return;
      const open = besideOf(event.target);
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      open();
    };
    // The middle button too, in a tab behind this one. Its press would start
    // the browser's scrolling, or on Linux paste the selection into the text.
    const press = (event: MouseEvent) => {
      if (event.button === 1 && event.target instanceof Element && behindOf(event.target)) event.preventDefault();
    };
    const middle = (event: MouseEvent) => {
      if (event.button !== 1 || !(event.target instanceof Element)) return;
      const open = behindOf(event.target);
      if (!open) return;
      event.preventDefault();
      event.stopPropagation();
      open();
    };
    window.addEventListener("click", click, true);
    window.addEventListener("mousedown", press, true);
    window.addEventListener("auxclick", middle, true);
    return () => {
      window.removeEventListener("click", click, true);
      window.removeEventListener("mousedown", press, true);
      window.removeEventListener("auxclick", middle, true);
    };
  }, []);

  useEffect(() => {
    const show = (event: MouseEvent) => {
      // A part with its own menu has answered.
      if (event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (!target) return;
      // Never the browser's or the system's own menu.
      event.preventDefault();
      // While a row is dragged by touch; the gesture opens the menu itself when it is let go in place.
      if (target.closest<HTMLElement>("[data-explorer-caps]")?.dataset.touchDrag === "active") return;
      if (box.current?.contains(target)) return;
      const found = menuFor(target);
      setOpenId(null);
      if (!found || !found.groups.some((group) => group.length)) { setMenu(null); return; }
      openedAt.current = performance.now();
      let { clientX: x, clientY: y } = event;
      if (!x && !y) { const at = target.getBoundingClientRect(); [x, y] = [at.left + 8, Math.min(at.bottom, window.innerHeight - 8)]; }
      const wrong = event.clientX || event.clientY ? misspelledAt(x, y) : null;
      if (wrong) void spelled(wrong, found.groups);
      const into = target.closest("dialog[open], [popover]:popover-open") ?? document.body;
      const active = document.activeElement;
      setMenu({ ...found, sheet: found.sheet && into === document.body, x, y, into,
        focus: active instanceof HTMLElement && active !== document.body ? active : null });
    };
    /** What the word under the pointer may have been meant to be: first in the menu, as soon as it is known. */
    const spelled = async (wrong: Misspelled, rest: Entry[][]) => {
      const teach: Entry = { id: "teach", icon: "plus", label: t("spelling.teach", "Add “{word}” to the words of this vault", { word: wrong.word }), run: wrong.teach };
      const waits: Entry[] = [{ id: "spelling", icon: "type", label: t("spelling.looking", "Looking for the right word…"), disabled: true, run: () => {} }, teach];
      rest.unshift(waits);
      const words = await wrong.suggest().catch(() => []);
      const ready: Entry[] = [...words.length ? words.map((word): Entry => ({ id: `spell-${word}`, icon: "type", label: word, run: () => wrong.replace(word) }))
        : [{ id: "spelling", icon: "type", label: t("spelling.none", "No word like this is known"), disabled: true, run: () => {} } satisfies Entry], teach];
      setMenu((now) => now?.groups.includes(waits) ? { ...now, groups: now.groups.map((group) => group === waits ? ready : group) } : now);
      setGrown((count) => count + 1);
    };
    const away = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && box.current?.contains(target)) return;
      // The phone's sheet closes itself: outside tap, swipe, back.
      if (target instanceof Element && target.closest(".phone-sheet-layer")) return;
      // Focusing a right-clicked row near the panel's edge scrolls it into
      // view just after the menu opens; that scroll must not close the menu.
      if (event.type === "scroll" && !scrollClosesMenu(openedAt.current, performance.now())) return;
      setMenu(null);
    };
    openMenu.current = show;
    window.addEventListener("contextmenu", show);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("scroll", away, true);
    window.addEventListener("resize", away);
    return () => {
      openMenu.current = null;
      window.removeEventListener("contextmenu", show);
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", away);
    };
  }, []);

  // The focus stays in the text, so its selection does; the first arrow key takes it into the menu.
  const small = !!menu && !menu.sheet;
  const focus = menu?.focus;
  const shown = !!menu;
  useEffect(() => {
    if (!shown || small) return;
    // The sheet takes Escape itself only while it has the focus.
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setMenu(null); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [shown, small]);
  useEffect(() => {
    if (!small) return;
    const key = (event: KeyboardEvent) => {
      const rows = Array.from(box.current?.querySelectorAll<HTMLElement>("button") ?? []);
      const at = rows.indexOf(document.activeElement as HTMLElement);
      if (event.key === "Escape" || event.key === "Tab") {
        event.preventDefault();
        event.stopPropagation();
        if (at >= 0) focus?.focus({ preventScroll: true });
        setMenu(null);
      } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        const next = event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1
          : event.key === "ArrowDown" ? (at + 1) % rows.length : at <= 0 ? rows.length - 1 : at - 1;
        rows[next]?.focus();
      } else if (at < 0 && !["Shift", "Control", "Alt", "Meta"].includes(event.key)) setMenu(null);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [small, focus]);

  if (!menu) return null;
  const choose = (run?: () => void) => {
    close();
    if (menu.focus?.isConnected && document.activeElement !== menu.focus) menu.focus.focus({ preventScroll: true });
    run?.();
  };
  const label = t("common.contextMenu", "Context menu");
  if (menu.sheet) {
    const items = menu.groups.flat().flatMap((entry) => entry.items ? groupsOf(entry.items).flat() : [entry]);
    return <SheetMenu title={menu.title ? menuTitle(menu.title) : undefined} label={label} onClose={close}
      items={items.map((entry): SheetItem => ({ id: entry.id, label: entry.label, icon: entry.icon ?? ICONS[entry.id], checked: entry.checked, danger: entry.danger, onSelect: () => choose(entry.run) }))} />;
  }
  const place = placement ?? menuPlacement(menu, { width: window.innerWidth, height: window.innerHeight }, { width: 240, height: 520 });
  const button = (entry: Entry) => <Fragment key={entry.id}>
    <button type="button" role={entry.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={entry.checked} aria-label={entry.label}
      data-menu-command={entry.id} data-explorer-command={entry.explorer ? entry.id : undefined} aria-keyshortcuts={entry.shortcut}
      aria-haspopup={entry.items && "menu"} aria-expanded={entry.items && openId === entry.id} className={entry.danger ? "danger" : undefined}
      onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}
      onClick={() => entry.items ? setOpenId(openId === entry.id ? null : entry.id) : choose(entry.run)}>
      <span className="menu-entry-label">{entry.mark ?? <Icon name={entry.icon ?? ICONS[entry.id] ?? "dots"} />}<span className="menu-words">{entry.label}</span>
        {entry.shortcut && <kbd className="menu-shortcut">{entry.shortcut}</kbd>}
        {entry.checked && <Icon name="check" className="menu-end" />}
        {entry.items && <Icon name="chevron" className={openId === entry.id ? "menu-end menu-open" : "menu-end"} />}</span>
    </button>
    {entry.items && openId === entry.id && <div role="group" className="menu-nested" aria-label={entry.label}>{groupsOf(entry.items).flat().map(button)}</div>}
  </Fragment>;
  return createPortal(
    <div ref={box} className="app-context-menu" role="menu" aria-label={label}
      style={{ left: place.left, top: place.top, maxHeight: place.maxHeight, overflowY: "auto" }}
      onContextMenu={(event) => event.preventDefault()}>
      {menu.groups.map((group, index) => <Fragment key={index}>
        {index > 0 && <span className="menu-divider" role="separator" data-menu-divider="" />}
        {group.map(button)}
      </Fragment>)}
      {agent && menu.selection !== null && /\.md$/i.test(agent.notePath ?? "") && <SkillRows agent={agent} selection={menu.selection} onGrow={() => setGrown((count) => count + 1)} onClose={close} />}
    </div>,
    menu.into,
  );
}

/** The user's skills, on the selected text or else on the whole note. Nothing for people without AI or skills. */
function SkillRows({ agent, selection, onGrow, onClose }: { agent: AgentProps; selection: Picked; onGrow: () => void; onClose: () => void }) {
  const skills = useSkills(agent.host);
  const answers = useAiVisible(agent.host);
  const [open, setOpen] = useState(false);
  if (!answers || !skills.length) return null;
  const choose = (run: () => void) => { onClose(); run(); };
  const picked = !!selection.text.trim();
  const runOn = async (skill: string) => {
    if (!picked) { openAi({ skill }); return; }
    // Without its place the text is still answered about, but nothing can be written.
    const at = await selection.bytes?.().catch(() => null);
    openAi({ skill, selection: { text: selection.text, before: selection.before, at } });
  };
  return <>
    <span className="menu-divider" role="separator" />
    <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open} data-menu-command="skills" onPointerDown={(event) => event.preventDefault()} onClick={() => { setOpen(!open); onGrow(); }}>
      <span className="menu-entry-label"><span>{t("ai.skills", "Skills")}</span><Icon name="chevron" className={open ? "menu-open" : ""} /></span></button>
    {open && <div role="group" className="menu-nested" aria-label={picked ? t("skills.onSelection", "Run on the selected text") : t("skills.onNote", "Run on this note")}>
      <small>{picked ? t("skills.onSelection", "Run on the selected text") : t("skills.onNote", "Run on this note")}</small>
      {skills.slice(0, 12).map((skill) => <button key={skill.path} type="button" role="menuitem" title={skill.description} onPointerDown={(event) => event.preventDefault()}
        onClick={() => choose(() => void runOn(skill.name))}>{skill.name}</button>)}
      <button type="button" role="menuitem" onPointerDown={(event) => event.preventDefault()} onClick={() => choose(() => openAi({ page: "skills" }))}>{t("skills.edit", "Edit skills…")}</button>
    </div>}
  </>;
}
