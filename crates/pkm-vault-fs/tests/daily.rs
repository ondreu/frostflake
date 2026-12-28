//! Daily notes: creation from a template through the batch write path,
//! carry-over of unfinished tasks, and listing, on a synthetic vault.

use std::error::Error;
use std::fs;

use pkm_daily::DailySettings;
use pkm_vault_fs::Vault;

type Result<T> = std::result::Result<T, Box<dyn Error>>;

/// A vault with a batch state directory outside it, as the desktop and MCP
/// run with writes enabled.
fn fixture() -> Result<(tempfile::TempDir, tempfile::TempDir, Vault)> {
    let root = tempfile::tempdir()?;
    let state = tempfile::tempdir()?;
    let vault = Vault::open_with_batch_state(root.path(), state.path())?;
    Ok((root, state, vault))
}

fn write(root: &tempfile::TempDir, path: &str, source: &str) -> Result<()> {
    let full = root.path().join(path);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(full, source)?;
    Ok(())
}

fn read(root: &tempfile::TempDir, path: &str) -> Result<Vec<u8>> {
    Ok(fs::read(root.path().join(path))?)
}

fn at(hour: u8) -> String {
    format!("2026-12-09T{hour:02}:15:00+01:00")
}

#[test]
fn creates_the_note_from_the_template_then_only_opens_it() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    write(
        &root,
        "Templates/Daily.md",
        "# {{title}}\n\nDate: {{date:dddd}}\nTime: {{time}}\n",
    )?;
    let settings = DailySettings {
        template: Some("Templates/Daily.md".into()),
        ..DailySettings::default()
    };
    let receipt = vault.daily_note("2026-12-09", &settings, Some(&at(8)), true)?;
    assert!(receipt.created);
    assert_eq!(receipt.path, "Daily/2026-12-09.md");
    assert_eq!(
        String::from_utf8(read(&root, &receipt.path)?)?,
        "---\ndate: 2026-12-09\n---\n# 2026-12-09\n\nDate: Wednesday\nTime: 08:15\n"
    );

    let before = read(&root, &receipt.path)?;
    let again = vault.daily_note("2026-12-09", &settings, Some(&at(9)), true)?;
    assert!(!again.created);
    assert_eq!(again.path, receipt.path);
    assert_eq!(read(&root, &again.path)?, before);
    Ok(())
}

#[test]
fn an_existing_note_is_opened_and_never_rewritten() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    write(&root, "Daily/2026-12-09.md", "Mine, not the template.\n")?;
    let settings = DailySettings {
        template: Some("Missing.md".into()),
        ..DailySettings::default()
    };
    let receipt = vault.daily_note("2026-12-09", &settings, Some(&at(8)), true)?;
    assert!(!receipt.created);
    assert_eq!(receipt.path, "Daily/2026-12-09.md");
    assert_eq!(
        String::from_utf8(read(&root, "Daily/2026-12-09.md")?)?,
        "Mine, not the template.\n"
    );
    Ok(())
}

#[test]
fn a_missing_template_folder_or_file_is_a_typed_error() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    let settings = DailySettings {
        template: Some("Templates/Daily.md".into()),
        ..DailySettings::default()
    };
    let error = vault
        .daily_note("2026-12-09", &settings, None, true)
        .unwrap_err();
    assert_eq!(error.code(), "template_folder_missing");
    assert!(!root.path().join("Daily/2026-12-09.md").exists());

    fs::create_dir(root.path().join("Templates"))?;
    let error = vault
        .daily_note("2026-12-09", &settings, None, true)
        .unwrap_err();
    assert_eq!(error.code(), "template_missing");
    assert!(!root.path().join("Daily/2026-12-09.md").exists());
    Ok(())
}

#[test]
fn a_read_only_vault_opens_but_never_creates() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    let error = vault
        .daily_note("2026-12-09", &DailySettings::default(), None, false)
        .unwrap_err();
    assert_eq!(error.code(), "read_only");
    assert!(!root.path().join("Daily/2026-12-09.md").exists());

    write(&root, "Daily/2026-12-09.md", "There already.\n")?;
    let receipt = vault.daily_note("2026-12-09", &DailySettings::default(), None, false)?;
    assert!(!receipt.created);
    assert_eq!(
        String::from_utf8(read(&root, "Daily/2026-12-09.md")?)?,
        "There already.\n"
    );
    Ok(())
}

