use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Barrier,
    thread,
};

use pkm_core::EditError;
use pkm_retrieval::metadata::TagMatch;
use pkm_vault_fs::{ListKind, Vault, VaultError};

const DAILY: &str = "\u{feff}---\r\ntags: [daily]\r\n---\r\n\r\nRésumé text.\r\n- [ ] Read [[Research]] [x-import:: preserve]\r\n";
const RESEARCH: &str = "# Research\nSupporting material %% comment %%.\n";
const CONFIG: &[u8] = b"{\"livePreview\":true}\n";

fn fixture() -> io::Result<tempfile::TempDir> {
    let fixture = tempfile::tempdir()?;
    fs::create_dir(fixture.path().join("Daily"))?;
    fs::write(fixture.path().join("Daily/Today.md"), DAILY)?;
    fs::write(fixture.path().join("Research.md"), RESEARCH)?;
    fs::create_dir(fixture.path().join(".obsidian"))?;
    fs::write(fixture.path().join(".obsidian/app.json"), CONFIG)?;
    Ok(fixture)
}

fn snapshot(root: &Path) -> io::Result<Vec<(PathBuf, Option<Vec<u8>>)>> {
    let mut files = Vec::new();
    for entry in root.read_dir()? {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            let folder = PathBuf::from(entry.file_name());
            files.push((folder.clone(), None));
            files.extend(
                snapshot(&entry.path())?
                    .into_iter()
                    .map(|(path, bytes)| (folder.join(path), bytes)),
            );
        } else {
            files.push((entry.file_name().into(), Some(fs::read(entry.path())?)));
        }
    }
    files.sort_unstable_by(|left, right| left.0.cmp(&right.0));
    Ok(files)
}

#[test]
fn opening_and_reading_preserve_the_entire_vault() -> Result<(), Box<dyn std::error::Error>> {
    let fixture = fixture()?;
    let before = snapshot(fixture.path())?;

    let vault = Vault::open(fixture.path())?;
    assert_eq!(vault.read_note("Daily/Today.md")?.source(), DAILY);
    assert_eq!(vault.read_note("Research.md")?.source(), RESEARCH);

    assert_eq!(snapshot(fixture.path())?, before);
    Ok(())
}

#[test]
fn saves_only_the_requested_range_and_detects_a_stale_editor()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = fixture()?;
    let mut expected = snapshot(fixture.path())?;
    let vault = Vault::open(fixture.path())?;
    let path = "Daily/Today.md";
    let original = vault.read_note(path)?;
    let old_text = "Résumé text";
    let start = original.source().find(old_text).unwrap();
    let updated = vault.edit_note(
        path,
        original.revision(),
        start..start + old_text.len(),
        "New text",
    )?;

    let after_edit = DAILY.replace(old_text, "New text");
    expected
        .iter_mut()
        .find(|(file, _)| file == Path::new(path))
        .unwrap()
        .1 = Some(after_edit.into_bytes());
    assert_eq!(snapshot(fixture.path())?, expected);
    assert_eq!(vault.read_note(path)?, updated);

    assert!(matches!(
        vault.edit_note(path, original.revision(), start..start, "Stale draft"),
        Err(VaultError::Edit(EditError::StaleRevision { actual })) if actual == updated.revision()
    ));
    assert_eq!(snapshot(fixture.path())?, expected);
    Ok(())
}

#[test]
fn concurrent_application_saves_from_one_revision_accept_one_edit()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = fixture()?;
    let first = Vault::open(fixture.path())?;
    let second = Vault::open(fixture.path())?;
    let revision = first.read_note("Research.md")?.revision();
    let ready = Barrier::new(2);
    let submit = |vault: &Vault, replacement| {
        ready.wait();
        vault.edit_note("Research.md", revision, 0..0, replacement)
    };

    let (a, b) = thread::scope(|scope| {
        let a = scope.spawn(|| submit(&first, "First edit\n"));
        let b = scope.spawn(|| submit(&second, "Second edit\n"));
        (a.join().unwrap(), b.join().unwrap())
    });

    let (saved, actual) = match (a, b) {
        (Ok(note), Err(VaultError::Edit(EditError::StaleRevision { actual })))
        | (Err(VaultError::Edit(EditError::StaleRevision { actual })), Ok(note)) => (note, actual),
        outcomes => panic!("expected one success and one stale edit, got {outcomes:?}"),
    };
    assert_eq!(saved.revision(), actual);
    assert_eq!(first.read_note("Research.md")?, saved);
    Ok(())
}

