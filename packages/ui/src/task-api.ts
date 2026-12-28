import type { NewTaskDetails, NoteHost, Patch, TaskFields, TaskPatchWire, TaskPlace, TasksQueryResult, VaultTask, VaultTaskSettings } from "./host";

// The core answers every question about tasks through one door: a request in
// JSON about a note's text (pkm_retrieval::task_api). The browser asks its
// lazy module, the desktop app its Rust side; what the answers mean is here,
// once.

/** Asks the core about `source`; rejects with `{kind: "failed", code, message}`. */
export type TaskCall = (source: string, request: Record<string, unknown>) => Promise<unknown>;

type WirePatch = { start_byte: number; end_byte: number; replacement: string; next_line?: string | null; next_kept?: boolean };

/** The refusal of a task request, from the core's `{code, message}`. */
export function taskFailure(answer: unknown): { kind: "failed"; code: string; message: string } {
  const problem = (answer ?? {}) as { code?: string; message?: string | null };
  const code = problem.code ?? "invalid_request";
  return { kind: "failed", code, message: problem.message ?? WORDS[code] ?? "The task could not be changed." };
}

const WORDS: Record<string, string> = {
  invalid_task: "This task changed. Look at it again and retry.",
  invalid_date: "That is not a date.",
  invalid_repeat: "That repeat rule is not one the app can read. Try “every week”.",
  object_title: "This task is a note; rename the note instead.",
  object_detail: "This task is a note; its description is the note's own text.",
  spans_lines: "A link, code or a comment starts on this line and ends on another. Change this task in Source view.",
  task_not_a_list_line: "This task stands in a quote, a table or another block, so it cannot be moved on its own. Move the block instead.",
  heading_not_found: "The note has no such heading.",
  task_already_there: "The task is already there.",
  task_place_unfit: "At that place the task would become part of something else, such as code that was never closed. Choose a heading, or repair the end of that note.",
  invalid_task_settings: "The task settings file cannot be read.",
};

export function taskPatch(answer: unknown): TaskPatchWire | null {
  const wire = answer as WirePatch | null;
  return wire && {
    startByte: wire.start_byte, endByte: wire.end_byte, replacement: wire.replacement,
    // Left out when there is none: a write takes the three fields and nothing more.
    ...(wire.next_line ? { nextLine: wire.next_line } : {}),
    ...(wire.next_kept ? { nextKept: true } : {}),
  };
}

/** The host methods that only ask the core; both apps spread them into their host. */
export function taskMethods(call: TaskCall): Required<Pick<NoteHost,
  "noteTasks" | "planTaskEdit" | "planTaskCompletion" | "quickTask" | "taskDate" | "newTaskLine" | "planMoveDone" | "planMoveTask">> {
  const edit = async (source: string, task: TaskPlace, request: unknown) => taskPatch(await call(source, {
    op: "edit",
    request: { start_byte: task.start_byte, end_byte: task.end_byte, object: !!task.object, edit: request },
  }));
  return {
    noteTasks: async (source, path, filter) =>
      await call(source, { op: "list", path, filter: filter || null }) as Omit<VaultTask, "revision">[],
    planTaskEdit: edit,
    planTaskCompletion: (source, task, done, today) =>
      edit(source, task, { kind: "update", status: done ? "done" : "open", today }),
    newTaskLine: async (text, details, filter, today) =>
      (await planNewTask(call, "", text, details, filter, today)).replacement.trimEnd(),
    quickTask: async (text, today) => await call("", { op: "quick", text, today }) as Awaited<ReturnType<Required<NoteHost>["quickTask"]>>,
    taskDate: async (text, today) => (await call("", { op: "date", text, today }) as { date: string | null }).date,
    planMoveTask: async (source, startByte, target, heading) => {
      const { removal, insert, moved } = await call(source, { op: "move", start_byte: startByte, target, heading: heading || null }) as
        { removal: WirePatch; insert: WirePatch; moved: number };
      const patch = ({ start_byte, end_byte, replacement }: WirePatch) => ({ startByte: start_byte, endByte: end_byte, replacement });
      return { removal: patch(removal), insert: patch(insert), moved };
    },
    planMoveDone: async (source, filter, archive) => {
      const answer = await call(source, { op: "move_done", filter: filter || null, archive }) as
        { removals: WirePatch[]; append: WirePatch; moved: number; kept: number };
      const patch = ({ start_byte, end_byte, replacement }: WirePatch) => ({ startByte: start_byte, endByte: end_byte, replacement });
      return { removals: answer.removals.map(patch), append: patch(answer.append), moved: answer.moved, kept: answer.kept };
    },
  };
}

/** The settings in the settings file's text (empty when there is no file). */
export async function readTaskSettings(call: TaskCall, config: string): Promise<VaultTaskSettings> {
  return await call(config, { op: "settings" }) as VaultTaskSettings;
}

/** The patch that puts a new task at the end of a note. */
export async function planNewTask(call: TaskCall, source: string, text: string, details: NewTaskDetails | undefined,
  filter: string, today: string): Promise<Patch> {
  const plan = taskPatch(await call(source, {
    op: "add", text, fields: (details?.fields ?? {}) as TaskFields, tags: details?.tags ?? [],
    status: details?.status ?? null, under: details?.under ?? "", filter, today,
  }))!;
  return { startByte: plan.startByte, endByte: plan.endByte, replacement: plan.replacement };
}

/** A query result with each task's revision put back. */
export function queryResult(answer: unknown, revisions: Map<string, string>): TasksQueryResult {
  const result = answer as TasksQueryResult;
  const fix = (task: VaultTask): VaultTask => ({ ...task, revision: revisions.get(task.path) ?? "" });
  return { ...result, tasks: result.tasks.map(fix),
    groups: (result.groups ?? []).map((group) => ({ ...group, tasks: group.tasks.map(fix) })) };
}
