# Write-path property and fuzz hunt (2026-12-12)

Scope: the shared core write paths Desktop and MCP use — byte-range
edits (`Note::apply_edit` / transaction `apply_patches`), batch
writes and recovery records (`pkm-vault-fs::Vault::apply_batch`,
`open_with_recovery`), rename/move with link rewriting
(`Vault::preview_batch` + `Move`), and the web store transaction
(`apps/web/src/storage.ts` / `memory-store.ts`, planning in
`pkm_core::transaction`). Prior December 11 suites
(`bughunt_props.rs` in pkm-core / pkm-retrieval / pkm-vault-fs) already
pin editor-transaction splices, frontmatter/task/table/canvas
round-trips, batch replay, and one external-change case; this hunt
adds the missing vault-level properties and a patch-apply fuzz
target.

## Result: no data-loss bug found

Every invariant below held on the first full run. No production code
changed. The properties are the durable output: each is a
regression net that fails loudly if a future change breaks the
invariant, and proptest keeps its regression seeds.

## Contract clarification (batch atomicity)

The task asked to assert "a batch either fully applies or leaves
every file unchanged". The shipped contract is different and is
what the code promises: a batch applies **per item** — each item is
applied or rejected/conflicted in its own report row, the journal
makes a resend of the same `batch_id` + request idempotent, and in
recovery mode every applied edit keeps a record whose displaced
bytes restore the file. There is no whole-batch undo. The property
`batch_is_per_item_and_replay_is_idempotent` pins exactly that:
item A applies, item B (stale after an external change) conflicts
with its file byte-identical, and a replay returns the same
outcomes without writing A twice. If whole-batch atomicity is
wanted, it is a design change (new journal semantics), not a bug
fix.

## Properties added (`crates/pkm-vault-fs/tests/write_path_props.rs`)

`pkm-vault-fs` gained `proptest` as a dev-dependency only (it was
already a workspace dependency of pkm-core/pkm-retrieval; the root
`Cargo.lock` picks up the new dev edge). Case counts are small
(96 / 48) so the suite stays well under the +60 s CI budget; the
whole file runs in about a second locally.

1. `edit_preserves_bytes_outside_the_range` — random synthetic
   notes (BOM on/off, CRLF on/off, non-ASCII, trailing whitespace)
   with a random char-boundary byte-range edit through
   `apply_batch`: bytes before the range and after it are
   byte-identical, and the range holds exactly the replacement.
2. `snapshot_edit_preserves_bytes_outside_the_range` — the same
   splice through `pkm_core::Note::apply_edit`, the in-memory
   snapshot every host plans against.
3. `stale_revision_conflicts_and_writes_nothing` — a random edit
   against a revision that is not the file's is reported
   `conflict` and the file is byte-identical afterwards.
4. `external_change_between_read_and_write_is_kept` — read the
   revision, change the file externally, then batch an edit
   planned against the old revision: `conflict`, and the external
   bytes survive exactly.
5. `batch_is_per_item_and_replay_is_idempotent` — see the contract
   note above.
6. `rename_there_and_back_restores_bytes` — rename
   `Research/Target.md` to `Archive/Target.md` and back through
   the public preview/apply flow (bare wikilinks, heading-anchor
   and labelled forms, LF and CRLF linker variants): the whole
   vault snapshot is byte-for-byte the original. Byte round-trip
   is only promised for deterministic link styles (a full-path
   wikilink may legitimately collapse to the bare form — see
   `references/link-planner-and-create.md` in the Iris skill);
   resolution and non-link bytes are the invariant there.
7. `recovery_record_restores_the_displaced_bytes` (deterministic)
   — in recovery mode an applied edit returns a recovery id whose
   report's displaced version is the pre-edit file byte-for-byte
   (BOM + CRLF + trailing spaces included) and whose live version
   is the edited file.

## Fuzz

New target `fuzz/fuzz_targets/patch_apply.rs` (registered in
`fuzz/Cargo.toml` and in the nightly `fuzz.yml` matrix, with seed
corpus): arbitrary bytes split into a patch-list seed and a source
text; the spliced result must equal the source with each patch
range replaced, or the patch list must be refused — never a panic,
never a byte changed outside the ranges. It ran 600 s on the
Bazzite desktop with no crash and no artifact.

The six pre-existing targets (`sync_envelope`, `sync_responses`,
`recovery_kit`, `mesh_frames`, `mesh_roster`, `noise_framing`) each
ran 600 s under the same conditions. Two corpus directories the
nightly workflow's "Seed corpus exists" step requires
(`sync_responses/`, `mesh_roster/`) were missing from the repo —
the nightly job would have failed at that step before fuzzing
those targets. Both now hold a seed file; this is a CI-config bug
found by inspection, worth the coordinator's attention because
the workflow has apparently never run those two targets.

Local fuzz caveat: the desktop had no DNS at run time, so the
fuzz lockfile on that checkout was downgraded to the cached crate
versions (cc 1.13.0, jiff 1.1.0 family, cpufeatures 0.3.1,
ecdsa 0.17.0, hashlink 0.12.2, hybrid-array 0.4.15,
siphasher 1.0.4) to build offline. That downgrade is scratch-only
and is NOT committed; the committed `fuzz/Cargo.lock` still pins
upstream versions, which CI (with network) resolves as before.

## Web store transactions

`apps/web/src/storage.ts` (`OpfsStore.edit` / `IndexedDbStore.edit`)
and `memory-store.ts` both route through the core's
`applyPatches(bytes, expectedRevision, patches)` inside one
transaction/lock, so a stale revision or an invalid patch writes
nothing — the same contract the Rust properties pin, now exercised
for the vault layer. The TS stores already have deterministic
tests (`apps/web/tests/memory-store.test.ts`: exact bytes,
revision checks, concurrent conditional writes). No new web test
was added: the property that matters (byte splice + conflict)
lives in the Rust core the web calls, and it is fuzzed above.

## Attachment import

Per the property-hunt notes, import already pins its invariants
(portable-segment truncation, NFC/case-fold collision suffixes,
symlink-refusing staged writes) in `create_note_import.rs` tests
from the December 11 hunt; nothing new was found or added here.
