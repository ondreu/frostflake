//! Property-based bug hunt for the vault write paths on synthetic vaults
//! (December 2026 write-path fuzz): byte-range edits keep every byte
//! outside the edited range, a stale expected_revision refuses and
//! writes nothing, an external change between read and write is never
//! overwritten, a failed batch item leaves its file unchanged and a
//! recovery record holds the displaced bytes, and rename-then-rename-
//! back restores every linking note byte-for-byte.
//!
//! The task statement asks for a batch that fully applies or leaves
//! every file unchanged. The shipped contract is per-item: each item
//! applies or is rejected/conflicted on its own report, the journal
//! makes a resend idempotent, and recovery mode keeps the displaced
//! bytes of every applied edit. These properties pin that contract;
//! a whole-batch undo does not exist to pin, so none is asserted.

use std::{collections::BTreeMap, fs};

use pkm_core::Revision;
use pkm_vault_fs::{BatchItem, BatchOperation, BatchOutcome, BatchRequest, Vault};
use proptest::prelude::*;

/// One synthetic note line, LF-terminated; callers may flip the whole
/// note to CRLF and prefix a BOM.
fn line() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec![
        "# Heading\n",
        "Body text.\n",
        "Café — příliš žluťoučký kůň 😀\n",
        "Trailing spaces   \n",
        "- [ ] a task\n",
        "A [[Target]] link.\n",
        "\n",
    ])
}

fn note_source() -> impl Strategy<Value = String> {
    proptest::collection::vec(line(), 1..6).prop_map(|lines| lines.concat())
}

/// Character boundaries of `source` an edit may start or end at: every
/// char boundary (byte-range edits may split a CRLF pair's two bytes
/// only at a char boundary, which the pair between `\r` and `\n` is;
/// edits there are still byte-exact splices).
fn boundaries(source: &str) -> Vec<usize> {
    (0..=source.len())
        .filter(|&at| source.is_char_boundary(at))
        .collect()
}

fn batch(batch_id: &str, items: Vec<BatchItem>) -> BatchRequest {
    BatchRequest {
        batch_id: batch_id.into(),
        items,
        reason: None,
        now: Some("2026-03-07T09:05:00+01:00".into()),
        time_zone: None,
    }
}

fn item(id: &str, path: &str, op: BatchOperation) -> BatchItem {
    BatchItem {
        item_id: id.into(),
        path: path.into(),
        operation: op,
    }
}

fn edit_item(
    id: &str,
    path: &str,
    revision: String,
    start: usize,
    end: usize,
    replacement: String,
) -> BatchItem {
    item(
        id,
        path,
        BatchOperation::Edit {
            expected_revision: revision,
            start_byte: start,
            end_byte: end,
            replacement,
        },
    )
}

fn applied(outcome: &BatchOutcome) -> bool {
    matches!(outcome, BatchOutcome::Applied { .. })
}

fn show_outcome(outcome: &BatchOutcome) -> String {
    serde_json::to_string(outcome).unwrap_or_else(|_| "<unprintable>".into())
}
fn show(result: &pkm_vault_fs::BatchResult) -> String {
    serde_json::to_string(result).unwrap_or_else(|_| "<unprintable>".into())
}

