//! Property-based bug hunt for the vault write paths on synthetic vaults:
//! batch apply + create_note + set_frontmatter with property kinds, daily
//! notes, add_task/toggle, comments, tag rename, backlinks, similar pairs,
//! and (d) stale-revision refusal after external changes, (e) batch replay.

use std::fs;

use pkm_core::Revision;
use pkm_vault_fs::{BatchItem, BatchOperation, BatchOutcome, BatchRequest, PreviewOutcome, Vault};
use serde_json::{Map, json};

fn vault_with(note: &str, source: &str) -> (tempfile::TempDir, tempfile::TempDir, Vault) {
    let root = tempfile::tempdir().unwrap();
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    let dir = note.rsplit_once('/').map(|(d, _)| d).unwrap_or("");
    if !dir.is_empty() {
        fs::create_dir_all(root.path().join(dir)).unwrap();
    }
    fs::write(root.path().join(note), source).unwrap();
    let vault = Vault::open_with_batch_state(root.path(), state.path().join("batch")).unwrap();
    (root, state, vault)
}

fn zero_items() -> Vec<BatchItem> {
    Vec::new()
}

#[test]
fn frontmatter_date_kind_rejects_impossible_dates() {
    // Vault declares a Date property; an impossible date must be refused
    // before anything is written, a real date accepted.
    let (root, _state, vault) = {
        let root = tempfile::tempdir().unwrap();
        let state = tempfile::tempdir().unwrap();
        fs::create_dir(state.path().join("batch")).unwrap();
        fs::create_dir(root.path().join(".frostflake")).unwrap();
        fs::write(
            root.path().join(".frostflake/types.json"),
            r#"{"version":1,"types":[{"name":"Task","template":"Templates/Task.md","properties":[{"key":"due","kind":"date"}]}]}"#,
        )
        .unwrap();
        fs::create_dir(root.path().join("Templates")).unwrap();
        fs::write(
            root.path().join("Templates/Task.md"),
            "---\ntype: Task\n---\n",
        )
        .unwrap();
        fs::write(
            root.path().join("Note.md"),
            "---\ntype: Task\ndue: 2026-01-01\n---\nBody\n",
        )
        .unwrap();
        let vault = Vault::open_with_batch_state(root.path(), state.path().join("batch")).unwrap();
        (root, state, vault)
    };
    let base = vault.read_note("Note.md").unwrap().revision().to_string();
    let mk = |batch: &str, due: &str| BatchRequest {
        batch_id: batch.into(),
        items: vec![BatchItem {
            item_id: "fm".into(),
            path: "Note.md".into(),
            operation: BatchOperation::SetFrontmatter {
                expected_revision: base.clone(),
                set: {
                    let mut m = Map::new();
                    m.insert("due".into(), json!(due));
                    m
                },
                remove: vec![],
            },
        }],
        reason: None,
        now: None,
        time_zone: None,
    };
    let bad = vault.apply_batch(mk("bad-date", "2026-02-30"));
    // Either a typed error or a rejected item — never an applied write.
    let applied_bad = match &bad {
        Ok(result) => matches!(result.items[0].outcome, BatchOutcome::Applied { .. }),
        Err(_) => false,
    };
    assert!(!applied_bad, "impossible date applied");
    assert_eq!(
        fs::read_to_string(root.path().join("Note.md")).unwrap(),
        "---\ntype: Task\ndue: 2026-01-01\n---\nBody\n"
    );
    let good = vault.apply_batch(mk("good-date", "2026-12-09")).unwrap();
    assert!(
        matches!(good.items[0].outcome, BatchOutcome::Applied { .. }),
        "{}",
        show(&good)
    );
    assert!(
        fs::read_to_string(root.path().join("Note.md"))
            .unwrap()
            .contains("due: 2026-12-09")
    );
}

