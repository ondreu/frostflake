// The tools beyond the everyday ones, and the groups the model asks for them
// by. Only the descriptions live here; what a tool does is loaded when it is
// first called.
import type { ToolSpec } from "./ai-providers.ts";
import type { NoteHost } from "./host.ts";

export type Area = "history" | "data" | "notes" | "organise" | "extras";
export type MoreTool = { spec: ToolSpec; offered: (host: NoteHost) => unknown; area: Area; write: boolean };

const text = { type: "string" }, number = { type: "number" }, flag = { type: "boolean" }, texts = { type: "array", items: text };
const CARD = "The user sees it first.";
const ASKS = "The user is always asked first.";

const spec = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolSpec =>
  ({ name, description, parameters: { type: "object", properties, ...(required.length ? { required } : {}) } });

const read = (area: Area, offered: MoreTool["offered"], ...of: Parameters<typeof spec>): MoreTool => ({ spec: spec(...of), offered, area, write: false });
const write = (area: Area, offered: MoreTool["offered"], ...of: Parameters<typeof spec>): MoreTool => ({ spec: spec(...of), offered, area, write: true });

const note = { type: "string", description: "Vault path or name of the note" };
const versions = (host: NoteHost) => host.listLocalVersions ?? host.listNoteVersions;
const tasks = (host: NoteHost) => host.planMoveDone && host.listTasks;
const table = { path: { type: "string", description: "A note with a Markdown table or ```csv block, or a .csv / .tsv sheet, by path or name" },
  table: { type: "number", description: "Which table of the note, from 1, when it has several" } };
const column = { description: "A column by its header, or its number from 1" };
const cells = { description: "add_row: an object by column header, or a list in column order; add_column: a list, one for each row" };
const TABLE_CHANGE = { type: "object", properties: {
  op: { type: "string", enum: ["set_cell", "add_row", "delete_row", "move_row", "add_column", "delete_column", "move_column", "sort", "to_csv"], description: "to_csv: turn a Markdown table into a CSV block of the note, so that it can hold formulas" },
  row: { type: "number", description: "Rows count from 1 below the header; 0 is the header. add_row: where it goes, the end without one" },
  column, value: { type: "string", description: "set_cell: the cell; add_column: the same in every row, such as a formula with [@Header]" }, values: cells, header: text, to: { type: "number", description: "move_row, move_column: the new number" },
  direction: { type: "string", enum: ["ascending", "descending"] }, keep_last: { type: "number", description: "sort: how many rows at the end stay there, such as a total" },
}, required: ["op"] };
const FILTERS = { type: "array", items: text, description: "Conditions that must all hold, in the Obsidian Bases language, e.g. file.hasTag(\"book\"), file.inFolder(\"Projects\"), status == \"open\"" };
const COLUMNS = { ...texts, description: "Property names; file.name is the note's name, formula.X a computed column" };
const FORMULAS = { type: "object", description: "Computed columns: name and expression, e.g. {\"Days left\": \"((date(due) - today()) / 86400000).round(0)\"}. An empty text removes one" };
const LAYOUT = { type: "string", enum: ["table", "cards", "list", "gallery", "board", "calendar", "timeline"] };
const SORT = { type: "array", items: { type: "object", properties: { property: text, descending: flag }, required: ["property"] } };
const date = { type: "string", description: "YYYY-MM-DD; today without one" };