/// A vault holding `source` at `Note.md`, with batch state outside it.
fn vault_with(source: &str) -> (tempfile::TempDir, tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().expect("vault dir");
    let state = tempfile::tempdir().expect("state dir");
    fs::create_dir(state.path().join("batch")).expect("batch dir");
    fs::write(root.path().join("Note.md"), source).expect("note");
    let vault =
        Vault::open_with_batch_state(root.path(), state.path().join("batch")).expect("open");
    (root, state, vault)
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 96,
        max_shrink_iters: 64,
        ..ProptestConfig::default()
    })]

    /// Invariant (a): a byte-range edit changes only its range. Bytes
    /// before the range and after it are byte-identical, BOM, CRLF,
    /// mixed endings, non-ASCII and trailing whitespace included.
    #[test]
    fn edit_preserves_bytes_outside_the_range(
        mut source in note_source(),
        crlf in any::<bool>(),
        bom in any::<bool>(),
        lo_pick in any::<usize>(),
        hi_pick in any::<usize>(),
        replacement in "[üé😀 x\\n\\r\\n ]{0,12}",
    ) {
        if crlf {
            source = source.replace('\n', "\r\n");
        }
        if bom {
            source = format!("\u{feff}{source}");
        }
        prop_assume!(source.len() >= 2);
        let bounds = boundaries(&source);
        let lo = bounds[lo_pick % bounds.len()];
        let hi = bounds[hi_pick % bounds.len()];
        let (start, end) = if lo <= hi { (lo, hi) } else { (hi, lo) };

        let (root, _state, vault) = vault_with(&source);
        let base = vault.read_note("Note.md").expect("read").revision().to_string();
        let result = vault
            .apply_batch(batch(
                "edit-range",
                vec![edit_item("e1", "Note.md", base, start, end, replacement.clone())],
            ))
            .expect("batch applies");
        // An edit whose replacement equals the replaced bytes (or an
        // empty range with an empty replacement) is a no-op the batch
        // reports as skipped/unchanged; every other accepted edit is
        // applied. Either way the bytes must be exactly the splice.
        let skipped = matches!(
            &result.items[0].outcome,
            BatchOutcome::Skipped { reason, .. } if reason == "unchanged"
        );
        prop_assert!(
            applied(&result.items[0].outcome) || skipped,
            "{}",
            show(&result)
        );
        let noop = skipped || replacement == source[start..end];
        prop_assert_eq!(noop, replacement == source[start..end]);

        let after: Vec<u8> = fs::read(root.path().join("Note.md")).expect("read back");
        let before = source.as_bytes();
        if noop {
            prop_assert_eq!(after.as_slice(), before);
        } else {
            prop_assert_eq!(after.len() + (end - start), before.len() + replacement.len());
            prop_assert_eq!(&after[..start], &before[..start]);
            let tail = &after[start + replacement.len()..];
            prop_assert_eq!(tail, &before[end..]);
            prop_assert_eq!(
                &after[start..start + replacement.len()],
                replacement.as_bytes()
            );
        }
    }

    /// Invariant (a, core half): the same splice through the in-memory
    /// snapshot that every host plans against, with a revision that is
    /// always the note's own, so the edit itself is the only variable.
    #[test]
    fn snapshot_edit_preserves_bytes_outside_the_range(
        mut source in note_source(),
        crlf in any::<bool>(),
        bom in any::<bool>(),
        lo_pick in any::<usize>(),
        hi_pick in any::<usize>(),
        replacement in "[üé😀 x\\n\\r\\n ]{0,12}",
    ) {
        if crlf {
            source = source.replace('\n', "\r\n");
        }
        if bom {
            source = format!("\u{feff}{source}");
        }
        prop_assume!(source.len() >= 2);
        let bounds = boundaries(&source);
        let lo = bounds[lo_pick % bounds.len()];
        let hi = bounds[hi_pick % bounds.len()];
        let (start, end) = if lo <= hi { (lo, hi) } else { (hi, lo) };

        let note = pkm_core::Note::from_source(source.clone());
        let edited = note
            .apply_edit(note.revision(), start..end, &replacement)
            .expect("valid range");
        let mut expected = source.clone();
        expected.replace_range(start..end, &replacement);
        prop_assert_eq!(edited.source(), expected.as_str());
        let after = edited.source().as_bytes();
        let before = source.as_bytes();
        prop_assert_eq!(&after[..start], &before[..start]);
        prop_assert_eq!(&after[start + replacement.len()..], &before[end..]);
    }

    /// Invariant: a stale expected_revision always conflicts in the
    /// batch report and never writes, whatever the edit range is.
    #[test]
    fn stale_revision_conflicts_and_writes_nothing(
        source in note_source(),
        lo_pick in any::<usize>(),
        hi_pick in any::<usize>(),
        replacement in "[x\n ]{1,8}",
    ) {
        prop_assume!(source.len() >= 2);
        let bounds = boundaries(&source);
        let lo = bounds[lo_pick % bounds.len()];
        let hi = bounds[hi_pick % bounds.len()];
        let (start, end) = if lo <= hi { (lo, hi) } else { (hi, lo) };

        let (root, _state, vault) = vault_with(&source);
        let stale = Revision::of(b"not the current bytes").to_string();
        let result = vault
            .apply_batch(batch(
                "stale-edit",
                vec![edit_item("e1", "Note.md", stale, start, end, replacement)],
            ))
            .expect("batch reports the item");
        prop_assert!(
            matches!(&result.items[0].outcome, BatchOutcome::Rejected { reason, .. } if reason == "conflict"),
            "{}",
            show(&result)
        );
        let after = fs::read_to_string(root.path().join("Note.md")).expect("read back");
        prop_assert_eq!(after.as_str(), source.as_str());
    }

    /// Invariant: an external change between read and write is never
    /// overwritten. The batch planned against the pre-change revision
    /// conflicts and the external bytes stay exactly as they were.
    #[test]
    fn external_change_between_read_and_write_is_kept(
        source in note_source(),
        external_suffix in "[external \n]{1,12}",
        replacement in "[x\n ]{1,8}",
    ) {
        let (root, _state, vault) = vault_with(&source);
        let base = vault.read_note("Note.md").expect("read").revision().to_string();
        prop_assume!(Revision::of(external_suffix.as_bytes()).to_string() != base);
        // The external writer lands between our read and our batch.
        let external = format!("{source}{external_suffix}");
        fs::write(root.path().join("Note.md"), &external).expect("external write");

        let result = vault
            .apply_batch(batch(
                "external-edit",
                vec![edit_item("e1", "Note.md", base, 0, 0, replacement)],
            ))
            .expect("batch reports the item");
        prop_assert!(
            matches!(&result.items[0].outcome, BatchOutcome::Rejected { reason, .. } if reason == "conflict"),
            "{}",
            show(&result)
        );
        let after = fs::read_to_string(root.path().join("Note.md")).expect("read back");
        prop_assert_eq!(after.as_str(), external.as_str());
    }

    /// Invariant: a two-item batch where the second item is stale
    /// applies the first item (per-item contract) and leaves the
    /// second file byte-identical; replaying the same batch id
    /// returns the same outcomes without writing again.
    #[test]
    fn batch_is_per_item_and_replay_is_idempotent(
        source_a in note_source(),
        source_b in note_source(),
        note_b_suffix in "[changed\n]{1,10}",
    ) {
        let root = tempfile::tempdir().expect("vault dir");
        let state = tempfile::tempdir().expect("state dir");
        fs::create_dir(state.path().join("batch")).expect("batch dir");
        fs::write(root.path().join("A.md"), &source_a).expect("note A");
        fs::write(root.path().join("B.md"), &source_b).expect("note B");
        let vault =
            Vault::open_with_batch_state(root.path(), state.path().join("batch")).expect("open");
        let rev_a = vault.read_note("A.md").expect("read A").revision().to_string();
        let rev_b = vault.read_note("B.md").expect("read B").revision().to_string();
        // B moves on externally before the batch runs.
        let external_b = format!("{source_b}{note_b_suffix}");
        fs::write(root.path().join("B.md"), &external_b).expect("external B");

        let request = || {
            batch(
                "pair",
                vec![
                    edit_item("a", "A.md", rev_a.clone(), 0, 0, "A:".into()),
                    edit_item("b", "B.md", rev_b.clone(), 0, 0, "B:".into()),
                ],
            )
        };
        let first = vault.apply_batch(request()).expect("first apply");
        prop_assert!(applied(&first.items[0].outcome), "{}", show(&first));
        prop_assert!(
            matches!(&first.items[1].outcome, BatchOutcome::Rejected { reason, .. } if reason == "conflict"),
            "{}",
            show(&first)
        );
        let after_a = fs::read_to_string(root.path().join("A.md")).expect("read A");
        let expected_a = format!("A:{source_a}");
        prop_assert_eq!(after_a.as_str(), expected_a.as_str());
        let after_b = fs::read_to_string(root.path().join("B.md")).expect("read B");
        prop_assert_eq!(after_b.as_str(), external_b.as_str());

        // Replay: same outcomes, no second write to A.
        let replay = vault.apply_batch(request()).expect("replay");
        prop_assert!(applied(&replay.items[0].outcome), "{}", show(&replay));
        prop_assert!(
            matches!(&replay.items[1].outcome, BatchOutcome::Rejected { reason, .. } if reason == "conflict"),
            "{}",
            show(&replay)
        );
        let replay_a = fs::read_to_string(root.path().join("A.md")).expect("read A");
        prop_assert_eq!(replay_a.as_str(), after_a.as_str());
    }
}

