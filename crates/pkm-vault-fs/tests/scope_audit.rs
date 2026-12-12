//! Folder scopes and the write audit log on a synthetic vault.

use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Arc,
};

use pkm_core::Note;
use pkm_vault_fs::{
    AuditPhase, AuditRecord, AuditSink, BatchRequest, FileAuditLog, FolderScope, ListEntry,
    ListKind, TaskQuery, Vault, VaultError, read_audit_log,
};
use serde_json::json;

const ALPHA: &str =
    "\u{feff}# Alpha plan\r\n\r\nShip the [[Pump]] review.\r\n- [ ] Check the valve #ops\r\n";
const BETA: &str = "# Beta\n\nBeta notes mention the valve too.\n";
const PRIVATE: &str =
    "# Salary\n\nConfidential valve budget. Links [[Alpha plan]].\n- [ ] Private task\n";

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
    audit: PathBuf,
}

fn fixture() -> Fixture {
    let root = tempfile::tempdir().unwrap();
    for folder in ["Projects/Alpha", "Projects/Beta", "Private"] {
        fs::create_dir_all(root.path().join(folder)).unwrap();
    }
    fs::write(root.path().join("Projects/Alpha/Alpha plan.md"), ALPHA).unwrap();
    fs::write(root.path().join("Projects/Alpha/Pump.md"), "# Pump\n").unwrap();
    fs::write(root.path().join("Projects/Beta/Beta.md"), BETA).unwrap();
    fs::write(root.path().join("Private/Salary.md"), PRIVATE).unwrap();
    let state = tempfile::tempdir().unwrap();
    let audit = state.path().join("audit.jsonl");
    Fixture { root, state, audit }
}

fn open(fixture: &Fixture) -> Vault {
    let batch_state = fixture.state.path().join("batch");
    fs::create_dir_all(&batch_state).unwrap();
    let mut vault = Vault::open_with_batch_state(fixture.root.path(), batch_state).unwrap();
    vault
        .set_scopes(
            Some(FolderScope::new(&["Projects"]).unwrap()),
            Some(FolderScope::new(&["Projects/Alpha"]).unwrap()),
        )
        .unwrap();
    let log = FileAuditLog::open(&fixture.audit, fixture.root.path()).unwrap();
    vault.set_audit(Arc::new(log), "test-agent", "vault-1");
    vault
}

/// Every file under `root` with its bytes.
fn snapshot(root: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let mut files = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                stack.push(path);
            } else {
                let bytes = fs::read(&path).unwrap();
                files.push((path, bytes));
            }
        }
    }
    files.sort();
    files
}

fn code<T>(result: Result<T, VaultError>) -> &'static str {
    match result {
        Ok(_) => panic!("expected an error"),
        Err(error) => error.code(),
    }
}

#[test]
fn reads_stay_inside_the_read_scope() {
    let fixture = fixture();
    let before = snapshot(fixture.root.path());
    let vault = open(&fixture);

    assert_eq!(code(vault.read_note("Private/Salary.md")), "out_of_scope");
    // Refused the same way whether or not the note exists.
    assert_eq!(code(vault.read_note("Private/Missing.md")), "out_of_scope");
    assert_eq!(
        code(vault.note_metadata("Private/Salary.md")),
        "out_of_scope"
    );
    assert_eq!(
        code(vault.read_range("Private/Salary.md", 0, 4, 0)),
        "out_of_scope"
    );
    assert!(vault.read_note("Projects/Beta/Beta.md").is_ok());

    let root = vault.list_notes("", ListKind::All, None, 50).unwrap();
    let names: Vec<_> = root
        .entries
        .iter()
        .map(|entry| match entry {
            ListEntry::Folder { path, .. }
            | ListEntry::Note { path, .. }
            | ListEntry::Base { path, .. }
            | ListEntry::Sheet { path, .. }
            | ListEntry::Canvas { path, .. }
            | ListEntry::File { path, .. } => path.as_str(),
        })
        .collect();
    assert_eq!(names, ["Projects"]);
    assert_eq!(
        code(vault.list_notes("Private", ListKind::All, None, 50)),
        "out_of_scope"
    );

    let hits = vault.search("valve budget", None, 20).unwrap().hits;
    assert!(!hits.is_empty());
    assert!(
        hits.iter()
            .all(|hit| hit.citation.path.starts_with("Projects/"))
    );

    let tasks = vault.list_tasks(&TaskQuery::default(), None, 50).unwrap();
    let paths: Vec<_> = tasks.tasks.iter().map(|task| task.path.as_str()).collect();
    assert_eq!(paths, ["Projects/Alpha/Alpha plan.md"]);

    // The private note links to Alpha, but that backlink stays hidden.
    assert!(
        vault
            .backlinks("Projects/Alpha/Alpha plan.md", 10)
            .unwrap()
            .is_empty()
    );
    assert_eq!(snapshot(fixture.root.path()), before);
    assert!(!fixture.audit.exists() || fs::read(&fixture.audit).unwrap().is_empty());
}

