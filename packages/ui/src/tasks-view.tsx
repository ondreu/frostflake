import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { errorMessage, type NoteHost, type TaskEdit, type TasksQueryResult, type VaultTask } from "./host";
import { Icon } from "./icons";
import { DEFAULT_DAILY_APP_SETTINGS, dailySettings } from "./daily-model";
import { useIsMobile } from "./mobile";
import { t } from "./i18n";
import { useSettings } from "./settings";
import {
  FILTER_CHIPS, GLOBAL_FILTER, boardColumns, completeTask, composeTaskText, dateLabel, daysFrom, findTask, isCancelled, isDone, isOpen,
  editTask, listGroups, localDate, matrixQuadrants, openCount, parseNaturalDate, queryGroups, taskKey, toggledStatus,
  type FilterChip,
} from "./tasks-model";

// The Tasks view: every checkbox task of the vault as a list, a board, or an
// Eisenhower matrix. The core finds the tasks and plans each edit as a byte
// patch (host.listTasks, host.planTaskEdit); this file only shows them and
// asks for status changes against the note revision the list was read at.

export type TaskMode = "list" | "board" | "matrix";

const MODES: { id: TaskMode; label: string; icon: "list" | "board" | "matrix" }[] = [
  { id: "list", label: t("tasks.viewList", "List"), icon: "list" },
  { id: "board", label: t("tasks.viewBoard", "Board"), icon: "board" },
  { id: "matrix", label: t("tasks.viewMatrix", "Matrix"), icon: "matrix" },
];

const STATUSES: { id: string; label: string }[] = [
  { id: "open", label: "Todo" },
  { id: "in_progress", label: "In progress" },
  { id: "done", label: "Done" },
  { id: "cancelled", label: "Cancelled" },
];

const PRIORITY_LABEL: Record<string, string> = {
  highest: "Highest", high: "High", medium: "Medium", low: "Low", lowest: "Lowest",
};

function noteName(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.md$/i, "");
}

export type TasksState = {
  /** Whether the host lists tasks at all. */
  enabled: boolean;
  /** Null until the first load. */
  tasks: VaultTask[] | null;
  error: string;
  notice: string;
  /** Local calendar day, refreshed with every load. */
  today: string;
  /** The task being saved, by key. */
  pending: string | null;
  selected: VaultTask | null;
  filter: string;
  select: (task: VaultTask | null) => void;
  reload: () => Promise<void>;
  /** Sets one task's status (a conflict reloads the list and says so). */
  setStatus: (task: VaultTask, status: string) => Promise<void>;
  setField: (task: VaultTask, edit: Extract<TaskEdit, { kind: "field" }>) => Promise<void>;
};

/**
 * Loads the vault's tasks (again when `refresh` changes) and applies status
 * edits. The editor owns it, so the sidebar count and the context panel see
 * the same list as the view. `onSaved` gets the note a save changed.
 */
export function useTasks(host: NoteHost, refresh: number, onSaved?: (path: string) => void): TasksState {
  const enabled = typeof host.listTasks === "function" && typeof host.planTaskEdit === "function";
  const [tasks, setTasks] = useState<VaultTask[] | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [today, setToday] = useState(() => localDate(new Date()));
  const [pending, setPending] = useState<string | null>(null);
  const [chosen, setChosen] = useState<VaultTask | null>(null);
  const [filter, setFilter] = useState(GLOBAL_FILTER);
  const latest = useRef(0);
  const saved = useRef(onSaved);
  saved.current = onSaved;

  const reload = useCallback(async () => {
    if (!host.listTasks) return;
    const run = ++latest.current;
    try {
      const currentFilter = await host.taskFilter?.() ?? GLOBAL_FILTER;
      const next = await host.listTasks({ globalFilter: currentFilter || null });
      if (run !== latest.current) return;
      setTasks(next);
      setFilter(currentFilter);
      setToday(localDate(new Date()));
      setError("");
    } catch (problem) {
      if (run === latest.current) setError(errorMessage(problem));
    }
  }, [host]);

  useEffect(() => { if (enabled) void reload(); }, [enabled, reload, refresh]);

  // The selected task as the newest list shows it (its note may have moved it).
  const selected = useMemo(() => {
    if (!chosen || !tasks) return null;
    return tasks.find((task) => taskKey(task) === taskKey(chosen) && task.text === chosen.text) ?? findTask(tasks, chosen);
  }, [chosen, tasks]);

  const applyEdit = useCallback(async (task: VaultTask, edit: TaskEdit) => {
    setPending(taskKey(task));
    setNotice("");
    try {
      const outcome = await editTask(host, task, edit);
      if (outcome === "conflict") {
        setNotice("The note changed since the list was loaded, so nothing was saved. The list is up to date again; try once more.");
      } else if (outcome === "saved") {
        saved.current?.(task.path);
      }
      await reload();
    } catch (problem) {
      setNotice(errorMessage(problem));
    } finally {
      setPending(null);
    }
  }, [host, reload]);

  return { enabled, tasks, error, notice, today, pending, selected, filter, select: setChosen, reload,
    setStatus: (task, status) => applyEdit(task, { kind: "status", status, today: localDate(new Date()) }),
    setField: applyEdit };
}

