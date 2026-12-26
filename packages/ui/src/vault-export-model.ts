import { t } from "./i18n.ts";

// "Export my vault" (Settings → Vault): its words and its file name.

export type ExportProgress = { files: number; totalFiles: number; bytes: number; totalBytes: number; /** It is written and being read back. */ checking: boolean };
/** What the ZIP holds, once it has been read back, and what was left out. */
export type ExportReport = { files: number; size: number; temporary: number; links: number };
export type ExportRequest = { name: string; includeTrash: boolean; onProgress: (progress: ExportProgress) => void; signal: AbortSignal };

/** `Notes 2026-12-26.zip`: never a name the daily backup takes for one of its own. */
export function exportName(vault: string, now: Date): string {
  const two = (value: number) => `${value}`.padStart(2, "0");
  const name = vault.replace(/[\p{Cc}/\\:*?"<>|]+/gu, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "").slice(0, 80).trim();
  return `${name || "Vault"} ${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}.zip`;
}

export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const at = Math.min(3, Math.floor(Math.log10(bytes) / 3));
  const value = bytes / 1000 ** at;
  return `${value.toFixed(value < 10 && at > 1 ? 1 : 0)} ${["B", "kB", "MB", "GB"][at]}`;
}

export function progressText({ files, totalFiles, bytes, totalBytes, checking }: ExportProgress): string {
  const values = { files, total: totalFiles, size: sizeText(bytes), all: sizeText(totalBytes) };
  return checking ? t("vaultExport.checking", "Checking the file: {size} of {all}", values)
    : t("vaultExport.writing", "Writing file {files} of {total}, {size} so far", values);
}

/** Done, with everything that is not in the file named. */
export function reportText({ files, size, temporary, links }: ExportReport, trashLeft: boolean): string {
  const left = [
    trashLeft && t("vaultExport.leftTrash", "the Trash"),
    temporary > 0 && (temporary === 1 ? t("vaultExport.leftTemporary1", "1 temporary file") : t("vaultExport.leftTemporary", "{count} temporary files", { count: temporary })),
    links > 0 && (links === 1 ? t("vaultExport.leftLink1", "1 link to another place") : t("vaultExport.leftLinks", "{count} links to other places", { count: links })),
  ].filter((part) => part !== false);
  const done = files === 1 ? t("vaultExport.done1", "Exported and checked: 1 file, {size}.", { size: sizeText(size) })
    : t("vaultExport.done", "Exported and checked: {files} files, {size}.", { files, size: sizeText(size) });
  return left.length ? `${done} ${t("vaultExport.left", "Not in it: {what}.", { what: left.join(", ") })}` : done;
}
