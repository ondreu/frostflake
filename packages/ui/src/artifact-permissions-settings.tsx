import { useEffect, useState } from "react";
import { t } from "./i18n";
import { Row } from "./settings";
import {
  isArtifactAskAgainOnChange, listArtifactPermissions, revokeArtifactPermission,
  setArtifactAskAgainOnChange, subscribeArtifactPermissions, type ArtifactPermissionGrant,
} from "./artifact-permissions";

const capabilityName = (capability: string) => {
  if (capability === "run") return t("artifactPermissions.run", "Run artifact code");
  if (capability.startsWith("network:")) return t("artifactPermissions.network", "Connect to {host}", { host: capability.slice(8) });
  if (capability.startsWith("vault:query:")) return t("artifactPermissions.query", "Read {query} data", { query: capability.slice(12) });
  if (capability.startsWith("vault:action:")) return t("artifactPermissions.action", "Perform {action}", { action: capability.slice(13) });
  return capability;
};

/** Device-local controls for artifact grants belonging to this vault. */
export function ArtifactPermissionsSettingsSection({ vaultKey }: { vaultKey: string }) {
  const [, refresh] = useState(0);
  useEffect(() => subscribeArtifactPermissions(() => refresh((value) => value + 1)), []);
  const grants = listArtifactPermissions(vaultKey);
  const askAgain = isArtifactAskAgainOnChange(vaultKey);
  const grouped = new Map<string, ArtifactPermissionGrant[]>();
  for (const grant of grants) grouped.set(grant.artifactId, [...(grouped.get(grant.artifactId) ?? []), grant]);
  return <section className="settings-section" aria-label={t("artifactPermissions.title", "Artifact permissions")}>
    <h2>{t("artifactPermissions.title", "Artifact permissions")}</h2>
    <p className="instruction">{t("artifactPermissions.description", "Review and revoke permissions artifacts can use in this vault. Grants are stored on this device.")}</p>
    <Row title={t("artifactPermissions.askAgain", "Ask again when code changes")}
      hint={t("artifactPermissions.askAgainHint", "Changes to artifact code require new grants. Artifact data does not count as code.")}>
      <button type="button" aria-pressed={askAgain} onClick={() => setArtifactAskAgainOnChange(vaultKey, !askAgain)}>
        {askAgain ? t("common.on", "On") : t("common.off", "Off")}
      </button>
    </Row>
    {grouped.size === 0 ? <p className="instruction">{t("artifactPermissions.empty", "No artifact permissions have been granted in this vault.")}</p> :
      [...grouped].map(([artifactId, items]) => <section key={artifactId} className="artifact-permission-group">
        <h3>{artifactId}</h3>
        <ul>{items.map((grant) => <li key={grant.capability}>
          <span>{capabilityName(grant.capability)}{grant.scopeLabel ? ` — ${grant.scopeLabel}` : ""}</span>
          <button type="button" onClick={() => revokeArtifactPermission(vaultKey, artifactId, grant.capability)}>
            {t("artifactPermissions.revoke", "Revoke")}
          </button>
        </li>)}</ul>
      </section>)}
  </section>;
}