export function TaskSettingsSection({ host, canWrite, onSaved }: { host: NoteHost; canWrite: boolean; onSaved: () => void }) {
  const { settings, update } = useSettings();
  const phone = useIsMobile();
  const [draft, setDraft] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!host.taskFilter) return;
    let active = true;
    void host.taskFilter().then((filter) => { if (active) { setDraft(filter); setBroken(false); } },
      (error) => { if (active) { setBroken(true); setStatus(errorMessage(error)); } });
    return () => { active = false; };
  }, [host]);
  const save = (filter: string, keepOtherKeys: boolean) => {
    setBusy(true);
    setStatus("");
    const write = (text: string) => host.writeConfig(".frostflake/tasks.json", text);
    const finish = () => {
      setDraft(filter);
      setBroken(false);
      setStatus(t("tasks.filterSaved", "Task filter saved."));
      onSaved();
    };
    // Preserve any other keys already in the file (read-modify-write);
    // a missing or unreadable file just writes the filter alone.
    void (async () => {
      if (!keepOtherKeys) return write(JSON.stringify({ filter }, null, 2) + "\n");
      let raw: string | null = null;
      try { raw = await host.readText(".frostflake/tasks.json"); } catch { raw = null; }
      let merged: Record<string, unknown> = { filter };
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            merged = { ...(parsed as Record<string, unknown>), filter };
          }
        } catch { merged = { filter }; }
      }
      return write(JSON.stringify(merged, null, 2) + "\n");
    })().then(finish, (error) => setStatus(errorMessage(error))).finally(() => setBusy(false));
  };
  return <form className="settings-task-filter" onSubmit={(event) => {
    event.preventDefault();
    if (!canWrite || draft === null || busy) return;
    save(draft.trim(), true);
  }}>
    <label>{t("tasks.globalFilter", "Task tag")}
      <input value={draft ?? ""} readOnly={!canWrite || draft === null || busy} onChange={(event) => setDraft(event.currentTarget.value)} />
    </label>
    <p className="instruction">{t("tasks.globalFilterHint", "Leave this empty to include every checkbox.")}</p>
    {broken && <>
      <p role="alert">{t("tasks.filterBroken", "The task settings file could not be read, so the tag above may be stale. Reset it to the default to fix the file.")}</p>
      {canWrite && <button type="button" className="secondary" disabled={busy}
        onClick={() => save(GLOBAL_FILTER, false)}>{t("tasks.filterReset", "Reset task filter")}</button>}
    </>}
    {canWrite && <button type="submit" className="secondary" disabled={draft === null || busy}>{t("tasks.saveFilter", "Save task filter")}</button>}
    {status && <p role="status">{status}</p>}
    <fieldset className="task-workspace-settings">
      <legend>{t("tasks.workspacePreferences", "Workspace")}</legend>
      {!phone && <label>{t("tasks.defaultView", "Default task view")}
        <select aria-label={t("tasks.defaultView", "Default task view")} value={settings.tasksView} onChange={(event) => {
          const mode = MODES.find(({ id }) => id === event.currentTarget.value);
          if (mode) update({ tasksView: mode.id });
        }}>
          {MODES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label>}
      <label className="task-completed-setting"><input type="checkbox" checked={settings.tasksCompletedInList}
        onChange={(event) => update({ tasksCompletedInList: event.currentTarget.checked })} />
        {t("tasks.showCompletedInList", "Show completed tasks in List")}
      </label>
      {!phone && <label>{t("tasks.urgentWithin", "Matrix urgency in days")}
        <select aria-label={t("tasks.urgentWithin", "Matrix urgency in days")} value={settings.tasksUrgencyDays}
          onChange={(event) => update({ tasksUrgencyDays: Number(event.currentTarget.value) })}>
          {[0, 1, 2, 3, 7, 14, 30].map((days) => <option key={days} value={days}>{days}</option>)}
        </select>
      </label>}
    </fieldset>
  </form>;
}

/** The status mark: a box, half-filled while in progress, ticked when done, struck when cancelled. */
function Check({ task, canWrite, busy, onToggle }: {
  task: VaultTask; canWrite: boolean; busy?: boolean; onToggle?: () => void;
}) {
  const kind = isDone(task) ? "done" : isCancelled(task) ? "cancelled" : task.status === "in_progress" ? "progress" : "open";
  const label = { done: "Done", cancelled: "Cancelled", progress: "In progress", open: "Open" }[kind];
  if (!canWrite) {
    return <span className={`tcheck ${kind} static`} role="img" aria-label={label} />;
  }
  return (
    <button type="button" className={`tcheck ${kind}`} role="checkbox" aria-checked={kind === "done"}
      aria-label={`${task.text}: ${label}`} disabled={busy}
      onClick={(event) => { event.stopPropagation(); onToggle?.(); }} />
  );
}

