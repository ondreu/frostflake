//! The lists on the phone's home screen: tasks, the daily note, one chosen
//! note, and shortcuts to notes. They are made without the app's page, and with
//! the app closed.
//!
//! Every widget has a list of its own in the app's private data, made the way
//! it was set up ([`Wish`]); task widgets nobody set up share one, of what is
//! due today and overdue in the notebook opened last. A row names its checkbox
//! as the list saw it; ticking it goes through [`Vault::edit_seen_task`] or
//! [`Vault::check_seen`], the same planner and the same revision-checked,
//! durable write as everywhere else, and writes nothing when the note no
//! longer holds that checkbox for certain. Row numbers are never given to
//! another one, so a tap on a widget drawn long ago cannot tick the wrong one.
//!
//! Making a list opens the notebook read-only and writes nothing in it. A
//! notebook that is gone or cannot be read leaves no words of it behind.

use std::{
    collections::BTreeMap,
    io,
    path::Path,
    sync::{Mutex, PoisonError},
};

use pkm_core::{
    task_dates::parse_natural_date,
    tasks::{TaskSettings, status_info},
    tasks_query::QueryTask,
};
use pkm_retrieval::metadata::{TagMatch, tag_matches};
use pkm_vault_fs::{SeenTask, Vault, VaultError};
use serde::{Deserialize, Serialize};

use crate::{
    vaults::{KnownVault, Registry},
    widget_notes,
};

/// The list of the widgets that were not set up.
pub const SHARED: &str = "tasks";
/// More rows than any home screen shows; the rest is counted.
const MOST: usize = 50;

/// One pass at a time, so a tick and a new list do not overwrite each other.
static WORKING: Mutex<()> = Mutex::new(());
/// The page has not heard of a tick yet.
static TICKED: Mutex<bool> = Mutex::new(false);
/// What the widget asked the app to open.
static ASKED: Mutex<Option<Opening>> = Mutex::new(None);

/// What one widget was set up to show. Everything left out is how the tasks
/// widget was before it could be set up.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Wish {
    /// `daily`, `note` or `notes`; anything else is tasks.
    pub kind: String,
    /// A notebook by its id; empty for the one opened last.
    pub vault: String,
    /// Which tasks: `today` (and overdue), `week`, `open`, `tag` or `folder`.
    pub show: String,
    /// The tag or folder.
    pub of: String,
    /// `due`, `priority`, `status`, `tag`, `note` or `folder`, as in the
    /// app's "Group by"; anything else is no groups.
    pub group: String,
    /// What was completed today is shown too; in a note, what is ticked.
    pub done: bool,
    /// The note.
    pub path: String,
    /// The notes, in order.
    pub paths: Vec<String>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct Row {
    /// 0 for a row that cannot be tapped by its number.
    pub id: u64,
    /// `group`, `task`, `heading`, `text`, `item`, `check`, `note` or `gone`.
    /// Empty in a list written before there were others: a task.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub kind: String,
    /// Ticked here, or done. A row ticked here stays until the next full list,
    /// so that a slip can be taken back where it was made.
    pub done: bool,
    /// Its words, without Markdown.
    pub title: String,
    /// A heading the phone has the words for, in place of `title`: a code.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub word: String,
    pub due: String,
    /// `HH:MM`, or empty.
    pub time: String,
    /// How deep a list item is, or a heading's level.
    pub level: u8,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub path: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub icon: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub color: String,
    seen: Option<SeenTask>,
}

/// What a widget shows.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct List {
    vault: String,
    /// The notebook's name.
    pub name: String,
    /// The day the list is for.
    pub today: String,
    /// The note that is shown, and what it is called.
    pub path: String,
    pub title: String,
    pub icon: String,
    pub color: String,
    pub rows: Vec<Row>,
    /// How many there are, also those left out of `rows`. Groups do not count.
    pub total: usize,
    /// Why there is no list, or why the last tick was not made: a code.
    pub problem: Option<String>,
    next: u64,
    wish: Wish,
}

/// What a tap on a widget opens in the app.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Opening {
    /// `task`, `add`, `list`, `note` or `daily`.
    pub kind: String,
    pub vault: String,
    /// The task as the list saw it.
    pub task: Option<SeenTask>,
    /// The note.
    pub path: Option<String>,
}

