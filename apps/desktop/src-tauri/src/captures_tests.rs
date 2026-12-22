use super::*;
use crate::vaults::VaultKind;

const PHOTO: &[u8] = b"\xff\xd8 a photo \xff\xd9";

struct Phone {
    dir: tempfile::TempDir,
}

impl Phone {
    fn new() -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
        }
    }
    fn data(&self) -> &Path {
        self.dir.path()
    }
    fn vault(&self, name: &str) -> PathBuf {
        let path = self.data().join("vaults").join(name);
        fs::create_dir_all(&path).unwrap();
        Registry::new(self.data().to_path_buf())
            .remember(&path, name, VaultKind::App)
            .unwrap();
        path
    }
    /// What the capture screen leaves on disk; `n` makes the entry's name.
    fn entry(&self, n: u8, text: &str, ready: bool) -> PathBuf {
        let path = root(self.data()).join(format!("{n:032x}"));
        fs::create_dir_all(path.join(FILES)).unwrap();
        let created = format!("2026-12-22T14:05:{n:02}.120+01:00[Europe/Prague]");
        let json = serde_json::json!({ "text": text, "created": created, "ready": ready });
        fs::write(path.join(ENTRY), json.to_string()).unwrap();
        path
    }
    fn collect(&self) -> Collected {
        collect(self.data(), self.data())
    }
    fn queue_is_empty(&self) -> bool {
        fs::read_dir(root(self.data())).unwrap().next().is_none()
    }
}

/// As if the file had last been written this long ago.
fn age(file: &Path, seconds: u64) {
    let then = std::time::SystemTime::now() - std::time::Duration::from_secs(seconds);
    fs::File::options()
        .write(true)
        .open(file)
        .unwrap()
        .set_modified(then)
        .unwrap();
}

/// A pass that found one entry in use and nothing else.
fn on_screen() -> Collected {
    Collected {
        on_screen: 1,
        ..Collected::default()
    }
}

/// Every file under `folder` except Frostflake's own, as `path` to bytes.
fn tree(folder: &Path) -> BTreeMap<String, Vec<u8>> {
    fn walk(root: &Path, at: &Path, found: &mut BTreeMap<String, Vec<u8>>) {
        for item in fs::read_dir(at).unwrap().flatten() {
            let path = item.path();
            if item.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            if path.is_dir() {
                walk(root, &path, found);
            } else {
                let name = path.strip_prefix(root).unwrap().display().to_string();
                found.insert(name, fs::read(&path).unwrap());
            }
        }
    }
    let mut found = BTreeMap::new();
    walk(folder, folder, &mut found);
    found
}

#[test]
fn a_finished_capture_becomes_an_inbox_note_and_leaves_the_queue() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    phone.entry(1, "Buy milk\r\nand bread", true);
    let result = phone.collect();
    assert_eq!(result.saved, ["Inbox/Buy milk.md"], "{result:?}");
    assert_eq!((result.waiting, result.problem), (0, None));
    let note = fs::read_to_string(vault.join("Inbox/Buy milk.md")).unwrap();
    assert!(note.contains("inbox: mobile"), "{note}");
    assert!(note.ends_with("\nBuy milk\r\nand bread\n"), "{note:?}");
    assert!(phone.queue_is_empty());
    assert_eq!(phone.collect(), Collected::default());
}

#[test]
fn a_capture_waits_on_the_phone_until_there_is_a_notebook() {
    let phone = Phone::new();
    let entry = phone.entry(1, "No notebook yet", true);
    let result = phone.collect();
    assert_eq!(result.waiting, 1);
    assert!(result.problem.unwrap().starts_with("no_vault"));
    assert!(entry.join(ENTRY).is_file());
    phone.vault("First");
    assert_eq!(phone.collect().saved, ["Inbox/No notebook yet.md"]);
}

#[test]
fn a_capture_on_screen_stays_until_its_process_dies() {
    let phone = Phone::new();
    phone.vault("Notes");
    let entry = phone.entry(77, "Half a thou", false);
    let id = key(&entry);
    set_live(&id, true);
    assert_eq!(phone.collect(), on_screen());
    assert!(entry.is_dir());
    // The app was killed: nothing is on screen any more.
    set_live(&id, false);
    assert_eq!(phone.collect().saved, ["Inbox/Half a thou.md"]);
}

#[test]
fn photos_and_shared_files_are_linked_in_order() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "", true);
    fs::write(
        entry.join(FILES).join("01 Photo 2026-12-22 14.05.jpg"),
        PHOTO,
    )
    .unwrap();
    fs::write(entry.join(FILES).join("02 plan.pdf"), b"%PDF").unwrap();
    let result = phone.collect();
    assert_eq!(
        result.saved,
        ["Inbox/Photo 2026-12-22 14.05.md"],
        "{result:?}"
    );
    let tree = tree(&vault);
    let note = String::from_utf8(tree["Inbox/Photo 2026-12-22 14.05.md"].clone()).unwrap();
    let photo = note.find("Photo 2026-12-22 14.05.jpg]]").expect(&note);
    assert!(photo < note.find("plan.pdf]]").unwrap(), "{note}");
    assert!(tree.values().any(|bytes| bytes == PHOTO));
    assert!(tree.values().any(|bytes| bytes == b"%PDF"));
}

