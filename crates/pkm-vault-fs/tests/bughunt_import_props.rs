//! Bughunt 2026-12-11 (B, integration): `Vault::import_attachment` on a
//! synthetic vault. Import never overwrites (case-insensitive collisions
//! included), refuses reserved/trailing names, follows no symlinks out
//! of the vault, and a collision suffix on a name at the portable length
//! limit must stay writable.

use std::fs;

use pkm_vault_fs::Vault;

struct Fixture {
    root: tempfile::TempDir,
    state: tempfile::TempDir,
}

fn fixture(app_json: Option<&str>) -> Fixture {
    let root = tempfile::tempdir().unwrap();
    if let Some(app) = app_json {
        fs::create_dir_all(root.path().join(".obsidian")).unwrap();
        fs::write(root.path().join(".obsidian/app.json"), app).unwrap();
    }
    let state = tempfile::tempdir().unwrap();
    fs::create_dir(state.path().join("batch")).unwrap();
    Fixture { root, state }
}

fn open(f: &Fixture) -> Vault {
    Vault::open_with_batch_state(f.root.path(), f.state.path().join("batch")).unwrap()
}

#[test]
fn import_never_overwrites_across_case() {
    let f = fixture(None);
    let vault = open(&f);
    let a = vault
        .import_attachment(b"one", "Pixel.png", None, None)
        .unwrap();
    let b = vault
        .import_attachment(b"two", "pixel.PNG", None, None)
        .unwrap();
    assert_eq!(a.path, "Attachments/Pixel.png");
    assert_eq!(b.path, "Attachments/pixel 1.PNG");
    assert_eq!(fs::read(f.root.path().join(&a.path)).unwrap(), b"one");
    assert_eq!(fs::read(f.root.path().join(&b.path)).unwrap(), b"two");
}

#[test]
fn import_refuses_reserved_and_trailing_names() {
    let f = fixture(None);
    let vault = open(&f);
    for name in ["CON", "con.png", "NUL.txt", "name.", "name ", "a:b.png"] {
        let err = vault.import_attachment(b"x", name, None, None).unwrap_err();
        assert_eq!(err.code(), "invalid_attachment_name", "{name:?}");
    }
    assert!(!f.root.path().join("Attachments/CON").exists());
}

#[test]
fn import_with_malformed_or_missing_app_json_uses_default_folder() {
    let f = fixture(Some("this is not json{{{"));
    let vault = open(&f);
    let got = vault.import_attachment(b"x", "m.png", None, None).unwrap();
    assert_eq!(got.path, "Attachments/m.png");

    let f = fixture(None); // no .obsidian at all
    let vault = open(&f);
    let got = vault.import_attachment(b"x", "m.png", None, None).unwrap();
    assert_eq!(got.path, "Attachments/m.png");
}

#[test]
fn import_into_symlink_folder_is_refused_and_writes_nothing_outside() {
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = tempfile::tempdir().unwrap();
        let f = fixture(Some("{\"attachmentFolderPath\": \"Linked\"}"));
        symlink(outside.path(), f.root.path().join("Linked")).unwrap();
        let vault = open(&f);
        assert!(vault.import_attachment(b"x", "s.png", None, None).is_err());
        assert!(!outside.path().join("s.png").exists());
    }
}

#[test]
fn import_very_long_name_at_limit_then_collision_stays_valid() {
    // 251-char stem + ".png" = 255 units (at the limit, accepted). A
    // collision adds " 1" before the extension: the planned name must
    // still be a writable, portable name (<= 255 units) — or the import
    // must refuse cleanly instead of failing at the filesystem.
    let stem: String = "a".repeat(251);
    let name = format!("{stem}.png");
    assert_eq!(name.encode_utf16().count(), 255);
    let f = fixture(None);
    let vault = open(&f);
    // Pre-create the taken name directly on disk.
    fs::create_dir_all(f.root.path().join("Attachments")).unwrap();
    fs::write(f.root.path().join("Attachments").join(&name), b"taken").unwrap();
    match vault.import_attachment(b"new", &name, None, None) {
        Ok(receipt) => {
            let file_name = receipt.path.rsplit('/').next().unwrap();
            assert!(
                file_name.encode_utf16().count() <= 255,
                "planned name over portable limit: {} units",
                file_name.encode_utf16().count()
            );
            assert_eq!(fs::read(f.root.path().join(&receipt.path)).unwrap(), b"new");
            // Original untouched.
            assert_eq!(
                fs::read(f.root.path().join("Attachments").join(&name)).unwrap(),
                b"taken"
            );
        }
        Err(error) => {
            // A clean refusal is acceptable; a raw Io ENAMETOOLONG is not
            // a plan refusal, so report which one happened via code.
            panic!(
                "long-name collision import refused with code {:?}: {error:?}",
                error.code()
            );
        }
    }
}
