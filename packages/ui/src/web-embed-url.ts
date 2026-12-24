// Web embeds: which URLs a frame may load, and how a raw <iframe> or a Markdown image
// becomes an embed. Self-contained (no DOM) so `node --test` runs it.

export type WebEmbedSpec = {
  /** The URL the frame loads (http or https only). */
  src: string;
  /** The address "Open in browser" opens: the URL as the note wrote it, normalized (http/https). */
  open: string;
  /** The host name shown in the embed's bar, e.g. "www.example.com". */
  host: string;
  provider: "page" | "youtube" | "x";
  /** From a raw iframe's title attribute, trimmed, at most 200 chars. */
  title?: string;
  /** From a raw iframe: "NNN" (pixels, 1..4000) or "NN%" (1..100); anything else dropped. */
  width?: string;
  height?: string;
};

type UrlCheck = { url: URL } | { refused: string };

/** Tauri serves its IPC and asset protocols from these hosts; a frame must not load them. */
const TAURI_HOSTS = new Set(["ipc.localhost", "tauri.localhost", "asset.localhost"]);

/** Parses and vets a URL a frame may load. The refusal reason is kept for iframeEmbed. */
function checkWebUrl(raw: string, appOrigin?: string): UrlCheck {
  // A protocol-relative URL is taken as https, the scheme the apps load pages with.
  let text = raw.trim();
  if (text.startsWith("//")) text = `https:${text}`;
  // Whitespace or control characters inside a URL are a sign of tricks; refuse them.
  if (/[\s\x00-\x1f\x7f]/.test(text)) return { refused: "whitespace or control character in URL" };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { refused: "not an absolute URL" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { refused: `scheme ${url.protocol}` };
  if (url.username || url.password) return { refused: "credentials in URL" };
  if (!url.hostname) return { refused: "empty host" };
  // A trailing dot names the same host ("ipc.localhost." is ipc.localhost).
  if (TAURI_HOSTS.has(url.hostname.replace(/\.$/, ""))) return { refused: "app host" };
  // Compare origins, so the app cannot be framed inside itself.
  if (appOrigin) {
    let own: string | null = null;
    try {
      own = new URL(appOrigin).origin;
    } catch {
      own = null;
    }
    const bare = (origin: string) => origin.replace(/\.(:\d+)?$/, "$1");
    if (own && bare(url.origin) === bare(own)) return { refused: "the app's own origin" };
  }
  return { url };
}

/** A URL a frame may load, or null. See checkWebUrl for what is refused and why. */
export function safeWebUrl(raw: string, appOrigin?: string): URL | null {
  const check = checkWebUrl(raw, appOrigin);
  return "url" in check ? check.url : null;
}

/** Seconds from a YouTube t/start value: "42", "42s", "1m30s", "1h2m3s"; null if unparsable or 0. */
export function youtubeSeconds(value: string): number | null {
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(value);
  if (!match || value === "") return null;
  const total = Number(match[1] ?? 0) * 3600 + Number(match[2] ?? 0) * 60 + Number(match[3] ?? 0);
  return total > 0 ? total : null;
}

const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com"]);
const NOCOOKIE_HOSTS = new Set(["youtube-nocookie.com", "www.youtube-nocookie.com"]);
const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;

/** The video ID from a YouTube URL in any of its shapes, unchecked; null if the shape is unknown. */
function youtubeId(url: URL): string | null {
  const path = url.pathname;
  if (url.hostname === "youtu.be") return /^\/([^/]+)\/?$/.exec(path)?.[1] ?? null;
  if (YOUTUBE_HOSTS.has(url.hostname)) {
    if (path === "/watch") return url.searchParams.get("v");
    return /^\/(?:shorts|embed|live)\/([^/]+)\/?$/.exec(path)?.[1] ?? null;
  }
  if (NOCOOKIE_HOSTS.has(url.hostname)) return /^\/embed\/([^/]+)\/?$/.exec(path)?.[1] ?? null;
  return null;
}

/**
 * The privacy-enhanced embed URL for a YouTube video, or null. Accepts youtube.com, www., m.,
 * music. hosts with /watch?v=ID, /shorts/ID, /embed/ID, /live/ID, and youtu.be/ID, and
 * youtube-nocookie.com/embed/ID. ID must match /^[A-Za-z0-9_-]{11}$/. Output:
 * `https://www.youtube-nocookie.com/embed/ID` plus `?start=N` when t= or start= gives N > 0.
 */
export function youtubeEmbed(url: URL): string | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const id = youtubeId(url);
  if (!id || !YOUTUBE_ID.test(id)) return null;
  // t= is the usual parameter; start= is the embed's own name for it.
  const seconds =
    youtubeSeconds(url.searchParams.get("t") ?? "") ?? youtubeSeconds(url.searchParams.get("start") ?? "");
  return `https://www.youtube-nocookie.com/embed/${id}${seconds ? `?start=${seconds}` : ""}`;
}

