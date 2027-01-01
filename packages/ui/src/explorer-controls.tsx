import { useEffect, useRef, useState, type DragEvent, type FormEvent, type TouchEvent } from "react";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { templateLabel, useTemplates } from "./templates";
import { TOUCH_HOLD_MS, touchDragDown, touchDragEnd, touchDragEscape, touchDragHold, touchDragMove,
  type TouchDragState } from "./explorer-model.ts";

// The Explorer's one New control, its inline name row and the template
// picker. Each owns only its own DOM; all writes go through the host.

export type NewCommand = "newNote" | "newNoteFromTemplate" | "newFolder" | "newDrawing" | "newBase" | "importFolder" | "newRecording";

/** One New menu in the header. Its target is decided by the Explorer. */
export function NewMenu({ disabled, canWrite, hasDrawing, hasBase, hasImport, hasRecording, onCommand }: {
  disabled?: boolean;
  canWrite: boolean;
  hasDrawing: boolean;
  hasBase: boolean;
  hasImport?: boolean;
  hasRecording?: boolean;
  onCommand: (command: NewCommand) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const pointer = (event: PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    window.addEventListener("pointerdown", pointer, true);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", pointer, true);
      window.removeEventListener("keydown", key);
    };
  }, [open]);
  const run = (command: NewCommand) => { setOpen(false); onCommand(command); };
  const item = (command: NewCommand, label: string, icon: "file" | "folder" | "drawing" | "table" | "upload" | "microphone", off = false) => (
    <button type="button" role="menuitem" data-command={command} disabled={off || disabled || !canWrite}
      onPointerDown={(event) => event.preventDefault()} onClick={() => run(command)}>
      <Icon name={icon} /><span>{label}</span>
    </button>
  );
  return <div className="explorer-new" ref={box}>
    <button type="button" className="ghost explorer-new-trigger" data-explorer-new aria-haspopup="menu"
      aria-expanded={open} aria-label={t("explorer.newMenu", "New")} disabled={disabled}
      onClick={() => setOpen((now) => !now)}>
      <Icon name="plus" /><span>{t("explorer.new", "New")}</span>
    </button>
    {open && <div className="explorer-new-menu" role="menu" aria-label={t("explorer.newMenu", "New")}>
      {item("newNote", t("explorer.newNote", "New note"), "file")}
      {item("newNoteFromTemplate", t("explorer.newNoteFromTemplate", "New note from template"), "file")}
      {item("newBase", t("bases.newBase", "New base"), "table", !hasBase)}
      {item("newFolder", t("files.newFolder", "New folder"), "folder")}
      {item("newDrawing", t("explorer.newDrawing", "New drawing"), "drawing", !hasDrawing)}
      {hasRecording && item("newRecording", t("slash.record", "Record audio"), "microphone")}
      {hasImport && item("importFolder", t("files.importFolderMenu", "Import a folder…"), "upload")}
    </div>}
  </div>;
}

/** A note from a vault template: the same list and `createNote` path the
 *  other surfaces use, with the target folder chosen by the Explorer. */