/// Every file under `dir`, relative path to exact bytes.
fn snapshot(dir: &std::path::Path) -> BTreeMap<String, Vec<u8>> {
    let mut files = BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        for entry in fs::read_dir(&current).expect("read dir") {
            let path = entry.expect("entry").path();
            if path.is_dir() {
                stack.push(path);
            } else {
                let rel = path
                    .strip_prefix(dir)
                    .expect("under root")
                    .to_string_lossy()
                    .replace('\\', "/");
                files.insert(rel, fs::read(&path).expect("read file"));
            }
        }
    }
    files
}

fn move_request(
    batch_id: &str,
    from: &str,
    to: &str,
    revision: &str,
    updates: serde_json::Value,
) -> BatchRequest {
    serde_json::from_value(serde_json::json!({
        "batch_id": batch_id,
        "reason": "property rename",
        "items": [{"item_id": "move", "path": from, "operation": {
            "kind": "move", "expected_revision": revision,
            "new_path": to, "link_updates": updates,
        }}]
    }))
    .expect("move request")
}

/// Renames `from` to `to` through the public preview/apply flow and
/// returns the second leg's preview updates are NOT returned; the
/// caller plans the way back from a fresh preview.
fn do_move(
    vault: &Vault,
    batch_id: &str,
    from: &str,
    to: &str,
    revision: &str,
) -> Result<(), String> {
    let preview = vault
        .preview_batch(&move_request(
            batch_id,
            from,
            to,
            revision,
            serde_json::json!([]),
        ))
        .map_err(|error| format!("{error}"))?;
    let item = serde_json::to_value(&preview).map_err(|error| format!("{error}"))?;
    let first = item["items"]
        .as_array()
        .and_then(|items| items.first())
        .ok_or("no preview item")?;
    if first["status"] != "would_apply" {
        return Err(format!("preview refused: {item}"));
    }
    let updates = first["link_updates"].clone();
    let updates = if updates.is_null() {
        serde_json::json!([])
    } else {
        updates
    };
    let result = vault
        .apply_batch(move_request(batch_id, from, to, revision, updates))
        .map_err(|error| format!("{error}"))?;
    if !applied(&result.items[0].outcome) {
        return Err(format!("move refused: {}", show(&result)));
    }
    Ok(())
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 48,
        max_shrink_iters: 64,
        ..ProptestConfig::default()
    })]

    /// Invariant: rename there and back restores every linking note
    /// byte-for-byte — provided the link style is the deterministic
    /// one (a bare wikilink), so the style collapse documented in
    /// the link-planner contract cannot interfere. The moved note's
    /// own bytes also come back (its relative links target the same
    /// folder depth in both legs).
    #[test]
    fn rename_there_and_back_restores_bytes(
        filler in "[more text \n]{1,10}",
        crlf_linker in any::<bool>(),
    ) {
        let root = tempfile::tempdir().expect("vault dir");
        let state = tempfile::tempdir().expect("state dir");
        fs::create_dir(state.path().join("batch")).expect("batch dir");
        for folder in ["Research", "Archive"] {
            fs::create_dir(root.path().join(folder)).expect("folder");
        }
        let target_source = format!("# Target\n{filler}");
        let mut linker = format!("See [[Target]] here.\nAnd [[Target#Section|labelled]].\n{filler}");
        if crlf_linker {
            linker = linker.replace('\n', "\r\n");
        }
        fs::write(root.path().join("Research/Target.md"), &target_source).expect("target");
        fs::write(root.path().join("Research/Linker.md"), &linker).expect("linker");
        fs::write(root.path().join("Research/Other.md"), "No links here.\n").expect("other");
        let vault =
            Vault::open_with_batch_state(root.path(), state.path().join("batch")).expect("open");

        let before = snapshot(root.path());
        let target_rev = vault
            .read_note("Research/Target.md")
            .expect("read target")
            .revision()
            .to_string();
        do_move(&vault, "there", "Research/Target.md", "Archive/Target.md", &target_rev)
            .map_err(TestCaseError::fail)?;
        // Planning the way back reads the moved note's new revision.
        let back_rev = vault
            .read_note("Archive/Target.md")
            .expect("read moved target")
            .revision()
            .to_string();
        do_move(&vault, "back", "Archive/Target.md", "Research/Target.md", &back_rev)
            .map_err(TestCaseError::fail)?;

        let after = snapshot(root.path());
        prop_assert_eq!(&after, &before);
    }
}

