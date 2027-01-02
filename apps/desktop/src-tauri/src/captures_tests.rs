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
        let created = format!("2026-12-22T14:05:{:02}.120+01:00[Europe/Prague]", n % 60);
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
    assert_eq!(result.saved, ["Inbox/202612221405.md"], "{result:?}");
    assert_eq!((result.waiting, result.problem), (0, None));
    let note = fs::read_to_string(vault.join("Inbox/202612221405.md")).unwrap();
    assert!(note.contains("title: Buy milk\n"), "{note}");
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
    assert_eq!(phone.collect().saved, ["Inbox/202612221405.md"]);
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
    assert_eq!(phone.collect().saved, ["Inbox/202612221405.md"]);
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
    assert_eq!(result.saved, ["Inbox/202612221405.md"], "{result:?}");
    let tree = tree(&vault);
    let note = String::from_utf8(tree["Inbox/202612221405.md"].clone()).unwrap();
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
    assert_eq!(phone.collect().saved, ["Inbox/202612221405.md"]);
    let tree = tree(&vault);
    assert!(tree.values().any(|bytes| bytes == PHOTO));
    let note = String::from_utf8(tree["Inbox/202612221405.md"].clone()).unwrap();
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
    assert_eq!(phone.collect().saved, ["Inbox/202612221405.md"]);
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
    assert_eq!(result.saved, ["Inbox/202612221405.md"]);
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
        importing: Some("01 Photo.jpg".into()),
        ..State::default()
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
    assert!(first.join("Inbox/202612221405.md").is_file());
    assert!(!second.join("Inbox/202612221405.md").exists());
}

#[test]
fn no_wording_is_refused_and_long_text_is_kept_whole() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    phone.entry(1, "🎉🎉", true);
    let long = "word ".repeat(500);
    let title = "A  title somebody typed, longer than any file name can be, ".repeat(4);
    phone.entry(2, &long, true);
    phone.entry(3, "CON", true);
    phone.entry(4, "a/b: \"c\"?", true);
    phone.entry(7, &title, true);
    phone.entry(5, "Same", true);
    phone.entry(6, "Same", true);
    let result = phone.collect();
    assert_eq!((result.saved.len(), result.waiting), (7, 0), "{result:?}");
    // All in one minute: a file each, and the words stay in the note.
    let names: Vec<String> = (1..=7)
        .map(|n| match n {
            1 => "Inbox/202612221405.md".to_owned(),
            n => format!("Inbox/202612221405 {n}.md"),
        })
        .collect();
    assert_eq!(result.saved, names);
    let titled = |n: usize| {
        let path = &result.saved[n];
        let note = fs::read_to_string(vault.join(path)).unwrap();
        pkm_rules::NoteFacts::new(path, &note).text("title")
    };
    assert_eq!(titled(0), "Capture 2026-12-22 14.05");
    assert_eq!(titled(3), "a/b: \"c\"?");
    assert_eq!((titled(4), titled(5)), ("Same".into(), "Same".into()));
    assert_eq!(titled(6), title.trim_end());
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
    assert_eq!(result.saved, ["Inbox/202612221405.md"]);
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
    let saved = phone.collect().saved;
    assert_eq!(saved.len(), 1);
    assert!(pkm_inbox::has_capture_name(&saved[0]), "{saved:?}");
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

fn note(vault: &Path, path: &str) -> String {
    fs::read_to_string(vault.join(path)).unwrap()
}

/// A file no notebook takes, without filling the disk.
fn oversized(path: &Path) {
    fs::File::create(path)
        .unwrap()
        .set_len(MAX_FILE + 1)
        .unwrap();
}

#[test]
fn a_name_no_vault_can_hold_is_made_portable() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "Odd names", true);
    let names = [
        "CON.txt",
        "COM¹.txt",
        "a:b?.pdf",
        ".hidden",
        "ends. ",
        "nul",
    ];
    for (n, name) in names.iter().enumerate() {
        fs::write(entry.join(FILES).join(format!("0{n} {name}")), [n as u8]).unwrap();
    }
    let result = phone.collect();
    assert_eq!(
        (result.waiting, &result.refused),
        (0, &vec![]),
        "{result:?}"
    );
    let tree = tree(&vault);
    let note = note(&vault, &result.saved[0]);
    for (n, asked) in names.iter().enumerate() {
        let (path, _) = tree
            .iter()
            .find(|(_, bytes)| **bytes == [n as u8])
            .unwrap_or_else(|| panic!("{asked} is missing: {:?}", tree.keys()));
        let name = path.rsplit('/').next().unwrap();
        pkm_core::attachments::check_attachment_name(name).unwrap();
        assert!(note.contains(name), "{note}");
    }
    assert!(phone.queue_is_empty());
}

