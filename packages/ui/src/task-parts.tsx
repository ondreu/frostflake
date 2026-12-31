import { createContext, useContext, useEffect, useRef, useState, type MouseEvent, type PointerEvent, type ReactNode, type SyntheticEvent } from "react";
import { createPortal } from "react-dom";
import { MenuItem, Popover, boxOf } from "./base-popover";
import "./bases.css";
import "./tasks.css";
import type { NoteHost, TaskFields, TaskTally, VaultTask } from "./host";
import { useFoundTasks } from "./use-found-tasks.ts";
import { t } from "./i18n";
import { OpenTag, TagLink } from "./open-tag";
import { Icon, type IconName } from "./icons";
import type { Box } from "./menu-anchor";
import { useIsMobile } from "./mobile";
import { PopMenu, pointBox, type PopItem } from "./pop-menu";
import type { TaskActions, TaskChange } from "./task-actions";
import { NOTICE_EVENT, type TaskNotice } from "./task-actions";
import {
  GLOBAL_FILTER, PRIORITIES, addDays, bareTag, boxMark, dateLabel, dayWords, daysFrom, localDate, isCancelled, isDone, isOpen, monthDays, monthName, nextSaturday, noteName, plainDetail, plainTitle,
  isStatusMark, priorityLabel, statusChoices, statusInfo, statusOf, taskKey, taskWords, toggledStatus, waitsFor, weekdayName, withoutTaskWords, timedField,
} from "./tasks-model";
import { useRead } from "./use-read";

// The parts every task is made of, wherever it stands: its status box, its
// chips with their editors, its menu, the panel in a note and the small chip
// in a sentence. The note's Dataview text is never shown here.

/** What the parts need to know about the open vault's tasks. */
export type TaskStore = {
  host: NoteHost;
  canWrite: boolean;
  /** All of the vault, or only some when `cut` says how many there are. */
  tasks: VaultTask[];
  cut: TaskTally | null;
  /** The tag that makes a checkbox a task; hidden wherever a tag is shown. */
  filter: string;
  today: string;
  actions: TaskActions;
  /** Opens the task's place: its line, or the object's page. */
  open: (task: VaultTask) => void;
  /** Opens the edit window. */
  edit: (task: VaultTask, actions?: TaskActions) => void;
};

export const TaskStoreContext = createContext<TaskStore | null>(null);
export const useTaskStore = (): TaskStore | null => useContext(TaskStoreContext);

/** Whether a tag only marks tasks for the app. */
export function useHiddenTag(): (tag: string) => boolean {
  const filter = bareTag(useTaskStore()?.filter ?? GLOBAL_FILTER);
  return (tag) => filter !== "" && bareTag(tag) === filter;
}

/** Shows a piece of a note without what only the app reads. */
export function useNoteWords(): (text: string) => string {
  const filter = useTaskStore()?.filter ?? GLOBAL_FILTER;
  return (text) => withoutTaskWords(text, filter);
}

const stop = (event: SyntheticEvent) => event.stopPropagation();

/** The box a task's status is drawn in. */
export function StatusMark({ status, object = false }: { status: string; object?: boolean }) {
  const { kind } = statusInfo(status);
  const mark = boxMark(status, object);
  return <span className={`tcheck ${kind}`} aria-hidden="true">
    {kind === "done" ? <Icon name="check" /> : kind === "cancelled" ? <Icon name="minus" /> : kind === "hold" ? <Icon name="pause" />
      : mark ? <b>{mark}</b> : null}
  </span>;
}

/**
 * The status button: a click finishes or reopens the task; holding it, the
 * right mouse button or the menu key offers every status.
 */
export function StatusButton({ task, canWrite, busy = false, onStatus }: {
  task: VaultTask; canWrite: boolean; busy?: boolean; onStatus: (status: string) => void;
}) {
  const [menu, setMenu] = useState<Box | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const held = useRef(false);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const { label, kind } = statusInfo(task.status);
  const name = `${plainTitle(task)}: ${label}`;
  if (!canWrite) return <span className="tstatus" role="img" aria-label={name}><StatusMark status={task.status} object={task.object} /></span>;
  function down(event: PointerEvent<HTMLButtonElement>) {
    held.current = false;
    if (event.pointerType === "mouse") return;
    const box = boxOf(event.currentTarget);
    timer.current = window.setTimeout(() => { held.current = true; setMenu(box); }, 450);
  }
  const lift = () => window.clearTimeout(timer.current);
  return <>
    <button type="button" className="tstatus" role="checkbox" aria-checked={kind === "progress" ? "mixed" : kind === "done"}
      aria-label={name} title={t("tasks.statusHint", "{status}. Right-click or hold for every status.", { status: label })} disabled={busy}
      onPointerDown={down} onPointerUp={lift} onPointerCancel={lift} onPointerLeave={lift}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); lift(); if (!held.current) setMenu(boxOf(event.currentTarget)); }}
      onClick={(event) => {
        event.stopPropagation();
        if (held.current) { held.current = false; return; }
        onStatus(toggledStatus(task));
      }}><StatusMark status={task.status} object={task.object} /></button>
    {menu && <PopMenu start at={menu} label={t("tasks.field.status", "Status")} onClose={() => setMenu(null)}
      items={statusChoices(task.status).map((status) => ({
        id: `status-${status.id}`, label: status.label, mark: <StatusMark status={status.id} object={task.object} />,
        checked: status.id === statusInfo(task.status).id, run: () => onStatus(status.id),
      }))} />}
  </>;
}