#[test]
fn writes_outside_the_write_scope_are_refused_without_audit_records() {
    let fixture = fixture();
    let vault = open(&fixture);
    let before = snapshot(fixture.root.path());
    let beta = Note::from_source(BETA.into()).revision();
    assert_eq!(
        code(vault.edit_note("Projects/Beta/Beta.md", beta, 0..0, "x")),
        "out_of_scope"
    );
    let salary = Note::from_source(PRIVATE.into()).revision();
    assert_eq!(
        code(vault.edit_note("Private/Salary.md", salary, 0..0, "x")),
        "out_of_scope"
    );
    let request: BatchRequest = serde_json::from_value(json!({
        "batch_id": "outside",
        "items": [
            {"item_id": "beta", "path": "Projects/Beta/New.md",
             "operation": {"kind": "create", "source": "# New\n"}},
            {"item_id": "salary", "path": "Projects/Alpha/salary.md",
             "operation": {"kind": "create", "source": "# Copy\n"}}
        ]
    }))
    .unwrap();
    let preview = serde_json::to_value(vault.preview_batch(&request).unwrap()).unwrap();
    assert_eq!(preview["items"][0]["reason"], "out_of_scope", "{preview}");
    // The equivalent private note is not named.
    assert_eq!(
        preview["items"][1]["reason"], "equivalent_exists",
        "{preview}"
    );
    assert_eq!(
        preview["items"][1]["related_path"],
        json!(null),
        "{preview}"
    );
    let applied = serde_json::to_value(vault.apply_batch(request).unwrap()).unwrap();
    assert_eq!(applied["items"][0]["reason"], "out_of_scope", "{applied}");
    assert_eq!(
        applied["items"][1]["related_path"],
        json!(null),
        "{applied}"
    );
    assert_eq!(snapshot(fixture.root.path()), before);
    assert!(read_audit_log(&fixture.audit).unwrap().is_empty());
}

#[test]
fn applied_writes_leave_paired_records_without_note_text() {
    let fixture = fixture();
    let vault = open(&fixture);
    let alpha_path = fixture.root.path().join("Projects/Alpha/Alpha plan.md");
    let before = snapshot(fixture.root.path());
    let base = Note::from_source(ALPHA.into()).revision();
    let start = ALPHA.find("Ship").unwrap();
    let receipt = vault
        .edit_note_with_reason(
            "Projects/Alpha/Alpha plan.md",
            base,
            start..start + 4,
            "Finish",
            Some("weekly review"),
        )
        .unwrap();
    let edited = ALPHA.replacen("Ship", "Finish", 1);
    assert_eq!(fs::read(&alpha_path).unwrap(), edited.as_bytes());

    // Bytes outside the edit and every other file are unchanged.
    let after = snapshot(fixture.root.path());
    for ((path, old), (_, new)) in before.iter().zip(&after) {
        if *path != alpha_path {
            assert_eq!(old, new, "{}", path.display());
        }
    }

    let request: BatchRequest = serde_json::from_value(json!({
        "batch_id": "tasks",
        "reason": "add follow-up",
        "items": [
            {"item_id": "task", "path": "Projects/Alpha/Alpha plan.md",
             "operation": {"kind": "append_task",
                           "expected_revision": receipt.note.revision().to_string(),
                           "line": "- [ ] Book the pump test"}},
            {"item_id": "new", "path": "Projects/Alpha/Log.md",
             "operation": {"kind": "create", "source": "# Log\n"}}
        ]
    }))
    .unwrap();
    let result = serde_json::to_value(vault.apply_batch(request).unwrap()).unwrap();
    assert_eq!(result["items"][0]["status"], "applied", "{result}");
    assert_eq!(result["items"][1]["status"], "applied", "{result}");

    let records = read_audit_log(&fixture.audit).unwrap();
    assert_eq!(records.len(), 6);
    for pair in records.chunks(2) {
        let [intent, done] = pair else { unreachable!() };
        assert_eq!(intent.phase, AuditPhase::Intent);
        assert_eq!(done.phase, AuditPhase::Result);
        assert_eq!(intent.pair_id, done.pair_id);
        assert_eq!(intent.outcome, None);
        assert_eq!(done.outcome.as_deref(), Some("applied"));
        assert_eq!(done.client, "test-agent");
        assert_eq!(done.vault_id, "vault-1");
        assert_eq!(done.session, records[0].session);
    }
    let kinds: Vec<_> = records.iter().step_by(2).map(|r| r.kind.as_str()).collect();
    assert_eq!(kinds, ["edit", "append_task", "create"]);
    let edit = &records[1];
    assert_eq!(edit.base_revision, Some(base.to_string()));
    assert_eq!(edit.planned_revision, receipt.note.revision().to_string());
    assert_eq!((edit.start_byte, edit.end_byte), (start, start + 4));
    assert_eq!((edit.removed_bytes, edit.inserted_bytes), (4, 6));
    assert_eq!(edit.reason.as_deref(), Some("weekly review"));
    assert_eq!(records[3].batch_id.as_deref(), Some("tasks"));
    assert_eq!(records[3].item_id.as_deref(), Some("task"));
    assert_eq!(records[3].reason.as_deref(), Some("add follow-up"));
    assert_eq!(records[5].base_revision, None);

    let log = fs::read_to_string(&fixture.audit).unwrap();
    for text in ["Finish", "pump test", "# Log", "Alpha plan\\r"] {
        assert!(!log.contains(text), "the log holds note text {text:?}");
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&fixture.audit).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}