#[test]
fn a_refused_file_does_not_hold_up_the_capture_and_waits_for_the_user() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "Trip", true);
    fs::write(entry.join(FILES).join("01 Photo.jpg"), PHOTO).unwrap();
    fs::create_dir(entry.join(CAMERA)).unwrap();
    let big = entry.join(CAMERA).join("02 Big.jpg");
    oversized(&big);
    phone.entry(2, "After it", true);
    let result = phone.collect();
    assert_eq!(
        result.saved,
        ["Inbox/202612221405.md", "Inbox/202612221405 2.md"]
    );
    assert_eq!((result.waiting, &result.problem), (0, &None));
    let refused = result.refused[0].clone();
    assert_eq!(
        (refused.name.as_str(), refused.note.as_str()),
        ("Big.jpg", "Inbox/202612221405.md")
    );
    let text = note(&vault, "Inbox/202612221405.md");
    assert!(text.contains("![[") && text.contains("Photo.jpg"), "{text}");
    assert!(
        text.contains("Big.jpg is not in this notebook: it is over 2 GB."),
        "{text}"
    );
    assert!(big.is_file());

    // Nothing more happens by itself, and trying in vain writes no second note.
    let before = tree(&vault);
    let again = phone.collect();
    assert_eq!((again.saved.len(), &again.refused), (0, &result.refused));
    let vain = retry_refused(phone.data(), phone.data(), &refused.id, &refused.file);
    assert_eq!((vain.saved.len(), &vain.refused), (0, &result.refused));
    assert_eq!(tree(&vault), before);

    // Once it fits, it gets a note that leads back to the first one.
    fs::write(&big, b"smaller").unwrap();
    let taken = retry_refused(phone.data(), phone.data(), &refused.id, &refused.file);
    assert_eq!(
        (&taken.saved, taken.refused.len()),
        (&vec!["Inbox/202612221405 3.md".to_owned()], 0)
    );
    let text = note(&vault, "Inbox/202612221405 3.md");
    assert!(
        text.contains("[[202612221405]]") && text.contains("Big.jpg]]"),
        "{text}"
    );
    assert!(phone.queue_is_empty());
}

/// Finishing the note gave it its title as its name, and nothing of the sort
/// is written on the phone.
#[test]
fn a_file_tried_again_finds_its_note_after_it_was_finished() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let big = phone.entry(1, "Trip", true).join(FILES).join("01 Big.jpg");
    oversized(&big);
    let first = phone.collect();
    let text = note(&vault, &first.saved[0]);
    fs::remove_file(vault.join(&first.saved[0])).unwrap();
    fs::create_dir(vault.join("Travel")).unwrap();
    fs::write(vault.join("Trip.md"), "Another trip\n").unwrap();
    fs::write(vault.join("Travel/Trip 2.md"), text).unwrap();
    fs::write(&big, b"smaller").unwrap();
    let refused = &first.refused[0];
    let taken = retry_refused(phone.data(), phone.data(), &refused.id, &refused.file);
    let text = note(&vault, &taken.saved[0]);
    assert!(text.contains("Belongs to [[Trip 2]]"), "{text}");
}

#[test]
fn a_refused_file_goes_only_when_the_user_discards_it() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "Two films", false);
    oversized(&entry.join(FILES).join("01 One.mp4"));
    oversized(&entry.join(FILES).join("02 Two.mp4"));
    let refused = phone.collect().refused;
    assert_eq!(refused.len(), 2);
    let before = tree(&vault);
    assert!(discard_refused(phone.data(), &refused[0].id, "03 None.mp4").is_err());
    discard_refused(phone.data(), &refused[0].id, &refused[0].file).unwrap();
    assert_eq!(phone.collect().refused, refused[1..]);
    discard_refused(phone.data(), &refused[1].id, &refused[1].file).unwrap();
    assert!(phone.queue_is_empty());
    assert_eq!(tree(&vault), before);
}

/// Cut short after the note was written and before the entry said so.
#[test]
fn a_repeated_save_with_a_refused_file_writes_one_note() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "Once", true);
    oversized(&entry.join(FILES).join("01 Film.mp4"));
    phone.collect();
    let before = tree(&vault);
    let mut state: State = read_json(&entry.join(STATE)).unwrap();
    state.note = None;
    write_json(&entry.join(STATE), &state).unwrap();
    assert_eq!(phone.collect().refused.len(), 1);
    assert_eq!(tree(&vault), before);
}

