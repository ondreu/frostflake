//! `created` and `updated` on synthetic notebooks: who writes them, when, and
//! that nothing else in the note moves.

use std::{collections::BTreeMap, fs};

use pkm_core::transaction::Patch;
use pkm_objects::schema::{SchemaChange, TypeChangeMode};
use pkm_vault_fs::{
    BatchItem, BatchOperation, BatchOutcome, BatchRequest, FolderScope, Vault, VaultError,
};

const NOW: &str = "2026-03-07T09:05:00.123+01:00[Europe/Prague]";
const OLD: &str = "2026-01-01T00:00:00Z";
const BOOK: &str = "---\r\ntype: Book\r\n# mine\r\ncreated: 2020-05-05\r\nupdated: 2026-01-01T00:00:00Z # when\r\nodd:   spacing\r\n---\r\n# Dune\r\n\r\nBody é.\r\n";

struct Notebook {
    _dir: tempfile::TempDir,
    root: std::path::PathBuf,
    vault: Vault,
}

fn notebook() -> Notebook {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("vault");
    for folder in [".frostflake", "Templates", "Books", "Ideas"] {
        fs::create_dir_all(root.join(folder)).unwrap();
    }
    fs::create_dir(dir.path().join("state")).unwrap();
    fs::write(
        root.join(".frostflake/notebook.json"),
        pkm_objects::notebook::OBJECT_NOTEBOOK_MARKER,
    )
    .unwrap();
    for name in ["Book", "Idea", "Person", "Project", "Task", "Note"] {
        fs::write(
            root.join(format!("Templates/{name}.md")),
            pkm_objects::default_template(name).unwrap(),
        )
        .unwrap();
    }
    fs::write(root.join("Books/Dune.md"), BOOK).unwrap();
    let vault = Vault::open_with_batch_state(&root, dir.path().join("state")).unwrap();
    Notebook {
        _dir: dir,
        root,
        vault,
    }
}

impl Notebook {
    fn text(&self, path: &str) -> String {
        fs::read_to_string(self.root.join(path)).unwrap()
    }

    /// Puts `text` after the first `at`, as the editor saves it.
    fn insert(&self, path: &str, at: &str, text: &str) -> String {
        let note = self.vault.read_note(path).unwrap();
        let byte = note.source().find(at).unwrap() + at.len();
        let saved = self
            .vault
            .edit_note_patches(
                path,
                note.revision(),
                &[Patch {
                    start_byte: byte,
                    end_byte: byte,
                    replacement: text.into(),
                }],
                None,
            )
            .unwrap();
        assert_eq!(saved.note.source(), self.text(path));
        saved.note.source().to_owned()
    }
}

/// The one-line value of a key, without its comment.
fn value(source: &str, key: &str) -> String {
    source
        .lines()
        .find_map(|line| line.strip_prefix(&format!("{key}:")))
        .map(|rest| rest.split(" #").next().unwrap().trim().to_owned())
        .unwrap_or_else(|| panic!("no {key} in {source}"))
}

fn is_now(time: &str) {
    let written: jiff::Timestamp = time.parse().unwrap();
    let age = jiff::Timestamp::now().as_second() - written.as_second();
    assert!((0..60).contains(&age), "{time}");
    // Seconds and an offset, without quotes, so Obsidian shows a date.
    assert_eq!(time.len(), "2026-12-22T14:03:05+01:00".len(), "{time}");
}

#[test]
fn a_new_object_gets_both_dates_once() {
    let book = notebook();
    let made = book
        .vault
        .create_object("b1", "Book", "Emma", NOW, &BTreeMap::new())
        .unwrap();
    let source = book.text(&made.path);
    for key in ["created", "updated"] {
        assert_eq!(value(&source, key), "2026-03-07T09:05:00+01:00");
    }
    let given = BTreeMap::from([("created".to_owned(), "1815-12-23".to_owned())]);
    let made = book
        .vault
        .create_object("b2", "Book", "Persuasion", NOW, &given)
        .unwrap();
    assert_eq!(value(&book.text(&made.path), "created"), "1815-12-23");
    // Editing never touches it.
    let edited = book.insert(&made.path, "# Persuasion", "!");
    assert_eq!(value(&edited, "created"), "1815-12-23");
}

