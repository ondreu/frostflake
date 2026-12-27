// The vault calls a page has, by the names the app's AI has for the same
// tools: move_task is frostflake.vault.moveTask(). What each does is in
// artifact-vault-calls.ts, which loads with the first call.

/** What a page may read once the user allowed "Read your vault". */
export const VAULT_READ_CALLS = ["searchNotes", "readNote", "listFolder", "noteLinks", "listTags", "notesWithTag", "countNotesByDay", "listTasks", "queryTasks",
  "listObjectTypes", "listObjects", "listFiles", "queryBase", "readTable", "readCanvas", "readDrawing", "readDiagram", "readDailyNote", "listInbox", "listTemplates",
  "listComments", "listVersions", "readVersion", "listTrash"] as const;

/** What a page may change once the user allowed "Read and change your vault", each time with something the user does. */
export const VAULT_CHANGE_CALLS = ["createNote", "replaceInNote", "appendToNote", "moveNote", "setProperties", "createObject", "changeNoteType",
  "addTask", "editTask", "completeTask", "moveTask", "moveDoneTasks", "convertTaskToNote", "trashFile", "restoreFromTrash", "restoreVersion", "moveFolder",
  "renameTag", "renameProperty", "editTable", "createBase", "changeBase", "addComment", "editComment", "removeComment", "createDailyNote", "captureToInbox",
  "insertTemplate", "createCanvas", "changeCanvas", "createDrawing", "editDrawing", "editDiagram"] as const;

export const VAULT_READ = "vault:read", VAULT_CHANGE = "vault:change";
export type VaultAccess = typeof VAULT_READ | typeof VAULT_CHANGE;

const CHANGES = new Set<string>(VAULT_CHANGE_CALLS), READS = new Set<string>(VAULT_READ_CALLS);
const camel = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** What a request such as "vault.move-task" needs; null when a page has no such call. */
export function vaultAccess(method: string): VaultAccess | null {
  const name = method.startsWith("vault.") ? camel(method.slice("vault.".length)) : "";
  return CHANGES.has(name) ? VAULT_CHANGE : READS.has(name) ? VAULT_READ : null;
}
export const changesVault = (method: string) => vaultAccess(method) === VAULT_CHANGE;
export const vaultToolName = (method: string) => method.slice("vault.".length).replaceAll("-", "_");

/** What a template would fill in or run. */
export const TEMPLATE_CODE = /\{[{%#]|<%/;
