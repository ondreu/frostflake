# Conventional UI contract (user request, December 18, 2026)

The user wants the app to behave the way people expect from everyday desktop and mobile software: drag and drop, right-click menus, keyboard and selection habits. This is a design contract for every surface, not one screen. It follows `WORKFLOW.md`: the experience first, then the functions.

## Principles

1. **One place per action.** An action does not get its own button on every row or every folder level. Creating things lives in one "New" control per area, in the right-click menu, in the command palette and in a shortcut. Repeated "New drawing here" and "New folder" buttons are retired.
2. **Right-click and long-press are the same menu.** Every row, tab, card and item that has actions has a context menu with the same entries as its other controls; on touch, a long press opens it. No action may exist only in a hover control.
3. **Select, then act.** Clicking a note row opens it (as before) and selects it; clicking a folder selects it and toggles it; F2 renames; Delete moves to Trash (never deletes bytes); arrows move the selection; Enter opens; Esc cancels.
4. **Drag and drop does what it looks like.** Dragging a note or folder onto a folder moves it; the target highlights and a folder opens after a short hover; Esc cancels; Alt (or Ctrl) copies; every move offers Undo. Dropping outside a valid target does nothing. Dropping a file from the OS imports it where it lands.
5. **No surprise.** Destructive actions go to Trash and are undoable; names are edited in place, not in a separate form with a "Create in" dropdown.
6. **Safety first.** Every move, rename and delete goes through the shared core, preserves bytes outside the edited range, handles external changes, and follows the existing link-update and Trash behaviour; no new format or migration.

## Explorer (first slice)

- Header has one **+ New** menu: New note, New note from template, New folder, New drawing. The target folder is the selected folder (or the folder of the selected note), else the root. The standalone "New drawing" and "New folder" buttons, the per-folder "New drawing here" buttons and the "Create in" form are removed.
- New folder and rename use an **inline editable row** in the tree (name pre-selected, Enter confirms, Esc cancels, invalid names show a plain message next to the row).
- Row context menus: **note/file** - Open, Open beside, Rename, Duplicate, Copy path, Delete (to Trash); **folder** - New note here, New folder, New drawing, Rename, Delete (to Trash, with a count when it holds notes); **empty area** - New note, New folder, New drawing. Disabled entries are shown disabled, not hidden, when the vault is read-only.
- The per-row trash icon is retired (menu and Delete key replace it).
- Keyboard: Up/Down/Left/Right per the tree pattern, Enter opens, F2 rename, Delete trash, Ctrl+N new note.
- Drag and drop: move notes and folders between folders and to the root; keep the existing "drag a note path into the editor" and OS file import.

## Tabs and editor (second slice)

- Tab context menu: Close, Close others, Close to the right, Copy path, Reveal in Explorer; middle-click closes; drag reorders (exists).
- Editor right-click: Cut, Copy, Paste, Paste as plain text, Select all; on a link: Open link, Copy link; on an image/attachment: Open, Copy path. Table cells keep their menu.
- Standard shortcuts are present and listed in one place (Ctrl+N, Ctrl+S feedback, Ctrl+F, Ctrl+Z/Y, Ctrl+P palette).

## Everything else (third slice, after a walkthrough)

Hearth cards, Tasks, Bases, Trash, Settings, Search results: each gets the context menu and selection habits that fit it. A Dana run walks the conventions on web, Linux desktop and Android and files findings; look and taste questions go to the user.

## Phone

No hover-only controls, 44 px touch targets, long press opens the context menu, drag and drop moves rows after a long press, the bottom dock never hides content.

## Out of scope

No new file formats, no sync or crypto change, no removal of an existing capability. Anything that would remove or restrict a capability needs the user.

## Status (December 19, slice 2)

- Explorer slice 1 landed after `dev/explorer-conventional-1218`: + New menu, inline new folder and rename for notes, note and empty-area context menus, Delete and F2, note drag and drop with Undo, phone long press.
- Tabs and editor slice 2 is implemented on `dev/ui-slice2-1219`: the shared menu opens at the pointer and flips above it near the bottom edge (above the phone dock, scrolling when needed); a note tab has Close, Close others, Close to the right, Copy path, Reveal in Explorer, Rename and Delete to Trash, with F2/Delete hints where the app handles them; view tabs show only the tab actions; the editor menu keeps cut/copy/paste/Select all and adds Open link, Open link beside and Copy link. Rename and Trash go through the Explorer's existing revision-checked host commands with Undo.
- Still to do in a later slice: Pin is absent because tabs have no pin capability, so it is hidden instead of shown disabled. Ctrl/Cmd+W is not advertised: the app does not handle it and the browser owns that chord. Middle-click close and tab drag reorder already existed and were kept. Folder rename/delete/move and copy still need the atomic core operation described above.
- Third slice (Hearth cards, Tasks, Bases, Trash, Settings and search results) and the Dana walkthrough of web, Linux desktop and Android remain.

## Status (December 18)

- Explorer slice 1 was in development (`dev/explorer-conventional-1218`): + New menu, inline new folder and rename for notes, note and empty-area context menus, Delete and F2, note drag and drop with Undo, phone long press.
- Folder rename, delete and move, and copy are not possible yet: the host API (`moveNote`, `renameNote`, `deleteNote`) is per file. They need a core operation that moves a folder with its notes atomically, updates links and keeps Trash semantics; the architect schedules it as a separate task (Codex candidate).
