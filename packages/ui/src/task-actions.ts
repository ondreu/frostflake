import { undoPatches } from "./history.ts";
import type { ConvertedTask, NoteHost, Patch, TaskFields, TaskPatchWire, VaultTask } from "./host";
import { t } from "./i18n.ts";
import { newId } from "./id.ts";
import { addDays, findTask, foldCompletion, localDate, newTaskId, noteName, statusInfo, statusOf, taskWords, type EditOutcome } from "./tasks-model.ts";

// Everything the app can do to a task, once, for the notes, the overview,
// query results and the edit window. The core plans every change; it is
// written at the revision the task was read at, or not at all.

/** Plans patches against the note's text, for the task as it stands there now. */
export type TaskPlan = (source: string, task: VaultTask) => Promise<Patch[] | null>;
export type Written = {
  outcome: EditOutcome; undo?: () => Promise<boolean>;
  /** Reopening left the next occurrence in the note. */
  nextKept?: boolean;
};
/** Writes one plan. The note editor has its own, so words being typed are saved first and Undo stays one list. */
export type TaskWriter = {
  write(task: VaultTask, plan: TaskPlan): Promise<Written>;
  /** Saves what is being typed in the task's note and finds the task again; null when it is gone. */
  settle(task: VaultTask): Promise<VaultTask | null>;
  /** A file this writer shows was changed past it. */
  changed(path: string): void;
  /** An object's note was renamed. */
  moved?(from: string, to: string): void;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
const isConflict = (error: unknown) => (error as { kind?: string } | null)?.kind === "conflict";

/** What a task says, without where it stands. */
function wording(task: Omit<VaultTask, "revision">): string {
  const { path, status, text, due, scheduled, start, time, priority, repeat, created, completion, cancelled, id, depends_on, on_completion, object } = task;
  return JSON.stringify([path, status, text, due, scheduled, start, time, priority, repeat, created, completion, cancelled, id, depends_on, on_completion, !!object]);
}

/**
 * The task in a list read later (or now) that is `task` for certain, or null.
 * In the version it was read from, its place says which one it is. After a
 * change only its words do, so one of several that said the same is lost: the
 * one still found may be the other.
 */
export function sameTask<T extends Omit<VaultTask, "revision"> & { revision?: string }>(tasks: T[], task: VaultTask): T | null {
  const wanted = wording(task);
  const found = tasks.filter((next) => wording(next) === wanted);
  const same = found.find((next) => next.revision === task.revision && next.start_byte === task.start_byte);
  return same ?? (found.length === 1 && !task.twin ? found[0] : null);
}

/** The writer for a task in any note, through the host. `filter` is the vault's task tag. */
export function hostWriter(host: NoteHost, filter: string, changed: (path: string) => void, moved?: (from: string, to: string) => void): TaskWriter {
  /** The note, and the task in it: moved is fine, a task that says something else now is not. */
  async function current(task: VaultTask) {
    const latest = await host.readNote(task.path);
    if (latest.revision === task.revision) return { latest, found: task };
    const found = sameTask(await host.noteTasks!(latest.source, latest.path, filter), task);
    return { latest, found: found && { ...found, revision: latest.revision } };
  }
  return {
    changed,
    moved,
    async settle(task) {
      return (await current(task)).found;
    },
    async write(task, plan) {
      const { latest, found } = await current(task);
      if (!found) return { outcome: "conflict" };
      const patches = await plan(latest.source, found);
      if (!patches) return { outcome: "unchanged" };
      try {
        const saved = await host.editNote({ path: task.path, revision: latest.revision, patches });
        changed(task.path);
        const inverse = undoPatches(latest.source, patches, saved.source);
        return { outcome: "saved", undo: () => undoEdit(host, task.path, saved.revision, inverse, changed) };
      } catch (error) {
        if (isConflict(error)) return { outcome: "conflict" };
        throw error;
      }
    },
  };
}

async function undoEdit(host: NoteHost, path: string, revision: string, patches: Patch[], changed: (path: string) => void): Promise<boolean> {
  try {
    await host.editNote({ path, revision, patches });
    changed(path);
    return true;
  } catch (error) {
    if (isConflict(error)) return false;
    throw error;
  }
}

/** What one save of the edit window, a chip or a menu changes. */
export type TaskChange = { status?: string; text?: string; tags?: string[]; fields?: TaskFields;
  /** All of the text under the task. */
  detail?: string };

/** Something wrote a note that may be open, `path`: it is read again, and so are the lists. */
export const TASKS_CHANGED_EVENT = "frostflake:tasks-changed";
export const NOTICE_EVENT = "frostflake:task-notice";
export type TaskNotice = { text: string; problem?: boolean; /** Until it is closed: there is something left to do. */ stays?: boolean; undo?: () => Promise<boolean> };

export function taskNotice(notice: TaskNotice): void {
  window.dispatchEvent(new CustomEvent(NOTICE_EVENT, { detail: notice }));
}

/** What the status line says after a move. A link that was left is too long for that line, and needs a hand: it gets the notice. */
export function movedStatus(said: string, unlinked: readonly string[] = []): string {
  if (!unlinked.length) return said;
  taskNotice({ text: said, problem: true, stays: true });
  return "";
}

/** What reopening a repeating task says when its next one was not taken back. */
export const nextKeptText = () => t("tasks.reopenedNextKept", "Task reopened. The next one was changed or moved, so it stays if it is still in the note.");

const CONFLICT = () => t("tasks.conflict", "The note changed in the meantime, so nothing was saved. Try again.");

/** What a `[ ]` line starts with, up to its box: indentation, quote marks, the list marker. */
const LINE_START = /^(?:\s|>)*(?:[-*+]|\d+[.)])\s+/;