#[test]
fn a_share_cut_short_before_its_first_byte_is_named() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "", false);
    fs::create_dir(entry.join(INCOMING)).unwrap();
    fs::write(entry.join(INCOMING).join("01 film.mp4"), b"").unwrap();
    let result = phone.collect();
    assert_eq!(result.saved.len(), 1, "{result:?}");
    let text = note(&vault, &result.saved[0]);
    assert!(
        text.contains("film.mp4 was not received completely"),
        "{text}"
    );
}

#[test]
fn a_file_that_really_is_empty_is_kept() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = phone.entry(1, "", true);
    fs::write(entry.join(FILES).join("01 keep.txt"), b"").unwrap();
    let result = phone.collect();
    assert_eq!(result.saved.len(), 1, "{result:?}");
    assert!(note(&vault, &result.saved[0]).contains("keep.txt]]"));
    let empty = |(name, bytes): (&String, &Vec<u8>)| name.ends_with("keep.txt") && bytes.is_empty();
    assert!(tree(&vault).iter().any(empty));
}

/// The vault the screen named, not only the one a first attempt reached.
#[test]
fn a_capture_waits_for_its_own_notebook() {
    let phone = Phone::new();
    let own = phone.vault("Own");
    let registry = Registry::new(phone.data().to_path_buf());
    let id = registry.list().remove(0).id;
    let entry = phone.entry(1, "For my own", true);
    let json = serde_json::json!({ "text": "For my own", "created": "2026-12-22T14:05:01+01:00", "ready": true, "vault": id });
    fs::write(entry.join(ENTRY), json.to_string()).unwrap();
    let other = phone.vault("Other");
    let away = phone.data().join("away");
    let waits = |code: &str| {
        let result = phone.collect();
        assert_eq!((result.saved.len(), result.waiting), (0, 1), "{result:?}");
        assert!(
            result.problem.as_ref().unwrap().starts_with(code),
            "{result:?}"
        );
        assert!(tree(&other).is_empty());
    };

    fs::rename(&own, &away).unwrap();
    waits("vault_away:");
    fs::rename(&away, &own).unwrap();
    registry.set_writable(&own, false).unwrap();
    waits("vault_read_only:");
    registry.set_writable(&own, true).unwrap();
    assert_eq!(phone.collect().saved, ["Inbox/202612221405.md"]);
    assert!(own.join("Inbox/202612221405.md").is_file());

    // Taken off the list, it is no longer a notebook to wait for.
    fs::create_dir_all(entry.join(FILES)).unwrap();
    fs::write(entry.join(ENTRY), json.to_string()).unwrap();
    registry.forget(&own).unwrap();
    phone.collect();
    assert!(other.join("Inbox/202612221405.md").is_file());
}

/// Android brings a screen back whose capture the job saved meanwhile.
#[test]
fn a_screen_brought_back_does_not_reopen_a_saved_capture() {
    let phone = Phone::new();
    phone.vault("Notes");
    let entry = phone.entry(93, "Not yet", false);
    assert!(claim(phone.data(), &key(&entry)));
    assert_eq!(phone.collect(), on_screen());
    set_live(&key(&entry), false);
    assert_eq!(phone.collect().saved.len(), 1);
    assert!(!claim(phone.data(), &key(&entry)));
    // Saved but for a refused file: the folder is there, the capture is not.
    let entry = phone.entry(94, "Mostly", false);
    oversized(&entry.join(FILES).join("01 Film.mp4"));
    assert_eq!(phone.collect().refused.len(), 1);
    assert!(!claim(phone.data(), &key(&entry)));
    assert!(!claim(phone.data(), "../x"));
}

