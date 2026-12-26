// Web research for the chat: search, and read a page. The AI may open only
// addresses that a search returned or that the user typed, never one it made
// up: an invented address could carry note text out in its query string.
import { readAiConfig, readAiKey, loadAiKey, addressOf, noteAiStatus, type AiConfig, type AiSearcher } from "./ai-config.ts";
import type { NoteHost } from "./host.ts";

export type Found = { title: string; url: string; excerpt: string };
export type SearchAnswer = { results: Found[]; answer?: string };
type Fetch = typeof fetch;

export const SEARCHERS: Record<AiSearcher, { name: string; host: string; key: boolean }> = {
  basic: { name: "DuckDuckGo and Wikipedia", host: "duckduckgo.com and wikipedia.org", key: false },
  tavily: { name: "Tavily", host: "api.tavily.com", key: true },
  exa: { name: "Exa", host: "api.exa.ai", key: true },
  searxng: { name: "SearXNG", host: "", key: false },
  anthropic: { name: "Anthropic web search", host: "", key: false },
};

/** Whom the question goes to, as the card names it. */
export function searchHost(config: AiConfig): string {
  if (config.searcher === "searxng" || config.searcher === "anthropic") {
    const url = config.searcher === "searxng" ? config.searchUrl : config.baseUrl;
    try { return new URL(url).host; } catch { return url; }
  }
  return SEARCHERS[config.searcher].host;
}

/** Whether the chosen search can work: its key or address is there. */
export function searchReady(config: AiConfig = readAiConfig(), hasKey = !!readAiKey("search")): boolean {
  if (config.searchMode === "off") return false;
  if (config.searcher === "searxng") return /^https?:\/\//.test(config.searchUrl);
  if (config.searcher === "anthropic") return config.provider === "anthropic";
  return !SEARCHERS[config.searcher].key || hasKey;
}

const text = (value: unknown, limit: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";

async function json(run: Fetch, url: string, init: RequestInit, who: string): Promise<any> {
  let response: Response;
  try { response = await run(url, { credentials: "omit", referrerPolicy: "no-referrer", ...init }); } catch (error) {
    if ((error as Error)?.name === "AbortError") throw error;
    throw new Error(`${who} could not be reached.`);
  }
  // The body of a refusal is never shown: a service can repeat the key in it.
  if (!response.ok) throw Object.assign(new Error(response.status === 401 || response.status === 403 ? `${who} refused the key or this app.`
    : response.status === 429 ? `${who} says there were too many searches. Try again later.` : `${who} answered with an error (${response.status}).`), { status: response.status });
  return response.json().catch(() => { throw new Error(`${who} sent an answer this app cannot read.`); });
}

const post = (body: unknown, headers: Record<string, string>, signal?: AbortSignal): RequestInit =>
  ({ method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), signal });

/** One question to the Anthropic API that uses its own web tool, apart from the conversation: only the question goes along. */
async function anthropicTool(run: Fetch, config: AiConfig, tools: { type: string; name: string }[], ask: string, signal?: AbortSignal): Promise<any[]> {
  await loadAiKey();
  let last: unknown;
  // The newer tool first; a model that does not know it answers 400, and the older one is asked for.
  for (const tool of tools) {
    try {
      const body = await json(run, `${addressOf(config.baseUrl)}/v1/messages`, post({
        model: config.model, max_tokens: 4096, tools: [{ ...tool, max_uses: 3 }], messages: [{ role: "user", content: ask }],
      }, { "x-api-key": readAiKey("provider", config), "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" }, signal), "The provider");
      return Array.isArray(body?.content) ? body.content : [];
    } catch (error) {
      last = error;
      if ((error as { status?: number }).status !== 400) throw error;
    }
  }
  throw last;
}