/** Where the task ends in its note: with the text under it, when it has some. */
export const taskEnd = (task: Pick<VaultTask, "end_byte" | "detail_end">) => Math.max(task.end_byte, task.detail_end ?? 0);

function lineOf(source: string, task: VaultTask, end = task.end_byte): string {
  return decoder.decode(encoder.encode(source).subarray(task.start_byte, end));
}

/** The patch that takes whole lines out, with one line ending. */
export function removeLine(source: string, start: number, end: number): Patch {
  const bytes = encoder.encode(source);
  let from = start;
  let to = end;
  if (bytes[to] === 13) to += 1;
  if (bytes[to] === 10) to += 1;
  else if (from > 0 && bytes[from - 1] === 10) {
    from -= 1;
    if (from > 0 && bytes[from - 1] === 13) from -= 1;
  }
  return { startByte: from, endByte: to, replacement: "" };
}

/** How often a task is turned into an object anew when its note is saved in between. */
const CONVERT_TRIES = 8;

export class TaskActions {
  readonly host: NoteHost;
  readonly writer: TaskWriter;
  readonly filter: string;
  /** Conversions that ended without an answer, to be asked about again. */
  private unanswered = new Map<string, { id: string; task: VaultTask; line: string }>();

  constructor(host: NoteHost, writer: TaskWriter, filter: string) {
    this.host = host;
    this.writer = writer;
    this.filter = filter;
  }

  /** Runs one action, and says what happened, with Undo when there is one. */
  private async run(said: string | null, action: () => Promise<Written>): Promise<EditOutcome> {
    try {
      const done = await action();
      if (done.outcome === "conflict") taskNotice({ text: CONFLICT(), problem: true });
      else if (done.outcome === "saved" && (said || done.nextKept)) taskNotice({ text: done.nextKept ? nextKeptText() : said!, undo: done.undo });
      return done.outcome;
    } catch (error) {
      const conflict = isConflict(error);
      taskNotice({ text: conflict ? CONFLICT() : messageOf(error), problem: true });
      return conflict ? "conflict" : "unchanged";
    }
  }

  private async change(task: VaultTask, change: TaskChange): Promise<Written> {
    let nextKept = false;
    const plan = this.planChange(change, () => { nextKept = true; });
    const done = await this.writer.write(task, (source, found) => {
      // The text it was edited from: another one was written meanwhile, and would be lost.
      if (change.detail !== undefined && (found.detail ?? "") !== (task.detail ?? "")) throw { kind: "conflict" };
      return plan(source, found);
    });
    return { ...done, nextKept };
  }

  private planChange(change: TaskChange, onNextKept?: () => void): TaskPlan {
    return async (source, task) => {
      const wire: TaskPatchWire | null = await this.host.planTaskEdit!(source, task, {
        kind: "update", ...change, today: localDate(new Date()), filter: this.filter,
      });
      if (wire?.nextKept) onNextKept?.();
      return wire && foldCompletion(wire, wire.nextLine, source);
    };
  }

  /** Saves a change. `quiet` leaves the message to the caller. */
  update(task: VaultTask, change: TaskChange, quiet = true): Promise<EditOutcome> {
    return this.run(quiet ? null : t("tasks.saved", "Task saved."), () => this.change(task, change));
  }

  setStatus(task: VaultTask, status: string): Promise<EditOutcome> {
    const { kind, label } = statusInfo(status);
    const said = kind === "done" ? task.repeat ? t("tasks.doneRepeats", "Done. The next one is ready.") : t("tasks.saidDone", "Task done.")
      : kind === "cancelled" ? t("tasks.saidCancelled", "Task cancelled.")
        : kind === "open" ? t("tasks.saidReopened", "Task reopened.") : t("tasks.saidStatus", "Status: {status}.", { status: label });
    return this.run(said, () => this.change(task, { status }));
  }

