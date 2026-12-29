// The one small notice about a new version, in every app. Plain DOM: the web
// app's own script shows it before, and whatever, the page draws.
import { startText, startUpdate, tellsOfTrouble, troubleText, updateHost, type UpdateHost } from "./app-update.ts";
import { t } from "./i18n.ts";
import { watchTyping } from "./leave-safely.ts";

const LATER = "ff-update-later";
/** What was put off, until the app starts again: the page may load anew when another vault opens. */
const later = (): string[] => {
  try { return JSON.parse(sessionStorage.getItem(LATER) ?? "[]") as string[]; } catch { return []; }
};
function putOff(what: string): void {
  try { sessionStorage.setItem(LATER, JSON.stringify([...later(), what])); } catch { /* it comes back with the next page */ }
}

/** What the notice is about now, or null. */
export function noticeOf(host: UpdateHost, off: readonly string[]): { id: string; text: string; start: boolean } | null {
  const { phase, ready, trouble } = host.view();
  if (ready && phase !== "restarting") {
    const id = `ready ${ready.version}`;
    if (!off.includes(id)) return { id, text: t("update.ready", "Update ready"), start: true };
  }
  if (trouble && tellsOfTrouble(trouble)) {
    const id = `trouble ${trouble}`;
    if (!off.includes(id)) return { id, text: troubleText(trouble), start: false };
  }
  return null;
}

function button(text: string, name: string, press: () => void): HTMLButtonElement {
  const made = document.createElement("button");
  made.type = "button";
  made.className = name;
  made.textContent = text;
  made.addEventListener("click", press);
  return made;
}

export function watchUpdateNotice(): void {
  const host = updateHost();
  if (!host) return;
  watchTyping(document);
  let shown: HTMLElement | null = null;
  /** A restart from this notice is on its way: the notice stays, to say why when it does not happen. */
  let starting = false;
  const put = () => {
    if (starting) return;
    const notice = noticeOf(host, later());
    if (!notice) { shown?.remove(); shown = null; return; }
    if (shown?.dataset.updateNotice === notice.id) return;
    shown?.remove();
    const banner = shown = document.createElement("div");
    banner.className = "update-notice";
    banner.dataset.updateNotice = notice.id;
    banner.setAttribute("role", "status");
    const message = document.createElement("span");
    message.textContent = notice.text;
    const actions = document.createElement("div");
    const close = button(notice.start ? t("update.later", "Later") : t("common.close", "Close"), "secondary", () => { putOff(notice.id); put(); });
    if (notice.start) {
      const start = button(startText(host.view().way), "primary", () => {
        starting = start.disabled = close.disabled = true;
        message.textContent = t("update.saving", "Saving everything…");
        void startUpdate(host).catch(() => troubleText("failed")).then((reason) => {
          starting = start.disabled = close.disabled = false;
          message.textContent = reason || notice.text;
          put();
        });
      });
      actions.append(start);
    }
    actions.append(close);
    banner.append(message, actions);
    document.body.append(banner);
  };
  host.watch(put);
  put();
}
