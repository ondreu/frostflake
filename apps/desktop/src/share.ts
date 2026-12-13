import { invoke } from "@tauri-apps/api/core";

/**
 * Android delivers shared text as a `pkm-share` event from the activity.
 * The backend saves it as a note at the vault root and returns its path; the
 * editor then opens that path, so sharing lands in the app where the user
 * can continue editing.
 *
 * Shared files arrive as `pkm-share-files`: a JSON array of
 * `{name, bytesBase64}` (or `{name, skipped}` for a file over the import
 * cap). The backend imports them like a paste and opens a note linking
 * them; skipped names are reported, never silently dropped.
 */
export function listenForSharedText(open: (path: string) => void): () => void {
  const onShare = (event: Event) => {
    const text = (event as CustomEvent<string>).detail;
    if (typeof text !== "string" || !text.trim()) return;
    void invoke<string>("save_shared_text", { text }).then(open, (error) => {
      console.error("Could not save shared text", error);
    });
  };
  const onFiles = (event: Event) => {
    const detail = (event as CustomEvent<string>).detail;
    let files: { name: string; bytesBase64?: string; skipped?: string }[];
    try {
      files = JSON.parse(detail) as typeof files;
    } catch {
      return;
    }
    const usable = files.filter((file) => file.bytesBase64 !== undefined);
    const skipped = files.filter((file) => file.skipped !== undefined);
    if (!usable.length && !skipped.length) return;
    if (!usable.length) {
      console.error("Shared files were too large to import", skipped.map((file) => file.name));
      return;
    }
    void invoke<string>("save_shared_files", {
      files: usable.map((file) => ({ path: file.name, bytesBase64: file.bytesBase64 })),
    }).then((path) => {
      open(path);
      if (skipped.length) {
        console.error("Some shared files were skipped", skipped.map((file) => file.name));
      }
    }, (error) => {
      console.error("Could not save shared files", error);
    });
  };
  window.addEventListener("pkm-share", onShare);
  window.addEventListener("pkm-share-files", onFiles);
  return () => {
    window.removeEventListener("pkm-share", onShare);
    window.removeEventListener("pkm-share-files", onFiles);
  };
}
