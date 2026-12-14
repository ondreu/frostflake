# Tasks flow

Status: target journey for the December 13 refinement (`iris/refine-tasks`).
Baseline: `origin/main` (`a2da34b1`). Specification of record for behaviour;
`docs/tasks-query.md` remains the query-syntax reference.

## Current journey (as walked)

Desktop and web share `packages/ui`; phone is the same UI at the mobile
breakpoint; MCP is separate Rust tools. All five host methods exist on both
app hosts (`listTasks`, `queryTasks`, `taskFilter`, `addTask`,
`planTaskEdit`).

- **Capture.** One task dialog serves the Tasks view, the command palette
  (New task…), the editor slash command (New task) and the Daily note's Add
  task button. It has a description, status, priority, due/scheduled/start
  dates, recurrence and an optional note; natural dates are accepted and the
  line is written in the Obsidian Tasks emoji syntax the core parses. The
  status is applied through the shared status planner after the one-line
  append. `task-dialog-model.ts` is the pure contract shared by every entry
  point; `task-dialog.tsx` is the only dialog component.
- **Dates/priority.** Details panel edits due/scheduled/start (native date
  inputs, `YYYY-MM-DD` only), priority (select) and the repeat text.
  Created/completion are display-only. No natural input anywhere.
- **Recurrence.** Parsed, shown as a chip, editable as free text and
  queryable (`is recurring`, `group by recurrence`), but completing a task
  never creates the next occurrence on any surface.
- **Views.** List groups Overdue/Today/Next 7 days/Later/No date behind
  chips Open/Today/Next 7 days/Done; Board (Todo/In progress/Done,
  Cancelled opt-in) and Matrix (importance = high/highest priority,
  urgency = due within `tasksUrgencyDays`) are desktop-only; phone is
  List-only.
- **Edit from a view.** The Tasks view edits fully via the context panel
  (`TaskDetails`); Board/Matrix cards only select (double-click opens).
  Query-block rows toggle only; metadata is read-only chips.
- **Query blocks.** ```` ```tasks ```` blocks run the documented subset
  (see `docs/tasks-query.md`); unsupported lines fail with a typed
  `invalid_task_query` naming the line, shown as a bare alert.
- **Filter setting.** Settings -> Tasks has the tag field plus workspace
  preferences (default view, completed-in-list, matrix urgency). A malformed
  `.frostflake/tasks.json` locks the field read-only with no recovery path.
- **External vaults.** The parser reads Obsidian Tasks syntax: bracket
  `[due:: ]` and paren `(due:: )` inline fields, emoji dates/priorities/
  repeat. Rewrites keep the first occurrence's form; missing fields are
  inserted bracket-style before a trailing block id.

## Ranked friction points

1. **Recurring tasks never recur.** Completing a repeat task just stamps it
   done; no next occurrence is created on any surface. The core expectation
   of the Tasks syntax is broken for daily use.
2. **Three divergent "complete" behaviours.** Tasks view/MCP go through
   `plan_task_edit` (mark + `[completion:: today]`); the editor checkbox
   and query-block toggle flip one byte and never stamp completion; custom
   marks (`/`, `-`) collapse or become untoggleable (`[/]` reads as no
   checkbox in blocks). The same line stores different data depending on
   where it was clicked.
3. **No natural dates.** `tomorrow`, `fri`, `next week` are refused with
   `invalid_value`; only exact `YYYY-MM-DD` works. Capture needs a picker.
4. **Default `#task` filter hides plain checkboxes.** Editor/slash capture
   inserts no tag, so a beginner's typed tasks never appear until they find
   Settings and clear the filter.
5. **Phone settings-poor.** Board/Matrix switcher, default-view and urgency
   settings are hidden on phones; details render inline at the page bottom
   with no scroll/focus move.
6. **No board status change.** Board/Matrix are select-only; status changes
   need the details panel.
7. **Query-block editing is toggle-only**, and its toggle uses the one-byte
   behaviour from friction 2.
8. **Capture is narrow.** The Add form's note path is free text with no
   picker; a missing non-daily target errors; Daily and Inbox have no
   add-task; the slash Task item inserts no filter tag.
9. **Chips mislead.** "Today" means due today *or overdue*; there is no
   Upcoming chip; undated tasks show only under Open.
10. **Unsupported query lines are a bare alert** with no pointer to the
    supported syntax.
11. **Dangerous details.** Field edits silently delete duplicate
    occurrences; emoji-date edits drop a trailing time; invalid bracket
    dates vanish from views with no warning; a malformed tasks.json locks
    the settings field; saving the filter clobbers other keys in the file.

Safe by contrast: every planned edit is a one-line byte patch at a checked
revision, bytes outside the line never change, and query parsing never
writes the block source.

## Target journey

One completion semantics everywhere, planned by the core:

