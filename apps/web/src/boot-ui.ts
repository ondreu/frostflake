// The first paint before the app's JavaScript is ready. index.html contains
// the same shell markup inline so it paints with the HTML; this module only
// updates its plain progress label and hides it once the app has rendered.

import { t } from "../../../packages/ui/src/i18n.ts";

export type BootStage = "loading" | "creating" | "starters" | "ready" | "error";

const LABELS: Record<BootStage, () => string> = {
  loading: () => t("app.boot.loading", "Loading Frostflake…"),
  creating: () => t("welcome.create.progress", "Creating your notebook…"),
  starters: () => t("welcome.starter.progress", "Adding starter notes…"),
  ready: () => t("welcome.ready.progress", "Almost ready"),
  error: () => t("app.boot.error", "Could not open Frostflake. Try again."),
};

const WIDTHS: Record<BootStage, string> = {
  loading: "12%", creating: "25%", starters: "60%", ready: "92%", error: "100%",
};

let settle: () => void = () => {};
/** Resolves once the first real screen is up, or the boot has failed. */
export const bootSettled = new Promise<void>((resolve) => { settle = resolve; });

/** Shows the static shell with a step label; safe before React mounts. */
export function bootStage(stage: BootStage): void {
  performance.mark(`ff:boot:${stage}`);
  const shell = document.getElementById("boot-shell");
  if (!shell) return;
  shell.hidden = false;
  shell.removeAttribute("aria-hidden");
  shell.removeAttribute("inert");
  shell.dataset.stage = stage;
  shell.dataset.createStage = stage;
  shell.style.setProperty("--ff-progress", WIDTHS[stage]);
  const label = shell.querySelector("[data-boot-label]");
  if (label) label.textContent = LABELS[stage]();
  shell.setAttribute("role", stage === "error" ? "alert" : "status");
  let retry = shell.querySelector<HTMLButtonElement>("[data-boot-retry]");
  if (stage === "error" && !retry) {
    retry = document.createElement("button");
    retry.type = "button";
    retry.dataset.bootRetry = "";
    retry.className = "ff-boot-retry";
    retry.addEventListener("click", () => location.reload());
    shell.querySelector(".ff-boot-card")?.append(retry);
  }
  if (retry) {
    retry.textContent = t("app.boot.retry", "Try again");
    retry.hidden = stage !== "error";
  }
  if (stage === "error") settle();
}

/**
 * The app could not start (a module or the WASM core failed to load): the
 * shell turns into a readable error with a way to try again, never a
 * "Loading" screen that stays forever. The cause goes to the console only.
 */
export function bootFailed(error: unknown): void {
  bootStage("error");
  console.error("Frostflake boot failed", error);
}

/** The app has rendered: stop exposing the shell to name-based lookups. */
export function bootReady(): void {
  const shell = document.getElementById("boot-shell");
  if (!shell) return;
  shell.setAttribute("aria-hidden", "true");
  shell.setAttribute("inert", "");
}

/** Hides the shell once the first real screen has rendered. */
export function bootDone(): void {
  performance.mark("ff:boot:done");
  settle();
  bootReady();
  const shell = document.getElementById("boot-shell");
  if (!shell) return;
  shell.hidden = true;
  shell.dataset.stage = "done";
}
