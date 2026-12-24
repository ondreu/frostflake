const QUOTE = /^ {0,3}>[ \t]?/;

/**
 * Where `token`, at byte `at` of a callout's body, stands in the callout's own
 * text, in bytes; null when it is not there as written (it runs over a line).
 */
export function calloutByte(raw: string, at: number, token: string): number | null {
  const size = (text: string) => new TextEncoder().encode(text).length;
  const lines = raw.split("\n");
  let own = size(lines[0]) + 1;
  let body = 0;
  for (const line of lines.slice(1)) {
    const quote = QUOTE.exec(line)?.[0].length ?? 0;
    const text = line.slice(quote).replace(/\r$/, "");
    const length = size(text);
    if (at < body + length) {
      const inside = new TextDecoder().decode(new TextEncoder().encode(text).subarray(at - body));
      return at >= body && token && inside.startsWith(token) ? own + quote + at - body : null;
    }
    body += length + 1;
    own += size(line) + 1;
  }
  return null;
}

/** Identifies the header in an Obsidian callout and removes one quote level. */
export function calloutSource(raw: string): { name: string; title: string; body: string; folding?: "open" | "closed" } | null {
  const [first, ...rest] = raw.split(/\r?\n/);
  const header = /^ {0,3}>[ \t]?\[!([a-z][a-z\d_-]*)\]([+-])?[ \t]*(.*)$/i.exec(first);
  if (!header) return null;
  return {
    name: header[1].toLowerCase(),
    title: header[3].trim(),
    body: rest.map((line) => line.replace(QUOTE, "")).join("\n"),
    folding: header[2] === "-" ? "closed" : header[2] === "+" ? "open" : undefined,
  };
}

/** The kinds the callout form offers; a note may name any other. */
export const CALLOUT_KINDS = ["note", "tip", "info", "success", "question", "warning", "danger", "example", "quote"] as const;

/** The callout with the parts that changed; every other line stays as it was written. */
export function withCallout(raw: string, next: { name?: string; title?: string; body?: string }): string {
  const was = calloutSource(raw);
  if (!was) return raw;
  const [first, ...rest] = raw.split("\n");
  const name = next.name ?? was.name, title = next.title?.trim() ?? was.title;
  const head = name === was.name && title === was.title ? first
    : `> [!${name}]${was.folding === "open" ? "+" : was.folding === "closed" ? "-" : ""}${title ? ` ${title}` : ""}`;
  if (next.body === undefined || next.body === was.body) return [head, ...rest].join("\n");
  const old = was.body.split("\n"), lines = next.body.split("\n");
  let start = 0, end = 0;
  while (start < rest.length && start < lines.length && old[start] === lines[start]) start++;
  while (end < rest.length - start && end < lines.length - start && old[old.length - 1 - end] === lines[lines.length - 1 - end]) end++;
  const fresh = lines.slice(start, lines.length - end).map((line) => line ? `> ${line}` : ">");
  return [head, ...rest.slice(0, start), ...fresh, ...rest.slice(rest.length - end)].join("\n");
}
