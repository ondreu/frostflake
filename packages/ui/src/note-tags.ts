/** Tags from a leading YAML block: inline, flow, or block lists. */
export function tagsOf(source: string): string[] {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source);
  if (!front) return [];
  const body = front[1];
  const raw: string[] = [];
  const inline = /^tags?[ \t]*:[ \t]*(\S.*)$/m.exec(body);
  if (inline) {
    const value = inline[1].trim();
    const flow = /^\[(.*)]$/.exec(value);
    if (flow) raw.push(...flow[1].split(","));
    else raw.push(...value.split(","));
  } else {
    const block = /^tags?\s*:\s*\r?\n((?:[ \t]*-[ \t]+.*(?:\r?\n|$))+)/m.exec(body);
    if (block) for (const line of block[1].split(/\r?\n/)) {
      const item = /^[ \t]*-[ \t]+(.*)$/.exec(line);
      if (item) raw.push(item[1]);
    }
  }
  const tags = raw.map((tag) => tag.trim().replace(/^["']|["']$/g, "").replace(/^#/, ""))
    .filter((tag) => tag.length > 0 && !tag.includes(":"));
  return [...new Set(tags)].slice(0, 6);
}

/** The property a note keeps its tags in (`tags`, or `tag` where only that is there) and every tag of it, as written but for a `#`. */
export function tagProperty(properties: readonly (readonly [string, unknown])[]): { key: string; tags: string[] } {
  const named = (name: string) => properties.find(([key]) => key.toLowerCase() === name);
  const [key, value] = named("tags") ?? named("tag") ?? ["tags", null];
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(/[,\s]+/) : value === null || value === undefined ? [] : [value];
  return { key, tags: raw.filter((item) => item !== null && typeof item !== "object").map((item) => String(item).trim().replace(/^#/, "")).filter(Boolean) };
}

/** The tags in typed words: a comma ends one, and a space inside one becomes a dash, as a tag has none. */
export function typedTags(text: string): string[] {
  return text.split(",").map((tag) => tag.trim().replace(/^#+/, "").trim().replace(/\s+/g, "-")).filter(Boolean);
}
