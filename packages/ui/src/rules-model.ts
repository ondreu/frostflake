// The rule cards of Settings: what they start with and what they say. The
// core checks a rule and finds the notes; nothing here decides about a note.

import type { DailyRule, InboxDone, RuleCondition, RulePreview, VaultRule } from "./host";
import { t } from "./i18n.ts";

export type ConditionKind = "folder" | "property" | "tag";
export type ConditionDraft = { kind: ConditionKind; value: string; to: string };
export type RuleDraft = { match: "all" | "any"; rows: ConditionDraft[]; fresh: number };

const draftRow = (one: RuleCondition): ConditionDraft => ("folder" in one ? { kind: "folder", value: one.folder, to: "" }
  : "tag" in one ? { kind: "tag", value: `#${one.tag.replace(/^#/, "")}`, to: "" }
  : { kind: "property", value: one.property, to: one.value ?? "" });

export const ruleDraft = (rule: VaultRule): RuleDraft => ({ match: rule.match, rows: rule.conditions.map(draftRow), fresh: rule.new ?? 0 });

export function draftRule({ match, rows, fresh }: RuleDraft): VaultRule {
  const conditions = rows.map(({ kind, value, to }): RuleCondition => {
    const text = value.trim();
    return kind === "folder" ? { folder: text.replace(/^\/+|\/+$/g, "") } : kind === "tag" ? { tag: text.replace(/^#+/, "") }
      : to.trim() ? { property: text, value: to.trim() } : { property: text };
  });
  return { match, conditions, ...(match === "any" && conditions.length > 1 ? { new: Math.min(fresh, conditions.length - 1) } : {}) };
}

/** Something is still missing, which is not worth an error while one types. */
export const unfinished = ({ rows }: RuleDraft): boolean => rows.length === 0 || rows.some(({ kind, value }) => kind !== "folder" && !value.replace(/^#+/, "").trim());

export const removeRow = (draft: RuleDraft, index: number): RuleDraft => ({
  ...draft, rows: draft.rows.filter((_, other) => other !== index),
  fresh: index < draft.fresh ? draft.fresh - 1 : index === draft.fresh ? 0 : draft.fresh,
});

/** Today's Inbox as a rule, for a vault that has none. */
export const standardInbox = (objects: boolean): VaultRule => (objects
  ? { match: "all", conditions: [{ folder: "Inbox" }, { property: "type", value: "Inbox item" }] }
  : { match: "any", conditions: [{ property: "inbox" }] });

export const standardDaily = (settings: { folder?: string; format?: string }): DailyRule => ({
  rule: { match: "all", conditions: [{ folder: (settings.folder ?? "").replace(/^\/+|\/+$/g, "") }] }, format: settings.format || "YYYY-MM-DD",
});

/** "31 notes match, 8 more than now." */
export function matchWords(count: number, now: number | null): string {
  const notes = count === 1 ? t("rules.matchOne", "1 note matches") : t("rules.matchMany", "{count} notes match", { count });
  if (now === null || now === count) return `${notes}.`;
  return count > now ? t("rules.moreThanNow", "{notes}, {count} more than now.", { notes, count: count - now })
    : t("rules.fewerThanNow", "{notes}, {count} fewer than now.", { notes, count: now - count });
}

export function previewNotes(preview: RulePreview): string[] {
  const out: string[] = [];
  if (preview.finished > 0) out.push(preview.finished === 1 ? t("rules.finishedOne", "1 more matches but is already done, so it stays out.")
    : t("rules.finishedMany", "{count} more match but are already done, so they stay out.", { count: preview.finished }));
  if (preview.undated > 0) out.push(preview.undated === 1 ? t("rules.undatedOne", "1 more matches, but its name has no date, so it belongs to no day.")
    : t("rules.undatedMany", "{count} more match, but their names have no date, so they belong to no day.", { count: preview.undated }));
  return out;
}

/** What a new note gets besides its place, in words: "with the tag #daily and status set to open". */
export function getsWords(rule: VaultRule): string {
  const given = rule.match === "any" ? rule.conditions.slice(rule.new ?? 0, (rule.new ?? 0) + 1) : rule.conditions;
  const parts = given.flatMap((one) => ("tag" in one ? [t("rules.getsTag", "the tag #{tag}", { tag: one.tag })]
    : "property" in one && one.value ? [t("rules.getsValue", "{property} set to {value}", { property: one.property, value: one.value })] : []));
  return parts.join(t("rules.and", " and "));
}

/** What the check does, as it is shown on it. */
export function doneWords({ to, folder = "", set }: InboxDone): string {
  const processed = set && ((set.property === "processed" && set.value === "true") || (set.property === "inbox" && set.value === "processed"));
  const says = !set ? "" : processed ? t("inbox.doneSetProcessed", "marked as processed") : t("inbox.doneSet", "{property} set to {value}", set);
  if (to === "stay") return processed ? t("inbox.doneMarks", "Stays where it is, marked as processed") : t("inbox.doneStays", "Stays where it is, {change}", { change: says });
  const goes = to === "trash" ? t("inbox.doneTrash", "Moves to Trash") : t("inbox.doneMoves", "Moves to {folder}", { folder });
  return says ? `${goes}, ${says}` : goes;
}