/// "To the Inbox of ___" on the capture screen, tapped to choose another one.
#[test]
fn a_chosen_notebook_gets_the_capture_and_the_open_one_stays_open() {
    let phone = Phone::new();
    let chosen = phone.vault("Chosen");
    let registry = Registry::new(phone.data().to_path_buf());
    let id = registry.list().remove(0).id;
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let open = phone.vault("Open");
    let before = registry.list();
    assert_eq!(before[0].name, "Open");
    let entry = phone.entry(1, "", true);
    let json = serde_json::json!({ "text": "For the other one", "created": "2026-12-22T14:05:01+01:00", "ready": true, "vault": id, "chosen": true });
    fs::write(entry.join(ENTRY), json.to_string()).unwrap();
    fs::write(entry.join(FILES).join("01 a.jpg"), PHOTO).unwrap();
    // A first attempt, cut short before the choice, went to the open one.
    let state = State {
        vault: before[0].id.clone(),
        embeds: BTreeMap::from([("01 a.jpg".into(), "![[elsewhere.jpg]]".into())]),
        ..State::default()
    };
    write_json(&entry.join(STATE), &state).unwrap();

    // Not there: it waits, and does not go to the open one instead.
    let away = phone.data().join("away");
    fs::rename(&chosen, &away).unwrap();
    let result = phone.collect();
    assert_eq!((result.saved.len(), result.waiting), (0, 1), "{result:?}");
    assert!(result.problem.unwrap().starts_with("vault_away"));
    assert!(entry.join(FILES).join("01 a.jpg").is_file());
    fs::rename(&away, &chosen).unwrap();

    assert_eq!(phone.collect().saved, ["Inbox/202612221405.md"]);
    let kept = tree(&chosen);
    let note = String::from_utf8(kept["Inbox/202612221405.md"].clone()).unwrap();
    assert!(note.contains("For the other one"), "{note}");
    assert!(!note.contains("elsewhere"), "{note}");
    assert!(
        kept.values().any(|bytes| bytes == PHOTO),
        "the photo came too"
    );
    assert!(tree(&open).is_empty());
    assert!(phone.queue_is_empty());
    assert_eq!(
        registry.list(),
        before,
        "the open notebook stays the open one"
    );
}

const DAY: &str = "Daily/2026-12-22.md";

/// As [`Phone::entry`], for the note of the day.
fn for_the_day(phone: &Phone, n: u8, text: &str) -> PathBuf {
    let path = phone.entry(n, text, true);
    let file = path.join(ENTRY);
    let mut json: serde_json::Value = read_json(&file).unwrap();
    json["place"] = "daily".into();
    fs::write(file, json.to_string()).unwrap();
    path
}

fn day(vault: &Path) -> String {
    fs::read_to_string(vault.join(DAY)).unwrap()
}

#[test]
fn a_capture_for_the_day_is_added_to_its_note() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    for_the_day(&phone, 1, "Slept well.\nDreamt of snow.");
    let result = phone.collect();
    assert_eq!(result.saved, [DAY], "{result:?}");
    assert!(!result.no_day);
    assert!(day(&vault).ends_with("Slept well.\nDreamt of snow.\n"));
    assert!(phone.queue_is_empty());
    assert!(!vault.join("Inbox").exists());
    // What is there keeps every byte and its line endings.
    let before = "---\r\nmood: good\r\ndate: 2026-12-22\r\n---\r\n\r\nMorning.";
    fs::write(vault.join(DAY), before).unwrap();
    let entry = for_the_day(&phone, 2, "Evening.\nTea.");
    fs::write(entry.join(FILES).join("01 tea.jpg"), PHOTO).unwrap();
    assert_eq!(phone.collect().saved, [DAY]);
    let now = day(&vault);
    assert!(
        now.starts_with(&format!("{before}\r\n\r\nEvening.\r\nTea.\r\n\r\n![")),
        "{now:?}"
    );
    assert_eq!(
        tree(&vault).values().filter(|file| *file == PHOTO).count(),
        1
    );
}

#[test]
fn a_notebook_with_daily_notes_elsewhere_gets_none_made_unasked() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::create_dir_all(vault.join(".obsidian")).unwrap();
    fs::write(
        vault.join(".obsidian/daily-notes.json"),
        r#"{"folder":"Journal","format":"YYYY-MM-DD"}"#,
    )
    .unwrap();
    for_the_day(&phone, 1, "Snow.");
    let result = phone.collect();
    assert!(result.no_day && result.saved.len() == 1, "{result:?}");
    assert!(result.saved[0].starts_with("Inbox/"), "{result:?}");
    assert!(!vault.join(DAY).exists() && phone.queue_is_empty());
    // With the day's note there, the user has chosen.
    fs::create_dir_all(vault.join("Daily")).unwrap();
    fs::write(vault.join(DAY), "Mine.\n").unwrap();
    for_the_day(&phone, 2, "More snow.");
    assert_eq!(phone.collect().saved, [DAY]);
}