/** Every status an ordinary checkbox can have, by the mark it is written with. */
export function checkboxChoices(mark: string, set: (mark: string) => void): PopItem[] {
  const now = statusOf(mark);
  return statusChoices(now).filter(({ symbol }) => isStatusMark(symbol)).map((status) => ({
    id: `status-${status.id}`, label: status.label, mark: <StatusMark status={status.id} />,
    checked: status.id === statusInfo(now).id, run: () => set(status.symbol),
  }));
}

/** Runs `held` when an element is pressed and held by a finger or a pen; the click that ends it does nothing. */
export function holdPress(element: HTMLElement, held: () => void): void {
  let timer: number | undefined;
  let done = false;
  const lift = () => window.clearTimeout(timer);
  element.addEventListener("pointerdown", (event) => {
    done = false;
    if (event.pointerType !== "mouse") timer = window.setTimeout(() => { done = true; held(); }, 450);
  });
  for (const name of ["pointerup", "pointercancel", "pointerleave"]) element.addEventListener(name, lift);
  element.addEventListener("click", (event) => { if (done) { done = false; event.preventDefault(); event.stopPropagation(); } });
}

/** Holding an element with a finger, for menus a mouse opens with its right button. The click that ends it does nothing. */
export function useHold(held: (box: DOMRect) => void) {
  const timer = useRef<number | undefined>(undefined);
  const done = useRef(false);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const lift = () => window.clearTimeout(timer.current);
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      done.current = false;
      if (event.pointerType === "mouse") return;
      const box = event.currentTarget.getBoundingClientRect();
      timer.current = window.setTimeout(() => { done.current = true; held(box); }, 450);
    },
    onPointerUp: lift, onPointerCancel: lift, onPointerLeave: lift,
    onClickCapture: (event: MouseEvent<HTMLElement>) => { if (done.current) { done.current = false; event.preventDefault(); event.stopPropagation(); } },
  };
}

/** The status box of an ordinary checkbox shown in a callout or an embedded note; `onMark` null only shows it. */
export function CheckStatus({ mark, name, onMark }: { mark: string; name: string; onMark: ((mark: string) => void) | null }) {
  const [menu, setMenu] = useState<Box | null>(null);
  const hold = useHold(setMenu);
  const { id, kind, label } = statusInfo(statusOf(mark));
  const said = `${name}: ${label}`;
  if (!onMark) return <span className="tstatus" role="img" aria-label={said}><StatusMark status={id} /></span>;
  return <>
    <button type="button" className="tstatus" role="checkbox" aria-checked={kind === "progress" ? "mixed" : kind === "done"} aria-label={said}
      title={t("tasks.statusHint", "{status}. Right-click or hold for every status.", { status: label })} {...hold}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); setMenu(boxOf(event.currentTarget)); }}
      onClick={(event) => { event.stopPropagation(); onMark(kind === "done" ? " " : "x"); }}><StatusMark status={id} /></button>
    {menu && <PopMenu start at={menu} label={t("tasks.field.status", "Status")} onClose={() => setMenu(null)} items={checkboxChoices(mark, onMark)} />}
  </>;
}

/** The parts of a task a chip or a picker edits. */
export type TaskField = "due" | "scheduled" | "start" | "time" | "priority" | "repeat" | "tags" | "dependsOn" | "onCompletion";
export type TaskValue = Pick<VaultTask, "due" | "scheduled" | "start" | "time" | "priority" | "repeat" | "depends_on" | "on_completion"> & { tags: string[] };

export const FIELDS: { id: TaskField; label: string; icon: IconName }[] = [
  { id: "due", label: t("tasks.field.due", "Due"), icon: "calendar" },
  { id: "time", label: t("tasks.field.time", "Time"), icon: "clock" },
  { id: "priority", label: t("tasks.field.priority", "Priority"), icon: "flag" },
  { id: "repeat", label: t("tasks.field.repeat", "Repeat"), icon: "sync" },
  { id: "tags", label: t("tasks.field.tags", "Tags"), icon: "hash" },
  { id: "scheduled", label: t("tasks.field.scheduled", "Scheduled"), icon: "clock" },
  { id: "start", label: t("tasks.field.start", "Start"), icon: "start" },
  { id: "dependsOn", label: t("tasks.field.dependsOn", "Waits for"), icon: "lock" },
  { id: "onCompletion", label: t("tasks.field.onCompletion", "When done"), icon: "check" },
];
export const fieldInfo = (id: TaskField) => FIELDS.find((field) => field.id === id)!;

export function taskValue(task: VaultTask): TaskValue {
  return { ...task, tags: taskWords(task).tags };
}

