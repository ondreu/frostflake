// Writes the text of one canvas card back into its .canvas file without ever
// replacing a change made elsewhere. The file, not the canvas on screen, is
// authoritative: each try reads it and compares the card with the text the
// editor started from.
//
// Self-contained apart from type imports and canvas.ts, so
// `node --experimental-strip-types --test` runs it directly.

import { fileEdited } from "./file-dates.ts";
import { newCanvasId, parseCanvas, type Rect, type TextSize } from "./canvas.ts";
import type { CanvasChange, NoteHost, Snapshot } from "./host";

/** The card as its editor knows it: the text last read or written, its size, and where it lay. */
export type CardBase = { text: string; textSize?: TextSize; box?: Rect };

export type CardOutcome =
  /** The card holds the text. */
  | { kind: "saved"; before: Snapshot; written: Snapshot }
  /** The card changed or went away elsewhere; the text is in the new card `id`. */
  | { kind: "rescued"; id: string; before: Snapshot; written: Snapshot }
  /** The card changed or went away elsewhere; nothing was written. */
  | { kind: "blocked" };

const GAP = 40;
const NEW_CARD: Rect = { x: 0, y: 0, width: 260, height: 140 };

/**
 * Saves `text` into card `id` when the file still holds `base` there. When it
 * does not, the outside text stays as it is: with `rescue` (the editor is
 * closing) the typed text goes into a new card beside it, and without it the
 * caller keeps the editor open. Throws when the file cannot be read or written.
 */
export async function writeCardText(host: Pick<NoteHost, "readNote" | "planCanvasChanges" | "editNote">,
  path: string, id: string, text: string, base: CardBase, rescue: boolean): Promise<CardOutcome> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const before = await host.readNote(path);
    const canvas = parseCanvas(before.source);
    const node = canvas.nodes.find((item) => item.id === id);
    const ours = node?.type === "text" && (node.text === base.text || node.text === text);
    if (!ours && !rescue) return { kind: "blocked" };
    let change: CanvasChange = { op: "edit", id, text };
    let added = "";
    if (!ours) {
      const box = node ?? base.box ?? NEW_CARD;
      const { y, width, height } = box;
      const size = node?.type === "text" ? node.textSize : base.textSize;
      let x = box.x + width + GAP;
      while (canvas.nodes.some((item) => item.x === x && item.y === y)) x += GAP;
      added = newCanvasId(new Set([...canvas.nodes, ...canvas.edges].map((item) => item.id)));
      change = { op: "add", node: { id: added, type: "text", text, ...(size ? { textSize: size } : {}), x, y, width, height } };
    }
    const patch = await host.planCanvasChanges(before.source, [change]);
    try {
      const written = patch
        ? await host.editNote({ path, revision: before.revision, patches: [patch] })
        : before;
      if (patch) fileEdited(host as NoteHost, path);
      return added ? { kind: "rescued", id: added, before, written } : { kind: "saved", before, written };
    } catch (error) {
      // Someone wrote in between: read the file and compare again.
      if ((error as { kind?: string } | null)?.kind !== "conflict") throw error;
    }
  }
  throw { kind: "failed", code: "conflict", message: "The canvas keeps changing; try again." };
}