/// What the page has to know when it is in front again.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct News {
    /// Tasks were ticked on the home screen.
    pub ticked: bool,
    pub open: Option<Opening>,
}

fn lock<T>(value: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    value.lock().unwrap_or_else(PoisonError::into_inner)
}

pub fn news() -> News {
    News {
        ticked: std::mem::take(&mut *lock(&TICKED)),
        open: lock(&ASKED).take(),
    }
}

/// The file of a list: the shared one, or that of the widget with a number.
fn file(key: &str) -> String {
    let own = !key.is_empty() && key.bytes().all(|byte| byte.is_ascii_digit());
    format!("widget-{}.json", if own { key } else { SHARED })
}

/// The list as it was last made; without one, an empty list for no day. One of
/// a notebook that is gone since says so instead.
pub fn shown(config: &Path, data: &Path, key: &str) -> List {
    let mut list = kept(data, key);
    if !list.vault.is_empty()
        && let Err(problem) = known(config, &list.vault)
    {
        list.forget();
        list.problem = Some(problem.into());
    }
    list
}

fn kept(data: &Path, key: &str) -> List {
    std::fs::read(data.join(file(key)))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

impl List {
    /// Leaves nothing of the notebook but its name.
    fn forget(&mut self) {
        self.rows.clear();
        self.total = 0;
        for words in [
            &mut self.title,
            &mut self.path,
            &mut self.icon,
            &mut self.color,
        ] {
            words.clear();
        }
    }
}

/// The notebook quick capture saves to: the writable one opened last.
fn notebook(config: &Path) -> Option<KnownVault> {
    Registry::new(config.to_path_buf())
        .list()
        .into_iter()
        .find(|vault| vault.writable && vault.location.is_dir())
}

/// A notebook by its id, or why it cannot be used.
fn known(config: &Path, id: &str) -> Result<KnownVault, &'static str> {
    let vault = Registry::new(config.to_path_buf())
        .list()
        .into_iter()
        .find(|vault| vault.id == id)
        .ok_or("vault_gone")?;
    if vault.location.is_dir() {
        Ok(vault)
    } else {
        Err("vault_away")
    }
}

fn wanted(config: &Path, wish: &Wish) -> Result<KnownVault, &'static str> {
    if wish.vault.is_empty() {
        notebook(config).ok_or("no_vault")
    } else {
        known(config, &wish.vault)
    }
}

/// The notebooks one pass has open: several widgets often show the same.
struct Open<'a> {
    config: &'a Path,
    data: &'a Path,
    vaults: BTreeMap<String, Option<Vault>>,
}

impl<'a> Open<'a> {
    fn new(config: &'a Path, data: &'a Path) -> Self {
        Self {
            config,
            data,
            vaults: BTreeMap::new(),
        }
    }

    fn vault(&mut self, known: &KnownVault) -> Option<&Vault> {
        let data = self.data;
        self.vaults
            .entry(known.id.clone())
            .or_insert_with(|| {
                crate::open_vault_at(&known.location, false, None, Some(data), &known.id)
                    .map_err(|error| {
                        log_line!("pkm-desktop: a widget cannot open its notebook: {error}");
                    })
                    .ok()
                    .map(|(vault, _)| vault)
            })
            .as_ref()
    }
}

/// Reads the notebooks again and makes the lists of all widgets for `today`
/// (`YYYY-MM-DD`, the phone's own day). Lists of widgets that are not among
/// them are removed.
pub fn refresh(
    config: &Path,
    data: &Path,
    today: &str,
    wishes: &BTreeMap<String, Wish>,
) -> BTreeMap<String, List> {
    let _one = lock(&WORKING);
    sweep(data, wishes);
    let mut open = Open::new(config, data);
    wishes
        .iter()
        .map(|(key, wish)| {
            let before = kept(data, key);
            let list = made(&mut open, today, wish, before, None);
            (key.clone(), save(data, key, list))
        })
        .collect()
}

