//! The app and the service as they meet on a phone: two processes, one
//! notebook. The service is this test program started once more
//! ([`service_process`]); the other device runs in the test itself.

use std::{
    fs,
    net::TcpListener,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::Arc,
    time::{Duration, Instant},
};

use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::{
    config::MeshConfig,
    service::{LanSettings, MeshService},
    state::MeshState,
};
use pkm_vault_fs::Vault;

use super::{
    Settings,
    keeper::{Conditions, Keeper, Standing, held_back},
    pause, paused, turn,
};
use crate::{
    sync_setup::{SyncFiles, Way},
    vaults::{Registry, VaultKind},
};

const PLACE: &str = "FF_TEST_KEEPER";
/// A visit panics right at the start.
const PANIC: &str = "FF_TEST_KEEPER_PANIC";
/// The alarm rings every second instead of every quarter of an hour.
const ALARMS: &str = "FF_TEST_KEEPER_ALARMS";

/// Not a test of its own: what the other tests start as the service.
#[test]
fn service_process() {
    let Some(place) = std::env::var_os(PLACE) else {
        return;
    };
    let place = PathBuf::from(place);
    let phone = Conditions {
        network: true,
        wifi: true,
        charging: false,
    };
    let keeper = Keeper::start(&place, &place, phone).unwrap();
    if std::env::var_os(PANIC).is_some() {
        keeper.panic_in_a_visit();
    }
    if std::env::var_os(ALARMS).is_some() {
        let keeper = Arc::clone(&keeper);
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(1));
                keeper.visit();
            }
        });
    }
    let mut seen = 0;
    loop {
        let (version, shown) = keeper.next(seen);
        seen = version;
        println!("state {:?}", shown.state);
    }
}

struct Phone {
    /// The app's folder, with the notebook in it.
    dir: tempfile::TempDir,
    notes: PathBuf,
    id: String,
    service: Option<Child>,
}

impl Phone {
    fn start_service(&mut self) {
        self.start_service_with(|_| {});
    }

    fn start_service_with(&mut self, more: impl FnOnce(&mut Command)) {
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "background_sync::tests::service_process",
                "--nocapture",
            ])
            .env(PLACE, self.dir.path())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        more(&mut command);
        self.service = Some(command.spawn().unwrap());
    }

    /// As the system does it: at once, in the middle of whatever it does.
    fn kill_service(&mut self) {
        let mut child = self.service.take().unwrap();
        child.kill().unwrap();
        child.wait().unwrap();
    }

    fn files(&self) -> SyncFiles {
        SyncFiles::for_vault(self.dir.path(), &self.id)
    }

    /// The notebook as the app opens it.
    fn app(&self) -> Vault {
        let data = self.dir.path();
        crate::open_vault_at(&self.notes, true, None, Some(data), &self.id)
            .ok()
            .unwrap()
            .0
    }
}

impl Drop for Phone {
    fn drop(&mut self) {
        if self.service.is_some() {
            self.kill_service();
        }
    }
}

struct Computer {
    service: Arc<MeshService>,
    notes: tempfile::TempDir,
    _state: tempfile::TempDir,
}

/// A phone and a computer that sync one notebook. The computer runs; the
/// phone's service does not yet.
fn pair() -> (Phone, Computer) {
    let dir = tempfile::tempdir().unwrap();
    let notes = dir.path().join("vaults-here").join("Notes");
    fs::create_dir_all(&notes).unwrap();
    let registry = Registry::new(dir.path().to_owned());
    let known = registry.remember(&notes, "Notes", VaultKind::App).unwrap();
    assert!(known.writable);
    let on = Settings {
        on: true,
        ..Settings::default()
    };
    on.save(dir.path()).unwrap();

    let (state, folder) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = RecoveryKit::generate().root_key("pass");
    let mut computer = MeshState::create_first(state.path(), &root, "Computer").unwrap();
    let create = computer.device.roster.create_op().clone();
    let files = SyncFiles::for_vault(dir.path(), &known.id);
    let mut phone = MeshState::create_joining(&files.state(), create).unwrap();
    let key = phone.device.member_key();
    computer.device.approve(key, "Phone").unwrap();
    connect(&mut computer.device, &mut phone.device, None).unwrap();
    computer.flush().unwrap();
    phone.flush().unwrap();
    drop(phone);
    files.choose(Some(Way::Mesh)).ok().unwrap();

    let free = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = free.local_addr().unwrap().to_string();
    drop(free);
    let settings = LanSettings {
        listen: "127.0.0.1:0".into(),
        peers: vec![address.clone()],
        discover: None,
        announce: None,
        interval: 1,
    };
    let vault = Vault::open(folder.path()).unwrap();
    let service = MeshService::start(computer, vault, settings, Box::new(|_| {})).unwrap();
    let mut config = MeshConfig::for_app();
    config.listen = address;
    config.discover = None;
    config.peers = vec![service.listening().to_string()];
    config.save(&files.settings()).unwrap();
    service.spawn();
    let phone = Phone {
        notes,
        id: known.id,
        dir,
        service: None,
    };
    let computer = Computer {
        service,
        notes: folder,
        _state: state,
    };
    (phone, computer)
}

