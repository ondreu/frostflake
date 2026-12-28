//! Two running devices with one note open on both, as the desktop app runs
//! them (a round every 30 seconds, one soon after each save).

use std::{
    fs,
    path::{Path, PathBuf},
    sync::Arc,
    time::{Duration, Instant},
};

use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::{
    service::{LanSettings, MeshService},
    state::MeshState,
};
use pkm_vault_fs::Vault;

struct Side {
    service: Arc<MeshService>,
    vault: Vault,
    folder: PathBuf,
    dirs: [tempfile::TempDir; 2],
}

fn start(state: MeshState, dirs: [tempfile::TempDir; 2]) -> Side {
    start_calling(state, dirs, None)
}

/// `calling`: the port it hears calls on, and where its own calls go.
fn start_calling(
    state: MeshState,
    dirs: [tempfile::TempDir; 2],
    calling: Option<(u16, u16)>,
) -> Side {
    let folder = dirs[1].path().to_owned();
    let settings = LanSettings {
        listen: "127.0.0.1:0".into(),
        peers: Vec::new(),
        discover: calling.map(|(hears, _)| hears),
        announce: calling.map(|(_, to)| ([127, 0, 0, 1], to).into()),
        interval: 30,
    };
    let service = MeshService::start(
        state,
        Vault::open(&folder).unwrap(),
        settings,
        Box::new(|_| {}),
    )
    .unwrap();
    service.spawn();
    Side {
        service,
        vault: Vault::open(&folder).unwrap(),
        folder,
        dirs,
    }
}

fn pair(note: &str, text: &str) -> (Side, Side) {
    let dirs = || [(); 2].map(|()| tempfile::tempdir().unwrap());
    let (da, db) = (dirs(), dirs());
    let root = RecoveryKit::generate().root_key("pass");
    let mut a = MeshState::create_first(da[0].path(), &root, "Desktop").unwrap();
    let mut b =
        MeshState::create_joining(db[0].path(), a.device.roster.create_op().clone()).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    connect(&mut a.device, &mut b.device, None).unwrap();
    a.flush().unwrap();
    b.flush().unwrap();
    fs::write(da[1].path().join(note), text).unwrap();
    let (a, b) = (start(a, da), start(b, db));
    meet(&a, &b);
    until("the note is on both", || b.folder.join(note).exists());
    std::thread::sleep(Duration::from_millis(500));
    (a, b)
}

fn meet(a: &Side, b: &Side) {
    a.service.try_at(b.service.listening());
    b.service.try_at(a.service.listening());
}

/// The device after the app was closed and is opened again.
fn stop(side: Side) -> [tempfile::TempDir; 2] {
    side.service.stop();
    side.dirs
}

fn again(dirs: [tempfile::TempDir; 2]) -> Side {
    start(MeshState::open(dirs[0].path()).unwrap(), dirs)
}

