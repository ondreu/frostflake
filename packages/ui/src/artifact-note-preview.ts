/**
 * The first lines of a note as plain text, for a card. Read-only and pure:
 * frontmatter, comments, code, embeds and Markdown marks are left out.
 */
export function plainNotePreview(source: string, title = "", limit = 480, lines = 6): string {
  const body = source.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, "")
    .replace(/<!--[\s\S]*?-->/g, "").replace(/%%[\s\S]*?%%/g, "");
  const shown: string[] = [];
  let fence = "";
  for (const raw of body.split(/\r?\n/)) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (mark && !fence) { fence = mark; continue; }
    if (fence) { if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = ""; continue; }
    const text = plainLine(raw);
    if (!text || !shown.length && text.toLocaleLowerCase() === title.toLocaleLowerCase()) continue;
    shown.push(text);
    if (shown.length >= lines) break;
  }
  const joined = shown.join("\n");
  if (joined.length <= limit) return joined;
  const cut = joined.slice(0, limit);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(" "), limit - 40)).trimEnd()}…`;
}

function plainLine(raw: string): string {
  if (/^\s*(?:\|?[\s:|-]+\|[\s:|-]*|[-*_](?:\s*[-*_]){2,})\s*$/.test(raw)) return "";
  return raw
    .replace(/^\s*(?:>\s*)+(?:\[![^\]]*\][+-]?\s*)?/, "")
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/^\s*[-*+]\s+\[[xX]\]\s+/, "☑ ").replace(/^\s*[-*+]\s+\[.\]\s+/, "☐ ")
    .replace(/^\s*[-*+]\s+/, "• ")
    .replace(/!\[\[[^\]]*\]\]|!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[\[[^\]|]*\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, (_link, target: string) => target.split("#")[0].split("/").pop() || target)
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[[(][\w-]+::[^\])]*[\])]/g, "").replace(/(^|\s)#task\b/g, "")
    .replace(/(\*\*|__|~~|==)(.+?)\1/g, "$2").replace(/(^|[\s(])[*_]([^*_]+)[*_](?=$|[\s).,!?:;])/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1").replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/^\s*\|(.*)\|\s*$/, (_row, cells: string) => cells.split("|").map((cell) => cell.trim()).filter(Boolean).join(" · "))
    .replace(/\s+/g, " ").trim();
}
