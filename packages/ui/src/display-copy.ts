// Pure display helpers shared by Bases cards and cells, the trash, and the
// file explorer. No host calls, no React: these are the parts the tests pin.

import { companionOwner } from "./companion.ts";
import type { t } from "./i18n.ts";
import { hasCaptureName, shownLink, titleOf } from "./note-names.ts";

export type CellPart = { kind: "text"; text: string } | { kind: "link"; text: string; path: string } | { kind: "web"; text: string; target: string };

/** A value that is one Markdown link: its words and where it leads. A path is given as it is in the vault. */
export function markdownLink(text: string): { text: string; target: string } | null {
  const found = /^\s*\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^\s()]+))\s*\)\s*$/.exec(text);
  const target = found && (found[2] ?? found[3])!;
  if (!found || !target) return null;
  if (/^https?:\/\//i.test(target)) return { text: found[1] || target, target };
  let path = target.replace(/^\.?\//, "").split("#")[0];
  try { path = decodeURIComponent(path); } catch { /* as it is written */ }
  return path ? { text: found[1] || path, target: path } : null;
}

/** Splits a cell's text into plain text and what can be clicked: `[[wiki links]]` and `[words](address)`. */
export function cellParts(text: string): CellPart[] {
  const parts: CellPart[] = [];
  const links = /\[\[([^\[\]\n]+)\]\]|!?(\[[^\[\]\n]*\]\(\s*(?:<[^>\n]+>|[^\s()]+)\s*\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = links.exec(text)) !== null) {
    if (match.index > last) parts.push({ kind: "text", text: text.slice(last, match.index) });
    last = links.lastIndex;
    if (match[2]) {
      const written = markdownLink(match[2]);
      if (!written || (/^[a-z][a-z0-9+.-]*:/i.test(written.target) && !/^https?:/i.test(written.target))) parts.push({ kind: "text", text: written?.text ?? match[0] });
      else if (/^https?:/i.test(written.target)) parts.push({ kind: "web", ...written });
      else parts.push({ kind: "link", text: written.text, path: written.target });
      continue;
    }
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
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts.length ? parts : [{ kind: "text", text }];
}

/** Files a list opens in the app; any other is named with its ending. */
export const opensHere = (path: string): boolean =>
  /\.(md|base|canvas|csv|tsv|pdf|png|jpe?g|gif|webp|svg|excalidraw|artifact\.html)$/i.test(path);

/** A card title is what the note is called, without its extension or folders. */
export function cardTitle(path: string, name?: unknown): string {
  if (name === undefined && titleOf(path)) return titleOf(path)!;
  const raw = name === null || name === undefined ? path : String(name);
  const leaf = raw.split(/[\\/]/).pop() ?? raw;
  return leaf.replace(/(\.excalidraw\.md|\.artifact\.html|\.(md|base|canvas|csv|tsv|excalidraw))$/i, "").trim();
}

/** Frontmatter-stripped plain text for a card, cut at a word boundary. */
export function plainSnippet(source: string, limit = 140): string {
  let text = source.replace(/^\uFEFF/, "");
  text = text.replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, " ");
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/\[\[([^\[\]]+)\]\]/g, (_all, inner: string) => {
    const pipe = inner.indexOf("|");
    const target = (pipe < 0 ? inner : inner.slice(0, pipe));
    return pipe < 0 && hasCaptureName(`${target.split(/[#^]/, 1)[0]}.md`) ? shownLink(target.split(/[#^]/, 1)[0]) : target.split(/[#^]/, 1)[0];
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
  // The core refuses a second note with the same name ANYWHERE in the vault,
  // not just in this folder. Pick a placeholder title that is free vault-wide
  // (case- and Unicode-form-insensitive) so a folder next to an existing
  // `New note.md` can always be made.
  const used = new Set(taken.map((path) => noteKey(path.slice(path.lastIndexOf("/") + 1))));
  let title = "New note";
  for (let number = 2; used.has(noteKey(`${title}.md`)); number += 1) title = `New note ${number}`;
  return { folder, note: `${folder}/${title}.md` };
}

function noteKey(name: string): string {
  // The core folds accents away as well as case when it looks for an
  // equivalent name; match that so an accented note cannot block a folder.
  return name.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** The create call takes a title, not a path: derive the planned placeholder
 *  title so the host writes exactly the note the planner checked. */
export function placeholderTitle(notePath: string): string {
  const name = notePath.slice(notePath.lastIndexOf("/") + 1);
  return name.replace(/\.md$/i, "");
}

/** A refused folder action is the folder row's message. Raw core codes and
 *  the note-shaped wrapper never reach the UI. */
export function folderErrorSentence(error: unknown, translate: typeof t): string {
  const shaped = error as { code?: string; message?: string } | null;
  const message = typeof shaped?.message === "string" ? shaped.message.trim() : "";
  const raw = `${typeof shaped?.code === "string" ? shaped.code : ""} ${message}`;
  if (/equivalent_exists|case_collision|\bexists\b|already exists/i.test(raw)) {
    return translate("explorer.folderNameTaken", "A folder with this name already exists here. Choose another name.");
  }
  if (/[a-z]+_[a-z_]+|item note|nothing was written/i.test(message)) {
    return translate("explorer.folderCreateFailed", "That folder could not be created. Try a different name.");
  }
  return message || translate("explorer.folderCreateFailed", "That folder could not be created. Try a different name.");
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

/** What is said after a move or a rename: that links followed, or where one could not. */
export function movedCopy(translate: typeof t, path: string, unlinked: readonly string[] = [], renamed = false): string {
  const files = linkFiles(unlinked);
  if (files.length) return `${renamed ? translate("note.renamedTo", "Renamed to {path}.", { path }) : translate("note.movedOnly", "Moved to {path}.", { path })} ${unlinkedCopy(translate, files)}`;
  return renamed ? translate("note.renamedTo", "Renamed to {path}.", { path })
    : translate("note.movedTo", "Moved to {path}. Links to it were updated.", { path });
}
/** The file a person knows for each path: a canvas, not the hidden note with its properties. */
const linkFiles = (paths: readonly string[]) => [...new Set(paths.map((path) => companionOwner(path) ?? path))];
export function unlinkedCopy(translate: typeof t, paths: readonly string[], several = false): string {
  const files = linkFiles(paths).join(", ");
  return several ? translate("explorer.groupUnlinked", "Links to them in {files} could not be updated. Change them there by hand.", { files })
    : translate("note.unlinked", "A link to it in {files} could not be updated. Change it there by hand.", { files });
}

export function movedToTrashUndo(translate: typeof t): string {
  return translate("trash.movedUndo", "Moved to Trash · Undo");
}

export function phoneSetupHint(translate: typeof t): string {
  return translate("sync.webPhoneHint", "To use your notes on your phone or another computer, set up a sync server here, then open the join link there.");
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
