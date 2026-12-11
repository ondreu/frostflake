import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { ImportedAttachment } from "../../../packages/ui/src/host";

/**
 * System file drops on desktop (T5b, WEB-04): Tauri gives absolute paths,
 * not file bytes, so the native side reads them (`import_paths`). What is
 * under the drop point decides the target, exactly as a board drop does on
 * the web: over a note row, that row's folder; over the explorer, that
 * folder; anywhere else, the open note (its embed is inserted by the
 * editor's `pkm-file-drop` handling in the shared UI). Drops over the
 * explorer are imported here and reported through `pkm-files-imported` so
 * the tree refreshes.
 */
export function listenForFileDrop(onImported?: (path: string) => void): () => void {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listen<{ paths: string[]; x: number; y: number }>("pkm-file-drop", async (event) => {
    if (disposed) return;
    const { paths, x, y } = event.payload;
    if (!paths.length) return;
    const target = document.elementFromPoint(x, y);
    // Over the note editor: let the editor import and insert the embed.
    const inEditor = target?.closest(".preview");
    if (inEditor) {
      window.dispatchEvent(new CustomEvent("pkm-import-paths", { detail: { paths, x, y } }));
      return;
    }
    const row = target?.closest<HTMLElement>("[data-drop-folder], button.tree-row[title]");
    const folder = row?.dataset.dropFolder
      ?? (row?.title && row.title.includes("/") ? row.title.slice(0, row.title.lastIndexOf("/")) : "");
    try {
      const imported = await invoke<ImportedAttachment[]>("import_paths", {
        request: { paths, folder },
      });
      for (const item of imported) {
        onImported?.(item.path);
        window.dispatchEvent(new CustomEvent("pkm-files-imported", { detail: item.path }));
      }
    } catch (error) {
      console.error("Could not import dropped files", error);
    }
  }).then((stop) => { if (disposed) stop(); else unlisten = stop; }, () => {});
  return () => { disposed = true; unlisten?.(); };
}