function hasField(value: TaskValue, field: TaskField): boolean {
  switch (field) {
    case "tags": return value.tags.length > 0;
    case "dependsOn": return !!value.depends_on?.length;
    case "onCompletion": return !!value.on_completion && value.on_completion !== "keep";
    default: return !!value[field];
  }
}

type Chip = { field: TaskField | "status" | "created"; key: string; icon: IconName; text: string; tone?: "late" | "today" | "high" | "tag" };

/** A task's chips, the most pressing first. */
export function taskChips(task: VaultTask, today: string, all: VaultTask[], created = false): Chip[] {
  const chips: Chip[] = [];
  if (isDone(task) || isCancelled(task)) {
    const day = isDone(task) ? task.completion : task.cancelled;
    const when = day ? dayWords(day, today) : "";
    chips.push({ field: "status", key: "status", icon: isDone(task) ? "check" : "minus",
      text: isDone(task) ? t("tasks.chipDone", "Done {day}", { day: when }).trim() : t("tasks.chipCancelled", "Cancelled {day}", { day: when }).trim() });
  }
  const closed = chips.length > 0, timed = timedField(task);
  const at = (field: string) => (field === timed ? ` ${task.time}` : "");
  if (task.due && !closed) {
    const days = daysFrom(today, task.due);
    chips.push({ field: "due", key: "due", icon: "calendar", text: dateLabel(task.due, today) + at("due"),
      tone: days === null || !isOpen(task) ? undefined : days < 0 ? "late" : days === 0 ? "today" : undefined });
  }
  if (task.time && !timed && !closed) chips.push({ field: "time", key: "time", icon: "clock", text: task.time });
  if (task.priority) chips.push({ field: "priority", key: "priority", icon: "flag", text: priorityLabel(task.priority),
    tone: task.priority === "high" || task.priority === "highest" ? "high" : undefined });
  if (task.repeat) chips.push({ field: "repeat", key: "repeat", icon: "sync", text: task.repeat });
  for (const tag of taskWords(task).tags) chips.push({ field: "tags", key: `tag:${tag}`, icon: "hash", text: tag, tone: "tag" });
  if (task.scheduled) chips.push({ field: "scheduled", key: "scheduled", icon: "clock", text: t("tasks.chipScheduled", "Scheduled {day}", { day: dayWords(task.scheduled, today) + at("scheduled") }) });
  if (task.start) chips.push({ field: "start", key: "start", icon: "start", text: t("tasks.chipStart", "Starts {day}", { day: dayWords(task.start, today) + at("start") }) });
  if (task.depends_on?.length) {
    const open = waitsFor(task, all).filter(isOpen);
    if (open.length) chips.push({ field: "dependsOn", key: "waits", icon: "lock",
      text: t("tasks.chipWaits", "Waits for: {tasks}", { tasks: open.map(plainTitle).join(", ") }) });
  }
  if (created && task.created) chips.push({ field: "created", key: "created", icon: "plus", text: t("tasks.chipCreated", "Created {day}", { day: dayWords(task.created, today) }) });
  if (task.on_completion === "delete") chips.push({ field: "onCompletion", key: "completion", icon: "trash", text: t("tasks.chipDeleted", "Deleted when done") });
  for (const field of task.invalid_dates ?? []) {
    const known = FIELDS.find(({ id }) => id === field);
    if (known) chips.push({ field: known.id, key: `bad:${field}`, icon: "alert", tone: "late",
      text: t("tasks.chipBadDate", "{field}: not a date", { field: known.label }) });
  }
  return chips;
}

/** The start of the text under a task, in a list. A click opens the task. */
export function TaskDetail({ task, onOpen }: { task: VaultTask; onOpen: () => void }) {
  const words = useRead(useTaskStore()?.host, task.detail || null, plainDetail);
  return words ? <button type="button" className="tdetail" title={t("tasks.description", "Description")} onClick={onOpen}>{words}</button> : null;
}

/** What an overview calls the chip it hides. */
const HIDDEN_AS: Record<string, string> = {
  due: "due date", time: "due date", scheduled: "scheduled date", start: "start date", created: "created date", priority: "priority", repeat: "recurrence rule",
  tags: "tags", dependsOn: "depends on", onCompletion: "on completion",
};
const hiddenAs = (chip: Chip, task: VaultTask) => (chip.field === "status" ? (isDone(task) ? "done date" : "cancelled date") : HIDDEN_AS[chip.field]);

