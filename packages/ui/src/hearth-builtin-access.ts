import { APPEND_NOTE, type ArtifactCapability } from "./artifact-permissions.ts";

/**
 * What each built-in card may use without a question. It holds only while the
 * card's code is, byte for byte, the code this app ships and the card may run
 * on this device. Reading happens on its own; every action below still needs a
 * click or Enter in the card, which the host checks, and nothing here names a
 * path: a List adds to the one note the person picked for it. Imported, edited and generated cards never get anything from this list.
 */
const OPEN = "vault:action:open-note" as const;
const HABIT = ["vault:query:daily-properties", "vault:action:set-daily-property"] as const;
const HABIT_CSV = ["vault:query:csv-rows", "vault:action:upsert-csv-row"] as const;
const ACCESS: Record<string, readonly ArtifactCapability[]> = {
  tasks: ["vault:query:tasks", "vault:action:toggle-task", "vault:action:open-tasks", OPEN],
  notes: ["vault:query:recent-notes", "vault:query:frequent-notes", OPEN],
  "quick-capture": ["vault:action:capture-inbox", OPEN],
  "daily-note": ["vault:query:daily-note", "vault:query:note-preview", "vault:action:append-daily", "vault:action:create-daily", "vault:action:open-daily"],
  "selected-note": ["vault:query:selected-note", "vault:query:note-preview", OPEN],
  "pinned-notes": ["vault:query:pinned-notes", OPEN],
  upcoming: ["vault:query:tasks", "vault:query:daily-notes", "vault:action:toggle-task", OPEN],
  resurface: ["vault:query:resurface-note", "vault:query:note-preview", OPEN],
  month: ["vault:query:daily-notes", "vault:query:due-days", "vault:query:tasks", "vault:action:toggle-task", OPEN],
  // Adding goes to the chosen note alone: `append-note` without a path allows nothing.
  list: ["vault:query:checkboxes", "vault:action:toggle-task", "vault:action:append-note", OPEN],
  snowflake: ["vault:query:done-days", "vault:query:daily-notes", OPEN],
  valley: ["vault:query:tasks", "vault:action:toggle-task", OPEN],
  constellation: ["vault:query:pinned-notes", "vault:query:recent-notes", "vault:query:frequent-notes", "vault:query:note-links", OPEN],
  "snow-globe": ["vault:query:resurface-note", OPEN],
  breathe: [],
  timer: [],
  clock: [],
  habit: HABIT,
  "habit-csv": HABIT_CSV,
};

export function builtInAccess(templateId: string | undefined): readonly ArtifactCapability[] {
  return templateId && Object.hasOwn(ACCESS, templateId) ? ACCESS[templateId] : [];
}

export function builtInMay(templateId: string | undefined, trusted: boolean, mayRun: boolean, capability: ArtifactCapability, chosenNote?: string): boolean {
  const access = builtInAccess(templateId);
  return trusted && mayRun && (capability.startsWith(APPEND_NOTE)
    ? access.includes("vault:action:append-note") && !!chosenNote && capability === `${APPEND_NOTE}${chosenNote}`
    : access.includes(capability));
}
