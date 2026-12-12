# oc-core-tests — coverage for public functions without direct tests

Date: 2026-12-12. Scope: `crates/pkm-core`, `crates/pkm-vault-fs`,
`crates/pkm-retrieval`. Tests only; no behaviour changes.

## Audit method

Listed `pub fn` in the three crates, then searched integration tests
(`crates/*/tests/*.rs`) and in-module `#[cfg(test)]` blocks for direct
coverage. Most large APIs (vault read/write, batch, search ranking, bases,
graph, canvas/table planners, retrieval parsing) already have extensive
tests. The gaps below are pure helpers: path predicates, identity/
fingerprint functions, validation, and text folding — the kind of edge-case
logic those suites touch only indirectly.

Note on `fold`: existing unit tests in `pkm-retrieval/src/lib.rs` already
cover `tokens`/`fold` for accented words and `ß`. The new retrieval test
adds boundary cases (`İ`, ligature `ﬀ`, empty, short stems) rather than
re-asserting covered behaviour. Similarly, `TagMatch`/`normalize_tag`
unit tests in `src/tags.rs` already cover hierarchy matching; the new
test covers `tags_pass` combination (every-filter semantics), which had
no direct test.

## Review of the previous worker's leftover file

`crates/pkm-core/tests/oc_core_tests.rs` (untracked) had 20 tests. Kept
17 as sound after checking each assertion against the implementation:

- `is_config_path`, `is_resolved` — kept as written.
- `is_pinnable_path` — fixed: `Note .md` **is** pinnable (portable rules
  only refuse a segment ending in `.`/` ` or starting with `.`/` `;
  a space before the extension is fine). Moved it to the positive list.
- `offset_json` (both tests) — fixed: the leftover utf16→byte and
  byte→utf16 expectations were off by the width of `é`/`😀` and by CRLF
  counting. Rewrote with a full offset table derived from
  `pkm_syntax::offset` (CRLF = 1 unit/2 bytes; byte inside CRLF refused).
- `Note::compose_patches`/`apply_patches`/`into_source`, `Revision`
  parsing — kept; added nothing (already sound).
- `check_order` (both tests) — cleaned up: removed the dead
  `patches.len() == 4` branch and confusing comment; kept the
  adjacent/insertion cases, added an explicit `(3,3)+(3,8)` case.
  Documented in-test that `check_order` alone passes an inverted range
  `(9,7)` after `(5,9)` — range validity is `compose`'s job
  (`InvalidRange`), not `check_order`'s. No behaviour change.
- `comment_edit_json` (both tests) — kept.
- `compare::moved_candidate_path` — kept.
- `conventions::folder_of`, `detect_from_files` (both) — kept, after
  verifying `detect_from_files` handles the malformed-config and
  inference cases as asserted (see `src/conventions.rs:734`).
- `canvas::NodeSpec::into_node`, `ChangeRequest::into_ops` — kept;
  fixed a **compile error** in the leftover: the JSON payload contained
  `"#FF0000"` inside an `r#"..."#` raw string, terminating it early.
  Changed to `r##"..."##`.
- `table::table_cell_edit_json`, `table_edit_json` — kept.
- `merge::PendingConflict::dissolved_by` — kept.

Added to the same file (still tests-only):

- `path_key_folds_case_and_unicode_form` — `paths::path_key`.
- `classify_name_uses_only_the_last_segment_extension` —
  `file_kind::classify_name` boundary (full magic classification is
  already unit-tested in `src/file_kind.rs`).
- `date_format_of_recognizes_only_whole_date_stems` —
  `conventions::date_format_of` (no prior integration test; in-module
  tests cover inference, not this helper directly).
- `daily_and_templates_config_helpers_merge_without_panicking` —
  `conventions::daily_from_configs` / `templates_from_configs`
  (malformed JSON, disabled periodic-notes).

Total in `oc_core_tests.rs`: **24 tests**.

