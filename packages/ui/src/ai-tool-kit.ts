// What the tool areas share: what they are given, finding the file the model
// means, and showing what a change does.
import { needs, resolvePath, str, type ChangePreview, type ProposedChange } from "./ai-change.ts";
import { pathsOf } from "./vault-paths.ts";
import type { ToolCall } from "./ai-providers.ts";
import type { ProcessingMode } from "./inbox-model.ts";
import type { DailySettings, NoteHost, PathAsk } from "./host.ts";

/** The latest change the AI made in this chat that can still be taken back. */
export type LastChange = {
  title: string; preview: ChangePreview;
  /** Taking it back removes a file. */
  removes: boolean;
  also?: string[];
  /** Takes it back; what it returns writes it again, or null when that is not possible. */
  takeBack(): Promise<(() => Promise<void>) | null>;
};

/** This device's Inbox settings, and whether the vault is a notebook of objects. */
export type InboxDevice = { inboxProcessing: ProcessingMode; inboxFolder: string; objects: boolean };

export type AreaContext = {
  host: NoteHost;
  daily?: DailySettings;
  inbox?: InboxDevice;
  report?: (activity: { kind: "read"; label: string; paths: string[] }) => void;
  signal?: AbortSignal;
  /** A page reads for itself: lists and texts come whole. */
  whole?: boolean;
  lastChange?: () => LastChange | null;
  /** Files the user attached to this chat, newest last; they stay on the device. */
  files?: () => { name: string; data: Blob }[];
  /** Reads the words of a PDF; the app loads PDF.js for it. */
  pdfText?: (bytes: Uint8Array, from: number, to: number) => Promise<{ pages: number; text: string }>;
};

/** One area's tools: reads answer at once, writes are proposed. */
export type AreaModule = {
  read?: (call: ToolCall, context: AreaContext) => Promise<string | null>;
  propose?: (call: ToolCall, context: AreaContext) => Promise<ProposedChange | null>;
};

const bare = (path: string) => path.replace(/\.(excalidraw\.md|artifact\.html|[a-z0-9]{1,8})$/i, "").toLowerCase();
const base = (path: string) => path.slice(path.lastIndexOf("/") + 1);
export const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."));

/** The files of the vault outside hidden folders, pictures and PDFs too; `ask` says which are enough where the host can choose. */
export async function allFiles(host: NoteHost, ask: PathAsk = {}): Promise<string[]> {
  if (host.findPaths) return pathsOf(host, { every: true, ...ask });
  const found = new Set((await host.listPaths()).filter((path) => !hidden(path)));
  const folders = [""];
  // Bounded: a vault with more folders than this is searched by exact path.
  for (let at = 0; at < folders.length && at < 2000; at++) {
    let cursor: string | null = null;
    do {
      const page = await host.listFolder(folders[at], cursor);
      for (const entry of page.entries) {
        if (hidden(entry.path)) continue;
        if (entry.kind === "folder") folders.push(entry.path);
        else found.add(entry.path);
      }
      cursor = page.next_cursor;
    } while (cursor);
  }
  return [...found];
}

/** What `allFiles` has to give for `oneFile` to find this one. */
export const namesOf = (named: unknown): PathAsk => ({ names: [nameIn(str(named))] });
const nameIn = (named: string) => named.trim().replace(/^\[\[|\]\]$/g, "").split("|")[0].replace(/^\/+/, "");

/** The one file the model means: its path, or its name with or without the extension. */
export function oneFile(files: readonly string[], named: string, what: string): string {
  const wanted = nameIn(named);
  needs(wanted, `Which ${what}? Give its path or name.`);
  const low = wanted.toLowerCase();
  const tries = [
    files.filter((path) => path === wanted),
    files.filter((path) => path.toLowerCase() === low),
    files.filter((path) => bare(path) === low),
    files.filter((path) => base(path).toLowerCase() === low),
    files.filter((path) => bare(base(path)) === low),
  ];
  const matches = tries.find((found) => found.length) ?? [];
  needs(matches.length, `No ${what} matches “${named}”. Use search_notes, list_folder or list_files to find it.`);
  needs(matches.length === 1, `“${named}” could be ${matches.slice(0, 5).join(" or ")}. Give the whole path.`);
  return matches[0];
}

export async function noteNamed(host: NoteHost, named: unknown): Promise<string> {
  const path = await resolvePath(host, str(named));
  needs(path, `No note matches “${str(named)}”. Use search_notes or list_folder to find it.`);
  return path;
}

/** The lines two texts differ in, with one line around, for a card. */
export function changedLines(before: string, after: string): { before: string; after: string } {
  const a = before.split(/\r?\n/), b = after.split(/\r?\n/);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const from = Math.max(0, start - 1);
  const shown = (lines: string[], end: number) => {
    const part = lines.slice(from, Math.min(lines.length, end + 1));
    return part.length > 40 ? `${part.slice(0, 40).join("\n")}\n…` : part.join("\n");
  };
  return { before: shown(a, endA), after: shown(b, endB) };
}

/** A moment as the user's clock shows it, so “yesterday” can be read off it. */
export function localTime(value: string | number): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return String(value);
  const two = (part: number) => String(part).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}:${two(at.getMinutes())}`;
}
