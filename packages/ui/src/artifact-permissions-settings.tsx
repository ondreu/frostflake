import { useEffect, useState } from "react";
import { t } from "./i18n";
import { errorMessage, type NoteHost } from "./host";
import { Row, SetCard, Toggle } from "./settings";
import { findGrantOptions, hearthCardTitles, type GrantOption } from "./artifact-grants";
import {
  grantArtifactPermission, hasArtifactPermission, hasVaultArtifactPermission,
  isArtifactAskAgainOnChange, listArtifactPermissions, revokeArtifactPermission,
  APPEND_NOTE, setArtifactAskAgainOnChange, subscribeArtifactPermissions, type ArtifactPermissionGrant,
} from "./artifact-permissions";
import { VAULT_CHANGE, VAULT_READ } from "./artifact-vault-names.ts";

const capabilityName = (capability: string) => {
  if (capability === "run") return t("artifactPermissions.run", "Run artifact code");
  if (capability === VAULT_READ) return t("artifactPermissions.vaultRead", "Read your vault");
  if (capability === VAULT_CHANGE) return t("artifactPermissions.vaultChange", "Read and change your vault");
  if (capability.startsWith("network:")) return t("artifactPermissions.network", "Connect to {host}", { host: capability.slice(8) });
  if (capability.startsWith(APPEND_NOTE)) return t("artifactPermissions.appendNote", "Add lines to {note}", { note: capability.slice(APPEND_NOTE.length) });
  if (capability.startsWith("vault:query:")) return t("artifactPermissions.query", "Read {query} data", { query: capability.slice(12) });
  if (capability.startsWith("vault:action:")) return t("artifactPermissions.action", "Perform {action}", { action: capability.slice(13) });
  return capability;
};

/** Device-local controls for artifact grants belonging to this vault. */
export function ArtifactPermissionsSettingsSection({ vaultKey, host, canWrite = true }: {
  vaultKey: string; host?: NoteHost; canWrite?: boolean;
}) {
  const [, refresh] = useState(0);
  const [options, setOptions] = useState<GrantOption[]>([]);
  const [titles, setTitles] = useState(new Map<string, string>());
  const [problem, setProblem] = useState("");
  useEffect(() => subscribeArtifactPermissions(() => refresh((value: number) => value + 1)), []);
  useEffect(() => {
    let live = true;
    void findGrantOptions(host).then((found) => { if (live) setOptions(found); },
      (error) => { if (live) setProblem(errorMessage(error)); });
    void hearthCardTitles(host).then((found) => { if (live) setTitles(found); }, () => {});
    return () => { live = false; };
  }, [host]);
  const grants = listArtifactPermissions(vaultKey);
  const askAgain = isArtifactAskAgainOnChange(vaultKey);
  const grouped = new Map<string, ArtifactPermissionGrant[]>();
  for (const grant of grants) grouped.set(grant.artifactId, [...(grouped.get(grant.artifactId) ?? []), grant]);

  // One readable consent action per card and storage target, not one per
  // low-level capability. Both capabilities of a manifest are granted together.
  const missing = new Map<string, GrantOption[]>();
  for (const option of options) {
    const has = option.scopeDigest
      ? hasVaultArtifactPermission(vaultKey, option.artifactId, option.capability, option.contentHash, option.scopeDigest)
      : hasArtifactPermission(vaultKey, option.artifactId, option.capability, option.contentHash);
    if (has) continue;
    const key = `${option.artifactId}\u0000${option.label}`;
    missing.set(key, [...(missing.get(key) ?? []), option]);
  }
  function allow(group: GrantOption[]) {
    let ok = true;
    for (const option of group) {
      ok = grantArtifactPermission(vaultKey, option.artifactId, option.capability, option.contentHash,
        option.scopeDigest, option.scopeLabel) && ok;
    }
    if (!ok) setProblem(t("artifactGrant.failed", "The permission could not be saved on this device."));
    else refresh((value: number) => value + 1);
  }

  return <SetCard title={t("artifactPermissions.title", "Artifact permissions")}>
    <p className="instruction">{t("artifactPermissions.description", "Review and revoke permissions artifacts can use in this vault. Grants are stored on this device.")}</p>
    <Row title={t("artifactPermissions.askAgain", "Ask again when code changes")}
      hint={t("artifactPermissions.askAgainHint", "Changes to artifact code require new grants. Artifact data does not count as code. A page that may read or change your whole vault always asks again.")}>
      <Toggle label={t("artifactPermissions.askAgain", "Ask again when code changes")} on={askAgain}
        onChange={(on) => setArtifactAskAgainOnChange(vaultKey, on)} />
    </Row>
    {canWrite && missing.size > 0 && <section className="artifact-grant-options" aria-label={t("artifactGrant.title", "Allow artifact access")}>
      <h3>{t("artifactGrant.title", "Allow artifact access")}</h3>
      <p className="instruction">{t("artifactGrant.hint", "Give a card permission in plain words. It cannot widen its own access.")}</p>
      <ul>{[...missing].map(([key, group]) => <li key={key}>
        <strong>{group[0].title} — {group[0].label}</strong>
        <p className="instruction">{group[0].description}</p>
        <button type="button" aria-label={t("artifactGrant.allowNamed", "Allow {card} to {label}", { card: group[0].title, label: group[0].label })}
          onClick={() => allow(group)}>{t("artifactGrant.allow", "Allow")}</button>
      </li>)}</ul>
    </section>}
    {problem && <p role="alert" className="notice">{problem}</p>}
    {grouped.size === 0 ? <p className="instruction">{t("artifactPermissions.empty", "No artifact permissions have been granted in this vault.")}</p> :
      [...grouped].map(([artifactId, items]) => <section key={artifactId} className="artifact-permission-group">
        <h3>{titles.get(artifactId) ?? artifactId}</h3>
        <ul>{items.map((grant) => <li key={grant.capability}>
          <span>{capabilityName(grant.capability)}{grant.scopeLabel ? ` — ${grant.scopeLabel}` : ""}</span>
          <button type="button" onClick={() => revokeArtifactPermission(vaultKey, artifactId, grant.capability)}>
            {t("artifactPermissions.revoke", "Revoke")}
          </button>
        </li>)}</ul>
      </section>)}
  </SetCard>;
}