function Chips({ task }: { task: VaultTask }) {
  const priority = task.priority && task.priority !== "medium" ? task.priority : null;
  return (
    <>
      {priority && <span className={`tprio ${priority}`} title={`Priority: ${PRIORITY_LABEL[priority]}`}>{PRIORITY_LABEL[priority]}</span>}
      {task.tags.map((tag) => <span key={tag} className="u-tag ttag">{tag}</span>)}
      {task.repeat && <span className="tprio" title={`Repeats ${task.repeat}`}>Repeats</span>}
    </>
  );
}

function DueChip({ task, today }: { task: VaultTask; today: string }) {
  if (isDone(task) && task.completion) {
    return <span className="tdue" title={`Completed ${task.completion}`}>Done {dateLabel(task.completion, today)}</span>;
  }
  if (!task.due) return null;
  const late = isOpen(task) && (daysFrom(today, task.due) ?? 0) < 0;
  return <span className={late ? "tdue late" : "tdue"} title={task.due}>{dateLabel(task.due, today)}</span>;
}

export function TaskQueryBlock({ host, source, refresh, open }: {
  host: NoteHost;
  source: string;
  refresh?: number;
  open: (task: VaultTask) => void;
}) {
  const [result, setResult] = useState<TasksQueryResult | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!host.queryTasks) return;
    let active = true;
    setResult(null);
    setError("");
    void host.queryTasks(source).then(
      (value) => { if (active) setResult(value); },
      (failure) => { if (active) setError(errorMessage(failure)); },
    );
    return () => { active = false; };
  }, [host, source, refresh, retry]);

  const label = t("tasks.query", "Task query");
  if (!host.queryTasks) return <section className="task-query" aria-label={label}>
    <p role="status">{t("tasks.queryUnavailable", "Task queries are not available in this app.")}</p>
  </section>;

  /** One completion, planned by the shared core at the revision the query read. */
  async function toggle(task: VaultTask) {
    if (busy) return;
    setBusy(taskKey(task));
    setNotice("");
    const done = !isDone(task) && !isCancelled(task);
    try {
      const result = await completeTask(host, task, done, localDate(new Date()));
      if (result.outcome === "conflict") {
        setNotice(t("tasks.queryConflict", "The note changed since the query was read. The query was refreshed; try again."));
      } else if (result.outcome === "saved" && done && task.repeat && !result.nextLine) {
        setNotice(t("tasks.spawnNone", "Completed. The repeat rule could not be read, so no next occurrence was added."));
      }
      setRetry((value) => value + 1);
    } catch (problem) {
      setNotice(errorMessage(problem));
    } finally {
      setBusy(null);
    }
  }

  /** A status change in the query block: done/open complete, others edit. */
  async function setQueryStatus(task: VaultTask, status: string) {
    if (status === "done" || status === "open") {
      if (busy) return;
      setBusy(taskKey(task));
      setNotice("");
      try {
        const done = status === "done";
        const result = await completeTask(host, task, done, localDate(new Date()));
        if (result.outcome === "conflict") {
          setNotice(t("tasks.queryConflict", "The note changed since the query was read. The query was refreshed; try again."));
        } else if (result.outcome === "saved" && done && task.repeat && !result.nextLine) {
          setNotice(t("tasks.spawnNone", "Completed. The repeat rule could not be read, so no next occurrence was added."));
        }
        setRetry((value) => value + 1);
      } catch (problem) {
        setNotice(errorMessage(problem));
      } finally {
        setBusy(null);
      }
      return;
    }
    if (busy) return;
    setBusy(taskKey(task));
    setNotice("");
    try {
      const outcome = await editTask(host, task, { kind: "status", status, today: localDate(new Date()) });
      if (outcome === "conflict") {
        setNotice(t("tasks.queryConflict", "The note changed since the query was read. The query was refreshed; try again."));
      }
      setRetry((value) => value + 1);
    } catch (problem) {
      setNotice(errorMessage(problem));
    } finally {
      setBusy(null);
    }
  }

  /** One field edit in the query block, planned by the shared core. */
  async function setField(task: VaultTask, edit: Extract<TaskEdit, { kind: "field" }>) {
    if (busy) return;
    setBusy(taskKey(task));
    setNotice("");
    try {
      const outcome = await editTask(host, task, edit);
      if (outcome === "conflict") {
        setNotice(t("tasks.queryConflict", "The note changed since the query was read. The query was refreshed; try again."));
      }
      setRetry((value) => value + 1);
    } catch (problem) {
      setNotice(errorMessage(problem));
    } finally {
      setBusy(null);
    }
  }

  const visible = (field: string) => result?.show?.includes(field) || !result?.hide?.includes(field);
  const groups = queryGroups(result);
  function metadata(task: VaultTask) {
    return [
      { field: "due date", value: task.due, label: t("tasks.field.due", "Due") },
      { field: "scheduled date", value: task.scheduled, label: t("tasks.field.scheduled", "Scheduled") },
      { field: "start date", value: task.start, label: t("tasks.field.start", "Start") },
      { field: "created date", value: task.created, label: t("tasks.field.created", "Created") },
      { field: "done date", value: task.completion, label: t("tasks.field.completed", "Completed") },
      { field: "priority", value: task.priority && PRIORITY_LABEL[task.priority], label: t("tasks.field.priority", "Priority") },
      { field: "recurrence rule", value: task.repeat, label: t("tasks.field.repeat", "Repeat") },
      { field: "tags", value: task.tags.join(" "), label: t("tasks.field.tags", "Tags") },
    ].filter(({ field, value }) => value && visible(field));
  }
  return <section className="task-query" aria-label={label} aria-busy={!result && !error}>
    <header>
      <h3>{label}</h3>
      <button type="button" className="icobtn" aria-label={t("tasks.refreshQuery", "Refresh task query")}
        onClick={() => setRetry((current) => current + 1)}><Icon name="refresh" /></button>
    </header>
    {error ? <><p role="alert">{error}</p><p className="instruction">{t("tasks.queryUnsupported", "Supported filters are listed in docs/tasks-query.md. The block itself was not changed.")}</p></> : !result ? <p role="status">{t("tasks.queryLoading", "Loading tasks…")}</p>
      : result.tasks.length === 0 && <p>{t("tasks.queryEmpty", "No tasks match this query.")}</p>}
    {notice && <p role="status">{notice}</p>}
    {groups.map(({ key, tasks }) => <div key={key}>
      {!!result?.groups?.length && visible("group headings") && <h4>{key || t("tasks.queryNoGroup", "Unspecified")}</h4>}
      <ul className="tlist">
        {tasks.map((task) => <li className="task-query-row" key={taskKey(task)}>
          <Check task={task} canWrite={!!host.editNote} busy={busy === taskKey(task)} onToggle={() => void toggle(task)} />
          <button type="button" className="ttl" onClick={() => open(task)}>{task.text}</button>
          {metadata(task).map(({ field, label: name, value }) => <span className="tprio" key={field}>{name} {value}</span>)}
          {!!host.editNote && <>
            <label className="task-query-edit">{t("tasks.field.due", "Due")}
              <input type="date" aria-label={t("tasks.field.due", "Due")} disabled={busy === taskKey(task)} defaultValue={task.due ?? ""}
                onBlur={(event) => {
                  const value = event.currentTarget.value || null;
                  if (value !== (task.due ?? null)) void setField(task, { kind: "field", field: "due", value });
                }} />
            </label>
            <label className="task-query-edit">{t("tasks.field.priority", "Priority")}
              <select aria-label={t("tasks.field.priority", "Priority")} disabled={busy === taskKey(task)} value={task.priority ?? ""}
                onChange={(event) => void setField(task, { kind: "field", field: "priority", value: event.currentTarget.value || null })}>
                <option value="">{t("tasks.noPriority", "No priority")}</option>
                {Object.entries(PRIORITY_LABEL).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
              </select>
            </label>
            <label className="task-query-edit">{t("tasks.field.status", "Status")}
              <select aria-label={t("tasks.field.status", "Status")} disabled={busy === taskKey(task)} value={task.status}
                onChange={(event) => void setQueryStatus(task, event.currentTarget.value)}>
                {STATUSES.map((status) => <option key={status.id} value={status.id}>{status.label}</option>)}
                {!STATUSES.some((status) => status.id === task.status) && <option value={task.status}>{task.status}</option>}
              </select>
            </label>
          </>}
          {visible("backlink") && <span className="tsrc">{noteName(task.path)}</span>}
        </li>)}
      </ul>
    </div>)}
    {!!result?.tasks.length && visible("task count") && <small>{t("tasks.queryCount", "Tasks: {count}", { count: result.tasks.length })}</small>}
  </section>;
}

