import { useEffect, useRef, useState } from "react";
import { DEFAULT_DAILY_APP_SETTINGS, dailySettings } from "./daily-model.ts";
import { errorMessage, type NoteHost, type VaultTask } from "./host.ts";
import { t } from "./i18n.ts";
import { useSettings } from "./settings.tsx";
import {
  EMPTY_TASK_DIALOG, TASK_DIALOG_STATUSES, composeDialogTask, taskLineRange, type TaskDialogValue,
} from "./task-dialog-model.ts";
import { localDate, setTaskStatus } from "./tasks-model.ts";

// One dialog for every "New task" entry point: the Tasks view, the command
// palette and the Daily note all dispatch the same event, so there is exactly
// one component and one save path.

export const NEW_TASK_EVENT = "frostflake:new-task";
export const TASKS_CHANGED_EVENT = "frostflake:tasks-changed";

export function openTaskDialog(detail?: { target?: string }): void {
  window.dispatchEvent(new CustomEvent(NEW_TASK_EVENT, { detail: detail ?? {} }));
}

export function TaskDialog({ host, canWrite }: { host: NoteHost; canWrite: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState<TaskDialogValue>(EMPTY_TASK_DIALOG);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const { settings } = useSettings();

  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ target?: string }>).detail;
      setValue({ ...EMPTY_TASK_DIALOG, target: detail?.target ?? "" });
      setError("");
      dialog.current?.showModal();
    };
    window.addEventListener(NEW_TASK_EVENT, open);
    return () => window.removeEventListener(NEW_TASK_EVENT, open);
  }, []);

  function change<K extends keyof TaskDialogValue>(key: K, next: TaskDialogValue[K]) {
    setValue((current) => ({ ...current, [key]: next }));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (saving || !canWrite || !host.addTask || !value.text.trim()) return;
    setSaving(true);
    setError("");
    try {
      const composed = composeDialogTask(value, localDate(new Date()));
      if ("error" in composed) { setError(composed.error); return; }
      const today = localDate(new Date());
      const receipt = await host.addTask(composed.text, value.target.trim() || undefined,
        dailySettings({ ...DEFAULT_DAILY_APP_SETTINGS, ...settings }));
      if (composed.status !== "open") {
        // The append receipt points at the insertion, not at the checkbox
        // line: find the written line's byte range in the note we just saved.
        const latest = await host.readNote(receipt.path);
        const written = composed.text.split(/\s+/).filter(Boolean).join(" ");
        const range = taskLineRange(latest.source, written);
        if (!range) { setError(t("tasks.dialogNotFound", "The task was added, but its status could not be set. Set it in the task view.")); return; }
        const created: VaultTask = {
          path: receipt.path, revision: latest.revision, line: 0,
          start_byte: range.start, end_byte: range.end,
          status: "open", text: written, tags: [],
        };
        const outcome = await setTaskStatus(host, created, composed.status, today);
        if (outcome === "conflict") { setError(t("tasks.dialogConflict", "The note changed while saving; nothing was changed. Try again.")); return; }
      }
      dialog.current?.close();
      window.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT));
    } catch (problem) {
      setError(errorMessage(problem));
    } finally {
      setSaving(false);
    }
  }

  const label = t("tasks.newDialog", "New task");
  return (
    <dialog ref={dialog} className="new-object task-dialog" aria-label={label}
      onClose={() => setError("")} onCancel={(event) => { if (saving) event.preventDefault(); }}>
      <form className="new-object-box" onSubmit={(event) => void save(event)}>
        <h2>{label}</h2>
        <label>{t("tasks.newText", "Task text")}
          <textarea autoFocus rows={3} required value={value.text} disabled={saving}
            onChange={(event) => change("text", event.currentTarget.value)} />
        </label>
        <div className="task-dialog-grid">
          <label>{t("tasks.newStatus", "Status")}
            <select aria-label={t("tasks.newStatus", "Status")} value={value.status} disabled={saving}
              onChange={(event) => change("status", event.currentTarget.value)}>
              {TASK_DIALOG_STATUSES.map((status) => (
                <option key={status.id} value={status.id}>{t(`tasks.status.${status.id}`, status.label)}</option>
              ))}
            </select>
          </label>
          <label>{t("tasks.newPriority", "Priority")}
            <select aria-label={t("tasks.newPriority", "Priority")} value={value.priority} disabled={saving}
              onChange={(event) => change("priority", event.currentTarget.value)}>
              <option value="">{t("tasks.noPriority", "No priority")}</option>
              <option value="highest">{t("tasks.priority.highest", "Highest")}</option>
              <option value="high">{t("tasks.priority.high", "High")}</option>
              <option value="medium">{t("tasks.priority.medium", "Medium")}</option>
              <option value="low">{t("tasks.priority.low", "Low")}</option>
              <option value="lowest">{t("tasks.priority.lowest", "Lowest")}</option>
            </select>
          </label>
          <label>{t("tasks.newDue", "Due date")}
            <input value={value.due} disabled={saving} placeholder={t("tasks.dateHint", "tomorrow, fri, next week…")}
              onChange={(event) => change("due", event.currentTarget.value)} />
          </label>
          <label>{t("tasks.newScheduled", "Scheduled")}
            <input value={value.scheduled} disabled={saving} placeholder={t("tasks.dateHint", "tomorrow, fri, next week…")}
              onChange={(event) => change("scheduled", event.currentTarget.value)} />
          </label>
          <label>{t("tasks.newStart", "Start")}
            <input value={value.start} disabled={saving} placeholder={t("tasks.dateHint", "tomorrow, fri, next week…")}
              onChange={(event) => change("start", event.currentTarget.value)} />
          </label>
          <label>{t("tasks.newRepeat", "Repeat")}
            <input value={value.repeat} disabled={saving} placeholder={t("tasks.repeatHint", "every week")}
              onChange={(event) => change("repeat", event.currentTarget.value)} />
          </label>
          <label>{t("tasks.newTarget", "Note")}
            <input value={value.target} disabled={saving} placeholder={t("tasks.newTargetHint", "Today’s daily note")}
              onChange={(event) => change("target", event.currentTarget.value)} />
          </label>
        </div>
        <p className="instruction">{t("tasks.newHint", "Leave the note empty for today’s daily note. Dates understand tomorrow, fri, or next week; fields are written in Obsidian Tasks format.")}</p>
        {error && <p role="alert" className="task-dialog-error">{error}</p>}
        <div className="actions">
          <button type="submit" disabled={!canWrite || !value.text.trim() || saving}>
            {saving ? t("common.saving", "Saving…") : t("tasks.add", "Add task")}
          </button>
          <button type="button" className="secondary" disabled={saving} onClick={() => dialog.current?.close()}>
            {t("common.cancel", "Cancel")}
          </button>
        </div>
      </form>
    </dialog>
  );
}