//! Ticking a task that a list showed a while ago, as the phone's home screen
//! widget does: the same planner and write as every other task edit, and
//! nothing written when it is not certain which task was meant.

use std::fs;

use pkm_core::tasks_query::QueryTask;
use pkm_vault_fs::{SeenTask, Vault};

const TODAY: &str = "2026-12-25";
const NOTE: &str = "\u{feff}# Plan\r\n\r\ncaf\u{e9} \u{1f600}\r\n- [ ] Milk #task [due:: 2026-12-24] ^m\r\n- [ ] Post #task \u{1f4c5} 2026-12-25\r\ntail without newline";

struct Phone {
    root: tempfile::TempDir,
    vault: Vault,
}

impl Phone {
    fn with(source: &str) -> Self {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("Plan.md"), source).unwrap();
        let vault = Vault::open(root.path()).unwrap();
        Self { root, vault }
    }
    fn seen(&self, text: &str) -> SeenTask {
        let filter = self.vault.task_filter().unwrap();
        let hits = self.vault.index_tasks(Some(&filter)).unwrap();
        let hit = hits
            .into_iter()
            .find(|hit| hit.task.text.starts_with(text))
            .unwrap();
        SeenTask {
            revision: hit.revision,
            task: hit.task,
        }
    }
    fn note(&self) -> String {
        fs::read_to_string(self.root.path().join("Plan.md")).unwrap()
    }
    fn write(&self, source: &str) {
        fs::write(self.root.path().join("Plan.md"), source).unwrap();
    }
}

#[test]
fn a_tick_changes_the_line_and_no_other_byte() {
    let phone = Phone::with(NOTE);
    let seen = phone.seen("Milk");
    let receipt = phone.vault.edit_seen_task(&seen, "done", TODAY).unwrap();
    assert_eq!(receipt.unwrap().status, "done");
    let ticked = NOTE.replace(
        "- [ ] Milk #task [due:: 2026-12-24] ^m",
        "- [x] Milk #task [due:: 2026-12-24] [completion:: 2026-12-25] ^m",
    );
    assert_eq!(phone.note(), ticked);
    // Ticked again from the old list, the task it means is no longer there.
    let again = phone.vault.edit_seen_task(&seen, "done", TODAY).unwrap();
    assert!(again.is_none());
    assert_eq!(phone.note(), ticked);
    let back = phone.seen("Milk");
    phone.vault.edit_seen_task(&back, "open", TODAY).unwrap();
    assert_eq!(phone.note(), NOTE);
}

#[test]
fn a_task_that_moved_is_found_by_its_words() {
    let phone = Phone::with(NOTE);
    let seen = phone.seen("Post");
    let changed = NOTE.replace(
        "# Plan\r\n",
        "# Plan\r\n\r\nNew words above.\r\n- [ ] Other\r\n",
    );
    phone.write(&changed);
    let receipt = phone.vault.edit_seen_task(&seen, "done", TODAY).unwrap();
    assert!(receipt.is_some());
    assert_eq!(
        phone.note(),
        changed.replace(
            "- [ ] Post #task \u{1f4c5} 2026-12-25",
            "- [x] Post #task [due:: 2026-12-25] [completion:: 2026-12-25]"
        )
    );
}

#[test]
fn a_task_with_text_under_it_is_found_after_it_moved() {
    let note = "# Plan\n\n- [ ] Hull #task\n    Use grain 120.\n";
    let phone = Phone::with(note);
    let seen = phone.seen("Hull");
    let changed = note.replace("# Plan\n", "# Plan\n\nNew words above.\n");
    phone.write(&changed);
    let receipt = phone.vault.edit_seen_task(&seen, "done", TODAY).unwrap();
    assert!(receipt.is_some());
    assert!(phone.note().contains("- [x] Hull"));
    assert!(phone.note().ends_with("    Use grain 120.\n"));
}

#[test]
fn a_task_that_is_not_certain_is_left_alone() {
    // It says something else now.
    let phone = Phone::with(NOTE);
    let seen = phone.seen("Milk");
    let changed = NOTE.replace("Milk", "Milk and bread");
    phone.write(&changed);
    let tick = |phone: &Phone, seen: &SeenTask| phone.vault.edit_seen_task(seen, "done", TODAY);
    assert!(tick(&phone, &seen).unwrap().is_none());
    assert_eq!(phone.note(), changed);

    // Two say the same since the list was made.
    let twice = NOTE.replace(
        "\r\ntail",
        "\r\n- [ ] Milk #task [due:: 2026-12-24] ^m\r\ntail",
    );
    phone.write(&twice);
    assert!(tick(&phone, &seen).unwrap().is_none());
    assert_eq!(phone.note(), twice);

    // One of two is left: it may be the other one.
    let twins = Phone::with("- [ ] Call #task\n\n- [ ] Call #task\n");
    let seen = twins.seen("Call");
    twins.write("\n- [ ] Call #task\n");
    assert!(tick(&twins, &seen).unwrap().is_none());
    // In the version of the list its place is enough.
    twins.write("- [ ] Call #task\n\n- [ ] Call #task\n");
    assert!(tick(&twins, &seen).unwrap().is_some());
    assert_eq!(
        twins.note(),
        "- [x] Call #task [completion:: 2026-12-25]\n\n- [ ] Call #task\n"
    );

    // The note is gone.
    let phone = Phone::with(NOTE);
    let seen = phone.seen("Milk");
    fs::remove_file(phone.root.path().join("Plan.md")).unwrap();
    assert!(tick(&phone, &seen).unwrap().is_none());
    assert!(!phone.root.path().join("Plan.md").exists());
}

#[test]
fn a_repeating_task_gets_its_next_line_in_the_same_write() {
    let phone =
        Phone::with("- [ ] Water #task [due:: 2026-12-25] [repeat:: every week]\r\nend\r\n");
    let seen = phone.seen("Water");
    let receipt = phone.vault.edit_seen_task(&seen, "done", TODAY).unwrap();
    assert!(receipt.unwrap().next_line.is_some());
    let note = phone.note();
    let lines: Vec<&str> = note.split("\r\n").collect();
    assert_eq!(lines.len(), 4, "{note:?}");
    assert!(lines[0].starts_with("- [x] Water"), "{note:?}");
    assert!(lines[1].starts_with("- [ ] Water") && lines[1].contains("2027-01-01"));
    assert_eq!(&lines[2..], ["end", ""]);
}

#[test]
fn a_task_of_another_path_is_never_taken_for_this_one() {
    let phone = Phone::with(NOTE);
    let mut seen = phone.seen("Milk");
    seen.task = QueryTask {
        path: "Other.md".into(),
        ..seen.task
    };
    assert!(
        phone
            .vault
            .edit_seen_task(&seen, "done", TODAY)
            .unwrap()
            .is_none()
    );
    assert_eq!(phone.note(), NOTE);
}