#[test]
fn the_first_save_of_a_session_writes_updated_and_only_that() {
    let book = notebook();
    let first = book.insert("Books/Dune.md", "Body é", " and more");
    let time = value(&first, "updated");
    is_now(&time);
    assert_eq!(
        first,
        BOOK.replace(OLD, &time)
            .replace("Body é", "Body é and more")
    );
    let second = book.insert("Books/Dune.md", "Body é", ",");
    assert_eq!(second, first.replace("Body é", "Body é,"));

    // Another device's later time stands; an older one is replaced.
    let later = "2099-01-01T00:00:00Z";
    fs::write(
        book.root.join("Books/Dune.md"),
        second.replace(&time, later),
    )
    .unwrap();
    assert_eq!(
        value(&book.insert("Books/Dune.md", "Body", "x"), "updated"),
        later
    );
    fs::write(book.root.join("Books/Dune.md"), BOOK).unwrap();
    is_now(&value(
        &book.insert("Books/Dune.md", "Body", "y"),
        "updated",
    ));

    // A new session writes again.
    fs::write(
        book.root.join("Books/Dune.md"),
        second.replace(&time, later),
    )
    .unwrap();
    book.vault.end_edit_sessions();
    is_now(&value(
        &book.insert("Books/Dune.md", "Body", "z"),
        "updated",
    ));
}

#[test]
fn a_save_that_changes_nothing_or_fails_writes_nothing() {
    let book = notebook();
    let note = book.vault.read_note("Books/Dune.md").unwrap();
    let same = book
        .vault
        .edit_note("Books/Dune.md", note.revision(), 0..3, "---")
        .unwrap();
    assert_eq!(same.source(), BOOK);
    let stale = pkm_core::Revision::of(b"other");
    assert!(matches!(
        book.vault.edit_note("Books/Dune.md", stale, 0..0, "x"),
        Err(VaultError::Edit(_))
    ));
    assert_eq!(book.text("Books/Dune.md"), BOOK);
    // Neither started a session.
    is_now(&value(
        &book.insert("Books/Dune.md", "Body", "x"),
        "updated",
    ));
}

#[test]
fn opening_syncing_moving_and_schema_changes_leave_it_alone() {
    let book = notebook();
    let vault = &book.vault;
    fs::write(
        book.root.join("Ideas/Spice.md"),
        format!("---\ntype: Idea\nupdated: {OLD}\n---\nSee [[Dune]].\n"),
    )
    .unwrap();
    vault.read_note("Books/Dune.md").unwrap();
    // A version from another device, byte for byte.
    let incoming = BOOK.replace("Body", "Their body");
    vault
        .sync_write(
            "Books/Dune.md",
            incoming.as_bytes(),
            Some(pkm_core::Revision::of(BOOK.as_bytes())),
        )
        .unwrap();
    assert_eq!(book.text("Books/Dune.md"), incoming);

    let change = SchemaChange::Add {
        key: "pages".into(),
        kind: pkm_objects::PropertyKind::Number,
        preset: None,
        target: None,
        choices: None,
        stars: None,
        many: false,
        auto: false,
    };
    let plan = vault.preview_schema_change("Book", &change).unwrap();
    vault
        .apply_schema_change("Book", &change, &plan.id)
        .unwrap();
    assert_eq!(value(&book.text("Books/Dune.md"), "updated"), OLD);

    // A type change moves the note and rewrites the link to it.
    let mode = TypeChangeMode::Map {
        mapping: BTreeMap::new(),
    };
    let plan = vault
        .preview_type_change("Books/Dune.md", "Note", &mode)
        .unwrap();
    vault
        .apply_type_change("Books/Dune.md", "Note", &mode, &plan.id)
        .unwrap();
    assert_eq!(value(&book.text("Notes/Dune.md"), "updated"), OLD);
    assert_eq!(value(&book.text("Ideas/Spice.md"), "updated"), OLD);
}