#[test]
fn carry_over_copies_unfinished_tasks_and_keeps_the_earlier_note() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    let seventh = "---\ntags: [daily]\n---\n\n- [ ] Seventh task\n";
    let eighth = "\u{feff}---\r\ntags: [daily]\r\n---\r\n\r\n- [ ] Pump check\r\n- [x] Done\r\n- [/] Working\r\n";
    write(&root, "Daily/2026-12-07.md", seventh)?;
    write(&root, "Daily/2026-12-08.md", eighth)?;
    let settings = DailySettings {
        carry_over: true,
        ..DailySettings::default()
    };
    let receipt = vault.daily_note("2026-12-09", &settings, Some(&at(8)), true)?;
    assert!(receipt.created);
    assert_eq!(
        String::from_utf8(read(&root, &receipt.path)?)?,
        "---\ndate: 2026-12-09\n---\n## Carried over\n\n- [ ] Pump check\n- [/] Working\n- [ ] Seventh task\n"
    );
    assert_eq!(read(&root, "Daily/2026-12-08.md")?, eighth.as_bytes());
    assert_eq!(read(&root, "Daily/2026-12-07.md")?, seventh.as_bytes());
    Ok(())
}

#[test]
fn carry_over_writes_no_heading_when_nothing_is_open() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    write(
        &root,
        "Daily/2026-12-08.md",
        "Only prose.\n\n- [x] Finished\n- [-] Dropped\n",
    )?;
    let settings = DailySettings {
        carry_over: true,
        ..DailySettings::default()
    };
    let receipt = vault.daily_note("2026-12-09", &settings, Some(&at(8)), true)?;
    assert_eq!(
        String::from_utf8(read(&root, &receipt.path)?)?,
        "---\ndate: 2026-12-09\n---\n"
    );
    Ok(())
}

#[test]
fn lists_daily_notes_newest_first_and_skips_other_files() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    for path in [
        "Daily/2026-12-07.md",
        "Daily/2026-12-09.md",
        "Daily/2026-12-08.md",
        "Daily/notes.md",
        "Daily/2026-12-09-extra.md",
        "Daily/2026-13-01.md",
        "Other/2026-12-10.md",
    ] {
        write(&root, path, "# note\n")?;
    }
    let page = vault.list_daily_notes(&DailySettings::default(), None, 2)?;
    assert_eq!(page.paths(), ["Daily/2026-12-09.md", "Daily/2026-12-08.md"]);
    assert_eq!(
        page.notes
            .iter()
            .map(|note| note.date.as_str())
            .collect::<Vec<_>>(),
        ["2026-12-09", "2026-12-08"]
    );
    let next = page.next.expect("a second page");
    let page = vault.list_daily_notes(&DailySettings::default(), Some(&next), 2)?;
    assert_eq!(page.paths(), ["Daily/2026-12-07.md"]);
    assert_eq!(page.next, None);

    let error = vault
        .list_daily_notes(&DailySettings::default(), Some("nonsense"), 2)
        .unwrap_err();
    assert_eq!(error.code(), "invalid_cursor");
    Ok(())
}

#[test]
fn listing_a_missing_folder_is_empty() -> Result<()> {
    let (_root, _state, vault) = fixture()?;
    let page = vault.list_daily_notes(&DailySettings::default(), None, 100)?;
    assert!(page.notes.is_empty());
    assert_eq!(page.next, None);
    Ok(())
}

#[test]
fn creating_without_a_batch_state_is_refused_but_opening_works() -> Result<()> {
    let root = tempfile::tempdir()?;
    write(&root, "Daily/2026-12-09.md", "There.\n")?;
    let vault = Vault::open(root.path())?;
    let receipt = vault.daily_note("2026-12-09", &DailySettings::default(), None, true)?;
    assert!(!receipt.created);

    let error = vault
        .daily_note("2026-12-10", &DailySettings::default(), None, true)
        .unwrap_err();
    assert_eq!(error.code(), "batch_unavailable");
    assert!(!root.path().join("Daily/2026-12-10.md").exists());
    Ok(())
}

#[test]
fn settings_and_dates_are_validated_before_anything_is_read() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    let settings = DailySettings {
        folder: "../Outside".into(),
        ..DailySettings::default()
    };
    let error = vault
        .daily_note("2026-12-09", &settings, None, true)
        .unwrap_err();
    assert_eq!(error.code(), "invalid_settings");
    let error = vault.list_daily_notes(&settings, None, 10).unwrap_err();
    assert_eq!(error.code(), "invalid_settings");
    let error = vault
        .daily_note("2026-02-30", &DailySettings::default(), None, true)
        .unwrap_err();
    assert_eq!(error.code(), "invalid_date");
    assert!(!root.path().join("Daily").exists());
    Ok(())
}