fn until(what: &str, done: impl Fn() -> bool) -> Duration {
    let started = Instant::now();
    while !done() {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "waited for: {what}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    started.elapsed()
}

fn read(folder: &Path, note: &str) -> String {
    fs::read_to_string(folder.join(note)).unwrap()
}

/// Saves as the editor does: `edit` on what it last read, reread on refusal.
fn save(side: &Side, note: &str, edit: impl Fn(&str) -> String) {
    loop {
        let held = side.vault.read_note(note).unwrap();
        let next = edit(held.source());
        if side
            .vault
            .edit_note(note, held.revision(), 0..held.source().len(), &next)
            .is_ok()
        {
            side.service.round_soon();
            return;
        }
    }
}

fn conflicts(sides: [&Side; 2]) -> usize {
    sides
        .iter()
        .map(|side| side.service.pending_conflicts().len())
        .sum()
}

const NOTE: &str = "Plan.md";

/// The user goes on writing at the end of the note on one device, while the
/// other has it open.
#[test]
fn writing_on_one_device_arrives_at_once_and_never_conflicts() {
    let (a, b) = pair(NOTE, "# Plan\n\nFirst.\n\n");
    let mut slowest = Duration::ZERO;
    for step in 0..40u64 {
        let word = format!("word{step} ");
        save(&a, NOTE, |text| {
            format!("{}{word}\n", text.trim_end_matches('\n'))
        });
        if step % 4 == 3 {
            slowest = slowest.max(until("the word", || read(&b.folder, NOTE).contains(&word)));
        } else {
            std::thread::sleep(Duration::from_millis(step * 37 % 150));
        }
        assert_eq!(conflicts([&a, &b]), 0, "at word {step}");
    }
    println!("slowest: {slowest:?}");
    assert!(slowest < Duration::from_secs(1), "{slowest:?}");
    a.service.stop();
    b.service.stop();
}

/// A phone often gets no broadcasts, and some routers pass them one way only.
/// The device that hears the other one answers, so what either writes arrives
/// at once and not when the other one next calls.
#[test]
fn hearing_one_way_is_enough_for_both_to_send_at_once() {
    let ports: Vec<_> = (0..3)
        .map(|_| std::net::UdpSocket::bind("127.0.0.1:0").unwrap())
        .collect();
    let [phone, laptop, nobody] = [0, 1, 2].map(|n| ports[n].local_addr().unwrap().port());
    drop(ports);
    let (a, b) = pair(NOTE, "# Plan\n");
    let (da, db) = (stop(a), stop(b));
    let open = |dirs: &[tempfile::TempDir; 2]| MeshState::open(dirs[0].path()).unwrap();
    // The laptop hears the phone; its own calls reach nobody.
    let b = start_calling(open(&db), db, Some((laptop, nobody)));
    std::thread::sleep(Duration::from_millis(500));
    let a = start_calling(open(&da), da, Some((phone, laptop)));
    std::thread::sleep(Duration::from_millis(1500));
    save(&a, NOTE, |text| format!("{text}From the phone.\n"));
    let there = until("the phone's line", || {
        read(&b.folder, NOTE).contains("From the phone.")
    });
    save(&b, NOTE, |text| format!("{text}From the laptop.\n"));
    let back = until("the laptop's line", || {
        read(&a.folder, NOTE).contains("From the laptop.")
    });
    assert!(
        there.max(back) < Duration::from_secs(10),
        "{there:?} {back:?}"
    );
    a.service.stop();
    b.service.stop();
}

/// Both write at once, each in a paragraph of their own.
#[test]
fn writing_in_two_places_at_once_merges_silently() {
    let (a, b) = pair(NOTE, "# Plan\n\nOne:\n\nmiddle\n\nTwo:\n");
    let write = |side: &Side, mark: &str, pause: u64| {
        for step in 0..30u64 {
            save(side, NOTE, |text| {
                let at = text.find(mark).unwrap();
                let end = text[at..].find('\n').map_or(text.len(), |end| at + end);
                format!("{} {mark}{step}{}", &text[..end], &text[end..])
            });
            assert_eq!(conflicts([&a, &b]), 0, "{mark} {step}");
            std::thread::sleep(Duration::from_millis(pause + step * 53 % 90));
        }
    };
    std::thread::scope(|scope| {
        scope.spawn(|| write(&a, "One:", 40));
        scope.spawn(|| write(&b, "Two:", 60));
    });
    until("both hold everything", || {
        let text = read(&a.folder, NOTE);
        text == read(&b.folder, NOTE) && text.contains("One:29") && text.contains("Two:29")
    });
    let text = read(&a.folder, NOTE);
    for step in 0..30 {
        for mark in ["One:", "Two:"] {
            assert!(
                text.contains(&format!(" {mark}{step}")),
                "{mark}{step}: {text}"
            );
        }
    }
    assert_eq!(conflicts([&a, &b]), 0);
    a.service.stop();
    b.service.stop();
}

/// The app hears of a file the mesh wrote at once, not on its next round.
#[test]
fn a_write_from_another_device_wakes_the_app() {
    let (a, b) = pair(NOTE, "# Plan\n");
    let seen = b.service.status().writes;
    assert!(seen > 0, "the note itself came from the other device");
    // Nothing came: the wait ends by itself.
    let idle = b.service.wait_for_writes(seen, Duration::from_millis(200));
    assert_eq!(idle, seen);
    let started = Instant::now();
    save(&a, NOTE, |text| format!("{text}More.\n"));
    let now = b.service.wait_for_writes(seen, Duration::from_secs(20));
    assert!(now > seen);
    assert!(read(&b.folder, NOTE).ends_with("More.\n"));
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "{:?}",
        started.elapsed()
    );
    // Its own save is no news to the app that made it.
    assert_eq!(a.service.status().writes, 0);
    // Stopping ends a wait.
    std::thread::scope(|scope| {
        let waiting = scope.spawn(|| b.service.wait_for_writes(now, Duration::from_secs(60)));
        std::thread::sleep(Duration::from_millis(100));
        b.service.stop();
        assert_eq!(waiting.join().unwrap(), now);
    });
    assert!(started.elapsed() < Duration::from_secs(20));
    a.service.stop();
}