#[test]
fn removing_updated_from_a_type_stops_it_and_keeps_created() {
    let book = notebook();
    let vault = &book.vault;
    let change = SchemaChange::Remove {
        key: "updated".into(),
    };
    let plan = vault.preview_schema_change("Book", &change).unwrap();
    vault
        .apply_schema_change("Book", &change, &plan.id)
        .unwrap();
    let edited = book.insert("Books/Dune.md", "Body", "x");
    assert!(!edited.contains("updated"), "{edited}");
    let made = vault
        .create_object("b1", "Book", "Emma", NOW, &BTreeMap::new())
        .unwrap();
    let source = book.text(&made.path);
    assert!(!source.contains("updated"), "{source}");
    assert_eq!(value(&source, "created"), "2026-03-07T09:05:00+01:00");
}

#[test]
fn templates_untyped_notes_and_hand_kept_properties_are_not_the_apps() {
    let book = notebook();
    let template = book.text("Templates/Book.md");
    assert_eq!(
        book.insert("Templates/Book.md", "## Summary", "!"),
        template.replace("## Summary", "## Summary!")
    );
    let plain = "---\nupdated: 2026-01-01\n---\nPlain\n";
    fs::write(book.root.join("Plain.md"), plain).unwrap();
    assert_eq!(
        book.insert("Plain.md", "Plain", "!"),
        plain.replace("Plain", "Plain!")
    );
    // A type that says nothing about the dates it lists.
    fs::write(
        book.root.join("Templates/Log.md"),
        "---\ntype: Log\ncreated:\nupdated:\n---\n",
    )
    .unwrap();
    let log = "---\ntype: Log\nupdated: 2026-01-01\n---\nLog\n";
    fs::write(book.root.join("Ideas/Log.md"), log).unwrap();
    assert_eq!(
        book.insert("Ideas/Log.md", "Log\n", "x: 1\n"),
        log.replacen("type: Log\n", "type: Log\nx: 1\n", 1)
    );
}

#[test]
fn an_agents_batch_stamps_the_last_edit_and_replays_the_same() {
    let book = notebook();
    let first = BOOK.replace("Body", "New body");
    let start = BOOK.find("Body").unwrap();
    let edit = |id: &str, revision: String, start: usize, end: usize, text: &str| BatchItem {
        item_id: id.into(),
        path: "Books/Dune.md".into(),
        operation: BatchOperation::Edit {
            expected_revision: revision,
            start_byte: start,
            end_byte: end,
            replacement: text.into(),
        },
    };
    let request = BatchRequest {
        batch_id: "agent-1".into(),
        items: vec![
            edit(
                "a",
                pkm_core::Revision::of(BOOK.as_bytes()).to_string(),
                start,
                start + 4,
                "New body",
            ),
            edit(
                "b",
                pkm_core::Revision::of(first.as_bytes()).to_string(),
                first.len(),
                first.len(),
                "End.\r\n",
            ),
        ],
        reason: None,
        now: None,
        time_zone: None,
    };
    let result = book.vault.apply_batch(request.clone()).unwrap();
    let written = book.text("Books/Dune.md");
    let time = value(&written, "updated");
    is_now(&time);
    assert_eq!(written, format!("{}End.\r\n", first.replace(OLD, &time)));
    let BatchOutcome::Applied { revision, .. } = &result.items[1].outcome else {
        panic!("the second edit was refused");
    };
    assert_eq!(
        *revision,
        pkm_core::Revision::of(written.as_bytes()).to_string()
    );
    let again = book.vault.apply_batch(request).unwrap();
    assert_eq!(
        serde_json::to_value(&again.items).unwrap(),
        serde_json::to_value(&result.items).unwrap()
    );
    assert_eq!(book.text("Books/Dune.md"), written);
}

