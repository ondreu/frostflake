// Dealing with one capture: finishing it the way the settings say, or making
// a task, a note or an object of it. Each returns its Undo, and each step that
// fails takes back the ones before it. No React: node --test covers it.

import type { DailySettings, InboxDone, Json, NewTaskDetails, NoteHost, Snapshot, VaultRules } from "./host";
import { companionOwner } from "./companion.ts";
import { fileStem } from "./note-names.ts";
import { numbered } from "./vault-paths.ts";
import { appendCaptureBody, captureBody, finishedPath, hasCaptureName, inboxTitle, moveTarget, numberedTitle, shownTitle, titleFileName, type ProcessingMode } from "./inbox-model.ts";
import { applyPatches } from "./history.ts";
import { appendText } from "./object-shell-model.ts";
import { restorePatch } from "./text-patch.ts";

export type Undo = () => Promise<void>;
/** Something made of a capture: where it is, and how to take it back. A `note` made of it is what links to the capture mean from then on; it is at `revision`. `back` is where a file from the Trash is again after its Undo. */
export type Made = { path: string; undo: Undo; note?: boolean; revision?: string; back?: string };

const failed = (code: string, message: string) => ({ kind: "failed", code, message });

/** What the check does: the vault's own setting, else this device's from before there was one. */
export function inboxDone(rules: VaultRules | null, device: { inboxProcessing: ProcessingMode; inboxFolder: string }, objects: boolean): InboxDone {
  if (rules?.inbox?.done) return rules.inbox.done;
  const flag = { property: "processed", value: "true" };
  if (objects || device.inboxProcessing === "flag") return { to: "stay", set: flag };
  if (device.inboxProcessing === "replace") return { to: "stay", set: { property: "inbox", value: "processed" } };
  const folder = device.inboxFolder.trim() || "Inbox/Processed";
  return device.inboxProcessing === "archive" ? { to: "folder", folder, set: flag } : { to: "folder", folder };
}

/** The value as the core writes it: true, false and plain numbers are not text. */
export function typedValue(text: string): Json {
  const value = text.trim();
  if (value === "true" || value === "false") return value === "true";
  return value !== "" && String(Number(value)) === value && Number.isFinite(Number(value)) ? Number(value) : value;
}

/** Puts a note's earlier text back, only if it is still as our own write left it. */
export async function restore(host: NoteHost, written: Snapshot, earlier: string): Promise<Snapshot> {
  if (written.source === earlier) return written;
  return host.editNote({ path: written.path, revision: written.revision, patches: [restorePatch(written.source, earlier)] });
}

/** Puts a note's exact earlier bytes back. Twice at most: a kept date may follow the first write. */
async function exactly(host: NoteHost, path: string, earlier: string): Promise<void> {
  let now = await host.readNote(path);
  for (let turn = 0; turn < 2 && now.source !== earlier; turn += 1) now = await restore(host, now, earlier);
}

type Edits = Map<string, { startByte: number; endByte: number; replacement: string }[]>;

/** The edits that lead the links to `from` to `to`, by the file they are in; not those in the two themselves. */
async function planLinks(host: NoteHost, from: string, to: string): Promise<Edits> {
  const edits: Edits = new Map();
  const plan = await host.planLinks?.(from, to);
  // Also one in properties that cannot be written: left as it is, it would lead to the Trash.
  const problem = [...plan?.problems ?? [], ...plan?.unwritten ?? []].find(({ path }) => path !== from && path !== to);
  if (problem) throw failed("link_problems", `A link in ${companionOwner(problem.path) ?? (problem.path || "a note")} could not follow. Change that link first.`);
  for (const { path, start_byte, end_byte, inserted } of plan?.edits ?? []) {
    if (path === from || path === to) continue;
    edits.set(path, [...edits.get(path) ?? [], { startByte: start_byte, endByte: end_byte, replacement: inserted }]);
  }
  return edits;
}

/** The text without the date the app keeps itself, which it may set with any write. */
const undated = (source: string) => source.replace(/^updated:.*$/m, "");

