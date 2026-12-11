//! Bughunt 2026-12-11 (B): attachment import planning (pkm-core) and
//! `Vault::import_attachment` edge cases.
//!
//! Every Obsidian `attachmentFolderPath` form (`/`, `./`, `./sub`, named,
//! missing `.obsidian/app.json`, malformed JSON), name collisions
//! (`name 1.ext` sequence, case-insensitive and Unicode-normalization
//! collisions), traversal/separators/hidden/reserved Windows names
//! (CON, NUL, trailing dot/space), very long names, and unicode names.
//! Import never overwrites and never follows symlinks.

use std::fs;

use pkm_core::attachments::{
    AttachmentError, check_attachment_name, obsidian_attachment_folder, plan_attachment,
    unique_attachment_path,
};
use pkm_vault_fs::Vault;
use proptest::prelude::*;

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// A planned unique path never collides (by case/Unicode-folded key)
    /// with a taken name, and keeps the folder prefix.
    #[test]
    fn unique_path_never_collides(
        name in "[a-zA-Z0-9 _\\-]{1,20}(\\.[a-zA-Z0-9]{1,5})?",
        taken in prop::collection::vec("[a-zA-Z0-9 _\\-]{1,20}(\\.[a-zA-Z0-9]{1,5})?", 0..6),
        folder in prop::sample::select(vec!["", "Attachments", "A/B"]),
    ) {
        prop_assume!(check_attachment_name(&name).is_ok());
        let path = unique_attachment_path(folder, &name, &taken);
        let file_name = path.rsplit('/').next().unwrap_or(&path);
        let key = |s: &str| pkm_core::paths::path_key(s);
        for other in &taken {
            prop_assert_ne!(key(file_name), key(other), "collision with {:?}", other);
        }
        if folder.is_empty() {
            prop_assert_eq!(path.as_str(), file_name);
        } else {
            prop_assert!(path.starts_with(&format!("{folder}/")), "{path:?}");
        }
        // The planned name is a valid attachment name itself.
        prop_assert!(check_attachment_name(file_name).is_ok(), "planned name refused: {file_name:?}");
    }

    /// Any single-segment name that is not hidden, not reserved, has no
    /// separator/control/forbidden char, and fits the portable length is
    /// accepted only when it also passes the attachment check (the two
    /// must agree on the cases they share).
    #[test]
    fn portable_segment_verdict_matches_attachment_check(
        seg in ".*",
    ) {
        let attachment_ok = check_attachment_name(&seg).is_ok();
        let portable_ok = pkm_core::portable::check_segment(&seg).is_ok();
        // Attachment is stricter (also refuses hidden/leading-dot and
        // trim/trailing rules already in portable), so attachment-ok
        // implies portable-ok except for the leading-dot rule.
        if attachment_ok {
            prop_assert!(portable_ok, "attachment accepted but portable refused: {seg:?}");
        }
    }
}

#[test]
fn obsidian_folder_every_form() {
    let forms: &[(&str, Option<&str>)] = &[
        ("{\"attachmentFolderPath\": \"/\"}", Some("/")),
        ("{\"attachmentFolderPath\": \"./\"}", Some("./")),
        ("{\"attachmentFolderPath\": \"./sub\"}", Some("./sub")),
        ("{\"attachmentFolderPath\": \"./a/b/\"}", Some("./a/b")),
        ("{\"attachmentFolderPath\": \"Assets\"}", Some("Assets")),
        ("{\"attachmentFolderPath\": \"Assets/\"}", Some("Assets")),
        ("{\"attachmentFolderPath\": \"A/B C\"}", Some("A/B C")),
        ("{}", None),
        ("not json", None),
        ("{\"attachmentFolderPath\": 42}", None),
        ("{\"attachmentFolderPath\": \"\"}", None),
        ("{\"other\": \"x\"}", None),
    ];
    for (json, expected) in forms {
        assert_eq!(
            obsidian_attachment_folder(json).unwrap().as_deref(),
            *expected,
            "{json:?}"
        );
    }
    for bad in [
        "{\"attachmentFolderPath\": \"../x\"}",
        "{\"attachmentFolderPath\": \"./../x\"}",
        "{\"attachmentFolderPath\": \"./.hidden\"}",
        "{\"attachmentFolderPath\": \".hidden\"}",
        "{\"attachmentFolderPath\": \"a//b\"}",
        "{\"attachmentFolderPath\": \"CON\"}",
        "{\"attachmentFolderPath\": \"a\\\\b\"}",
    ] {
        assert_eq!(
            obsidian_attachment_folder(bad).unwrap_err(),
            AttachmentError::InvalidName,
            "{bad:?}"
        );
    }
}