const X_HOSTS = new Set(["twitter.com", "www.twitter.com", "mobile.twitter.com", "x.com", "www.x.com"]);

/**
 * The embed URL for a post on X/Twitter, or null: twitter.com, x.com, mobile.twitter.com, www.
 * with /USER/status/ID (ID digits only) -> `https://platform.twitter.com/embed/Tweet.html?id=ID&dnt=true`.
 */
export function xEmbed(url: URL): string | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!X_HOSTS.has(url.hostname)) return null;
  const match = /^\/[A-Za-z0-9_]+\/status\/(\d+)\/?$/.exec(url.pathname);
  if (!match) return null;
  return `https://platform.twitter.com/embed/Tweet.html?id=${match[1]}&dnt=true`;
}

/** The embed for a checked URL: YouTube and X rewritten, everything else a plain page. */
function specForUrl(url: URL): WebEmbedSpec {
  const youtube = youtubeEmbed(url);
  if (youtube) return { src: youtube, open: url.href, host: url.hostname, provider: "youtube" };
  const x = xEmbed(url);
  if (x) return { src: x, open: url.href, host: url.hostname, provider: "x" };
  return { src: url.href, open: url.href, host: url.hostname, provider: "page" };
}

/** Any safe http(s) URL as an embed: YouTube and X rewritten, everything else provider "page". */
export function embedForUrl(raw: string, appOrigin?: string): WebEmbedSpec | null {
  const check = checkWebUrl(raw, appOrigin);
  return "url" in check ? specForUrl(check.url) : null;
}

/**
 * A Markdown image source that Obsidian embeds as a web page instead of an image: only YouTube
 * and X/Twitter. Any other URL (an image URL, or a plain page) returns null and stays an image.
 */
export function markdownImageEmbed(src: string, appOrigin?: string): WebEmbedSpec | null {
  const check = checkWebUrl(src, appOrigin);
  if (!("url" in check)) return null;
  const spec = specForUrl(check.url);
  return spec.provider === "page" ? null : spec;
}

/** Whether an address is made to stand in another page, so it is shown without asking first. */
export function isEmbedAddress(raw: string): boolean {
  const url = safeWebUrl(raw);
  if (!url) return false;
  return /^(player|embed)\./.test(url.hostname) || /(^|\/)(embed|pubembed)(\/|\.|$)/i.test(url.pathname)
    || (url.hostname === "docs.google.com" && /\/preview$/.test(url.pathname))
    || /^(1|true)$/.test(url.searchParams.get("embedded") ?? url.searchParams.get("embed") ?? "");
}

/**
 * Well-known sites whose pages refuse to stand in a frame (X-Frame-Options or
 * frame-ancestors, read on December 24, 2026). A browser never says that a
 * frame was refused, so without this list the app could only offer to try.
 */
const REFUSERS = ("google.com youtube.com github.com gitlab.com brave.com bing.com duckduckgo.com wikipedia.org facebook.com instagram.com"
  + " linkedin.com reddit.com x.com twitter.com stackoverflow.com developer.mozilla.org medium.com nytimes.com netflix.com amazon.com"
  + " notion.so spotify.com chatgpt.com claude.ai seznam.cz").split(" ");

/** Whether a site is known to refuse frames; its embed addresses still work. */
export function refusesFrames(raw: string): boolean {
  const host = safeWebUrl(raw)?.hostname;
  return !!host && !isEmbedAddress(raw) && REFUSERS.some((site) => host === site || host.endsWith(`.${site}`));
}