#[test]
fn setting_updated_by_hand_wins_and_a_limited_client_still_stamps() {
    let book = notebook();
    let request = |id: &str, key: &str, set: &str| BatchRequest {
        batch_id: id.into(),
        items: vec![BatchItem {
            item_id: "a".into(),
            path: "Books/Dune.md".into(),
            operation: BatchOperation::SetFrontmatter {
                expected_revision: book
                    .vault
                    .read_note("Books/Dune.md")
                    .unwrap()
                    .revision()
                    .to_string(),
                set: serde_json::Map::from_iter([(key.to_owned(), set.into())]),
                remove: vec![],
            },
        }],
        reason: None,
        now: None,
        time_zone: None,
    };
    book.vault
        .apply_batch(request("h1", "updated", "2025-05-05"))
        .unwrap();
    assert_eq!(value(&book.text("Books/Dune.md"), "updated"), "2025-05-05");
    // The templates are the notebook's own settings, outside a client's folder.
    let mut client = book.vault.view().unwrap();
    client.end_edit_sessions();
    let books = FolderScope::new(&["Books"]).unwrap();
    client.set_scopes(Some(books.clone()), Some(books)).unwrap();
    client.apply_batch(request("h2", "status", "Read")).unwrap();
    is_now(&value(&book.text("Books/Dune.md"), "updated"));
}

#[test]
fn every_way_to_make_a_note_fills_the_dates() {
    let book = notebook();
    let vault = &book.vault;
    let set = pkm_objects::object_notebook_types();
    for name in ["Daily", "File", "Inbox item"] {
        fs::write(
            book.root.join(format!("Templates/{name}.md")),
            pkm_objects::generated_template(set.get(name).unwrap()),
        )
        .unwrap();
    }
    let capture = vault
        .capture_note(None, "A thought", "Text", "phone", Some(NOW), &[])
        .unwrap();
    let source = book.text(&capture.path);
    assert_eq!(value(&source, "updated"), "2026-03-07T09:05:00+01:00");
    assert_eq!(source.matches("\ncreated:").count(), 1, "{source}");
    let file = vault
        .create_file_object("Attachments/a.pdf", b"pdf")
        .unwrap();
    let wrapper = file
        .files
        .iter()
        .find(|path| path.ends_with(".md"))
        .unwrap();
    is_now(&value(&book.text(wrapper), "created"));
    let settings = vault.daily_settings();
    let day = vault
        .daily_note("2026-03-07", &settings, Some(NOW), true)
        .unwrap();
    let source = book.text(&day.path);
    if source.contains("type: Daily") {
        assert_eq!(value(&source, "created"), "2026-03-07T09:05:00+01:00");
    }
    let note = vault.create_note("Plan", None, "", None, NOW).unwrap();
    assert_eq!(
        value(&book.text(&note.path), "created"),
        "2026-03-07T09:05:00+01:00"
    );
    let line = book.insert("Books/Dune.md", "Body é.\r\n", "- [ ] Return it #task\r\n");
    let at = line
        .lines()
        .position(|line| line.contains("#task"))
        .unwrap();
    let task = vault
        .convert_task("c1", "Books/Dune.md", None, Some(at + 1), None, Some(NOW))
        .unwrap();
    assert_eq!(
        value(&book.text(&task.path), "created"),
        "2026-03-07T09:05:00+01:00"
    );
}

#[test]
fn positions_in_answers_are_those_of_the_saved_note() {
    let book = notebook();
    let vault = &book.vault;
    // Without the property the time is a new line, so everything moves.
    let plain = "---\ntype: Book\n---\n- [ ] Return it #task\n- [ ] Buy more #task\n";
    let reset = || {
        fs::write(book.root.join("Books/Dune.md"), plain).unwrap();
        vault.end_edit_sessions();
    };
    let at = |text: &str, start: usize, end: usize| text[start..end].to_owned();

    reset();
    let added = vault
        .add_task("Lend it", Some("Books/Dune.md"), None, true, None)
        .unwrap();
    let text = book.text("Books/Dune.md");
    is_now(&value(&text, "updated"));
    assert!(at(&text, added.start_byte, added.end_byte).contains("- [ ] Lend it"));

    reset();
    let done = vault
        .complete_task(
            "Books/Dune.md",
            Some(5),
            None,
            pkm_vault_fs::TaskAction::Done,
            None,
        )
        .unwrap();
    let text = book.text("Books/Dune.md");
    is_now(&value(&text, "updated"));
    assert_eq!(at(&text, done.start_byte, done.end_byte), done.replacement);
    assert_eq!(text.lines().nth(done.line - 1).unwrap(), done.replacement);

    reset();
    let made = vault
        .convert_task("c1", "Books/Dune.md", None, Some(4), None, Some(NOW))
        .unwrap();
    let text = book.text("Books/Dune.md");
    is_now(&value(&text, "updated"));
    let link = at(&text, made.start_byte, made.end_byte);
    assert!(link.contains("[[") && link.ends_with("]]"), "{link:?}");
    assert_eq!(
        text.replace(&link, "- [ ] Return it #task")
            .replace(&format!("updated: {}\n", value(&text, "updated")), ""),
        plain
    );

    reset();
    fs::write(
        book.root.join("Templates/Part.md"),
        "Before {{cursor}}after\n",
    )
    .unwrap();
    let note = vault.read_note("Books/Dune.md").unwrap();
    let put = vault
        .insert_template(pkm_vault_fs::TemplateInsert {
            path: "Books/Dune.md",
            template_path: "Templates/Part.md",
            expected_revision: note.revision(),
            at_byte: plain.len(),
            replace_len: 0,
            now: NOW,
            reason: None,
        })
        .unwrap();
    let text = book.text("Books/Dune.md");
    is_now(&value(&text, "updated"));
    assert!(text[put.cursor_byte..].starts_with("after"));
}

