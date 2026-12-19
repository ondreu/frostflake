import { useEffect, useRef, useState, type FormEvent, type TouchEvent } from "react";
import { errorMessage, type NoteHost, type Snapshot } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { templateLabel, useTemplates } from "./templates";

// The Explorer's one New control, its inline name row and the template
// picker. Each owns only its own DOM; all writes go through the host.

export type NewCommand = "newNote" | "newNoteFromTemplate" | "newFolder" | "newDrawing" | "newBase";

/** One New menu in the header. Its target is decided by the Explorer. */
export function NewMenu({ disabled, canWrite, hasDrawing, hasBase, onCommand }: {
  disabled?: boolean;
  canWrite: boolean;
  hasDrawing: boolean;
  hasBase: boolean;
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
  const item = (command: NewCommand, label: string, icon: "file" | "folder" | "drawing" | "table", off = false) => (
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

/** The name is selected on mount: Enter commits, Esc cancels. A refused
 *  write leaves the row open with a plain message beside it. */
export function ExplorerInlineRow({ value, depth, problem, onCommit, onCancel }: {
  value: string;
  depth: number;
  problem: string;
  onCommit: (value: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);
  return <div className="tree-inline" style={{ paddingLeft: depth * 14 + 6 }}>
    <input ref={input} data-explorer-inline aria-label={t("explorer.inlineName", "Name")} value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") { event.preventDefault(); onCommit(draft); }
        else if (event.key === "Escape") { event.preventDefault(); onCancel(); }
      }} />
    {problem && <span className="explorer-inline-problem" role="alert">{problem}</span>}
  </div>;
}

/** Touch and mouse-right-click open the same menu. A long press fires a
 *  contextmenu event on the pressed row; the click that follows is ignored. */
export function useLongPress(suppress: () => void) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number; target: HTMLElement } | null>(null);
  function clear() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  }
  function down(event: TouchEvent<HTMLElement>) {
    const touch = event.touches[0];
    if (!touch) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-explorer-note], [data-explorer-folder], [data-explorer-empty]");
    if (!target) return;
    clear();
    start.current = { x: touch.clientX, y: touch.clientY, target };
    timer.current = window.setTimeout(() => {
      const pressed = start.current;
      if (!pressed) return;
      suppress();
      pressed.target.dispatchEvent(new MouseEvent("contextmenu", {
        bubbles: true, cancelable: true, clientX: pressed.x, clientY: pressed.y,
      }));
      start.current = null;
    }, 500);
  }
  function move(event: TouchEvent<HTMLElement>) {
    const touch = event.touches[0];
    if (start.current && touch && (Math.abs(touch.clientX - start.current.x) > 8 || Math.abs(touch.clientY - start.current.y) > 8)) clear();
  }
  return {
    onTouchStart: down,
    onTouchMove: move,
    onTouchEnd: clear,
    onTouchCancel: clear,
  };
}
