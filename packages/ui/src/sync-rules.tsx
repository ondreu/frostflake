import { t } from "./i18n";
// Settings → Sync: the rule for which vault files sync. Every change writes
// `.frostflake/sync.json` through the host, so every device gets the same
// rule on its next sync round.

import { useEffect, useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { Row, SetCard, Toggle } from "./settings";
import { SCOPE } from "./settings-catalog";
import { SyncFold } from "./sync-page";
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
  /** Obsidian's folders are only worth mentioning when this vault has them. */
  const [obsidian, setObsidian] = useState(false);

  useEffect(() => {
    let live = true;
    void host.listPaths().then((paths) => {
      if (live) setObsidian(paths.some((path) => path.startsWith(".obsidian/") || path.startsWith(".trash/")));
    }, () => {});
    // Hidden folders may not be in the note list; their settings file is the tell.
    void host.readText(".obsidian/app.json").then(() => { if (live) setObsidian(true); }, () => {});
    return () => { live = false; };
  }, [host]);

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
        ? "The sync settings changed elsewhere. Reopen Settings to review them."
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
      <SetCard title={t("sync.rules.title", "What syncs")} scope={SCOPE.vault}>
      {obsidian && <>
        <Row title={t("sync.rules.obsidian", "Sync Obsidian settings")} hint="Obsidian's app.json and other settings files.">
          <Toggle label="Sync Obsidian settings" on={config?.form.sync_obsidian ?? true}
            onChange={() => toggle("sync_obsidian")} />
        </Row>
        <Row title={t("sync.rules.plugins", "Sync Obsidian plugins")} hint="Plugins under .obsidian/plugins.">
          <Toggle label="Sync Obsidian plugins" on={config?.form.sync_obsidian_plugins ?? true}
            onChange={() => toggle("sync_obsidian_plugins")} />
        </Row>
      </>}
      <Row title={t("sync.rules.trash", "Sync trash")} hint="Deleted notes in .trash.">
        <Toggle label="Sync trash" on={config?.form.sync_trash ?? true}
          onChange={() => toggle("sync_trash")} />
      </Row>
      <SyncFold title={t("sync.rules.own", "Your own file rules")}>
      <Row title={t("sync.rules.exclude", "Extra exclude patterns")} hint="One vault path or pattern per line. These files stay on this device.">
        <textarea aria-label="Extra exclude patterns" rows={3} value={exclude} placeholder="Private/*.md"
          disabled={!canWrite || !config}
          onChange={(event) => setExclude(event.currentTarget.value)}
          onBlur={(event) => patterns("exclude", event.currentTarget.value)} />
      </Row>
      <Row title={t("sync.rules.include", "Extra include patterns")} hint="One vault path or pattern per line. An include wins over an exclusion.">
        <textarea aria-label="Extra include patterns" rows={3} value={include} placeholder="Notes/keep.md"
          disabled={!canWrite || !config}
          onChange={(event) => setInclude(event.currentTarget.value)}
          onBlur={(event) => patterns("include", event.currentTarget.value)} />
      </Row>
      </SyncFold>
      {message && <p className="sync-warning set-note" role="alert">{message}</p>}
      </SetCard>
    </div>
  );
}