/** The chips of a task. With `onChange` a click edits what a chip shows. */
export function TaskChips({ task, limit, hidden, created, add = false, onChange, onWait }: {
  task: VaultTask; limit?: number;
  /** Details an overview leaves out, by the names its query uses. */
  hidden?: ReadonlySet<string>;
  /** Shows the day the task was written, too. */
  created?: boolean;
  /** Offers what the task does not have yet. */
  add?: boolean;
  onChange?: (change: TaskChange) => void;
  onWait?: (other: VaultTask) => void;
}) {
  const store = useTaskStore();
  const opens = useContext(OpenTag) !== null;
  const [open, setOpen] = useState<{ field: TaskField | "add"; at: Box } | null>(null);
  const today = store?.today ?? "";
  const all = store?.tasks ?? [];
  const chips = taskChips(task, today, all, created).filter((chip) => !hidden?.has(hiddenAs(chip, task)));
  const shown = limit === undefined ? chips : chips.slice(0, limit);
  const show = (field: TaskField | "add") => (event: MouseEvent<HTMLElement>) => { event.stopPropagation(); setOpen({ field, at: boxOf(event.currentTarget) }); };
  return <>
    {shown.map((chip) => chip.field === "tags" && opens
      ? <TagLink key={chip.key} tag={chip.text} className="tchip tag"><Icon name={chip.icon} />{chip.text}</TagLink>
      : onChange && chip.field !== "status" && chip.field !== "created"
      ? <button key={chip.key} type="button" className={`tchip ${chip.tone ?? ""}`} data-field={chip.field} title={chip.text}
        aria-label={`${fieldInfo(chip.field).label}: ${chip.text}`} onClick={show(chip.field)}><Icon name={chip.icon} />{chip.text}</button>
      : <span key={chip.key} className={`tchip ${chip.tone ?? ""}`} data-field={chip.field}><Icon name={chip.icon} />{chip.text}</span>)}
    {limit !== undefined && chips.length > limit && <span className="tchip">+{chips.length - limit}</span>}
    {add && onChange && <button type="button" className="tchip add" onClick={show("add")}><Icon name="plus" />{t("tasks.addDetail", "Add detail")}</button>}
    {open && onChange && <FieldPopover field={open.field} at={open.at} value={taskValue(task)} task={task} object={!!task.object}
      onField={(field) => setOpen({ ...open, field })} onClose={() => setOpen(null)} onChange={onChange} onWait={onWait} />}
  </>;
}

/** The editor of one part of a task, beside its chip or as a sheet on a phone. */
export function FieldPopover({ field, at, value, task, object = false, onField, onChange, onWait, onClose }: {
  field: TaskField | "add"; at: Box; value: TaskValue;
  /** The task itself, which cannot wait for itself. */
  task?: VaultTask;
  object?: boolean;
  onField: (field: TaskField) => void;
  onChange: (change: TaskChange) => void;
  onWait?: (other: VaultTask) => void;
  onClose: () => void;
}) {
  const phone = useIsMobile();
  const store = useTaskStore();
  const set = (fields: TaskFields) => { onChange({ fields }); onClose(); };
  const label = field === "add" ? t("tasks.addDetail", "Add detail") : fieldInfo(field).label;
  let body: ReactNode;
  switch (field) {
    case "add": body = <div className="bv-menu">{FIELDS.filter(({ id }) => (id === "tags" || !hasField(value, id)) && !(object && id === "onCompletion") && (id !== "dependsOn" || onWait))
      .map(({ id, label: name, icon }) => <MenuItem key={id} icon={icon} label={name} onClick={() => onField(id)} />)}</div>; break;
    case "due": case "scheduled": case "start":
      body = <DatePicker value={value[field] ?? null} onPick={(day) => set({ [field]: day })} />; break;
    case "time": body = <TimePicker value={value.time ?? ""}
      // A time without a day would never come.
      onPick={(time) => set({ time, ...(time && !value.due && !value.scheduled && !value.start ? { due: store?.today ?? localDate(new Date()) } : {}) })} />; break;
    case "priority": body = <div className="bv-menu">
      {PRIORITIES.map(({ id, label: name }) => <MenuItem key={id} icon="flag" label={name} pressed={value.priority === id} onClick={() => set({ priority: id })} />)}
      <MenuItem icon="x" label={t("tasks.noPriority", "No priority")} pressed={!value.priority} onClick={() => set({ priority: null })} />
    </div>; break;
    case "repeat": body = <RepeatPicker value={value.repeat ?? ""} onPick={(repeat) => set({ repeat })} />; break;
    case "tags": body = <TagPicker value={value.tags} onChange={(tags) => onChange({ tags })} />; break;
    case "dependsOn": body = <WaitPicker value={value.depends_on ?? []} task={task} onWait={(other) => { onWait?.(other); onClose(); }}
      onRemove={(id) => set({ dependsOn: (value.depends_on ?? []).filter((own) => own !== id).join(",") || null })} />; break;
    case "onCompletion": body = <div className="bv-menu">
      <MenuItem icon="check" label={t("tasks.keepDone", "Keep it in the note")} pressed={value.on_completion !== "delete"} onClick={() => set({ onCompletion: null })} />
      <MenuItem icon="trash" label={t("tasks.deleteDone", "Delete it from the note")} pressed={value.on_completion === "delete"} onClick={() => set({ onCompletion: "delete" })} />
    </div>; break;
  }
  // A picker opened from a form is not a part of it: saving a time or a rule must not send that form.
  return createPortal(<div className="task-pop" onSubmit={stop} onClick={stop} onPointerDown={stop} onMouseDown={stop} onKeyDown={stop} onDoubleClick={stop}>
    <Popover key={field} label={label} title={phone ? label : undefined} anchor={at} sheet={phone} onClose={onClose}>{body}</Popover>
  </div>, document.body);
}

