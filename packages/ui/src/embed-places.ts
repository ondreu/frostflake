import { addressOf, newTarget } from "./annotate-model.ts";
import { imageSrcToVaultPath } from "./attachment-paths.ts";
import { changedEmbed } from "./embed-edit.ts";
import type { NoteHost, Snapshot } from "./host.ts";
import { allInline, inlineOf, partsOf, type Reader } from "./note-parts.ts";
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

/** What an image's own text names, as written; the core has said that it is one. */
const ADDRESS = /^!\[(?:\\[\s\S]|[^\]\\])*\]\(\s*(<[^<>\n]*>|(?:[^\s()<>]|\([^\s()]*\))+)/;
/** The text of each card of a canvas, as its file writes it. */
const CARD_TEXT = /"text"\s*:\s*"((?:\\.|[^"\\])*)"/g;

/** The places of a text that show a picture, in reading order. */
async function shownIn(host: Reader, source: string): Promise<EmbedPlaceIn[]> {
  const bytes = new TextEncoder().encode(source);
  const index = (byte: number) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, byte)).length;
  const found: EmbedPlaceIn[] = [];
  for (const { unit, at } of await partsOf(host, source)) for (const node of allInline(inlineOf(unit))) {
    if (node.t !== "embed" && node.t !== "image") continue;
    const start = index(at(node.start)), end = index(at(node.end)), token = source.slice(start, end);
    const target = node.t === "embed" ? node.target : ADDRESS.exec(token)?.[1].replace(/^<([\s\S]*)>$/, "$1");
    if (target) found.push({ start, end, token, target, wiki: node.t === "embed" });
  }
  return found;
}

/** The places of a note that show a picture. In a canvas these are in the texts of its cards. */
export async function embedsIn(host: Reader, source: string, canvas = false): Promise<EmbedPlaceIn[]> {
  if (!canvas) return shownIn(host, source);
  const found: EmbedPlaceIn[] = [];
  for (const card of source.matchAll(CARD_TEXT)) {
    const from = card.index + card[0].length - 1 - card[1].length;
    // Where each character of the text stands in the file: some are written as an escape.
    const places: number[] = [];
    let text = "";
    for (const { 0: written, index } of card[1].matchAll(/\\u[0-9a-f]{4}|\\.|[^\\]/gis)) {
      places.push(from + index);
      text += JSON.parse(`"${written}"`) as string;
    }
    places.push(from + card[1].length);
    for (const place of await shownIn(host, text)) {
      const start = places[place.start], end = places[place.end];
      found.push({ ...place, start, end, token: source.slice(start, end) });
    }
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
export async function placesOf(host: Resolver & Reader, from: string, source: string, path: string): Promise<EmbedPlaceIn[]> {
  const own: EmbedPlaceIn[] = [];
  for (const place of await embedsIn(host, source, /\.canvas$/i.test(from))) {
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
export async function showAt(host: Resolver & Reader & Pick<NoteHost, "readNote" | "editNote">, spot: Spot, path: string): Promise<Snapshot | null> {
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
