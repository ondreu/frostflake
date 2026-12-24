import { decodeEntities, readStartTag, safeWebUrl } from "./web-embed-url.ts";

// What a page says of itself in its head: its title, a sentence and a picture,
// for the card of a site that does not stand in a frame. Read as text, never
// as a document, so nothing of the page runs or loads. `node --test` runs it.

export type PageHead = { title?: string; description?: string; picture?: string };

const words = (value: string | undefined, most: number) => {
  const text = decodeEntities(value ?? "").replace(/\s+/g, " ").trim();
  return text ? (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text) : undefined;
};

/** The head of the page `html` found at `address`. */
export function pageHead(html: string, address: string): PageHead {
  // What a script or a comment holds is not the page's own.
  const source = html.replace(/<!--[\s\S]*?(-->|$)/g, "").replace(/<(script|style|template|noscript|svg)\b[\s\S]*?(<\/\1\s*>|$)/gi, "");
  const said = new Map<string, string>();
  for (const found of source.matchAll(/<meta(?=[\s/>])/gi)) {
    const attrs = readStartTag(source, found.index + found[0].length)?.attrs;
    const name = (attrs?.get("property") ?? attrs?.get("name"))?.toLowerCase();
    const content = attrs?.get("content");
    if (name && content?.trim() && !said.has(name)) said.set(name, content);
  }
  const title = /<title(?:\s[^>]*)?>([\s\S]*?)<\/title\s*>/i.exec(source)?.[1];
  const picture = said.get("og:image:secure_url") ?? said.get("og:image") ?? said.get("og:image:url") ?? said.get("twitter:image");
  let shown: string | undefined;
  try { shown = picture && safeWebUrl(new URL(picture.trim(), address).href)?.href; } catch { /* no address: no picture */ }
  // What readStartTag gave is decoded already.
  const plain = (value: string | undefined, most: number) => words(value?.replace(/&/g, "&amp;"), most);
  const head: PageHead = {};
  const [name, about] = [plain(said.get("og:title") ?? said.get("twitter:title"), 200) ?? words(title, 200),
    plain(said.get("og:description") ?? said.get("description") ?? said.get("twitter:description"), 300)];
  if (name) head.title = name;
  if (about) head.description = about;
  if (shown) head.picture = shown;
  return head;
}
