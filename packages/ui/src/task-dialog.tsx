import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { usePaths } from "./use-paths.ts";
import { boxOf } from "./base-popover";
import { useDailySettings } from "./ai-daily";
import type { VaultTask } from "./host.ts";
import { makeTask, type Made } from "./inbox-finish.ts";
import { useNotebook } from "./notebook-kind";
import { t } from "./i18n.ts";
import { Icon } from "./icons";
import type { Box } from "./menu-anchor";
import { useIsMobile } from "./mobile";
import { PhoneSheet, usePhoneLayer } from "./phone-sheet";
import { useSettings } from "./settings.tsx";
import { addedAs, addedTo, messageOf, taskNotice, type TaskActions } from "./task-actions.ts";
import { EMPTY_DRAFT, draftChange, draftDetails, draftOf, draftWith, type TaskDraft } from "./task-dialog-model.ts";
import { FieldPopover, StatusMark, fieldInfo, useTaskStore, type TaskField } from "./task-parts";
import { PRIORITIES, dateLabel, localDate, noteName, plainTitle, statusChoices, statusInfo, taskKey } from "./tasks-model.ts";

// The one window for a task, new or old. Every way in (the overview, a panel
// in a note, a query result, the slash menu, the command palette, the daily
// note) sends the same event, so there is one component and one save path.

export const NEW_TASK_EVENT = "frostflake:new-task";
export const TASKS_CHANGED_EVENT = "frostflake:tasks-changed";

export type TaskDialogRequest = {
  /** The task to edit; without one the window makes a new task. */
  task?: VaultTask;
  /** How its note is written; the shared way when left out. */
  actions?: TaskActions;
  /** What a new task starts with. */
  draft?: Partial<TaskDraft>;
  /** Puts the finished line somewhere else than at the end of a note (the slash menu: at the caret). */
  insert?: (line: string) => void;
  /** A capture becomes the task: the rest of its text goes along, and `keep` makes the task and puts the capture away. */
  capture?: { rest: string; keep: (make: () => Promise<Made>) => Promise<void> };
  /** The window is gone, with or without a task. */
  closed?: () => void;
};

export function openTaskDialog(detail: TaskDialogRequest = {}): void {
  window.dispatchEvent(new CustomEvent(NEW_TASK_EVENT, { detail }));
}

