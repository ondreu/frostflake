//! Two running devices with one note open on both, as the desktop app runs
//! them (a round every 30 seconds, one soon after each save).

use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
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
    log: Arc<Mutex<Vec<String>>>,
    _dirs: [tempfile::TempDir; 2],
}

fn start(state: MeshState, dirs: [tempfile::TempDir; 2]) -> Side {
    let log = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&log);
    let folder = dirs[1].path().to_owned();
    let settings = LanSettings {
        listen: "127.0.0.1:0".into(),
        peers: Vec::new(),
        discover: None,
        announce: None,
        interval: 30,
    };
    let service = MeshService::start(
        state,
        Vault::open(&folder).unwrap(),
        settings,
        Box::new(move |line| sink.lock().unwrap().push(line.to_owned())),
    )
    .unwrap();
    service.spawn();
    Side {
        service,
        vault: Vault::open(&folder).unwrap(),
        folder,
        log,
        _dirs: dirs,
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
    a.service.try_at(b.service.listening());
    b.service.try_at(a.service.listening());
    until("the note is on both", || b.folder.join(note).exists());
    std::thread::sleep(Duration::from_millis(500));
    (a, b)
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
            assert_eq!(
                text.matches(&format!(" {mark}{step}")).count() >= 1,
                true,
                "{mark}{step}: {text}"
            );
        }
    }
    assert_eq!(conflicts([&a, &b]), 0);
    a.service.stop();
    b.service.stop();
}