fn show(result: &pkm_vault_fs::BatchResult) -> String {
    serde_json::to_string(result).unwrap_or_else(|_| "<unprintable>".into())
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

#[test]
fn batch_replay_is_idempotent_and_external_change_is_refused() {
    // (d)(e): apply once, resend byte-identical -> same applied outcomes,
    // bytes unchanged. Then change the note externally and resend a NEW
    // batch planned against the old revision -> conflict, bytes are the
    // external ones.
    let (_root, _state, vault) = vault_with("Note.md", "# Title\nBody\n");
    let base = vault.read_note("Note.md").unwrap().revision().to_string();
    let req = || {
        batch(
            "b1",
            vec![item(
                "e1",
                "Note.md",
                BatchOperation::Edit {
                    expected_revision: base.clone(),
                    start_byte: 8,
                    end_byte: 8,
                    replacement: "inserted ".into(),
                },
            )],
        )
    };
    let first = vault.apply_batch(req()).unwrap();
    assert!(
        matches!(first.items[0].outcome, BatchOutcome::Applied { .. }),
        "{}",
        show(&first)
    );
    let after = vault.read_note("Note.md").unwrap().into_source();
    let replay = vault.apply_batch(req()).unwrap();
    assert!(
        matches!(replay.items[0].outcome, BatchOutcome::Applied { .. }),
        "{}",
        show(&replay)
    );
    assert_eq!(vault.read_note("Note.md").unwrap().into_source(), after);
    // External change, then a fresh batch against the old revision.
    let external = format!("{after}external change\n");
    let path = _root.path().join("Note.md");
    fs::write(&path, &external).unwrap();
    let stale = batch(
        "b2",
        vec![item(
            "e1",
            "Note.md",
            BatchOperation::Edit {
                expected_revision: base.clone(),
                start_byte: 0,
                end_byte: 0,
                replacement: "x".into(),
            },
        )],
    );
    let refused = vault.apply_batch(stale).unwrap();
    assert!(
        matches!(&refused.items[0].outcome, BatchOutcome::Rejected { reason, .. } if reason == "conflict"),
        "{}",
        show(&refused)
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), external);
}

#[test]
fn create_note_batch_replay_creates_once() {
    // (e) create via batch, resend same batch_id -> applied once, one file.
    let (_root, _state, vault) = vault_with("Keep.md", "kept\n");
    let req = || {
        batch(
            "create-1",
            vec![item(
                "c1",
                "New.md",
                BatchOperation::Create {
                    source: "# New\n".into(),
                    create_folders: false,
                },
            )],
        )
    };
    let first = vault.apply_batch(req()).unwrap();
    assert!(
        matches!(first.items[0].outcome, BatchOutcome::Applied { .. }),
        "{}",
        show(&first)
    );
    let replay = vault.apply_batch(req()).unwrap();
    assert!(
        matches!(replay.items[0].outcome, BatchOutcome::Applied { .. }),
        "{}",
        show(&replay)
    );
    assert_eq!(
        fs::read_to_string(_root.path().join("New.md")).unwrap(),
        "# New\n"
    );
}

#[test]
fn append_task_batch_and_toggle_paths_keep_other_bytes() {
    // (a)(b) add_task appends one line; toggling via edit_note with the
    // planner offset flips only the mark byte. CRLF + BOM preserved.
    let (_root, _state, vault) = vault_with("Daily.md", "\u{feff}# Day\r\n\r\n- [ ] Open\r\n");
    let _before = vault.read_note("Daily.md").unwrap();
    let receipt = vault
        .add_task(
            "New task",
            Some("Daily.md"),
            Some("2026-03-07T09:05:00+01:00"),
            true,
            None,
        )
        .unwrap();
    let mut after = vault.read_note("Daily.md").unwrap().into_source();
    assert!(
        after.starts_with("# Day\r\n\r\n- [ ] Open\r\n")
            || after.starts_with("\u{feff}# Day\r\n\r\n- [ ] Open\r\n"),
        "{after:?}"
    );
    assert!(after.contains("- [ ] New task #task"), "{after:?}");
    assert!(after.starts_with('\u{feff}'), "BOM kept: {after:?}");
    // Toggle the first task closed via the blocks planner.
    let src = after.clone();
    let block = pkm_core::blocks::blocks(&src)
        .into_iter()
        .find(|b| b.task.is_some())
        .unwrap();
    let (offset, mark) = pkm_core::blocks::toggle_task(block.task.unwrap());
    let rev: Revision = vault.read_note("Daily.md").unwrap().revision();
    let _ = receipt;
    vault
        .edit_note("Daily.md", rev, offset..offset + 1, mark)
        .unwrap();
    after = vault.read_note("Daily.md").unwrap().into_source();
    assert!(after.contains("- [x] Open"), "{after:?}");
    assert_eq!(
        after.len(),
        src.len(),
        "toggle changes one byte, never length"
    );
}

#[test]
fn daily_note_creation_is_once_and_never_rewrites() {
    // daily_note: first call creates, second returns created=false and
    // leaves bytes (including a later external edit) alone.
    use pkm_daily::DailySettings;
    let (_root, _state, vault) = vault_with("Keep.md", "kept\n");
    let settings = DailySettings::default();
    let first = vault
        .daily_note(
            "2026-03-07",
            &settings,
            Some("2026-03-07T09:05:00+01:00"),
            true,
        )
        .unwrap();
    assert!(first.created, "{first:?}");
    let bytes1 = fs::read_to_string(_root.path().join(&first.path)).unwrap();
    let second = vault
        .daily_note(
            "2026-03-07",
            &settings,
            Some("2026-03-07T10:00:00+01:00"),
            true,
        )
        .unwrap();
    assert!(!second.created);
    assert_eq!(
        fs::read_to_string(_root.path().join(&first.path)).unwrap(),
        bytes1
    );
}