#[test]
fn external_changes_and_bad_reasons_write_nothing() {
    let fixture = fixture();
    let vault = open(&fixture);
    let alpha_path = fixture.root.path().join("Projects/Alpha/Alpha plan.md");
    let base = Note::from_source(ALPHA.into()).revision();
    fs::write(&alpha_path, "Changed outside.\n").unwrap();
    assert_eq!(
        code(vault.edit_note("Projects/Alpha/Alpha plan.md", base, 0..0, "x")),
        "conflict"
    );
    assert_eq!(
        fs::read_to_string(&alpha_path).unwrap(),
        "Changed outside.\n"
    );
    let current = Note::from_source("Changed outside.\n".into()).revision();
    for reason in ["", "two\nlines", &"x".repeat(201)] {
        assert_eq!(
            code(vault.edit_note_with_reason(
                "Projects/Alpha/Alpha plan.md",
                current,
                0..0,
                "x",
                Some(reason)
            )),
            "invalid_reason"
        );
    }
    assert!(read_audit_log(&fixture.audit).unwrap().is_empty());
}

struct BrokenSink;

impl AuditSink for BrokenSink {
    fn append(&self, _: &AuditRecord) -> io::Result<()> {
        Err(io::Error::other("disk full"))
    }
}

#[test]
fn a_write_that_cannot_be_audited_is_not_made() {
    let fixture = fixture();
    let mut vault = open(&fixture);
    vault.set_audit(Arc::new(BrokenSink), "test-agent", "vault-1");
    let before = snapshot(fixture.root.path());
    let base = Note::from_source(ALPHA.into()).revision();
    assert_eq!(
        code(vault.edit_note("Projects/Alpha/Alpha plan.md", base, 0..0, "x")),
        "audit_unavailable"
    );
    let request: BatchRequest = serde_json::from_value(json!({
        "batch_id": "broken",
        "items": [{"item_id": "new", "path": "Projects/Alpha/Log.md",
                   "operation": {"kind": "create", "source": "# Log\n"}}]
    }))
    .unwrap();
    let result = serde_json::to_value(vault.apply_batch(request).unwrap()).unwrap();
    assert_eq!(
        result["items"][0]["reason"], "audit_unavailable",
        "{result}"
    );
    assert_eq!(snapshot(fixture.root.path()), before);
}

#[test]
fn scopes_and_logs_are_validated() {
    let fixture = fixture();
    let mut vault = Vault::open(fixture.root.path()).unwrap();
    assert_eq!(
        code(vault.set_scopes(
            Some(FolderScope::new(&["Projects/Alpha"]).unwrap()),
            Some(FolderScope::new(&["Projects"]).unwrap()),
        )),
        "invalid_scope"
    );
    let inside = fixture.root.path().join("audit.jsonl");
    assert!(FileAuditLog::open(&inside, fixture.root.path()).is_err());
    assert!(!inside.exists());
    #[cfg(unix)]
    {
        let link = fixture.state.path().join("link.jsonl");
        std::os::unix::fs::symlink(fixture.root.path().join("Private/Salary.md"), &link).unwrap();
        assert!(FileAuditLog::open(&link, fixture.root.path()).is_err());
        assert_eq!(
            fs::read_to_string(fixture.root.path().join("Private/Salary.md")).unwrap(),
            PRIVATE
        );
    }
}

