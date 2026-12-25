//! Skills, agents, memory, conversations and cards: only their own folders,
//! byte exact, revision checked, and removed through the trash.

use std::fs;

use pkm_core::{Revision, ai_files::CHATS_FOLDER};
use pkm_vault_fs::Vault;

const SKILL: &str = ".frostflake/skills/Make it shorter.md";
type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;

#[test]
fn nothing_outside_the_ai_folders_is_reachable() -> Result<()> {
    let fixture = tempfile::tempdir()?;
    fs::write(fixture.path().join("Note.md"), "mine")?;
    let vault = Vault::open(fixture.path())?;
    for path in [
        "Note.md",
        ".frostflake/sync.json",
        ".frostflake/skills/../sync.md",
    ] {
        assert_eq!(
            vault.read_ai_file(path).unwrap_err().code(),
            "invalid_config_path"
        );
        assert_eq!(
            vault.write_ai_file(path, "x", None).unwrap_err().code(),
            "invalid_config_path"
        );
        assert_eq!(
            vault
                .trash_ai_file(path, Some(Revision::of(b"mine")))
                .unwrap_err()
                .code(),
            "invalid_config_path"
        );
    }
    assert!(vault.list_ai_files(".frostflake").is_err());
    assert_eq!(fs::read_to_string(fixture.path().join("Note.md"))?, "mine");
    assert!(!fixture.path().join(".frostflake").exists());
    Ok(())
}