#[test]
fn rejects_paths_outside_the_vault_and_non_markdown_files() -> Result<(), Box<dyn std::error::Error>>
{
    let fixture = fixture()?;
    let vault = Vault::open(fixture.path())?;

    assert!(matches!(
        vault.read_note("../outside.md"),
        Err(VaultError::InvalidNotePath)
    ));
    assert!(matches!(
        vault.read_note(fixture.path().join("Research.md")),
        Err(VaultError::InvalidNotePath)
    ));
    assert!(matches!(
        vault.read_note(".obsidian/app.json"),
        Err(VaultError::InvalidNotePath)
    ));
    Ok(())
}

#[cfg(unix)]
#[test]
fn refuses_symbolic_links_to_files_and_directories() -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::symlink;

    let fixture = fixture()?;
    let outside = tempfile::tempdir()?;
    fs::write(outside.path().join("note.md"), "Access stays in the vault.")?;
    symlink(
        outside.path().join("note.md"),
        fixture.path().join("link.md"),
    )?;
    symlink(outside.path(), fixture.path().join("linked"))?;
    let vault = Vault::open(fixture.path())?;
    let revision = vault.read_note("Research.md")?.revision();

    assert!(vault.read_note("link.md").is_err());
    assert!(vault.read_note("linked/note.md").is_err());
    assert!(
        vault
            .edit_note("link.md", revision, 0..0, "Blocked.")
            .is_err()
    );
    assert!(
        vault
            .edit_note("linked/note.md", revision, 0..0, "Blocked.")
            .is_err()
    );
    assert_eq!(
        fs::read_to_string(outside.path().join("note.md"))?,
        "Access stays in the vault."
    );
    Ok(())
}

#[cfg(unix)]
#[test]
fn replacement_preserves_note_permissions() -> Result<(), Box<dyn std::error::Error>> {
    use std::os::unix::fs::PermissionsExt;

    let fixture = fixture()?;
    let path = fixture.path().join("Research.md");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o640))?;
    let vault = Vault::open(fixture.path())?;
    let revision = vault.read_note("Research.md")?.revision();

    vault.edit_note("Research.md", revision, 0..0, "Edit\n")?;

    assert_eq!(fs::metadata(path)?.permissions().mode() & 0o777, 0o640);
    Ok(())
}

#[test]
fn search_tag_filter_applies_before_ranking_and_pagination() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(
        root.path().join("a.md"),
        "---\ntags: [lab]\n---\nThe pump is noisy.\nThe pump was fixed.\n",
    )
    .unwrap();
    std::fs::write(
        root.path().join("b.md"),
        "The pump is noisy here too. #Lab #ops\n",
    )
    .unwrap();
    std::fs::write(
        root.path().join("c.md"),
        "The pump is noisy without tags.\n",
    )
    .unwrap();
    let vault = pkm_vault_fs::Vault::open(root.path()).unwrap();
    let all = vault
        .search_filtered("pump", None, &[], TagMatch::Descendants, None, 20)
        .unwrap();
    assert_eq!(all.hits.len(), 4);
    let lab = vault
        .search_filtered("pump", None, &["#LAB"], TagMatch::Descendants, None, 1)
        .unwrap();
    assert_eq!(lab.hits.len(), 1);
    let next = vault
        .search_filtered(
            "pump",
            None,
            &["lab"],
            TagMatch::Descendants,
            lab.next_cursor.as_deref(),
            20,
        )
        .unwrap();
    let mut paths: Vec<_> = lab
        .hits
        .iter()
        .chain(&next.hits)
        .map(|hit| hit.citation.path.clone())
        .collect();
    paths.sort();
    assert_eq!(paths, ["a.md", "a.md", "b.md"]);
    let both = vault
        .search_filtered(
            "pump",
            None,
            &["lab", "ops"],
            TagMatch::Descendants,
            None,
            20,
        )
        .unwrap();
    assert_eq!(both.hits.len(), 1);
    assert_eq!(both.hits[0].citation.path, "b.md");
    // A cursor from another tag filter is refused.
    assert!(
        vault
            .search_filtered(
                "pump",
                None,
                &["ops"],
                TagMatch::Descendants,
                lab.next_cursor.as_deref(),
                20
            )
            .is_err()
    );
}

