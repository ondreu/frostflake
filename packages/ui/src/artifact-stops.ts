// Why an artifact is not running, in words. The user reads this on the card and
// the assistant gets the same text, so nothing ever just says "Stopped".
import type { StopReason } from "./artifact-runs.ts";
import { t } from "./i18n.ts";

export function stopText(reason: StopReason, detail = ""): string {
  switch (reason) {
    case "timeout": return t("artifact.stop.timeout", "Stopped: its code worked for 5 seconds without a pause.");
    case "too-large": return t("artifact.stop.tooLarge", "Stopped: the page is larger than 2 MB.");
    case "sandbox": return t("artifact.stop.sandbox", "Stopped: the sandbox it runs in could not start.");
    case "revoked": return t("artifact.stop.revoked", "Stopped: its permission to run was taken back.");
    case "unresponsive": return t("artifact.stop.unresponsive", "Stopped: it did not answer for 5 seconds.");
    default: return t("artifact.stop.error", "Stopped by an error in its code: {detail}", { detail: detail.slice(0, 300) || t("artifact.stop.unknown", "it gave no reason") });
  }
}