/** A day: four shortcuts, a month, or a few words. */
export function DatePicker({ value, onPick }: { value: string | null; onPick: (day: string | null) => void }) {
  const store = useTaskStore();
  const today = store?.today ?? new Date().toISOString().slice(0, 10);
  const shown = value && daysFrom(today, value) !== null ? value : today;
  const [month, setMonth] = useState({ year: +shown.slice(0, 4), month: +shown.slice(5, 7) });
  const [words, setWords] = useState("");
  const [problem, setProblem] = useState(false);
  const shift = (by: number) => setMonth(({ year, month: at }) => {
    const total = year * 12 + at - 1 + by;
    return { year: Math.floor(total / 12), month: (total % 12) + 1 };
  });
  const quick = [
    { label: t("tasks.today", "Today"), day: today }, { label: t("tasks.tomorrow", "Tomorrow"), day: addDays(today, 1) },
    { label: t("tasks.saturday", "Saturday"), day: nextSaturday(today) }, { label: t("tasks.inWeek", "In a week"), day: addDays(today, 7) },
  ];
  const days = monthDays(month.year, month.month);
  const inMonth = (day: string) => +day.slice(5, 7) === month.month;
  const weeks = inMonth(days[35]) ? 42 : 35;
  async function read() {
    if (!words.trim()) return;
    const day = await store?.host.taskDate?.(words, today).catch(() => null) ?? null;
    if (day) onPick(day);
    else setProblem(true);
  }
  return <div className="tdate">
    <div className="tdate-quick">{quick.map(({ label, day }) =>
      <button key={label} type="button" className="tchip" aria-pressed={value === day} onClick={() => onPick(day)}>{label}</button>)}</div>
    <div className="tdate-month">
      <button type="button" className="icobtn" aria-label={t("tasks.previousMonth", "Previous month")} onClick={() => shift(-1)}><Icon name="arrowLeft" /></button>
      <b aria-live="polite">{monthName(month.year, month.month)}</b>
      <button type="button" className="icobtn" aria-label={t("tasks.nextMonth", "Next month")} onClick={() => shift(1)}><Icon name="arrowRight" /></button>
    </div>
    <div className="tdate-grid" role="group" aria-label={monthName(month.year, month.month)}>
      {days.slice(0, 7).map((day) => <span key={day} aria-hidden="true">{weekdayName(day).slice(0, 2)}</span>)}
      {days.slice(0, weeks).map((day) => <button key={day} type="button" data-day={day} data-out={!inMonth(day) || undefined}
        aria-current={day === today ? "date" : undefined} aria-pressed={day === value} aria-label={`${weekdayName(day)} ${dateLabel(day, today)}, ${day}`}
        onClick={() => onPick(day)}>{+day.slice(8)}</button>)}
    </div>
    <form onSubmit={(event) => { event.preventDefault(); void read(); }}>
      <input aria-label={t("tasks.dateWords", "Date in words")} aria-invalid={problem} value={words} enterKeyHint="done"
        placeholder={t("tasks.dateWordsHint", "or type: tomorrow, friday, in 3 days")}
        onChange={(event) => { setWords(event.currentTarget.value); setProblem(false); }} />
    </form>
    {problem && <p role="alert" className="tproblem">{t("tasks.dateInvalid", "That is not a date. Try tomorrow, friday, or 2026-12-20.")}</p>}
    {value !== null && <button type="button" className="ghost danger" onClick={() => onPick(null)}><Icon name="x" />{t("tasks.noDate", "No date")}</button>}
  </div>;
}

/** The time on the day of the task's dates. */
function TimePicker({ value, onPick }: { value: string; onPick: (time: string | null) => void }) {
  const [time, setTime] = useState(value);
  return <form className="trepeat" onSubmit={(event) => { event.preventDefault(); if (time) onPick(time.slice(0, 5)); }}>
    <input type="time" data-autofocus aria-label={t("tasks.field.time", "Time")} value={time} required onChange={(event) => setTime(event.currentTarget.value)} />
    <div className="actions"><button type="submit" disabled={!time}>{t("common.save", "Save")}</button>
      {value && <button type="button" className="ghost danger" onClick={() => onPick(null)}>{t("tasks.noTime", "No time")}</button>}</div>
  </form>;
}

const REPEATS = ["every day", "every weekday", "every week", "every 2 weeks", "every month", "every year"];

