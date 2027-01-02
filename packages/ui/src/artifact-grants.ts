/**
 * Grant options for artifact-vault-API capabilities. Host-only: the browser
 * guest never supplies a capability or scope. The vault API stays a lazy
 * import so cards without a manifest do not pull it into the main bundle.
 */
import type { ArtifactCapability } from "./artifact-permissions.ts";
import type { NoteHost } from "./host.ts";
import { t } from "./i18n.ts";

export type GrantOption = {
  artifactId: string;
  title: string;
  capability: ArtifactCapability;
  contentHash: string;
  scopeDigest?: string;
  scopeLabel?: string;
  label: string;
  description: string;
};

/**
 * Plain words for a card description shown in the library. Capability keys
 * such as `run:read` are internal property names; they belong in a manifest,
 * never in copy a person has to read (N13 wording rule).
 */
export function plainArtifactDescription(description: string): string {
  return description
    .replace(/create the file with a date\s*,\s*run:read header first/gi,
      t("hearth.library.csvSetupPlain", "create the file first with a date column and a tick column"))
    .replace(/\brun:read\b/gi, t("hearth.library.tickColumnPlain", "the tick column"))
    .replace(/\brun:write\b/gi, t("hearth.library.tickWritePlain", "a tick on that day"));
}

/** The fixed-capability starter cards that have no manifest block. */
function fixedCapability(source: string): { capability: ArtifactCapability; label: string; description: string } | null {
  if (!source.includes("captureInbox")) return null;
  return {
    capability: "vault:action:capture-inbox",
    label: t("artifactGrant.captureInbox", "Save notes to Inbox"),
    description: t("artifactGrant.captureInboxHint", "Let this card add the note you write to your Inbox."),
  };
}

/**
 * Plain-language wording for a vault capability prompt. The declared scope
 * keys are internal property names and must never appear in a question the
 * user has to answer.
 */
export function vaultPermissionCopy(info: { kind: "daily" | "csv"; read: string[]; write: string[]; path?: string }):
  { target: string; read: string; write: string } {
  return info.kind === "csv"
    ? {
      target: info.path ?? t("artifactGrant.csvFile", "your table file"),
      read: t("artifactGrant.promptReadColumns", "the dates and columns shown in that file"),
      write: t("artifactGrant.promptWriteRow", "one dated row when you tick a day"),
    }
    : {
      target: t("artifact.vaultDailyNotes", "your daily notes"),
      read: t("artifactGrant.promptReadDaily", "the dates you choose from your daily notes"),
      write: t("artifactGrant.promptWriteDaily", "a tick on the note for that day"),
    };
}

/** Card names, so a permission is listed under the card and not under an id. */
export async function hearthCardTitles(host?: NoteHost): Promise<Map<string, string>> {
  const cards = (await host?.hearthRead?.())?.layout.cards ?? [];
  return new Map(cards.map((card) => [`hearth:${card.id}`, card.title]));
}

/** Read the user's Hearth cards and describe the access each one asks for. */
export async function findGrantOptions(host?: NoteHost): Promise<GrantOption[]> {
  if (!host?.hearthRead || !host.hearthArtifactRead) return [];
  const snapshot = await host.hearthRead();
  const options: GrantOption[] = [];
  for (const card of snapshot?.layout.cards ?? []) {
    const artifact = await host.hearthArtifactRead(card.id).catch(() => null);
    if (!artifact) continue;
    // The app's own unchanged cards need no permission, so offer none.
    const { isLegacyHearthSeed, isTrustedHearthTemplate, loadHearthTemplate } = await import("./hearth-templates.ts");
    await loadHearthTemplate(card.template).catch(() => undefined);
    if (isTrustedHearthTemplate(card.template, artifact.source) || isLegacyHearthSeed(card.template, artifact.source)) continue;
    const instance = `hearth:${card.id}`;
    if (artifact.source.includes("application/frostflake-manifest+json")) {
      const api = await import("./artifact-vault-api.ts");
      const manifest = api.parseVaultManifest(artifact.source);
      if (!manifest) continue;
      const digest = await api.scopeDigest(manifest);
      const info = api.describeVaultManifest(manifest);
      for (const declared of manifest.capabilities) {
        const label = info.kind === "csv"
          ? t("artifactGrant.csv", "Use {path}", { path: info.path })
          : t("artifactGrant.dailyNotes", "Use your daily notes");
        const description = info.kind === "csv"
          ? t("artifactGrant.csvHint", "Read the {columns} columns of {path} and add one dated row when you tick a day.",
            { columns: info.read.join(", "), path: info.path })
          : t("artifactGrant.dailyHint", "Read {keys} from your daily notes and save a tick to the note for that day.",
            { keys: info.read.join(", ") });
        options.push({ artifactId: instance, title: card.title, capability: declared.name,
          contentHash: artifact.trustRevision, scopeDigest: digest,
          scopeLabel: info.kind === "csv"
            ? `${info.path} · columns ${info.read.join(", ")} (key ${info.keyColumn}, last ${info.maxDays} days)`
            : `Daily notes · read: ${info.read.join(", ")} (last ${info.maxDays} days); write: ${info.write.join(", ")}`,
          label, description });
      }
    } else {
      const fixed = fixedCapability(artifact.source);
      if (fixed) options.push({ artifactId: instance, title: card.title, contentHash: artifact.trustRevision, ...fixed });
    }
  }
  return options;
}
