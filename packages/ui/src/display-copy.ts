// Pure display helpers shared by Bases cards and cells, the trash, and the
// file explorer. No host calls, no React: these are the parts the tests pin.

import type { t } from "./i18n.ts";

export type CellPart = { kind: "text"; text: string } | { kind: "link"; text: string; path: string };

/** Splits a cell's text into plain text and clickable [[wiki links]]. */
export function cellParts(text: string): CellPart[] {
  const parts: CellPart[] = [];
  const links = /\[\[([^\[\]\n]+)\]\]/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = links.exec(text)) !== null) {
    if (match.index > last) parts.push({ kind: "text", text: text.slice(last, match.index) });
    const inner = match[1];
    const pipe = inner.indexOf("|");
    const rawTarget = (pipe < 0 ? inner : inner.slice(0, pipe)).trim();
    const target = rawTarget.split(/[#^]/, 1)[0].replace(/^\.\//, "").replace(/^\/+/, "");
    const label = pipe < 0 ? target : inner.slice(pipe + 1).trim();
    if (target) {
      parts.push({
        kind: "link",
        text: label || target,
        path: /\.md$/i.test(target) ? target : `${target}.md`,
      });
    } else {
      parts.push({ kind: "text", text: match[0] });
    }
    last = links.lastIndex;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts.length ? parts : [{ kind: "text", text }];
}

/** A card title is the note's file name without its extension or folders. */
export function cardTitle(path: string, name?: unknown): string {
  const raw = name === null || name === undefined ? path : String(name);
  const leaf = raw.split(/[\\/]/).pop() ?? raw;
  return leaf.replace(/\.(md|base|canvas|csv|tsv)$/i, "").trim();
}

/** Frontmatter-stripped plain text for a card, cut at a word boundary. */
export function plainSnippet(source: string, limit = 140): string {
  let text = source.replace(/^\uFEFF/, "");
  text = text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, " ");
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/\[\[([^\[\]]+)\]\]/g, (_all, inner: string) => {
    const pipe = inner.indexOf("|");
    const target = (pipe < 0 ? inner : inner.slice(0, pipe));
    return target.split(/[#^]/, 1)[0];
  });
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  text = text.replace(/^\s{0,3}#{1,6}\s+/gm, "").replace(/^\s*[>*+-]\s+/gm, "");
  text = text.replace(/\[[ xX]\]\s*/g, "").replace(/[*_`~]/g, "");
  text = text.replace(/\s+/g, " ").trim();
  if (text.length <= limit) return text;
  const cut = text.slice(0, Math.max(1, limit - 1));
  const space = cut.lastIndexOf(" ");
  return `${(space > 0 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** Dates in the app's language (English), never the machine's locale. */
export function formatTimestamp(ms: number, locale = "en", timeZone?: string): string {
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit",
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

/**
 * A folder comes into existence with a file: plan the first note in it.
 * Names are one plain segment, so no path can escape the vault.
 */
export function planNewFolder(
  parent: string, name: string, taken: string[],
): { folder: string; note: string } | { error: string } {
  const clean = name.trim();
  if (!clean || clean === "." || clean === ".." || /[\\/\u0000-\u001f]/.test(clean) || clean.startsWith(".") || clean.length > 80) {
    return { error: "Use one plain folder name (no slashes or dots at the start)." };
  }
  const folder = parent ? `${parent.replace(/\/+$/, "")}/${clean}` : clean;
  if (taken.some((path) => path === folder || path.startsWith(`${folder}/`))) {
    return { error: "A folder with that name is already here." };
  }
  let note = `${folder}/New note.md`;
  for (let number = 2; taken.includes(note); number += 1) note = `${folder}/New note ${number}.md`;
  return { folder, note };
}

/**
 * The on-demand New folder form can place a folder inside any folder already
 * loaded in the Explorer, without a permanent action on every folder row.
 */
export function folderParentChoices(folders: readonly string[]): string[] {
  const choices = new Set<string>([""]);
  for (const folder of folders) {
    const clean = folder.replace(/\/+$/, "");
    if (clean && !clean.startsWith("/")) choices.add(clean);
  }
  return [...choices].sort((a, b) => (a === "" ? -1 : b === "" ? 1 : a.localeCompare(b)));
}

export function movedToTrashUndo(translate: typeof t): string {
  return translate("trash.movedUndo", "Moved to Trash · Undo");
}

export function phoneSetupHint(translate: typeof t): string {
  return translate("sync.webPhoneHint", "To use your notes on your phone, set up a sync server here, then open the join link on your phone.");
}

export function lostPhoneGuidance(translate: typeof t): string {
  return translate("settings.lostPhone", "If you lose your phone, a recovery kit lets you restore your notes on a new device. Keep a printed or saved copy of your words private; anyone with them can read your notes.");
}
/** What a still-open tab says after its note was deleted elsewhere. */
export function missingNoteCopy(translate: typeof t, inTrash: boolean): string {
  return inTrash
    ? translate("note.movedToTrash", "This note was moved to Trash.")
    : translate("note.noLongerExists", "This note no longer exists.");
}

/** The Explorer's undo control carries only the action word: the shell's
 *  global status has already said the note moved to trash. */
export function explorerDeleteNotice(translate: typeof t): string {
  return translate("explorer.trashUndo", "Undo");
}
