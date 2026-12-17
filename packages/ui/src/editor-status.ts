/** View flags that decide where the workspace status line is rendered. */
export type WorkspaceStatusView = {
  noteShown: boolean;
  attachmentShown: boolean;
  baseShown: boolean;
  overlayShown: boolean;
  trashShown: boolean;
};

/**
 * The document header owns the single status line. A view that already shows
 * status in its own body (Trash) must not repeat the same text a second time.
 */
export function showBodyStatus(view: WorkspaceStatusView): boolean {
  return !view.noteShown && !view.attachmentShown && !view.baseShown
    && !view.overlayShown && !view.trashShown;
}
