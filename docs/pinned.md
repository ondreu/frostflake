# Pinned notes

Status: core and hosts ready (audit row T14). The sidebar Pinned section
itself is the UI pass.

The sidebar's pinned notes live in the vault so they sync between devices:
**`.frostflake/pinned.json`**.

```json
{
  "pinned": [
    "path/a.md",
    "path/b.md"
  ]
}
```

## Format

- `pinned` is an ordered list of vault note paths (`.md`, not hidden, in
  display order). Duplicates are refused.
- A missing file is an empty list. A missing `pinned` field is an empty
  list too.
- Unknown top-level fields survive every rewrite, in the order they were
  read (`pinned` is always written first). A file written by a newer app
  loses nothing here.
- Formatting is byte-stable: 2-space indent, one trailing newline. The
  empty list with no other fields renders as `{"pinned": []}` on one line.
- A malformed file (bad JSON, a non-list `pinned`, non-string or duplicate
  or non-note entries) is an error (`invalid_pinned`); it is never
  rewritten. Only pinnable paths may be pinned (`invalid_pinned_path`).
- A pinned path whose note is gone is reported `missing: true` by
  `listPinned`; a rewrite never drops it silently. Only an explicit unpin,
  or deleting the note itself, removes an entry.

## Core planner

`pkm_core::pinned` (`crates/pkm-core/src/pinned.rs`) is pure: it parses the
stored text, plans one `pin` / `unpin` / `move`, and renders the file back.
Error codes: `invalid_pinned`, `invalid_pinned_path`, `already_pinned`,
`not_pinned`, `invalid_position`.

## Vault layer

`pkm-vault-fs` (`crates/pkm-vault-fs/src/pinned.rs`):

- `list_pinned` — entries in order with `missing` flags (a note outside
  the client's read scope reports missing, never leaks), plus the pin
  file's revision.
- `pin_note(path, position?, expected_revision?)`,
  `unpin_note(path, expected_revision?)`,
  `move_pinned(path, to_index, expected_revision?)` — revision-checked,
  audited staged writes under the save lock, like `types.json`. Pinning
  requires the note to exist (`note_not_found`) and be readable
  (`out_of_scope`).
- Batch moves and deletes plan the pin rewrite into the same journaled
  batch: a rename rewrites the entry in place, a delete removes it. A
  stale pin file at apply time surfaces as a conflict (a move reports it
  in `link_conflicts` under `.frostflake/pinned.json`; a delete leaves
  the item pending so a resend reports it).

## Hosts

- NoteHost (`packages/ui/src/host.ts`): `listPinned()`, `pin(path, position?)`,
  `unpin(path)`, `movePinned(path, toIndex)` — each returns the entries
  afterwards (`{path, missing}[]`).
- Desktop: Tauri commands `list_pinned`, `pin_note`, `unpin_note`,
  `move_pinned`, refused read-only.
- Web: `core.pinnedPlan` (`pkm_pinned_plan`) plans against the store;
  writes go through `writeIf` revision-checked. The web move/delete plan
  the pin update before renaming and refuse first on a malformed file.
- MCP: `list_pinned` (read-only), `pin_note`, `unpin_note` (write-gated;
  removed without `--allow-write`).

## Tests

- Core planner unit tests: `crates/pkm-core/tests/pinned.rs` (order,
  duplicates, unknown fields, byte-stable formatting, malformed).
- Vault tests: `crates/pkm-vault-fs/tests/pinned.rs` (round-trip, missing
  reporting, scoped clients, batch rename/delete updating the pin).
- `scripts/web_core_abi.mjs` (planner over the WASM ABI),
  `scripts/web_spike.mjs` renameDelete step (OPFS + IndexedDB),
  `scripts/desktop_window.mjs` (desktop commands), `scripts/smoke_mcp.py`.