const DAY_PAGE: &str = "---\r\ntype: Daily\r\n# mine\r\n---\r\n# Thursday\r\n\r\nNothing.\r\n";

fn with_days() -> Notebook {
    let book = notebook();
    fs::create_dir_all(book.root.join("Daily")).unwrap();
    fs::write(
        book.root.join("Templates/Daily.md"),
        pkm_objects::generated_template(pkm_objects::object_notebook_types().get("Daily").unwrap()),
    )
    .unwrap();
    fs::write(book.root.join("Daily/2026-03-05.md"), DAY_PAGE).unwrap();
    fs::write(book.root.join("Daily/2026-03-06.md"), DAY_PAGE).unwrap();
    book
}

/// An old page has neither its day nor its dates: they come with an edit of
/// that page, and no other page is written to.
#[test]
fn an_edited_daily_note_gets_its_day_and_both_dates() {
    let book = with_days();
    let source = book.insert("Daily/2026-03-05.md", "Nothing.", " Much.");
    assert_eq!(value(&source, "date"), "2026-03-05");
    assert_eq!(value(&source, "created"), "2026-03-05");
    is_now(&value(&source, "updated"));
    assert!(source.contains("# mine\r\n"), "{source}");
    assert!(source.ends_with("---\r\n# Thursday\r\n\r\nNothing. Much.\r\n"));
    assert_eq!(book.text("Daily/2026-03-06.md"), DAY_PAGE);
}

/// What the note says itself stays, also when it names another day.
#[test]
fn an_edited_daily_note_keeps_the_day_it_has() {
    let book = with_days();
    let own = DAY_PAGE.replace("# mine", "date: 2020-01-01\r\ncreated: 2020-02-02");
    fs::write(book.root.join("Daily/2026-03-05.md"), &own).unwrap();
    let source = book.insert("Daily/2026-03-05.md", "Nothing.", " Much.");
    assert_eq!(value(&source, "date"), "2020-01-01");
    assert_eq!(value(&source, "created"), "2020-02-02");
}

/// `updated` is a moment and `created` may be a day; neither is a value of
/// the wrong kind, and the registry calls them dates.
#[test]
fn the_apps_own_dates_are_no_type_conflict() {
    let book = with_days();
    book.insert("Daily/2026-03-05.md", "Nothing.", " Much.");
    let registry = |kind: &str| {
        fs::create_dir_all(book.root.join(".obsidian")).unwrap();
        fs::write(
            book.root.join(".obsidian/types.json"),
            format!("{{\"types\":{{\"created\":\"{kind}\",\"updated\":\"{kind}\"}}}}"),
        )
        .unwrap();
    };
    for kind in ["date", "datetime"] {
        registry(kind);
        for key in ["created", "updated"] {
            assert_eq!(
                book.vault.property_type_mismatches(key, kind),
                Vec::<String>::new()
            );
        }
        assert_eq!(book.vault.property_type_conflicts(), Vec::<String>::new());
    }
}