function RepeatPicker({ value, onPick }: { value: string; onPick: (rule: string | null) => void }) {
  const [words, setWords] = useState(value);
  const done = / when done$/i.test(words);
  const bare = words.replace(/ when done$/i, "");
  const build = (rule: string, whenDone: boolean) => (rule.trim() ? `${rule.trim()}${whenDone ? " when done" : ""}` : "");
  return <form className="trepeat" onSubmit={(event) => { event.preventDefault(); onPick(words.trim() || null); }}>
    <div className="tdate-quick">{REPEATS.map((rule) => <button key={rule} type="button" className="tchip" aria-pressed={bare === rule}
      onClick={() => onPick(build(rule, done))}>{rule}</button>)}</div>
    <input aria-label={t("tasks.repeatRule", "Repeat rule")} value={bare} enterKeyHint="done"
      placeholder={t("tasks.repeatHint", "every month on the 1st")} onChange={(event) => setWords(build(event.currentTarget.value, done) || event.currentTarget.value)} />
    <label className="tcheckline"><input type="checkbox" checked={done} onChange={(event) => setWords(build(bare, event.currentTarget.checked))} />
      {t("tasks.repeatWhenDone", "Count from the day it is done")}</label>
    <div className="actions"><button type="submit" disabled={!bare.trim()}>{t("common.save", "Save")}</button>
      {value && <button type="button" className="ghost danger" onClick={() => onPick(null)}>{t("tasks.noRepeat", "Does not repeat")}</button>}</div>
  </form>;
}

