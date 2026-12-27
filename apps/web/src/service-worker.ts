// Registers the offline shell for the local-first app only. Server mode
// installs its storage guard before this module loads and forbids service
// workers, so it never reaches here.
import { setUpdateLook, type UpdateAnswer } from "../../../packages/ui/src/app-update.ts";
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

/** A tab may stay open for weeks: it looks again this often, and when someone comes back to it after the second. */
const LOOK_EVERY = 60 * 60_000;
const LOOK_AGAIN = 10 * 60_000;
/** The new version is downloaded whole before the worker answers. */
const ANSWER_MS = 120_000;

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
    let looked = 0;
    /** A newer version is in the cache, and this page is still the old one. */
    let waiting = false;
    const check = () => {
      if (!navigator.onLine) return;
      looked = Date.now();
      registration.active?.postMessage({ type: "FF_CHECK_UPDATE" });
    };
    check();
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && Date.now() - looked > LOOK_AGAIN) check();
    });
    setInterval(check, LOOK_EVERY);
    navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
      if (event.data?.type !== UPDATE_MESSAGE) return;
      waiting = true;
      if (!startsAgain(touched)) showUpdateNotice();
    });
    setUpdateLook(async () => {
      if (waiting) return "new";
      const worker = registration.active;
      if (!worker) return "failed";
      looked = Date.now();
      const { port1, port2 } = new MessageChannel();
      const answer = await new Promise<UpdateAnswer>((resolve) => {
        const patience = setTimeout(() => resolve("failed"), ANSWER_MS);
        port1.onmessage = (event: MessageEvent<UpdateAnswer>) => { clearTimeout(patience); resolve(event.data); };
        worker.postMessage({ type: "FF_CHECK_UPDATE" }, [port2]);
      });
      port1.close();
      return waiting ? "new" : answer;
    });
  }).catch(() => {
    // The online app still works without a worker; offline needs registration.
  });
}
