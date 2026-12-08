import { invoke } from "@tauri-apps/api/core";

/**
 * Android delivers shared text as a `pkm-share` event from the activity.
 * The backend saves it as a note at the vault root and returns its path; the
 * editor then opens that path, so sharing lands in the app where the user
 * can continue editing.
 */
export function listenForSharedText(open: (path: string) => void): () => void {
  const onShare = (event: Event) => {
    const text = (event as CustomEvent<string>).detail;
    if (typeof text !== "string" || !text.trim()) return;
    void invoke<string>("save_shared_text", { text }).then(open, (error) => {
      console.error("Could not save shared text", error);
    });
  };
  window.addEventListener("pkm-share", onShare);
  return () => window.removeEventListener("pkm-share", onShare);
}