export function TagPicker({ value, onChange }: { value: string[]; onChange: (tags: string[]) => void }) {
  const store = useTaskStore();
  const hidden = useHiddenTag();
  const [tags, setTags] = useState(value);
  const [words, setWords] = useState("");
  const known = [...new Set((store?.tasks ?? []).flatMap((task) => task.tags.map((tag) => tag.replace(/^#/, ""))))]
    .filter((tag) => !hidden(tag) && !tags.some((own) => bareTag(own) === bareTag(tag)) && bareTag(tag).includes(bareTag(words.trim()))).sort().slice(0, 12);
  function change(next: string[]) { setTags(next); onChange(next); }
  function put(raw: string) {
    const added = raw.split(/[\s,]+/).map((tag) => tag.replace(/^#+/, "")).filter((tag) => tag && !/[[\]()#]/.test(tag) && !hidden(tag)
      && !tags.some((own) => bareTag(own) === bareTag(tag)));
    setWords("");
    if (added.length) change([...tags, ...added]);
  }
  return <div className="ttags">
    {tags.length > 0 && <div className="tdate-quick">{tags.map((tag) => <button key={tag} type="button" className="tchip tag"
      aria-label={t("tasks.removeTag", "Remove tag {tag}", { tag })} onClick={() => change(tags.filter((own) => own !== tag))}><Icon name="hash" />{tag}<Icon name="x" /></button>)}</div>}
    <form onSubmit={(event) => { event.preventDefault(); put(words); }}>
      <input data-autofocus aria-label={t("tasks.newTag", "New tag")} value={words} placeholder={t("tasks.newTagHint", "Type a tag")} enterKeyHint="done" autoCapitalize="off"
        onChange={(event) => setWords(event.currentTarget.value)} /></form>
    <div className="bv-list">{known.map((tag) => <MenuItem key={tag} icon="hash" label={tag} onClick={() => put(tag)} />)}</div>
  </div>;
}

function WaitPicker({ value, task, onWait, onRemove }: {
  value: string[]; task?: VaultTask; onWait: (other: VaultTask) => void; onRemove: (id: string) => void;
}) {
  const store = useTaskStore();
  const [words, setWords] = useState("");
  const part = useFoundTasks(store?.host, store?.cut ? { global_filter: store.filter || null, today: store.today, words, columns: ["todo", "in_progress"], most: 200 } : null, store?.tasks);
  const all = store?.tasks ?? [];
  const current = value.map((id) => ({ id, other: all.find((candidate) => candidate.id === id) }));
  const found = (store?.cut ? part?.tasks ?? [] : all).filter((other) => isOpen(other) && (!task || taskKey(other) !== taskKey(task)) && !(other.id && value.includes(other.id))
    // Two tasks that wait for each other would never be free.
    && !(task?.id && other.depends_on?.includes(task.id))
    && plainTitle(other).toLowerCase().includes(words.trim().toLowerCase())).slice(0, 30);
  return <div className="ttags">
    {current.map(({ id, other }) => <MenuItem key={id} icon="x" label={other ? plainTitle(other) : store?.cut ? t("tasks.otherTask", "Another task") : t("tasks.missingTask", "A task that is gone")}
      detail={t("common.remove", "Remove")} onClick={() => onRemove(id)} />)}
    <input data-autofocus aria-label={t("tasks.findTask", "Find a task")} value={words} placeholder={t("tasks.findTask", "Find a task")}
      onChange={(event) => setWords(event.currentTarget.value)} />
    <div className="bv-list">{found.map((other) => <MenuItem key={taskKey(other)} icon="tasks" label={plainTitle(other)} detail={noteName(other.path)} onClick={() => onWait(other)} />)}
      {!found.length && <p className="tproblem">{t("tasks.noneFound", "No open task matches.")}</p>}</div>
  </div>;
}

/** Everything that can be done to one task. */
export function taskMenu(task: VaultTask, store: TaskStore, actions: TaskActions, options: { open?: boolean; describe?: () => void } = {}): PopItem[] {
  const { host } = actions;
  return [
    { id: "task-edit", label: t("tasks.edit", "Edit"), icon: "drawing", run: () => store.edit(task, actions) },
    ...(options.describe ? [{ id: "task-describe", label: t("tasks.editDescription", "Edit the description"), icon: "type" as const, run: options.describe }] : []),
    ...(options.open ? [{ id: "task-open", label: task.object ? t("tasks.openObject", "Open its page") : t("tasks.openIn", "Open in {note}", { note: noteName(task.path) }),
      icon: "external" as const, run: () => store.open(task) }] : []),
    { id: "task-postpone", label: t("tasks.postpone", "Move to tomorrow"), icon: "clock", disabled: !isOpen(task), run: () => void actions.postpone(task) },
    ...(!task.object && host.convertTask ? [{ id: "task-convert", label: t("tasks.convert", "Turn into an object"), icon: "objects" as const, run: () => void actions.convert(task) }] : []),
    ...(!task.object ? [
      { id: "task-plain", label: t("tasks.makePlain", "Change to an ordinary checkbox"), icon: "tasks" as const, run: () => void actions.makePlain(task) },
      { id: "task-duplicate", label: t("tasks.duplicate", "Duplicate"), icon: "copy" as const, run: () => void actions.duplicate(task) }] : []),
    "-",
    ...(!task.object || host.deleteNote ? [{ id: "task-delete", label: task.object ? t("tasks.toTrash", "Move to Trash") : t("tasks.delete", "Delete"),
      icon: "trash" as const, danger: true, run: () => void actions.remove(task) }] : []),
  ];
}

export function TaskMenuButton({ task, actions, open = false, describe }: { task: VaultTask; actions: TaskActions; open?: boolean; describe?: () => void }) {
  const store = useTaskStore();
  const [menu, setMenu] = useState<Box | null>(null);
  if (!store) return null;
  return <>
    <button type="button" className="icobtn" aria-haspopup="menu" aria-label={t("tasks.optionsFor", "Options for {task}", { task: plainTitle(task) })}
      onClick={(event) => { event.stopPropagation(); setMenu(boxOf(event.currentTarget)); }}><Icon name="dots" /></button>
    {menu && <PopMenu at={menu} label={t("tasks.options", "Task options")} items={taskMenu(task, store, actions, { open, describe })} onClose={() => setMenu(null)} />}
  </>;
}

/** A task in a note: its name, its chips and its menu. The name is edited in place. */
export function TaskPanel({ task, actions, canWrite, setsStatus = canWrite, title, extra, description, linked = false }: {
  task: VaultTask; actions: TaskActions; canWrite: boolean;
  /** The status can be set where the rest is only shown: a task in an embedded note. */
  setsStatus?: boolean;
  /** The words with their links and emphasis drawn. */
  title?: ReactNode;
  /** Words that continue the task on the lines under it. */
  extra?: ReactNode;
  /** Those lines as Markdown without their indentation, and how to save them. */
  description?: { value: string; save: (value: string) => void };
  /** The panel stands for a link to the task's own note. */
  linked?: boolean;
}) {
  const store = useTaskStore();
  const [draft, setDraft] = useState<string | null>(null);
  /** The file refused the name: it stays in the field. */
  const [refused, setRefused] = useState(false);
  const [menu, setMenu] = useState<Box | null>(null);
  const [about, setAbout] = useState<string | null>(null);
  const describe = canWrite && description ? () => setAbout(description.value) : undefined;
  const words = taskWords(task).title;
  const closed = isDone(task) || isCancelled(task);
  const editable = canWrite && !task.object;
  function save() {
    const text = draft?.trim().replace(/\s+/g, " ");
    setDraft(null);
    setRefused(false);
    if (text && text !== words) void actions.update(task, { text }).then((outcome) => {
      if (outcome === "saved") return;
      setDraft((now) => now ?? text);
      setRefused(true);
    });
  }
  function saveAbout() {
    setAbout(null);
    if (about !== null && about !== description?.value) description?.save(about);
  }
  return <div className="task-panel" data-task={taskKey(task)} data-object={task.object || undefined} contentEditable={false}
    onContextMenu={(event) => { if (!canWrite || !store) return; event.preventDefault(); event.stopPropagation(); setMenu(pointBox(event.clientX, event.clientY)); }}>
    <div className="task-panel-head">
      <StatusButton task={task} canWrite={canWrite || setsStatus} onStatus={(status) => void actions.setStatus(task, status)} />
      {draft !== null
        ? <input className="task-title" autoFocus={!refused} aria-label={t("tasks.name", "Task name")} aria-invalid={refused || undefined} data-unsaved={refused ? "" : undefined}
          value={draft} onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={save} onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") { event.preventDefault(); save(); }
            if (event.key === "Escape") { event.preventDefault(); setRefused(false); setDraft(null); }
          }} />
        : <div className={closed ? "task-title done" : "task-title"} role={editable || linked ? "button" : undefined} tabIndex={editable || linked ? 0 : undefined}
          onClick={(event) => {
            if ((event.target as Element).closest("a, .wikilink")) return;
            if (editable) setDraft(words); else if (linked) store?.open(task);
          }}
          onKeyDown={(event) => { if (event.target === event.currentTarget && event.key === "Enter") { event.preventDefault(); if (editable) setDraft(words); else if (linked) store?.open(task); } }}>
          {title ?? plainTitle(task)}</div>}
      {linked && <button type="button" className="icobtn" aria-label={t("tasks.openTask", "Open {task}", { task: plainTitle(task) })}
        onClick={() => store?.open(task)}><Icon name="arrowRight" /></button>}
      {canWrite && <TaskMenuButton task={task} actions={actions} describe={describe} />}
    </div>
    {about !== null
      ? <textarea className="task-panel-extra" autoFocus aria-label={t("tasks.description", "Description")} value={about}
        rows={Math.max(2, about.split("\n").length)} onChange={(event) => setAbout(event.currentTarget.value)}
        onFocus={(event) => { const end = event.currentTarget.value.length; event.currentTarget.setSelectionRange(end, end); }}
        onBlur={saveAbout} onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); saveAbout(); }
          if (event.key === "Escape") { event.preventDefault(); setAbout(null); }
        }} />
      : extra && <div className="task-panel-extra" role={describe ? "button" : undefined} tabIndex={describe ? 0 : undefined}
        title={describe ? t("tasks.editDescription", "Edit the description") : undefined}
        onClick={describe && ((event) => { if (!(event.target as Element).closest("a, button, input, .wikilink")) describe(); })}
        onKeyDown={describe && ((event) => { if (event.target === event.currentTarget && event.key === "Enter") { event.preventDefault(); describe(); } })}>{extra}</div>}
    <div className="tchips"><TaskChips task={task} add={canWrite} onChange={canWrite ? (change) => void actions.update(task, change) : undefined}
      onWait={(other) => void actions.waitFor(task, other, store?.tasks ?? [])} /></div>
    {menu && store && <PopMenu at={menu} label={t("tasks.options", "Task options")} items={taskMenu(task, store, actions, { describe })} onClose={() => setMenu(null)} />}
  </div>;
}

