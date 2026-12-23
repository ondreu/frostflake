// The user's own rules in the browser: what the shared core decides about
// the Inbox and the daily notes of this vault. A vault without a rules file
// never loads the core module for them.

import type { DailySettings, RuleChange, RuleCondition, VaultRule, VaultRules } from "../../../packages/ui/src/host.ts";

/** `pkm_rules::call`: the rules file's text and one question. Throws `{code, message}`. */
export type RuleCall = (rules: string | null, request: Record<string, unknown>) => Promise<unknown>;
export type NoteOf = { path: string; source: string };
export type DatedNote = { date: string; path: string };

/**
 * Whether a note could meet the condition, asked of its raw text so that the
 * core reads only a few notes of a large vault. It may say yes too often,
 * never no to a note that matches.
 */
function mayMeet(condition: RuleCondition, { path, source }: NoteOf): boolean {
  if ("folder" in condition) return !condition.folder || path.startsWith(`${condition.folder}/`);
  const word = "tag" in condition ? condition.tag : condition.property;
  // Other alphabets have several spellings of a letter, and a quoted name can hold escapes.
  if (/[^\x20-\x7e]/.test(word) || source.includes("\\")) return true;
  return source.toLowerCase().includes(word.toLowerCase());
}

export function mayMatch(rule: VaultRule, note: NoteOf): boolean {
  const one = (condition: RuleCondition) => mayMeet(condition, note);
  return rule.match === "any" ? rule.conditions.some(one) : rule.conditions.every(one);
}

/** Without a rule: an Inbox item, or a note with an `inbox` property. */
const mayBeCapture = ({ path, source }: NoteOf) => path.startsWith("Inbox/") || /inbox/i.test(source) || source.includes("\\");

export const pairs = (notes: readonly NoteOf[]) => notes.map(({ path, source }) => [path, source]);

export const inboxCandidates = (rules: VaultRules, notes: readonly NoteOf[]) =>
  notes.filter((note) => (rules.inbox?.rule ? mayMatch(rules.inbox.rule, note) : mayBeCapture(note)));

/** The notes a preview of `change` has to look at. */
export const previewCandidates = (change: RuleChange, notes: readonly NoteOf[]) => {
  if ("inbox" in change) return inboxCandidates({ version: 1, inbox: change.inbox }, notes);
  return change.daily ? notes.filter((note) => mayMatch(change.daily!.rule, note)) : [];
};

const newest = (a: DatedNote, b: DatedNote) => (a.date === b.date
  ? (a.path < b.path ? 1 : a.path > b.path ? -1 : 0) : (a.date < b.date ? 1 : -1));

/** The daily notes by the vault's own rule, newest first, or null in a vault without one. */
export async function ruledDaily(call: RuleCall, text: string | null, chosen: DailySettings, vault: {
  paths: () => Promise<string[]>; templates: () => Promise<string>; read: (path: string) => Promise<string>;
}): Promise<{ settings: DailySettings; days: (wanted?: (date: string) => boolean) => Promise<DatedNote[]> } | null> {
  if (text === null) return null;
  const own = await call(text, { op: "daily_settings", settings: chosen }).catch((error) => {
    // Rules nobody can read must not keep the user from today's note.
    if (error?.code === "invalid_rules") return null;
    throw error;
  }) as { settings: DailySettings; ruled: boolean; reads: boolean } | null;
  if (!own?.ruled) return null;
  const { settings, reads } = own;
  return {
    settings,
    async days(wanted = () => true) {
      const named = (await call(text, {
        op: "daily_days", settings: chosen, templates: await vault.templates(), paths: await vault.paths(),
      }) as DatedNote[]).filter(({ date }) => wanted(date)).sort(newest);
      if (!reads || named.length === 0) return named;
      const notes: [string, string][] = [];
      for (const { path } of named) {
        const source = await vault.read(path).catch(() => null);
        if (source !== null) notes.push([path, source]);
      }
      const daily = new Set(await call(text, { op: "daily_only", notes }) as string[]);
      return named.filter(({ path }) => daily.has(path));
    },
  };
}
