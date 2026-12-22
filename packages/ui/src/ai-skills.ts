// Skills: instructions the user keeps in the vault and runs again. One
// Markdown file each; the file name is the skill's name.
import { SKILLS_FOLDER, isSkillName } from "./ai-files.ts";
import type { NoteHost } from "./host.ts";

export type Skill = { name: string; description: string; instruction: string; path: string; revision: string; text: string };

const HEAD = /^---\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n|$)/;
const LINE = /^description:[ \t]*(.*)$/m;

export function parseSkill(path: string, text: string, revision: string): Skill {
  const head = HEAD.exec(text);
  const raw = head && LINE.exec(head[1])?.[1].trim() || "";
  let description = raw;
  if (/^".*"$/.test(raw)) { try { description = JSON.parse(raw); } catch { description = raw.slice(1, -1); } }
  else if (/^'.*'$/.test(raw)) description = raw.slice(1, -1).replaceAll("''", "'");
  return { name: path.slice(SKILLS_FOLDER.length + 1, -3), description, path, revision, text,
    instruction: text.slice(head?.[0].length ?? 0).trim() };
}

/** The file for a skill. Other frontmatter an existing file has stays as it is. */
export function skillText(description: string, instruction: string, previous = ""): string {
  const line = `description: ${JSON.stringify(description.replace(/\s+/g, " ").trim())}`;
  const head = HEAD.exec(previous);
  const kept = !head ? line : LINE.test(head[1]) ? head[1].replace(LINE, () => line) : [line, head[1]].filter(Boolean).join("\n");
  return `---\n${kept}\n---\n\n${instruction.trim()}\n`;
}

const lists = new WeakMap<NoteHost, { skills: Skill[]; loaded: boolean; listeners: Set<() => void> }>();
const NONE: Skill[] = [];
function listOf(host: NoteHost) {
  let list = lists.get(host);
  if (!list) lists.set(host, list = { skills: NONE, loaded: false, listeners: new Set() });
  return list;
}

export const skillsOf = (host: NoteHost): Skill[] => lists.get(host)?.skills ?? NONE;

export async function loadSkills(host: NoteHost): Promise<Skill[]> {
  if (!host.aiFiles) return NONE;
  const paths = await host.aiFiles.list(SKILLS_FOLDER);
  const files = await host.aiFiles.read(paths);
  const list = listOf(host);
  const next = paths.flatMap((path, index) => files[index] ? [parseSkill(path, files[index]!.text, files[index]!.revision)] : [])
    .sort((a, b) => a.name.localeCompare(b.name));
  list.loaded = true;
  if (JSON.stringify(next) !== JSON.stringify(list.skills)) {
    list.skills = next;
    list.listeners.forEach((listener) => listener());
  }
  return list.skills;
}

/** Reads the skills once now, and again whenever they are changed here. */
export function subscribeSkills(host: NoteHost, listener: () => void): () => void {
  const list = listOf(host);
  list.listeners.add(listener);
  void loadSkills(host).catch(() => {});
  return () => list.listeners.delete(listener);
}

/** Saves a new or edited skill. A new name makes a new file and moves the old one to the Trash. */
export async function saveSkill(host: NoteHost, input: { name: string; description: string; instruction: string }, previous?: Skill): Promise<Skill> {
  const files = host.aiFiles;
  if (!files) throw new Error("This vault cannot keep skills.");
  const name = input.name.trim();
  if (!isSkillName(name)) throw new Error("Choose a name without / \\ : * ? \" < > | and without a dot at either end.");
  if (!input.instruction.trim()) throw new Error("Write the instruction first.");
  const path = `${SKILLS_FOLDER}/${name}.md`;
  const same = previous?.path === path;
  const taken = (await files.list(SKILLS_FOLDER)).find((other) => other !== previous?.path && other.toLowerCase() === path.toLowerCase());
  if (taken) throw new Error("Another skill already has this name.");
  const text = skillText(input.description, input.instruction, previous?.text);
  // Only the letters' case changes: on some disks that is the same file, so it cannot be created beside the old one.
  if (previous && !same && previous.path.toLowerCase() === path.toLowerCase()) await files.trash(previous.path, previous.revision);
  const revision = await files.write(path, text, same ? previous!.revision : null);
  if (previous && !same && previous.path.toLowerCase() !== path.toLowerCase()) await files.trash(previous.path, previous.revision);
  await loadSkills(host);
  return parseSkill(path, text, revision);
}

export async function trashSkill(host: NoteHost, skill: Skill): Promise<void> {
  await host.aiFiles!.trash(skill.path, skill.revision);
  await loadSkills(host);
}
