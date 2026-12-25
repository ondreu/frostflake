//! An hour of two people typing in one long note: what the devices keep must
//! not grow with every second of it, and nothing they wrote may go missing.

use std::fs;

use pkm_mesh::{RecoveryKit, connect};
use pkm_mesh_native::state::{DEFAULT_LOG_BUDGET, MeshState};
use pkm_vault_fs::Vault;

const NOTE: &str = "Long.md";
/// One save a second on each device.
const HOUR: usize = 3600;

struct Side {
    state: MeshState,
    vault: Vault,
    folder: tempfile::TempDir,
    _dir: tempfile::TempDir,
    words: usize,
}

impl Side {
    fn read(&self) -> String {
        fs::read_to_string(self.folder.path().join(NOTE)).unwrap()
    }

    /// Types the next word behind the last one, in this side's own sentence,
    /// and saves.
    fn types(&mut self, mark: &str) {
        let text = self.read();
        // A new paragraph's worth goes over the old one, as real writing
        // corrects itself; the note stays about as long as it was.
        let word = format!("{mark}{:04}", self.words);
        let start = text.find(&format!("[{mark}]")).expect("my place is gone");
        let end = start + text[start..].find('\n').unwrap();
        let next = if self.words.is_multiple_of(60) {
            format!("{}[{mark}] {word}{}", &text[..start], &text[end..])
        } else {
            format!("{} {word}{}", &text[..end], &text[end..])
        };
        self.words += 1;
        fs::write(self.folder.path().join(NOTE), next).unwrap();
        self.state.reconcile(&self.vault).unwrap();
    }

    /// The words since this side last began its sentence anew.
    fn expected(&self, mark: &str) -> String {
        let from = (self.words - 1) / 60 * 60;
        let words: Vec<String> = (from..self.words)
            .map(|n| format!("{mark}{n:04}"))
            .collect();
        format!("[{mark}] {}\n", words.join(" "))
    }
}

fn meet(a: &mut Side, b: &mut Side) {
    connect(&mut a.state.device, &mut b.state.device, None).unwrap();
    for side in [a, b] {
        side.state.reconcile(&side.vault).unwrap();
        // The service does this every round.
        side.state.flush().unwrap();
    }
}

fn no_conflict_and_nothing_lost(a: &Side, b: &Side) {
    assert!(a.state.device.replica.pending_conflicts().is_empty());
    let text = a.read();
    assert_eq!(text, b.read(), "two devices show different notes");
    for (side, mark) in [(a, "a"), (b, "b")] {
        assert!(text.contains(&side.expected(mark)), "{mark} lost words");
    }
}

fn log_bytes(side: &Side) -> usize {
    side.state.device.bytes().len()
}

#[test]
fn an_hour_of_typing_together_stays_small() {
    let root = RecoveryKit::generate().root_key("pass");
    let filler = "Some words that nobody touches in this whole hour of writing.\n\n";
    let note = format!("[a]\n\n{0}[b]\n\n{0}", filler.repeat(25_000 / filler.len()));
    let side = |state: MeshState, dir| {
        let folder = tempfile::tempdir().unwrap();
        let vault = Vault::open(folder.path()).unwrap();
        Side {
            state,
            vault,
            folder,
            _dir: dir,
            words: 0,
        }
    };
    let (dir_a, dir_b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let mut a = MeshState::create_first(dir_a.path(), &root, "Desktop").unwrap();
    let create = a.device.roster.create_op().clone();
    let b = MeshState::create_joining(dir_b.path(), create).unwrap();
    a.device.approve(b.device.member_key(), "Laptop").unwrap();
    let (mut a, mut b) = (side(a, dir_a), side(b, dir_b));
    fs::write(a.folder.path().join(NOTE), &note).unwrap();
    a.state.reconcile(&a.vault).unwrap();
    meet(&mut a, &mut b);

    let started = std::time::Instant::now();
    let (mut most_log, mut most_resident) = (0, 0);
    for second in 0..HOUR {
        // Both save before either hears of the other, so the changes cross
        // every single time: the history that merges worst.
        a.types("a");
        b.types("b");
        meet(&mut a, &mut b);
        if second % 100 == 0 {
            no_conflict_and_nothing_lost(&a, &b);
        }
        most_log = most_log.max(log_bytes(&a));
        if second % 20 == 0 {
            // Looks at every version, so not every second.
            most_resident = most_resident.max(a.state.device.replica.resident_content_bytes());
        }
    }
    no_conflict_and_nothing_lost(&a, &b);
    let took = started.elapsed();

    // Both go on for a while without each other, and both clean up.
    a.state.compact().unwrap();
    b.state.compact().unwrap();
    for _ in 0..100 {
        a.types("a");
        b.types("b");
    }
    a.state.compact().unwrap();
    b.state.compact().unwrap();
    let kept = a.state.device.replica.resident_content_bytes();
    let log = log_bytes(&a);
    // Metadata alone: the same log without any bytes of the note.
    let entries = a.state.device.replica.all_entries_in_order().len();
    let each = (log - kept) / entries;
    let listed = a.state.device.replica.note_versions(NOTE).len();
    meet(&mut a, &mut b);
    no_conflict_and_nothing_lost(&a, &b);
    println!(
        "{entries} versions in {took:?}; log at most {most_log}, bytes in memory at most \
         {most_resident}; after cleaning up {kept} bytes of {} versions, log {log}, {each} \
         per version; {listed} in the history",
        kept / note.len()
    );

    // Between two clean-ups the log grows to its budget and one round more.
    let round = 4 * note.len();
    assert!(most_log <= DEFAULT_LOG_BUDGET + round, "{most_log}");
    assert!(
        most_resident <= DEFAULT_LOG_BUDGET + round,
        "{most_resident}"
    );
    // What stays for good of the note itself, whatever the number of saves.
    assert!(kept <= 90 * note.len(), "{} copies", kept / note.len());
    // A version nobody needs any more keeps only what names and signs it.
    assert!(each <= 512, "{each} bytes for each version");
    assert!(listed <= 80, "{listed} versions in the history");
    // Every one that is listed can be read, and at once: it took minutes while
    // each version without its bytes was looked up through all before it.
    let reading = std::time::Instant::now();
    for version in a.state.device.replica.note_versions(NOTE) {
        let bytes = a
            .state
            .device
            .replica
            .read_note_version(NOTE, &version.revision);
        assert_eq!(bytes.expect("listed and gone").len() as u64, version.size);
    }
    assert!(reading.elapsed().as_secs() < 10, "{:?}", reading.elapsed());

    // A restart before anything else is written. Bytes a peer sent again for a
    // merge are only in memory, so the note may wait for them: what is on the
    // disk stays, nobody is asked, and writing goes on from there.
    let text = a.read();
    let Side {
        state,
        vault,
        folder,
        _dir,
        words,
    } = a;
    drop(state);
    let state = MeshState::open(_dir.path()).unwrap();
    let mut a = Side {
        state,
        vault,
        folder,
        _dir,
        words,
    };
    a.state.reconcile(&a.vault).unwrap();
    assert_eq!(a.read(), text);
    assert!(a.state.device.replica.pending_conflicts().is_empty());
    a.types("a");
    b.types("b");
    meet(&mut a, &mut b);
    meet(&mut a, &mut b);
    no_conflict_and_nothing_lost(&a, &b);
}
