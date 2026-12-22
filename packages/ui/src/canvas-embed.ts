// The live blocks a text card can hold, as Markdown fences: any other program
// shows them as code, so the canvas file stays plain JSON Canvas.

/** The kinds that, alone in a card, make the card theirs. */
export type SoleFence = { kind: "tasks" | "base" | "hearth"; body: string };

/** The one live fence a card's text consists of, or null when there is anything else in it. */
export function soleFence(text: string): SoleFence | null {
  const found = /^\s*(`{3,}|~{3,})[ \t]*(tasks|base|hearth)[ \t]*\r?\n([\s\S]*?)(?:\r?\n)?\1[ \t]*\s*$/i.exec(text);
  if (!found || found[3].split(/\r?\n/).some((line) => line.trimStart().startsWith(found[1]))) return null;
  return { kind: found[2].toLowerCase() as SoleFence["kind"], body: found[3].replace(/\r/g, "") };
}

/** A card of the user's Hearth: its id, then its name for whoever reads the file elsewhere. */
export function hearthFence(info: string, code: string): { id: string; title: string } | null {
  if (info.trim().toLowerCase() !== "hearth") return null;
  const [id = "", title = ""] = code.split(/\r?\n/).map((line) => line.trim());
  return id ? { id, title } : null;
}

export const hearthText = (card: { id: string; title: string }) =>
  `\`\`\`hearth\n${card.id}\n${card.title.replace(/`/g, "").replace(/\s+/g, " ").trim()}\n\`\`\``;
/** Every open task of the vault, the soonest first. */
export const TASKS_TEXT = "```tasks\nnot done\nsort by due\n```";

/** How large a new card for a file starts, by what the file shows. */
export function fileCardSize(path: string): { width: number; height: number } {
  if (/\.(base|csv|tsv)$/i.test(path)) return { width: 640, height: 400 };
  if (/\.(mp3|wav|m4a|ogg|oga|opus|flac|aac)$/i.test(path)) return { width: 400, height: 120 };
  if (/\.pdf$/i.test(path)) return { width: 480, height: 600 };
  if (/\.(png|jpe?g|gif|webp|avif|svg|bmp|mp4|webm|mov|m4v|canvas|excalidraw(\.md)?)$/i.test(path)) return { width: 400, height: 300 };
  return { width: 400, height: 400 };
}