/// Both devices write while they cannot reach each other, one of them with
/// the app closed and opened again in between, and once more with the app
/// closed (another program edits the file).
#[test]
fn edits_made_apart_and_across_a_restart_are_all_kept() {
    let (a, b) = pair(NOTE, "# Plan\n\nOne.\n\nmiddle\n\nTwo.\n");
    let (da, db) = (stop(a), stop(b));
    // Started again without meeting: both are offline.
    let (a, b) = (again(da), again(db));
    save(&a, NOTE, |text| text.replace("One.", "One. Written on A."));
    save(&b, NOTE, |text| text.replace("Two.", "Two. Written on B."));
    std::thread::sleep(Duration::from_millis(300));
    let db = stop(b);
    let file = db[1].path().join(NOTE);
    let text = fs::read_to_string(&file).unwrap();
    fs::write(&file, text.replace("B.", "B. Then with the app closed.")).unwrap();
    let b = again(db);
    save(&a, NOTE, |text| text.replace("on A.", "on A. And more."));
    meet(&a, &b);
    let wanted = "# Plan\n\nOne. Written on A. And more.\n\nmiddle\n\n\
        Two. Written on B. Then with the app closed.\n";
    until("both hold everything", || {
        read(&a.folder, NOTE) == wanted && read(&b.folder, NOTE) == wanted
    });
    assert_eq!(conflicts([&a, &b]), 0);
    a.service.stop();
    b.service.stop();
}

/// One device's app closes and opens again while the other goes on writing
/// and both hold unsent edits.
#[test]
fn a_restart_in_the_middle_of_writing_loses_nothing() {
    let (a, mut b) = pair(NOTE, "# Plan\n\nOne:\n\nmiddle\n\nTwo:\n");
    let add = |side: &Side, mark: &str, step: usize| {
        save(side, NOTE, |text| {
            let at = text.find(mark).unwrap();
            let end = text[at..].find('\n').map_or(text.len(), |end| at + end);
            format!("{} {mark}{step};{}", &text[..end], &text[end..])
        });
    };
    for step in 0..24 {
        add(&a, "One:", step);
        add(&b, "Two:", step);
        if step % 8 == 5 {
            b = again(stop(b));
            meet(&a, &b);
        }
        std::thread::sleep(Duration::from_millis(step as u64 * 31 % 60));
    }
    until("both hold the same", || {
        let text = read(&a.folder, NOTE);
        text == read(&b.folder, NOTE)
            && (0..24).all(|step| {
                ["One:", "Two:"]
                    .iter()
                    .all(|mark| text.contains(&format!(" {mark}{step};")))
            })
    });
    assert_eq!(conflicts([&a, &b]), 0);
    a.service.stop();
    b.service.stop();
}

/// The same words changed on both devices: that is a conflict, and both
/// versions are kept.
#[test]
fn the_same_words_changed_on_both_devices_are_a_conflict_that_keeps_both() {
    let (a, b) = pair(NOTE, "# Plan\n\nMeet on Monday.\n");
    let (da, db) = (stop(a), stop(b));
    let (a, b) = (again(da), again(db));
    save(&a, NOTE, |text| text.replace("Monday", "Tuesday"));
    save(&b, NOTE, |text| text.replace("Monday", "Friday"));
    std::thread::sleep(Duration::from_millis(300));
    meet(&a, &b);
    until("both show the conflict", || conflicts([&a, &b]) == 2);
    for side in [&a, &b] {
        let pending = side.service.pending_conflicts();
        let all = format!("{pending:?}{}", read(&side.folder, NOTE));
        let versions = side.service.note_versions(NOTE).unwrap();
        let kept = |word: &str| {
            versions.iter().any(|version| {
                let bytes = side.service.read_note_version(NOTE, &version.revision);
                String::from_utf8(bytes.unwrap()).unwrap().contains(word)
            })
        };
        assert!(kept("Tuesday") && kept("Friday"), "{all}");
    }
    assert_eq!(read(&a.folder, NOTE), read(&b.folder, NOTE));
    a.service.stop();
    b.service.stop();
}