#[test]
fn a_skill_changed_elsewhere_is_not_overwritten() -> Result<()> {
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    assert!(vault.list_ai_files(".frostflake/skills")?.is_empty());
    let first = "---\r\ndescription: Žluť\r\n---\r\nShorter.";
    let revision = vault.write_ai_file(SKILL, first, None)?;
    assert_eq!(fs::read(fixture.path().join(SKILL))?, first.as_bytes());
    assert_eq!(vault.list_ai_files(".frostflake/skills")?, [SKILL]);
    // Another device (or an editor) changes the file.
    fs::write(fixture.path().join(SKILL), "theirs")?;
    assert_eq!(
        vault
            .write_ai_file(SKILL, "ours", Some(revision))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        vault.write_ai_file(SKILL, "ours", None).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        vault
            .trash_ai_file(SKILL, Some(revision))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(fs::read_to_string(fixture.path().join(SKILL))?, "theirs");
    Ok(())
}

/// What an agent remembers is the user's: another device's version is never
/// overwritten, and a deleted memory comes back from the Trash whole.
#[test]
fn an_agents_memory_is_guarded_and_restorable() -> Result<()> {
    const MEMORY: &str = ".frostflake/memory/frosty.md";
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    let first = vault.write_ai_file(MEMORY, "- Žije v Brně\n", None)?;
    assert_eq!(vault.list_ai_files(".frostflake/memory")?, [MEMORY]);
    let second = vault.write_ai_file(MEMORY, "- Žije v Praze\n", Some(first))?;
    assert_eq!(
        vault
            .write_ai_file(MEMORY, "stale", Some(first))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let trashed = vault.trash_ai_file(MEMORY, Some(second))?;
    assert!(vault.read_ai_file(MEMORY)?.is_none());
    assert_eq!(vault.restore_from_trash(&trashed)?.path, MEMORY);
    assert_eq!(vault.read_ai_file(MEMORY)?.unwrap().0, "- Žije v Praze\n");
    Ok(())
}

#[test]
fn a_removed_skill_can_be_restored() -> Result<()> {
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    let revision = vault.write_ai_file(SKILL, "text", None)?;
    let trashed = vault.trash_ai_file(SKILL, Some(revision))?;
    assert!(vault.read_ai_file(SKILL)?.is_none());
    assert_eq!(fs::read_to_string(fixture.path().join(&trashed))?, "text");
    let receipt = vault.restore_from_trash(&trashed)?;
    assert_eq!(receipt.path, SKILL);
    assert_eq!(vault.read_ai_file(SKILL)?.unwrap().0, "text");
    Ok(())
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_vault_is_not_followed() -> Result<()> {
    let outside = tempfile::tempdir()?;
    fs::write(outside.path().join("Secret.md"), "secret")?;
    let fixture = tempfile::tempdir()?;
    fs::create_dir_all(fixture.path().join(".frostflake"))?;
    std::os::unix::fs::symlink(outside.path(), fixture.path().join(".frostflake/skills"))?;
    let vault = Vault::open(fixture.path())?;
    assert!(vault.list_ai_files(".frostflake/skills").is_err());
    assert!(vault.write_ai_file(SKILL, "x", None).is_err());
    assert_eq!(fs::read_dir(outside.path())?.count(), 1);
    Ok(())
}

#[test]
fn damaged_events_are_skipped() -> Result<()> {
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    let good = r#"{"v":1,"at":1,"from":"user","agent":"claude","text":"hi"}"#;
    vault.write_ai_file(&format!("{CHATS_FOLDER}/one/1-a.json"), good, None)?;
    fs::write(fixture.path().join(CHATS_FOLDER).join("one/2-b.json"), "{")?;
    fs::write(
        fixture.path().join(CHATS_FOLDER).join("one/3-c.json"),
        [0xff, 0xfe],
    )?;
    let chats = vault.agent_chats()?;
    assert_eq!(chats.len(), 1);
    assert_eq!(chats[0].1.len(), 1);
    assert_eq!(chats[0].1[0].event.text, "hi");
    Ok(())
}

#[test]
fn one_broken_or_oversized_file_does_not_hide_the_others() -> Result<()> {
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    let good = r#"{"v":1,"at":1,"from":"user","agent":"claude","text":"hi"}"#;
    let paths = ["1-a", "2-b", "3-c", "4-d"].map(|id| format!("{CHATS_FOLDER}/one/{id}.json"));
    vault.write_ai_file(&paths[0], good, None)?;
    fs::write(fixture.path().join(&paths[1]), [0xff, 0xfe])?;
    fs::write(fixture.path().join(&paths[2]), vec![b' '; (1 << 20) + 1])?;
    let read = vault.read_ai_files(&paths)?;
    assert_eq!(read.len(), 4);
    assert_eq!(read[0].as_ref().unwrap().0, good);
    assert!(read[1..].iter().all(Option::is_none));
    assert_eq!(vault.agent_chats()?.len(), 1);
    // A path outside the folders is still refused, not skipped.
    assert!(vault.read_ai_files(&["Note.md".into()]).is_err());
    Ok(())
}

/// A memory that arrived damaged or too large can be cleared away without
/// having been read, and comes back from the Trash as it was.
#[test]
fn a_file_nobody_can_read_goes_to_the_trash_whole() -> Result<()> {
    const MEMORY: &str = ".frostflake/memory/frosty.md";
    let fixture = tempfile::tempdir()?;
    let vault = Vault::open(fixture.path())?;
    let revision = vault.write_ai_file(MEMORY, "- Readable\n", None)?;
    assert_eq!(
        vault.trash_ai_file(MEMORY, None).unwrap_err().code(),
        "conflict",
        "a text somebody could read is not removed unseen"
    );
    vault.trash_ai_file(MEMORY, Some(revision))?;
    assert!(vault.trash_ai_file(MEMORY, None).is_err(), "nothing there");
    for bytes in [vec![0xff, 0xfe, b'x'], vec![b'x'; (1 << 20) + 1]] {
        fs::write(fixture.path().join(MEMORY), &bytes)?;
        assert_eq!(vault.read_ai_files(&[MEMORY.into()])?, [None]);
        let trashed = vault.trash_ai_file(MEMORY, None)?;
        assert!(!fixture.path().join(MEMORY).exists());
        assert!(fs::read(fixture.path().join(&trashed))? == bytes);
    }
    Ok(())
}
