import { t } from "./i18n.ts";
import { phoneHistory } from "./phone-history.ts";

type Closable = Pick<HTMLDialogElement, "dispatchEvent" | "close">;

/** Closes a dialog as Escape does: it may refuse, while it saves, or only step back inside. */
export function cancelDialog(dialog: Closable): void {
  if (dialog.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
}

/** How long the note that a second Back leaves the app stays, and counts. */
export const LEAVE_MS = 2_500;

/** On Home the first Back only says that another one leaves the app. `say` shows it, and is called with false when its time is over. */
export function leaveTwice(say: (shown: boolean) => void, now: () => number = () => performance.now()): () => boolean {
  let until = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return () => {
    clearTimeout(timer);
    const leaves = now() < until;
    until = leaves ? -Infinity : now() + LEAVE_MS;
    say(!leaves);
    if (!leaves) timer = setTimeout(() => say(false), LEAVE_MS);
    return leaves;
  };
}

let hint: HTMLElement | null = null;
const leaving = leaveTwice((shown) => {
  hint?.remove();
  hint = null;
  if (!shown) return;
  hint = document.createElement("div");
  hint.className = "leave-hint";
  hint.setAttribute("role", "status");
  hint.textContent = t("phone.backAgain", "Go back once more to leave the app");
  document.body.append(hint);
});

/**
 * One press of the phone's Back button, for the app, where no browser stands
 * between: what is open on top closes first, then the screens go back the way
 * they came. On Home with nothing open the second press in a row leaves the
 * app: only that one answers false.
 */
export function phoneBack(): boolean {
  const history = phoneHistory();
  if (!history.layered()) {
    const dialogs = document.querySelectorAll<HTMLDialogElement>("dialog:modal");
    const top = dialogs[dialogs.length - 1];
    if (top) { cancelDialog(top); return true; }
  }
  if (!history.canStep()) return !leaving();
  window.history.back();
  return true;
}
