// The live blocks a text card can hold, as Markdown fences: any other program
// shows them as code, so the canvas file stays plain JSON Canvas.

import { codeOf, type Reader } from "./note-parts.ts";

/** The kinds that, alone in a card, make the card theirs. */
export type SoleFence = { kind: "tasks" | "base" | "hearth"; body: string };

/** The one live fence a card's text consists of, or null when there is anything else in it. */
export async function soleFence(host: Reader, text: string): Promise<SoleFence | null> {
  if (!/^\s*(?:`{3}|~{3})/.test(text)) return null;
  const [unit, ...others] = (await host.blocks(text)).filter(({ kind }) => kind !== "blank");
  if (others.length || unit?.kind !== "fence") return null;
  const { info, code } = codeOf(unit, text), kind = info.toLowerCase();
  return kind === "tasks" || kind === "base" || kind === "hearth" ? { kind, body: code } : null;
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
