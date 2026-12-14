# Trash flow

Deleting a note never removes its bytes. The file is renamed to
`.trash/<its vault-relative path>` — Obsidian's "move to Obsidian trash"
place — and can be restored byte for byte. Repeats are numbered
(`Note (2).md`, `Note (3).md`, …) instead of overwritten, and a restore
whose original path is taken lands at the next free numbered name with
the receipt saying so. Links break on delete, as a permanent delete
would break them, and resolve again when the file returns to its
original path.

## Why `.trash-meta/` sidecars exist

Most trash entries need no sidecar at all: the original path is the
trash path without the `.trash/` prefix, with one trailing ` (n)`
counter stripped. That derivation fails in two cases the sidecar covers:

1. **A legitimately numbered name.** Deleting `Note (2).md` while
   `.trash/Note (2).md` is free restores by derivation to `Note.md`,
   not to `Note (2).md`. The counter is ours, but here it was the
   user's. The sidecar records the true original path.
2. **The deletion time.** The Trash view sorts newest first and shows
   when each file was deleted. Without a sidecar the only time
   available is the file's own modification time, which for a renamed
   file is its last edit time, not when it was deleted.

So a Frostflake delete writes `.trash-meta/<rel path>.json` beside the
entry, holding `original_path` and `deleted_at_ms`. The sidecar syncs
like any other file under `.trash-meta/` (the same `sync_trash` toggle
covers both folders), so another device restores to the same path and
shows the same time. Restore and delete-forever remove the sidecar with
the entry. A sidecar naming a hidden path is refused, never followed.

## Obsidian-made trash works without them

Files Obsidian itself trashed have no sidecar, and none is needed to
list or restore them: the original path is derived from the trash path
(counter stripped) and the deletion time falls back to the file's
modification time. Both derivations are the documented degenerate case
above (a user file literally named `Note (2).md` trashed by Obsidian
restores to `Note.md`), accepted because Obsidian writes no metadata
of its own and the bytes are never at risk — only the destination name
can differ, and a numbered restore still never overwrites.

## Sync

`.trash/` and `.trash-meta/` are hidden from the note walks (explorer,
search, listing) and sync by the usual rule: on by default, off when
Settings → Sync turns trash sync off. A delete therefore replicates as
"gone from its path, present under `.trash/`", and a restore as the
reverse, on every device — no resurrection, because the trash entry
itself is the versioned file. An external vault whose
`.obsidian/app.json` declares `trashOption: "system"` still uses
`.trash` here: the OS trash is invisible to sync and to every other
device, so this app never deletes into it.
