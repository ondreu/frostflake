// Registers the offline shell for the local-first app only. Server mode
// installs its storage guard before this module loads and forbids service
// workers, so it never reaches here.
import { t } from "../../../packages/ui/src/i18n.ts";

/** Injected by the worker when a complete new build is cached. */
const UPDATE_MESSAGE = "FF_UPDATE_AVAILABLE";

function showUpdateNotice(): void {
  if (document.querySelector("[data-update-notice]")) return;
  const banner = document.createElement("div");
  banner.className = "update-notice";
  banner.dataset.updateNotice = "";
  banner.setAttribute("role", "status");
  const message = document.createElement("span");
  message.textContent = t("app.updateAvailable", "New version available.");
  const reload = document.createElement("button");
  reload.type = "button";
  reload.textContent = t("app.reload", "Reload");
  // A note can be open with unsaved text: the user decides when to reload.
  reload.addEventListener("click", () => location.reload());
  banner.append(message, reload);
  document.body.append(banner);
}

const RELOADED = "ff-update-reload";

/** Nothing was touched yet, so the page can start again as the new build. Once, or a broken deploy would go round. */
function startsAgain(touched: boolean): boolean {
  try {
    if (touched || sessionStorage.getItem(RELOADED)) return false;
    sessionStorage.setItem(RELOADED, "1");
  } catch { return false; }
  location.reload();
  return true;
}

export function registerAppServiceWorker(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  let touched = false;
  for (const kind of ["pointerdown", "keydown"]) window.addEventListener(kind, () => { touched = true; }, { capture: true, once: true, passive: true });
  const script = new URL("sw.js", document.baseURI);
  const scope = new URL(".", document.baseURI).href;
  void navigator.serviceWorker.register(script.href, { scope }).then(async (registration) => {
    await navigator.serviceWorker.ready;
    const check = () => {
      if (navigator.onLine) void registration.active?.postMessage({ type: "FF_CHECK_UPDATE" });
    };
    check();
    window.addEventListener("online", check);
    navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
      if (event.data?.type === UPDATE_MESSAGE && !startsAgain(touched)) showUpdateNotice();
    });
  }).catch(() => {
    // The online app still works without a worker; offline needs registration.
  });
}