/// Tag fixture: every note holds the word `zeta`, so each one is a search
/// candidate.
fn nested_tag_vault() -> tempfile::TempDir {
    let root = tempfile::tempdir().unwrap();
    let notes = [
        ("parent.md", "zeta parent\n#project\n"),
        ("design.md", "zeta design\n#project/alpha/design\n"),
        ("beta.md", "---\ntags: [Project/Beta]\n---\nzeta beta\n"),
        ("projects.md", "zeta projects\n#projects\n"),
        ("pro.md", "zeta pro\n#pro\n"),
        // NFD: `e` followed by a combining acute accent.
        ("cafe.md", "---\ntags: [\"cafe\u{301}\"]\n---\nzeta cafe\n"),
    ];
    for (name, text) in notes {
        fs::write(root.path().join(name), text).unwrap();
    }
    root
}

/// Sorted note names listed under `tags`.
fn listed_names(vault: &Vault, tags: &[&str], tag_match: TagMatch) -> Vec<String> {
    let page = vault
        .list_notes_tagged("", ListKind::Notes, tags, tag_match, None, 50)
        .unwrap();
    let value = serde_json::to_value(&page).unwrap();
    let mut names: Vec<String> = value["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["name"].as_str().unwrap().to_owned())
        .collect();
    names.sort();
    names
}

/// Sorted note stems ranked under `tags`.
fn searched_names(vault: &Vault, tags: &[&str], tag_match: TagMatch) -> Vec<String> {
    let page = vault
        .search_filtered("zeta", None, tags, tag_match, None, 20)
        .unwrap();
    let mut names: Vec<String> = page
        .hits
        .iter()
        .map(|hit| hit.citation.path.trim_end_matches(".md").to_owned())
        .collect();
    names.sort();
    names
}

#[test]
fn tag_filters_match_descendants_by_default_and_exact_on_request() {
    let root = nested_tag_vault();
    let vault = Vault::open(root.path()).unwrap();
    let descendants = TagMatch::Descendants;
    let exact = TagMatch::Exact;

    // A parent filter matches itself and its descendants, never a name prefix.
    assert_eq!(
        listed_names(&vault, &["project"], descendants),
        ["beta.md", "design.md", "parent.md"]
    );
    assert_eq!(
        searched_names(&vault, &["project"], descendants),
        ["beta", "design", "parent"]
    );
    // Exact matches the name only.
    assert_eq!(listed_names(&vault, &["project"], exact), ["parent.md"]);
    assert_eq!(searched_names(&vault, &["project"], exact), ["parent"]);
    // A child filter never matches the parent note.
    assert_eq!(
        listed_names(&vault, &["project/alpha"], descendants),
        ["design.md"]
    );
    assert_eq!(
        searched_names(&vault, &["project/alpha"], descendants),
        ["design"]
    );
    assert_eq!(
        listed_names(&vault, &["project/alpha/design"], descendants),
        ["design.md"]
    );
    assert_eq!(
        searched_names(&vault, &["project/alpha/design"], descendants),
        ["design"]
    );
    // Filters are normalized: case and a leading `#`.
    assert_eq!(
        listed_names(&vault, &["#PROJECT/ALPHA"], descendants),
        ["design.md"]
    );
    assert_eq!(
        searched_names(&vault, &["#PROJECT/ALPHA"], descendants),
        ["design"]
    );
    // An NFC filter finds the NFD tag.
    assert_eq!(listed_names(&vault, &["café"], descendants), ["cafe.md"]);
    assert_eq!(searched_names(&vault, &["café"], descendants), ["cafe"]);
}

#[test]
fn search_cursor_expires_when_tag_match_changes() {
    let root = nested_tag_vault();
    let vault = Vault::open(root.path()).unwrap();
    let first = vault
        .search_filtered("zeta", None, &["project"], TagMatch::Descendants, None, 1)
        .unwrap();
    let cursor = first.next_cursor.expect("a second page");
    assert!(matches!(
        vault.search_filtered(
            "zeta",
            None,
            &["project"],
            TagMatch::Exact,
            Some(&cursor),
            1
        ),
        Err(VaultError::CursorExpired)
    ));
}

#[test]
fn search_criteria_filter_type_property_dates_folder_and_mode() {
    use pkm_vault_fs::{PropertyFilter, SearchCriteria, SearchMode};
    let root = tempfile::tempdir().unwrap();
    let notes = [
        (
            "Projects/Alpha.md",
            "---\ntype: Project\nstatus: active\nupdated: 2026-01-15\ncreated: 2025-12-01\ntags: [lab]\n---\n# Alpha\npump alpha #ops\n",
        ),
        (
            "Projects/Beta.md",
            "---\ntype: Note\nstatus: archived\nupdated: 2026-06-01\ncreated: 2026-01-01\n---\n# Beta\npump beta\n",
        ),
        ("Pro/Clash.md", "pump clash without frontmatter\n"),
        (
            "Projects/Gamma.md",
            "---\ntype: Project\nstatus: active\nupdated: 2024-05-05\n---\npump gamma #lab #ops\n",
        ),
    ];
    for (path, text) in notes {
        let full = root.path().join(path);
        std::fs::create_dir_all(full.parent().unwrap()).unwrap();
        std::fs::write(full, text).unwrap();
    }
    let vault = pkm_vault_fs::Vault::open(root.path()).unwrap();
    let paths = |c: &SearchCriteria| -> Vec<String> {
        let mut v: Vec<String> = vault
            .search_criteria("pump", c, None, 20)
            .unwrap()
            .hits
            .iter()
            .map(|h| h.citation.path.clone())
            .collect();
        v.sort();
        v.dedup();
        v
    };
    assert_eq!(
        paths(&SearchCriteria::default()),
        [
            "Pro/Clash.md",
            "Projects/Alpha.md",
            "Projects/Beta.md",
            "Projects/Gamma.md"
        ]
    );
    let c = SearchCriteria {
        folder: Some("Pro".into()),
        ..Default::default()
    };
    assert_eq!(paths(&c), ["Pro/Clash.md"], "Pro must not match Projects/");
    let c = SearchCriteria {
        note_type: Some("Project".into()),
        ..Default::default()
    };
    assert_eq!(paths(&c), ["Projects/Alpha.md", "Projects/Gamma.md"]);
    let c = SearchCriteria {
        properties: vec![PropertyFilter {
            key: "status".into(),
            value: "archived".into(),
        }],
        ..Default::default()
    };
    assert_eq!(paths(&c), ["Projects/Beta.md"]);
    let c = SearchCriteria {
        updated_from: Some("2026-01-01".into()),
        updated_to: Some("2026-01-31".into()),
        ..Default::default()
    };
    assert_eq!(paths(&c), ["Projects/Alpha.md"]);
    let c = SearchCriteria {
        created_from: Some("2026-01-01".into()),
        ..Default::default()
    };
    assert_eq!(paths(&c), ["Projects/Beta.md"]);
    let c = SearchCriteria {
        tags: vec!["lab".into()],
        mode: SearchMode::Hybrid,
        ..Default::default()
    };
    assert_eq!(paths(&c), ["Projects/Alpha.md", "Projects/Gamma.md"]);
    let bad = SearchCriteria {
        updated_from: Some("2026-02-01".into()),
        updated_to: Some("2026-01-01".into()),
        ..Default::default()
    };
    assert!(matches!(
        vault.search_criteria("pump", &bad, None, 20),
        Err(pkm_vault_fs::VaultError::InvalidSearchCriteria)
    ));
    let bad2 = SearchCriteria {
        created_from: Some("nope".into()),
        ..Default::default()
    };
    assert!(matches!(
        vault.search_criteria("pump", &bad2, None, 20),
        Err(pkm_vault_fs::VaultError::InvalidSearchCriteria)
    ));
}
