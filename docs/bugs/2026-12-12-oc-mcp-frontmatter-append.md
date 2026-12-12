# MCP `set_frontmatter` / `append_to_note` — 2026-12-12

Review and completion of the previous worker's uncommitted implementation
of the MCP tools `set_frontmatter` and `append_to_note`
(`crates/pkm-mcp/src/main.rs`), with the smoke additions in
`scripts/smoke_mcp.py`. That worker stopped early; this pass reviewed the
edits against the design, fixed the failures below, and ran the full
verification. Synthetic vaults/assertions only; no user data touched.

Design requirements checked:

- **Write path:** both tools go through the existing batch
  preview/audit/journal path. `set_frontmatter` builds one
  `BatchOperation::SetFrontmatter` item and calls `preview_batch`
  (dry run) or `apply_batch` (write). `append_to_note` plans one
  revision-checked `BatchOperation::Edit` through
  `preview_batch`/`apply_batch_with_fingerprint`, with a journaled-outcome
  replay so a resend after an interrupted reply inserts nothing twice.
- **Confirm before apply:** `dry_run` defaults to `true` for both tools,
  returning `start_byte`/`end_byte`/`removed`/`inserted`/
  `planned_revision` without writing, and works without `--allow-write`.
  A write needs `--allow-write` plus a batch journal; otherwise the tool
  refuses with `read_only` / `batch_unavailable` before planning.
- **Byte preservation:** tests splice the preview's `inserted` at
  `start_byte..end_byte` and assert the written file equals that splice,
  including BOM (`\u{feff}`) and CRLF fixtures, frontmatter comments, and
  untouched keys. `append_to_note` asserts the same for end/start/heading
  insertions.
- **Typed-kind validation:** `set_frontmatter` checks values against the
  note's declared object type (its `type` property) via the batch path's
  `checked_frontmatter`, the same `pkm_objects::property_value` rule as
  `create_object`. A wrong kind is refused with
  `property_kind_mismatch` (property, given, expected_kind, message)
  before any byte patch exists, in both dry-run and apply modes.

## Findings and fixes

### 1. Smoke tool-list expectations contradicted the server — FIXED

- Repro: `scripts/smoke_mcp.py` expected `set_frontmatter`/
  `append_to_note` only when batch state was configured
  (`("set_frontmatter" in listed) == batches`), and the writable
  non-batch expected set dropped them. The server deliberately keeps
  both listed in every mode (like `delete_note`/`rename_tag`): the dry
  run previews without writes and a write is refused inside the tool.
  The plain and recovery smoke configurations would have failed on
  `tools/list`.
- Fix: the smoke now expects both tools in all configurations, drops the
  `difference_update` special case, and asserts only that the batch
  create tools (`create_object`, `create_drawing`, `edit_drawing`, …)
  stay batch-gated.
- Test: all three smoke configurations pass (plain, `PKM_BATCH_STATE`,
  `PKM_TEST_RECOVERY_STATE`).

### 2. Smoke sliced preview offsets as characters — FIXED

- Repro: the new `frontmatter_append_smoke` computed the expected file
  as `source[:start] + inserted + source[end:]` on the decoded string.
  `start_byte`/`end_byte` are byte offsets; with a BOM the string slice
  is off by two, so the byte-preservation assertion failed even though
  the server wrote exactly the previewed splice.
- Fix: slice the encoded original bytes:
  `raw[:start] + inserted.encode() + raw[end:]`.
- Test: `frontmatter_append_smoke` passes; it also pins the heading
  append's exact bytes (a blank line remains before the next heading).

### 3. `append_to_note` malformed revision returned `vault_io_error` — FIXED

- Repro: `append_value` mapped an unparseable `expected_revision` to
  `VaultError::Io(InvalidInput, "invalid_revision")`, whose code is
  `vault_io_error`. Every sibling tool reports `invalid_revision`.
- Fix: return a structured `rejected`/`invalid_revision` result (which
  `rejected_as_error` surfaces as the `error` field), writing nothing.
- Test: `append_to_note_invalid_revision_and_heading_hash_edges` —
  red before (would have read `vault_io_error`), green after.

### 4. Heading match stripped meaningful trailing hashes — FIXED

- Repro: heading matching did
  `trim_end_matches([' ', '\t', '#'])`, so `## C#` normalized to `C` and
  never matched a request for heading `C#`. Per ATX, a closing hash run
  must be preceded by whitespace (`## Plan ##` closes; `## C#` does not).
- Fix: `normalize_heading_text` trims, then strips a trailing `#` run
  only when whitespace precedes it; the requested heading is normalized
  the same way, so `C#` matches `## C#` and `Plan` matches `## Plan ##`.
- Test: same regression test above (`## C#` / `C#`, `## Plan ##` /
  `Plan`); both insert at the end of their sections.

### 5. `append_to_note` write-scope refusal was implicit — FIXED (explicit)

- Repro: a write outside the client's write scope was refused only
  indirectly: `append_value` read the note first, then the batch
  preview/apply path's `check_write` rejected it. The outcome (nothing
  written, `out_of_scope`) was correct but depended on that ordering.
- Fix: `append_value` refuses `out_of_scope` explicitly before reading
  when `dry_run` is false and `!vault.can_write_path(path)`. Dry runs
  still preview (and the batch preview refuses the write scope the same
  way `set_frontmatter`'s does).
- Test: `append_to_note_and_set_frontmatter_respect_the_write_scope` —
  Beta is refused with `out_of_scope` and byte-identical for both
  tools; Alpha inside the scope still appends. `set_frontmatter` needed
  no change: its batch path already refuses via `check_write`.

## Verification (all through `scripts/run_heavy.sh --wait`, foreground)

- `cargo test -p pkm-mcp`: **75 passed** (73 existing + this pass's
  new/updated tests; the previous worker's frontmatter/append tests
  included). First run without `TMPDIR=.` failed wholesale with
  "Disk quota exceeded" from `tempfile` under the full `/tmp` quota —
  an environment limit, not a code failure; with `TMPDIR=.` (in-repo)
  the suite is green.
- `cargo build -p pkm-mcp`: ok.
- `cargo clippy --locked -p pkm-mcp --all-targets -- -D warnings`: ok
  (with `TMPDIR=.`; the bare-`TMPDIR` run failed inside `aws-lc-sys`
  writing assembler temp files to the same full `/tmp` quota).
- `cargo fmt --all`: applied; `--check` clean afterwards.
- Smoke, all three configurations:
  - `python3 scripts/smoke_mcp.py target/debug/pkm-mcp '{vault}'` —
    passed.
  - `python3 scripts/smoke_mcp.py env 'PKM_BATCH_STATE={state}' target/debug/pkm-mcp '{vault}'`
    — passed, including
    "MCP frontmatter/append smoke passed: confirm-before-apply dry runs,
    BOM/CRLF byte preservation, heading append".
  - `python3 scripts/smoke_mcp.py env 'PKM_TEST_RECOVERY_STATE={state}' target/debug/pkm-mcp '{vault}'`
    — passed.

## Not changed

- No changes to `pkm-vault-fs` or `pkm-core`: the batch
  `SetFrontmatter` operation, `edit_frontmatter`, and
  `checked_frontmatter` already provided the byte patch and the typed
  check; only the MCP layer and its smoke needed completion.
