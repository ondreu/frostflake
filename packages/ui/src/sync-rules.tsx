// Settings → Sync: the rule for which vault files sync. Every change writes
// `.frostflake/sync.json` through the host, so every device gets the same
// rule on its next sync round.

import { useEffect, useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { Row, Toggle } from "./settings";
import { t } from "./i18n.js";
import {
  SYNC_CONFIG_PATH,
  formatSyncConfig,
  linesOf,
  parseSyncConfig,
  patternsOf,
  withForm,
  type SyncConfig,
} from "./sync-config";

/** The vault file's toggles and extra patterns; shared by every app. */
export function SyncRules({ host, canWrite = true, onSaved }: {
  host: NoteHost; canWrite?: boolean; onSaved?: () => void;
}) {
  const [config, setConfig] = useState<SyncConfig | null>(null);
  const [exclude, setExclude] = useState("");
  const [include, setInclude] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    void host.readText(SYNC_CONFIG_PATH).then(
      (text) => {
        if (!live) return;
        const loaded = parseSyncConfig(text);
        setConfig(loaded);
        setExclude(linesOf(loaded.form.exclude));
        setInclude(linesOf(loaded.form.include));
      },
      () => {
        if (!live) return;
        const loaded = parseSyncConfig(null);
        setConfig(loaded);
        setExclude("");
        setInclude("");
      },
    );
    return () => { live = false; };
  }, [host]);

  async function save(next: SyncConfig) {
    setConfig(next);
    setSaving(true);
    try {
      await host.writeConfig(SYNC_CONFIG_PATH, formatSyncConfig(next));
      setMessage("");
      onSaved?.();
    } catch (error) {
      const kind = (error as { kind?: string } | null)?.kind;
      setMessage(kind === "conflict"
        ? t("syncRules.conflict")
        : errorMessage(error));
    } finally {
      setSaving(false);
    }
  }

  function toggle(key: "sync_obsidian" | "sync_obsidian_plugins" | "sync_trash") {
    if (!config || !canWrite || saving) return;
    void save(withForm(config, { [key]: !config.form[key] }));
  }

  function patterns(kind: "exclude" | "include", text: string) {
    if (!config || !canWrite) return;
    const values = patternsOf(text);
    if (values.join("\n") === config.form[kind].join("\n")) return;
    void save(withForm(config, { [kind]: values }));
  }

  return (
    <div className="sync-rules">
      <h3>{t("syncRules.title")}</h3>
      <Row title={t("syncRules.obsidian.title")} hint={t("syncRules.obsidian.hint")}>
        <Toggle label={t("syncRules.obsidian.title")} on={config?.form.sync_obsidian ?? true}
          onChange={() => toggle("sync_obsidian")} />
      </Row>
      <Row title={t("syncRules.plugins.title")} hint={t("syncRules.plugins.hint")}>
        <Toggle label={t("syncRules.plugins.title")} on={config?.form.sync_obsidian_plugins ?? true}
          onChange={() => toggle("sync_obsidian_plugins")} />
      </Row>
      <Row title={t("syncRules.trash.title")} hint={t("syncRules.trash.hint")}>
        <Toggle label={t("syncRules.trash.title")} on={config?.form.sync_trash ?? true}
          onChange={() => toggle("sync_trash")} />
      </Row>
      <Row title={t("syncRules.exclude.title")} hint={t("syncRules.exclude.hint")}>
        <textarea aria-label={t("syncRules.exclude.title")} rows={3} value={exclude} placeholder={t("syncRules.exclude.placeholder")}
          disabled={!canWrite || !config}
          onChange={(event) => setExclude(event.currentTarget.value)}
          onBlur={(event) => patterns("exclude", event.currentTarget.value)} />
      </Row>
      <Row title={t("syncRules.include.title")} hint={t("syncRules.include.hint")}>
        <textarea aria-label={t("syncRules.include.title")} rows={3} value={include} placeholder={t("syncRules.include.placeholder")}
          disabled={!canWrite || !config}
          onChange={(event) => setInclude(event.currentTarget.value)}
          onBlur={(event) => patterns("include", event.currentTarget.value)} />
      </Row>
      {message && <p className="sync-warning" role="alert">{message}</p>}
    </div>
  );
}