#[test]
fn views_share_the_vault_with_their_own_scopes_and_client() {
    let fixture = fixture();
    let vault = open(&fixture);
    let mut narrow = vault.view().unwrap();
    narrow
        .set_scopes(Some(FolderScope::new(&["Projects/Beta"]).unwrap()), None)
        .unwrap();
    let log = FileAuditLog::open(&fixture.audit, fixture.root.path()).unwrap();
    narrow.set_audit(Arc::new(log), "reader", "vault-1");

    // The view reads only its own scope; the original keeps its scopes.
    assert_eq!(
        code(narrow.read_note("Projects/Alpha/Alpha plan.md")),
        "out_of_scope"
    );
    assert_eq!(
        narrow.read_note("Projects/Beta/Beta.md").unwrap().source(),
        BETA
    );
    assert_eq!(code(vault.read_note("Private/Salary.md")), "out_of_scope");
    assert!(vault.read_note("Projects/Beta/Beta.md").is_ok());

    // The view writes in its own scope under its own client name; the
    // original sees the edit, and a second edit from the old revision
    // conflicts.
    let base = Note::from_source(BETA.into()).revision();
    let edited = narrow
        .edit_note_with_reason("Projects/Beta/Beta.md", base, 2..6, "Gamma", Some("view"))
        .unwrap();
    assert_eq!(
        fs::read(fixture.root.path().join("Projects/Beta/Beta.md")).unwrap(),
        BETA.replacen("Beta", "Gamma", 1).as_bytes()
    );
    assert_eq!(
        vault.read_note("Projects/Beta/Beta.md").unwrap().revision(),
        edited.note.revision()
    );
    assert_eq!(
        code(narrow.edit_note_with_reason("Projects/Beta/Beta.md", base, 0..0, "x", None)),
        "conflict"
    );

    let start = ALPHA.find("Ship").unwrap();
    vault
        .edit_note_with_reason(
            "Projects/Alpha/Alpha plan.md",
            Note::from_source(ALPHA.into()).revision(),
            start..start + 4,
            "Finish",
            None,
        )
        .unwrap();
    let clients: Vec<String> = read_audit_log(&fixture.audit)
        .unwrap()
        .into_iter()
        .map(|record| record.client)
        .collect();
    assert_eq!(clients, ["reader", "reader", "test-agent", "test-agent"]);
}

#[test]
fn batch_journals_are_kept_per_client() {
    let fixture = fixture();
    let vault = open(&fixture);
    let mut hermes = vault.view().unwrap();
    hermes.set_batch_client("hermes");
    let mut other = vault.view().unwrap();
    other.set_batch_client("other");
    let request = || -> BatchRequest {
        serde_json::from_value(json!({
            "batch_id": "shared-id",
            "items": [{"item_id": "task", "path": "Projects/Alpha/Alpha plan.md",
                       "operation": {"kind": "append_task",
                                     "expected_revision": Note::from_source(ALPHA.into()).revision().to_string(),
                                     "line": "- [ ] Book the pump test"}}]
        }))
        .unwrap()
    };
    let applied = serde_json::to_value(hermes.apply_batch(request()).unwrap()).unwrap();
    assert_eq!(applied["items"][0]["status"], "applied", "{applied}");
    let path = fixture.root.path().join("Projects/Alpha/Alpha plan.md");
    let after = fs::read(&path).unwrap();

    // The same client gets its stored receipt back.
    let replay = serde_json::to_value(hermes.apply_batch(request()).unwrap()).unwrap();
    assert_eq!(replay, applied);
    // Another client with the same batch id runs its own batch, which
    // conflicts with the changed note instead of returning the receipt.
    let foreign = serde_json::to_value(other.apply_batch(request()).unwrap()).unwrap();
    assert_eq!(foreign["items"][0]["status"], "rejected", "{foreign}");
    assert_eq!(foreign["items"][0]["reason"], "conflict", "{foreign}");
    // Handles without a client share journals, as desktop and local MCP do.
    let local = serde_json::to_value(vault.apply_batch(request()).unwrap()).unwrap();
    assert_eq!(local["items"][0]["reason"], "conflict", "{local}");
    let shared = vault.view().unwrap();
    assert_eq!(
        serde_json::to_value(shared.apply_batch(request()).unwrap()).unwrap(),
        local
    );
    assert_eq!(fs::read(&path).unwrap(), after);
    assert_eq!(
        String::from_utf8(after)
            .unwrap()
            .matches("Book the pump test")
            .count(),
        1
    );
}
