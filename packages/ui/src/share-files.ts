import { isImageName, imageSrcToVaultPath, noteLinkTarget } from "./attachment-paths.ts";
import { isDrawingPath } from "./drawing-model.ts";
import type { NoteHost } from "./host.ts";
import { allInline, inlineOf, partsOf } from "./note-parts.ts";
import { MOST_FILES, isPlainNote } from "./share-copy.ts";
import { sliceBytes } from "./units.ts";
import { pathsThere } from "./vault-paths.ts";

// Which files a link to a note shares (docs/links.md). It is settled here, when
// the link is made, and the user sees it before: a link somebody writes into a
// shared note later shares nothing. Run by `node --test`.

type Host = Pick<NoteHost, "blocks" | "readNote" | "resolveLink" | "listPaths" | "findPaths" | "pathsThere">;

/** Notes linked from the note, and from those again. */
export type ShareDepth = 0 | 1 | 2;
export type SharedFiles = {
  /** The note itself first. */
  notes: string[];
  attachments: string[];
  /** There are more than a link can share; the lists are not whole. */
  tooMany: boolean;
};

/** Files that show or name other files of the notebook come with no note. */
const NAMES_OTHERS = /\.(base|canvas)$/i;
const IN_TEXT = /\[\[([^[\]\n]+)\]\]/g;

/** What a note leads to, as it names it. A link between angle brackets or in code is none: the core says what is one. */
export async function namedIn(host: Host, path: string, source: string): Promise<{ target: string; shown: boolean; exact: boolean }[]> {
  const found: { target: string; shown: boolean; exact: boolean }[] = [];
  const wiki = (target: string, shown: boolean) => { if (!target.trim().startsWith("#")) found.push({ target: target.trim(), shown, exact: false }); };
  if (isDrawingPath(path)) {
    // Its pictures stand in a list before the drawing itself.
    for (const [, target] of source.split(/^#+ Drawing$/m)[0].matchAll(IN_TEXT)) if (isImageName(target.split(/[|#]/)[0].trim())) wiki(target, true);
    return found;
  }
  for (const { unit, source: text } of await partsOf(host, source)) {
    if (unit.kind === "frontmatter") for (const [, target] of sliceBytes(text, unit.start, unit.end).matchAll(IN_TEXT)) wiki(target, false);
    for (const node of allInline(inlineOf(unit))) {
      if (node.t === "wikilink" || node.t === "embed") wiki(node.target, node.t === "embed");
      else if (node.t === "image") {
        const at = imageSrcToVaultPath(path, node.src);
        if (at) found.push({ target: at, shown: true, exact: true });
      } else if (node.t === "link") {
        const at = noteLinkTarget(path, node.href)?.split("#")[0].replace(/^\//, "");
        if (at) found.push({ target: at, shown: false, exact: true });
      }
    }
  }
  return found;
}

/** The files a link to `path` shares. */
export async function sharedFiles(host: Host, path: string, depth: ShareDepth, signal?: AbortSignal): Promise<SharedFiles> {
  const notes = [path], attachments: string[] = [];
  const taken = new Set(notes);
  let round = [path];
  for (let level = 0; round.length; level += 1) {
    const next: string[] = [];
    for (const from of round) {
      signal?.throwIfAborted();
      const named = await namedIn(host, from, (await host.readNote(from)).source);
      const exact = await pathsThere(host, named.filter((one) => one.exact).map((one) => one.target));
      // That answers for notes and the like only. A picture is asked for as a link would be, and has to be at this very place.
      for (const { target } of named.filter((one) => one.exact && one.shown && !exact.has(one.target))) {
        if ((await host.resolveLink(from, target))?.path === target) exact.add(target);
      }
      for (const { target, shown, exact: whole } of named) {
        const to = whole ? exact.has(target) ? target : null : (await host.resolveLink(from, target))?.path ?? null;
        if (!to || taken.has(to) || NAMES_OTHERS.test(to)) continue;
        if (isPlainNote(to) ? level >= depth : !shown) continue;
        taken.add(to);
        if (taken.size > MOST_FILES) return { notes, attachments, tooMany: true };
        if (isPlainNote(to)) { notes.push(to); next.push(to); } else {
          attachments.push(to);
          // A drawing shows pictures of its own.
          if (isDrawingPath(to) && /\.md$/i.test(to)) next.push(to);
        }
      }
    }
    round = next;
  }
  return { notes, attachments, tooMany: false };
}