/// The camera had written its photo when the phone killed the app.
#[test]
fn a_photo_whose_camera_never_reported_back_is_kept() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "Meter reading", false);
    fs::create_dir(entry.join(CAMERA)).unwrap();
    let photo = entry.join(CAMERA).join("01 Photo.jpg");
    fs::write(&photo, PHOTO).unwrap();
    // The camera may still be writing it.
    assert_eq!(phone.collect(), on_screen());
    age(&photo, 6);
    assert_eq!(phone.collect().saved, ["Inbox/Meter reading.md"]);
    let tree = tree(&vault);
    assert!(tree.values().any(|bytes| bytes == PHOTO));
    let note = String::from_utf8(tree["Inbox/Meter reading.md"].clone()).unwrap();
    assert!(note.contains("Photo.jpg]]"), "{note}");
}

/// Android may kill us while the camera is in front; the entry must still be
/// there when the photo arrives.
#[test]
fn an_entry_waits_while_the_camera_is_open() {
    let phone = Phone::new();
    phone.vault("Notes");
    let entry = phone.entry(1, "Look", false);
    fs::create_dir(entry.join(CAMERA)).unwrap();
    let photo = entry.join(CAMERA).join("01 Photo.jpg");
    fs::write(&photo, b"").unwrap();
    assert_eq!(phone.collect(), on_screen());
    assert!(photo.is_file());
    fs::write(&photo, PHOTO).unwrap();
    age(&photo, 6);
    assert_eq!(phone.collect().saved, ["Inbox/Look.md"]);
}

/// Somebody takes their time over a photo: words do not wait for it for long,
/// but an entry with nothing else in it is not cleared away under the camera.
#[test]
fn only_words_give_up_on_a_camera_after_ten_minutes() {
    let phone = Phone::new();
    phone.vault("Notes");
    for (n, text) in [(1, "Words"), (2, "")] {
        let camera = phone.entry(n, text, false).join(CAMERA);
        fs::create_dir(&camera).unwrap();
        fs::write(camera.join("01 Photo.jpg"), b"").unwrap();
        age(&camera.join("01 Photo.jpg"), 660);
    }
    let result = phone.collect();
    assert_eq!(result.saved, ["Inbox/Words.md"]);
    assert_eq!(result.on_screen, 1);
    let empty = root(phone.data()).join(format!("{:032x}", 2));
    age(&empty.join(CAMERA).join("01 Photo.jpg"), 25 * 60 * 60);
    assert!(phone.collect().saved.is_empty());
    assert!(phone.queue_is_empty());
}

#[test]
fn a_shared_file_cut_short_is_named_and_not_passed_off_as_whole() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "", false);
    fs::create_dir(entry.join(INCOMING)).unwrap();
    fs::write(entry.join(INCOMING).join("01 film.mp4"), b"half").unwrap();
    let saved = phone.collect().saved;
    let tree = tree(&vault);
    let note = String::from_utf8(tree[&saved[0]].clone()).unwrap();
    assert!(
        note.contains("film.mp4 was not received completely"),
        "{note}"
    );
    assert!(!tree.values().any(|bytes| bytes == b"half"));
}

/// Cut short after the note was written and before the entry was removed.
#[test]
fn a_repeated_save_does_not_write_the_note_or_its_photo_twice() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "Once only", true);
    fs::write(entry.join(FILES).join("01 Photo.jpg"), PHOTO).unwrap();
    let copy = phone.data().join("copy");
    let restore = |from: &Path, to: &Path| {
        fs::create_dir_all(to.join(FILES)).unwrap();
        for name in [ENTRY, STATE] {
            if from.join(name).is_file() {
                fs::copy(from.join(name), to.join(name)).unwrap();
            }
        }
        fs::copy(
            from.join(FILES).join("01 Photo.jpg"),
            to.join(FILES).join("01 Photo.jpg"),
        )
        .unwrap();
    };
    // The import was cut short after its bytes landed: state names the file only.
    let known = Registry::new(phone.data().to_path_buf()).list().remove(0);
    let state = State {
        vault: known.id,
        embeds: BTreeMap::new(),
        importing: Some("01 Photo.jpg".into()),
    };
    write_json(&entry.join(STATE), &state).unwrap();
    restore(&entry, &copy);
    let first = phone.collect();
    let after_first = tree(&vault);
    restore(&copy, &entry);
    let second = phone.collect();
    let after_second = tree(&vault);
    assert_eq!(
        after_second.keys().collect::<Vec<_>>(),
        after_first.keys().collect::<Vec<_>>()
    );
    assert_eq!(after_first, after_second);
    assert_eq!(first.saved, second.saved);
    assert!(phone.queue_is_empty());
}