fn read(folder: &Path, name: &str) -> String {
    fs::read_to_string(folder.join(name)).unwrap_or_default()
}

#[track_caller]
fn eventually(what: &str, done: impl Fn() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(started.elapsed() < Duration::from_secs(40), "{what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn the_choice_and_the_pause_are_kept_apart() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(Settings::load(dir.path()), Settings::default());
    assert!(!Settings::default().on);
    let on = Settings {
        on: true,
        wifi_only: true,
        charging_only: false,
    };
    on.save(dir.path()).unwrap();
    pause(dir.path(), true).unwrap();
    assert_eq!(Settings::load(dir.path()), on);
    assert!(paused(dir.path()));
    pause(dir.path(), false).unwrap();
    pause(dir.path(), false).unwrap();
    assert!(!paused(dir.path()));
    // Damaged: off, and never on by accident.
    fs::write(dir.path().join(super::SETTINGS), "{\"on\":tr").unwrap();
    assert_eq!(Settings::load(dir.path()), Settings::default());
}

#[test]
fn it_waits_for_what_the_user_asked_for() {
    let phone = |wifi, charging| Conditions {
        network: true,
        wifi,
        charging,
    };
    let asks = |wifi_only, charging_only| Settings {
        on: true,
        wifi_only,
        charging_only,
    };
    let none = asks(false, false);
    assert_eq!(held_back(none, false, phone(false, false)), None);
    assert_eq!(
        held_back(none, true, phone(true, true)),
        Some(Standing::Paused)
    );
    let wifi = asks(true, false);
    assert_eq!(
        held_back(wifi, false, phone(false, true)),
        Some(Standing::Wifi)
    );
    assert_eq!(held_back(wifi, false, phone(true, false)), None);
    let both = asks(true, true);
    assert_eq!(
        held_back(both, false, phone(true, false)),
        Some(Standing::Charger)
    );
    assert_eq!(held_back(both, false, phone(true, true)), None);
}

/// Sync goes on while the app is closed, stops when it opens, and goes on
/// again after it closed or was killed.
#[test]
fn the_app_and_the_service_take_turns() {
    let (mut phone, computer) = pair();
    fs::write(computer.notes.path().join("One.md"), "one\n").unwrap();
    phone.start_service();
    eventually("the service syncs", || {
        read(&phone.notes, "One.md") == "one\n"
    });

    let asked = Instant::now();
    let turn = turn::ask(phone.dir.path(), Duration::from_secs(20)).unwrap();
    assert!(asked.elapsed() < Duration::from_secs(5), "{asked:?}");
    // Nothing of the service is left: the app can open it all itself.
    let files = phone.files();
    let way = files.lock_way().ok().unwrap();
    drop(MeshState::open(&files.state()).unwrap());
    fs::write(computer.notes.path().join("Two.md"), "two\n").unwrap();
    std::thread::sleep(Duration::from_secs(2));
    assert!(!phone.notes.join("Two.md").exists(), "the app has its turn");

    drop(way);
    drop(turn);
    eventually("it goes on", || read(&phone.notes, "Two.md") == "two\n");

    // What the page saves on its way out goes on at once, not at the next
    // visit in a quarter of an hour.
    fs::write(phone.notes.join("Three.md"), "three\n").unwrap();
    turn::poke(phone.dir.path());
    eventually("a save is sent on", || {
        read(computer.notes.path(), "Three.md") == "three\n"
    });
    computer.service.stop();
}

/// Otherwise the app could neither sync nor remove a notebook until the phone
/// starts again.
#[test]
fn a_visit_that_panicked_does_not_keep_the_turn() {
    let (mut phone, computer) = pair();
    phone.start_service_with(|service| {
        service.env(PANIC, "1");
    });
    fs::write(computer.notes.path().join("One.md"), "one\n").unwrap();
    eventually("the notebook syncs", || {
        read(&phone.notes, "One.md") == "one\n"
    });
    drop(turn::ask(phone.dir.path(), Duration::from_secs(10)).unwrap());
    computer.service.stop();
}

/// Right after the phone started, its card may not be there yet. The notebook
/// syncs as soon as it is, and its missing files are no deletions.
#[test]
fn a_notebook_that_was_not_there_is_tried_again() {
    let (mut phone, computer) = pair();
    fs::write(phone.notes.join("Kept.md"), "kept\n").unwrap();
    let away = phone.notes.with_extension("away");
    fs::rename(&phone.notes, &away).unwrap();
    fs::write(computer.notes.path().join("One.md"), "one\n").unwrap();
    phone.start_service_with(|service| {
        service.env(ALARMS, "1");
    });
    std::thread::sleep(Duration::from_secs(3));
    assert!(!phone.notes.exists());
    fs::rename(&away, &phone.notes).unwrap();
    eventually("the notebook syncs", || {
        read(&phone.notes, "One.md") == "one\n"
            && read(computer.notes.path(), "Kept.md") == "kept\n"
    });
    // And the app gets its turn from a service that visits all the time.
    drop(turn::ask(phone.dir.path(), Duration::from_secs(20)).unwrap());
    computer.service.stop();
}

/// The app gave its turn back, and something in it still held the notebook: the
/// service must not wait for the next visit, a quarter of an hour later.
#[test]
fn a_notebook_let_go_a_moment_late_syncs_at_once() {
    let (mut phone, computer) = pair();
    fs::write(computer.notes.path().join("One.md"), "one\n").unwrap();
    let way = phone.files().lock_way().ok().unwrap();
    phone.start_service();
    std::thread::sleep(Duration::from_millis(1500));
    assert!(!phone.notes.join("One.md").exists());
    drop(way);
    eventually("the notebook syncs", || {
        read(&phone.notes, "One.md") == "one\n"
    });
    computer.service.stop();
}

/// As `rename_vault` does it: refused while the service has the notebook, done
/// in the app's turn, and the service goes on in the folder of the new name.
#[test]
fn a_notebook_renamed_between_two_syncs_loses_nothing() {
    let (mut phone, computer) = pair();
    fs::write(computer.notes.path().join("One.md"), "one\n").unwrap();
    phone.start_service();
    eventually("the notebook syncs", || {
        read(&phone.notes, "One.md") == "one\n"
    });
    let files = phone.files();
    assert!(files.lock_way().is_err(), "the service has it");

    let turn = turn::ask(phone.dir.path(), Duration::from_secs(20)).unwrap();
    let way = files.lock_way().ok().unwrap();
    assert!(!files.in_use());
    let to = phone.notes.with_file_name("Garden");
    let registry = Registry::new(phone.dir.path().to_owned());
    crate::vault_rename::rename(&registry, &phone.id, &phone.notes, &to, "Garden").unwrap();
    // Both change something before the service looks again.
    fs::write(to.join("Phone.md"), "from the phone\n").unwrap();
    fs::write(computer.notes.path().join("Two.md"), "two\n").unwrap();
    drop(way);
    drop(turn);

    eventually("it goes on under the new name", || {
        read(&to, "Two.md") == "two\n"
            && read(computer.notes.path(), "Phone.md") == "from the phone\n"
    });
    assert_eq!(read(&to, "One.md"), "one\n");
    assert_eq!(read(computer.notes.path(), "One.md"), "one\n");
    assert!(!phone.notes.exists(), "nothing is made under the old name");
    computer.service.stop();
}

/// The system may end the service at any moment. The notes on both sides stay
/// whole, nothing is lost, and the next service goes on.
#[test]
fn a_service_that_is_killed_in_the_middle_loses_nothing() {
    let (mut phone, computer) = pair();
    let text = |side: &str, round: usize, n: usize| {
        format!("{side} {round} {n}\n{}\n", "words and words ".repeat(4000))
    };
    const ROUNDS: usize = 8;
    const NOTES: usize = 12;
    for round in 0..ROUNDS {
        for n in 0..NOTES {
            let name = format!("{round}-{n}.md");
            fs::write(
                computer.notes.path().join(format!("Computer {name}")),
                text("computer", round, n),
            )
            .unwrap();
            fs::write(
                phone.notes.join(format!("Phone {name}")),
                text("phone", round, n),
            )
            .unwrap();
        }
        // An older note changes, too: an overwrite can be cut short as well.
        fs::write(
            computer.notes.path().join("Changes.md"),
            text("changed", round, 0),
        )
        .unwrap();
        computer.service.round_soon();
        phone.start_service();
        // Somewhere between its start and the end of the session.
        std::thread::sleep(Duration::from_millis(60 + 90 * round as u64));
        phone.kill_service();
        // What it held is free at once, and its state can be read.
        let turn = turn::ask(phone.dir.path(), Duration::from_secs(1)).unwrap();
        MeshState::open(&phone.files().state()).unwrap();
        // No note of the other side is there in half.
        for round in 0..=round {
            for n in 0..NOTES {
                let here = read(&phone.notes, &format!("Computer {round}-{n}.md"));
                assert!(here.is_empty() || here == text("computer", round, n));
            }
        }
        drop(turn);
    }
    phone.start_service();
    let all = |folder: &Path| {
        (0..ROUNDS).all(|round| {
            (0..NOTES).all(|n| {
                read(folder, &format!("Computer {round}-{n}.md")) == text("computer", round, n)
                    && read(folder, &format!("Phone {round}-{n}.md")) == text("phone", round, n)
            })
        }) && read(folder, "Changes.md") == text("changed", ROUNDS - 1, 0)
    };
    eventually("the phone has all", || all(&phone.notes));
    eventually("the computer has all", || all(computer.notes.path()));
    computer.service.stop();
}

/// A note is open in the app and saves, out of sight or in the moment before
/// the service ends, while the service writes what the computer changed in the
/// same note. Every line of both is there in the end.
#[test]
fn a_save_in_the_app_and_a_write_of_the_service_never_replace_each_other() {
    let (mut phone, computer) = pair();
    let middle = "a line between them\n".repeat(20);
    let start = format!("# Phone\n\n{middle}\n# Computer\n");
    fs::write(phone.notes.join("Shared.md"), &start).unwrap();
    phone.start_service();
    eventually("both have it", || {
        read(computer.notes.path(), "Shared.md") == start
    });
    const LINES: usize = 25;
    let writing = computer.notes.path().to_owned();
    let theirs = Vault::open(&writing).unwrap();
    let other = std::thread::spawn(move || {
        for n in 0..LINES {
            append(&theirs, &format!("computer {n}\n"), |text| text.len());
            std::thread::sleep(Duration::from_millis(60));
        }
    });
    let app = phone.app();
    for n in 0..LINES {
        append(&app, &format!("phone {n}\n"), |_| "# Phone\n".len());
        turn::poke(phone.dir.path());
        std::thread::sleep(Duration::from_millis(70));
    }
    other.join().unwrap();
    turn::poke(phone.dir.path());
    computer.service.round_soon();
    let whole = |folder: &Path| {
        let text = read(folder, "Shared.md");
        (0..LINES).all(|n| {
            [format!("phone {n}"), format!("computer {n}")]
                .iter()
                .all(|line| text.lines().filter(|found| found == line).count() == 1)
        })
    };
    eventually("the phone has every line", || whole(&phone.notes));
    eventually("the computer has every line", || {
        whole(computer.notes.path())
    });
    eventually("both are the same", || {
        read(&phone.notes, "Shared.md") == read(computer.notes.path(), "Shared.md")
    });
    computer.service.stop();
}

/// As the page does it: a save over another version is refused, and made again
/// on that one.
fn append(vault: &Vault, line: &str, at: impl Fn(&str) -> usize) {
    for _ in 0..200 {
        let note = vault.read_note("Shared.md").unwrap();
        let at = at(note.source());
        if vault
            .edit_note("Shared.md", note.revision(), at..at, line)
            .is_ok()
        {
            return;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    panic!("the note could not be saved");
}