export function NewFromTemplateDialog({ host, folder, onClose, onCreated }: {
  host: NoteHost;
  folder: string;
  onClose: () => void;
  onCreated: (receipt: Snapshot | { path: string }, message: string) => void;
}) {
  const list = useTemplates(host);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, []);
  const templates = list?.templates ?? [];
  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!host.createNote || !selected || busy) return;
    setBusy(true);
    setProblem("");
    try {
      const receipt = await host.createNote({ title: templateLabel(selected), folder, templatePath: selected });
      dialog.current?.close();
      onCreated(receipt, t("explorer.noteCreated", "Created {path}.", { path: receipt.path }));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className="new-object" aria-label={t("explorer.newNoteFromTemplate", "New note from template")}
    onClose={onClose} onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <form className="new-object-box" onSubmit={(event) => void create(event)}>
      <h2>{t("explorer.newNoteFromTemplate", "New note from template")}</h2>
      <label>{t("note.template", "Template")}
        <select aria-label={t("note.template", "Template")} value={selected} disabled={!list || busy}
          onChange={(event) => setSelected(event.currentTarget.value)}>
          <option value="">{t("explorer.chooseTemplate", "Choose a template…")}</option>
          {templates.map((entry) => <option key={entry.path} value={entry.path}>{templateLabel(entry.path)}</option>)}
        </select>
      </label>
      {!list && <p role="status">{t("templates.loading", "Reading templates…")}</p>}
      {list && !templates.length && <p role="status">{t("templates.noneYet", "No templates yet. Templates are notes in {folder}.", { folder: list.templates_folder ?? "Templates" })}</p>}
      {problem && <p className="notice" role="alert">{problem}</p>}
      <div className="actions">
        <button type="submit" disabled={busy || !selected}>{t("common.create", "Create")}</button>
        <button type="button" className="secondary" onClick={() => dialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
      </div>
    </form>
  </dialog>;
}

/** The name is selected on mount: Enter or a click elsewhere commits, Esc
 *  cancels. A refused write leaves the row open with a plain message beside
 *  it; leaving it then, with nothing changed since, gives the name up. */
export function ExplorerInlineRow({ value, keeps = false, depth, problem, onCommit, onCancel }: {
  value: string;
  /** A rename: the name as it was means nothing to do. */
  keeps?: boolean;
  depth: number;
  problem: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  /** What was sent last: a name is not sent twice, by Enter and then by leaving. */
  const sent = useRef<string | null>(null);
  const commit = (name: string) => { sent.current = name; onCommit(name); };
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return <div className="tree-inline" style={{ paddingLeft: `calc(var(--row-pad) + ${depth * 14}px)` }}>
    <input ref={input} data-explorer-inline aria-label={t("explorer.inlineName", "Name")} value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={() => {
        // Another window in front is no click elsewhere: the name waits.
        if (!document.hasFocus()) return;
        if (sent.current === draft) { if (problem) onCancel(); return; }
        if (keeps ? draft.trim() === value : !draft.trim()) onCancel(); else commit(draft);
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") { event.preventDefault(); commit(draft); }
        else if (event.key === "Escape") { event.preventDefault(); onCancel(); }
      }} />
    {problem && <span className="explorer-inline-problem" role="alert">{problem}</span>}
  </div>;
}

/** Where a touch release lands: a folder row, a note's parent folder, or the
 *  tree root. Outside the Explorer is no target, so releasing there is a
 *  cancel and never moves a note. */
export function touchDropTarget(x: number, y: number): string | null {
  const element = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!element) return null;
  const folder = element.closest<HTMLElement>("[data-explorer-folder]");
  if (folder) return folder.dataset.explorerFolder ?? null;
  const note = element.closest<HTMLElement>("[data-explorer-note]");
  if (note) {
    const path = note.dataset.explorerNote ?? "";
    const slash = path.lastIndexOf("/");
    return slash < 0 ? "" : path.slice(0, slash);
  }
  return element.closest("[data-explorer-caps]") ? "" : null;
}

export type TouchDragHandlers = {
  /** The hold fired: show the ghost and swallow the tap that follows. */
  onHold: (path: string, x: number, y: number) => void;
  /** Movement after the hold: the same drag state a mouse drag uses. */
  onStart: (path: string) => void;
  onMove: (x: number, y: number, target: string | null) => void;
  onEnd: (path: string, target: string | null) => void;
  onCancel: () => void;
  /** Held and released without moving: long-press context menu. */
  onMenu: (path: string, x: number, y: number) => void;
};

const IDLE: TouchDragState = { phase: "idle", path: "", x: 0, y: 0, startX: 0, startY: 0 };

/**
 * One touch gesture for the Explorer: a ~450 ms hold arms a drag, movement
 * before that is a scroll, movement after it drags a ghost, and a release in
 * place opens the same context menu a right click opens. No pointer capture:
 * it would retarget clicks on the rows below the gesture.
 */
export function useExplorerTouchDrag(handlers: TouchDragHandlers) {
  const current = useRef(handlers);
  current.current = handlers;
  const state = useRef<TouchDragState>(IDLE);
  const timer = useRef<number | null>(null);
  const root = useRef<HTMLElement | null>(null);

  function clearTimer() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }
  function reset() {
    clearTimer();
    if (root.current) delete root.current.dataset.touchDrag;
    state.current = IDLE;
  }
  useEffect(() => () => clearTimer(), []);

  // The page must not scroll under a drag. React's touch listeners are
  // passive, so prevention lives in a native non-passive listener.
  useEffect(() => {
    const move = (event: globalThis.TouchEvent) => {
      if (state.current.phase !== "armed" && state.current.phase !== "dragging") return;
      if (event.cancelable) event.preventDefault();
      const touch = event.touches[0];
      if (!touch) return;
      const edge = 72;
      if (touch.clientY < edge) window.scrollBy(0, -12);
      else if (touch.clientY > window.innerHeight - edge) window.scrollBy(0, 12);
      const main = document.querySelector<HTMLElement>(".phone-main");
      if (main && main.scrollHeight > main.clientHeight) {
        const box = main.getBoundingClientRect();
        if (touch.clientY < box.top + edge) main.scrollBy(0, -12);
        else if (touch.clientY > box.bottom - edge) main.scrollBy(0, 12);
      }
    };
    window.addEventListener("touchmove", move, { passive: false });
    return () => window.removeEventListener("touchmove", move);
  }, []);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || state.current.phase === "idle" || state.current.phase === "cancelled") return;
      state.current = touchDragEscape(state.current);
      reset();
      current.current.onCancel();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);

  function down(event: TouchEvent<HTMLElement>) {
    const touch = event.touches[0];
    if (!touch) return;
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-explorer-note], [data-explorer-folder]");
    if (!row || row.hasAttribute("disabled")) return;
    const path = row.dataset.explorerNote ?? row.dataset.explorerFolder ?? "";
    root.current = row.closest<HTMLElement>("[data-explorer-caps]");
    clearTimer();
    state.current = touchDragDown(path, touch.clientX, touch.clientY);
    timer.current = window.setTimeout(() => {
      if (state.current.phase !== "pending") return;
      const pressed = state.current;
      state.current = touchDragHold(pressed);
      if (root.current) root.current.dataset.touchDrag = "active";
      current.current.onHold(pressed.path, pressed.startX, pressed.startY);
    }, TOUCH_HOLD_MS);
  }

  function move(event: TouchEvent<HTMLElement>) {
    const touch = event.touches[0];
    if (!touch) return;
    const before = state.current.phase;
    state.current = touchDragMove(state.current, touch.clientX, touch.clientY);
    if (before !== "dragging" && state.current.phase === "dragging") {
      current.current.onStart(state.current.path);
    }
    if (state.current.phase === "dragging") {
      current.current.onMove(touch.clientX, touch.clientY, touchDropTarget(touch.clientX, touch.clientY));
    }
  }

  function end() {
    const result = touchDragEnd(state.current);
    reset();
    if (result.action === "drop") current.current.onEnd(result.path, touchDropTarget(result.x, result.y));
    else if (result.action === "menu") {
      // Our own synthetic contextmenu must get through; only the browser's
      // later long-press copy of it is suppressed.
      current.current.onMenu(result.path, result.x, result.y);
      // Release in place ends the visual drag too: only the menu stays open.
      current.current.onCancel();
    } else current.current.onCancel();
  }

  const cancel = () => {
    const active = state.current.phase === "armed" || state.current.phase === "dragging";
    reset();
    if (active) current.current.onCancel();
  };
  return { onTouchStart: down, onTouchMove: move, onTouchEnd: end, onTouchCancel: cancel };
}