  /**
   * Writes one status mark into an ordinary checkbox of a note that is shown here but not open:
   * at the version it was read at, or not at all.
   */
  setMark(path: string, revision: string, offset: number, from: string, to: string): Promise<EditOutcome> {
    if (from === to) return Promise.resolve("unchanged");
    const said = t("tasks.saidStatus", "Status: {status}.", { status: statusInfo(statusOf(to)).label });
    const at = { startByte: offset, endByte: offset + 1 };
    return this.run(said, async () => {
      const { host } = this;
      const changed = (note: string) => this.writer.changed(note);
      const saved = await host.editNote({ path, revision, patches: [{ ...at, replacement: to }] });
      changed(path);
      return { outcome: "saved", undo: () => undoEdit(host, path, saved.revision, [{ ...at, replacement: from }], changed) };
    });
  }

  /** To tomorrow. */
  postpone(task: VaultTask): Promise<EditOutcome> {
    return this.run(t("tasks.saidPostponed", "Moved to tomorrow."), () => this.writer.write(task,
      this.planChange({ fields: { due: addDays(localDate(new Date()), 1) } })));
  }

  /** Back to an ordinary checkbox; its fields stay in the line's words. */
  makePlain(task: VaultTask): Promise<EditOutcome> {
    return this.run(t("tasks.saidPlain", "It is an ordinary checkbox now."), () => this.writer.write(task, async (source, found) => {
      const patch = await this.host.planTaskEdit!(source, found, { kind: "make_plain", filter: this.filter });
      return patch && [patch];
    }));
  }

  duplicate(task: VaultTask): Promise<EditOutcome> {
    return this.run(t("tasks.saidDuplicated", "Task duplicated."), () => this.writer.write(task, async (source, found) => {
      const { title, tags } = taskWords(found);
      const line = await this.host.newTaskLine!(title, { tags, fields: copiedFields(found) }, this.filter, localDate(new Date()));
      const start = LINE_START.exec(lineOf(source, found))?.[0] ?? "- ";
      const eol = source.includes("\r\n") ? "\r\n" : "\n";
      const end = taskEnd(found);
      const under = decoder.decode(encoder.encode(source).subarray(found.end_byte, end));
      return [{ startByte: end, endByte: end, replacement: `${eol}${start}${line.replace(LINE_START, "")}${under}` }];
    }));
  }

  /** Takes a task and its text out of its note, or moves an object to the Trash. */
  remove(task: VaultTask): Promise<EditOutcome> {
    if (!task.object) {
      return this.run(t("tasks.saidDeleted", "Task deleted."), () => this.writer.write(task, async (source, found) =>
        [removeLine(source, found.start_byte, taskEnd(found))]));
    }
    return this.run(t("tasks.saidTrashed", "The task is in the Trash."), async () => {
      const { trashPath } = await this.host.deleteNote!({ path: task.path, expectedRevision: task.revision });
      this.writer.changed(task.path);
      const { restoreFromTrash } = this.host;
      return { outcome: "saved", undo: trashPath && restoreFromTrash ? async () => {
        await restoreFromTrash.call(this.host, trashPath);
        this.writer.changed(task.path);
        return true;
      } : undefined };
    });
  }

  /** A task line becomes an object with a page of its own, its text the page's, and a link stays in the line's place. */
  async convert(task: VaultTask): Promise<string | null> {
    let path: string | null = null;
    const key = JSON.stringify([task.path, task.revision, task.start_byte]);
    await this.run(t("tasks.saidConverted", "The task has a page of its own now, in {folder}.", { folder: "Tasks" }), async () => {
      let attempt = this.unanswered.get(key);
      let made: ConvertedTask;
      for (let tries = 1; ; tries += 1) {
        if (!attempt) {
          const found = await this.writer.settle(task);
          if (!found) return { outcome: "conflict" };
          const { source } = await this.host.readNote(found.path);
          attempt = { id: newId(), task: found, line: lineOf(source, found, taskEnd(found)) };
          this.unanswered.set(key, attempt);
        }
        try {
          made = await this.host.convertTask!(attempt.task, attempt.id);
          break;
        } catch (error) {
          // Anything else may have been written, so a retry asks about the same attempt.
          if (!isConflict(error)) throw error;
          // Refused for certain: somebody types on in the note, which was saved
          // meanwhile. The next try starts anew, from the task as it is now.
          this.unanswered.delete(key);
          if (tries === CONVERT_TRIES) return { outcome: "conflict" };
          attempt = undefined;
        }
      }
      const { line } = attempt;
      this.unanswered.delete(key);
      path = made.path;
      this.writer.changed(made.note);
      return { outcome: "saved", undo: async () => {
        // The object first: if it was edited since, its words would be lost.
        if ((await this.host.readNote(made.path)).revision !== made.revision) return false;
        const back: Patch = { startByte: made.start_byte, endByte: made.end_byte, replacement: line };
        const settled = await this.host.readNote(made.note);
        if (settled.revision !== made.note_revision) return false;
        if (!await undoEdit(this.host, made.note, made.note_revision, [back], (changed) => this.writer.changed(changed))) return false;
        await this.host.deleteNote!({ path: made.path, expectedRevision: made.revision });
        this.writer.changed(made.path);
        return true;
      } };
    });
    return path;
  }

