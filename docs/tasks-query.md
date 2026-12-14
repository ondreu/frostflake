# Tasks query blocks

Frostflake runs the Obsidian Tasks plugin's query syntax (the public
documentation's Quick Reference) over its own task index. The parser and
evaluator are pure core code (`pkm_core::tasks_query`); the hosts call
them. Rendering a live block in the note editor is the UI refactor's
work; this slice delivers parse + evaluate + host call.

## Supported subset

One instruction per line inside a fenced `tasks` block. Comment lines
(`# …`) and blank lines are ignored. Instructions are case-insensitive.

Filters:

- `done`, `not done`
- Dates for `due`, `scheduled`, `starts`/`start`, `created`, and `done`
  (the completion date): `(before|after|on|on or before|on or after) <date>`
  and `in <date>` / `in <date> <date>` / `in this|last|next week|month|quarter|year`.
  A date is `YYYY-MM-DD`, `today`, `tomorrow`, or `yesterday`. A week
  starts on Monday. `has due date` / `no due date` (and the same words
  for the other date fields).
- `path includes <text>` / `path does not include <text>`
- `tags include <tag>` (also `tag includes …`, `tags do not include …`)
- `description includes <text>` / `description does not include <text>`
- `priority is [above|below|not] <highest|high|medium|low|lowest|none>`
- `heading includes <text>` / `heading does not include <text>` — the
  nearest heading above the task in its note.
- `is recurring` / `is not recurring` (a task with a repeat rule)
- `has tags` / `no tags`
- `happens (before|after|on|on or before|on or after|in) <date>` - the
  task's effective date (due, else scheduled, else start) satisfies the
  comparison; a task with none of the three never happens

Boolean combination: separate filter lines are ANDed; `AND`, `OR`,
`NOT`, and `XOR` with parentheses combine expressions
(`(filter) AND NOT (other)`, `NOT (filter)`).

Presentation (parsed and returned; the renderer decides what to draw):

- `sort by <field> [asc|desc]` — one sort per block; the sort is stable
  (ties keep input order), tasks without the sorted date come last.
- `group by <field>` — one group per block; empty-value groups come
  last, date groups in date order, priority groups high to low.
- `limit <n>` — applied after sorting.
- `hide <text>` / `show <text>` — returned as flags, in block order.

Fields: `due`, `scheduled`, `start`, `created`, `done`, `priority`,
`path`, `folder`, `filename`, `description`, `heading`, `status`,
`tags`, and (grouping only) `recurrence`.

## Differences from the plugin

- Tasks are the vault's checkbox tasks under Frostflake's global filter
  (`#task` by default, `.frostflake/tasks.json`), any status. Inline
  fields (`[due:: …]`, `(due:: …)`), the emoji forms (`📅 ⏳ 🛫 ➕ ✅ 🔁`,
  priority `🔺 ⏫ 🔼 ⏬ 🔽`), and `description` (the display text with
  fields removed) come from the existing metadata parser.
- `tags include` matches the exact normalized tag (no descendants).
- No regex filters, no `{{query.file.…}}` templates, no presets, no
  `filter by function` / `group by function`, no `view …`, no
  `short mode`/`full mode`, no task dependencies or `id`, no
  `sort by random`, no invalid-date filters, and no `explain`. An unknown or malformed instruction is a typed
  `invalid_task_query` error naming the line; the block source is never
  modified.
- One `group by`, one `sort by`, and one `limit` per block; a repeated
  line replaces the earlier one. `limit groups` is accepted as `limit`
  (applied as a task limit, not a group limit - see the flow doc's open
  questions).
- Completion is one planner everywhere: marking done stamps the
  completion date and, for a recurring task, spawns the next occurrence
  directly after the completed line (dates advanced from the task's own
  dates, or from today with `when done`; `pkm_core::task_dates`).
  Natural dates (`tomorrow`, `fri`, `next week`, `in 3 days`) are
  accepted by the Add-task form, the details editor, MCP `add_task` /
  `edit_task` / `complete_task` reschedule, and resolved against today;
  stored lines always keep `YYYY-MM-DD`.

## Hosts

- Desktop/web host: `NoteHost.queryTasks(source, today?)` returning
  `{ tasks, groups?, hide?, show? }`; each task has path, revision,
  line, byte range, status, text, dates, priority, repeat, tags, and
  heading. `today` defaults to the host's local date.
- MCP: `query_tasks { source, today? }`.
- Web: `Core.queryTasks` over the host-supplied note index through
  `pkm_tasks_query`; the browser host builds that index from the stored
  notes (the same index `listTasks` reads) with each task's heading.
