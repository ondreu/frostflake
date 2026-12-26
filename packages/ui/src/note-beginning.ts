// How a note begins, as Markdown to be drawn small on a card. Pure.

/** Blocks that would show as code or cost too much to draw on a card: a query, a board, a diagram. */
const LIVE = /^(tasks|base|dataview|dataviewjs|query|mermaid|artifact|csv|tsv|excalidraw|hearth|frostflake[\w-]*)\b/i;

const FRONT = /^\uFEFF?---\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;

/** The first picture the text shows, as it is written. */
export function firstPicture(source: string): string | null {
  const body = source.replace(FRONT, "").replace(/^(`{3,}|~{3,})[\s\S]*?^\1/gm, "");
  for (const [whole, embed, address] of body.matchAll(/!\[\[([^\]\r\n]+)\]\]|!\[[^\]\r\n]*\]\(<?([^)>\r\n]+?)>?(?:\s+"[^"]*")?\)/g)) {
    if (/\.(png|jpe?g|gif|webp|avif|bmp|ico|svg|tiff?|heic|heif|pdf)$/i.test((embed ?? address).split(/[|#?]/)[0]) || /^https?:/i.test(address ?? "")) return embed ? `[[${embed}]]` : whole;
  }
  return null;
}

/** The words a note begins with: without its properties, its title, its pictures and what is live in it. */
export function beginningOf(source: string, limit = 700): string {
  const out: string[] = [];
  let length = 0;
  let titled = false;
  /** The marks that close the fence we are in, and whether it is left out. */
  let fence: { mark: string; skip: boolean } | null = null;
  const text = source.replace(FRONT, "").replace(/%%[\s\S]*?%%/g, "").replace(/<!--[\s\S]*?-->/g, "");
  for (const raw of text.split(/\r?\n/)) {
    const mark = /^\s{0,3}(`{3,}|~{3,})\s*(\S*)/.exec(raw);
    if (fence) {
      if (mark && !mark[2] && mark[1].startsWith(fence.mark)) { if (!fence.skip) out.push(raw); fence = null; continue; }
      if (fence.skip) continue;
    } else if (mark) {
      fence = { mark: mark[1], skip: LIVE.test(mark[2]) };
      if (!fence.skip) out.push(raw);
      continue;
    }
    if (!fence && !titled && /^#\s+\S/.test(raw)) { titled = true; continue; }
    // A block's own name is for links to it.
    const line = fence ? raw : raw.replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "").replace(/\s+\^[\w-]+\s*$/, "");
    if (!line.trim() && !out.some((each) => each.trim())) continue;
    if (length + line.length > limit) {
      const cut = line.slice(0, Math.max(0, limit - length));
      if (length === 0 || cut.length > 60) out.push(`${cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : undefined)}…`);
      break;
    }
    out.push(line);
    length += line.length + 1;
  }
  if (fence && !fence.skip) out.push(fence.mark);
  return out.join("\n").trim();
}