export const MORE_TOOLS: MoreTool[] = [
  // History, Trash
  read("history", versions, "list_versions", "The saved earlier versions of one note, newest first, each with its id, time and size.", { path: note }, ["path"]),
  read("history", versions, "read_version", "The text of one saved version of a note; a long one in parts, as read_note gives them.", { path: note, version: { type: "string", description: "Its id from list_versions" }, from_line: { type: "integer" }, find: text }, ["path", "version"]),
  write("history", versions, "restore_version", `Put a saved version of a note back as its newest version; the present one stays in the history. ${CARD}`,
    { path: note, version: { type: "string", description: "Its id from list_versions" } }, ["path", "version"]),
  write("history", (host) => host.deleteNote, "trash_file", `Move a note or another file of the vault to the Trash. ${ASKS}`, { path: text }, ["path"]),
  read("history", (host) => host.listTrash, "list_trash", "The files in the Trash, and deleted files a saved version is still kept of."),
  write("history", (host) => host.restoreFromTrash, "restore_from_trash", `Bring a deleted file back. ${CARD}`,
    { name: { type: "string", description: "Its id, path or name from list_trash" } }, ["name"]),
  write("history", (host) => host.deleteForever, "delete_forever", `Delete a file in the Trash for good. This cannot be undone. ${ASKS}`,
    { name: { type: "string", description: "Its id, path or name from list_trash" } }, ["name"]),
  // Tables and sheets
  read("data", () => true, "read_table", "The header and numbered rows of a Markdown table or a CSV sheet. A formula cell comes with its formula and its present value.", table, ["path"]),
  write("data", () => true, "edit_table", `Change a Markdown table or a CSV sheet. The changes apply in order, all or none; row numbers are those of the step before. Read it first. In CSV a value that starts with = is a formula (load_tools explains them); the answer gives every formula's new value. ${CARD}`,
    { ...table, changes: { type: "array", items: TABLE_CHANGE } }, ["path", "changes"]),
  // Bases
  read("data", () => true, "query_base", "The rows a base (a saved view of notes, .base) shows, or notes matched by conditions. Without path or filters: all notes.",
    { path: { type: "string", description: "The .base file" }, view: { description: "A view's name or number from 1" }, filters: FILTERS, columns: texts, sort: SORT, limit: number }),
  write("data", (host) => host.createBaseFile && host.planBaseViewEdit, "create_base", `Create a base: a saved table, board, list or calendar of notes. ${CARD}`,
    { title: text, folder: { type: "string", description: "Where the file goes, \"\" for the root" }, layout: LAYOUT, filters: FILTERS,
      columns: COLUMNS, formulas: FORMULAS, sort: SORT, group_by: text, view_name: { type: "string", description: "The view's name; Table without one" } }, ["title"]),
  write("data", (host) => host.planBaseViewEdit, "change_base", `Change one view of a base, or add or delete a view. ${CARD}`,
    { path: text, view: { description: "A view's name or number from 1; the first without one" }, op: { type: "string", enum: ["change", "add", "delete"] },
      name: text, layout: LAYOUT, filters: FILTERS, columns: COLUMNS, formulas: FORMULAS, sort: SORT, group_by: text, limit: number }, ["path"]),
  // Comments
  read("data", (host) => host.listComments, "list_comments", "The comments of a note, numbered, each with the text it is on.", { path: note }, ["path"]),
  write("data", (host) => host.planCommentAdd, "add_comment", `Comment on a passage of a note. \`quote\` must occur exactly once. ${CARD}`,
    { path: note, quote: text, text: { type: "string", description: "The comment" } }, ["path", "quote", "text"]),
  write("data", (host) => host.planCommentEdit, "edit_comment", `Change a comment's text. ${CARD}`, { path: note, number: { type: "number", description: "From list_comments" }, text }, ["path", "number", "text"]),
  write("data", (host) => host.planCommentRemove, "remove_comment", `Remove a comment; the note's text stays. ${ASKS}`, { path: note, number: { type: "number", description: "From list_comments" } }, ["path", "number"]),
  // Diagrams
  read("data", (host) => host.mermaidModel, "read_diagram", "The Mermaid diagrams of a note: their nodes, edges or messages with the ids edit_diagram takes.", { path: note }, ["path"]),
  write("data", (host) => host.planMermaidEdit, "edit_diagram",
    `Change a flowchart, sequence, state or class diagram of a note; load_tools lists the operations. A new diagram, or another kind, is written as a \`\`\`mermaid block with the note tools; it is drawn as a test first. ${CARD}`,
    { path: note, diagram: { type: "number", description: "Which diagram of the note, from 1" }, operations: { type: "array", items: { type: "object", properties: { op: text }, required: ["op"], description: "op and its fields, e.g. {op: \"add_edge\", from: \"A\", to: \"B\", label: \"yes\"}" } } }, ["path", "operations"]),

  // Tasks
  write("notes", (host) => host.convertTask, "convert_task_to_note", `Turn a task into a note of its own (an object of type Task); the line becomes a link to it. ${CARD}`,
    { path: note, task: { type: "string", description: "The task's text as list_tasks gives it" }, line: { type: "number", description: "Its line, when the note says the same task twice" } }, ["path", "task"]),
  write("notes", (host) => host.planMoveTask && host.noteTasks, "move_task", `Move one task, with everything indented under it, to another note or project, or under a heading. A task that is a note of its own goes to another project by its \`project\` property. ${CARD}`,
    { path: note, task: { type: "string", description: "The task's text as list_tasks gives it" }, line: { type: "number", description: "Its line, when the note says the same task twice" },
      to: { type: "string", description: "The note or project it goes to, by path or name; leave out to stay in its note" }, heading: { type: "string", description: "Put it at the end of what is under this heading; without one it goes to the note's end" } }, ["path", "task"]),
  write("notes", tasks, "move_done_tasks", `Move done tasks, with what is indented under them, to the end of another note (made when missing). From one note, or without \`from\` from every note. ${CARD}`,
    { to: { type: "string", description: "The archive note, by path or name" }, from: { type: "string", description: "Only the done tasks of this note" },
      every_checkbox: { type: "boolean", description: "Also checked boxes without the vault's task tag" } }, ["to"]),
  // Daily note and Inbox
  read("notes", (host) => host.listDailyNotes, "read_daily_note", "The daily note of a day, when there is one.", { date }),
  write("notes", (host) => host.dailyNote && host.listDailyNotes, "create_daily_note", `Create the daily note of a day from the vault's template. Then write in it with append_to_note or replace_in_note. ${CARD}`, { date }),
  write("notes", (host) => host.captureNote, "capture_to_inbox", `Put a quick note in the Inbox, to be sorted later. ${CARD}`,
    { title: text, body: text, tags: texts }, ["title"]),
  read("notes", (host) => host.listInbox, "list_inbox", "What waits in the Inbox."),
  write("notes", (host) => host.listInbox, "process_inbox", `Deal with one Inbox note: mark it done as the vault's settings say, move it to a folder, or put it in the Trash. ${CARD}`,
    { path: note, action: { type: "string", enum: ["done", "move", "trash"] }, folder: { type: "string", description: "move: where" } }, ["path", "action"]),
  // Templates and types
  read("notes", (host) => host.listTemplates, "list_templates", "The vault's templates."),
  write("notes", (host) => host.insertTemplate && host.listTemplates, "insert_template", `Add a template to a note, its dates filled in. ${CARD}`,
    { path: note, template: { type: "string", description: "Name or path from list_templates" }, at: { type: "string", enum: ["start", "end"] } }, ["path", "template"]),
  write("notes", (host) => host.previewTypeChange && host.objectTypes, "change_note_type", `Make a note an object of another type. Properties the new type lacks stay in the note. A note without a type gets one with set_properties: type. ${CARD}`,
    { path: note, type: text, map: { type: "object", description: "Old property name to the new type's property name, or null to leave it out" } }, ["path", "type"]),

  // Over the whole vault
  write("organise", (host) => host.planTagRename && host.applyTagRename, "rename_tag", `Rename a tag in every note. ${ASKS}`, { from: text, to: text }, ["from", "to"]),
  write("organise", (host) => host.previewBulkChange && host.applyBulkChange, "rename_property", `Rename a property in every note, template and view. ${ASKS}`, { from: text, to: text }, ["from", "to"]),
  write("organise", (host) => host.planFolder && (host.moveFolder ?? host.renameFolder), "move_folder", `Move or rename a folder with what is in it; links are updated. ${ASKS}`,
    { path: text, new_path: { type: "string", description: "The folder's whole new path" } }, ["path", "new_path"]),

  // Home, pins, attachments, PDF
  read("extras", (host) => host.hearthRead, "read_home", "The cards of Home (Hearth, the dashboard): what page each runs, its version, whether it runs, why it stopped and its last errors."),
  read("extras", (host) => host.hearthRead && host.readArtifact && host.hearthArtifactRead, "try_card", "Run a card, or an artifact file as a card, the way Home does, with its present permissions. Tells errors and what needs the user's click; it clicks and changes nothing. Say that a card works only after this.",
    { card: { type: "string", description: "Title or id from read_home" }, path: { type: "string", description: "An artifact file, instead of card" } }),
  write("extras", (host) => host.hearthRead && host.hearthWrite && host.hearthCardWrite, "add_home_card", `Add a card to Home (Hearth, the start page): a small page, like an artifact. Give path to let it follow a saved artifact, so that later changes show; html only for a page of its own. With card and path, a card that is there follows the file from now on. It is test-run first. ${CARD}`,
    { title: text, html: text, path: { type: "string", description: "A saved .artifact.html file" }, card: { type: "string", description: "A card from read_home that should follow path" } }),
  write("extras", (host) => host.hearthRead && host.hearthWrite, "remove_home_card", `Take a card off Home; its page is kept. ${ASKS}`, { card: { type: "string", description: "Title or id from read_home" } }, ["card"]),
  read("extras", (host) => host.listPinned, "list_pins", "The pinned notes, in order."),
  write("extras", (host) => host.pin && host.listPinned, "pin_note", `Pin a note, or move a pinned one. ${CARD}`, { path: note, position: { type: "number", description: "From 1; last without one" } }, ["path"]),
  write("extras", (host) => host.unpin && host.listPinned, "unpin_note", `Take a note off the pins. ${CARD}`, { path: note }, ["path"]),
  write("extras", (host) => host.importAttachment, "import_attachment", `Save a file into the vault: one the user attached to this chat (\`attachment\`), or a text file from \`text\`. With \`note\`, it is also embedded at that note's end. ${CARD}`,
    { attachment: { type: "string", description: "The attached file's name" }, text, name: { type: "string", description: "File name with extension" }, folder: text, note }),
  read("extras", (host) => host.readAttachment, "read_pdf", "The text of a PDF file in the vault.", { path: text, from_page: number, to_page: number }, ["path"]),
];