/**
 * The one confirmation for a folder plan the host could not make safe on its
 * own: a non-empty folder going to Trash, or links that will stop working.
 * Its text comes from the plan, so no raw path or browser message is shown.
 */
export function FolderConfirmDialog({ title = t("explorer.folderConfirmTitle", "Confirm folder change"), text, problem, busy, onConfirm, onCancel }: {
  title?: string;
  text: string;
  problem: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, []);
  return <dialog ref={dialog} className="new-object" data-folder-confirm
    aria-label={title}
    onClose={onCancel} onCancel={(event) => { if (busy) event.preventDefault(); }}>
    <form className="new-object-box" onSubmit={(event) => { event.preventDefault(); onConfirm(); }}>
      <h2>{title}</h2>
      <p className="instruction" data-folder-confirm-text>{text}</p>
      {problem && <p className="notice" role="alert">{problem}</p>}
      <div className="actions">
        <button type="submit" data-folder-confirm-apply disabled={busy}>
          {busy ? t("common.working", "Working…") : t("common.continue", "Continue")}
        </button>
        <button type="button" className="secondary" disabled={busy}
          onClick={() => dialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
      </div>
    </form>
  </dialog>;
}
/** What can be done with several picked rows. */
export function PickedBar({ count, busy, onMove, onTrash, onClose }: {
  count: number; busy: boolean; onMove?: () => void; onTrash?: () => void; onClose: () => void;
}) {
  return <div className="picked-bar" role="toolbar" aria-label={t("explorer.pickedActions", "Selected files")}>
    <span role="status">{t("explorer.pickedCount", "{count} selected", { count })}</span>
    {onMove && <button type="button" className="ghost" disabled={busy || !count} onClick={onMove}>{t("explorer.moveTo", "Move to…")}</button>}
    {onTrash && <button type="button" className="icobtn" disabled={busy || !count} aria-label={t("explorer.moveToTrash", "Delete (to Trash)")}
      title={t("explorer.moveToTrash", "Delete (to Trash)")} onClick={onTrash}><Icon name="trash" /></button>}
    <button type="button" className="icobtn" aria-label={t("explorer.clearSelection", "Clear the selection")}
      title={t("explorer.clearSelection", "Clear the selection")} onClick={onClose}><Icon name="x" /></button>
  </div>;
}

/** Chooses the folder the picked rows go to. */
export function MoveToDialog({ count, folders, onChoose, onClose }: {
  count: number; folders: string[]; onChoose: (folder: string) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [words, setWords] = useState("");
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    return () => { if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, []);
  const wanted = words.trim().toLowerCase();
  const found = folders.filter((folder) => folder.toLowerCase().includes(wanted)).slice(0, 200);
  const title = count === 1 ? t("explorer.moveOneTo", "Move to a folder") : t("explorer.moveManyTo", "Move {count} items to a folder", { count });
  return <dialog ref={dialog} className="new-object" aria-label={title} onClose={onClose}>
    <form className="new-object-box move-to" onSubmit={(event) => { event.preventDefault(); if (wanted && found.length) onChoose(found[0]); }}>
      <h2>{title}</h2>
      <input type="search" autoFocus data-autofocus aria-label={t("explorer.findFolder", "Find a folder")} placeholder={t("explorer.findFolder", "Find a folder")}
        value={words} onChange={(event) => setWords(event.currentTarget.value)} />
      <div className="move-to-list">
        {!wanted && <button type="button" className="row" data-folder="" onClick={() => onChoose("")}><Icon name="home" /><span>{t("explorer.topFolderRow", "Top folder")}</span></button>}
        {found.map((folder) => <button key={folder} type="button" className="row" data-folder={folder} title={folder} onClick={() => onChoose(folder)}>
          <Icon name="folder" /><span>{folder.replaceAll("/", " / ")}</span></button>)}
        {wanted && !found.length && <p className="tree-note" role="status">{t("explorer.noFolder", "No folder matches.")}</p>}
      </div>
      <div className="actions"><button type="button" className="secondary" onClick={() => dialog.current?.close()}>{t("common.cancel", "Cancel")}</button></div>
    </form>
  </dialog>;
}

/** The pointer carries how many rows go with it. */
export function carryCount(event: DragEvent, label: string): void {
  const picture = document.createElement("span");
  picture.className = "drag-count";
  picture.textContent = label;
  document.body.append(picture);
  event.dataTransfer.setDragImage(picture, 0, 0);
  setTimeout(() => picture.remove());
}