/** Moves the capture, links included. Taking it back gives it and every note that links to it the bytes they had. */
async function move(host: NoteHost, note: Snapshot, target: string, folder: string | null): Promise<Made> {
  if (!host.moveNote) throw failed("move_unavailable", "This app cannot move notes.");
  const { path } = note;
  const links = await planLinks(host, path, target);
  const before = await Promise.all([...links.keys()].map((one) => host.readNote(one)));
  // The core makes the folder when it is missing.
  const byCore = folder !== null && host.processInboxNote && (hasCaptureName(path) || target === moveTarget(path, folder));
  const moved = byCore ? await host.processInboxNote!(path, note.revision, "move", folder) : await host.moveNote(path, note.revision, target);
  const revisionOf = async (one: string) => (await host.readNote(one).catch(() => null))?.revision;
  // Only a note that nothing but the move wrote in can get its earlier text back.
  const after = await Promise.all(before.map(async ({ path: one, source }) => {
    try {
      const now = await host.readNote(one);
      return undated(now.source) === undated(applyPatches(source, links.get(one)!)) ? now.revision : null;
    } catch { return null; }
  }));
  return { path: moved.path, undo: async () => {
    const same = await Promise.all(before.map(async (one, index) => after[index] !== null && after[index] === await revisionOf(one.path)));
    await host.moveNote!(moved.path, moved.revision, path);
    await exactly(host, path, note.source);
    // One somebody wrote in since keeps that; the move back has set its links right.
    for (const [index, one] of before.entries()) if (same[index]) await exactly(host, one.path, one.source);
  } };
}

type Written = { before: Snapshot; after: Snapshot };

/**
 * Leads the links to `from` to the note at `to`; both are there. A file still
 * as an earlier turn (`own`) left it gets back the bytes it had before.
 */
async function relink(host: NoteHost, from: string, to: string, own: readonly Written[] = []): Promise<Written[]> {
  const written: Written[] = [];
  // Twice more at most: somebody may write in one of the files meanwhile.
  for (let turn = 0; ; turn += 1) {
    try {
      for (const [path, patches] of await planLinks(host, from, to)) {
        const before = await host.readNote(path);
        const mine = own.find(({ after }) => after.path === path && after.revision === before.revision);
        if (mine) await exactly(host, path, mine.before.source);
        else written.push({ before, after: await host.editNote({ path, revision: before.revision, patches }) });
      }
      return written;
    } catch (error) {
      if (turn === 2 || (error as { kind?: string } | null)?.kind !== "conflict") throw error;
    }
  }
}

/** `folder/Name.md`, or `folder/Name 2.md` when that is taken. */
export function freePath(path: string, folder: string, taken: readonly string[]): string {
  const first = moveTarget(path, folder);
  const names = new Set(taken.filter((other) => other !== path).map((other) => other.normalize("NFC").toLowerCase()));
  for (let number = 1; ; number += 1) {
    const next = number === 1 ? first : first.replace(/(\.excalidraw)?\.md$/i, (end) => ` ${number}${end}`);
    if (!names.has(next.normalize("NFC").toLowerCase())) return next;
  }
}

/**
 * Finishes the capture at `path`: a property first, then where it goes. While
 * it still has the name it was saved under, it gets its title as its name.
 */
export async function finishCapture(host: NoteHost, path: string, done: InboxDone, read?: Snapshot): Promise<Made> {
  const before = read ?? await host.readNote(path);
  const patch = done.set ? await host.planPropertyEdit(before.source, { set: { [done.set.property]: typedValue(done.set.value) } }) : null;
  const written = patch ? await host.editNote({ path, revision: before.revision, patches: [patch] }) : before;
  const unmark = async () => { await restore(host, written, before.source); };
  try {
    if (done.to === "trash") {
      if (!host.deleteNote || !host.restoreFromTrash) throw failed("no_trash", "This app cannot move notes to the Trash.");
      const { trashPath } = await host.deleteNote({ path, expectedRevision: written.revision });
      const gone: Made = { path, undo: async () => {
        if (!trashPath) throw failed("not_found", "The capture is no longer in the Trash.");
        const back = await host.restoreFromTrash!(trashPath);
        await restore(host, { ...written, path: back.path }, before.source);
        gone.back = back.path;
      } };
      return gone;
    }
    const folder = done.to === "folder" ? done.folder ?? "" : null;
    const named = hasCaptureName(path);
    // A host that cannot move notes can still mark one where it is.
    if (folder !== null || named && host.moveNote) {
      const title = named ? shownTitle(path, (await host.properties(before.source)).properties ?? []) : "";
      const paths = await numbered(host, titleFileName(title) ?? fileStem(path));
      const target = named ? finishedPath(path, title, folder, paths)
        : freePath(path, folder!, paths);
      if (target !== path) {
        const moved = await move(host, written, target, folder);
        return { path: moved.path, undo: async () => { await moved.undo(); await exactly(host, path, before.source); } };
      }
    }
  } catch (error) {
    // It went nowhere, so it is not marked as dealt with either.
    if (patch) await unmark().catch(() => undefined);
    throw error;
  }
  return { path, undo: unmark };
}

