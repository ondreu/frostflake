// The cover and the picture of a note: two ordinary text properties, told by
// their names. What is written in the note is what any other app would write
// (a link to a picture, a colour, an address); this says how it looks. Pure.
import { hasScheme, isImageName, isRemoteSource } from "./attachment-paths.ts";
import type { Json } from "./host";

export type MediaRole = "cover" | "picture";

const KEYS: Record<MediaRole, readonly string[]> = {
  cover: ["cover", "banner"],
  picture: ["picture", "photo", "portrait", "headshot", "avatar", "logo", "poster", "image"],
};

/** What a property of this name is for, or null when it is no picture. */
export function mediaRole(key: string): MediaRole | null {
  const name = key.replace(/^note\./, "").trim().toLowerCase();
  return KEYS.cover.includes(name) ? "cover" : KEYS.picture.includes(name) ? "picture" : null;
}

/** The covers that come with the app. The names are in people's notes: one may be added, none renamed. */
export const READY_COVERS = ["glacier", "aurora", "dawn", "dusk", "meadow", "sand", "ember", "lagoon", "slate", "night"] as const;
export type ReadyCover = (typeof READY_COVERS)[number];
/** The colours offered; any other can be chosen, too. */
export const COVER_COLORS = ["#8cd9e8", "#7fa8d9", "#a596dc", "#d99ac0", "#e08f7d", "#e3b565", "#a9c274", "#6fb598", "#8b98a5", "#3e4c59"] as const;

export type Media =
  | { kind: "color"; color: string }
  | { kind: "ready"; name: ReadyCover }
  /** A picture or the first page of a PDF in the vault; `target` as it is written. */
  | { kind: "file"; target: string }
  | { kind: "url"; url: string };

const PICTURE = (name: string) => isImageName(name) || /\.pdf$/i.test(name);

/** What a value shows; null when it is blank or says something else ("hardback"). */
export function mediaOf(value: Json | undefined): Media | null {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== "string") return null;
  const text = first.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(text)) return { kind: "color", color: text.toLowerCase() };
  const ready = /^frostflake:([a-z]+)$/.exec(text)?.[1];
  if (ready) return (READY_COVERS as readonly string[]).includes(ready) ? { kind: "ready", name: ready as ReadyCover } : null;
  const target = text.replace(/^!?\[\[([\s\S]*)\]\]$/, "$1").replace(/^!\[[^\]]*\]\(<?([\s\S]*?)>?\)$/, "$1").split("|")[0].trim();
  if (isRemoteSource(target)) return /^(https?:)?\/\/[^/\s]+\S*$/i.test(target) ? { kind: "url", url: target } : null;
  if (!target || hasScheme(target)) return null;
  return PICTURE(target.split("#")[0]) ? { kind: "file", target: target.split("#")[0] } : null;
}

/** How a chosen colour, ready-made cover or address is kept in the note. */
export function mediaValue(media: Exclude<Media, { kind: "file" }>): string {
  return media.kind === "color" ? media.color : media.kind === "ready" ? `frostflake:${media.name}` : media.url;
}

/** An address a person typed or pasted, or null when it is none. */
export function addressOf(text: string): string | null {
  const typed = text.trim();
  const full = /^(https?:)?\/\//i.test(typed) ? typed.replace(/^\/\//, "https://") : /^[\w-]+(\.[\w-]+)+\/\S+$/.test(typed) ? `https://${typed}` : typed;
  try {
    const url = new URL(full);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.includes(".") ? url.href : null;
  } catch { return null; }
}

/** The link to a picture in the vault: by its name where that leads to it, else by its whole path. */
export async function linkToPicture(path: string, resolve: (target: string) => Promise<{ path: string } | null>): Promise<string> {
  // A wikilink has no way to name these; the path is written as an address in the vault.
  if (/[[\]|#^\r\n]/.test(path)) return `/${path.split("/").map((part) => encodeURIComponent(part)).join("/")}`;
  const name = path.split("/").pop()!;
  const found = await resolve(name).catch(() => null);
  return `[[${found?.path === path ? name : path}]]`;
}

export type MediaProperty = { key: string; value: Json; media: Media | null };

/**
 * The property that is a note's cover, and the one that is its picture: the
 * first of its type that is meant for one, else the first the note has. A value
 * that is no picture stays an ordinary property and is not taken over.
 */
export function mediaProperties(
  properties: readonly (readonly [string, Json])[],
  declared: readonly { key: string; kind: string; choices?: readonly string[] }[] = [],
): Partial<Record<MediaRole, MediaProperty>> {
  const found: Partial<Record<MediaRole, MediaProperty>> = {};
  const values = new Map(properties.map(([key, value]) => [key, value]));
  const plain = (key: string) => { const own = declared.find((item) => item.key === key); return !own || (own.kind === "text" && !own.choices?.length) || own.kind === "link"; };
  for (const key of new Set([...declared.map((item) => item.key), ...values.keys()])) {
    const role = mediaRole(key);
    if (!role || !plain(key)) continue;
    const value = values.get(key) ?? null;
    const blank = value === null || value === "" || (Array.isArray(value) && value.length === 0);
    const media = mediaOf(value);
    if (!blank && (!media || (Array.isArray(value) && value.length > 1))) continue;
    // Colours and the ready-made ones are for a banner.
    if (role === "picture" && media && (media.kind === "color" || media.kind === "ready")) continue;
    // One that has something goes before an empty one.
    if (!found[role] || (!found[role]!.media && media)) found[role] = { key, value, media };
  }
  return found;
}

/**
 * The property a new cover or picture is written to: the one that is there, or
 * the first of its names that the note does not use for something else and the
 * type does not keep for another kind of value. Null when every name is taken.
 */
export function mediaPropertyFor(
  role: MediaRole,
  properties: readonly (readonly [string, Json])[],
  declared: readonly { key: string; kind: string; choices?: readonly string[] }[] = [],
): MediaProperty | null {
  const found = mediaProperties(properties, declared)[role];
  if (found) return found;
  const taken = new Set([...properties.map(([key]) => key), ...declared.map((item) => item.key)].map((key) => key.toLowerCase()));
  const key = KEYS[role].find((name) => !taken.has(name));
  return key ? { key, value: null, media: null } : null;
}

/** The picture a card of the note shows when its view names none: its cover, its picture, or the file it is about. */
export function ownPicture(source: string): { key: string; value: string } | null {
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source)?.[1];
  if (!block) return null;
  let best: { key: string; value: string; rank: number } | null = null;
  for (const [, key, raw] of block.matchAll(/^([\p{L}\p{N}_-]+):[ \t]+(\S.*?)[ \t]*\r?$/gmu)) {
    const role = mediaRole(key);
    const rank = role === "cover" ? 0 : role === "picture" ? 1 : key === "file" ? 2 : 3;
    if (rank === 3 || (best && best.rank <= rank)) continue;
    const value = raw.replace(/^"(.*)"$/, (_all, inner: string) => inner.replace(/\\(["\\])/g, "$1")).replace(/^'(.*)'$/, (_all, inner: string) => inner.replaceAll("''", "'"));
    // The file of a File object is its own whatever it is: nothing else is drawn for it.
    if (key === "file" ? /^!?\[\[.+\]\]$/.test(value) : mediaOf(value)) best = { key, value, rank };
  }
  return best && { key: best.key, value: best.value };
}
