// Skills: instructions the user keeps in the vault and runs again. One
// Markdown file each; the file name is the skill's name. A few come ready made:
// they live in the app until the user edits one, which writes its file.
import { SKILLS_FOLDER, isSkillName } from "./ai-files.ts";
import type { NoteHost } from "./host.ts";
import { t } from "./i18n.ts";

export type Skill = { name: string; description: string; instruction: string; path: string; revision: string; text: string;
  /** Ready made: "app" as it came, "edited" once the user's own file stands in for it. */
  ready?: "app" | "edited";
  /** What to ask for when it is run without it. */
  asks?: string };

const ON = "Work on the text I selected or the note that goes along with this message. If neither is here, ask me which note.";
const READY: { name: string; description: string; instruction: string; asks?: string }[] = [
  { name: "shorten", description: t("skills.ready.shorten", "About half as long, with every fact kept"),
    instruction: `${ON}\nMake it about half as long. Keep every fact, name, number, date and link, my voice, and the formatting. Cut repetition and filler. Propose the change in the note. If the text came without a note, answer with the short version.` },
  { name: "translate", description: t("skills.ready.translate", "Into the language you name: /translate Czech"), asks: t("skills.ready.which", "Which language?"),
    instruction: `Translate into the language I name below. If I name none, ask me which one and do nothing else yet.\n${ON}\nKeep the meaning, tone, Markdown, links and code as they are; do not translate names of notes inside [[links]]. Answer with the translation and leave the note as it is, unless I ask you to put it there.` },
  { name: "meeting notes", description: t("skills.ready.meeting", "A summary, decisions and tasks from rough notes"),
    instruction: `${ON}\nTurn my rough notes from a meeting into clear ones: a summary of two or three sentences, then the headings Decisions, Tasks and Open questions. Write each task as "- [ ] who: what", with a date only where I gave one. Use only what my notes say and leave out a heading with nothing under it. Propose it as a change to the note, and keep my rough notes below under the heading Rough notes.` },
  { name: "summarize", description: t("skills.ready.summarize", "The main points in a few lines"),
    instruction: `${ON}\nSay what it is about in one sentence, then give the main points in up to five short bullets. Use only what the text says. Answer here and change nothing.` },
  { name: "sources", description: t("skills.ready.sources", "Which claims have a source, and which need one"),
    instruction: `${ON}\nList the claims a reader could doubt: numbers, dates, quotes, findings. For each say whether the text names a source, and which. For those without one, look in my notes, and on the web if you can search it, and give a link that you have opened. Say plainly where you found none; never make up a source. Answer here and change nothing unless I ask.` },
];
const readyNamed = (name: string) => READY.find((item) => item.name === name.toLowerCase());

/** The user's skills and the ready-made ones. A file with a ready-made skill's name stands in for it. */
export function withReady(skills: readonly Skill[]): Skill[] {
  const own = new Set(skills.map((skill) => skill.name.toLowerCase()));
  return [
    ...READY.filter((item) => !own.has(item.name)).map((item) => ({ ...item, path: `${SKILLS_FOLDER}/${item.name}.md`, revision: "", text: "", ready: "app" as const })),
    ...skills.map((skill) => { const ready = readyNamed(skill.name); return ready ? { ...skill, ready: "edited" as const, ...(ready.asks ? { asks: ready.asks } : {}) } : skill; }),
  ].sort((a, b) => a.name.localeCompare(b.name));
}

/** `/translate Czech`: the skill with the longest name the text starts with, and what follows it. */
export function slashSkill<T extends Pick<Skill, "name">>(text: string, skills: readonly T[]): { skill: T; rest: string } | null {
  const said = /^\s*\/([\s\S]+)$/.exec(text)?.[1];
  if (!said) return null;
  const low = said.toLowerCase();
  const skill = skills.filter(({ name }) => low.startsWith(name.toLowerCase()) && (said.length === name.length || /\s/.test(said[name.length])))
    .sort((a, b) => b.name.length - a.name.length)[0];
  return skill ? { skill, rest: said.slice(skill.name.length).trim() } : null;
}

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
  // A ready-made skill has no file yet: its first edit makes one.
  if (previous?.ready === "app") previous = undefined;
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