/**
 * Makes something of a capture whose text was `seen`, then moves the capture
 * to the Trash. Without the second, there is no first: what was written into
 * the capture meanwhile must not go to the Trash unseen. Links to a capture
 * that became a note lead to that note.
 */
export async function convertCapture(host: NoteHost, path: string, seen: string, make: () => Promise<Made>): Promise<Made> {
  const read = await host.readNote(path);
  if (read.source !== seen) throw failed("capture_changed", "This capture was changed in the meantime. Close this window and open it again.");
  const made = await make();
  let relinked: Written[] = [];
  let gone: Made;
  try {
    if (made.note) relinked = await relink(host, path, made.path);
    gone = await finishCapture(host, path, { to: "trash" }, read);
  } catch (error) {
    if (made.note) await relink(host, made.path, path, relinked).catch(() => undefined);
    await made.undo().catch(() => undefined);
    throw error;
  }
  return { path: made.path, undo: async () => {
    if (!made.note) {
      // First what was made: when somebody changed it since, nothing is taken back.
      await made.undo();
      await gone.undo();
      return;
    }
    // The same is asked first here. The note goes last: until every link leads
    // back to the capture, it is there, so none is left leading to the Trash.
    const { revision } = await host.readNote(made.path);
    if (made.revision && revision !== made.revision) throw { kind: "conflict", current_revision: revision };
    await planLinks(host, made.path, path);
    await gone.undo();
    await relink(host, made.path, gone.back ?? path, relinked);
    await made.undo();
  } };
}