#[test]
fn attachment_names_refused_and_accepted() {
    for name in [
        "../evil.png",
        "a/b.png",
        "a\\b.png",
        "",
        ".hidden.png",
        "..",
        ".",
        "CON",
        "con.png",
        "NUL.txt",
        "aux",
        "COM1.png",
        "lpt9",
        "name.",
        "name ",
        " name.png",
        "a:b.png",
        "a<b.png",
        "a>b.png",
        "a\"b.png",
        "a|b.png",
        "a?b.png",
        "a*b.png",
        "a\u{0}b.png",
        "a\u{1f}b.png",
    ] {
        assert_eq!(
            check_attachment_name(name).unwrap_err(),
            AttachmentError::InvalidName,
            "{name:?}"
        );
    }
    for name in [
        "my file (1).png",
        "café.png",
        "日本語.png",
        "CONSOLE.png",
        "com10.png",
        "a".repeat(255).as_str(),
        "name..png",
    ] {
        assert!(check_attachment_name(name).is_ok(), "{name:?}");
    }
    // One unit over the portable limit is refused.
    assert_eq!(
        check_attachment_name(&"a".repeat(256)).unwrap_err(),
        AttachmentError::InvalidName
    );
    // 128 emoji = 256 UTF-16 units: refused. 127 emoji + 'a' = 255: ok.
    assert!(check_attachment_name(&"😀".repeat(128)).is_err());
    assert!(check_attachment_name(&format!("{}a", "😀".repeat(127))).is_ok());
}

#[test]
fn unique_suffix_sequence_and_case_insensitive() {
    let taken = vec!["Pixel.PNG".to_owned()];
    assert_eq!(
        unique_attachment_path("A", "pixel.png", &taken),
        "A/pixel 1.png"
    );
    let taken = vec![
        "pixel.png".to_owned(),
        "pixel 1.png".to_owned(),
        "pixel 2.png".to_owned(),
    ];
    assert_eq!(
        unique_attachment_path("A", "pixel.png", &taken),
        "A/pixel 3.png"
    );
    // No extension.
    let taken = vec!["README".to_owned(), "README 1".to_owned()];
    assert_eq!(unique_attachment_path("", "README", &taken), "README 2");
    // Multi-dot name: suffix before the last extension.
    let taken = vec!["a.tar.gz".to_owned()];
    assert_eq!(unique_attachment_path("", "a.tar.gz", &taken), "a.tar 1.gz");
    // NFC vs NFD collision is detected (é as one char vs e + combining).
    let nfd = "cafe\u{301}.png".to_owned();
    let nfc = "caf\u{e9}.png".to_owned();
    assert_ne!(nfd, nfc);
    assert_eq!(unique_attachment_path("", &nfc, &[nfd]), "caf\u{e9} 1.png");
}

#[test]
fn plan_attachment_folder_forms() {
    let plan = |app: Option<&str>, note: Option<&str>| {
        plan_attachment("x.png", 3, 100, app, None, note, &[]).map(|p| p.path)
    };
    assert_eq!(
        plan(
            Some("{\"attachmentFolderPath\": \"/\"}"),
            Some("Research/N.md")
        )
        .unwrap(),
        "x.png"
    );
    assert_eq!(
        plan(
            Some("{\"attachmentFolderPath\": \"./\"}"),
            Some("Research/N.md")
        )
        .unwrap(),
        "Research/x.png"
    );
    assert_eq!(
        plan(Some("{\"attachmentFolderPath\": \"./\"}"), None).unwrap(),
        "x.png"
    );
    assert_eq!(
        plan(
            Some("{\"attachmentFolderPath\": \"./sub\"}"),
            Some("Research/N.md")
        )
        .unwrap(),
        "Research/sub/x.png"
    );
    assert_eq!(
        plan(Some("{\"attachmentFolderPath\": \"./sub\"}"), None).unwrap(),
        "sub/x.png"
    );
    assert_eq!(
        plan(
            Some("{\"attachmentFolderPath\": \"Assets\"}"),
            Some("Research/N.md")
        )
        .unwrap(),
        "Assets/x.png"
    );
    // Missing/malformed app.json: default folder.
    assert_eq!(plan(Some("not json"), None).unwrap(), "Attachments/x.png");
    assert_eq!(plan(None, None).unwrap(), "Attachments/x.png");
    // Explicit folder wins.
    assert_eq!(
        plan_attachment(
            "x.png",
            3,
            100,
            Some("{\"attachmentFolderPath\": \"Assets\"}"),
            Some("Exp"),
            None,
            &[]
        )
        .unwrap()
        .path,
        "Exp/x.png"
    );
}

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