export async function searchWeb(query: string, config: AiConfig = readAiConfig(), options: { signal?: AbortSignal; fetch?: Fetch } = {}): Promise<SearchAnswer> {
  const run = options.fetch ?? globalThis.fetch.bind(globalThis);
  const { signal } = options;
  const q = query.replace(/\s+/g, " ").trim().slice(0, 300);
  if (!q) throw new Error("The search is empty.");
  await loadAiKey("search");
  const key = readAiKey("search");
  let out: SearchAnswer;
  switch (config.searcher) {
    case "tavily": {
      const body = await json(run, "https://api.tavily.com/search", post({ query: q, max_results: 8 }, { authorization: `Bearer ${key}` }, signal), "Tavily");
      out = { results: list(body.results, "content") };
      break;
    }
    case "exa": {
      const body = await json(run, "https://api.exa.ai/search", post({ query: q, numResults: 8, contents: { highlights: true } }, { "x-api-key": key }, signal), "Exa");
      out = { results: list((Array.isArray(body.results) ? body.results : []).map((item: any) => ({ ...item, content: (item?.highlights ?? []).join(" … ") || item?.summary })), "content") };
      break;
    }
    case "searxng": {
      const url = new URL("search", `${addressOf(config.searchUrl)}/`);
      url.search = new URLSearchParams({ q, format: "json" }).toString();
      out = { results: list((await json(run, url.href, { signal }, "SearXNG")).results, "content") };
      break;
    }
    case "anthropic": {
      const blocks = await anthropicTool(run, config, [{ type: "web_search_20260318", name: "web_search" }, { type: "web_search_20250305", name: "web_search" }],
        `Search the web and report in a few sentences what you find: ${q}`, signal);
      const results = blocks.filter((block) => block?.type === "web_search_tool_result" && Array.isArray(block.content)).flatMap((block) => list(block.content, "page_age"));
      out = { results, answer: blocks.filter((block) => block?.type === "text").map((block) => block.text).join("").slice(0, 4000) };
      if (!results.length && !out.answer) throw new Error("The provider's web search returned nothing.");
      break;
    }
    default: out = await basicSearch(run, q, signal);
  }
  noteAiStatus({ searched: Date.now() });
  const seen = new Set<string>();
  return { ...out, results: out.results.filter(({ url }) => !seen.has(url) && seen.add(url)).slice(0, 8) };
}

function list(items: unknown, excerpt: string): Found[] {
  return (Array.isArray(items) ? items : []).flatMap((item: any) => webUrl(item?.url)
    ? [{ title: text(item.title, 200) || item.url, url: webUrl(item.url)!, excerpt: text(item[excerpt], 600) }] : []);
}

/** Without a key: DuckDuckGo's short answers and Wikipedia. */
async function basicSearch(run: Fetch, q: string, signal?: AbortSignal): Promise<SearchAnswer> {
  const duck = `https://api.duckduckgo.com/?${new URLSearchParams({ q, format: "json", no_html: "1", skip_disambig: "1" })}`;
  const wiki = `https://en.wikipedia.org/w/api.php?${new URLSearchParams({ action: "query", generator: "search", gsrsearch: q, gsrlimit: "5",
    prop: "extracts|info", exintro: "1", explaintext: "1", exchars: "500", exlimit: "5", inprop: "url", format: "json", formatversion: "2", origin: "*" })}`;
  const [short, pages] = await Promise.allSettled([json(run, duck, { signal }, "DuckDuckGo"), json(run, wiki, { signal }, "Wikipedia")]);
  if (short.status === "rejected" && pages.status === "rejected") throw short.reason;
  const results: Found[] = [];
  let answer: string | undefined;
  if (short.status === "fulfilled") {
    const body = short.value;
    answer = text(body.Answer, 500) || undefined;
    if (body.AbstractText && webUrl(body.AbstractURL)) results.push({ title: text(body.Heading, 200), url: webUrl(body.AbstractURL)!, excerpt: text(body.AbstractText, 600) });
    results.push(...list((body.RelatedTopics ?? []).slice(0, 4).map((item: any) => ({ url: item?.FirstURL, title: item?.Text, content: item?.Text })), "content"));
  }
  if (pages.status === "fulfilled") {
    const found = [...pages.value?.query?.pages ?? []].sort((a: any, b: any) => a.index - b.index);
    results.push(...list(found.map((page: any) => ({ url: page.fullurl, title: page.title, content: page.extract })), "content"));
  }
  return { results, answer };
}

