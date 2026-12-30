// Registers the offline shell for the local-first app only. Server mode
// installs its storage guard before this module loads and forbids service
// workers, so it never reaches here.
import { setUpdateHost, type UpdateView } from "../../../packages/ui/src/app-update.ts";
import { LIST_KEY } from "./vaults.ts";
import { watchUpdateNotice } from "../../../packages/ui/src/update-notice.ts";

declare const __APP_VERSION__: string;
type Found = "current" | "new" | "failed";

/** Injected by the worker when a complete new build is cached. */
const UPDATE_MESSAGE = "FF_UPDATE_AVAILABLE";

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

/** Whether this browser has a notebook, or the app itself, from before. */
export function appWasUsed(): boolean {
  try {
    return !!navigator.serviceWorker?.controller || localStorage.getItem(LIST_KEY) !== null;
  } catch { return false; }
}

let registered = false;

/** Once for each page: where the app was used before, else when the first notebook opens. */
export function registerAppServiceWorker(): void {
  if (registered || !import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  registered = true;
  let touched = false;
  for (const kind of ["pointerdown", "keydown"]) window.addEventListener(kind, () => { touched = true; }, { capture: true, once: true, passive: true });
  let view: UpdateView = {
    way: "web", version: __APP_VERSION__, channel: "nightly", automatic: true, phase: "idle",
    ready: null, coming: null, percent: null, newest: null, trouble: null, changes: null,
  };
  const watching = new Set<() => void>();
  const say = (change: Partial<UpdateView>) => { view = { ...view, ...change }; for (const changed of [...watching]) changed(); };
  let look = async () => say({ trouble: "unreachable" });
  setUpdateHost({
    view: () => view,
    watch: (changed) => { watching.add(changed); return () => { watching.delete(changed); }; },
    look: () => look(),
    restart: async () => {
      location.reload();
      // The page is on its way out; nothing may be typed into it any more.
      await new Promise(() => {});
    },
  });
  watchUpdateNotice();
  const script = new URL("sw.js", document.baseURI);
  const scope = new URL(".", document.baseURI).href;
  void navigator.serviceWorker.register(script.href, { scope }).then(async (registration) => {
    await navigator.serviceWorker.ready;
    let looked = 0;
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
      // Its notice waits for the person's word: a note can be open.
      if (!startsAgain(touched)) say({ ready: { version: "", notes: "" }, trouble: null });
    });
    look = async () => {
      const worker = registration.active;
      if (view.ready || view.phase !== "idle") return;
      if (!worker) { say({ trouble: "unreachable" }); return; }
      looked = Date.now();
      say({ phase: "looking", trouble: null, newest: null });
      const { port1, port2 } = new MessageChannel();
      const answer = await new Promise<Found>((resolve) => {
        const patience = setTimeout(() => resolve("failed"), ANSWER_MS);
        port1.onmessage = (event: MessageEvent<Found>) => { clearTimeout(patience); resolve(event.data); };
        worker.postMessage({ type: "FF_CHECK_UPDATE" }, [port2]);
      });
      port1.close();
      say({
        phase: "idle",
        ...(view.ready ? {} : answer === "new" ? { ready: { version: "", notes: "" } } : answer === "current" ? { newest: view.version } : { trouble: "unreachable" }),
      });
    };
  }).catch(() => {
    // The online app still works without a worker; offline needs registration.
  });
}
