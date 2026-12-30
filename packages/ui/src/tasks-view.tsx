import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type PointerEvent, type ReactNode } from "react";
import { Popover, boxOf } from "./base-popover";
import { useDailySettings } from "./ai-daily";
import { errorMessage, type NoteHost, type QuickTask, type TaskAsk, type TaskFields, type TaskTally, type VaultTask } from "./host";
import { t } from "./i18n";
import { findTasks } from "./task-list.ts";
import { useFoundTasks } from "./use-found-tasks.ts";
import { carryCard } from "./drag-picture.ts";
import { Icon } from "./icons";
import type { Box } from "./menu-anchor";
import { useIsMobile } from "./mobile";
import { PopMenu, pointBox } from "./pop-menu";
import { Row as SettingRow, SetCard, Toggle, WidgetRow, useSettings } from "./settings";
import { SCOPE } from "./settings-catalog";
import { TaskActions, addedAs, addedTo, hostWriter, messageOf, taskNotice, type TaskChange } from "./task-actions";
import { openTaskDialog, TASKS_CHANGED_EVENT } from "./task-dialog.tsx";
import { EMPTY_DRAFT, draftDetails, draftWith, type TaskDraft } from "./task-dialog-model.ts";
import { FieldPopover, StatusButton, TaskChips, TaskDetail, TaskMenuButton, fieldInfo, taskMenu, useTaskStore, type TaskField, type TaskStore } from "./task-parts";
import {
  FILTER_CHIPS, GLOBAL_FILTER, GROUPS, NO_FILTERS, PRIORITIES, SORTS, addDays, applyFilters, bareTag, boardColumns, columnOf, columnStatus, dateLabel, dayWords,
  daysFrom, doneFirst, filterCount, folderOf, isCancelled, isDone, isOpen, listGroups, localDate, matrixQuadrants, noteName, openCount, plainTitle,
  priorityLabel, quadrantDrop, setVaultStatuses, taskKey, timedField, weekdayName,
  type ColumnKey, type FilterChip, type GroupBy, type QuadrantKey, type SortKey, type TaskFilters, type TaskGroup,
} from "./tasks-model";
import { shownPath } from "./note-names.ts";

const ReminderSettings = lazy(() => import("./reminder-settings").then((module) => ({ default: module.ReminderSettings })));
const TaskRule = lazy(() => import("./rules-settings").then((module) => ({ default: module.TaskRule })));

// The Tasks view: every task of the vault as a list, a board, or a matrix,
// and the vault's task list the rest of the app shares. The core finds the
// tasks and plans each edit; the actions in task-actions.ts write them.

export type TaskMode = "list" | "board" | "matrix";

const MODES: { id: TaskMode; label: string; icon: "list" | "board" | "matrix" }[] = [
  { id: "list", label: t("tasks.viewList", "List"), icon: "list" },
  { id: "board", label: t("tasks.viewBoard", "Board"), icon: "board" },
  { id: "matrix", label: t("tasks.viewMatrix", "Matrix"), icon: "matrix" },
];

export type TasksState = {
  /** Whether the host lists tasks at all. */
  enabled: boolean;
  /** Null until the first load. Of very many only some: then `cut` says how many there are. */
  tasks: VaultTask[] | null;
  cut: TaskTally | null;
  error: string;
  /** Local calendar day, refreshed with every load. */
  today: string;
  /** The tag that makes a checkbox a task. */
  filter: string;
  reload: () => Promise<void>;
};

