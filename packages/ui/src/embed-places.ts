import { addressOf, newTarget } from "./annotate-model.ts";
import { imageSrcToVaultPath } from "./attachment-paths.ts";
import { changedEmbed } from "./embed-edit.ts";
import type { NoteHost, Snapshot } from "./host.ts";
import type { Spot } from "./open-files.ts";

// The places in a note that show a picture, found in its text: the note need
// not be open for one of them to name another file. Only the name changes, by
// the same revision-checked edit as any other; where it is not certain which
// place is meant, nothing is changed. Run by `node --test`.

export type EmbedPlaceIn = {
  /** In the source's UTF-16 units. */
  start: number; end: number;
  token: string;
  /** What it names, as written. */
  target: string;
  /** `![[…]]`, not `![…](…)`. */
  wiki: boolean;
};

const blank = (text: string) => text.replace(/[^\n]/g, " ");
/** The source with its code blanked out: what stands there shows no picture. */
const withoutCode = (source: string) => source
  .replace(/^([ \t>]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t>]*\2[`~]*[ \t]*$|(?![\s\S]))/gm, blank)
  .replace(/(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?[^`]\1(?!`)/g, blank);

export function embedsIn(source: string): EmbedPlaceIn[] {
  const found: EmbedPlaceIn[] = [];
  const each = /(?<!\\)(?:!\[\[([^[\]\n]+)\]\]|!\[(?:\\[\s\S]|[^\]\\])*\]\(\s*(<[^<>\n]*>|(?:[^\s()<>]|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?\s*\))/g;
  for (const match of withoutCode(source).matchAll(each)) {
    const token = source.slice(match.index, match.index + match[0].length);
    const wiki = match[1] !== undefined;
    const target = wiki ? /^(?:\\[^|]|[^\\|])*/.exec(match[1])![0] : match[2].replace(/^<([\s\S]*)>$/, "$1");
    found.push({ start: match.index, end: match.index + token.length, token, target, wiki });
  }
  return found;
}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).toLowerCase();
function namedBy({ target, wiki }: EmbedPlaceIn): string {
  const path = target.split(wiki ? "#" : /[?#]/)[0];
  if (wiki) return nameOf(path.trim());
  try { return nameOf(decodeURIComponent(path)); } catch { return nameOf(path); }
}
type Resolver = Pick<NoteHost, "resolveLink">;
async function leadsTo(host: Resolver, from: string, place: EmbedPlaceIn): Promise<string | null> {
  if (!place.wiki) return imageSrcToVaultPath(from, place.target);
  return (await host.resolveLink(from, place.target.trim()).catch(() => null))?.path ?? null;
}

/** Whether a link that leads nowhere named the file that was at `path`: it is deleted, and its marks are saved beside it. */
function endsAs(path: string, target: string): boolean {
  const plain = (text: string) => text.normalize("NFC").toLowerCase();
  return `/${plain(path)}`.endsWith(`/${plain(target.split("#")[0].trim().replace(/^\//, ""))}`);
}

/** The places of the note `from` that show the picture at `path`, in reading order. */
export async function placesOf(host: Resolver, from: string, source: string, path: string): Promise<EmbedPlaceIn[]> {
  const own: EmbedPlaceIn[] = [];
  for (const place of embedsIn(source)) {
    if (namedBy(place) !== nameOf(path)) continue;
    const found = await leadsTo(host, from, place);
    if (found === path || (found === null && place.wiki && endsAs(path, place.target))) own.push(place);
  }
  return own;
}

/** What an embed must say to show `path`: its own way of writing when that finds the file, else the whole path. */
export async function targetFor(host: Resolver, place: { from: string; target: string; wiki: boolean }, path: string): Promise<string> {
  const near = newTarget(place.target, path, place.wiki);
  if (place.wiki) return (await host.resolveLink(place.from, near).catch(() => null))?.path === path ? near : path;
  return imageSrcToVaultPath(place.from, near) === path ? near : `/${addressOf(path)}`;
}

/**
 * Shows `path` in the note at `spot`. The saved note, or null when the place is
 * not surely there any more; a note that changes meanwhile is read again.
 */
export async function showAt(host: Resolver & Pick<NoteHost, "readNote" | "editNote">, spot: Spot, path: string): Promise<Snapshot | null> {
  for (let attempt = 0; ; attempt += 1) {
    const note = await host.readNote(spot.from);
    const places = await placesOf(host, spot.from, note.source, spot.path);
    const place = places.length === 1 && spot.of <= 1 ? places[0] : spot.nth !== null && places.length === spot.of ? places[spot.nth] : undefined;
    const target = place && await targetFor(host, { ...place, from: spot.from }, path);
    // A canvas is JSON: words that would need its escapes are left alone.
    if (!target || (/\.canvas$/i.test(spot.from) && /["\\]/.test(place.token.includes("\\") ? place.token : target))) return null;
    const text = changedEmbed(place.token, { target }, place.token.includes("\\|"));
    if (!text) return null;
    const bytes = (until: number) => new TextEncoder().encode(note.source.slice(0, until)).length;
    try {
      return await host.editNote({ path: spot.from, revision: note.revision, patches: [{ startByte: bytes(place.start), endByte: bytes(place.end), replacement: text }] });
    } catch (error) {
      if ((error as { kind?: string } | null)?.kind !== "conflict" || attempt === 3) throw error;
    }
  }
}
