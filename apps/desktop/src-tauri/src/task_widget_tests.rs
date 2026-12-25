use std::{fs, path::PathBuf};

use super::*;
use crate::vaults::VaultKind;

const TODAY: &str = "2026-12-25";
const DAILY: &str = "# Day\r\n\r\n- [ ] Milk #task [due:: 2026-12-24]\r\n- [ ] **Call** [[People/Eva|Eva]] #task #phone \u{1f4c5} 2026-12-25 ^c\r\n- [ ] Later #task [due:: 2026-12-26]\r\n- [x] Done #task [due:: 2026-12-20]\r\n- [-] Dropped #task [due:: 2026-12-20]\r\n- [ ] No date #task\r\n- [ ] A checkbox [due:: 2026-12-20]\r\nend";

/// The statics are the process's: one test at a time.
static ALONE: Mutex<()> = Mutex::new(());

struct Phone {
    dir: tempfile::TempDir,
    _alone: std::sync::MutexGuard<'static, ()>,
}

impl Phone {
    fn new() -> Self {
        let _alone = lock(&ALONE);
        news();
        Self {
            dir: tempfile::tempdir().unwrap(),
            _alone,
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
    fn refresh(&self) -> List {
        refresh(self.data(), self.data(), TODAY)
    }
    fn tick(&self, id: u64, done: bool) -> List {
        tick(self.data(), self.data(), TODAY, id, done)
    }
}

fn titles(list: &List) -> Vec<&str> {
    list.rows.iter().map(|row| row.title.as_str()).collect()
}

#[test]
fn the_list_has_open_tasks_due_today_and_before() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::write(vault.join("Day.md"), DAILY).unwrap();
    fs::write(
        vault.join("A.md"),
        "- [/] Started #task [due:: 2026-12-24] [priority:: high]\n",
    )
    .unwrap();
    let list = phone.refresh();
    assert_eq!(titles(&list), ["Started", "Milk", "Call Eva"]);
    assert_eq!((list.total, &list.problem), (3, &None));
    assert_eq!((list.name.as_str(), list.today.as_str()), ("Notes", TODAY));
    assert_eq!(list.rows[1].due, "2026-12-24");
    // The widget draws the same list without reading the notebook again.
    assert_eq!(shown(phone.data()), list);
    // Making it wrote nothing in the notebook.
    let names: Vec<_> = fs::read_dir(&vault).unwrap().flatten().collect();
    assert_eq!(names.len(), 2, "{names:?}");
    assert_eq!(fs::read_to_string(vault.join("Day.md")).unwrap(), DAILY);
}

#[test]
fn ticks_change_their_lines_only_and_can_be_taken_back() {
    let phone = Phone::new();
    let note = phone.vault("Notes").join("Day.md");
    fs::write(&note, DAILY).unwrap();
    let list = phone.refresh();
    let (milk, call) = (list.rows[0].id, list.rows[1].id);

    let list = phone.tick(milk, true);
    assert_eq!(list.problem, None);
    assert_eq!(titles(&list), ["Milk", "Call Eva"], "the row stays");
    assert!(list.rows[0].done && !list.rows[1].done);
    let ticked = DAILY.replace(
        "- [ ] Milk #task [due:: 2026-12-24]",
        "- [x] Milk #task [due:: 2026-12-24] [completion:: 2026-12-25]",
    );
    assert_eq!(fs::read_to_string(&note).unwrap(), ticked);
    assert!(news().ticked, "the page is told");
    assert!(!news().ticked, "once");

    // The other row was drawn before the note changed: its number still works.
    let list = phone.tick(call, true);
    assert_eq!(list.problem, None);
    assert!(
        fs::read_to_string(&note)
            .unwrap()
            .contains("- [x] **Call**")
    );
    // The second of two quick taps does nothing.
    let after = fs::read(&note).unwrap();
    assert_eq!(phone.tick(call, true), list);
    assert_eq!(fs::read(&note).unwrap(), after);

    let list = phone.tick(milk, false);
    assert!(!list.rows[0].done);
    assert!(
        fs::read_to_string(&note)
            .unwrap()
            .contains("- [ ] Milk #task [due:: 2026-12-24]\r\n")
    );
    // A new list leaves out what is done.
    assert_eq!(titles(&phone.refresh()), ["Milk"]);
}

#[test]
fn a_tick_keeps_the_version_before_it() {
    let phone = Phone::new();
    let note = phone.vault("Notes").join("Day.md");
    fs::write(&note, DAILY).unwrap();
    let id = phone.refresh().rows[0].id;
    phone.tick(id, true);
    let known = notebook(phone.data()).unwrap();
    // As after a save in the app: the note can go back to how it was.
    let versions = pkm_vault_fs::snapshot_root(phone.data(), &known.id);
    assert!(fs::read_dir(versions).unwrap().next().is_some());
}

#[test]
fn a_task_changed_meanwhile_is_not_ticked() {
    let phone = Phone::new();
    let note = phone.vault("Notes").join("Day.md");
    fs::write(&note, DAILY).unwrap();
    let id = phone.refresh().rows[0].id;
    let changed = DAILY.replace("Milk", "Milk and bread");
    fs::write(&note, &changed).unwrap();
    let list = phone.tick(id, true);
    assert_eq!(list.problem.as_deref(), Some("task_changed"));
    assert_eq!(titles(&list), ["Milk and bread", "Call Eva"]);
    assert_eq!(fs::read_to_string(&note).unwrap(), changed);
    assert!(
        list.rows.iter().all(|row| row.id != id),
        "its number is gone"
    );
    assert!(!news().ticked);
    // A widget drawn from the older list taps a number nothing has any more.
    assert_eq!(phone.tick(id, true).problem, None);
    assert_eq!(fs::read_to_string(&note).unwrap(), changed);
}

#[test]
fn a_tick_goes_to_the_notebook_of_the_list() {
    let phone = Phone::new();
    let first = phone.vault("First").join("Day.md");
    fs::write(&first, DAILY).unwrap();
    let id = phone.refresh().rows[0].id;
    // Another notebook with the same note is opened in the app.
    let second = phone.vault("Second").join("Day.md");
    fs::write(&second, DAILY).unwrap();
    phone.tick(id, true);
    assert_eq!(fs::read_to_string(&second).unwrap(), DAILY);
    assert_ne!(fs::read_to_string(&first).unwrap(), DAILY);
}

#[test]
fn a_notebook_that_may_not_be_written_is_left_alone() {
    let phone = Phone::new();
    let note = phone.vault("Notes").join("Day.md");
    fs::write(&note, DAILY).unwrap();
    let id = phone.refresh().rows[0].id;
    let file = phone.data().join(crate::vaults::FILE);
    let locked = fs::read_to_string(&file)
        .unwrap()
        .replace("\"writable\": true", "\"writable\": false")
        .replace("\"writable\":true", "\"writable\":false");
    fs::write(&file, locked).unwrap();
    let list = phone.tick(id, true);
    assert_eq!(fs::read_to_string(&note).unwrap(), DAILY);
    assert_eq!(list.problem.as_deref(), Some("no_vault"));
    assert!(list.rows.is_empty());
}

#[test]
fn a_repeating_task_and_an_object_are_ticked_too() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::write(
        vault.join("Day.md"),
        "- [ ] Water #task [due:: 2026-12-25] [repeat:: every week]\nend\n",
    )
    .unwrap();
    let object = "---\ntype: Task\nstatus: open\ndue: 2026-12-25\nother: kept\n---\n\nWords.\n";
    fs::write(vault.join("Fix the roof.md"), object).unwrap();
    let list = phone.refresh();
    assert_eq!(titles(&list), ["Water", "Fix the roof"]);
    for id in [list.rows[0].id, list.rows[1].id] {
        assert_eq!(phone.tick(id, true).problem, None);
    }
    assert!(shown(phone.data()).rows.iter().all(|row| row.done));
    let water = fs::read_to_string(vault.join("Day.md")).unwrap();
    assert!(water.contains("- [x] Water") && water.contains("[due:: 2027-01-01]"));
    let roof = fs::read_to_string(vault.join("Fix the roof.md")).unwrap();
    assert!(roof.contains("status: Done"), "{roof}");
    assert!(roof.contains("other: kept"), "{roof}");
    assert!(roof.ends_with("---\n\nWords.\n"), "{roof}");
    assert!(phone.refresh().rows.is_empty());
}