const flat = (text: string) => text.replace(/^#+\s*/, "").split(/\s+/).filter(Boolean).join(" ");

/** The capture's lines from the first to the last with words, and whether the first is its title. */
function captureLines(source: string, title: string): { lines: string[]; titled: boolean } {
  const lines = captureBody(source).split(/\r\n|\n/);
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return { lines, titled: lines.length > 0 && flat(lines[0]) === flat(title) };
}

/** The capture's text without a first line that only repeats its title. */
export function captureRest(source: string, title: string): string {
  const { lines, titled } = captureLines(source, title);
  if (titled) lines.shift();
  while (lines.length && !lines[0].trim()) lines.shift();
  return lines.join("\n");
}

/**
 * All of the capture's text under an object called `chosen`. Its first line is
 * left out only when that is the name: what a shorter or another name leaves
 * unsaid stays in the text.
 */
export function captureText(source: string, title: string, chosen: string): string {
  const rest = captureRest(source, title);
  if (flat(chosen) === flat(title) || !flat(title)) return rest;
  // A long first line gives a title that is only its start: the text says it already.
  const { titled } = captureLines(source, title);
  if (!titled && flat(rest).startsWith(flat(title).replace(/(?:…|\.\.\.)$/, "").trimEnd())) return rest;
  return rest ? `${title}\n\n${rest}` : title;
}

/** The capture's tags, without the one that puts it in the Inbox. */
export function captureTags(properties: readonly [string, Json][], rules: VaultRules | null): string[] {
  const own = new Set((rules?.inbox?.rule?.conditions ?? []).flatMap((one) => ("tag" in one ? [one.tag.replace(/^#/, "").toLowerCase()] : [])));
  const value = properties.find(([key]) => /^tags?$/i.test(key))?.[1];
  const found = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[\s,]+/) : [];
  const tags = found.filter((tag): tag is string => typeof tag === "string").map((tag) => tag.trim().replace(/^#/, ""));
  return [...new Set(tags)].filter((tag) => tag && !own.has(tag.toLowerCase()));
}

const removed = (host: NoteHost, path: string, revision: string): Undo => async () => {
  if (!host.deleteNote) throw failed("no_trash", "This app cannot move notes to the Trash.");
  await host.deleteNote({ path, expectedRevision: revision });
};

/** Makes the task: a note of its own, or a line in a note (today's without a target) with `under` indented below it. */
export async function makeTask(host: NoteHost, { own, text, details, target, daily, today }: {
  own: boolean; text: string; details: NewTaskDetails; target?: string; daily: DailySettings; today: string;
}): Promise<Made> {
  if (own) {
    const receipt = await host.addTaskNote!(text, details);
    const revision = receipt.revision ?? (await host.readNote(receipt.path)).revision;
    return { path: receipt.path, undo: removed(host, receipt.path, revision) };
  }
  const path = target ?? (await host.dailyNote!(today, daily)).path;
  const before = await host.readNote(path);
  const receipt = await host.addTask!(text, path, daily, details);
  return { path: receipt.path, undo: async () => {
    const now = await host.readNote(receipt.path);
    if (now.revision !== receipt.revision) throw { kind: "conflict", current_revision: now.revision };
    await restore(host, now, before.source);
  } };
}

const end = (source: string) => new TextEncoder().encode(source).length;

/**
 * Makes a note called `title` with `create`, numbered while that name is taken.
 * A title no file can be named by leaves the capture's own name. `set` is the
 * title as it was typed, when the file cannot say it.
 */
export async function createTitled(capture: string, title: string, create: (title: string) => Promise<{ path: string }>): Promise<{ path: string; set: Record<string, Json> }> {
  const name = titleFileName(title) === null ? inboxTitle(capture) : title;
  for (let number = 1; ; number += 1) {
    try {
      const { path } = await create(numberedTitle(name, number));
      return { path, set: inboxTitle(path) === title ? {} : { title } };
    } catch (error) {
      const { code = "" } = (error ?? {}) as { code?: string };
      if (number >= 500 || !["exists", "case_collision"].includes(code)) throw error;
    }
  }
}

/** Fills a note or an object that was just made: properties, the capture's tags, and its text at the end. */
export async function fillNote(host: NoteHost, path: string, { body, set, tags }: {
  body: string; set?: Record<string, Json>; tags: string[];
}): Promise<Made> {
  let note = await host.readNote(path);
  const made = note.revision;
  try {
    const has = (await host.properties(note.source)).properties ?? [];
    const all = [...new Set([...captureTags(has, null), ...tags])];
    const values = { ...set, ...(tags.length ? { tags: all } : {}) };
    const patch = Object.keys(values).length ? await host.planPropertyEdit(note.source, { set: values }) : null;
    if (patch) note = await host.editNote({ path, revision: note.revision, patches: [patch] });
    if (body) {
      const eol = note.source.includes("\r\n") ? "\r\n" : "\n";
      const lead = !note.source || /\n\r?\n$/.test(note.source) ? "" : note.source.endsWith("\n") ? eol : `${eol}${eol}`;
      const at = end(note.source);
      note = await host.editNote({ path, revision: note.revision,
        patches: [{ startByte: at, endByte: at, replacement: `${lead}${body.split("\n").join(eol)}${eol}` }] });
    }
  } catch (error) {
    // Half a note is not kept: the capture still has everything.
    const revision = note.revision ?? made;
    await removed(host, path, revision)().catch(() => undefined);
    throw error;
  }
  return { path, undo: removed(host, path, note.revision), note: true, revision: note.revision };
}

/** Adds the text of a capture (its whole `source`) at the end of a note; an object notebook puts it under the day. */
export async function appendCapture(host: NoteHost, source: string, target: string, dated: Date | null): Promise<Made> {
  const note = await host.readNote(target);
  const at = end(note.source);
  const replacement = dated ? appendText(note.source, captureBody(source), dated) : appendCaptureBody(note.source, source);
  const written = await host.editNote({ path: target, revision: note.revision, patches: [{ startByte: at, endByte: at, replacement }] });
  return { path: target, undo: async () => { await restore(host, written, note.source); } };
}
