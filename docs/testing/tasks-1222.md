# Tasks redesign: verification (December 22, 2026)

Synthetic vaults only, in throwaway browser profiles. Pictures are in
`docs/testing/tasks-1222/`: `before-*` is `main` at `09016d4b`, `after-*` this
change, both on the same three notes, desktop (1440 x 900) and phone
(412 x 915), light and dark.

| | Before | After |
| --- | --- | --- |
| Tasks in a note | `before-*-note` | `after-*-note` |
| List | `before-*-list` | `after-*-list` |
| Board, Matrix | `before-desktop-board`, `-matrix` (no phone version) | `after-*-board`, `after-*-matrix` |
| Editing | `before-*-detail`, `before-*-edit` | `after-*-edit`, `after-*-date`, `after-*-status` |
| A task as an object | did not exist | `after-*-object` |
| Building an overview | did not exist | `after-*-builder` |

## Probe

`scripts/web_tasks_probe.mjs` (in `web_checks.sh`, part `rest2`) runs 15 steps (16 on a desktop)
in each of the four settings. After every change it compares every file in the
vault byte for byte with what should be there; the first note has a byte order
mark, Windows line ends and an emoji. After every screen it looks for the task
mark and for raw fields in the text, inputs, labels and titles of the page.

It covers: the list, statuses by click and by menu, a date from the calendar
and in words, a repeating task, the edit window, quick adding, Board and Matrix,
turning a task into an object and Undo, ticking the object from a panel and from
a chip in a sentence, an ordinary checkbox, and building a query.

## Found by running it, and fixed

- A tick on an object or an ordinary checkbox was refused: the patch carried an
  empty extra field.
- Saving the query block swallowed the empty line under it.
- A task asked for with "/task" in the middle of a note landed after the next
  paragraph: an autosave dropped the empty line while its window was open.
- On a phone, the tap on "Task" in the slash menu also hit the window that
  opened under it and set a priority.
- The Tasks card on Hearth reworded its query into a form the parser refuses.

## Not covered here

A real Android device, and a real vault. The desktop app runs the same UI; its
own window checks run in CI.