## New: `crates/pkm-vault-fs/tests/oc_vault_tests.rs` (7 tests)

- `sheet_and_canvas_path_predicates_are_extension_only_and_case_insensitive`
  — `is_sheet_path`, `is_canvas_path`, `is_not_markdown_path`.
- `folder_scope_contains_and_covers_are_component_wise` — `FolderScope`
  (in-module tests exist in `src/access.rs`; this asserts the public
  `covers`/`folders` surface and bad-folder rejection from outside).
  Note: `contains` includes the folder path itself (reflexive
  `starts_with`), asserted explicitly.
- `vault_id_is_stable_short_hex_and_path_sensitive` — `audit::vault_id`.
- `batch_fingerprint_is_deterministic_and_input_sensitive` —
  `batch::batch_fingerprint`.
- `resolve_now_accepts_only_offset_with_time_and_zone_names_round_trip`
  — `typed::resolve_now`, `typed::time_zone_of`.
- `vault_name_and_paths_trim_and_reject_separators` — `app_vaults::
  vault_name`, `vault_path`, `vaults_root` (in-module tests exist;
  public-surface assertions added for trim/unicode-name acceptance).
- `default_index_dir_is_none_when_off_and_stable_otherwise` —
  `vector_store::default_index_dir` (`PKM_INDEX_CACHE=off` contract;
  env restored immediately).

Not added: `profile_hash` (trivial wrapper over the same revision hash
as `batch_fingerprint`, already exercised via `note_types` tests),
`seed_plan` (already directly tested in `tests/seed.rs`).

## New: `crates/pkm-retrieval/tests/oc_retrieval_tests.rs` (5 tests)

- `link_folder_and_join_resolve_dot_segments_and_refuse_escapes` —
  `links::folder`, `links::join` (no prior direct test; `join` is used
  internally by `LinkResolver`).
- `fold_and_stem_handle_unicode_and_short_words` — `fold`, `stem`,
  `tokens` boundaries (see audit note above).
- `tags_pass_requires_every_filter` — `metadata::tags_pass`.
- `search_criteria_validate_dates_shape_and_order` —
  `search::SearchCriteria::validate` shape/order (vault-level
  `search_criteria` tests in `pkm-vault-fs/tests/vault.rs` cover only
  integration refusal; direct validation incl. equal from/to added).
- `vector_codec_boundaries_reject_zero_dim_and_truncation` —
  `vector_codec::{record_size, encode_header, decode_header}`
  (in-module tests cover round-trip/damage; zero-dim and truncation
  boundaries added).

## Functions audited but already covered (examples)

`Vault` read/write/edit/batch/search surfaces, retrieval
`parse_note`/`Bm25`/`fuse_zscore`/`duplicate_key`, `similar_pairs`,
`graph`, `bases` query, canvas/table planners in pkm-core, and
`portable` segment/path rules all have direct tests (unit or
integration). Left as-is.

## Bugs found / fixed

No library bugs found; no behaviour changes made. All failures during
development were wrong expectations in the new/leftover tests
(offset tables, `İ` folding to `i` after mark stripping, `contains`
reflexivity, inverted-range handling in `check_order`), fixed in the
tests with the derivation noted inline.

## Verification

Via `scripts/run_heavy.sh --wait -- cargo test …` on this checkout:

- `cargo test -p pkm-core --test oc_core_tests` — 24 passed.
- `cargo test -p pkm-retrieval --test oc_retrieval_tests` — 5 passed.
- `cargo test -p pkm-vault-fs --test oc_vault_tests` — 7 passed.
- Full crate suites: `cargo test -p pkm-core -p pkm-retrieval
  -p pkm-vault-fs` — all suites `ok`, 0 failed (only pre-existing
  ignores).

Total new/kept tests: 36 (24 + 5 + 7), of which 20 are the reviewed
leftover set (17 kept verbatim-ish, 3 fixed) and 16 newly written
(4 in core, 7 vault-fs, 5 retrieval).
