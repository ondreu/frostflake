// Boot path for the local-first web app. The static shell in index.html is
// already on screen before this module loads; the welcome screen needs no
// WASM and no editor code, so it renders first. The vault app is a lazy
// chunk, fetched only when a notebook is opened or created.

import { createRoot, type Root } from "react-dom/client";
import { openChatDisk } from "../../../packages/ui/src/ai-chat-disk.ts";
import { SettingsProvider } from "../../../packages/ui/src/settings.tsx";
import { Welcome, type VaultHost } from "../../../packages/ui/src/welcome.tsx";
import { setImportHost } from "../../../packages/ui/src/import-host.ts";
import { t } from "../../../packages/ui/src/i18n.ts";
import { webImportHost } from "./import-host.ts";
import { bootChoice, lastFolder, WELCOME_URL, type LastFolder } from "./boot-choice.ts";
import { folderAnswer, restoreDirectory } from "./directory-fs.ts";
import { VaultList } from "./vaults.ts";
import { webVaultHost } from "./vault-host.ts";
import { registerAppServiceWorker } from "./service-worker.ts";
import { bootDone, bootReady, bootStage } from "../../../packages/ui/src/boot-ui.ts";
import type { Core } from "./core.ts";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/workspace.css";
import "../../../packages/ui/src/phone.css";
import "../../../packages/ui/src/motion.css";
import "../../../packages/ui/src/movement.ts";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";

performance.mark("ff:boot:main");

const root: Root = createRoot(document.getElementById("root")!);
let corePromise: Promise<Core> | null = null;
function loadCoreOnce(): Promise<Core> {
  corePromise ??= import("./core.ts").then((module) => {
    module.sample.texts = () => import("./snowbox-files");
    return module.loadCore();
  });
  return corePromise;
}

// The notebook seed loads on demand after the first screen has painted.
const lazyCore = {
  seedPlan: async (today: string, objects?: boolean, guide?: boolean) => {
    bootStage(guide ? "starters" : "creating");
    return (await loadCoreOnce()).seedPlan(today, objects, guide);
  },
} as unknown as Core;

let mountedVault = false;
async function mountVault(): Promise<void> {
  if (mountedVault) return;
  mountedVault = true;
  registerAppServiceWorker();
  // Not before: the way to a private session goes over the welcome screen and leaves nothing.
  void openChatDisk();
  // Keep the step shown by the create flow ("Almost ready") instead of
  // replacing it with the generic loading label.
  if (document.getElementById("boot-shell")?.dataset.stage !== "ready") bootStage("loading");
  try {
    const [app, core] = await Promise.all([import("./vault-app.tsx"), loadCoreOnce()]);
    await app.startVaultApp({ root, core, onReady: () => { bootReady(); requestAnimationFrame(() => bootDone()); } });
  } catch (error) {
    bootStage("error");
    root.render(<main><h1>Frostflake</h1>
      <p role="alert">{t("app.boot.error", "Could not open Frostflake. Try again.")}</p>
      <p><a href={WELCOME_URL}>{t("app.boot.choose", "Choose a vault")}</a></p>
    </main>);
    throw error;
  }
}

const params = new URLSearchParams(location.search);
const vaults = new VaultList(localStorage);
setImportHost(webImportHost(lazyCore, vaults, (url) => location.assign(url)));

function go(url: string): void {
  const target = new URL(url, location.href);
  // Creating or opening a browser notebook stays in this document: a second
  // full load would fetch the same bundle and WASM again. Folder URLs keep
  // the existing reload, which re-checks the granted directory handle.
  if (target.searchParams.has("vault") && !target.searchParams.has("setup")) {
    bootStage("ready");
    history.replaceState(history.state, "", target);
    void mountVault();
    return;
  }
  location.assign(url);
}

const host: VaultHost = {
  ...webVaultHost(vaults, go, lazyCore),
  privateSession: () => location.assign("?mode=private"),
  onProgress: (stage) => { if (stage === "error") bootDone(); else bootStage("creating"); },
};

/**
 * Opens the folder used last. A browser may want to ask again before it lets
 * the app read a folder, and it asks only after a click; false when the
 * folder cannot be opened any more.
 */
async function reopenFolder(folder: LastFolder): Promise<boolean> {
  const kept = await restoreDirectory(folder.id);
  // The browser numbers its folders again in each page, so the name must match too.
  if (!kept || kept.name !== folder.name) return false;
  const handle = kept.handle as FileSystemDirectoryHandle & {
    queryPermission?: (options: { mode: "read" | "readwrite" }) => Promise<PermissionState>;
    requestPermission?: (options: { mode: "read" | "readwrite" }) => Promise<PermissionState>;
  };
  // As the person answered when it was first opened.
  const mode = await folderAnswer(handle) ? "readwrite" : "read";
  const show = async (edit: boolean) => {
    history.replaceState(history.state, "", `?dir=${encodeURIComponent(folder.id)}${edit ? "&write=1" : ""}`);
    await mountVault();
  };
  if ((await handle.queryPermission?.({ mode }) ?? "granted") === "granted") {
    await show(mode === "readwrite");
    return true;
  }
  root.render(<main className="reopen-folder"><h1>{folder.name}</h1>
    <p>{t("app.boot.folder", "Your browser asks again before Frostflake can read this folder.")}</p>
    <p><button type="button" className="primary" autoFocus onClick={() => void handle.requestPermission?.({ mode })
      .then(async (answer) => {
        // Editing refused, reading still allowed: the folder opens to read.
        if (answer === "granted") await show(mode === "readwrite");
        else if (await handle.queryPermission?.({ mode: "read" }) === "granted") await show(false);
      })}>{t("app.boot.openFolder", "Open the folder")}</button></p>
    <p><a href={WELCOME_URL}>{t("app.boot.choose", "Choose a vault")}</a></p>
  </main>);
  bootReady();
  requestAnimationFrame(() => bootDone());
  return true;
}

async function start(): Promise<void> {
  const choice = bootChoice(params, vaults, lastFolder(localStorage));
  if (choice.open === "vault") {
    history.replaceState(history.state, "", `?vault=${choice.id}`);
    await mountVault();
    return;
  }
  if (choice.open === "address") {
    await mountVault();
    return;
  }
  if (choice.open === "folder" && await reopenFolder(choice.folder)) return;
  root.render(<SettingsProvider>
    <Welcome host={host} onOpened={() => {}} />
  </SettingsProvider>);
  bootReady();
  performance.mark("ff:boot:welcome");
  requestAnimationFrame(() => { bootDone(); performance.mark("ff:welcome:interactive"); });
}

void start().catch((error) => {
  bootStage("error");
  root.render(<main><h1>Frostflake</h1>
    <p role="alert">{t("app.boot.error", "Could not open Frostflake. Try again.")}</p>
  </main>);
  console.error("Frostflake boot failed", error);
});