const ENTITY = /&(#[xX][0-9a-fA-F]+|#\d+|amp|quot|lt|gt|apos|nbsp);/g;
const NAMED_ENTITIES: Record<string, string> = { amp: "&", quot: '"', lt: "<", gt: ">", apos: "'", nbsp: " " };

/** Decodes the entities an attribute value may use. One pass, so "&amp;lt;" reads as "&lt;". */
export function decodeEntities(value: string): string {
  return value.replace(ENTITY, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

const ATTRIBUTE_NAME = /[^\s"'>/=]+/y;
const UNQUOTED_VALUE = /[^\s>]+/y;

/**
 * Reads the attributes of a start tag, from `from` (just after the tag name) to its `>`.
 * The first occurrence of a repeated attribute wins, as in HTML. Null when the tag never ends.
 */
export function readStartTag(text: string, from: number): { attrs: Map<string, string>; end: number } | null {
  const attrs = new Map<string, string>();
  let i = from;
  while (i < text.length) {
    const c = text[i];
    if (c === ">") return { attrs, end: i + 1 };
    if (/\s/.test(c) || c === "/") {
      i++;
      continue;
    }
    ATTRIBUTE_NAME.lastIndex = i;
    const nameMatch = ATTRIBUTE_NAME.exec(text);
    // A stray quote or "=" in name position: skip it so the loop always advances.
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[0].toLowerCase();
    i += nameMatch[0].length;
    let j = i;
    while (j < text.length && /\s/.test(text[j])) j++;
    if (text[j] !== "=") {
      // A bare attribute, such as `allowfullscreen`.
      if (!attrs.has(name)) attrs.set(name, "");
      continue;
    }
    j++;
    while (j < text.length && /\s/.test(text[j])) j++;
    const quote = text[j];
    let value: string;
    if (quote === '"' || quote === "'") {
      const close = text.indexOf(quote, j + 1);
      if (close === -1) return null;
      value = text.slice(j + 1, close);
      i = close + 1;
    } else {
      UNQUOTED_VALUE.lastIndex = j;
      value = UNQUOTED_VALUE.exec(text)?.[0] ?? "";
      i = j + value.length;
    }
    if (!attrs.has(name)) attrs.set(name, decodeEntities(value));
  }
  return null;
}

/** "NNN" pixels (1..4000) or "NN%" (1..100) as the embed's size; anything else is dropped. */
function frameSize(value: string | undefined): string | undefined {
  const match = /^(\d{1,4})(%?)$/.exec((value ?? "").trim());
  if (!match) return undefined;
  const n = Number(match[1]);
  if (match[2] === "%") return n >= 1 && n <= 100 ? `${n}%` : undefined;
  return n >= 1 && n <= 4000 ? `${n}` : undefined;
}

/**
 * A raw HTML block that is exactly one iframe element: optional whitespace, `<iframe ...>`,
 * optionally `</iframe>` (case-insensitive; content between the tags must be whitespace only),
 * optional whitespace. Anything else (another element, text, two iframes, a comment) -> null,
 * and the preview keeps showing the raw text. The start tag is tokenized here, without a DOM:
 * attribute names [^\s"'>/=]+, values double-quoted, single-quoted, or unquoted; entities
 * &amp; &quot; &#39; &lt; &gt; &#NN; &#xHH; decoded in values. Allowlist: src, width, height,
 * title; every other attribute (srcdoc, sandbox, allow, on*, style, name, ...) is dropped.
 * A src that safeWebUrl refuses (or no src) -> { refused: "<reason>" }.
 * Provider rewrites (YouTube, X) apply to the src too.
 */
export function iframeEmbed(
  html: string,
  appOrigin?: string,
): { embed: WebEmbedSpec } | { refused: string } | null {
  const text = html.trim();
  const opening = /^<iframe(?=[\s/>])/i.exec(text);
  if (!opening) return null;
  const tag = readStartTag(text, opening[0].length);
  if (!tag) return null;
  // Exactly one element: only an optional closing tag and whitespace may follow.
  if (!/^\s*(?:<\/iframe\s*>)?\s*$/i.test(text.slice(tag.end))) return null;

  const src = tag.attrs.get("src");
  if (src === undefined) return { refused: "no src" };
  const check = checkWebUrl(src, appOrigin);
  if ("refused" in check) return { refused: check.refused };

  const embed = specForUrl(check.url);
  const title = tag.attrs.get("title")?.trim().slice(0, 200);
  if (title) embed.title = title;
  const width = frameSize(tag.attrs.get("width"));
  if (width) embed.width = width;
  const height = frameSize(tag.attrs.get("height"));
  if (height) embed.height = height;
  return { embed };
}