function Row({ task, today, canWrite, selected, busy, onSelect, onToggle, onOpen }: {
  task: VaultTask; today: string; canWrite: boolean; selected: boolean; busy: boolean;
  onSelect: () => void; onToggle: () => void; onOpen: () => void;
}) {
  const closed = isDone(task) || isCancelled(task);
  return (
    <li className="trow" data-selected={selected} onClick={onSelect}>
      <Check task={task} canWrite={canWrite} busy={busy} onToggle={onToggle} />
      <button type="button" className={closed ? "ttl done" : "ttl"} title={`${task.path}, line ${task.line}`}
        onClick={(event) => { event.stopPropagation(); onSelect(); onOpen(); }}>{task.text}</button>
      <Chips task={task} />
      <DueChip task={task} today={today} />
      <span className="tsrc">{noteName(task.path)}</span>
      <button type="button" className="icobtn task-row-details"
        aria-label={t("tasks.detailsFor", "Details for {task}", { task: task.text })}
        aria-pressed={selected} onClick={(event) => { event.stopPropagation(); onSelect(); }}><Icon name="dots" /></button>
    </li>
  );
}

function Card({ task, today, selected, canWrite, busy, onSelect, onOpen, onStatus, onDragStart, onDragEnd }: {
  task: VaultTask; today: string; selected: boolean; canWrite: boolean; busy: boolean;
  onSelect: () => void; onOpen: () => void;
  onStatus?: (task: VaultTask, status: string) => void;
  onDragStart?: (event: React.DragEvent<HTMLDivElement>) => void; onDragEnd?: () => void;
}) {
  const closed = isDone(task) || isCancelled(task);
  return (
    <div className="tcard" data-selected={selected} onClick={onSelect} onDoubleClick={onOpen}
      draggable={!!onDragStart} onDragStart={onDragStart} onDragEnd={onDragEnd}
      title={`${task.path}, line ${task.line}. Double-click to open.`}>
      <b className={closed ? "done" : undefined}>{task.text}</b>
      <span className="tc-meta">
        <DueChip task={task} today={today} />
        <Chips task={task} />
      </span>
      {canWrite && onStatus && (
        <label className="task-card-status">{t("tasks.field.status", "Status")}
          <select aria-label={t("tasks.field.status", "Status")} disabled={busy} value={task.status}
            onClick={(event) => event.stopPropagation()}
            onChange={(event) => onStatus(task, event.currentTarget.value)}>
            {STATUSES.map((status) => <option key={status.id} value={status.id}>{status.label}</option>)}
            {!STATUSES.some((status) => status.id === task.status) && <option value={task.status}>{task.status}</option>}
          </select>
        </label>
      )}
    </div>
  );
}