/** A plain http(s) address without a user name, normalised; null for anything else. */
export function webUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url.href;
  } catch { return null; }
}

/** The addresses the user typed in a message. */
export function urlsIn(message: string): string[] {
  return [...message.matchAll(/https?:\/\/[^\s<>"'`]+/gi)].flatMap(([found]) => {
    // A sentence's own punctuation is not part of the address.
    let url = found.replace(/[.,;:!?*_]+$/, "");
    while (url.endsWith(")") && url.split(")").length > url.split("(").length) url = url.slice(0, -1).replace(/[.,;:!?]+$/, "");
    return webUrl(url) ?? [];
  });
}

const PAGE_LIMIT = 20_000;

/** The readable text of a page. `allowed` decides which addresses may be opened. */
export async function readPage(host: NoteHost, address: string, allowed: ReadonlySet<string>, config: AiConfig = readAiConfig(),
  options: { signal?: AbortSignal; fetch?: Fetch } = {}): Promise<{ url: string; title: string; text: string }> {
  const url = webUrl(address);
  if (!url || !allowed.has(url)) throw new Error("Only pages from a search result, or an address the user wrote, can be opened.");
  const run = options.fetch ?? globalThis.fetch.bind(globalThis);
  const { signal } = options;
  const cut = (title: string, body: string) => {
    if (!body.trim()) throw new Error("The page has no text to read.");
    return { url, title: title.slice(0, 200) || url, text: body.length > PAGE_LIMIT ? `${body.slice(0, PAGE_LIMIT)}\n[…cut]` : body };
  };
  await loadAiKey("search");
  const key = readAiKey("search");
  if (host.fetchPage) {
    const page = await host.fetchPage(url);
    const { cleanPage } = await import("./ai-clean-page.ts");
    const clean = cleanPage(page.html, page.url);
    return cut(clean.title, clean.text);
  }
  const wiki = /^https:\/\/([a-z-]+)\.(?:m\.)?wikipedia\.org\/wiki\/([^?]+)$/.exec(url);
  if (wiki) {
    const body = await json(run, `https://${wiki[1]}.wikipedia.org/w/api.php?${new URLSearchParams({ action: "query", titles: decodeURIComponent(wiki[2]), prop: "extracts",
      explaintext: "1", redirects: "1", format: "json", formatversion: "2", origin: "*" })}`, { signal }, "Wikipedia");
    const page = body?.query?.pages?.[0];
    return cut(text(page?.title, 200), String(page?.extract ?? ""));
  }
  if (config.searcher === "tavily" && key) {
    const body = await json(run, "https://api.tavily.com/extract", post({ urls: [url], format: "markdown" }, { authorization: `Bearer ${key}` }, signal), "Tavily");
    return cut("", String(body?.results?.[0]?.raw_content ?? ""));
  }
  if (config.searcher === "exa" && key) {
    const body = await json(run, "https://api.exa.ai/contents", post({ urls: [url], text: true }, { "x-api-key": key }, signal), "Exa");
    return cut(text(body?.results?.[0]?.title, 200), String(body?.results?.[0]?.text ?? ""));
  }
  if (config.searcher === "anthropic" && config.provider === "anthropic") {
    const blocks = await anthropicTool(run, config, [{ type: "web_fetch_20260318", name: "web_fetch" }, { type: "web_fetch_20250910", name: "web_fetch" }],
      `Fetch ${url} and answer only "done".`, signal);
    const page = blocks.find((block) => block?.type === "web_fetch_tool_result")?.content;
    return cut(text(page?.content?.title, 200), String(page?.content?.source?.data ?? ""));
  }
  throw new Error("A browser may not open other sites' pages. Use what the search result says, or tell the user that reading pages needs the desktop app or a search service with a key.");
}