export type GroupName = "writing" | "find" | "tasks" | "history" | "tables" | "bases" | "comments" | "daily" | "types" | "organise" | "canvas" | "artifacts" | "home" | "diagrams" | "files";

/** What the model reads to choose, and the tools each group brings. */
export const GROUPS: Record<GroupName, { about: string; tools: string[] }> = {
  writing: { about: "no tools: how callouts, links to a block, live copies, properties, tasks and other parts of a note are written", tools: [] },
  find: { about: "links between notes, tags, files by kind, notes changed per day", tools: ["note_links", "list_tags", "notes_with_tag", "count_notes_by_day", "list_files"] },
  tasks: { about: "list, add, edit, complete and move tasks between notes and projects; task to note; move done tasks to a note", tools: ["list_tasks", "query_tasks", "add_task", "edit_task", "complete_task", "move_task", "convert_task_to_note", "move_done_tasks"] },
  history: { about: "earlier versions and restoring them; Trash, restore, delete for good", tools: ["list_versions", "read_version", "restore_version", "trash_file", "list_trash", "restore_from_trash", "delete_forever"] },
  tables: { about: "read and change Markdown tables and CSV sheets; formulas in CSV (budgets, sums, lists of figures)", tools: ["read_table", "edit_table"] },
  bases: { about: "query, create and change bases (saved views of notes)", tools: ["query_base", "create_base", "change_base"] },
  comments: { about: "read, add, change and remove comments", tools: ["list_comments", "add_comment", "edit_comment", "remove_comment"] },
  daily: { about: "today's daily note; capture to the Inbox and sort it", tools: ["read_daily_note", "create_daily_note", "capture_to_inbox", "list_inbox", "process_inbox"] },
  types: { about: "templates, properties, object types, changing a note's type", tools: ["list_templates", "insert_template", "set_properties", "list_object_types", "list_objects", "create_object", "create_object_type", "change_note_type"] },
  organise: { about: "rename or move a note or folder; rename a tag or property everywhere", tools: ["move_note", "rename_tag", "rename_property", "move_folder"] },
  canvas: { about: "canvases and Excalidraw drawings", tools: ["read_canvas", "create_canvas", "change_canvas", "read_drawing", "create_drawing", "edit_drawing"] },
  artifacts: { about: "interactive pages, shown in the answer or kept as files", tools: ["show_artifact", "read_artifact", "create_artifact", "replace_in_artifact"] },
  home: { about: "Home dashboard cards: what runs there, adding, trying; pinned notes", tools: ["read_home", "add_home_card", "remove_home_card", "try_card", "list_pins", "pin_note", "unpin_note"] },
  diagrams: { about: "Mermaid diagrams in notes", tools: ["read_diagram", "edit_diagram"] },
  files: { about: "save an attachment into the vault; read the text of a PDF", tools: ["import_attachment", "read_pdf"] },
};

const GROUP_OF = new Map(Object.entries(GROUPS).flatMap(([group, { tools }]) => tools.map((name) => [name, group as GroupName])));

/** The groups a chat already has: asked for with load_tools, or one of their tools was called. */
export function loadedGroups(turns: readonly { role: string; toolCalls?: { name: string; args: Record<string, unknown> }[] }[]): Set<GroupName> {
  const loaded = new Set<GroupName>();
  for (const turn of turns) {
    for (const call of turn.toolCalls ?? []) {
      if (call.name === "load_tools") for (const group of askedGroups(call.args)) loaded.add(group);
      const group = GROUP_OF.get(call.name);
      if (group) loaded.add(group);
    }
  }
  return loaded;
}

export function askedGroups(args: Record<string, unknown>): GroupName[] {
  const asked = Array.isArray(args.groups) ? args.groups : [args.groups ?? args.group];
  return asked.filter((name): name is GroupName => typeof name === "string" && Object.hasOwn(GROUPS, name));
}

export const groupOf = (tool: string): GroupName | undefined => GROUP_OF.get(tool);