#[test]
fn without_a_notebook_the_widget_says_so() {
    let phone = Phone::new();
    assert_eq!(phone.refresh().problem.as_deref(), Some("no_vault"));
    assert_eq!(phone.tick(1, true).problem.as_deref(), Some("no_vault"));
}

#[test]
fn the_app_opens_what_was_tapped_once() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::write(vault.join("Day.md"), DAILY).unwrap();
    let list = phone.refresh();
    ask(phone.data(), "task", list.rows[0].id);
    let open = news().open.unwrap();
    assert_eq!((open.kind.as_str(), &open.vault), ("task", &list.vault));
    assert_eq!(open.task.unwrap().task.path, "Day.md");
    assert_eq!(news().open, None);
    ask(phone.data(), "task", 999);
    assert_eq!(news().open.unwrap().kind, "list");
    ask(phone.data(), "add", 0);
    let open = news().open.unwrap();
    assert_eq!((open.kind.as_str(), open.task), ("add", None));
}

#[test]
fn long_lists_are_cut_and_counted() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let lines: String = (0..MOST + 7)
        .map(|at| format!("- [ ] Task {at} #task [due:: 2026-12-25]\n"))
        .collect();
    fs::write(vault.join("Many.md"), lines).unwrap();
    let list = phone.refresh();
    assert_eq!((list.rows.len(), list.total), (MOST, MOST + 7));
}

#[test]
fn titles_are_plain_words() {
    let of = |text: &str| {
        title(&QueryTask {
            text: text.into(),
            ..QueryTask::default()
        })
    };
    assert_eq!(
        of("Read [[Books/Dune.md]] and [this](https://a.b) `now` #x ^id"),
        "Read Dune and this now"
    );
    assert_eq!(of("a [box] and [[broken"), "a [box] and [[broken");
    assert_eq!(of("#only"), "Untitled task");
    assert_eq!(of("caf\u{e9} \u{1f600} ==hot=="), "caf\u{e9} \u{1f600} hot");
}