/// What is left of widgets that are no longer on the home screen.
fn sweep(data: &Path, wishes: &BTreeMap<String, Wish>) {
    for item in std::fs::read_dir(data).into_iter().flatten().flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        let key = name
            .strip_prefix("widget-")
            .and_then(|name| name.strip_suffix(".json"));
        if let Some(key) = key
            && name == file(key)
            && !wishes.contains_key(key)
        {
            let _ = std::fs::remove_file(item.path());
        }
    }
}

/// What a widget would show, for its setup. Nothing is kept of it.
pub fn preview(config: &Path, data: &Path, today: &str, wish: &Wish) -> List {
    made(
        &mut Open::new(config, data),
        today,
        wish,
        List::default(),
        None,
    )
}

/// [`refresh`] for one widget whose tick was refused.
fn again(config: &Path, data: &Path, today: &str, key: &str, problem: Option<&str>) -> List {
    let before = kept(data, key);
    let wish = before.wish.clone();
    let list = made(&mut Open::new(config, data), today, &wish, before, problem);
    save(data, key, list)
}

fn made(
    open: &mut Open<'_>,
    today: &str,
    wish: &Wish,
    before: List,
    problem: Option<&str>,
) -> List {
    let mut list = List {
        today: today.to_owned(),
        problem: problem.map(str::to_owned),
        next: before.next,
        wish: wish.clone(),
        ..List::default()
    };
    let config = open.config;
    let vault = match wanted(config, wish) {
        Ok(vault) => vault,
        Err(problem) => {
            list.problem = Some(problem.into());
            return list;
        }
    };
    list.vault.clone_from(&vault.id);
    list.name.clone_from(&vault.name);
    let daily = crate::captures::read_settings(open.data).daily_of(&vault.id);
    let Some(opened) = open.vault(&vault) else {
        list.problem = Some("not_read".into());
        return list;
    };
    let result = match wish.kind.as_str() {
        "daily" => {
            let settings = daily.unwrap_or_else(|| opened.daily_settings());
            match opened.daily_note(today, &settings, None, false) {
                Ok(note) => fill_note(opened, &mut list, &before, &note.path),
                // No note for this day so far; it is not made for a look at it.
                Err(VaultError::ReadOnly) => {
                    list.problem.get_or_insert("no_day".into());
                    Ok(())
                }
                Err(error) => Err(error),
            }
        }
        "note" if wish.path.is_empty() => {
            list.problem = Some("not_set".into());
            Ok(())
        }
        "note" => fill_note(opened, &mut list, &before, &wish.path),
        "notes" => fill_shortcuts(opened, &mut list),
        _ => fill_tasks(opened, &mut list, &before),
    };
    if let Err(error) = result {
        log_line!("pkm-desktop: a widget has no list: {}", error.code());
        let gone =
            matches!(&error, VaultError::Io(error) if error.kind() == io::ErrorKind::NotFound);
        list.forget();
        list.problem = Some(if gone { "note_gone" } else { "not_read" }.into());
    }
    list
}

fn save(data: &Path, key: &str, mut list: List) -> List {
    let written = serde_json::to_vec(&list)
        .map_err(io::Error::other)
        .and_then(|bytes| {
            crate::durable_file::write_file_durably(&data.join(file(key)), &bytes, None)
        });
    if let Err(error) = written {
        log_line!("pkm-desktop: a widget's list was not saved: {error}");
        // A row nobody can look up again must not be offered for a tick.
        list.rows.clear();
        list.problem = Some("not_saved".into());
    }
    list
}

/// The most important first.
pub(crate) fn rank(task: &QueryTask) -> u8 {
    match task.priority.as_deref() {
        Some("highest") => 0,
        Some("high") => 1,
        Some("medium") => 2,
        Some("low") => 4,
        Some("lowest") => 5,
        _ => 3,
    }
}

/// Done, or given up, by what the vault says of its statuses.
fn closed(task: &QueryTask, settings: &TaskSettings) -> Option<&'static str> {
    match status_info(&task.status, Some(settings)).1.as_str() {
        "DONE" => Some("done"),
        "CANCELLED" => Some("cancelled"),
        _ => None,
    }
}