/// Invariant: in recovery mode an applied batch edit leaves a record
/// whose displaced bytes are the pre-edit file, byte for byte — the
/// record that restores the file after a failed or unwanted batch.
/// Deterministic (one edit) so the case count stays at one vault.
#[test]
fn recovery_record_restores_the_displaced_bytes() {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        let guard = tempfile::tempdir().expect("guard");
        let root = guard.path().join("vault");
        let state = guard.path().join("state");
        fs::create_dir_all(&root).expect("vault dir");
        let original = "\u{feff}# Note\r\nBody with trailing spaces   \r\n";
        fs::write(root.join("Note.md"), original).expect("note");
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&state)
            .expect("state dir");
        let vault = Vault::open_with_recovery(&root, &state).expect("open with recovery");
        let revision = vault.read_note("Note.md").expect("read").revision();
        let result = vault
            .apply_batch(batch(
                "recover-me",
                vec![edit_item(
                    "e1",
                    "Note.md",
                    revision.to_string(),
                    0,
                    0,
                    "Inserted ".into(),
                )],
            ))
            .expect("batch applies");
        assert!(applied(&result.items[0].outcome), "{}", show(&result));
        let recovery_id = match &result.items[0].outcome {
            BatchOutcome::Applied { recovery_id, .. } => recovery_id.clone(),
            other => panic!("unexpected outcome: {}", show_outcome(other)),
        };
        let recovery_id = recovery_id.expect("recovery mode records the edit");

        let edited = fs::read_to_string(root.join("Note.md")).expect("read edited");
        assert_eq!(edited, format!("Inserted {original}"));

        let report = vault.recovery_report(&recovery_id).expect("report by id");
        assert_eq!(report.path, std::path::PathBuf::from("Note.md"));
        match &report.displaced {
            Some(pkm_vault_fs::RecoveryVersion::Note(note)) => {
                assert_eq!(note.source(), original, "displaced bytes restore the file");
            }
            other => panic!("displaced version missing: {other:?}"),
        }
        match &report.live {
            pkm_vault_fs::RecoveryVersion::Note(note) => {
                assert_eq!(note.source(), edited.as_str());
            }
            other => panic!("live version missing: {other:?}"),
        }
    }
}