  /** The task as its note has it now, after another save moved or changed it. */
  async refresh(task: VaultTask, text = task.text): Promise<VaultTask | null> {
    const note = await this.host.readNote(task.path);
    const found = (await this.host.noteTasks!(note.source, note.path, this.filter)).map((next) => ({ ...next, revision: note.revision }));
    if (task.object) return found.find((next) => next.object) ?? null;
    const near = findTask(found, { ...task, text });
    return near && (near.line === task.line || found.filter((next) => next.text === text).length === 1) ? near : null;
  }

  /** Gives a task the id others wait for it by. */
  private withId(other: VaultTask, taken: VaultTask[]): string {
    return other.id ?? newTaskId(taken.map(({ id }) => id));
  }

  /** `task` waits for `other`, which gets an id when it has none. */
  waitFor(task: VaultTask, other: VaultTask, all: VaultTask[]): Promise<EditOutcome> {
    const id = this.withId(other, all);
    const own: TaskChange = { fields: { dependsOn: [...(task.depends_on ?? []), id].join(",") } };
    const name: TaskChange = { fields: { id } };
    return this.run(null, async () => {
      if (other.id) return this.writer.write(task, this.planChange(own));
      if (other.path !== task.path) {
        const named = await this.writer.write(other, this.planChange(name));
        return named.outcome === "conflict" ? named : this.writer.write(task, this.planChange(own));
      }
      // Both lines are in one note: one write, so neither is planned against the other's old text.
      return this.writer.write(task, async (source, found) => {
        if (found.revision !== other.revision) {
          const settled = sameTask(await this.host.noteTasks!(source, other.path, this.filter), other);
          if (!settled) throw { kind: "conflict" };
          other = { ...settled, revision: found.revision };
        }
        const patches = [...await this.planChange(own)(source, found) ?? [], ...await this.planChange(name)(source, other) ?? []];
        return patches.sort((a, b) => a.startByte - b.startByte);
      });
    });
  }

  /** The id of a task a new one will wait for, written to it when it has none. */
  async idOf(other: VaultTask, all: VaultTask[]): Promise<string | null> {
    const id = this.withId(other, all);
    return other.id || await this.update(other, { fields: { id } }) === "saved" ? id : null;
  }

  /**
   * A save of the edit window. An object's name is its file's name, so a new
   * one renames the note, which also updates the links to it.
   */
  async save(task: VaultTask, change: TaskChange): Promise<EditOutcome> {
    const { text, ...rest } = change;
    if (!task.object || text === undefined) return this.update(task, change);
    if (!this.host.renameNote) throw new Error(t("tasks.cannotRename", "This app cannot rename notes."));
    let current = task;
    if (Object.keys(rest).length > 0) {
      const outcome = await this.update(task, rest);
      if (outcome === "conflict") return outcome;
      current = { ...task, revision: (await this.host.readNote(task.path)).revision };
    }
    const renamed = await this.host.renameNote({ path: current.path, newTitle: text });
    this.writer.moved?.(current.path, renamed.path);
    this.writer.changed(renamed.path);
    return "saved";
  }
}

/** What a copy keeps: a new task is not done, and it is nobody's reason to wait. */
export function copiedFields(task: VaultTask): TaskFields {
  return {
    ...(task.due ? { due: task.due } : {}), ...(task.scheduled ? { scheduled: task.scheduled } : {}),
    ...(task.start ? { start: task.start } : {}), ...(task.time ? { time: task.time } : {}), ...(task.priority ? { priority: task.priority } : {}),
    ...(task.repeat ? { repeat: task.repeat } : {}), ...(task.depends_on?.length ? { dependsOn: task.depends_on.join(",") } : {}),
    ...(task.on_completion ? { onCompletion: task.on_completion } : {}),
  };
}

export function messageOf(error: unknown): string {
  const problem = error as { message?: string } | null;
  return problem?.message || t("tasks.failed", "The task could not be changed.");
}

/** What making a task as an object says. */
export const addedAs = (path: string): string => t("tasks.saidObject", "Made the task “{name}”.", { name: noteName(path) });

/** "Added to …", for a new task's message. */
export function addedTo(path: string, daily: boolean): string {
  return daily ? t("tasks.addedDaily", "Added to today’s note.") : t("tasks.addedNote", "Added to {note}.", { note: noteName(path) });
}