#[test]
fn the_day_s_note_is_where_the_app_keeps_it() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let id = Registry::new(phone.data().to_path_buf()).list()[0]
        .id
        .clone();
    let page = |json: &str| serde_json::from_str::<PageSettings>(json).unwrap();
    let own = r#"{"attachmentFolder":"Files","daily":{"folder":"Journal","format":"YYYY/MM-DD","template":null,"carryOver":false}}"#;
    keep_settings(phone.data(), Some(id.clone()), page(own)).unwrap();
    // Another notebook, and a page that has none open, leave it as it is.
    keep_settings(
        phone.data(),
        Some("other".into()),
        page(r#"{"daily":{"folder":"D"}}"#),
    )
    .unwrap();
    keep_settings(phone.data(), None, page("{}")).unwrap();
    let settings = read_settings(phone.data());
    assert_eq!(settings.daily.len(), 2);
    assert_eq!(settings.daily_of(&id).unwrap().folder, "Journal");
    for_the_day(&phone, 1, "Here");
    assert_eq!(phone.collect().saved, ["Journal/2026/12-22.md"]);
    assert!(vault.join("Journal/2026/12-22.md").is_file());
    // Settings no note can be named by: the words still reach the notebook.
    let broken = r#"{"daily":{"folder":"Journal","format":"Q"}}"#;
    keep_settings(phone.data(), Some(id), page(broken)).unwrap();
    for_the_day(&phone, 2, "Still kept");
    let result = phone.collect();
    assert_eq!(result.saved, ["Inbox/202612221405.md"], "{result:?}");
    assert!(result.no_day);
}

#[test]
fn a_save_to_the_day_that_was_cut_short_is_neither_lost_nor_doubled() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::create_dir_all(vault.join("Daily")).unwrap();
    fs::write(vault.join(DAY), "---\ndate: 2026-12-22\n---\nTea\n").unwrap();
    let id = Registry::new(phone.data().to_path_buf()).list()[0]
        .id
        .clone();
    let revision = |vault: &Path| {
        let vault = Vault::open(vault).unwrap();
        vault.read_note(DAY).unwrap().revision().to_string()
    };
    let cut = |entry: &Path, revision: String| {
        let state = State {
            vault: id.clone(),
            adding: Some(Adding {
                path: DAY.into(),
                revision,
                times: 1,
            }),
            ..State::default()
        };
        write_json(&entry.join(STATE), &state).unwrap();
    };
    // Before the write: the note is still as it was.
    let entry = for_the_day(&phone, 1, "Tea");
    let before = revision(&vault);
    cut(&entry, before.clone());
    phone.collect();
    assert_eq!(day(&vault), "---\ndate: 2026-12-22\n---\nTea\n\nTea\n");
    // After the write, before the entry was removed.
    let entry = for_the_day(&phone, 2, "Tea");
    cut(&entry, before.clone());
    assert_eq!(phone.collect().saved, [DAY]);
    assert_eq!(day(&vault), "---\ndate: 2026-12-22\n---\nTea\n\nTea\n");
    assert!(phone.queue_is_empty());
    // Before the write, and then sync changed the note: the words are added.
    fs::write(
        vault.join(DAY),
        "---\ndate: 2026-12-22\n---\nTea\n\nFrom the other device.\n",
    )
    .unwrap();
    let entry = for_the_day(&phone, 3, "Tea");
    cut(&entry, before);
    phone.collect();
    assert_eq!(
        day(&vault),
        "---\ndate: 2026-12-22\n---\nTea\n\nFrom the other device.\n\nTea\n"
    );
}

#[test]
fn a_file_the_notebook_refuses_waits_while_the_words_are_in_the_day() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let entry = for_the_day(&phone, 1, "With a file");
    fs::write(entry.join(FILES).join("01 tea.jpg"), PHOTO).unwrap();
    let state = State {
        vault: Registry::new(phone.data().to_path_buf()).list()[0]
            .id
            .clone(),
        refused: BTreeMap::from([("01 tea.jpg".to_owned(), "No.".to_owned())]),
        ..State::default()
    };
    write_json(&entry.join(STATE), &state).unwrap();
    let result = phone.collect();
    assert_eq!(result.refused.len(), 1);
    assert_eq!(result.refused[0].note, DAY);
    let once = day(&vault);
    assert!(once.contains("With a file\n"));
    phone.collect();
    assert_eq!(day(&vault), once, "not added again");
    let result = retry_refused(phone.data(), phone.data(), &key(&entry), "01 tea.jpg");
    assert_eq!(day(&vault), once);
    let note = fs::read_to_string(vault.join(&result.saved[0])).unwrap();
    assert!(note.contains("Belongs to [[2026-12-22]]"), "{note}");
}