/** Loads the vault's tasks, again when `refresh` changes. The editor owns the list, so every surface sees the same one. */
export function useTasks(host: NoteHost, refresh: number): TasksState {
  const enabled = typeof host.listTasks === "function" && typeof host.planTaskEdit === "function";
  const [tasks, setTasks] = useState<VaultTask[] | null>(null);
  const [cut, setCut] = useState<TaskTally | null>(null);
  const [error, setError] = useState("");
  const [today, setToday] = useState(() => localDate(new Date()));
  const [filter, setFilter] = useState(GLOBAL_FILTER);
  const latest = useRef(0);

  const reload = useCallback(async () => {
    if (!host.listTasks) return;
    const run = ++latest.current;
    try {
      const settings = await host.taskSettings?.();
      const tag = settings?.filter ?? GLOBAL_FILTER;
      const { tasks: next, total, counts } = await findTasks(host, { global_filter: tag || null, today: localDate(new Date()) });
      if (run !== latest.current) return;
      setVaultStatuses(settings?.statuses ?? []);
      // The same tasks stay the same object: every link in the open note looks here for its task.
      setTasks((before) => before && JSON.stringify(before) === JSON.stringify(next) ? before : next);
      setCut(total > next.length ? counts : null);
      setFilter(tag);
      setToday(localDate(new Date()));
      setError("");
    } catch (problem) {
      if (run === latest.current) setError(errorMessage(problem));
    }
  }, [host]);

  useEffect(() => { if (enabled) void reload(); }, [enabled, reload, refresh]);
  // Past midnight every "today" on the screen is wrong.
  useEffect(() => {
    if (!enabled) return;
    const look = () => { if (document.visibilityState === "visible" && localDate(new Date()) !== today) void reload(); };
    const timer = window.setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [enabled, reload, today]);
  return { enabled, tasks, cut, error, today, filter, reload };
}

const NO_TASKS: VaultTask[] = [];

/** What the task parts anywhere in the app work with. `onChanged` hears of every file a task action wrote. */
export function useTaskStoreValue({ host, canWrite, state, onOpen, onChanged, onMoved }: {
  host: NoteHost; canWrite: boolean; state: TasksState; onOpen: (task: VaultTask) => void; onChanged: (path: string) => void;
  /** An object task was renamed, so its note has a new path. */
  onMoved: (from: string, to: string) => void;
}): TaskStore | null {
  const latest = useRef({ onOpen, onChanged, onMoved });
  latest.current = { onOpen, onChanged, onMoved };
  const { enabled, tasks, cut, filter, today } = state;
  const actions = useMemo(() => new TaskActions(host, hostWriter(host, filter, (path) => latest.current.onChanged(path), (from, to) => latest.current.onMoved(from, to)), filter), [host, filter]);
  return useMemo(() => (enabled ? {
    host, canWrite, tasks: tasks ?? NO_TASKS, cut, filter, today, actions,
    open: (task) => latest.current.onOpen(task),
    edit: (task, own) => openTaskDialog({ task, actions: own }),
  } : null), [enabled, host, canWrite, tasks, cut, filter, today, actions]);
}

export function TaskSettingsSection({ host, canWrite, onSaved }: { host: NoteHost; canWrite: boolean; onSaved: () => void }) {
  const { settings, update } = useSettings();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!host.taskFilter) return;
    let active = true;
    void host.taskFilter().then(() => { if (active) setProblem(""); }, (error) => { if (active) setProblem(errorMessage(error)); });
    return () => { active = false; };
  }, [host]);
  async function reset() {
    setBusy(true);
    try {
      await host.writeConfig(".frostflake/tasks.json", JSON.stringify({ filter: GLOBAL_FILTER }, null, 2) + "\n");
      setProblem("");
      onSaved();
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const labels = {
    view: t("tasks.defaultView", "Default task view"), group: t("tasks.defaultGroup", "Group the list by"), sort: t("tasks.defaultSort", "Sort tasks by"),
    completed: t("tasks.showCompletedInList", "Show completed tasks in List"), urgent: t("tasks.urgentWithin", "Matrix urgency in days"),
  };
  return <>
    {problem && <SetCard title={t("tasks.brokenTitle", "Task settings")} scope={SCOPE.vault}>
      <div className="set-note"><p role="alert">{t("tasks.filterBroken", "This vault’s task settings could not be read: {problem}", { problem })}</p>
        {canWrite && <button type="button" className="secondary" disabled={busy} onClick={() => void reset()}>{t("tasks.filterReset", "Reset the task settings")}</button>}</div>
    </SetCard>}
    {host.saveTaskFilter && host.taskFilter && !problem && <Suspense fallback={null}><TaskRule host={host} canWrite={canWrite} onSaved={onSaved} /></Suspense>}
    {host.addTaskNote && host.convertTask && <SetCard title={t("tasks.newCard", "New tasks")} scope={SCOPE.travels}>
      <SettingRow title={t("tasks.newTasks", "A new task is")} hint={settings.newTasks === "object"
        ? t("tasks.newObjectHint", "Each new task gets a page of its own. One written in a note becomes an object as soon as you leave its line, and a link stays there.")
        : t("tasks.newLineHint", "Goes into today’s daily note, or stays where you write it.")}>
        <select aria-label={t("tasks.newTasks", "A new task is")} value={settings.newTasks} onChange={(event) => update({ newTasks: event.currentTarget.value as "line" | "object" })}>
          <option value="line">{t("tasks.newLine", "A line in a note")}</option>
          <option value="object">{t("tasks.asObject", "An object")}</option>
        </select>
      </SettingRow>
    </SetCard>}
    <SetCard title={t("tasks.workspacePreferences", "Workspace")} scope={SCOPE.travels}>
      <SettingRow title={labels.view}>
        <select aria-label={labels.view} value={settings.tasksView} onChange={(event) => update({ tasksView: event.currentTarget.value as TaskMode })}>
          {MODES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </SettingRow>
      <SettingRow title={labels.group}>
        <select aria-label={labels.group} value={settings.tasksGroup} onChange={(event) => update({ tasksGroup: event.currentTarget.value as GroupBy })}>
          {GROUPS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </SettingRow>
      <SettingRow title={labels.sort}>
        <select aria-label={labels.sort} value={settings.tasksSort} onChange={(event) => update({ tasksSort: event.currentTarget.value as SortKey })}>
          {SORTS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </select>
      </SettingRow>
      <SettingRow title={labels.completed}>
        <Toggle label={labels.completed} on={settings.tasksCompletedInList} onChange={(tasksCompletedInList) => update({ tasksCompletedInList })} />
      </SettingRow>
      <SettingRow title={labels.urgent} hint={t("tasks.urgentHint", "A task due within this many days counts as urgent in the matrix.")}>
        <select aria-label={labels.urgent} value={settings.tasksUrgencyDays}
          onChange={(event) => update({ tasksUrgencyDays: Number(event.currentTarget.value) })}>
          {[0, 1, 2, 3, 7, 14, 30].map((days) => <option key={days} value={days}>{days}</option>)}
        </select>
      </SettingRow>
      <WidgetRow kind="tasks" />
    </SetCard>
    {host.reminders && <Suspense fallback={null}><ReminderSettings host={host.reminders} /></Suspense>}
  </>;
}

/** What the words of the quick box mean, with what the pickers under it chose on top. */
export function quickDraft(raw: string, read: QuickTask | null, chosen: TaskChange, literal: boolean): TaskDraft {
  const words = literal || !read ? { text: raw.trim(), fields: {}, tags: [] } : read;
  return draftWith(draftWith({ ...EMPTY_DRAFT, text: words.text }, { fields: words.fields as TaskFields, tags: words.tags }), chosen);
}

/** One line that becomes a task in today's note. It reads dates, priorities, repeats and #tags from the words. */
export function QuickAdd({ start, autoFocus = false, roomy = false, onAdded }: {
  /** What the new task has before anything is typed: a column's status. */
  start?: TaskChange;
  autoFocus?: boolean;
  /** The sheet on a phone: every chip is offered. */
  roomy?: boolean;
  onAdded?: () => void;
}) {
  const store = useTaskStore();
  const { settings } = useSettings();
  const daily = useDailySettings();
  const [raw, setRaw] = useState("");
  const [read, setRead] = useState<{ raw: string; task: QuickTask } | null>(null);
  const [chosen, setChosen] = useState<TaskChange>(start ?? {});
  // Someone who takes a recognised date away meant the word as a word.
  const [literal, setLiteral] = useState(false);
  const [field, setField] = useState<{ id: TaskField; at: Box } | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const { host, today = "" } = store ?? {};
  useEffect(() => {
    if (!raw.trim() || !host?.quickTask) { setRead(null); return; }
    let live = true;
    const timer = window.setTimeout(() => void host.quickTask!(raw, today).then((task) => { if (live) setRead({ raw, task }); }, () => {}), 90);
    return () => { live = false; window.clearTimeout(timer); };
  }, [host, raw, today]);
  if (!store || !host?.addTask) return null;
  const draft = quickDraft(raw, read?.task ?? null, chosen, literal);

  function choose(change: TaskChange) {
    const taken = Object.entries(change.fields ?? {}).some(([name, value]) => value === null && read?.task.fields[name as keyof TaskFields]);
    if (taken && !literal) {
      setLiteral(true);
      setChosen((own) => ({ ...own, fields: { ...read!.task.fields, ...own.fields, ...change.fields } }));
      return;
    }
    setChosen((own) => ({ ...own, ...change, fields: { ...own.fields, ...change.fields } }));
  }
  function clear() { setRaw(""); setRead(null); setChosen(start ?? {}); setLiteral(false); setProblem(""); }
  async function add() {
    if (!raw.trim() || saving) return;
    setSaving(true);
    setProblem("");
    try {
      // The last keys may not have been read yet.
      const words = read?.raw === raw ? read.task : await host!.quickTask?.(raw, today) ?? null;
      const { text, details } = draftDetails(quickDraft(raw, words, chosen, literal));
      const own = settings.newTasks === "object" && !!host!.addTaskNote;
      const { path } = own ? await host!.addTaskNote!(text, details) : await host!.addTask!(text, undefined, daily, details);
      clear();
      window.dispatchEvent(new CustomEvent(TASKS_CHANGED_EVENT, { detail: { path } }));
      taskNotice({ text: own ? addedAs(path) : addedTo(path, true) });
      onAdded?.();
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setSaving(false);
    }
  }
  const all = () => { openTaskDialog({ draft }); clear(); onAdded?.(); };
  const timed = timedField(draft), at = (field: string) => (field === timed ? ` ${draft.time}` : "");
  const chips: { id: TaskField; text: string | null }[] = [
    { id: "due", text: draft.due ? dateLabel(draft.due, today) + at("due") : null }, { id: "priority", text: draft.priority ? priorityLabel(draft.priority) : null },
    { id: "repeat", text: draft.repeat ?? null }, { id: "tags", text: draft.tags.length ? draft.tags.join(", ") : null },
    { id: "scheduled", text: draft.scheduled ? t("tasks.chipScheduled", "Scheduled {day}", { day: dayWords(draft.scheduled, today) + at("scheduled") }) : null },
    { id: "start", text: draft.start ? t("tasks.chipStart", "Starts {day}", { day: dayWords(draft.start, today) + at("start") }) : null },
  ];
  const offered = raw.trim() || roomy ? ["due", "priority", ...(roomy ? ["repeat", "tags"] : [])] : [];
  return <form className="task-quick" data-roomy={roomy || undefined} data-typing={!!raw || undefined} onSubmit={(event) => { event.preventDefault(); void add(); }}>
    <Icon name="plus" />
    <input autoFocus={autoFocus} data-autofocus={autoFocus || undefined} aria-label={t("tasks.quickAdd", "Add a task")} value={raw} disabled={saving} enterKeyHint="done"
      placeholder={t("tasks.quickHint", "Add a task: Call Ada tomorrow important #family")}
      onChange={(event) => { setRaw(event.currentTarget.value); if (!event.currentTarget.value) setLiteral(false); }}
      onKeyDown={(event) => { if (event.key === "Escape" && raw) { event.stopPropagation(); clear(); } }} />
    <span className="tchips">
      {chips.filter(({ id, text }) => text !== null || offered.includes(id)).map(({ id, text }) => <button key={id} type="button" data-field={id}
        className={`tchip${text === null ? " add" : id === "tags" ? " tag" : id === "priority" && (draft.priority === "high" || draft.priority === "highest") ? " high" : ""}`}
        aria-label={text === null ? fieldInfo(id).label : `${fieldInfo(id).label}: ${text}`} onClick={(event) => setField({ id, at: boxOf(event.currentTarget) })}>
        <Icon name={fieldInfo(id).icon} />{text ?? fieldInfo(id).label}</button>)}
      {(raw.trim() || roomy) && <button type="button" className="tchip" title={t("tasks.quickMore", "Choose another note and every detail")} onClick={all}>
        <Icon name="calendar" />{t("tasks.todayNote", "Today’s note")}</button>}
    </span>
    {roomy && <button type="button" className="ghost" onClick={all}>{t("tasks.allDetails", "All details")}</button>}
    {(raw.trim() || roomy) && <button type="submit" disabled={saving || !raw.trim()}>{t("tasks.addShort", "Add")}</button>}
    {problem && <p role="alert" className="tproblem">{problem}</p>}
    {field && <FieldPopover field={field.id} at={field.at} value={draft} onField={(id) => setField({ ...field, id })}
      onClose={() => setField(null)} onChange={choose} />}
  </form>;
}

function Row({ task, store }: { task: VaultTask; store: TaskStore }) {
  const phone = useIsMobile();
  const [menu, setMenu] = useState<Box | null>(null);
  const [shift, setShift] = useState(0);
  const drag = useRef<{ id: number; x: number; y: number; on: boolean } | null>(null);
  const swiped = useRef(false);
  const { actions, canWrite } = store;
  const closed = isDone(task) || isCancelled(task);
  const change = canWrite ? (edit: TaskChange) => void actions.update(task, edit) : undefined;
  // A swipe to the left moves an open task to tomorrow.
  const swipe = phone && canWrite && !closed ? {
    onPointerDown: (event: PointerEvent) => { swiped.current = false; drag.current = event.pointerType === "mouse" ? null : { id: event.pointerId, x: event.clientX, y: event.clientY, on: false }; },
    onPointerMove: (event: PointerEvent) => {
      const from = drag.current;
      if (!from || from.id !== event.pointerId) return;
      const by = event.clientX - from.x;
      if (!from.on) {
        if (Math.abs(event.clientY - from.y) > 10) { drag.current = null; return; }
        if (by > -10) return;
        from.on = true;
        swiped.current = true;
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
      }
      setShift(Math.max(-140, Math.min(0, by)));
    },
    onPointerUp: () => { const far = drag.current?.on && shift < -84; drag.current = null; setShift(0); if (far) void actions.postpone(task); },
    onPointerCancel: () => { drag.current = null; setShift(0); },
    onClickCapture: (event: React.MouseEvent) => { if (swiped.current) { event.preventDefault(); event.stopPropagation(); swiped.current = false; } },
  } : {};
  return <li className="trow" data-task={taskKey(task)} {...swipe}
    onContextMenu={(event) => { if (!canWrite || event.defaultPrevented) return; event.preventDefault(); setMenu(pointBox(event.clientX, event.clientY)); }}>
    {shift < 0 && <span className="trow-swipe" data-far={shift < -84 || undefined} aria-hidden="true"><Icon name="clock" />{t("tasks.postponeShort", "Tomorrow")}</span>}
    <div className="trow-in" style={shift ? { transform: `translateX(${shift}px)` } : undefined}>
      <StatusButton task={task} canWrite={canWrite} onStatus={(status) => void actions.setStatus(task, status)} />
      <button type="button" className={closed ? "ttl done" : "ttl"} onClick={() => (canWrite ? store.edit(task) : store.open(task))}>{plainTitle(task)}</button>
      <span className="tchips"><TaskChips task={task} limit={phone ? 3 : 5} onChange={change} onWait={(other) => void actions.waitFor(task, other, store.tasks)} /></span>
      <button type="button" className="tsrc" data-note-path={task.path} title={shownPath(task.path)} onClick={() => store.open(task)}>
        {task.object && <Icon name="objects" />}{task.object ? t("tasks.ownPage", "Own page") : noteName(task.path)}</button>
      {canWrite && <TaskMenuButton task={task} actions={actions} open />}
      <TaskDetail task={task} onOpen={() => (canWrite ? store.edit(task) : store.open(task))} />
    </div>
    {menu && <PopMenu at={menu} label={t("tasks.options", "Task options")} items={taskMenu(task, store, actions, { open: true })} onClose={() => setMenu(null)} />}
  </li>;
}

const DRAGGED = "application/x-frostflake-task";

function Card({ task, store, brief = false }: { task: VaultTask; store: TaskStore; brief?: boolean }) {
  const { actions, canWrite } = store;
  const [menu, setMenu] = useState<Box | null>(null);
  const closed = isDone(task) || isCancelled(task);
  return <div className="tcard" data-task={taskKey(task)} data-brief={brief || undefined} draggable={canWrite}
    onDragStart={(event) => { event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData(DRAGGED, taskKey(task)); carryCard(event); }}
    onContextMenu={(event) => { if (!canWrite || event.defaultPrevented) return; event.preventDefault(); setMenu(pointBox(event.clientX, event.clientY)); }}>
    <div className="tcard-head">
      <StatusButton task={task} canWrite={canWrite} onStatus={(status) => void actions.setStatus(task, status)} />
      <button type="button" className={closed ? "ttl done" : "ttl"} onClick={() => (canWrite ? store.edit(task) : store.open(task))}>{plainTitle(task)}</button>
      {brief && <TaskChips task={task} limit={1} onChange={canWrite ? (edit) => void actions.update(task, edit) : undefined} />}
      {canWrite && <TaskMenuButton task={task} actions={actions} open />}
    </div>
    {!brief && <TaskDetail task={task} onOpen={() => (canWrite ? store.edit(task) : store.open(task))} />}
    {!brief && <span className="tchips"><TaskChips task={task} onChange={canWrite ? (edit) => void actions.update(task, edit) : undefined}
      onWait={(other) => void actions.waitFor(task, other, store.tasks)} /></span>}
    {!brief && <button type="button" className="tsrc" onClick={() => store.open(task)}>{task.object ? t("tasks.ownPage", "Own page") : noteName(task.path)}</button>}
    {menu && <PopMenu at={menu} label={t("tasks.options", "Task options")} items={taskMenu(task, store, actions, { open: true })} onClose={() => setMenu(null)} />}
  </div>;
}

const EMPTY: Record<FilterChip, string> = {
  open: t("tasks.noneOpen", "No open tasks."), today: t("tasks.noneToday", "Nothing is due today or overdue."),
  week: t("tasks.noneWeek", "Nothing is due in the next 7 days."), done: t("tasks.noneDone", "No finished tasks yet."),
};

const ROOM = 100;

/** The end of what is drawn of a long list: asks for more a screen or two before it comes into sight. */
function ListEnd({ onNear }: { onNear: () => void }) {
  const end = useRef<HTMLSpanElement>(null);
  const near = useRef(onNear);
  near.current = onNear;
  useEffect(() => {
    let root = end.current?.parentElement ?? null;
    while (root && !/auto|scroll/.test(getComputedStyle(root).overflowY)) root = root.parentElement;
    const watch = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) near.current(); }, { root, rootMargin: "1600px 0px" });
    watch.observe(end.current!);
    return () => watch.disconnect();
  }, []);
  return <span ref={end} className="tasks-end" aria-hidden="true" />;
}

/** How many of a long list's tasks are drawn: thousands at once would hold the page for seconds. */
function useRoom(total: number): [number, ReactNode] {
  const [room, setRoom] = useState(ROOM);
  // A new end for each step: one that stays in sight is seen again.
  return [room, total > room && <ListEnd key={room} onNear={() => setRoom(room + 2 * ROOM)} />];
}

function Cards({ tasks, store, brief }: { tasks: VaultTask[]; store: TaskStore; brief?: boolean }) {
  const [room, end] = useRoom(tasks.length);
  return <>{tasks.slice(0, room).map((task) => <Card key={taskKey(task)} task={task} store={store} brief={brief} />)}{end}</>;
}

/** Groups under each other, as many tasks of them as there is room for. */
function Groups({ groups, store }: { groups: TaskGroup[]; store: TaskStore }) {
  const [room, end] = useRoom(groups.reduce((sum, group) => sum + group.tasks.length, 0));
  let left = room;
  return <>{groups.map((group) => {
    const count = left;
    left -= group.tasks.length;
    return count > 0 && <Group key={group.key} group={group} room={count} store={store} />;
  })}{end}</>;
}

function Group({ group, store, room }: { group: TaskGroup; store: TaskStore; room: number }) {
  return <section className="tgroup" aria-label={group.title || undefined}>
    {group.title && <h3 className={group.key === "overdue" ? "tgroup-head overdue" : "tgroup-head"}>{group.title}<span className="n">{group.tasks.length}</span></h3>}
    <ul className="tlist">{group.tasks.slice(0, room).map((task) => <Row key={taskKey(task)} task={task} store={store} />)}</ul>
  </section>;
}

/** Drop handlers for a column or a quadrant. */
function dropZone(tasks: VaultTask[], canWrite: boolean, dropped: (task: VaultTask, event: DragEvent) => void) {
  return {
    onDragOver: (event: DragEvent) => { if (canWrite && event.dataTransfer.types.includes(DRAGGED)) event.preventDefault(); },
    onDrop: (event: DragEvent) => {
      const key = event.dataTransfer.getData(DRAGGED);
      const task = tasks.find((candidate) => taskKey(candidate) === key);
      if (!canWrite || !task) return;
      event.preventDefault();
      dropped(task, event);
    },
  };
}

function Board({ tasks, store, cancelled, sort }: { tasks: VaultTask[]; store: TaskStore; cancelled: boolean; sort: SortKey }) {
  const phone = useIsMobile();
  const { canWrite, today, actions } = store;
  const [adding, setAdding] = useState<ColumnKey | null>(null);
  const [shown, setShown] = useState<ColumnKey>("todo");
  const strip = useRef<HTMLDivElement>(null);
  const columns = boardColumns(tasks, cancelled, sort, today);
  function go(key: ColumnKey) {
    setShown(key);
    const node = strip.current?.querySelector<HTMLElement>(`[data-column="${key}"]`);
    if (node && strip.current) strip.current.scrollTo({ left: node.offsetLeft - strip.current.offsetLeft, behavior: "smooth" });
  }
  function scrolled() {
    const node = strip.current;
    if (!phone || !node) return;
    const near = Array.from(node.children) as HTMLElement[];
    const best = near.reduce((a, b) => (Math.abs(b.offsetLeft - node.offsetLeft - node.scrollLeft) < Math.abs(a.offsetLeft - node.offsetLeft - node.scrollLeft) ? b : a));
    if (node.scrollLeft + node.clientWidth < node.scrollWidth - 2) setShown(best.dataset.column as ColumnKey);
  }
  return <>
    {phone && <div className="tfilter-row" role="group" aria-label={t("tasks.columns", "Columns")}>
      {columns.map((column) => <button key={column.key} type="button" className="tfilter" aria-pressed={shown === column.key} onClick={() => go(column.key)}>
        {column.title} {column.tasks.length}</button>)}</div>}
    <div className="tboard" data-columns={columns.length} ref={strip} onScroll={scrolled}>
      {columns.map((column) => <section key={column.key} className="tcol" data-column={column.key} aria-label={column.title}
        {...dropZone(tasks, canWrite, (task) => { if (columnOf(task) !== column.key) void actions.setStatus(task, columnStatus(column.key)); })}>
        <h3 className="tcol-head"><i className={column.key} />{column.title}<span className="n">{column.tasks.length}</span></h3>
        <Cards tasks={column.tasks} store={store} />
        {column.tasks.length === 0 && <p className="tcol-empty">{t("tasks.columnEmpty", "Nothing here.")}</p>}
        {canWrite && store.host.addTask && column.key !== "cancelled" && (adding === column.key
          ? <QuickAdd autoFocus start={column.key === "todo" ? undefined : { status: columnStatus(column.key) }} onAdded={() => setAdding(null)} />
          : <button type="button" className="ghost tcol-add" onClick={() => setAdding(column.key)}><Icon name="plus" />{t("tasks.addShort", "Add")}</button>)}
      </section>)}
    </div>
  </>;
}

function Matrix({ tasks, store, sort }: { tasks: VaultTask[]; store: TaskStore; sort: SortKey }) {
  const phone = useIsMobile();
  const { settings } = useSettings();
  const { canWrite, today, actions } = store;
  const [shown, setShown] = useState<QuadrantKey>("do");
  const [dating, setDating] = useState<{ task: VaultTask; change: TaskChange; at: Box } | null>(null);
  const days = settings.tasksUrgencyDays;
  const quadrants = matrixQuadrants(tasks, today, days, sort);
  function drop(task: VaultTask, to: QuadrantKey, event: DragEvent) {
    const { priority, date } = quadrantDrop(task, to, today, days);
    const change: TaskChange = priority === undefined ? {} : { fields: { priority } };
    if (date) setDating({ task, change, at: pointBox(event.clientX, event.clientY) });
    else if (change.fields) void actions.update(task, change);
  }
  // Closing the date picker keeps what the drop itself decided.
  function closeDating() {
    if (dating?.change.fields) void actions.update(dating.task, dating.change);
    setDating(null);
  }
  const popover = dating && <FieldPopover field="due" at={dating.at} task={dating.task} object={!!dating.task.object} onField={() => {}}
    value={{ ...dating.task, tags: [] }} onClose={closeDating}
    onChange={(edit) => { void actions.update(dating.task, { fields: { ...dating.change.fields, ...edit.fields } }); dating.change.fields = undefined; }} />;
  if (phone) {
    const open = quadrants.find(({ key }) => key === shown)!;
    return <>
      <div className="tmatrix" role="group" aria-label={t("tasks.viewMatrix", "Matrix")}>
        {quadrants.map((quadrant) => <button key={quadrant.key} type="button" className={`tquad ${quadrant.key}`} aria-pressed={shown === quadrant.key} onClick={() => setShown(quadrant.key)}>
          <span className="tquad-head"><b>{quadrant.title}</b><em>{quadrant.tasks.length}</em></span><small>{quadrant.hint}</small>
          {quadrant.tasks.slice(0, 2).map((task) => <span key={taskKey(task)}>{plainTitle(task)}</span>)}
          {quadrant.tasks.length > 2 && <small>{t("tasks.more", "and {count} more", { count: quadrant.tasks.length - 2 })}</small>}
        </button>)}
      </div>
      {open.tasks.length ? <Groups key={open.key} groups={[open]} store={store} /> : <p className="tasks-empty">{t("tasks.columnEmpty", "Nothing here.")}</p>}
    </>;
  }
  return <div className="tmatrix">
    {quadrants.map((quadrant) => <section key={quadrant.key} className={`tquad ${quadrant.key}`} aria-label={quadrant.title}
      {...dropZone(tasks, canWrite, (task, event) => drop(task, quadrant.key, event))}>
      <header><b>{quadrant.title}</b><span>{quadrant.hint}</span><span className="n">{quadrant.tasks.length}</span></header>
      <Cards tasks={quadrant.tasks} store={store} brief />
      {quadrant.tasks.length === 0 && <p className="tcol-empty">{canWrite ? t("tasks.dropHere", "Drag a task here. Its priority sets itself.") : t("tasks.columnEmpty", "Nothing here.")}</p>}
    </section>)}
    {popover}
  </div>;
}

/** The next seven days, with a dot where something is due. */
function WeekStrip({ tasks, today, day, onDay }: { tasks: VaultTask[]; today: string; day: string | null; onDay: (day: string | null) => void }) {
  return <div className="tweek" role="group" aria-label={t("tasks.week", "Next 7 days")}>
    {Array.from({ length: 7 }, (_, index) => addDays(today, index)).map((iso) => {
      const count = tasks.filter((task) => isOpen(task) && task.due === iso).length;
      return <button key={iso} type="button" aria-pressed={day === iso} data-today={iso === today || undefined}
        aria-label={`${weekdayName(iso)} ${+iso.slice(8)}: ${t("tasks.dueCount", "{count} due", { count })}`} onClick={() => onDay(day === iso ? null : iso)}>
        {weekdayName(iso).slice(0, 2)}<b>{+iso.slice(8)}</b><i data-due={count > 0 || undefined} /></button>;
    })}
  </div>;
}

function FilterForm({ tasks, filter, value, onChange }: { tasks: VaultTask[]; filter: string; value: TaskFilters; onChange: (value: TaskFilters) => void }) {
  const change = (part: Partial<TaskFilters>) => onChange({ ...value, ...part });
  const tags = [...new Set(tasks.flatMap((task) => task.tags.map(bareTag)))].filter((tag) => tag !== bareTag(filter)).sort();
  const folders = [...new Set(tasks.map((task) => folderOf(task.path)).filter(Boolean))].sort();
  const any = t("tasks.anything", "Any");
  return <div className="bv-form">
    <label>{t("tasks.filterWords", "Words")}<input value={value.words} placeholder={t("tasks.filterWordsHint", "In the task or its note’s name")} onChange={(event) => change({ words: event.currentTarget.value })} /></label>
    <label>{t("tasks.field.tags", "Tags")}<select value={value.tag} onChange={(event) => change({ tag: event.currentTarget.value })}>
      <option value="">{any}</option>{tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}</select></label>
    <label>{t("tasks.field.priority", "Priority")}<select value={value.priority} onChange={(event) => change({ priority: event.currentTarget.value })}>
      <option value="">{any}</option>{PRIORITIES.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
      <option value="none">{t("tasks.noPriority", "No priority")}</option></select></label>
    <label>{t("tasks.group.folder", "Folder")}<select value={value.folder} onChange={(event) => change({ folder: event.currentTarget.value })}>
      <option value="">{any}</option>{folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}</select></label>
    <label className="tcheckline"><input type="checkbox" checked={value.cancelled} onChange={(event) => change({ cancelled: event.currentTarget.checked })} />
      {t("tasks.showCancelled", "Show cancelled tasks")}</label>
    {filterCount(value) > 0 && <button type="button" className="secondary" onClick={() => onChange(NO_FILTERS)}>{t("tasks.clearFilter", "Clear the filter")}</button>}
  </div>;
}

const OPEN: TaskAsk["columns"] = ["todo", "in_progress"];

function filterAsk({ filter, today }: TasksState, { words, tag, priority, folder }: TaskFilters): TaskAsk {
  return { global_filter: filter || null, today, words, tag, priority, folder };
}

/** The tasks a view shows, as `applyChip` and `boardColumns` pick them. */
export function viewAsk(state: TasksState, mode: TaskMode, chip: FilterChip, day: string | null, filters: TaskFilters, withDone: boolean): TaskAsk {
  const ask = filterAsk(state, filters);
  const cancelled = filters.cancelled ? ["cancelled" as const] : [];
  if (mode !== "list") return { ...ask, columns: mode === "board" ? [...OPEN!, "done", ...cancelled] : OPEN };
  const until = chip === "today" ? state.today : chip === "week" ? addDays(state.today, 7) : undefined;
  return {
    ...ask, columns: [...(chip === "done" ? [] : OPEN!), ...(chip === "done" || (chip === "open" && withDone) ? ["done" as const] : []), ...cancelled],
    due_from: day ?? undefined, due_to: day ?? until,
  };
}

/** The view itself, over the shared task list. */
export function TasksView({ state }: { state: TasksState }) {
  const store = useTaskStore();
  const phone = useIsMobile();
  const { settings, update } = useSettings();
  const [chosenMode, setMode] = useState<TaskMode | null>(null);
  const [chip, setChip] = useState<FilterChip>("open");
  const [day, setDay] = useState<string | null>(null);
  const [filters, setFilters] = useState<TaskFilters>(NO_FILTERS);
  const [menu, setMenu] = useState<{ kind: "filter" | "group" | "sort"; at: Box } | null>(null);
  const { reload, cut } = state;
  const mode = chosenMode ?? settings.tasksView;
  // Of very many tasks only some are here: the core gives those this view shows.
  const part = useFoundTasks(store?.host, store && cut ? viewAsk(state, mode, chip, day, filters, settings.tasksCompletedInList) : null, state.tasks);
  const week = useFoundTasks(store?.host, store && cut && phone && mode === "list"
    ? { ...filterAsk(state, filters), columns: OPEN, due_from: state.today, due_to: addDays(state.today, 6) } : null, state.tasks);
  useEffect(() => {
    const changed = () => void reload();
    window.addEventListener(TASKS_CHANGED_EVENT, changed);
    return () => window.removeEventListener(TASKS_CHANGED_EVENT, changed);
  }, [reload]);
  if (!store) return null;
  const { today, canWrite } = store;
  const all = state.tasks;
  const tasks = cut ? part?.tasks ?? [] : all ? applyFilters(all, filters) : [];
  const counts = cut ? part?.counts ?? cut : null;
  const waiting = !!cut && !part;
  const overdue = counts ? counts.overdue : tasks.filter((task) => isOpen(task) && task.due && (daysFrom(today, task.due) ?? 0) < 0).length;
  const inUse = filterCount(filters);
  const show = (kind: "filter" | "group" | "sort") => (event: React.MouseEvent<HTMLElement>) => setMenu({ kind, at: boxOf(event.currentTarget) });
  const groupLabel = GROUPS.find(({ id }) => id === settings.tasksGroup)?.label ?? "";
  const sortLabel = SORTS.find(({ id }) => id === settings.tasksSort)?.label ?? "";
  const canAdd = canWrite && !!store.host.addTask;

  function list(): ReactNode {
    const shown = day ? tasks.filter((task) => task.due === day) : tasks;
    const groups = listGroups(shown, chip, today, settings.tasksGroup, settings.tasksSort);
    if (chip === "open" && settings.tasksCompletedInList) groups.push(...listGroups(shown, "done", today));
    const cancelled = filters.cancelled ? doneFirst(shown.filter(isCancelled)) : [];
    if (cancelled.length) groups.push({ key: "cancelled", title: t("tasks.status.cancelled", "Cancelled"), tasks: cancelled });
    if (!groups.length) return <p className="tasks-empty">{day ? t("tasks.noneDay", "Nothing is due that day.") : inUse ? t("tasks.noneFilter", "No task matches the filter.") : EMPTY[chip]}</p>;
    return <Groups groups={groups} store={store!} />;
  }
  const modes = <div className="seg tasks-modes" role="group" aria-label={t("tasks.viewAs", "Tasks view")}>
    {MODES.map((entry) => <button key={entry.id} type="button" aria-pressed={mode === entry.id} onClick={() => setMode(entry.id)}><Icon name={entry.icon} />{entry.label}</button>)}
  </div>;
  return <section className="tasks-view" data-mode={mode} aria-label={t("tasks.title", "Tasks")}>
    {state.error && <p className="banner" role="alert">{state.error}</p>}
    <header className="tasks-top">
      <div className="tasks-head">
        <h2>{t("tasks.title", "Tasks")}</h2>
        <span className="tsub">{t("tasks.openCount", "{count} open", { count: counts ? counts.todo + counts.in_progress : openCount(tasks) })}{overdue > 0 && <>, {t("tasks.overdueCount", "{count} overdue", { count: overdue })}</>}</span>
        <span className="grow" />
        {phone ? <>
          <button type="button" className="icobtn" aria-label={t("tasks.filterSort", "Filter and sort")} aria-pressed={inUse > 0} onClick={show("filter")}><Icon name="filter" /></button>
          {canAdd && <button type="button" className="icobtn" aria-label={t("tasks.new", "New task")} onClick={() => openTaskDialog()}><Icon name="plus" /></button>}
        </> : modes}
      </div>
      {!phone && canAdd && <QuickAdd />}
      {phone && mode === "list" && <WeekStrip tasks={cut ? week?.tasks ?? [] : tasks} today={today} day={day} onDay={setDay} />}
      <div className="tasks-tools">
        {mode === "list" && <div className="tfilter-row" role="group" aria-label={t("tasks.which", "Which tasks")}>
          {FILTER_CHIPS.map((entry) => <button key={entry.id} type="button" className="tfilter" aria-pressed={chip === entry.id} onClick={() => { setChip(entry.id); setDay(null); }}>{entry.label}</button>)}
        </div>}
        <span className="grow" />
        {!phone && <>
          <button type="button" className="tfilter" aria-pressed={inUse > 0} aria-haspopup="dialog" onClick={show("filter")}><Icon name="filter" />{t("tasks.filter", "Filter")}{inUse > 0 && <b>{inUse}</b>}</button>
          {mode === "list" && <button type="button" className="tfilter" aria-haspopup="menu" onClick={show("group")}><Icon name="columns" />{t("tasks.groupBy", "Group: {by}", { by: groupLabel })}</button>}
          <button type="button" className="tfilter" aria-haspopup="menu" onClick={show("sort")}><Icon name="sort" />{t("tasks.sortBy", "Sort: {by}", { by: sortLabel })}</button>
        </>}
      </div>
    </header>
    {part && part.total > part.tasks.length && <p className="tasks-part" role="status">{t("tasks.part", "Showing {count} of {total} tasks. Filter to see the others.", { count: part.tasks.length.toLocaleString(), total: part.total.toLocaleString() })}</p>}
    {(!all || waiting) && !state.error && <p className="instruction">{t("tasks.queryLoading", "Loading tasks…")}</p>}
    {all && !waiting && <div className="tasks-body">
      {all.length === 0 && <div className="tasks-empty"><p><b>{t("tasks.empty", "No tasks yet.")}</b></p>
        <p>{t("tasks.emptyHow", "Add one above, or type /task in a note.")}</p></div>}
      {(all.length > 0 || mode !== "list") && (mode === "list" ? list() : mode === "board"
        ? <Board tasks={tasks} store={store} cancelled={filters.cancelled} sort={settings.tasksSort} />
        : <Matrix tasks={tasks} store={store} sort={settings.tasksSort} />)}
    </div>}
    {phone && <div className="tasks-foot">{modes}</div>}
    {menu?.kind === "filter" && <Popover label={t("tasks.filter", "Filter")} title={phone ? t("tasks.filterSort", "Filter and sort") : undefined} anchor={menu.at} sheet={phone} onClose={() => setMenu(null)}>
      <FilterForm tasks={all ?? []} filter={state.filter} value={filters} onChange={setFilters} />
      {phone && <div className="bv-form">
        <label>{t("tasks.defaultGroup", "Group the list by")}<select value={settings.tasksGroup} onChange={(event) => update({ tasksGroup: event.currentTarget.value as GroupBy })}>
          {GROUPS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label>{t("tasks.defaultSort", "Sort tasks by")}<select value={settings.tasksSort} onChange={(event) => update({ tasksSort: event.currentTarget.value as SortKey })}>
          {SORTS.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
      </div>}
    </Popover>}
    {menu?.kind === "group" && <PopMenu at={menu.at} label={t("tasks.defaultGroup", "Group the list by")} onClose={() => setMenu(null)}
      items={GROUPS.map(({ id, label }) => ({ id: `group-${id}`, label, checked: id === settings.tasksGroup, run: () => update({ tasksGroup: id }) }))} />}
    {menu?.kind === "sort" && <PopMenu at={menu.at} label={t("tasks.defaultSort", "Sort tasks by")} onClose={() => setMenu(null)}
      items={SORTS.map(({ id, label }) => ({ id: `sort-${id}`, label, checked: id === settings.tasksSort, run: () => update({ tasksSort: id }) }))} />}
  </section>;
}
