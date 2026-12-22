// Registers the offline shell for the local-first app only. Server mode
// installs its storage guard before this module loads and forbids service
// workers, so it never reaches here.
import { t } from "../../../packages/ui/src/i18n.ts";
import { bootSettled } from "./boot-ui.ts";

/** The worker is installed by then even when the boot never settles. */
const REGISTER_AT_LATEST_MS = 15_000;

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

/**
 * Registers the worker once the first screen is up. Its install downloads the
 * whole app for offline use, several times what the first screen needs; started
 * with the page, it took bandwidth from that screen on a slow connection. A
 * failed boot registers it too: a fixed build arrives through its check.
 */
export async function registerAppServiceWorker(): Promise<void> {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  await Promise.race([bootSettled, new Promise((resolve) => setTimeout(resolve, REGISTER_AT_LATEST_MS))]);
  performance.mark("ff:sw:register");
  const script = new URL("sw.js", document.baseURI);
  const scope = new URL(".", document.baseURI).href;
  await navigator.serviceWorker.register(script.href, { scope }).then(async (registration) => {
    await navigator.serviceWorker.ready;
    const check = () => {
      if (navigator.onLine) void registration.active?.postMessage({ type: "FF_CHECK_UPDATE" });
    };
    check();
    window.addEventListener("online", check);
    navigator.serviceWorker.addEventListener("message", (event: MessageEvent) => {
      if (event.data?.type === UPDATE_MESSAGE) showUpdateNotice();
    });
  }).catch(() => {
    // The online app still works without a worker; offline needs registration.
  });
}