#[test]
fn omitted_settings_use_defaults_explicit_settings_use_the_convention() -> Result<()> {
    // A detected convention is adopted only by passing it explicitly:
    // omitted settings are the defaults, so nothing is created under the
    // vault's convention before the user chooses it.
    let (root, _state, vault) = fixture()?;
    write(
        &root,
        ".obsidian/daily-notes.json",
        "{\"folder\":\"Journal\",\"format\":\"YYYY/MM/DD\",\"template\":\"Templates/Day.md\"}\n",
    )?;
    write(&root, "Templates/Day.md", "# Day {{date}}\n")?;
    let detected = vault
        .detect_conventions()
        .daily
        .expect("a detected convention");
    assert_eq!(detected.folder, "Journal");
    // Omitted settings: the defaults, never the detected convention.
    assert_eq!(vault.daily_settings(), DailySettings::default());
    // Explicit settings (the user's choice, e.g. "Use them") land there.
    let chosen = DailySettings {
        folder: detected.folder,
        format: detected.date_format,
        template: detected.template,
        carry_over: false,
    };
    let receipt = vault.daily_note("2026-12-09", &chosen, Some(&at(8)), true)?;
    assert_eq!(receipt.path, "Journal/2026/12/09.md");
    Ok(())
}

#[test]
fn capture_creates_the_mcp_bytes_and_never_overwrites() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    let first = vault.capture_note(
        Some("In"),
        "Pump check",
        "Photograph it.\n",
        "mobile",
        Some("2026-12-09T08:15:00+01:00"),
        &[],
    )?;
    assert_eq!(first.path, "In/202612090815.md");
    // The same minute again: a fresh user action takes the next free name.
    let second = vault.capture_note(
        Some("In"),
        "Pump check",
        "Photograph it.\n",
        "mobile",
        Some("2026-12-09T08:15:59+01:00"),
        &[],
    )?;
    assert_eq!(second.path, "In/202612090815 2.md");
    let bytes = String::from_utf8(read(&root, "In/202612090815.md")?)?;
    assert!(bytes.contains("inbox: mobile"), "{bytes}");
    assert!(
        bytes.contains("created: \"2026-12-09T08:15:00+01:00\""),
        "{bytes}"
    );
    // The first note is untouched by the second capture.
    assert!(String::from_utf8(read(&root, "In/202612090815.md")?)?.contains("Photograph it."));
    Ok(())
}

#[test]
fn omitted_settings_use_defaults_never_the_detected_convention() -> Result<()> {
    // A vault with a detected Diary convention and no explicit settings:
    // the fallback settings must be the defaults, so nothing is created
    // under the detected convention before the user is offered it.
    let (root, _state, vault) = fixture()?;
    write(
        &root,
        ".obsidian/daily-notes.json",
        "{\"folder\":\"Diary\",\"format\":\"DD.MM.YYYY\",\"template\":\"\"}\n",
    )?;
    let settings = vault.daily_settings();
    assert_eq!(settings, DailySettings::default());
    let receipt = vault.daily_note("2026-12-13", &settings, Some(&at(8)), true)?;
    assert_eq!(receipt.path, "Daily/2026-12-13.md");
    assert!(root.path().join("Daily/2026-12-13.md").exists());
    assert!(!root.path().join("Diary").exists());
    Ok(())
}

/// Without a type a day got none of the dates the app keeps for its objects.
#[test]
fn a_new_day_of_an_object_vault_is_a_daily_with_its_dates() -> Result<()> {
    let (root, _state, vault) = fixture()?;
    write(
        &root,
        ".frostflake/notebook.json",
        "{\"version\":1,\"kind\":\"objects\"}\n",
    )?;
    let types = pkm_objects::object_notebook_types();
    let daily = types.get("Daily").expect("ships with the app");
    write(
        &root,
        "Templates/Daily.md",
        &pkm_objects::generated_template(daily),
    )?;
    let receipt = vault.daily_note("2026-12-09", &DailySettings::default(), Some(&at(8)), true)?;
    let made = String::from_utf8(read(&root, &receipt.path)?)?;
    for line in ["\ntype: Daily\n", "\ncreated: ", "\nupdated: "] {
        assert!(made.contains(line), "{line:?} is missing in {made:?}");
    }
    Ok(())
}