#[test]
fn backlinks_and_similar_readers_on_synthetic_vault() {
    // Readers: backlinks find the linker; similar pairs are symmetric,
    // scored in range, input order independent.
    let (_root, _state, vault) = vault_with("Target.md", "# Target\n");
    fs::write(
        _root.path().join("Linker.md"),
        "See [[Target]] and [[Target#Head]].\n",
    )
    .unwrap();
    fs::write(
        _root.path().join("Twin.md"),
        "# Target\n\nSame words here for similarity purposes.\n",
    )
    .unwrap();
    let links = vault.backlinks("Target.md", 10).unwrap();
    assert_eq!(links.len(), 2, "{links:?}");
    assert!(links.iter().all(|l| l.path == "Linker.md"));
    // Highlight slices equal the link bytes in the source note.
    let src = fs::read_to_string(_root.path().join("Linker.md")).unwrap();
    for l in &links {
        assert_eq!(
            &src[l.link.start_byte..l.link.end_byte],
            &l.link_context.context
                [l.link_context.highlight.byte_start..l.link_context.highlight.byte_end]
        );
    }
    let notes = vec![
        pkm_retrieval::similar::SimilarNote {
            path: "Target.md".into(),
            text: fs::read_to_string(_root.path().join("Target.md")).unwrap(),
        },
        pkm_retrieval::similar::SimilarNote {
            path: "Twin.md".into(),
            text: fs::read_to_string(_root.path().join("Twin.md")).unwrap(),
        },
        pkm_retrieval::similar::SimilarNote {
            path: "Linker.md".into(),
            text: src.clone(),
        },
    ];
    let opts = pkm_retrieval::similar::SimilarOptions::default();
    let pairs1 = pkm_retrieval::similar::similar_pairs(&notes, &opts);
    let mut reversed = notes.clone();
    reversed.reverse();
    let pairs2 = pkm_retrieval::similar::similar_pairs(&reversed, &opts);
    assert_eq!(pairs1, pairs2, "order independence");
    for p in &pairs1 {
        assert!(p.a < p.b && (0.30..=1.0).contains(&p.score), "{p:?}");
    }
}

#[test]
fn tag_rename_batch_applies_and_replays() {
    // Tag rename through preview+apply; second apply with the same plan
    // is a no-op (renamed tags no longer match `from`).
    let (_root, _state, vault) = vault_with("Note.md", "#project/alpha here and #other.\n");
    assert_eq!(zero_items().len(), 0);
    let preview_req = batch(
        "tag-preview",
        vec![item(
            "t1",
            "",
            BatchOperation::RenameTag {
                from: "project".into(),
                to: "work".into(),
                plan: String::new(),
            },
        )],
    );
    let preview = vault.preview_batch(&preview_req).unwrap();
    let plan = match &preview.items[0].outcome {
        PreviewOutcome::WouldApply { plan: Some(p), .. } => p.clone(),
        other => panic!("expected would_apply with plan: {other:?}"),
    };
    let apply_req = batch(
        "tag-apply",
        vec![item(
            "t1",
            "",
            BatchOperation::RenameTag {
                from: "project".into(),
                to: "work".into(),
                plan: plan.clone(),
            },
        )],
    );
    let applied = vault.apply_batch(apply_req).unwrap();
    assert!(
        matches!(applied.items[0].outcome, BatchOutcome::Applied { .. }),
        "{}",
        show(&applied)
    );
    assert_eq!(
        fs::read_to_string(_root.path().join("Note.md")).unwrap(),
        "#work/alpha here and #other.\n"
    );
    // Replay: same batch id + plan returns the recorded outcome, bytes stay.
    let replay_req = batch(
        "tag-apply",
        vec![item(
            "t1",
            "",
            BatchOperation::RenameTag {
                from: "project".into(),
                to: "work".into(),
                plan,
            },
        )],
    );
    let replay = vault.apply_batch(replay_req).unwrap();
    assert!(
        matches!(replay.items[0].outcome, BatchOutcome::Applied { .. }),
        "{}",
        show(&replay)
    );
    assert_eq!(
        fs::read_to_string(_root.path().join("Note.md")).unwrap(),
        "#work/alpha here and #other.\n"
    );
}
