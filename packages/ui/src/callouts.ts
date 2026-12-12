/** Identifies the header in an Obsidian callout and removes one quote level. */
export function calloutSource(raw: string): { name: string; title: string; body: string; folding?: "open" | "closed" } | null {
  const [first, ...rest] = raw.split(/\r?\n/);
  const header = /^ {0,3}>[ \t]?\[!([a-z][a-z\d_-]*)\]([+-])?[ \t]*(.*)$/i.exec(first);
  if (!header) return null;
  return {
    name: header[1].toLowerCase(),
    title: header[3].trim(),
    body: rest.map((line) => line.replace(/^ {0,3}>[ \t]?/, "")).join("\n"),
    folding: header[2] === "-" ? "closed" : header[2] === "+" ? "open" : undefined,
  };
}
