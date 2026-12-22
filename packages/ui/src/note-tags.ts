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
