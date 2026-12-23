import { phoneHistory } from "./phone-history.ts";

type Closable = Pick<HTMLDialogElement, "dispatchEvent" | "close">;

/** Closes a dialog as Escape does: it may refuse, while it saves, or only step back inside. */
export function cancelDialog(dialog: Closable): void {
  if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
}

/**
 * One press of the phone's Back button, for the app, where no browser stands
 * between: what is open on top closes first, then the screens go back the way
 * they came. False on Home with nothing open, where Back leaves the app.
 */
export function phoneBack(): boolean {
  const history = phoneHistory();
  if (!history.layered()) {
    const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog:modal");
    const top = dialogs[dialogs.length - 1];
    if (top) { cancelDialog(top); return true; }
  }
  if (!history.canStep()) return false;
  window.history.back();
  return true;
}