/// The tasks a widget shows, and those of them that were done today. The same
/// rules as the app's filters and its "Upcoming", which has what is overdue
/// too (`applyChip` and `applyFilters` in `tasks-model.ts`).
fn chosen(
    vault: &Vault,
    wish: &Wish,
    today: &str,
    settings: &TaskSettings,
) -> Result<(Vec<SeenTask>, Vec<SeenTask>), VaultError> {
    let last = match wish.show.as_str() {
        "week" => parse_natural_date("in 7 days", today).unwrap_or_else(|| today.to_owned()),
        "open" | "tag" | "folder" => String::new(),
        _ => today.to_owned(),
    };
    let of = wish.of.trim_start_matches('#').to_lowercase();
    let fits = |task: &QueryTask| match wish.show.as_str() {
        "open" => true,
        "tag" => task.tags.iter().any(|tag| {
            tag_matches(
                &tag.trim_start_matches('#').to_lowercase(),
                &of,
                TagMatch::Descendants,
            )
        }),
        "folder" => {
            wish.of.is_empty()
                || task
                    .path
                    .strip_prefix(wish.of.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
        }
        _ => {
            !task.invalid_dates.iter().any(|field| field == "due")
                && task.due.as_deref().is_some_and(|due| due <= last.as_str())
        }
    };
    let (mut open, mut done) = (Vec::new(), Vec::new());
    for hit in vault.index_tasks(Some(&settings.filter))? {
        if !fits(&hit.task) {
            continue;
        }
        let state = closed(&hit.task, settings);
        let list = match state {
            None => &mut open,
            Some("done") if wish.done && hit.task.completion.as_deref() == Some(today) => &mut done,
            Some(_) => continue,
        };
        list.push(SeenTask {
            revision: hit.revision,
            task: hit.task,
        });
    }
    order(&mut open);
    order(&mut done);
    Ok((open, done))
}

/// By date, priority, note and place, as in the app; no date comes last.
fn order(tasks: &mut [SeenTask]) {
    let key = |QueryTask { due, time, .. }: &QueryTask| {
        let time = due
            .is_some()
            .then(|| time.clone().unwrap_or_else(|| "~".into()));
        (due.is_none(), due.clone(), time)
    };
    tasks.sort_by(|SeenTask { task: a, .. }, SeenTask { task: b, .. }| {
        key(a)
            .cmp(&key(b))
            .then_with(|| rank(a).cmp(&rank(b)))
            .then_with(|| a.path.cmp(&b.path))
            .then_with(|| a.start_byte.cmp(&b.start_byte))
    });
}

/// Where a group stands, its code and its title: of the two one is empty.
type Group = ((u8, String), String, String);

/// The groups of a task, as `groupTasks` in the app's `tasks-model.ts` has
/// them; one with two tags is in both. `tests/widget-parity.json` of the
/// interface holds the two to each other.
fn groups_of(
    task: &QueryTask,
    by: &str,
    today: &str,
    settings: &TaskSettings,
    name: &str,
) -> Vec<Group> {
    let fixed = |at: u8, word: &str| vec![((at, String::new()), word.to_owned(), String::new())];
    let named = |title: &str, none: &str| {
        if title.is_empty() {
            ((1, String::new()), none.to_owned(), String::new())
        } else {
            // As the app sorts names: of two that differ in case only, the
            // small letters come first.
            let case: String = title
                .chars()
                .map(|letter| if letter.is_uppercase() { '1' } else { '0' })
                .collect();
            (
                (0, format!("{}\0{case}\0{title}", title.to_lowercase())),
                String::new(),
                title.to_owned(),
            )
        }
    };
    let folder = task.path.rsplit_once('/').map_or("", |(folder, _)| folder);
    match by {
        "due" => {
            let week = parse_natural_date("in 7 days", today).unwrap_or_default();
            match task
                .due
                .as_deref()
                .filter(|due| parse_natural_date(due, today).is_some())
            {
                None => fixed(4, "none"),
                Some(due) if due < today => fixed(0, "overdue"),
                Some(due) if due == today => fixed(1, "today"),
                Some(due) if due <= week.as_str() => fixed(2, "week"),
                Some(_) => fixed(3, "later"),
            }
        }
        "priority" => match task.priority.as_deref() {
            Some(own @ ("highest" | "high" | "medium" | "low" | "lowest")) => {
                fixed(rank(task), own)
            }
            _ => fixed(6, "no_priority"),
        },
        "status" => match task.status.as_str() {
            "open" => fixed(0, "open"),
            "in_progress" => fixed(1, "in_progress"),
            own => {
                let (title, _, symbol, _) = status_info(own, Some(settings));
                vec![((2, symbol), String::new(), title)]
            }
        },
        "tag" if task.tags.is_empty() => vec![named("", "no_tag")],
        "tag" => task
            .tags
            .iter()
            .map(|tag| named(tag.trim_start_matches('#'), "no_tag"))
            .collect(),
        "note" => vec![named(name, "")],
        "folder" => vec![named(folder, "vault")],
        _ => fixed(0, ""),
    }
}

fn grouped(
    tasks: Vec<SeenTask>,
    by: &str,
    today: &str,
    settings: &TaskSettings,
    name: impl Fn(&str) -> String,
) -> Vec<(String, String, Vec<SeenTask>)> {
    let mut groups: BTreeMap<(u8, String), (String, String, Vec<SeenTask>)> = BTreeMap::new();
    for seen in tasks {
        let called = if by == "note" {
            name(&seen.task.path)
        } else {
            String::new()
        };
        for (at, word, title) in groups_of(&seen.task, by, today, settings, &called) {
            let group = groups
                .entry(at)
                .or_insert_with(|| (word, title, Vec::new()));
            group.2.push(seen.clone());
        }
    }
    groups.into_values().collect()
}

fn fill_tasks(vault: &Vault, list: &mut List, before: &List) -> Result<(), VaultError> {
    let settings = vault.task_settings()?;
    let (wish, today) = (list.wish.clone(), list.today.clone());
    let (open, done) = chosen(vault, &wish, &today, &settings)?;
    list.total = open.len() + done.len();
    let mut groups = grouped(open, &wish.group, &today, &settings, |path| {
        widget_notes::shown_name(vault, path)
    });
    if !done.is_empty() {
        groups.push(("done".into(), String::new(), done));
    }
    let mut left = MOST;
    for (word, called, tasks) in groups {
        if left == 0 {
            break;
        }
        if !word.is_empty() || !called.is_empty() {
            list.rows.push(Row {
                kind: "group".into(),
                word,
                title: called,
                ..Row::default()
            });
        }
        for seen in tasks.into_iter().take(left) {
            left -= 1;
            let row = Row {
                kind: "task".into(),
                done: closed(&seen.task, &settings).is_some(),
                title: title(&seen.task),
                due: seen.task.due.clone().unwrap_or_default(),
                time: seen.task.time.clone().unwrap_or_default(),
                ..Row::default()
            };
            number(list, before, row, seen);
        }
    }
    Ok(())
}

/// Shows a note: its words line by line, its checkboxes to tick.
fn fill_note(vault: &Vault, list: &mut List, before: &List, path: &str) -> Result<(), VaultError> {
    let note = vault.read_note(path)?;
    let types = widget_notes::types(vault);
    let about = widget_notes::note_ref(vault, types.as_ref(), path);
    let (lines, total) = widget_notes::lines(&widget_notes::Asked {
        path,
        source: note.source(),
        revision: &note.revision().to_string(),
        filter: &vault.task_filter()?,
        name: &about.name,
        ticked: list.wish.done,
        most: MOST,
    });
    list.path = about.path;
    list.title = about.name;
    list.icon = about.icon;
    list.color = about.color;
    list.total = total;
    for line in lines {
        let row = Row {
            kind: line.kind.into(),
            done: line.done,
            title: line.words,
            level: line.level,
            ..Row::default()
        };
        match line.seen {
            Some(seen) => number(list, before, row, seen),
            None => list.rows.push(row),
        }
    }
    Ok(())
}

fn fill_shortcuts(vault: &Vault, list: &mut List) -> Result<(), VaultError> {
    if list.wish.paths.is_empty() {
        list.problem = Some("not_set".into());
    }
    let there = vault.paths_there(&list.wish.paths)?;
    let types = widget_notes::types(vault);
    list.total = list.wish.paths.len();
    for path in list.wish.paths.clone().into_iter().take(MOST) {
        let note = widget_notes::note_ref(vault, types.as_ref(), &path);
        list.next += 1;
        list.rows.push(Row {
            id: list.next,
            kind: if there.contains(&path) {
                "note"
            } else {
                "gone"
            }
            .into(),
            title: note.name,
            icon: note.icon,
            color: note.color,
            path,
            ..Row::default()
        });
    }
    Ok(())
}

/// Adds the row of a checkbox: with the number it had in the last list, when it
/// is surely the same one, so that two quick taps both count.
fn number(list: &mut List, before: &List, row: Row, seen: SeenTask) {
    let id = before
        .rows
        .iter()
        .filter(|_| before.vault == list.vault && before.wish.kind == list.wish.kind)
        .find(|old| {
            !list.rows.iter().any(|taken| taken.id == old.id)
                && old.seen.as_ref().is_some_and(|old| {
                    old.position_in(std::slice::from_ref(&seen.task), &seen.revision)
                        .is_some()
                })
                && !seen.task.twin
        })
        .map(|row| row.id);
    let id = id.unwrap_or_else(|| {
        list.next += 1;
        list.next
    });
    list.rows.push(Row {
        id,
        seen: Some(seen),
        ..row
    });
}

/// Ticks the checkbox of a row, or takes the tick back, and answers the list as
/// it is now. Nothing is written unless it is certain which one the row means.
pub fn tick(config: &Path, data: &Path, today: &str, key: &str, id: u64, done: bool) -> List {
    let _one = lock(&WORKING);
    let mut list = kept(data, key);
    let row = list
        .rows
        .iter()
        .find(|row| row.id == id)
        .and_then(|row| Some((row.done, row.seen.clone()?)));
    let Some((was, seen)) = row else {
        // A widget drawn from an older list.
        return again(config, data, today, key, None);
    };
    if was == done {
        // The second of two quick taps.
        return list;
    }
    let refused = |problem: &str| again(config, data, today, key, Some(problem));
    let own = match known(config, &list.vault) {
        Ok(own) => own,
        Err(problem) => return refused(problem),
    };
    if !own.writable {
        return refused("read_only");
    }
    let vault = match crate::open_vault_at(&own.location, true, None, Some(data), &own.id) {
        Ok((vault, _)) => vault,
        Err(error) => {
            log_line!("pkm-desktop: a task was not ticked: {error}");
            return refused("not_written");
        }
    };
    let before = vault
        .read_note(&seen.task.path)
        .ok()
        .map(|note| (note.revision().to_string(), note.source().len()));
    let written = if list.in_note() {
        vault.check_seen(&seen, done, today)
    } else {
        vault
            .edit_seen_task(&seen, if done { "done" } else { "open" }, today)
            .map(|receipt| receipt.map(|receipt| receipt.start_byte))
    };
    match written {
        Ok(Some(start_byte)) => {
            *lock(&TICKED) = true;
            list.problem = None;
            settle(
                &vault,
                &mut list,
                &Ticked {
                    seen,
                    done,
                    start_byte,
                    before,
                },
            );
            save(data, key, list)
        }
        Ok(None) => refused("task_changed"),
        Err(error) if error.code() == "conflict" => refused("task_changed"),
        Err(error) => {
            log_line!("pkm-desktop: a task was not ticked: {}", error.code());
            refused("not_written")
        }
    }
}

impl List {
    /// Its rows are the lines of a note, and not tasks from all over.
    fn in_note(&self) -> bool {
        matches!(self.wish.kind.as_str(), "daily" | "note")
    }
}

/// A tick that was just written.
struct Ticked {
    seen: SeenTask,
    done: bool,
    /// Where its line starts now.
    start_byte: usize,
    /// The version of the note it was written to, and its length.
    before: Option<(String, usize)>,
}

impl Ticked {
    /// Where a line of the version before is now, in a note of `len` bytes: the
    /// tick changed only its own line, and the note's own date above it.
    fn moved(&self, seen: &SeenTask, len: usize) -> Option<usize> {
        let (revision, before) = self.before.as_ref()?;
        if *revision != seen.revision || *revision != self.seen.revision {
            return None;
        }
        let (at, own) = (seen.task.start_byte, self.seen.task.start_byte);
        if at < own {
            (at + self.start_byte).checked_sub(own)
        } else {
            (at + len).checked_sub(*before)
        }
    }
}

/// Finds the rows of the note just written again, in its new version. One
/// that is no longer certain leaves the list; the next full list brings it.
fn settle(vault: &Vault, list: &mut List, ticked: &Ticked) {
    let path = ticked.seen.task.path.as_str();
    let all = list.in_note();
    let now = vault.read_note(path).ok().and_then(|note| {
        let filter = if all {
            String::new()
        } else {
            vault.task_filter().ok()?
        };
        let tasks: Vec<QueryTask> =
            pkm_retrieval::task_api::note_tasks(path, note.source(), Some(&filter))
                .iter()
                .map(|task| pkm_retrieval::task_api::query_task(path, task, None))
                .collect();
        Some((note.revision().to_string(), note.source().len(), tasks))
    });
    list.rows.retain_mut(|row| {
        let Some(seen) = &row.seen else {
            return true;
        };
        if seen.task.path != path {
            return true;
        }
        let Some((revision, len, tasks)) = &now else {
            return false;
        };
        // A task with two tags may be in the list twice.
        let found = if *seen == ticked.seen {
            row.done = ticked.done;
            tasks.iter().position(|task| {
                task.object == seen.task.object
                    && task.start_byte == ticked.start_byte
                    && (task.status == "done") == ticked.done
            })
        } else if let Some(at) = ticked.moved(seen, *len) {
            let mut here = seen.clone();
            here.revision.clone_from(revision);
            here.task.start_byte = at;
            here.position_in(tasks, revision)
        } else {
            seen.position_in(tasks, revision)
        };
        let Some(found) = found else {
            return false;
        };
        row.seen = Some(SeenTask {
            revision: revision.clone(),
            task: tasks[found].clone(),
        });
        true
    });
}

/// Remembers what to open once the page asks ([`news`]).
pub fn ask_for(opening: Opening) {
    *lock(&ASKED) = Some(opening);
}

/// [`ask_for`] what a tap on a widget means, or the task of a notification.
pub fn ask(data: &Path, key: &str, kind: &str, id: u64) {
    if kind == "reminder" {
        return ask_for(crate::reminders::opening(data, id));
    }
    let list = kept(data, key);
    let row = list.rows.iter().find(|row| row.id == id && id != 0);
    let task = row.and_then(|row| row.seen.clone());
    let path = match row {
        Some(row) if row.kind == "note" => row.path.clone(),
        _ => list.path.clone(),
    };
    let (kind, task, path) = match kind {
        "add" | "daily" => (kind, None, None),
        "task" if task.is_some() && !list.in_note() => (kind, task, None),
        "note" if !path.is_empty() => (kind, None, Some(path)),
        // The day has no note yet, or the row is from an older list: what it
        // belongs to is the closest thing.
        "note" if list.wish.kind == "daily" => ("daily", None, None),
        _ => ("list", None, None),
    };
    ask_for(Opening {
        kind: kind.to_owned(),
        vault: if list.vault.is_empty() {
            list.wish.vault
        } else {
            list.vault
        },
        task,
        path,
    });
}

/// What there is to choose from in a notebook when a widget is set up.
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Choices {
    pub notes: Vec<widget_notes::NoteRef>,
    #[serde(flatten)]
    pub places: widget_notes::Places,
    pub problem: Option<String>,
}

/// The notes that fit `words` (`kind` `notes`), or the tags and folders that
/// tasks are in.
#[cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]
pub fn choices(config: &Path, data: &Path, vault: &str, kind: &str, words: &str) -> Choices {
    let mut choices = Choices::default();
    let wish = Wish {
        vault: vault.to_owned(),
        ..Wish::default()
    };
    let known = match wanted(config, &wish) {
        Ok(known) => known,
        Err(problem) => {
            choices.problem = Some(problem.into());
            return choices;
        }
    };
    let mut open = Open::new(config, data);
    let found = match (open.vault(&known), kind) {
        (None, _) => Err("not_read"),
        (Some(vault), "notes") => widget_notes::notes(vault, words)
            .map(|notes| choices.notes = notes)
            .map_err(|_| "not_read"),
        (Some(vault), _) => widget_notes::places(vault)
            .map(|places| choices.places = places)
            .map_err(|_| "not_read"),
    };
    choices.problem = found.err().map(Into::into);
    choices
}

/// A task's words for one line of plain text: no closing tags and block id, a
/// link as its label (`plainTitle` in the app's `tasks-model.ts`).
pub(crate) fn title(task: &QueryTask) -> String {
    let words = if task.object {
        task.text.clone()
    } else {
        pkm_retrieval::metadata::plain_title(&task.text)
    };
    if words.is_empty() {
        "Untitled task".into()
    } else {
        words
    }
}

/// What the widgets call, whether the app is open or not (`FrostflakeCore.kt`).
#[cfg(target_os = "android")]
mod android {
    use std::{
        panic::{AssertUnwindSafe, catch_unwind},
        path::PathBuf,
    };

    use jni::{
        JNIEnv,
        objects::{JClass, JString},
        sys::{jboolean, jlong, jstring},
    };
    use serde::Serialize;

    fn text(env: &mut JNIEnv<'_>, value: &JString<'_>) -> String {
        env.get_string(value).map(Into::into).unwrap_or_default()
    }

    /// An answer as JSON, or null when it failed. A panic must not cross into Java.
    fn answer<T: Serialize>(env: &mut JNIEnv<'_>, work: impl FnOnce() -> T) -> jstring {
        catch_unwind(AssertUnwindSafe(work))
            .ok()
            .and_then(|list| serde_json::to_string(&list).ok())
            .and_then(|json| env.new_string(json).ok())
            .map_or(std::ptr::null_mut(), |json| json.into_raw())
    }

    /// [`super::shown`]. The app's configuration and data share one folder on
    /// Android, here and below.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_widgetShown(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        key: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        let key = text(&mut env, &key);
        answer(&mut env, || super::shown(&data, &data, &key))
    }

    /// [`super::refresh`], of all widgets: what each was set up to show, by its key.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_widgetsRefresh(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        today: JString<'_>,
        wishes: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        let today = text(&mut env, &today);
        // Unreadable wishes must not pass for no widgets, whose lists are removed.
        let Ok(wishes) = serde_json::from_str(&text(&mut env, &wishes)) else {
            return std::ptr::null_mut();
        };
        answer(&mut env, || super::refresh(&data, &data, &today, &wishes))
    }

    /// [`super::preview`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_widgetPreview(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        today: JString<'_>,
        wish: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        let today = text(&mut env, &today);
        let wish = serde_json::from_str(&text(&mut env, &wish)).unwrap_or_default();
        answer(&mut env, || super::preview(&data, &data, &today, &wish))
    }

    /// [`super::choices`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_widgetChoices(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        vault: JString<'_>,
        kind: JString<'_>,
        words: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        let vault = text(&mut env, &vault);
        let kind = text(&mut env, &kind);
        let words = text(&mut env, &words);
        answer(&mut env, || {
            super::choices(&data, &data, &vault, &kind, &words)
        })
    }

    /// [`super::tick`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_widgetTick(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        today: JString<'_>,
        key: JString<'_>,
        id: jlong,
        done: jboolean,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        let today = text(&mut env, &today);
        let key = text(&mut env, &key);
        answer(&mut env, || {
            let list = super::tick(&data, &data, &today, &key, id as u64, done != 0);
            crate::background_sync::wrote_without_app(&data);
            list
        })
    }

    /// [`super::ask`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_widgetAsk(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        key: JString<'_>,
        kind: JString<'_>,
        id: jlong,
    ) {
        let data = PathBuf::from(text(&mut env, &data));
        let key = text(&mut env, &key);
        let kind = text(&mut env, &kind);
        let _ = catch_unwind(AssertUnwindSafe(|| {
            super::ask(&data, &key, &kind, id as u64);
        }));
    }
}

#[cfg(test)]
#[path = "task_widget_tests.rs"]
mod tests;