#[test]
fn a_retry_goes_to_the_vault_of_the_first_attempt() {
    let phone = Phone::new();
    let first = phone.vault("First");
    let entry = phone.entry(1, "Stay here", true);
    let known = Registry::new(phone.data().to_path_buf()).list().remove(0);
    let state = State {
        vault: known.id,
        ..State::default()
    };
    write_json(&entry.join(STATE), &state).unwrap();
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let second = phone.vault("Second");
    phone.collect();
    assert!(first.join("Inbox/Stay here.md").is_file());
    assert!(!second.join("Inbox/Stay here.md").exists());
}

#[test]
fn no_wording_is_refused_and_long_text_is_kept_whole() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    phone.entry(1, "🎉🎉", true);
    let long = "word ".repeat(500);
    phone.entry(2, &long, true);
    phone.entry(3, "CON", true);
    phone.entry(4, "a/b: \"c\"?", true);
    phone.entry(5, "Same", true);
    phone.entry(6, "Same", true);
    let result = phone.collect();
    assert_eq!((result.saved.len(), result.waiting), (6, 0), "{result:?}");
    assert_eq!(result.saved[0], "Inbox/Capture 2026-12-22 14.05.md");
    assert_eq!(result.saved[4..], ["Inbox/Same.md", "Inbox/Same 2.md"]);
    let note = fs::read_to_string(vault.join(&result.saved[1])).unwrap();
    assert!(note.contains(long.trim_end()));
}

/// Unreadable is not empty: it is reported and stays, and holds up no other.
#[test]
fn a_damaged_entry_is_kept_and_does_not_block_the_rest() {
    let phone = Phone::new();
    phone.vault("Notes");
    let damaged = phone.entry(1, "x", true);
    fs::write(damaged.join(ENTRY), "{\"text\":\"precio").unwrap();
    phone.entry(2, "Fine", true);
    let result = phone.collect();
    assert_eq!(result.saved, ["Inbox/Fine.md"]);
    assert_eq!(result.waiting, 1);
    assert_eq!(
        fs::read_to_string(damaged.join(ENTRY)).unwrap(),
        "{\"text\":\"precio"
    );
}

#[test]
fn an_unreadable_clock_does_not_keep_a_capture_out() {
    let phone = Phone::new();
    phone.vault("Notes");
    let entry = phone.entry(1, "x", true);
    fs::write(
        entry.join(ENTRY),
        r#"{"text":"Late","created":"soon","ready":true}"#,
    )
    .unwrap();
    assert_eq!(phone.collect().saved, ["Inbox/Late.md"]);
}

#[test]
fn an_empty_entry_goes_without_a_note() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    phone.entry(1, " \n", false);
    assert_eq!(phone.collect(), Collected::default());
    assert!(phone.queue_is_empty());
    assert!(tree(&vault).is_empty());
}

/// A photo for an open note is in both places until the note is saved, and in
/// the Inbox if it never is.
#[test]
fn a_photo_for_a_note_ends_in_the_note_or_else_in_the_inbox() {
    let phone = Phone::new();
    let vault_dir = phone.vault("Notes");
    let known = Registry::new(phone.data().to_path_buf()).list().remove(0);
    let take = |n: u8| {
        let entry = phone.entry(n, "", false);
        fs::write(
            entry.join(FILES).join("01 Photo.jpg"),
            [PHOTO, &[n]].concat(),
        )
        .unwrap();
        let id = key(&entry);
        set_live(&id, true);
        let vault = Vault::open(vault_dir.clone()).unwrap();
        let embed = import_photo(&vault, &known.id, phone.data(), &id, None).unwrap();
        assert!(embed.starts_with("![["), "{embed}");
        (id, embed)
    };
    let (kept, _) = take(91);
    release_photo(phone.data(), &kept).unwrap();
    assert_eq!(phone.collect(), Collected::default());

    let (lost, embed) = take(92);
    assert_eq!(phone.collect(), on_screen());
    set_live(&lost, false);
    let saved = phone.collect().saved;
    let note = fs::read_to_string(vault_dir.join(&saved[0])).unwrap();
    assert!(note.contains(&embed), "{note}");
    let photos = tree(&vault_dir)
        .into_keys()
        .filter(|name| name.ends_with(".jpg"));
    assert_eq!(photos.count(), 2);
    assert!(
        import_photo(
            &Vault::open(vault_dir).unwrap(),
            "x",
            phone.data(),
            "../x",
            None
        )
        .is_err()
    );
}
