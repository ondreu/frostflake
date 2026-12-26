# Task overviews (`tasks` blocks)

An overview is a fenced `tasks` block in a note. The app draws it as a list of
tasks with a title and **Edit overview**, a window that builds the query by
clicking; nobody has to know the language below. The block's text is the
Obsidian Tasks plugin's query language, so a block written there works here and
the other way round.

Parser and evaluator are pure core code (`pkm_core::tasks_query`, and
`pkm_core::task_script` for the `by function` lines). The hosts give them the
vault's tasks and today's date. A query never writes anything, and a line the
app does not know is an `invalid_task_query` error that names the line.

## The language

One instruction per line; a line ending in `\` continues on the next one, `\\`
at the end is a real backslash. `#` starts a comment line. Filter lines are all
required. Words are case-insensitive.

### Filters

| Filter | Forms |
| --- | --- |
| State | `done`, `not done`, `status.type is [not] TODO/IN_PROGRESS/ON_HOLD/DONE/CANCELLED/NON_TASK`, `status.name …` (text) |
| Dates | `due`, `scheduled`, `starts`, `created`, `done`, `cancelled`, `happens` with `before`, `after`, `on`, `in`, `on or before`, `in or before`, `on or after`, `in or after` |
| Date presence | `has due date`, `no due date`, `due date is invalid` (and the other fields) |
| Text | `path`, `root`, `folder`, `filename`, `heading`, `description`, `tags`, `recurrence`, `status.name`, `id` with `includes`, `does not include`, `regex matches /…/i`, `regex does not match /…/` |
| Priority | `priority is [above/below/not] highest/high/medium/none/low/lowest` |
| Other | `is recurring`, `is blocked`, `is blocking` (and `is not …`), `has tags`, `has id`, `has depends on` (and `no …`), `exclude sub-items` |
| Function | `filter by function <expression>` |

A date is `2026-12-22`, two dates (a range), `2026-W52`, `2026-12`, `2026-Q4`,
`2026`, `this/last/next week/month/quarter/year`, or words (`today`,
`tomorrow`, `friday`, `next friday`, `in 3 days`). Weeks start on Monday.

`AND`, `OR`, `NOT` and `XOR` combine filters in `(…)`, `[…]`, `{…}` or `"…"`.
`NOT` binds tightest, then `XOR`, `AND`, `OR`.

### Order, groups, limits

- `sort by <field> [reverse]`, any number of lines, the first counts most:
  `status`, `status.name`, `status.type`, `description`, `path`, `folder`,
  `filename`, `heading`, `priority`, `urgency`, `recurring`, `tag [n]`, `id`,
  `random` (the same order all day), every date, or `function [reverse] …`.
- `group by <field> [reverse]`, any number of lines, each a level deeper: the
  fields above without `random`, and `backlink`, `root`, `recurrence`, or
  `function [reverse] …`.
- `limit [to] <n> [tasks]`, `limit groups [to] <n> [tasks]` (per group).

### What a row shows

`hide <detail>` and `show <detail>`: `tags`, `id`, `depends on`, `priority`,
`recurrence rule`, `on completion`, the six dates (`due date`, …), `backlink`,
`edit button`, `postpone button`, `urgency`, `task count`, `toolbar`, `tree`.
`short mode`, `full mode` and `explain` work too.

### Presets, placeholders, the vault's own settings

- `preset <name>` or `{{preset.<name>}}`: `this_file`, `this_folder`,
  `this_folder_only`, `this_root`, `hide_date_fields`, `hide_non_date_fields`,
  `hide_query_elements`, `hide_everything`, and the vault's own.
- `{{query.file.path}}`, `pathWithoutExtension`, `root`, `folder`, `filename`,
  `filenameWithoutExtension`, `property('name')`: the note the block stands in.
- `.frostflake/tasks.json` may hold, next to `filter`: `presets` (name → lines),
  `globalQuery` (lines every overview starts with; `ignore global query` in a
  block turns it off), and `statuses`, the vault's own statuses
  (`{"symbol": "h", "name": "Waiting", "type": "ON_HOLD", "next": " "}`).

### Functions

`filter/sort/group by function` run in a small interpreter for the part of
JavaScript such lines use. It is not a JavaScript engine: a function sees the
task, `query.file` and `query.allTasks`, and nothing else. There is no global
object, file, network or clock behind it, and each run has a step limit.
`query.allTasks` is refused in a vault with more than 100,000 tasks.

- Language: arithmetic, comparison, logic, `?:`, `??`, `?.`, template strings,
  arrays, regular expressions, arrow functions, `const`/`let`, `if`/`else` and
  `return`.
- Methods: the usual ones of strings, arrays, numbers and `Math`, and
  `moment()` with `format`, `add`, `subtract`, `startOf`, `endOf`, `diff`, the
  `is…` comparisons and `fromNow`. `moment()` is the query's today.
- A task has the plugin's documented properties (`task.due.moment`,
  `task.status.type`, `task.file.folder`, `task.priorityNumber`, …).
- Not supported, and refused with an error in words: loops, `function`,
  `class`, `new`, `async`, assignment to an existing name, times of day.

## Differences from the plugin

- A task is what carries the vault's task mark (`filter`, `#task` by default),
  and notes of type Task. The mark itself is never shown and never matches:
  `tags include task` finds a tag that contains "task", not every task.
- `show tree` shows the tasks under a task, not its plain list items.
- `hide toolbar` and `show toolbar` are accepted and change nothing: the title
  row stays, because Edit overview lives there.
- `explain` names the query's lines and dates, in the app's own words.
- Regular expressions have no look-around and no back-references.

## Hosts

- App: `NoteHost.queryTasks(source, today?, path?)`.
- MCP: `query_tasks { source, today?, path? }`.
- Both go through one door in the core, `pkm_retrieval::task_api`.
