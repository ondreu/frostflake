// The inbox model: notes marked as captures by frontmatter, grouped by
// source, and the plan for processing one. Pure: the view gathers each
// note's path, properties, and source through the host, and every decision
// here is a function of those alone.
//
// A note is a capture while its `inbox` property names a source other than
// "processed" and it does not carry `processed: true`. Processing follows
// the setting: flag it, replace the source with "processed", or move it to
// a folder. Frontmatter edits stay plans (`PropertyEdit`); the view applies
// them through the host's property patch helper, so every other byte of
// the note is kept. A move plan names the new path only.

import type { Json, PropertyEdit } from "./host";

export type ProcessingMode = "flag" | "replace" | "move";

export type InboxSettings = {
  enabled: boolean;
  processing: ProcessingMode;
  folder: string;
};

/** On, flag processing, into Inbox/Processed: the settings defaults. */
export const DEFAULT_INBOX_SETTINGS: InboxSettings = {
  enabled: true,
  processing: "flag",
  folder: "Inbox/Processed",
};

/** One gathered note: its properties in source order, and its source text when read. */
export type InboxCandidate = { path: string; properties: [string, Json][]; source?: string };

/** A capture as the view shows it. */
export type InboxNote = {
  path: string;
  title: string;
  /** The inbox source: agent, mobile, webclip, or any other value. */
  source: string;
  /** The `created` property as text, or "" when the note has none. */
  created: string;
  /** The first body line, for the row's preview. */
  preview: string;
};

export type InboxGroup = { source: string; notes: InboxNote[] };

/** Processing a capture: a frontmatter edit to apply, or a move to the named path. */
export type ProcessPlan =
  | { kind: "edit"; edit: PropertyEdit }
  | { kind: "move"; newPath: string };

function property(properties: [string, Json][], name: string): Json | undefined {
  return properties.find(([key]) => key === name)?.[1];
}

function scalarText(value: Json | undefined): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

/** The capture's source, or null when the note is not an unprocessed capture. */
export function inboxSourceOf(properties: [string, Json][]): string | null {
  const source = scalarText(property(properties, "inbox"));
  if (!source || source.toLowerCase() === "processed") return null;
  if (isProcessed(properties)) return null;
  return source;
}

export function isInboxNote(properties: [string, Json][]): boolean {
  return inboxSourceOf(properties) !== null;
}

function isProcessed(properties: [string, Json][]): boolean {
  const value = property(properties, "processed");
  return value === true || (typeof value === "string" && value.trim().toLowerCase() === "true");
}

/** The note's title: its file name without the .md extension. */
export function inboxTitle(path: string): string {
  const name = path.split("/").pop() ?? path;
  return name.replace(/\.md$/i, "") || path;
}

/**
 * The preview line: the first non-empty body line that is not a heading,
 * with whitespace collapsed. A heading-only note previews its heading.
 */
export function previewLine(source: string): string {
  const text = source.replace(/^\uFEFF/, "");
  const lines = text.split(/\r\n|\n/);
  let body = lines;
  if (lines[0]?.trim() === "---") {
    const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
    if (close > 0) body = lines.slice(close + 1);
  }
  let heading = "";
  for (const line of body) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === "---") continue;
    if (trimmed.startsWith("#")) {
      if (!heading) heading = trimmed.replace(/^#+\s*/, "");
      continue;
    }
    return trimmed.replace(/\s+/g, " ");
  }
  return heading.replace(/\s+/g, " ").trim();
}

/** The candidate as a shown capture, or null when it is not one. */
export function toInboxNote(candidate: InboxCandidate): InboxNote | null {
  const source = inboxSourceOf(candidate.properties);
  if (source === null) return null;
  return {
    path: candidate.path,
    title: inboxTitle(candidate.path),
    source,
    created: scalarText(property(candidate.properties, "created")),
    preview: candidate.source === undefined ? "" : previewLine(candidate.source),
  };
}

/** Newest first: dated notes by `created`, then undated ones by path. */
function newestFirst(a: InboxNote, b: InboxNote): number {
  if (a.created || b.created) {
    if (a.created !== b.created) {
      if (!a.created) return 1;
      if (!b.created) return -1;
      return a.created < b.created ? 1 : -1;
    }
  } else if (a.path !== b.path) {
    return a.path < b.path ? 1 : -1;
  }
  if (a.path === b.path) return 0;
  return a.path < b.path ? 1 : -1;
}

/** The captures grouped by source; each group newest first, groups by their newest note. */
export function inboxGroups(candidates: InboxCandidate[]): InboxGroup[] {
  const bySource = new Map<string, InboxNote[]>();
  for (const candidate of candidates) {
    const note = toInboxNote(candidate);
    if (!note) continue;
    const group = bySource.get(note.source) ?? [];
    group.push(note);
    bySource.set(note.source, group);
  }
  const groups = [...bySource.entries()].map(([source, notes]) => ({
    source,
    notes: notes.sort(newestFirst),
  }));
  groups.sort((a, b) => {
    const order = newestFirst(a.notes[0], b.notes[0]);
    if (order !== 0) return order;
    return a.source < b.source ? -1 : a.source > b.source ? 1 : 0;
  });
  return groups;
}

/** Where processing by move puts the note: the folder (its default when empty) plus its file name. */
export function moveTarget(path: string, folder: string): string {
  const segments = folder
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "" && segment !== "." && segment !== "..");
  const target = segments.length ? segments.join("/") : DEFAULT_INBOX_SETTINGS.folder;
  return `${target}/${path.split("/").pop() ?? path}`;
}

/** The plan for processing one capture under the chosen mode. */
export function planProcess(
  note: { path: string },
  processing: ProcessingMode,
  folder: string,
): ProcessPlan {
  if (processing === "replace") return { kind: "edit", edit: { set: { inbox: "processed" } } };
  if (processing === "move") return { kind: "move", newPath: moveTarget(note.path, folder) };
  return { kind: "edit", edit: { set: { processed: true } } };
}