- **Capture anywhere.** Editor checkbox and slash insert the vault's filter
  tag when the vault has one; the Add form accepts natural due/scheduled/
  start text (`tomorrow`, `fri`, `next week`, `in 3 days`, `2026-12-20`)
  and repeat text (`every week`, `every weekday`, `when done`); MCP
  `add_task` accepts structured `due`/`scheduled`/`start`/`priority`/
  `repeat`/`tags` and composes the plugin syntax; Daily/Inbox keep no new
  capture (the Tasks dock is the capture surface there).
- **Complete.** One planner (`plan_task_completion`): mark + completion
  stamp on done, stamp removal on reopen, and - for a recurring open task
  marked done - the next occurrence inserted directly after the completed
  line in the same note, advanced from the original dates (or from today
  with `when done`). Used by the editor checkbox, the Tasks view, query
  blocks and MCP `complete_task`. An unparseable repeat rule still
  completes the task and says so in the status line; nothing is lost.
- **Edit from views.** Board/Matrix cards get an explicit status select;
  query-block rows get due/priority selects and a status select, all
  planned by the same core edits at the queried revision. The Tasks view
  keeps its details panel (full field editor, natural dates).
- **Views.** Chips renamed to the words they mean: Open, Today & overdue,
  Upcoming (next 7 days, overdue included), Done. List groups unchanged.
  Phone keeps List but shows the settings that apply (completed-in-list,
  urgency note) and moves focus to the inline details when a task is
  selected.
- **Date input.** One natural-date parser (shared core, lazy module):
  `today`, `tomorrow`, `yesterday`, `in N days/weeks`, weekday names
  (`fri`, `friday`, `next friday`), `next/last week|month|year`, strict
  `YYYY-MM-DD`. Unparseable text is refused in words; the core field
  planner still accepts only `YYYY-MM-DD`, so preservation of stored bytes
  is unchanged and external-syntax lines keep their form.
- **Query blocks.** Common daily filters all work (`happens`, `is recurring`,
  `is not recurring`, `has tags`, `no tags`; `due before today` covers
  overdue); unsupported lines still error with `invalid_task_query` naming
  the line, now with a "Supported filters are listed in docs/tasks-query.md"
  sentence. `limit groups` keeps its current meaning (applied as `limit`) -
  flagged below.
- **Filter settings.** A malformed `.frostflake/tasks.json` shows the error
  and a Reset button instead of locking the field; saving preserves other
  keys already in the file.
- **External vaults.** Unchanged parser contract: emoji, bracket and paren
  forms read identically; edits rewrite in the found form; the completion
  stamp keeps the line's existing form when one is present and is inserted
  bracket-style only when absent (existing behaviour, now on every surface).

## Parity

| Capability | Desktop | Web | Phone | MCP |
| --- | --- | --- | --- | --- |
| Capture (Add form / editor / slash) | yes | yes | yes | `add_task` (+structured fields) |
| Natural due/scheduled/start input | yes (form + details) | yes | yes | structured `due`/`scheduled`/`start` (YYYY-MM-DD or natural words) |
| Priority/repeat capture | yes | yes | yes | structured fields |
| Recurring next occurrence on complete | yes (editor, view, query) | yes | yes | `complete_task` (+`next` in receipt) |
| Today/Upcoming/Overdue chips, List | yes | yes | yes | `list_tasks`/`query_tasks` |
| Board/Matrix | yes | yes | yes (List-only by design) | n/a |
| Edit from view (status + fields) | yes | yes | yes (inline details) | `complete_task` + new `edit_task` |
| tasks query blocks | yes | yes | yes | `query_tasks` |
| Filter settings | yes | yes | yes (filter + completed; urgency applies, setting desktop-only) | read via `task_filter`; no write tool |
| External Tasks syntax | yes | yes | yes | yes |

## Product decisions for the user

1. **Default task filter.** Today a vault without a setting only counts
   `#task` checkboxes, so plain `- [ ]` lines typed in the editor are
   invisible everywhere. Recommendation (implemented, reversible):
   keep `#task` as the default for *listing*, but make editor/slash capture
   insert the filter tag, so every capture path lands in the list.
   Alternative: default to "every checkbox" (`filter: ""`) for new app
   vaults. Say the word if you prefer that instead.
2. **Recurrence advance base.** Recommendation (implemented): advance from
   the task's own dates by default, from today only with `when done`
   (the plugin's rule). Overdue recurrences spawn once, not once per
   missed cycle.
3. **`limit groups` meaning.** The plugin limits groups after grouping;
   ours currently applies it as a plain task limit. Recommendation
   (implemented): keep plain-limit behaviour for now (no silent change to
   existing blocks); true group-limiting is a follow-up.
4. **Completion stamp on the editor checkbox.** Recommendation
   (implemented): editor and query-block toggles now stamp
   `[completion:: today]` like the Tasks view does, so `due before today`
   style queries and the weekly review see one consistent history.