const EMPTY: Record<FilterChip, string> = {
  open: "No open tasks. Nice.",
  today: "Nothing is due today or overdue.",
  week: "Nothing is due in the next 7 days.",
  done: "No finished tasks yet.",
};

type BoardProps = {
  tasks: VaultTask[];
  today: string;
  canWrite: boolean;
  selected: VaultTask | null;
  /** The task being saved, by key. */
  pending: string | null;
  onSelect: (task: VaultTask) => void;
  onToggle: (task: VaultTask) => void;
  /** Opens the note at the task's line. */
  onOpen: (task: VaultTask) => void;
  /** Sets a card's status from Board/Matrix (same semantics as the toggle). */
  onCardStatus?: (task: VaultTask, status: string) => void;
  /** Moves a task to a board column (Todo, In progress, Done, Cancelled). */
  onMoveTask?: (task: VaultTask, column: string) => void;
  filter?: string;
  actions?: React.ReactNode;
  toolPanel?: React.ReactNode;
};

/** The view itself: head, filters, and List, Board, or Matrix. Presentational: it holds only which of them is shown. */
export function TasksBoard({
  tasks, today, canWrite, selected, pending, onSelect, onToggle, onOpen, onCardStatus, onMoveTask,
  filter = GLOBAL_FILTER, actions, toolPanel,
}: BoardProps) {
  const onCardStatusOrToggle = onCardStatus ?? onToggle;
  const phone = useIsMobile();
  const { settings } = useSettings();
  const [desktopMode, setMode] = useState<TaskMode>(settings.tasksView);
  const mode = phone ? "list" : desktopMode;
  const [chip, setChip] = useState<FilterChip>("open");
  const [showCancelled, setShowCancelled] = useState(false);
  const open = openCount(tasks);
  const doneThisWeek = tasks.filter((task) => isDone(task) && task.completion
    && (daysFrom(today, task.completion) ?? -99) >= -6).length;
  const selectedKey = selected ? taskKey(selected) : null;
  const card = (task: VaultTask) => (
    <Card key={taskKey(task)} task={task} today={today} selected={taskKey(task) === selectedKey}
      canWrite={canWrite} busy={pending === taskKey(task)}
      onSelect={() => onSelect(task)} onOpen={() => onOpen(task)}
      onStatus={(item, status) => onCardStatusOrToggle(item, status)}
      onDragStart={onMoveTask && canWrite ? (event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("application/x-frostflake-task", taskKey(task));
      } : undefined} />
  );

  return (
    <section className="tasks-view" aria-label={t("tasks.title", "Tasks")}>
      <header className="tasks-top">
        <div className="tasks-head">
          <h2>{t("tasks.title", "Tasks")}</h2>
          <span className="tsub">{open} open{doneThisWeek ? ` · ${doneThisWeek} done this week` : ""}</span>
          <span className="grow" />
          {mode === "board" && (
            <label className="tcancelled">
              <input type="checkbox" checked={showCancelled} onChange={(event) => setShowCancelled(event.currentTarget.checked)} />
              Show cancelled
            </label>
          )}
          {!phone && <div className="seg" role="group" aria-label="Tasks view">
            {MODES.map((entry) => (
              <button key={entry.id} type="button" aria-pressed={mode === entry.id} onClick={() => setMode(entry.id)}>
                <Icon name={entry.icon} />{entry.label}
              </button>
            ))}
          </div>}
          {actions}
        </div>
        {mode === "list" && (
          <div className="tfilter-row" role="group" aria-label="Task filter">
            {FILTER_CHIPS.map((entry) => (
              <button key={entry.id} type="button" className="tfilter" aria-pressed={chip === entry.id}
                onClick={() => setChip(entry.id)}>{entry.label}</button>
            ))}
          </div>
        )}
      </header>
      {toolPanel}

      {tasks.length === 0 && (
        <div className="tasks-empty">
          <p><b>{t("tasks.empty", "No tasks yet.")}</b></p>
          <p>{filter ? t("tasks.emptyFilter", "Use {tag} on a checkbox line to add it to Tasks.", { tag: filter })
            : t("tasks.emptyAll", "Checkboxes in your notes appear here.")}</p>
        </div>
      )}

      {tasks.length > 0 && mode === "list" && (() => {
        const groups = listGroups(tasks, chip, today);
        if (chip === "open" && settings.tasksCompletedInList) groups.push(...listGroups(tasks, "done", today));
        if (!groups.length) return <p className="tasks-empty">{EMPTY[chip]}</p>;
        return (
          <div className="tasks-body">
            {groups.map((group) => (
              <section key={group.key} className="tgroup" aria-label={group.title}>
                <h3 className={group.key === "overdue" ? "tgroup-head overdue" : "tgroup-head"}>
                  {group.title}<span className="n">{group.tasks.length}</span>
                </h3>
                <ul className="tlist">
                  {group.tasks.map((task) => (
                    <Row key={taskKey(task)} task={task} today={today} canWrite={canWrite}
                      selected={taskKey(task) === selectedKey} busy={pending === taskKey(task)}
                      onSelect={() => onSelect(task)} onToggle={() => onToggle(task)} onOpen={() => onOpen(task)} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        );
      })()}

      {tasks.length > 0 && mode === "board" && (
        <div className="tasks-body">
          <div className="tboard" data-columns={showCancelled ? 4 : 3}>
            {boardColumns(tasks, showCancelled).map((column) => (
              <section key={column.key} className="tcol" aria-label={column.title}
                onDragOver={(event) => { if (onMoveTask && event.dataTransfer.types.includes("application/x-frostflake-task")) event.preventDefault(); }}
                onDrop={(event) => {
                  const key = event.dataTransfer.getData("application/x-frostflake-task");
                  const task = tasks.find((candidate) => taskKey(candidate) === key);
                  if (!task || !onMoveTask) return;
                  event.preventDefault();
                  onMoveTask(task, column.key);
                }}>
                <h3 className="tcol-head"><i className={column.key} />{column.title}<span className="n">{column.tasks.length}</span></h3>
                {column.tasks.map(card)}
                {column.tasks.length === 0 && <p className="tcol-empty">Nothing here.</p>}
              </section>
            ))}
          </div>
        </div>
      )}

      {tasks.length > 0 && mode === "matrix" && (
        <div className="tasks-body">
          <div className="tmatrix">
            {matrixQuadrants(tasks, today, settings.tasksUrgencyDays).map((quadrant) => (
              <section key={quadrant.key} className={`tquad ${quadrant.key}`} aria-label={quadrant.title}>
                <header><b>{quadrant.title}</b><span>{quadrant.hint}</span><span className="n">{quadrant.tasks.length}</span></header>
                {quadrant.tasks.map(card)}
                {quadrant.tasks.length === 0 && <p className="tcol-empty">Nothing here.</p>}
              </section>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

/** The Tasks view of the document panel, over the editor's task state. */
export function TasksView({ state, host, canWrite, onOpen, onCreated }: {
  state: TasksState;
  host: NoteHost;
  canWrite: boolean;
  /** Opens a note, at the byte where the task starts. */
  onOpen: (task: VaultTask) => void;
  onCreated: () => void;
}) {
  const { tasks, error, notice } = state;
  const { settings } = useSettings();
  const phone = useIsMobile();
  const [creating, setCreating] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [scheduled, setScheduled] = useState("");
  const [start, setStart] = useState("");
  const [repeat, setRepeat] = useState("");
  const [priority, setPriority] = useState("");
  const [tags, setTags] = useState("");
  const [target, setTarget] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [creationStatus, setCreationStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  function closeCreate() {
    setCreating(false);
    setTitle(""); setDue(""); setScheduled(""); setStart(""); setRepeat(""); setPriority(""); setTags(""); setTarget("");
    setDetailsOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  const createPanel = creating && host.addTask && <form className="task-create" aria-label={t("tasks.new", "Add task")} onKeyDown={(event) => {
    if (event.key === "Escape" && !saving) { event.preventDefault(); closeCreate(); }
  }} onSubmit={(event) => {
    event.preventDefault();
    if (!canWrite || !host.addTask || !title.trim() || saving) return;
    setSaving(true);
    setCreationStatus("");
    const composed = composeTaskText(title, due, priority,
      { scheduled: scheduled.trim() || undefined, start: start.trim() || undefined, repeat: repeat.trim() || undefined, tags }, localDate(new Date()));
    if (typeof composed === "object") {
      setCreationStatus(composed.error);
      setSaving(false);
      return;
    }
    void host.addTask(composed, target.trim() || undefined, dailySettings({ ...DEFAULT_DAILY_APP_SETTINGS, ...settings })).then((receipt) => {
      setTitle(""); setDue(""); setScheduled(""); setStart(""); setRepeat(""); setPriority(""); setTags(""); setTarget("");
      setDetailsOpen(false);
      closeCreate();
      setCreationStatus(target.trim()
        ? t("tasks.addedTo", "Task added to {path}.", { path: receipt.path })
        : t("tasks.added", "Task added to today’s daily note."));
      onCreated();
      void state.reload();
    }, (problem) => setCreationStatus(errorMessage(problem))).finally(() => setSaving(false));
  }}>
    <label>{t("tasks.newText", "Task text")}<input autoFocus value={title} required disabled={saving} onChange={(event) => setTitle(event.currentTarget.value)} /></label>
    <div className="task-create-more">
      <button type="button" className="secondary task-create-more-toggle" aria-expanded={detailsOpen}
        onClick={() => setDetailsOpen(!detailsOpen)}>{t("tasks.fields", "Dates and details")}</button>
      {detailsOpen && <div className="task-create-popover" role="group" aria-label={t("tasks.fields", "Dates and details")}>
      <div className="task-create-grid">
        <label>{t("tasks.newDue", "Due date")}<input value={due} disabled={saving} placeholder={t("tasks.dateHint", "tomorrow, fri, next week…")}
          onChange={(event) => setDue(event.currentTarget.value)} /></label>
        <label>{t("tasks.newScheduled", "Scheduled")}<input value={scheduled} disabled={saving} placeholder={t("tasks.dateHint", "tomorrow, fri, next week…")}
          onChange={(event) => setScheduled(event.currentTarget.value)} /></label>
        <label>{t("tasks.newStart", "Start")}<input value={start} disabled={saving} placeholder={t("tasks.dateHint", "tomorrow, fri, next week…")}
          onChange={(event) => setStart(event.currentTarget.value)} /></label>
        <label>{t("tasks.newRepeat", "Repeat")}<input value={repeat} disabled={saving} placeholder={t("tasks.repeatHint", "every week")}
          onChange={(event) => setRepeat(event.currentTarget.value)} /></label>
        <label>{t("tasks.newPriority", "Priority")}<select aria-label={t("tasks.newPriority", "Priority")} value={priority} disabled={saving}
          onChange={(event) => setPriority(event.currentTarget.value)}>
          <option value="">{t("tasks.noPriority", "No priority")}</option>
          {Object.entries(PRIORITY_LABEL).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
        </select></label>
        <label className="task-create-wide">{t("tasks.tags", "Tags")}<input value={tags} placeholder="work, home" disabled={saving} onChange={(event) => setTags(event.currentTarget.value)} /></label>
        <label className="task-create-wide">{t("tasks.newTarget", "Note")}<input value={target} disabled={saving}
          placeholder={t("tasks.newTargetHint", "Today's daily note")}
          onChange={(event) => setTarget(event.currentTarget.value)} /></label>
      </div>
      </div>}
    </div>
    <p className="instruction">{t("tasks.newHint", "Leave the note empty for today's daily note. Dates understand tomorrow, fri, or next week; they are written in Obsidian Tasks syntax.")}</p>
    <div className="actions">
      <button type="submit" disabled={!title.trim() || saving}>{t("tasks.new", "Add task")}</button>
      <button type="button" className="secondary" disabled={saving} onClick={closeCreate}>{t("common.cancel", "Cancel")}</button>
    </div>
  </form>;
  return (
    <div className="tasks-host">
      {error && <p className="banner" role="alert">{error}</p>}
      {notice && <p className="banner" role="status">{notice}</p>}
      {creationStatus && <p className="banner" role="status">{creationStatus}</p>}
      {!tasks && !error && <p className="instruction">Loading tasks…</p>}
      {tasks && (
        <TasksBoard key={settings.tasksView} tasks={tasks} today={state.today} canWrite={canWrite} selected={state.selected} pending={state.pending} filter={state.filter}
          toolPanel={createPanel}
          actions={canWrite && host.addTask ? <button ref={trigger} type="button" className="secondary" aria-expanded={creating}
            onClick={() => { setCreating(!creating); setCreationStatus(""); }}><Icon name="plus" />{t("tasks.new", "Add task")}</button> : undefined}
          onSelect={state.select} onOpen={onOpen}
          onCardStatus={(task, status) => void state.setStatus(task, status)}
          onToggle={(task) => void state.setStatus(task, toggledStatus(task))}
          onMoveTask={(task, column) => void state.setStatus(task, column === "todo" ? "open" : column)} />
      )}
      {phone && state.selected && <span ref={(node) => {
        if (node) node.scrollIntoView({ block: "start" });
      }} tabIndex={-1}><TaskDetails task={state.selected} today={state.today} canWrite={canWrite}
        busy={state.pending !== null} onStatus={(status) => void state.setStatus(state.selected!, status)}
        onField={(edit) => void state.setField(state.selected!, edit)} onOpen={() => onOpen(state.selected!)} /></span>}
    </div>
  );
}

/** The context panel's details of the selected task. */
export function TaskDetails({ task, today, canWrite, busy, onStatus, onOpen, onField }: {
  task: VaultTask; today: string; canWrite: boolean; busy: boolean;
  onStatus: (status: string) => void; onOpen: () => void;
  onField?: (edit: Extract<TaskEdit, { kind: "field" }>) => void;
}) {
  const known = STATUSES.some((status) => status.id === task.status);
  const fields: [string, string | undefined][] = [
    ["Due", task.due ? `${dateLabel(task.due, today)} · ${task.due}` : undefined],
    ["Scheduled", task.scheduled], ["Start", task.start],
    ["Priority", task.priority ? PRIORITY_LABEL[task.priority] : undefined],
    ["Repeat", task.repeat], ["Created", task.created], ["Completed", task.completion],
  ];
  return (
    <>
      <section className="ctx-card" aria-label="Task">
        <p className="ctx-kicker">Task</p>
        <h3>{task.text}</h3>
        <p className="ctx-path">{task.path}</p>
        <p className="ctx-meta">
          <span>{task.due ? `Due ${dateLabel(task.due, today).toLowerCase()}` : "No date"}</span>
          <span>{STATUSES.find((status) => status.id === task.status)?.label ?? task.status}</span>
        </p>
      </section>
      <div className="ctx-section task-details" role="group" aria-label="Task details">
        <h4>Details</h4>
        {canWrite && (
          <div className="seg task-status" role="group" aria-label="Status">
            {STATUSES.map((status) => (
              <button key={status.id} type="button" aria-pressed={task.status === status.id}
                disabled={busy || task.status === status.id} onClick={() => onStatus(status.id)}>{status.label}</button>
            ))}
          </div>
        )}
        {canWrite && !known && <p className="ctx-hint">Custom status “{task.status}”.</p>}
        {canWrite && onField && <details className="task-field-editor">
          <summary>{t("tasks.editFields", "Edit task fields")}</summary>
          <div className="task-fields" key={task.revision + ":" + task.start_byte}>
            {([
              ["due", t("tasks.due", "Due")],
              ["scheduled", t("tasks.scheduled", "Scheduled")],
              ["start", t("tasks.start", "Start")],
            ] as const).map(([field, label]) => <label key={field}>{label}
              <input aria-label={label} type="text" inputMode="text" disabled={busy} defaultValue={task[field] ?? ""}
                placeholder={t("tasks.dateHint", "tomorrow, fri, next week…")}
                onBlur={(event) => {
                  const raw = event.currentTarget.value.trim();
                  const current = task[field] ?? null;
                  if (!raw) {
                    if (current !== null) onField({ kind: "field", field, value: null });
                    return;
                  }
                  const resolved = parseNaturalDate(raw, today);
                  if (resolved === null) {
                    event.currentTarget.value = current ?? "";
                    event.currentTarget.setCustomValidity?.(t("tasks.dateInvalid", "That is not a date. Try tomorrow, fri, or 2026-12-20."));
                    return;
                  }
                  event.currentTarget.setCustomValidity?.("");
                  if (resolved !== current) onField({ kind: "field", field, value: resolved });
                }} />
            </label>)}
            <label>{t("tasks.priority", "Priority")}
              <select aria-label={t("tasks.priority", "Priority")} disabled={busy} value={task.priority ?? ""}
                onChange={(event) => onField({ kind: "field", field: "priority", value: event.currentTarget.value || null })}>
                <option value="">{t("tasks.noPriority", "No priority")}</option>
                {Object.entries(PRIORITY_LABEL).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
              </select>
            </label>
            <label>{t("tasks.repeat", "Repeat")}
              <input aria-label={t("tasks.repeat", "Repeat")} disabled={busy} defaultValue={task.repeat ?? ""}
                onBlur={(event) => {
                  const value = event.currentTarget.value.trim() || null;
                  if (value !== (task.repeat ?? null)) onField({ kind: "field", field: "repeat", value });
                }} />
            </label>
          </div>
        </details>}
        <dl>
          <dt>Source</dt><dd>{noteName(task.path)}</dd>
          <dt>Line</dt><dd className="mono">{task.line}</dd>
          {fields.filter(([, value]) => value).map(([name, value]) => (
            <Fragment key={name}><dt>{name}</dt><dd>{value}</dd></Fragment>
          ))}
          {task.tags.length > 0 && (
            <><dt>Tags</dt><dd className="chips">{task.tags.map((tag) => <span key={tag} className="u-tag">{tag}</span>)}</dd></>
          )}
        </dl>
        <button type="button" className="secondary" onClick={onOpen}>Open note at this line</button>
        <p className="ctx-hint">Tasks are checkboxes in notes. This view lists them; a base cannot see individual checklist items.</p>
      </div>
    </>
  );
}
