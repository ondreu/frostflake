// Written from docs/ai-help by a test in crates/pkm-mcp/src/help.rs, so that the
// app's assistant and MCP clients read the same. Change the files there, then run
// UPDATE_AI_HELP=1 cargo test -p pkm-mcp help
export const ARTIFACT_PAGE = `- Write one HTML document: <!doctype html><meta charset="utf-8"><title>Short title</title>, then <main id="app">…</main>, then one inline <script>. No external files, no src, no import, no iframe, no <canvas>.
- <style> blocks and CSS classes have no effect. The app styles elements by data-ui: list, row, stack, title, meta, lead, empty, actions, chips, chip (button, with aria-pressed), check (button, round tick), link (button), primary (button), field (input or textarea with an id), big, nav, week, day, habit, streak, entry, date, dot, tick, note (button), spacer. data-tone may be done, due, late, on or today. Plain h2, p, table, button, input, select and ul are styled too.
- For layout use inline style: flex and grid, gap, padding, margin, width, border, border-radius, background, color, font-size, font-weight, text-align, overflow, position relative or absolute, transform, transition. No url().
- Colors: use currentColor, var(--color-text), var(--color-text-muted), var(--color-surface-2), var(--color-border), var(--color-accent), var(--color-accent-soft), var(--color-danger), var(--color-success), so that light and dark both work. A fixed background needs a fixed text color with it.
- Draw charts, icons and games with inline <svg> (g, path, rect, circle, ellipse, line, polyline, polygon, text, tspan) or with elements.
- The script has the usual DOM: querySelector, createElement, innerHTML, append, classList, dataset, style, addEventListener (click, input, change, submit, and keydown for Enter in a field), forms with FormData, setTimeout, setInterval and requestAnimationFrame (at most every 50 ms, 50 at a time). It has no fetch, localStorage, alert, element sizes, Intl or keyboard events outside fields. Write dates and numbers by hand.
- It must fit from 340 to 900 px wide without scrolling sideways: use flex-wrap, or grid-template-columns: repeat(auto-fit, minmax(…, 1fr)). Give every button and field a name.
- Keep the artifact's own small data with frostflake.state.get() -> [records] and frostflake.state.append(record).`;
export const ARTIFACT_DATA = `- Read vault data only with these functions; each returns a promise and the user is asked before the first use:
  frostflake.query.tasks({ query }) -> [{ token, text, status: "open"|"done"|…, due: "YYYY-MM-DD"|null, priority, note: { token, title } }]; query lines such as "not done", "due before 2026-01-31", "due on or before today", "due after today", "sort by due asc", joined with \\n
  frostflake.query.recentNotes() / pinnedNotes() / frequentNotes() -> [{ token, title }]
  frostflake.query.search({ text }) -> [{ token, title, excerpt }]; plain words, no search by tag or property
  frostflake.query.dailyNote() -> { exists, day, token, title, preview }
  frostflake.query.dailyNotes({ from, to }) -> [{ day, token }] with YYYY-MM-DD days
  frostflake.query.notePreview({ token }) -> { title, text }; the first lines, without the properties
  frostflake.query.base({ name, view }) -> { columns: [{ id, name }], rows: [{ token, title, cells }] }; name is the path of a .base file, view a view's name; cells are in column order. The way to list notes by tag, type or property: make the base first if there is none
- To open a note, no script is needed: put data-open-note="\${note.token}" on the element (a row, a button). For a task it is task.note.token. A token comes from a query; a path or a title is not one.
- These need the user's click: frostflake.action.toggleTask({ token }), openNote({ token }), openDaily(), openTasks(), appendDaily({ line }), captureInbox({ text }), createFromTemplate({ title, template }), and state.append, state.replace. One click allows one of them, for 1.5 seconds. Load the data first and call it directly in the click or submit handler: button.addEventListener("click", async () => { try { await frostflake.action.toggleTask({ token }); await load(); } catch (error) { say(error.message); } }). On load, in setTimeout or as a second action it is refused.
- No function writes into a note you name: a task can be added with appendDaily({ line: "- [ ] Text #task" }), a thought with captureInbox.
- Wrap these calls in try/catch and show the error text. "Permission denied." means that the user said no; go on without it.`;