export function TaskDialog({ quick }: {
  /** The small form a phone opens first. */
  quick?: (done: () => void) => ReactNode;
}) {
  const phone = useIsMobile();
  const small = useRef(false);
  small.current = phone && !!quick;
  const [quickly, setQuickly] = useState(false);
  const store = useTaskStore();
  const dialog = useRef<HTMLDialogElement>(null);
  const [request, setRequest] = useState<TaskDialogRequest | null>(null);
  const [draft, setDraft] = useState<TaskDraft>(EMPTY_DRAFT);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [field, setField] = useState<{ id: TaskField; at: Box } | null>(null);
  const objects = useNotebook() === "objects";
  /** A capture's task: a note of its own, or a line in a note. */
  const [ownNote, setOwnNote] = useState(false);
  const kind = useRef(objects);
  kind.current = objects;
  const { settings } = useSettings();
  const asObject = useRef(false);
  asObject.current = settings.newTasks === "object";
  const daily = useDailySettings();
  usePhoneLayer(request !== null, () => close());

  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<TaskDialogRequest>).detail ?? {};
      if (small.current && !detail.task && !detail.draft && !detail.insert) { setQuickly(true); return; }
      setRequest(detail);
      setDraft(detail.task ? draftOf(detail.task) : { ...EMPTY_DRAFT, ...detail.draft });
      setOwnNote(detail.capture ? kind.current : asObject.current && !detail.draft?.target);
      setError("");
      setField(null);
      if (!dialog.current?.open) dialog.current?.showModal();
    };
    window.addEventListener(NEW_TASK_EVENT, open);
    return () => window.removeEventListener(NEW_TASK_EVENT, open);
  }, []);
  useEffect(() => () => request?.closed?.(), [request]);
  const choosesNote = request !== null && !request.task && !request.insert;
  const { host } = store ?? {};
  const paths = usePaths(host!, choosesNote && host ? { endings: [".md"] } : null, draft.target).paths ?? [];

  function close() {
    dialog.current?.close();
    setRequest(null);
    setField(null);
  }
  if (!store) return null;
  const { task } = request ?? {};
  const actions = request?.actions ?? store.actions;
  const { canWrite } = store;
  const change = (part: Partial<TaskDraft>) => setDraft((current) => ({ ...current, ...part }));

  async function save() {
    if (saving || !canWrite || !draft.text.trim()) return;
    setSaving(true);
    setError("");
    try {
      if (task) await saveOld(task);
      else await saveNew();
    } catch (problem) {
      setError(messageOf(problem));
    } finally {
      setSaving(false);
    }
  }

  async function saveOld(old: VaultTask) {
    const edit = draftChange(old, draft);
    let current: VaultTask | null = old;
    if (edit) {
      const outcome = await actions.save(old, edit);
      if (outcome !== "saved") { if (outcome === "conflict") setError(t("tasks.conflictOpen", "The note changed in the meantime. Close this window and open the task again.")); return; }
    }
    for (const other of draft.waits) {
      if (edit || other !== draft.waits[0]) current = current && await actions.refresh(current, edit?.text ?? undefined);
      if (!current || await actions.waitFor(current, other, store!.tasks) === "conflict") break;
    }
    close();
  }

  async function saveNew() {
    const ids: string[] = [];
    for (const other of draft.waits) {
      const id = await store!.actions.idOf(other, store!.tasks);
      if (id) ids.push(id);
    }
    const { text, details } = draftDetails(draft, ids);
    const today = localDate(new Date());
    if (request?.insert) {
      request.insert(await store!.host.newTaskLine!(text, details, store!.filter, today));
      close();
      return;
    }
    const target = draft.target.trim();
    if (request?.capture) {
      const own = ownNote && !!store!.host.addTaskNote;
      await request.capture.keep(() => makeTask(store!.host, { own, text, daily, today, target: target ? notePath(target) : undefined,
        details: { ...details, ...(request.capture!.rest ? { under: request.capture!.rest } : {}) } }));
      close();
      return;
    }
    if (ownNote && store!.host.addTaskNote) {
      const { path } = await store!.host.addTaskNote(text, details);
      close();
      window.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT, { detail: { path } }));
      taskNotice({ text: addedAs(path) });
      return;
    }
    const receipt = await store!.host.addTask!(text, target ? notePath(target) : undefined,
      daily, details);
    close();
    window.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT, { detail: { path: receipt.path } }));
    taskNotice({ text: addedTo(receipt.path, !target) });
  }

  const text = (id: TaskField): string | null => {
    const day = (value?: string) => (value ? dateLabel(value, store.today) : null);
    switch (id) {
      case "due": return day(draft.due);
      case "scheduled": return day(draft.scheduled);
      case "start": return day(draft.start);
      case "time": return draft.time ?? null;
      case "repeat": return draft.repeat ?? null;
      case "onCompletion": return draft.on_completion === "delete" ? t("tasks.deleteDone", "Delete it from the note") : null;
      case "dependsOn": {
        const names = [...draft.depends_on.map((own) => store.tasks.find((other) => other.id === own))
          .map((other) => (other ? plainTitle(other) : t("tasks.missingTask", "A task that is gone"))), ...draft.waits.map(plainTitle)];
        return names.length ? names.join(", ") : null;
      }
      default: return null;
    }
  };
  const empty: Partial<Record<TaskField, string>> = {
    due: t("tasks.pickDay", "Pick a day"), scheduled: t("tasks.pickDay", "Pick a day"), start: t("tasks.pickDay", "Pick a day"),
    time: t("tasks.noTime", "No time"), repeat: t("tasks.noRepeat", "Does not repeat"), dependsOn: t("tasks.waitsNothing", "Nothing"), onCompletion: t("tasks.keepDone", "Keep it in the note"),
  };
  const openField = (id: TaskField) => (event: MouseEvent<HTMLElement>) => setField({ id, at: boxOf(event.currentTarget) });
  const label = task ? t("tasks.editTask", "Edit task") : t("tasks.newDialog", "New task");
  const rows: TaskField[] = ["due", "time", "scheduled", "start", "repeat", "dependsOn", ...(task?.object ? [] : ["onCompletion" as const])];
  return <>
    {quickly && <PhoneSheet title={t("tasks.newDialog", "New task")} className="task-quick-sheet" onClose={() => setQuickly(false)}>{quick?.(() => setQuickly(false))}</PhoneSheet>}
    <dialog ref={dialog} className="task-dialog" aria-label={label} onClose={() => { setRequest(null); setField(null); }}
      onCancel={(event) => { if (saving) event.preventDefault(); }}
      onPointerDown={(event) => { if (event.target === event.currentTarget && !saving && !(task ? draftChange(task, draft) : draft.text.trim())) close(); }}>
      {request && <form className="task-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <span className="sheet-grip" aria-hidden="true" />
        <header>
          <StatusMark status={draft.status} object={task?.object} />
          <textarea className="task-form-title" autoFocus={!task} rows={1} required aria-label={t("tasks.name", "Task name")} disabled={saving || !canWrite}
            placeholder={t("tasks.nameHint", "What needs doing?")} value={draft.text}
            onChange={(event) => change({ text: event.currentTarget.value.replace(/\n/g, " ") })}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); } }} />
          <button type="button" className="icobtn" aria-label={t("common.close", "Close")} disabled={saving} onClick={close}><Icon name="x" /></button>
        </header>
        {/* At the caret only a line fits; there the description is written under it. */}
        {!task?.object && !request.insert && !request.capture?.rest && <textarea className="task-form-detail" rows={2} aria-label={t("tasks.description", "Description")}
          placeholder={t("tasks.descriptionHint", "Add a description")} disabled={saving || !canWrite} value={draft.detail}
          onChange={(event) => change({ detail: event.currentTarget.value })}
          onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(); } }} />}
        {task?.object && task.detail && <button type="button" className="task-form-detail" title={t("tasks.openObject", "Open its page")}
          onClick={() => { close(); store.open(task); }}>{task.detail}</button>}
        <fieldset disabled={saving || !canWrite}>
          <legend>{t("tasks.field.status", "Status")}</legend>
          <div className="seg" role="radiogroup" aria-label={t("tasks.field.status", "Status")}>
            {statusChoices(draft.status).map((status) => <button key={status.id} type="button" role="radio" aria-checked={statusInfo(draft.status).id === status.id}
              aria-pressed={statusInfo(draft.status).id === status.id} onClick={() => change({ status: status.id })}>{status.label}</button>)}
          </div>
        </fieldset>
        <fieldset disabled={saving || !canWrite}>
          <legend>{t("tasks.field.priority", "Priority")}</legend>
          <div className="seg" role="radiogroup" aria-label={t("tasks.field.priority", "Priority")}>
            {[{ id: undefined, label: t("tasks.priority.none", "None") }, ...[...PRIORITIES].reverse()].map(({ id, label: name }) =>
              <button key={name} type="button" role="radio" aria-checked={draft.priority === id} aria-pressed={draft.priority === id} onClick={() => change({ priority: id })}>{name}</button>)}
          </div>
        </fieldset>
        <div className="task-form-grid">
          {rows.map((id) => <div className="task-form-field" key={id}>
            <span id={`task-field-${id}`}>{fieldInfo(id).label}</span>
            <button type="button" data-field={id} aria-labelledby={`task-field-${id} task-value-${id}`} disabled={saving || !canWrite} onClick={openField(id)}>
              <Icon name={fieldInfo(id).icon} /><span id={`task-value-${id}`} className={text(id) === null ? "none" : undefined}>{text(id) ?? empty[id]}</span><Icon name="down" />
            </button>
          </div>)}
        </div>
        <div className="task-form-field">
          <span id="task-field-tags">{t("tasks.field.tags", "Tags")}</span>
          <button type="button" data-field="tags" aria-labelledby="task-field-tags task-value-tags" disabled={saving || !canWrite} onClick={openField("tags")}>
            <span id="task-value-tags" className="tchips">{draft.tags.map((tag) => <span key={tag} className="tchip tag"><Icon name="hash" />{tag}</span>)}
              <span className="none">{t("tasks.addTag", "Add a tag")}</span></span>
          </button>
        </div>
        {choosesNote && host?.addTaskNote && <fieldset disabled={saving || !canWrite}>
          <legend>{t("tasks.saveAs", "Save as")}</legend>
          <div className="seg task-save-as" role="radiogroup" aria-label={t("tasks.saveAs", "Save as")}>
            {[true, false].map((own) => <button key={String(own)} type="button" role="radio" aria-checked={ownNote === own} aria-pressed={ownNote === own} onClick={() => setOwnNote(own)}>
              {!own ? draft.target.trim() ? t("tasks.asLineIn", "A line in a note") : t("tasks.asLine", "A line in today’s note")
                : objects ? t("tasks.asObject", "An object") : t("tasks.asNote", "A note of its own")}</button>)}
          </div>
        </fieldset>}
        {choosesNote && !(ownNote && host?.addTaskNote) && <label className="task-form-field"><span>{t("tasks.newTarget", "Note")}</span>
          <input list="task-notes" value={draft.target} disabled={saving} placeholder={t("tasks.newTargetHint", "Today’s daily note")}
            onChange={(event) => change({ target: event.currentTarget.value })} />
          <datalist id="task-notes">{paths.slice(0, 2000).map((path) => <option key={path} value={path} />)}</datalist></label>}
        {request.capture?.rest && <div className="inbox-rest"><b>{ownNote ? t("tasks.restInNote", "Goes into the task’s own note") : t("tasks.restUnder", "Goes under the task, indented")}</b>
          <p>{request.capture.rest}</p></div>}
        {task && <div className="task-form-object"><Icon name="objects" />
          <span>{task.object ? t("tasks.isObject", "This task is an object with a page of its own.") : t("tasks.isLine", "This task is a line in {note}.", { note: noteName(task.path) })}</span>
          {task.object ? <button type="button" className="secondary" onClick={() => { close(); store.open(task); }}>{t("tasks.openPage", "Open")}</button>
            : canWrite && host?.convertTask && <button type="button" className="secondary" disabled={saving || draftChange(task, draft) !== null}
              title={draftChange(task, draft) ? t("tasks.saveFirst", "Save your changes first.") : undefined}
              onClick={() => { close(); void actions.convert(task); }}>{t("tasks.convert", "Turn into an object")}</button>}
        </div>}
        {error && <p role="alert" className="tproblem">{error}</p>}
        <footer>
          {task && canWrite && <button type="button" className="ghost danger" disabled={saving} onClick={() => { close(); void actions.remove(task); }}><Icon name="trash" />{t("tasks.delete", "Delete")}</button>}
          <span className="grow" />
          {task && !task.object && <button type="button" className="ghost" disabled={saving} onClick={() => { close(); store.open(task); }}>{t("tasks.openIn", "Open in {note}", { note: noteName(task.path) })}</button>}
          <button type="submit" disabled={!canWrite || !draft.text.trim() || saving}>
            {saving ? t("common.saving", "Saving…") : task ? t("common.save", "Save") : t("tasks.add", "Add task")}</button>
        </footer>
        {field && <FieldPopover field={field.id} at={field.at} task={task} object={!!task?.object} value={draft} onField={(id) => setField({ ...field, id })}
          onClose={() => setField(null)} onChange={(edit) => setDraft((current) => draftWith(current, edit))}
          onWait={(other) => setDraft((current) => (other.id ? { ...current, depends_on: [...current.depends_on, other.id] }
            : current.waits.some((own) => taskKey(own) === taskKey(other)) ? current : { ...current, waits: [...current.waits, other] }))} />}
      </form>}
    </dialog>
  </>;
}

function notePath(typed: string): string {
  return /\.md$/i.test(typed) ? typed : `${typed}.md`;
}
