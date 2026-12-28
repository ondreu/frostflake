// The project a task belongs to: the note it stands in when that is a
// Project, otherwise what the `project` property of its note links to.
import { resolvePath, str } from "./ai-change.ts";
import type { Json, NoteHost, VaultTask } from "./host.ts";

type Said = { revision: string; type: string; project: string };
const known = new WeakMap<object, Map<string, Said>>();
/** Notes remembered per vault; a task list asks for the same ones again and again. */
const MOST_KNOWN = 20_000;
/** Files read at a time. */
export const TOGETHER = 32;

export async function inTurns<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let at = 0; at < items.length; at += TOGETHER) out.push(...await Promise.all(items.slice(at, at + TOGETHER).map(work)));
  return out;
}

/** The type whose notes are projects: what the `project` property of a task points at. */
export async function projectType(host: NoteHost): Promise<string> {
  const types = (await host.objectTypes?.().catch(() => null))?.types ?? [];
  const task = types.find((type) => type.name.toLowerCase() === "task");
  return (task?.properties.find((property) => property.key === "project")?.target ?? "Project").toLowerCase();
}

const first = (value: Json | undefined) => str(Array.isArray(value) ? value[0] : value).trim();

async function saidBy(host: NoteHost, path: string, revision: string): Promise<Said> {
  let notes = known.get(host);
  if (!notes) known.set(host, notes = new Map());
  const kept = notes.get(path);
  if (kept && kept.revision === revision) return kept;
  const note = await host.readNote(path).catch(() => null);
  const properties = note && /^\uFEFF?---/.test(note.source) ? new Map((await host.properties(note.source)).properties ?? []) : new Map<string, Json>();
  const said = { revision: note?.revision ?? "", type: first(properties.get("type")).toLowerCase(), project: first(properties.get("project")) };
  if (notes.size >= MOST_KNOWN) notes.clear();
  if (note) notes.set(path, said);
  return said;
}

/** The path of each task's project, or null for a task of none. */
export async function projectsOf(host: NoteHost, tasks: readonly VaultTask[]): Promise<(string | null)[]> {
  const revisions = new Map(tasks.map((task) => [task.path, task.revision]));
  const type = await projectType(host);
  const said = new Map(await inTurns([...revisions], async ([path, revision]) => [path, await saidBy(host, path, revision)] as const));
  const names = [...new Set([...said.values()].filter((note) => note.type !== type && note.project).map((note) => note.project))];
  const paths = new Map(await inTurns(names, async (name) => [name, await resolvePath(host, name).catch(() => null)] as const));
  return tasks.map((task) => {
    const note = said.get(task.path)!;
    return note.type === type ? task.path : note.project ? paths.get(note.project) ?? null : null;
  });
}

/** Whether a note is a project. */
export async function isProject(host: NoteHost, source: string): Promise<boolean> {
  return first(new Map((await host.properties(source)).properties ?? []).get("type")).toLowerCase() === await projectType(host);
}
