import { t } from "./i18n.ts";

/** Why a vault cannot have this name, in words; null when it can. Its folder has the same one, on any system. */
export function vaultNameProblem(name: string, others: readonly string[]): string | null {
  const wanted = name.trim();
  if (!wanted) return t("vault.nameEmpty", "Write a name.");
  if (/[\\/:*?"<>|\p{Cc}]/u.test(wanted) || /^\.|\.$/.test(wanted)) return t("vault.nameSigns", "A name cannot have / \\ : * ? \" < > | in it, or a dot at the start or the end.");
  if (others.some((other) => other === wanted)) return t("vault.nameTaken", "Another vault has that name.");
  return null;
}
