import { useEffect, useRef, useState } from "react";
import { errorMessage, type NoteHost } from "./host";
import { t } from "./i18n";
import { Icon } from "./icons";
import { useCaptureRecording } from "./capture-recording";
import { phoneNative } from "./phone-native.ts";
import { PhoneSheet, SheetMenu, type SheetItem } from "./phone-sheet";

const draftKey = (vault: string) => `pkm-capture-draft:${vault}`;
type Draft = { text: string; tags: string };

/** The unsent text, kept on this device until it is saved: closing the sheet or the app loses nothing. */
function readDraft(vault: string): Draft {
  try {
    const saved = JSON.parse(localStorage.getItem(draftKey(vault)) ?? "null");
    if (typeof saved?.text === "string" && typeof saved?.tags === "string") return { text: saved.text, tags: saved.tags };
  } catch { /* unreadable: start empty */ }
  return { text: "", tags: "" };
}
function keepDraft(vault: string, draft: Draft) {
  try {
    if (draft.text || draft.tags) localStorage.setItem(draftKey(vault), JSON.stringify(draft));
    else localStorage.removeItem(draftKey(vault));
  } catch { /* device storage unavailable */ }
}

/**
 * The dock's add button. With an Inbox it opens quick capture: one field, saved
 * to the Inbox, and the other things to create under it. Without an Inbox it
 * opens the list of things to create.
 */
export function PhoneAdd({ host, vaultKey, source, inbox, items, onClose, onCaptured }: {
  host: NoteHost; vaultKey: string; source: string; inbox: boolean; items: SheetItem[]; onClose: () => void; onCaptured: (path: string) => void;
}) {
  const [all, setAll] = useState(!inbox);
  const [draft, setDraft] = useState(() => readDraft(vaultKey));
  const [tagging, setTagging] = useState(() => !!readDraft(vaultKey).tags);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const field = useRef<HTMLTextAreaElement>(null);
  const recording = useCaptureRecording(host);
  useEffect(() => { if (!all) field.current?.focus(); }, [all]);
  useEffect(() => {
    const saved = readDraft(vaultKey);
    setDraft(saved);
    setTagging(!!saved.tags);
  }, [vaultKey]);
  if (all) return <SheetMenu title={t("phone.create", "Create")} items={items} onClose={onClose} />;

  const change = (next: Draft) => { setDraft(next); keepDraft(vaultKey, next); };
  async function save() {
    if (saving || !host.captureNote) return;
    const title = draft.text.split(/\r\n|\n/).map((line) => line.trim()).find(Boolean) ?? "";
    if (!title && !recording.there) return;
    setSaving(true);
    setError("");
    try {
      const tags = draft.tags.split(",").map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean);
      const receipt = await recording.save(title, draft.text, (title, body) => host.captureNote!({ title, body, source, tags }));
      if (!receipt) { setSaving(false); return; }
      keepDraft(vaultKey, { text: "", tags: "" });
      onCaptured(receipt.path);
    } catch (problem) {
      setError(errorMessage(problem));
      setSaving(false);
    }
  }
  /** The phone's own capture screen goes on with the text and opens the camera. */
  async function photo() {
    const tags = draft.tags.split(",").map((tag) => tag.trim().replace(/^#/, "")).filter(Boolean).map((tag) => `#${tag}`).join(" ");
    try {
      await phoneNative()?.capture([draft.text.trimEnd(), tags].filter(Boolean).join("\n"), true);
      keepDraft(vaultKey, { text: "", tags: "" });
      onClose();
    } catch (problem) {
      setError(errorMessage(problem));
    }
  }
  return (
    <PhoneSheet label={t("inbox.captureTitle", "Capture to Inbox")} className="phone-capture" onClose={() => { if (saving) return false; onClose(); }}>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <textarea ref={field} value={draft.text} rows={4} disabled={saving} aria-label={t("inbox.body", "Capture")}
          placeholder={t("inbox.capturePrompt", "What's on your mind?")} onChange={(event) => change({ ...draft, text: event.currentTarget.value })} />
        {tagging && <input className="sheet-field" value={draft.tags} disabled={saving} autoCapitalize="off" autoFocus={!draft.tags}
          aria-label={t("inbox.tags", "Tags")} placeholder={t("inbox.tagsPlaceholder", "Tags, separated by commas")}
          onChange={(event) => change({ ...draft, tags: event.currentTarget.value })} />}
        {recording.row}
        {error && <p role="alert" className="notice">{error}</p>}
        <div className="phone-capture-row">
          {!tagging && <button type="button" className="sheet-chip" onClick={() => setTagging(true)}># {t("inbox.tags", "Tags")}</button>}
          {phoneNative() && <button type="button" className="sheet-chip" disabled={saving} onClick={() => void photo()}><Icon name="camera" />{t("capture.photo", "Photo")}</button>}
          {recording.button("sheet-chip")}
          <span className="grow" />
          <button type="submit" className="primary" disabled={saving || (!draft.text.trim() && !recording.there)}>{saving ? t("inbox.capturing", "Capturing…") : t("inbox.saveCapture", "Save to Inbox")}</button>
        </div>
      </form>
      {items.length > 0 && <div className="phone-capture-row phone-capture-other" role="group" aria-label={t("phone.createInstead", "Create something else")}>
        {items.slice(0, 2).map((item) => <button key={item.id} type="button" className="sheet-chip" disabled={item.disabled}
          onClick={() => { item.onSelect(); onClose(); }}>{item.icon && <Icon name={item.icon} color={item.iconColor} />}{item.label}</button>)}
        {items.length > 2 && <button type="button" className="sheet-chip" onClick={() => setAll(true)}>{t("phone.createAll", "All")}</button>}
      </div>}
    </PhoneSheet>
  );
}
