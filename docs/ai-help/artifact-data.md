- Read vault data only with these functions; each returns a promise and the user is asked before the first use:
  frostflake.query.tasks({ query }) -> [{ token, text, status: "open"|"done"|…, due: "YYYY-MM-DD"|null, priority, note: { token, title } }]; query lines such as "not done", "due before 2026-01-31", "due on or before today", "due after today", "sort by due asc", joined with \n
  frostflake.query.recentNotes() / pinnedNotes() / frequentNotes() -> [{ token, title }]
  frostflake.query.search({ text }) -> [{ token, title, excerpt }]; plain words, no search by tag or property
  frostflake.query.dailyNote() -> { exists, day, token, title, preview }
  frostflake.query.dailyNotes({ from, to }) -> [{ day, token }] with YYYY-MM-DD days
  frostflake.query.notePreview({ token }) -> { title, text }; the first lines, without the properties
  frostflake.query.base({ name, view }) -> { columns: [{ id, name }], rows: [{ token, title, cells }] }; name is the path of a .base file, view a view's name; cells are in column order. The way to list notes by tag, type or property: make the base first if there is none
- To open a note, no script is needed: put data-open-note="${note.token}" on the element (a row, a button). For a task it is task.note.token. A token comes from a query; a path or a title is not one.
- These need the user's click: frostflake.action.toggleTask({ token }), openNote({ token }), openDaily(), openTasks(), appendDaily({ line }), appendNote({ note, line }), captureInbox({ text }), createFromTemplate({ title, template }), and state.append, state.replace. One click allows one of them, for 1.5 seconds. Load the data first and call it directly in the click or submit handler: button.addEventListener("click", async () => { try { await frostflake.action.toggleTask({ token }); await load(); } catch (error) { say(error.message); } }). On load, in setTimeout or as a second action it is refused.
- appendNote adds one line at the end of any note: note is its path or its name, such as "Garden/Plan", or give the token of a query instead of note. The user is asked once for each note, and can undo each line. A task is a line too: "- [ ] Text #task".
- Wrap these calls in try/catch and show the error text. "Permission denied." means that the user said no; go on without it.
