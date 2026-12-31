// The way back from a restored version. Self-contained so `node --test` runs it.

import type { NoteHost, Snapshot } from "./host";
import { t } from "./i18n.ts";
import { utf8Length } from "./units.ts";

/** Puts back, byte for byte, the text a restored version took the place of. Written only over the restored text: a later edit is a conflict. */
export function undoRestore(host: Pick<NoteHost, "editNote">, restored: Snapshot, before: Snapshot): Promise<Snapshot> {
  return host.editNote({ path: restored.path, revision: restored.revision,
    patches: [{ startByte: 0, endByte: utf8Length(restored.source), replacement: before.source }] });
}

export const restoreUndoProblem = (problem: unknown): string | null =>
  (problem as { kind?: string } | null)?.kind === "conflict"
    ? t("history.undoChanged", "The file was changed after the restore, so nothing was undone. How it was before is in the version history.")
    : null;
