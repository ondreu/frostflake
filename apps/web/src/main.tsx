// Boot path for the local-first web app. The static shell in index.html is
// already on screen before this module loads; the welcome screen needs no
// WASM and no editor code, so it renders first. The vault app is a lazy
// chunk, fetched only when a notebook is opened or created.

import { createRoot, type Root } from "react-dom/client";
import { SettingsProvider } from "../../../packages/ui/src/settings.tsx";
import { Welcome, type VaultHost } from "../../../packages/ui/src/welcome.tsx";
import { setImportHost } from "../../../packages/ui/src/import-host.ts";
import { t } from "../../../packages/ui/src/i18n.ts";
import { webImportHost } from "./import-host.ts";
import { VaultList, requestPersistenceOnFirstGesture } from "./vaults.ts";
import { webVaultHost } from "./vault-host.ts";
import { bootDone, bootReady, bootStage } from "./boot-ui.ts";
import type { Core } from "./core.ts";
import "../../../packages/ui/src/tokens.css";
import "../../../packages/ui/src/ui.css";
import "../../../packages/ui/src/workspace.css";
import "../../../packages/ui/src/highlight.css";
import "katex/dist/katex.min.css";

performance.mark("ff:boot:main");

const root: Root = createRoot(document.getElementById("root")!);
let corePromise: Promise<Core> | null = null;
function loadCoreOnce(): Promise<Core> {
  corePromise ??= import("./core.ts").then((module) => module.loadCore());
  return corePromise;
}

// The notebook seed loads on demand after the first screen has painted.
const lazyCore = {
  seedPlan: async (today: string, objects?: boolean, starterContent?: boolean) => {
    bootStage("starters");
    return (await loadCoreOnce()).seedPlan(today, objects, starterContent);
  },
} as unknown as Core;

let mountedVault = false;
async function mountVault(): Promise<void> {
  if (mountedVault) return;
  mountedVault = true;
  // Keep the step shown by the create flow ("Almost ready") instead of
  // replacing it with the generic loading label.
  if (document.getElementById("boot-shell")?.dataset.stage !== "ready") bootStage("loading");
  try {
    const [app, core] = await Promise.all([import("./vault-app.tsx"), loadCoreOnce()]);
    await app.startVaultApp({ root, core, onReady: () => { bootReady(); requestAnimationFrame(bootDone); } });
  } catch (error) {
    bootStage("error");
    root.render(<main><h1>Frostflake</h1>
      <p role="alert">{t("app.boot.error", "Could not open Frostflake. Try again.")}</p>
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
  onProgress: (stage) => { if (stage === "error") bootDone(); else bootStage("creating"); },
};

async function start(): Promise<void> {
  // An unknown vault id still shows the welcome screen, as before.
  const requested = params.get("vault");
  if ((requested !== null && vaults.get(requested)) || params.has("dir") || params.has("store")) {
    await mountVault();
    return;
  }
  const persisted = (await navigator.storage?.persisted?.()) ?? false;
  if (!persisted) requestPersistenceOnFirstGesture(navigator.storage);
  root.render(<SettingsProvider>
    <Welcome host={host} onOpened={() => {}} storagePersisted={persisted} />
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