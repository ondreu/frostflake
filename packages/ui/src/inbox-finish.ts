// Dealing with one capture: finishing it the way the settings say, or making
// a task, a note or an object of it. Each returns its Undo, and each step that
// fails takes back the ones before it. No React: node --test covers it.

import type { DailySettings, InboxDone, Json, NewTaskDetails, NoteHost, Snapshot, VaultRules } from "./host";
import { appendCaptureBody, captureBody, moveTarget, type ProcessingMode } from "./inbox-model.ts";
import { appendText } from "./object-shell-model.ts";
import { restorePatch } from "./text-patch.ts";

export type Undo = () => Promise<void>;
/** Something made of a capture: where it is, and how to take it back. */
export type Made = { path: string; undo: Undo };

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

/** `folder/Name.md`, or `folder/Name 2.md` when that is taken. */
export function freePath(path: string, folder: string, taken: readonly string[]): string {
  const first = moveTarget(path, folder);
  const names = new Set(taken.filter((other) => other !== path).map((other) => other.normalize("NFC").toLowerCase()));
  for (let number = 1; ; number += 1) {
    const next = number === 1 ? first : first.replace(/(\.excalidraw)?\.md$/i, (end) => ` ${number}${end}`);
    if (!names.has(next.normalize("NFC").toLowerCase())) return next;
  }
}

/** Finishes the capture at `path`: a property first, then where it goes. */
export async function finishCapture(host: NoteHost, path: string, done: InboxDone, read?: Snapshot): Promise<Made> {
  const before = read ?? await host.readNote(path);
  const patch = done.set ? await host.planPropertyEdit(before.source, { set: { [done.set.property]: typedValue(done.set.value) } }) : null;
  const written = patch ? await host.editNote({ path, revision: before.revision, patches: [patch] }) : before;
  const unmark = async () => { await restore(host, written, before.source); };
  try {
    if (done.to === "trash") {
      if (!host.deleteNote || !host.restoreFromTrash) throw failed("no_trash", "This app cannot move notes to the Trash.");
      const { trashPath } = await host.deleteNote({ path, expectedRevision: written.revision });
      return { path, undo: async () => {
        if (!trashPath) throw failed("not_found", "The capture is no longer in the Trash.");
        const back = await host.restoreFromTrash!(trashPath);
        await restore(host, { ...written, path: back.path }, before.source);
      } };
    }
    if (done.to === "folder") {
      if (!host.moveNote) throw failed("move_unavailable", "This app cannot move notes.");
      const target = freePath(path, done.folder ?? "", await host.listPaths());
      if (target === path) return { path, undo: unmark };
      // The folder is made when it is missing. A numbered name only happens in one that exists.
      const moved = host.processInboxNote && target === moveTarget(path, done.folder ?? "")
        ? await host.processInboxNote(path, written.revision, "move", done.folder)
        : await host.moveNote(path, written.revision, target);
      return { path: target, undo: async () => {
        const back = await host.moveNote!(target, moved.revision, path);
        // Its own links are rewritten by a move, and back again.
        if (back.source !== written.source && patch) throw failed("conflict", "The capture is back in its place, but its text changed, so its property stays as it is.");
        await restore(host, back, before.source);
      } };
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
 * the capture meanwhile must not go to the Trash unseen.
 */
export async function convertCapture(host: NoteHost, path: string, seen: string, make: () => Promise<Made>): Promise<Made> {
  const read = await host.readNote(path);
  if (read.source !== seen) throw failed("capture_changed", "This capture was changed in the meantime. Close this window and open it again.");
  const made = await make();
  let gone: Made;
  try {
    gone = await finishCapture(host, path, { to: "trash" }, read);
  } catch (error) {
    await made.undo().catch(() => undefined);
    throw error;
  }
  // First what was made: when somebody changed it since, nothing is taken back.
  return { path: made.path, undo: async () => { await made.undo(); await gone.undo(); } };
}

/** The capture's text without a first line that only repeats its title. */
export function captureRest(source: string, title: string): string {
  const lines = captureBody(source).split(/\r\n|\n/);
  const first = lines.findIndex((line) => line.trim());
  if (first < 0) return "";
  const same = lines[first].replace(/^#+\s*/, "").split(/\s+/).filter(Boolean).join(" ") === title.split(/\s+/).filter(Boolean).join(" ");
  const rest = lines.slice(same ? first + 1 : first);
  while (rest.length && !rest[0].trim()) rest.shift();
  while (rest.length && !rest[rest.length - 1].trim()) rest.pop();
  return rest.join("\n");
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
  return { path, undo: removed(host, path, note.revision) };
}

/** Adds the text of a capture (its whole `source`) at the end of a note; an object notebook puts it under the day. */
export async function appendCapture(host: NoteHost, source: string, target: string, dated: Date | null): Promise<Made> {
  const note = await host.readNote(target);
  const at = end(note.source);
  const replacement = dated ? appendText(note.source, captureBody(source), dated) : appendCaptureBody(note.source, source);
  const written = await host.editNote({ path: target, revision: note.revision, patches: [{ startByte: at, endByte: at, replacement }] });
  return { path: target, undo: async () => { await restore(host, written, note.source); } };
}
