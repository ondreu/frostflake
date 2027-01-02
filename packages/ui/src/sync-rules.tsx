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
  DEVICE_CONFIG_PATH,
  SYNC_CONFIG_PATH,
  formatHidden,
  formatSyncConfig,
  linesOf,
  parseHidden,
  parseSyncConfig,
  patternsOf,
  withForm,
  type SyncConfig,
} from "./sync-config";

/** The vault file's toggles and extra patterns; shared by every app. */
export function SyncRules({ host, canWrite = true, onSaved, between = false }: {
  host: NoteHost; canWrite?: boolean; onSaved?: () => void;
  /** The devices sync with each other, and each may leave something out for itself. */
  between?: boolean;
}) {
  const [hidden, setHidden] = useState<string | null>(null);
  const [config, setConfig] = useState<SyncConfig | null>(null);
  const [exclude, setExclude] = useState("");
  const [include, setInclude] = useState("");
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  /** Obsidian's folders are only worth mentioning when this vault has them. */
  const [obsidian, setObsidian] = useState(false);

  useEffect(() => {
    let live = true;
    // Hidden folders are not in the note list; their settings file is the tell.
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

  const readHidden = () => host.readText(DEVICE_CONFIG_PATH).catch(() => null);
  useEffect(() => {
    let live = true;
    if (between) void readHidden().then((text) => { if (live) setHidden(linesOf(parseHidden(text))); });
    return () => { live = false; };
  }, [host, between]);
  async function hide(text: string) {
    const before = await readHidden();
    const values = patternsOf(text);
    setHidden(linesOf(values));
    if (values.join("\n") === parseHidden(before).join("\n")) return;
    try {
      await host.writeConfig(DEVICE_CONFIG_PATH, formatHidden(before, values));
      setMessage("");
      onSaved?.();
    } catch (error) { setMessage(errorMessage(error)); }
  }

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
      <Row title={t("sync.rules.exclude", "Extra exclude patterns")} hint={t("sync.rules.excludeHint", "These stay on the device they are on. One in each line: a folder (Private/), a pattern (*.pdf), a tag (#private) or a property (status: private).")}>
        <textarea aria-label="Extra exclude patterns" rows={3} value={exclude} placeholder="Private/*.md"
          disabled={!canWrite || !config}
          onChange={(event) => setExclude(event.currentTarget.value)}
          onBlur={(event) => patterns("exclude", event.currentTarget.value)} />
      </Row>
      <Row title={t("sync.rules.include", "Extra include patterns")} hint={t("sync.rules.includeHint", "These sync although something above leaves them out. Written the same way.")}>
        <textarea aria-label="Extra include patterns" rows={3} value={include} placeholder="Notes/keep.md"
          disabled={!canWrite || !config}
          onChange={(event) => setInclude(event.currentTarget.value)}
          onBlur={(event) => patterns("include", event.currentTarget.value)} />
      </Row>
      {between && hidden !== null && <Row title={t("sync.rules.hidden", "Not on this device")}
        hint={t("sync.rules.hiddenHint", "These leave this device and no longer come here. Your other devices keep them and sync them. Written the same way; only for this device. Pictures in a note go by their own folder.")}>
        <textarea aria-label={t("sync.rules.hidden", "Not on this device")} rows={3} value={hidden} placeholder={"Medical/\n#medical"} disabled={!canWrite}
          onChange={(event) => setHidden(event.currentTarget.value)} onBlur={(event) => void hide(event.currentTarget.value)} />
      </Row>}
      </SyncFold>
      {message && <p className="sync-warning set-note" role="alert">{message}</p>}
      </SetCard>
    </div>
  );
}
