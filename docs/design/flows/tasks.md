# Tasks flow

Agreed with the user on December 22, 2026, from sketches (desktop and phone).
Behaviour of record; `docs/tasks-query.md` is the query-language reference.

## What the user said

1. A task is not "a checkbox". Our own mark (`#task`) tells the two apart, and
   nobody may ever see that mark.
2. Panels rather than plain inline text.
3. A task can be an object like any other, in its own folder, so it can be
   linked elsewhere. Converting must be easy, with no metadata kept twice.
4. Every status has its own look, cancelled included.

## The journey

- **Write.** Quick add on top of the overview, "/task" in a note, or "Add
  task" in Daily. Typing a sentence is enough: "Call Ada tomorrow !high". What
  the app understood shows as chips before anything is saved.
- **See.** In a note the task is a panel with its title and chips. Raw fields
  show only in Source view.
- **Change.** Click the chip of what should change. A click on the title opens
  the one edit window, the same from everywhere. The options menu has Edit,
  Move to tomorrow, Turn into an object, Change to an ordinary checkbox,
  Duplicate and Delete.
- **Finish.** Tap the status. A repeating task writes its next occurrence in
  the same save. Holding or right-clicking offers all statuses.
- **Grow.** "Turn into an object" makes a note of type Task in `Tasks/`. The
  old line is now a link that looks and works like the task it was, and so
  does every other link to it. Undo restores both files.
- **Look over.** List, Board, Matrix; or an overview inside a note, built by
  clicking.

## Decisions and their reasons

| Decision | Why |
| --- | --- |
| An object owns its fields; the line is only a link | Two copies would drift apart, and one tick would have to change two files |
| The status of an object uses the type's own words (`status: Done`) | It stays a normal object in Bases and in Obsidian's properties |
| A repeating object stays one note and moves its dates | A new note for each week would fill the folder and break links to it |
| Quick adding goes to today's daily note | No question to answer; the edit window can pick a note |
| Emoji fields are converted only when that task is edited | Opening a vault must not change it |
| Fields and tags inside code, links and comments are text | They belong to what the user quoted or linked |
| After a change elsewhere, one of several equal tasks is a conflict | Its words no longer say which one it is |
| Reopening takes the next occurrence back only from its place and exactly as written; otherwise it stays, and the message says so | An edited task is the user's |
| Cancelled tasks are hidden until Filter shows them | They are kept for the record, not for work |
| Cancelling a repeating task ends the repeat | Otherwise a cancelled task keeps coming back |

## What to know about Obsidian

- Task lines stay fully usable by the Tasks plugin in its Dataview mode.
- A task turned into an object is a note to Obsidian: the plugin does not list
  it, Bases and properties do.

## Parity

| Capability | Desktop | Web | Phone | MCP |
| --- | --- | --- | --- | --- |
| Add, with words read as fields | yes | yes | yes | `add_task` with fields |
| Edit every field | yes | yes | yes | `edit_task` |
| Complete, repeat, reopen, move | yes | yes | yes | `complete_task` |
| Turn into an object | yes | yes | yes | `convert_task` |
| List, Board, Matrix | yes | yes | yes, own layout | `list_tasks` |
| Query blocks | yes | yes | yes | `query_tasks` |
| Settings file with a problem | shown, with Reset | same | same | error |