/** The head of a task's own page: its status, its chips and its menu. */
export function TaskObjectBar({ task, actions, canWrite }: { task: VaultTask; actions: TaskActions; canWrite: boolean }) {
  const store = useTaskStore();
  if (!store) return null;
  return <div className="task-bar" data-task={taskKey(task)} contentEditable={false}>
    <span className="task-bar-status"><StatusButton task={task} canWrite={canWrite} onStatus={(status) => void actions.setStatus(task, status)} />{isDone(task) || isCancelled(task) ? null : statusInfo(task.status).label}</span>
    <span className="tchips"><TaskChips task={task} add={canWrite} onChange={canWrite ? (change) => void actions.update(task, change) : undefined}
      onWait={(other) => void actions.waitFor(task, other, store.tasks)} /></span>
    {canWrite && <TaskMenuButton task={task} actions={actions} />}
  </div>;
}

/** A link to a task inside a sentence: small, and still tickable. */
export function TaskInline({ task, label, canWrite, open }: { task: VaultTask; label: string; canWrite: boolean; open: () => void }) {
  const store = useTaskStore();
  if (!store) return null;
  const closed = isDone(task) || isCancelled(task);
  return <span className="task-inline" contentEditable={false}>
    <StatusButton task={task} canWrite={canWrite} onStatus={(status) => void store.actions.setStatus(task, status)} />
    <button type="button" className={closed ? "done" : undefined} onClick={open}>{label}</button>
    {task.due && !closed && <small>{dateLabel(task.due, store.today)}{timedField(task) === "due" && ` ${task.time}`}</small>}
  </span>;
}

/** What just happened to a task, with Undo; one place for every surface. */
export function TaskToast() {
  const [notice, setNotice] = useState<TaskNotice | null>(null);
  useEffect(() => {
    const show = (event: Event) => setNotice((event as CustomEvent<TaskNotice>).detail);
    window.addEventListener(NOTICE_EVENT, show);
    return () => window.removeEventListener(NOTICE_EVENT, show);
  }, []);
  useEffect(() => {
    if (!notice || notice.stays) return;
    const timer = window.setTimeout(() => setNotice((current) => (current === notice ? null : current)), notice.undo || notice.problem ? 8000 : 3500);
    return () => window.clearTimeout(timer);
  }, [notice]);
  if (!notice) return null;
  async function undo(run: () => Promise<boolean>) {
    const refused = t("tasks.undoRefused", "It changed since, so it was not undone.");
    const ok = await run().catch(() => false);
    setNotice(ok ? { text: t("tasks.undone", "Undone.") } : { text: refused, problem: true });
  }
  return createPortal(<div className="task-toast" role={notice.problem ? "alert" : "status"} data-problem={notice.problem || undefined}>
    <span>{notice.text}</span>
    {notice.undo && <button type="button" className="ghost" onClick={() => void undo(notice.undo!)}>{t("common.undo", "Undo")}</button>}
    <button type="button" className="icobtn" aria-label={t("common.dismiss", "Dismiss")} onClick={() => setNotice(null)}><Icon name="x" /></button>
  </div>, document.body);
}
