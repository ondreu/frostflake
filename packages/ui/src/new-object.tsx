import { typeColor } from "./type-color.ts";
import { isDay, todayString } from "./daily-model";
import { useEffect, useId, useRef, useState } from "react";
import { errorMessage, type NoteHost, type ObjectProperty, type ObjectReceipt, type ObjectType } from "./host";
import { TemplatePicker, templateFolder, useTemplates } from "./templates";
import { t } from "./i18n";
import { Icon, iconFor } from "./icons";
import { useNotebook } from "./notebook-kind";
import { createdObjectSentence, createdSentence, objectErrorMessage, selectCreatedTitle, startingTypeName } from "./objects-model";
import type { NewEntry } from "./object-shell-model.ts";
import { objectName, templatesOf, typeWord } from "./object-props.ts";
import { createUntitled } from "./new-untitled.ts";
import { foldersOfVault } from "./vault-paths.ts";

// "New object": a button with a type menu for the sidebar, and the dialog
// that asks for a type, a title, and the type's properties.

export const entryId = (entry: NewEntry): string => entry.kind === "type" ? `type:${entry.type}${entry.template ? `:${entry.template}` : ""}` : `${entry.kind}${"template" in entry && entry.template ? `:${entry.template}` : ""}`;

/** The V9 type picker, anchored to the New object button on every surface. */
export function NewObjectButton({ types, plain, disabled, floating = false, onPick, onNote, entries, onEntry, files = [] }: {
  types: ObjectType[]; plain: boolean; disabled?: boolean; floating?: boolean;
  onPick: (type: string) => void; onNote: () => void;
  /** An object notebook's New menu ("New <type>", table, drawing, canvas); replaces `types` and `plain`. */
  entries?: NewEntry[]; onEntry?: (entry: NewEntry) => void;
  /** A folder notebook: the files that are no notes, after the note and the types. */
  files?: NewEntry[];
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const hasTypes = types.length > 0 || (entries?.length ?? 0) > 0;
  // The button makes one thing at once and says which; the arrow offers the rest.
  // On the phone there is no arrow, so its button opens the menu.
  const direct = plain || !types.length ? { label: t("note.new", "New note"), run: onNote }
      : { label: t("objects.newType", "New {type}", { type: types[0].name }), run: () => onPick(types[0].name) };
  // An object notebook has one button and one menu: what to make is the question, not how.
  const asMenu = (floating || !!entries) && hasTypes;
  const label = !asMenu ? direct.label : entries ? t("objects.new", "New") : t("workspace.newObject", "New object");
  const more = (entries?.length ?? types.length + (plain ? 1 : 0) + files.length) > 1;

  function close(restore = false) {
    setOpen(false);
    if (restore) trigger.current?.focus();
  }
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const outside = (event: globalThis.PointerEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  return (
    <div className={`new-object-row${floating ? " object-picker-floating" : ""}`} ref={box}>
      <div className="new-object-split">
        <button type="button" className={floating ? "fab" : "new-obj"} disabled={disabled} aria-label={label}
          aria-haspopup={asMenu ? "menu" : undefined} aria-expanded={asMenu ? open : undefined}
          aria-controls={asMenu && open ? id : undefined} onClick={(event) => {
            if (!asMenu) { close(); direct.run(); return; }
            trigger.current = event.currentTarget;
            setOpen(!open);
          }}>
          <Icon name="plus" />{!floating && <span>{label}</span>}
        </button>
        {more && !floating && !entries && <button type="button" className="new-obj-arrow" disabled={disabled}
          aria-label={t("objects.chooseNew", "Choose what to create")} title={t("objects.chooseNew", "Choose what to create")} aria-haspopup="menu" aria-expanded={open}
          aria-controls={open ? id : undefined} onClick={(event) => { trigger.current = event.currentTarget; setOpen(!open); }}>
          <Icon name="dots" />
        </button>}
      </div>
      {open && (
        <div className="new-object-menu" role="menu" id={id} ref={menu} aria-label={t("objects.types", "Object types")}
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.preventDefault(); close(true); return; }
            if (event.key === "Tab") { close(true); return; }
            if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const items = Array.from(event.currentTarget.querySelectorAll("button"));
            const index = items.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
              : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
          }}>
          {entries?.map((entry, index) => (
            <button key={entryId(entry)} type="button" role="menuitem" tabIndex={-1} data-new-entry={entry.kind === "type" ? entry.type : entry.kind}
              data-template={entry.kind === "type" ? entry.template : undefined} data-apart={index > 0 && (entry.kind === "newType" || (entry.kind !== "type" && entries[index - 1].kind === "type")) || undefined}
              aria-label={entry.label} onClick={() => { close(true); onEntry?.(entry); }}>
              <Icon name={iconFor(entry.icon)} color={entry.color} /><span>{entry.label}{entry.hint && <small>{entry.hint}</small>}</span>
            </button>
          ))}
          {!entries && types.map((type) => (
            <button key={type.name} type="button" role="menuitem" tabIndex={-1} onClick={() => { close(true); onPick(type.name); }}>
              <Icon name={iconFor(type.icon)} color={typeColor(type)} /><span>{type.name}</span>
            </button>
          ))}
          {plain && !entries && <button type="button" role="menuitem" tabIndex={-1} onClick={() => { close(true); onNote(); }}>
            <Icon name="file" />{t("note.new", "New note")}
          </button>}
          {!entries && files.map((entry) => (
            <button key={entryId(entry)} type="button" role="menuitem" tabIndex={-1} data-new-entry={entry.kind} onClick={() => { close(true); onEntry?.(entry); }}>
              <Icon name={iconFor(entry.icon)} /><span>{entry.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function NewNoteDialog({ host, onClose, onCreated, onCreatedReceipt }: {
  host: NoteHost; onClose: () => void; onCreated: (path: string) => void;
  /** Receives the full receipt (cursor offset) when given; onCreated still fires. */
  onCreatedReceipt?: (receipt: { path: string; cursor_byte?: number }) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState("");
  const [folder, setFolder] = useState("");
  const [template, setTemplate] = useState("");
  const [folders, setFolders] = useState<string[]>([]);
  const templates = useTemplates(host);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    const trigger = document.activeElement;
    dialog.current?.showModal();
    let live = true;
    foldersOfVault(host).then((items) => { if (live) setFolders(items); }, () => {});
    return () => { live = false; if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus(); };
  }, [host]);
  const label = t("note.new", "New note");
  return (
    <dialog ref={dialog} className="new-object" aria-label={label} onClose={onClose}
      onCancel={(event) => { if (saving) event.preventDefault(); }}>
      <form className="new-object-box" onSubmit={async (event) => {
        event.preventDefault();
        if (saving || !title.trim() || !host.createNote) return;
        setSaving(true);
        setError("");
        try {
          const receipt = await host.createNote({ title: title.trim(), folder, templatePath: template || undefined });
          onCreatedReceipt?.(receipt);
          onCreated(receipt.path);
        } catch (problem) {
          setError(errorMessage(problem));
          setSaving(false);
        }
      }}>
        <h2>{label}</h2>
        <label>{t("note.title", "Title")}
          <input value={title} autoFocus required disabled={saving} onChange={(event) => setTitle(event.currentTarget.value)} />
        </label>
        <TemplatePicker list={templates} value={template} disabled={saving} onChange={setTemplate}
          onNewTemplate={async (folderName) => {
            // Create the first template in the templates folder and open it
            // so the beginner writes the shape, then it is picked from here.
            try {
              setSaving(true);
              const receipt = await host.createNote!({ title: t("templates.untitled", "Untitled template"), folder: folderName, body: "" });
              setTemplate(receipt.path);
              onCreated(receipt.path);
            } catch (problem) {
              setError(errorMessage(problem));
            } finally { setSaving(false); }
          }} />
        <details>
          <summary>{t("note.creationOptions", "Folder")}</summary>
          <label>{t("note.folder", "Folder")}
            <select aria-label={t("note.folder", "Folder")} value={folder} disabled={saving} onChange={(event) => setFolder(event.currentTarget.value)}>
              <option value="" title={t("note.vaultRootPrecise", "Vault root")}>{t("note.vaultRoot", "Main notebook")}</option>
              {folders.map((path) => <option key={path}>{path}</option>)}
            </select>
          </label>
        </details>
        {error && <p role="alert" className="notice">{error}</p>}
        <div className="actions">
          <button type="submit" disabled={saving || !title.trim()}>{t("note.create", "Create note")}</button>
          <button type="button" className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>{t("common.cancel", "Cancel")}</button>
        </div>
      </form>
    </dialog>
  );
}

/** A Daily is its day: the one thing asked before it is opened. */
function DayForm({ day, disabled, onDay, onSubmit }: { day: string; disabled: boolean; onDay: (day: string) => void; onSubmit: () => void }) {
  return (
    <form id="new-daily" onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
      <input type="date" autoFocus required aria-label={t("daily.day", "Day")} value={day} disabled={disabled} onChange={(event) => onDay(event.currentTarget.value)} />
    </form>
  );
}

/**
 * Creates the object from its type's template as soon as a type is chosen:
 * no title or property form first. The note opens in the editor with its title
 * selected, and its frontmatter keys are filled in the normal properties card.
 * All writes go through the revision-checked host path.
 */
export function NewObjectDialog({ host, types, initialType, template, ask = false, canWrite, onClose, onCreated, onCursor, daily }: {
  host: NoteHost;
  types: ObjectType[];
  /** A chosen type creates at once; null first offers the compact type menu. */
  initialType: string | null;
  /** Another template of the type to start from. */
  template?: string;
  /** Asks which template when the type has more than one. */
  ask?: boolean;
  canWrite: boolean;
  onClose: () => void;
  /** Called with the receipt once the object exists; the caller opens it. */
  onCreated: (receipt: ObjectReceipt, status: string) => void;
  /** Where to start writing, for an object that has its name already. */
  onCursor?: (byte: number) => void;
  /** Opens a day's note, made when it is missing. With it a new Daily asks for its day, never for a title. */
  daily?: (day: string) => Promise<void>;
}) {
  const objectNotebook = useNotebook() === "objects";
  const dialog = useRef<HTMLDialogElement>(null);
  // `close()` queues a `close` event. When this unmounts after a successful
  // create, that event can arrive after another dialog mounts; it must not
  // close the replacement before its refusal is rendered.
  const closing = useRef(false);
  const started = useRef("");
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const typeName = startingTypeName(types, initialType, "");
  const type = types.find((candidate) => candidate.name === typeName);

  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal?.();
    return () => { closing.current = true; element?.close?.(); };
  }, []);

  /** The type whose templates are offered. */
  const [asking, setAsking] = useState<string | null>(null);
  const offered = types.find((candidate) => candidate.name === (asking ?? (ask && !template ? typeName : "")) && candidate.templates?.length);

  const [day, setDay] = useState<string | null>(null);
  const askDay = !!daily && (day !== null || typeName === "Daily");
  async function openDay() {
    if (!isDay(day ?? todayString()) || busy || !canWrite) return;
    setBusy(true);
    setProblem("");
    try { await daily!(day ?? todayString()); } catch (error) { setProblem(objectErrorMessage(error)); setBusy(false); }
  }

  async function createDirect(chosen: ObjectType | undefined = type, from = template) {
    if (daily && chosen?.name === "Daily") { setDay(day ?? todayString()); return; }
    if (!chosen || !host.createObject || busy || !canWrite || started.current === chosen.name) return;
    started.current = chosen.name;
    setBusy(true);
    setProblem("");
    try {
      const { receipt, title, named } = await createUntitled(host, chosen, from ? { template: from } : {});
      // A name that is already right is not what comes next: the template says where to write.
      if (!named || receipt.cursor_byte == null) selectCreatedTitle(title, document, window, (fn) => { requestAnimationFrame(fn); });
      else onCursor?.(receipt.cursor_byte);
      onCreated(receipt, objectNotebook ? createdObjectSentence(receipt) : createdSentence(receipt));
    } catch (error) {
      // A refused name or missing template leaves the picker usable for a try
      // with another type or a unique title.
      started.current = "";
      setProblem(objectErrorMessage(error));
      setBusy(false);
    }
  }

  // The types can arrive after the dialog opens: create once one is available.
  useEffect(() => {
    if (initialType && type && !offered) void createDirect();
  }, [type?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const label = t("workspace.newObject", "New object");
  const title = askDay ? t("daily.whichDay", "Which day? A day that has a note already is opened.") : offered ? t("objects.chooseTemplate", "Choose what the new {type} starts from.", { type: typeWord(offered) }) : t("objects.createdHint", "Choose a type to create it now, then fill in its details in the note.");
  return (
    <dialog ref={dialog} className="new-object" aria-label="New object"
      onClose={() => { if (!closing.current) onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="new-object-box">
        <header>
          <h2>{askDay ? t("objects.newType", "New {type}", { type: "Daily" }) : label}</h2>
          <button type="button" className="icobtn" aria-label={t("common.close", "Close")} onClick={onClose}><Icon name="x" /></button>
        </header>
        <p className="instruction">{title}</p>
        {askDay ? (
          <DayForm day={day ?? todayString()} disabled={busy} onDay={setDay} onSubmit={() => { void openDay(); }} />
        ) : offered ? (
          <div className="new-object-fields" role="menu" aria-label={t("objects.templates", "Templates")}>
            {templatesOf(offered).map((path, index) => (
              <button key={path} type="button" role="menuitem" data-start-from={path} autoFocus={index === 0} disabled={!canWrite || busy} onClick={() => { void createDirect(offered, path); }}>
                <Icon name={iconFor(offered.icon)} color={typeColor(offered)} /><span>{objectName(path)}{index === 0 && <small> · {t("objects.defaultTemplate", "Default")}</small>}</span>
              </button>
            ))}
          </div>
        ) : initialType === null ? (
          <div className="new-object-fields" role="menu" aria-label={t("objects.types", "Object types")}>
            {types.map((candidate) => (
              <button key={candidate.name} type="button" role="menuitem" tabIndex={-1}
                disabled={!canWrite || busy} onClick={() => { if (candidate.templates?.length && !(daily && candidate.name === "Daily")) setAsking(candidate.name); else void createDirect(candidate); }}>
                <Icon name={iconFor(candidate.icon)} color={typeColor(candidate)} /><span>{candidate.name}</span>
              </button>
            ))}
          </div>
        ) : (
          <p className="instruction" role="status">
            {busy ? t("objects.creating", "Creating {type}…", { type: typeName }) : ""}
          </p>
        )}
        {!canWrite && <p className="instruction" role="status">{t("objects.readOnly", "This vault is open read-only.")}</p>}
        {problem && <p className="obj-problem" role="alert">{problem}</p>}
        <div className="actions">
          {askDay && <button type="submit" form="new-daily" disabled={busy || !canWrite}>{t("daily.openDay", "Open day")}</button>}
          <button type="button" className="secondary" onClick={onClose}>{t("common.cancel", "Cancel")}</button>
        </div>
      </div>
    </dialog>
  );
}
