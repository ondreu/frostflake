import { useState } from "react";
import { CALLOUT_KINDS, calloutSource, withCallout } from "./callouts";
import { t } from "./i18n";
import type { IconName } from "./icons";

const LABELS: Record<string, () => string> = {
  note: () => t("callout.note", "Note"), tip: () => t("callout.tip", "Tip"), info: () => t("callout.info", "Info"),
  success: () => t("callout.success", "Success"), question: () => t("callout.question", "Question"),
  warning: () => t("callout.warning", "Warning"), danger: () => t("callout.danger", "Danger"),
  example: () => t("callout.example", "Example"), quote: () => t("callout.quote", "Quote"),
};
const ICONS: Record<string, IconName> = { tip: "lightbulb", info: "info", success: "check", question: "chat", warning: "alert", danger: "alert", example: "list", quote: "quote" };

export const calloutLabel = (name: string): string => LABELS[name]?.() ?? name.charAt(0).toUpperCase() + name.slice(1);
export const calloutIcon = (name: string): IconName => ICONS[name] ?? "file";

/** A callout is written as its kind, title and text; the marks around them stay out of sight. */
export function CalloutForm({ value, readOnly, onChange }: { value: string; readOnly: boolean; onChange: (value: string) => void }) {
  const [draft, setDraft] = useState(() => calloutSource(value) ?? { name: "note", title: "", body: "" });
  const change = (next: Partial<typeof draft>) => {
    setDraft({ ...draft, ...next });
    onChange(withCallout(value, next));
  };
  const known = (CALLOUT_KINDS as readonly string[]).includes(draft.name);
  return <div className="callout-form">
    <select aria-label={t("callout.kind", "Kind")} value={draft.name} disabled={readOnly} onChange={(event) => change({ name: event.currentTarget.value })}>
      {[...(known ? [] : [draft.name]), ...CALLOUT_KINDS].map((name) => <option key={name} value={name}>{calloutLabel(name)}</option>)}
    </select>
    <input aria-label={t("callout.title", "Title")} placeholder={calloutLabel(draft.name)} value={draft.title} readOnly={readOnly}
      onChange={(event) => change({ title: event.currentTarget.value })} />
    <textarea aria-label={t("callout.text", "Text")} placeholder={t("callout.textHint", "Write the text of the callout")} autoFocus value={draft.body} readOnly={readOnly}
      rows={Math.min(14, Math.max(3, draft.body.split("\n").length))} onChange={(event) => change({ body: event.currentTarget.value })} />
  </div>;
}
