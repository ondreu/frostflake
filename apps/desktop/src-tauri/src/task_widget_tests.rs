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
        self.refresh_as(SHARED, Wish::default())
    }
    fn refresh_as(&self, key: &str, wish: Wish) -> List {
        let mut lists = self.refresh_all(&[(key, wish)]);
        lists.remove(key).unwrap()
    }
    fn refresh_all(&self, wishes: &[(&str, Wish)]) -> BTreeMap<String, List> {
        let wishes = wishes
            .iter()
            .map(|(key, wish)| ((*key).to_owned(), wish.clone()))
            .collect();
        refresh(self.data(), self.data(), TODAY, &wishes)
    }
    fn tick(&self, id: u64, done: bool) -> List {
        self.tick_in(SHARED, id, done)
    }
    fn tick_in(&self, key: &str, id: u64, done: bool) -> List {
        tick(self.data(), self.data(), TODAY, key, id, done)
    }
    fn shown(&self, key: &str) -> List {
        shown(self.data(), self.data(), key)
    }
    fn ask(&self, key: &str, kind: &str, id: u64) -> Opening {
        ask(self.data(), key, kind, id);
        news().open.unwrap()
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
    assert_eq!(phone.shown(SHARED), list);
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
    assert!(phone.shown(SHARED).rows.iter().all(|row| row.done));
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
    let open = phone.ask(SHARED, "task", list.rows[0].id);
    assert_eq!((open.kind.as_str(), &open.vault), ("task", &list.vault));
    assert_eq!(open.task.unwrap().task.path, "Day.md");
    assert_eq!(news().open, None);
    assert_eq!(phone.ask(SHARED, "task", 999).kind, "list");
    let open = phone.ask(SHARED, "add", 0);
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

fn wish(json: &str) -> Wish {
    serde_json::from_str(json).unwrap()
}

/// The rows as a person reads them: groups in brackets, done ones with an `x`.
fn read(list: &List) -> Vec<String> {
    list.rows
        .iter()
        .map(|row| match row.kind.as_str() {
            "group" => format!("[{}{}]", row.word, row.title),
            "heading" => format!("# {}", row.title),
            "check" | "task" => format!("{} {}", if row.done { "x" } else { "-" }, row.title),
            _ => row.title.clone(),
        })
        .collect()
}

#[test]
fn a_list_from_before_the_update_still_works() {
    let phone = Phone::new();
    let note = phone.vault("Notes").join("Day.md");
    fs::write(&note, "- [ ] Milk #task [due:: 2026-12-24]\n").unwrap();
    let id = notebook(phone.data()).unwrap().id;
    let revision = Vault::open(note.parent().unwrap())
        .unwrap()
        .read_note("Day.md")
        .unwrap()
        .revision()
        .to_string();
    // As the version before wrote it.
    let old = format!(
        r#"{{"vault":"{id}","name":"Notes","today":"{TODAY}","rows":[{{"id":7,"done":false,"title":"Milk","due":"2026-12-24","time":"","seen":{{"revision":"{revision}","task":{{"path":"Day.md","line":1,"start_byte":0,"end_byte":35,"status":"open","text":"Milk","due":"2026-12-24","tags":[]}}}}}}],"total":1,"problem":null,"next":7}}"#
    );
    fs::write(phone.data().join("widget-tasks.json"), old).unwrap();
    assert_eq!(read(&phone.shown(SHARED)), ["Milk"]);
    let list = phone.tick(7, true);
    assert_eq!(list.problem, None);
    assert!(fs::read_to_string(&note).unwrap().starts_with("- [x] Milk"));
    fs::write(&note, "- [ ] Milk #task [due:: 2026-12-24]\n").unwrap();
    assert!(phone.refresh().rows[0].id >= 7, "numbers go on");
}

const MANY: &str = "- [ ] Late #task #home [due:: 2026-12-20]\n- [ ] Now #task #work/site [due:: 2026-12-25]\n- [ ] Soon #task #work [due:: 2027-01-01] [priority:: high]\n- [ ] Far #task [due:: 2027-01-02]\n- [ ] Never #task\n- [x] Did #task #work [due:: 2026-12-25] [completion:: 2026-12-25]\n- [x] Did before #task #work [due:: 2026-12-25] [completion:: 2026-12-24]\n";

#[test]
fn a_widget_shows_what_it_was_set_up_for() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::create_dir_all(vault.join("Plans/Deep")).unwrap();
    fs::create_dir_all(vault.join("Plans too")).unwrap();
    fs::write(vault.join("Plans/Many.md"), MANY).unwrap();
    fs::write(vault.join("Plans/Deep/In.md"), "- [ ] Inside #task\n").unwrap();
    fs::write(vault.join("Plans too/Out.md"), "- [ ] Outside #task\n").unwrap();
    let show = |json: &str| read(&phone.refresh_as("4", wish(json)));
    assert_eq!(show(r#"{"show":"today"}"#), ["- Late", "- Now"]);
    assert_eq!(show(r#"{"show":"week"}"#), ["- Late", "- Now", "- Soon"]);
    assert_eq!(
        show(r#"{"show":"open"}"#),
        [
            "- Late",
            "- Now",
            "- Soon",
            "- Far",
            "- Outside",
            "- Inside",
            "- Never"
        ]
    );
    assert_eq!(
        show(r#"{"show":"tag","of":"Work","done":true}"#),
        ["- Now", "- Soon", "[done]", "x Did"]
    );
    assert_eq!(
        show(r#"{"show":"folder","of":"Plans"}"#),
        ["- Late", "- Now", "- Soon", "- Far", "- Inside", "- Never"]
    );
    assert_eq!(
        show(r#"{"show":"open","group":"due","done":true}"#),
        [
            "[overdue]",
            "- Late",
            "[today]",
            "- Now",
            "[week]",
            "- Soon",
            "[later]",
            "- Far",
            "[none]",
            "- Outside",
            "- Inside",
            "- Never",
            "[done]",
            "x Did"
        ]
    );
    let list = phone.refresh_as("4", wish(r#"{"show":"open","group":"due","done":true}"#));
    assert_eq!(list.total, 8, "groups do not count");
}

#[test]
fn two_widgets_have_lists_of_their_own() {
    let phone = Phone::new();
    let first = phone.vault("First");
    let second = phone.vault("Second");
    fs::write(first.join("Day.md"), "- [ ] One #task [due:: 2026-12-25]\n").unwrap();
    fs::write(
        second.join("Day.md"),
        "- [ ] Two #task [due:: 2026-12-25]\n",
    )
    .unwrap();
    let last = notebook(phone.data()).unwrap();
    let (other, last, left) = if last.name == "First" {
        ("Second", "- One", first.join("Day.md"))
    } else {
        ("First", "- Two", second.join("Day.md"))
    };
    let id = Registry::new(phone.data().to_path_buf())
        .list()
        .into_iter()
        .find(|vault| vault.name == other)
        .unwrap()
        .id;
    let wishes = [
        (SHARED, Wish::default()),
        (
            "8",
            Wish {
                vault: id,
                ..Wish::default()
            },
        ),
    ];
    let lists = phone.refresh_all(&wishes);
    assert_eq!(read(&lists[SHARED]), [last]);
    assert_ne!(read(&lists["8"]), [last]);
    let list = phone.tick_in("8", lists["8"].rows[0].id, true);
    assert!(list.rows[0].done);
    assert!(fs::read_to_string(left).unwrap().starts_with("- [ ]"));
    assert_eq!(read(&phone.shown(SHARED)), [last]);
    // Its widget is taken off the home screen: nothing of it stays behind.
    phone.refresh_all(&wishes[..1]);
    assert!(!phone.data().join("widget-8.json").exists());
    assert!(phone.data().join("widget-tasks.json").exists());
}

#[test]
fn nothing_private_stays_when_the_notebook_is_gone() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::write(vault.join("Day.md"), DAILY).unwrap();
    let id = notebook(phone.data()).unwrap().id;
    let own = Wish {
        kind: "note".into(),
        path: "Day.md".into(),
        vault: id,
        ..Wish::default()
    };
    let wishes = [(SHARED, Wish::default()), ("5", own)];
    assert!(
        phone
            .refresh_all(&wishes)
            .values()
            .all(|list| !list.rows.is_empty())
    );
    let bare = |list: &List, problem: &str| {
        assert_eq!(list.problem.as_deref(), Some(problem));
        let json = serde_json::to_string(list).unwrap();
        assert!(!json.contains("Milk") && !json.contains("Call"), "{json}");
        assert!(list.title.is_empty());
    };
    let away = phone.data().join("away");
    fs::rename(&vault, &away).unwrap();
    // Even before anything reads the notebook again.
    bare(&phone.shown("5"), "vault_away");
    bare(&phone.shown(SHARED), "vault_away");
    let lists = phone.refresh_all(&wishes);
    bare(&lists["5"], "vault_away");
    bare(&lists[SHARED], "no_vault");
    let kept = fs::read_to_string(phone.data().join("widget-5.json")).unwrap();
    assert!(!kept.contains("Milk"));
    fs::rename(&away, &vault).unwrap();
    assert!(!phone.refresh_all(&wishes)["5"].rows.is_empty());
    fs::write(phone.data().join(crate::vaults::FILE), "{\"vaults\":[]}").unwrap();
    bare(&phone.shown("5"), "vault_gone");
}

#[test]
fn a_notebook_that_cannot_be_read_leaves_no_old_words() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::write(vault.join("Day.md"), DAILY).unwrap();
    assert!(!phone.refresh().rows.is_empty());
    fs::create_dir_all(vault.join(".frostflake")).unwrap();
    fs::write(vault.join(".frostflake/tasks.json"), "{ broken").unwrap();
    let list = phone.refresh();
    assert_eq!(list.problem.as_deref(), Some("not_read"));
    assert!(list.rows.is_empty());
}

const LIST: &str = "---\ntags: [x]\n---\n# Packing\n\nFor **two** [[People/Eva|nights]].\r\n\n- [ ] Socks\n  - [x] Wool\n  * [ ] Cotton\n- [ ] Call Eva #task [due:: 2026-12-26]\n- [-] Skis\n- plain\n1. [ ] Ordered\n\n## Later\n- [ ] Socks\nend";

fn packing(phone: &Phone, done: bool) -> (PathBuf, List) {
    let note = phone.vault("Notes").join("Packing.md");
    fs::write(&note, LIST).unwrap();
    let list = phone.refresh_as(
        "3",
        Wish {
            kind: "note".into(),
            path: "Packing.md".into(),
            done,
            ..Wish::default()
        },
    );
    (note, list)
}

#[test]
fn a_note_is_shown_line_by_line() {
    let phone = Phone::new();
    let (_, list) = packing(&phone, true);
    assert_eq!(list.title, "Packing");
    assert_eq!(
        read(&list),
        [
            "For two nights.",
            "- Socks",
            "x Wool",
            "- Cotton",
            "- Call Eva",
            "Skis",
            "\u{2022} plain",
            "- Ordered",
            "# Later",
            "- Socks",
            "end"
        ]
    );
    assert_eq!(list.rows[2].level, 1);
    assert!(list.rows[5].done, "given up, and without a box to tick");
    assert_eq!(list.total, 11);
    let (_, list) = packing(&phone, false);
    assert_eq!(list.total, 9);
}

#[test]
fn a_plain_checkbox_changes_one_byte() {
    let phone = Phone::new();
    let (note, list) = packing(&phone, true);
    let id = |words: &str| list.rows.iter().find(|row| row.title == words).unwrap().id;
    assert_eq!(phone.tick_in("3", id("Cotton"), true).problem, None);
    let now = LIST.replace("* [ ] Cotton", "* [x] Cotton");
    assert_eq!(fs::read_to_string(&note).unwrap(), now);
    // Drawn before the note changed: the numbers still work, both ways.
    let after = phone.tick_in("3", id("Wool"), false);
    assert_eq!(after.problem, None);
    assert_eq!(after.rows.len(), 11, "also two that say the same");
    let now = now.replace("- [x] Wool", "- [ ] Wool");
    assert_eq!(fs::read_to_string(&note).unwrap(), now);
    // A task is finished as everywhere else, with its date.
    let after = phone.tick_in("3", id("Call Eva"), true);
    assert_eq!(after.rows.len(), 11);
    let now = now.replace(
        "- [ ] Call Eva #task [due:: 2026-12-26]",
        "- [x] Call Eva #task [due:: 2026-12-26] [completion:: 2026-12-25]",
    );
    assert_eq!(fs::read_to_string(&note).unwrap(), now);
    // The second of the two is ticked, although lines above it grew.
    let socks = after.rows.iter().rfind(|row| row.title == "Socks").unwrap();
    assert_eq!(phone.tick_in("3", socks.id, true).problem, None);
    let now = now.replace("- [ ] Socks\nend", "- [x] Socks\nend");
    assert_eq!(fs::read_to_string(&note).unwrap(), now);
}

#[test]
fn a_checkbox_that_changed_meanwhile_is_left_alone() {
    let phone = Phone::new();
    let (note, list) = packing(&phone, true);
    let id = list.rows[3].id;
    let changed = LIST.replace("Cotton", "Silk");
    fs::write(&note, &changed).unwrap();
    let list = phone.tick_in("3", id, true);
    assert_eq!(list.problem.as_deref(), Some("task_changed"));
    assert_eq!(read(&list)[3], "- Silk");
    assert_eq!(fs::read_to_string(&note).unwrap(), changed);
    fs::remove_file(&note).unwrap();
    let list = phone.tick_in("3", list.rows[3].id, true);
    assert_eq!(list.problem.as_deref(), Some("note_gone"));
    assert!(list.rows.is_empty() && list.title.is_empty());
    assert!(!note.exists(), "never made again");
    assert_eq!(phone.ask("3", "note", 0).kind, "list");
}

#[test]
fn today_s_note_is_shown_and_never_made_by_looking() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    let daily = Wish {
        kind: "daily".into(),
        ..Wish::default()
    };
    let list = phone.refresh_as("2", daily.clone());
    assert_eq!(list.problem.as_deref(), Some("no_day"));
    assert_eq!(fs::read_dir(&vault).unwrap().count(), 0);
    assert_eq!(phone.ask("2", "note", 0).kind, "daily");
    // The folder and name the app uses for this notebook.
    let id = notebook(phone.data()).unwrap().id;
    crate::captures::keep_settings(
        phone.data(),
        Some(id),
        serde_json::from_str(r#"{"daily":{"folder":"Journal","format":"YYYYMMDD","template":null,"carryOver":false}}"#).unwrap(),
    )
    .unwrap();
    fs::create_dir_all(vault.join("Journal")).unwrap();
    fs::write(
        vault.join("Journal/20261225.md"),
        "Slept well.\n\n- [ ] Tea\n",
    )
    .unwrap();
    let list = phone.refresh_as("2", daily);
    assert_eq!(read(&list), ["Slept well.", "- Tea"]);
    assert_eq!(list.problem, None);
    let open = phone.ask("2", "note", 0);
    assert_eq!(open.path.as_deref(), Some("Journal/20261225.md"));
}

#[test]
fn shortcuts_open_their_notes() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::write(vault.join("Plan.md"), "a\n").unwrap();
    fs::write(
        vault.join("202612240905.md"),
        "---\ntitle: A thought\n---\n",
    )
    .unwrap();
    let list = phone.refresh_as(
        "6",
        wish(r#"{"kind":"notes","paths":["202612240905.md","Gone.md","Plan.md"]}"#),
    );
    assert_eq!(titles(&list), ["A thought", "Gone", "Plan"]);
    assert_eq!(list.rows[1].kind, "gone");
    let open = phone.ask("6", "note", list.rows[2].id);
    assert_eq!(
        (open.kind.as_str(), open.path.as_deref()),
        ("note", Some("Plan.md"))
    );
    assert_eq!(phone.ask("6", "note", list.rows[1].id).kind, "list");
    let none = phone.refresh_as("6", wish(r#"{"kind":"notes"}"#));
    assert_eq!(none.problem.as_deref(), Some("not_set"));
}

#[test]
fn a_setup_offers_what_is_there_and_keeps_nothing() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::create_dir_all(vault.join("Plans/Deep")).unwrap();
    fs::create_dir_all(vault.join(".frostflake")).unwrap();
    fs::write(vault.join("Plans/Deep/Many.md"), MANY).unwrap();
    fs::write(vault.join("Zoo.md"), "z\n").unwrap();
    fs::write(
        vault.join("202612240905.md"),
        "---\ntitle: A thought\n---\n",
    )
    .unwrap();
    fs::write(
        vault.join(".frostflake/pinned.json"),
        r#"{"pinned":["Zoo.md"]}"#,
    )
    .unwrap();
    let ask = |kind: &str, words: &str| choices(phone.data(), phone.data(), "", kind, words);
    let names = |words: &str| -> Vec<String> {
        ask("notes", words)
            .notes
            .into_iter()
            .map(|note| note.name)
            .collect()
    };
    assert_eq!(names(""), ["Zoo", "A thought", "Many"]);
    assert!(ask("notes", "").notes[0].pinned);
    assert_eq!(names("thought"), ["A thought"]);
    let places = ask("places", "").places;
    assert!(places.tags.contains("home") && places.tags.contains("work/site"));
    assert_eq!(Vec::from_iter(places.folders), ["Plans", "Plans/Deep"]);
    let list = preview(
        phone.data(),
        phone.data(),
        TODAY,
        &wish(r#"{"show":"open"}"#),
    );
    assert_eq!(list.total, 5);
    assert!(!phone.data().join("widget-tasks.json").exists());
}

#[test]
fn a_task_in_two_groups_is_ticked_in_both() {
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    fs::write(vault.join("A.md"), "- [ ] Both #task #a #b\n").unwrap();
    let list = phone.refresh_as("9", wish(r#"{"show":"open","group":"tag"}"#));
    let twice: Vec<_> = list.rows.iter().filter(|row| row.kind == "task").collect();
    assert!(twice.len() >= 2 && twice[0].id != twice[1].id, "{list:?}");
    let list = phone.tick_in("9", twice[1].id, true);
    assert!(
        list.rows
            .iter()
            .filter(|row| row.kind == "task")
            .all(|row| row.done)
    );
    let again = list.rows.iter().rfind(|row| row.kind == "task").unwrap().id;
    assert_eq!(phone.tick_in("9", again, false).problem, None);
    assert_eq!(
        fs::read_to_string(vault.join("A.md")).unwrap(),
        "- [ ] Both #task #a #b\n"
    );
}

#[derive(Deserialize)]
struct Parity {
    today: String,
    tasks: Vec<QueryTask>,
    groups: BTreeMap<String, Vec<(String, String, Vec<String>)>>,
    shows: BTreeMap<String, Vec<String>>,
    colors: Vec<(String, String, Option<String>, String)>,
}

/// The same file as in `packages/ui/tests/widget-parity.test.ts`.
#[test]
fn groups_and_colours_are_those_of_the_app() {
    let parity: Parity = serde_json::from_str(include_str!(
        "../../../../packages/ui/tests/widget-parity.json"
    ))
    .unwrap();
    let settings = TaskSettings::default();
    for (by, wanted) in &parity.groups {
        let mut tasks: Vec<SeenTask> = parity
            .tasks
            .iter()
            .map(|task| SeenTask {
                revision: String::new(),
                task: task.clone(),
            })
            .collect();
        order(&mut tasks);
        let found: Vec<_> = grouped(tasks, by, &parity.today, &settings, |path| {
            pkm_retrieval::task_api::note_title(path).to_owned()
        })
        .into_iter()
        .map(|(word, title, tasks)| {
            let texts = tasks.into_iter().map(|seen| seen.task.text).collect();
            (word, title, texts)
        })
        .collect();
        assert_eq!(&found, wanted, "{by}");
    }
    let phone = Phone::new();
    let vault = phone.vault("Notes");
    for task in &parity.tasks {
        let mut line = format!("- [ ] {} #task", task.text);
        for tag in &task.tags {
            line += &format!(" {tag}");
        }
        if let Some(due) = &task.due {
            line += &format!(" [due:: {due}]");
        }
        let path = vault.join(&task.path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let before = fs::read_to_string(&path).unwrap_or_default();
        fs::write(path, format!("{before}{line}\n")).unwrap();
    }
    for (show, wanted) in &parity.shows {
        let (show, of) = show.split_once(' ').unwrap_or((show, ""));
        let wish = Wish {
            show: show.into(),
            of: of.into(),
            ..Wish::default()
        };
        let lists = BTreeMap::from([("1".to_owned(), wish)]);
        let list = &refresh(phone.data(), phone.data(), &parity.today, &lists)["1"];
        let mut found = titles(list);
        found.sort_unstable();
        assert_eq!(&found, wanted, "{show} {of}");
    }
    for (name, icon, color, wanted) in &parity.colors {
        let found = widget_notes::type_color(name, icon, color.as_deref());
        assert_eq!(found, wanted, "{name}");
    }
}
