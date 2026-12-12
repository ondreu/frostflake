//! Vault config writes: only `.frostflake/` files, byte exact and revision checked.

use std::fs;

use pkm_core::Revision;
use pkm_vault_fs::{Vault, VaultError};

const PATH: &str = ".frostflake/sync.json";

#[test]
fn config_write_refuses_paths_outside_frostflake() -> Result<(), Box<dyn std::error::Error>> {
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    let bad = [
        "",
        "sync.json",
        ".frostflake",
        ".frostflake/",
        ".frostflake/../note.md",
        ".frostflake/./sync.json",
        ".frostflake//sync.json",
        ".frostflake/sync.json/..",
        ".frostflakex/sync.json",
        ".frostflake\\sync.json",
        "/tmp/sync.json",
    ];
    for path in bad {
        let error = vault
            .write_config(path, None, "{}")
            .expect_err("a path outside .frostflake/ must be refused");
        assert!(
            matches!(error, VaultError::InvalidConfigPath),
            "{path}: {error}"
        );
        assert_eq!(error.code(), "invalid_config_path", "{path}");
    }
    assert_eq!(
        fs::read_dir(fixture.path())?.count(),
        0,
        "no file was created"
    );
    Ok(())
}

#[test]
fn config_write_is_byte_exact_and_revision_checked() -> Result<(), Box<dyn std::error::Error>> {
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    assert_eq!(
        vault.config_revision(PATH)?,
        None,
        "a missing config has no revision"
    );

    let first = "{\n  \"sync_trash\": false,\n  \"note\": \"café\"\n}\n";
    vault
        .write_config(PATH, None, first)
        .expect("first config write");
    assert_eq!(
        fs::read(fixture.path().join(PATH)).expect("first config file"),
        first.as_bytes(),
        "bytes are kept exactly"
    );

    let revision = vault
        .config_revision(PATH)
        .expect("revision of first config")
        .expect("the config now exists");
    assert_eq!(revision, Revision::of(first.as_bytes()));

    let second = "{\n  \"sync_trash\": true\n}\n";
    let stale = vault.write_config(PATH, Some(Revision::of(b"{}")), second);
    assert_eq!(stale.err().map(|error| error.code()), Some("conflict"));
    assert_eq!(
        fs::read(fixture.path().join(PATH))?,
        first.as_bytes(),
        "a stale write changes nothing"
    );

    vault.write_config(PATH, Some(revision), second)?;
    assert_eq!(fs::read(fixture.path().join(PATH))?, second.as_bytes());
    assert!(
        fs::read_dir(fixture.path().join(".frostflake"))?
            .filter_map(Result::ok)
            .all(|entry| entry.file_name() == "sync.json"),
        "no staged file is left behind"
    );
    Ok(())
}

#[test]
fn config_read_returns_the_written_bytes_and_refuses_other_paths()
-> Result<(), Box<dyn std::error::Error>> {
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    assert_eq!(
        vault.read_config(PATH)?,
        None,
        "a missing config reads as none"
    );
    let text = "{\n  \"sync_trash\": false\n}\n";
    vault.write_config(PATH, None, text)?;
    assert_eq!(vault.read_config(PATH)?.as_deref(), Some(text));
    fs::write(fixture.path().join("note.md"), "x")?;
    assert!(matches!(
        vault.read_config("note.md"),
        Err(VaultError::InvalidConfigPath)
    ));
    fs::write(fixture.path().join(PATH), [0xff, 0xfe])?;
    assert!(matches!(vault.read_config(PATH), Err(VaultError::NotText)));
    Ok(())
}
