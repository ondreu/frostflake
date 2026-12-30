//! The tasks widget on the phone's home screen: what is due today and what is
//! overdue, in the notebook that quick capture uses too. It runs without the
//! app's page, and with the app closed.
//!
//! The widget draws `widget-tasks.json` in the app's private data. A row names
//! its task as the list saw it; ticking it goes through
//! [`Vault::edit_seen_task`], the same planner and the same revision-checked,
//! durable write as everywhere else, and writes nothing when the note no
//! longer holds that task for certain. Row numbers are never given to another
//! task, so a tap on a widget drawn long ago cannot tick the wrong one.
//!
//! Making the list opens the notebook read-only and writes nothing in it.

use std::{
    io,
    path::Path,
    sync::{Mutex, PoisonError},
};

use pkm_core::tasks_query::QueryTask;
use pkm_vault_fs::{SeenTask, Vault, VaultError};
use serde::{Deserialize, Serialize};

use crate::vaults::{KnownVault, Registry};

const LIST: &str = "widget-tasks.json";
/// More rows than any home screen shows; the rest is counted.
const MOST: usize = 50;

/// One pass at a time, so a tick and a new list do not overwrite each other.
static WORKING: Mutex<()> = Mutex::new(());
/// The page has not heard of a tick yet.
static TICKED: Mutex<bool> = Mutex::new(false);
/// What the widget asked the app to open.
static ASKED: Mutex<Option<Opening>> = Mutex::new(None);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Row {
    pub id: u64,
    /// Ticked here. The row stays until the next full list, so that a slip
    /// can be taken back where it was made.
    pub done: bool,
    /// Its words, without Markdown.
    pub title: String,
    pub due: String,
    /// `HH:MM`, or empty.
    #[serde(default)]
    pub time: String,
    seen: SeenTask,
}

/// What the widget shows.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default)]
pub struct List {
    vault: String,
    /// The notebook's name.
    pub name: String,
    /// The day the list is for.
    pub today: String,
    pub rows: Vec<Row>,
    /// How many there are, also those left out of `rows`.
    pub total: usize,
    /// Why there is no list, or why the last tick was not made: a code.
    pub problem: Option<String>,
    next: u64,
}

/// What a tap on the widget opens in the app.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Opening {
    /// `task`, `add` or `list`.
    pub kind: String,
    pub vault: String,
    /// The task as the list saw it.
    pub task: Option<SeenTask>,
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

/// The list as it was last made; without one, an empty list for no day.
pub fn shown(data: &Path) -> List {
    std::fs::read(data.join(LIST))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn keep(data: &Path, list: &List) -> io::Result<()> {
    let bytes = serde_json::to_vec(list).map_err(io::Error::other)?;
    crate::durable_file::write_file_durably(&data.join(LIST), &bytes, None)
}

/// The notebook quick capture saves to: the writable one opened last.
fn notebook(config: &Path) -> Option<KnownVault> {
    Registry::new(config.to_path_buf())
        .list()
        .into_iter()
        .find(|vault| vault.writable && vault.location.is_dir())
}

/// Reads the notebook again and makes the list for `today` (`YYYY-MM-DD`, the
/// phone's own day).
pub fn refresh(config: &Path, data: &Path, today: &str) -> List {
    let _one = lock(&WORKING);
    refreshed(config, data, today, None)
}

fn refreshed(config: &Path, data: &Path, today: &str, problem: Option<&str>) -> List {
    let before = shown(data);
    let mut list = List {
        today: today.to_owned(),
        problem: problem.map(str::to_owned),
        next: before.next,
        ..List::default()
    };
    match notebook(config) {
        None => list.problem = Some("no_vault".into()),
        Some(vault) => {
            list.vault = vault.id.clone();
            list.name = vault.name.clone();
            let found = crate::open_vault_at(&vault.location, false, None, Some(data), &vault.id)
                .map_err(|error| error.to_string())
                .and_then(|(open, _)| due_by(&open, today).map_err(|error| error.code().into()));
            match found {
                Ok(tasks) => {
                    list.total = tasks.len();
                    for seen in tasks.into_iter().take(MOST) {
                        let row = row(seen, &before, &mut list);
                        list.rows.push(row);
                    }
                }
                Err(error) => {
                    log_line!("pkm-desktop: the tasks widget has no list: {error}");
                    // The tasks of before are better than none, unless they are of another notebook.
                    if before.vault == list.vault {
                        list = before;
                    }
                    list.problem = Some("not_read".into());
                }
            }
        }
    }
    save(data, list)
}

fn save(data: &Path, mut list: List) -> List {
    if let Err(error) = keep(data, &list) {
        log_line!("pkm-desktop: the tasks widget was not saved: {error}");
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

/// Open tasks due by `today`, as "Today & overdue" in the app: by date,
/// priority, note and place.
fn due_by(vault: &Vault, today: &str) -> Result<Vec<SeenTask>, VaultError> {
    let filter = vault.task_filter()?;
    let mut found: Vec<SeenTask> = vault
        .index_tasks(Some(&filter))?
        .into_iter()
        .filter(|hit| {
            !matches!(hit.task.status.as_str(), "done" | "cancelled")
                && !hit.task.invalid_dates.iter().any(|field| field == "due")
                && hit.task.due.as_deref().is_some_and(|due| due <= today)
        })
        .map(|hit| SeenTask {
            revision: hit.revision,
            task: hit.task,
        })
        .collect();
    found.sort_by(|a, b| {
        let key = |seen: &SeenTask| {
            (
                seen.task.due.clone(),
                seen.task.time.clone().unwrap_or("~".into()),
                rank(&seen.task),
            )
        };
        key(a)
            .cmp(&key(b))
            .then_with(|| a.task.path.cmp(&b.task.path))
            .then_with(|| a.task.start_byte.cmp(&b.task.start_byte))
    });
    Ok(found)
}

/// A row for a task: with the number it had in the last list, when it is
/// surely the same one, so that two quick taps both count.
fn row(seen: SeenTask, before: &List, list: &mut List) -> Row {
    let id = before
        .rows
        .iter()
        .filter(|_| before.vault == list.vault)
        .find(|row| {
            !list.rows.iter().any(|taken| taken.id == row.id)
                && row
                    .seen
                    .position_in(std::slice::from_ref(&seen.task), &seen.revision)
                    .is_some()
                && !seen.task.twin
        })
        .map(|row| row.id);
    let id = id.unwrap_or_else(|| {
        list.next += 1;
        list.next
    });
    Row {
        id,
        done: false,
        title: title(&seen.task),
        due: seen.task.due.clone().unwrap_or_default(),
        time: seen.task.time.clone().unwrap_or_default(),
        seen,
    }
}

/// Ticks the task of a row, or takes the tick back, and answers the list as it
/// is now. Nothing is written unless it is certain which task the row means.
pub fn tick(config: &Path, data: &Path, today: &str, id: u64, done: bool) -> List {
    let _one = lock(&WORKING);
    let mut list = shown(data);
    let Some(at) = list.rows.iter().position(|row| row.id == id) else {
        // A widget drawn from an older list.
        return refreshed(config, data, today, None);
    };
    if list.rows[at].done == done {
        // The second of two quick taps.
        return list;
    }
    let own = Registry::new(config.to_path_buf())
        .list()
        .into_iter()
        .find(|vault| vault.id == list.vault);
    let refused = |problem: &str| refreshed(config, data, today, Some(problem));
    let Some(own) = own.filter(|vault| vault.location.is_dir()) else {
        return refused("vault_away");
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
    let status = if done { "done" } else { "open" };
    match vault.edit_seen_task(&list.rows[at].seen, status, today) {
        Ok(Some(receipt)) => {
            *lock(&TICKED) = true;
            list.problem = None;
            list.rows[at].done = done;
            settle(&vault, &mut list, at, receipt.start_byte);
            save(data, list)
        }
        Ok(None) => refused("task_changed"),
        Err(error) if error.code() == "conflict" => refused("task_changed"),
        Err(error) => {
            log_line!("pkm-desktop: a task was not ticked: {}", error.code());
            refused("not_written")
        }
    }
}

/// Finds the rows of the note just written again, in its new version. One
/// that is no longer certain leaves the list; the next full list brings it.
fn settle(vault: &Vault, list: &mut List, written: usize, start_byte: usize) {
    let path = list.rows[written].seen.task.path.clone();
    let ticked = list.rows[written].id;
    let now = vault.read_note(&path).ok().and_then(|note| {
        let filter = vault.task_filter().ok()?;
        let tasks: Vec<QueryTask> =
            pkm_retrieval::task_api::note_tasks(&path, note.source(), Some(&filter))
                .iter()
                .map(|task| pkm_retrieval::task_api::query_task(&path, task, None))
                .collect();
        Some((note.revision().to_string(), tasks))
    });
    list.rows.retain_mut(|row| {
        if row.seen.task.path != path {
            return true;
        }
        let Some((revision, tasks)) = &now else {
            return false;
        };
        let found = if row.id == ticked {
            tasks.iter().position(|task| {
                task.object == row.seen.task.object
                    && task.start_byte == start_byte
                    && (task.status == "done") == row.done
            })
        } else {
            row.seen.position_in(tasks, revision)
        };
        let Some(found) = found else {
            return false;
        };
        row.seen = SeenTask {
            revision: revision.clone(),
            task: tasks[found].clone(),
        };
        true
    });
}

/// Remembers what to open once the page asks ([`news`]).
pub fn ask_for(opening: Opening) {
    *lock(&ASKED) = Some(opening);
}

/// [`ask_for`] a row of the widget, or the task of a notification.
pub fn ask(data: &Path, kind: &str, id: u64) {
    if kind == "reminder" {
        return ask_for(crate::reminders::opening(data, id));
    }
    let list = shown(data);
    let task = list.rows.iter().find(|row| row.id == id);
    let kind = match (kind, task) {
        ("task", Some(_)) | ("add", _) => kind,
        // A row from an older list: the tasks themselves are the closest thing.
        _ => "list",
    };
    ask_for(Opening {
        kind: kind.to_owned(),
        vault: list.vault.clone(),
        task: task.filter(|_| kind == "task").map(|row| row.seen.clone()),
    });
}

/// A task's words for one line of plain text: no closing tags and block id, a
/// link as its label (`plainTitle` in the app's `tasks-model.ts`).
pub(crate) fn title(task: &QueryTask) -> String {
    let mut words = task.text.trim();
    while !task.object
        && let Some(last) = words.split_whitespace().next_back()
        && (last.starts_with('^') || last.starts_with('#'))
        && last.len() > 1
    {
        words = words[..words.len() - last.len()].trim_end();
    }
    let mut out = String::new();
    let mut rest = words;
    while let Some(at) = rest.find('[') {
        let (before, link) = rest.split_at(at);
        if let Some((inner, after)) = link
            .strip_prefix("[[")
            .and_then(|link| link.split_once("]]"))
        {
            out.push_str(before.strip_suffix('!').unwrap_or(before));
            let label = match inner.split_once('|') {
                Some((_, label)) => label,
                None => {
                    let name = inner.rsplit('/').next().unwrap_or(inner);
                    name.strip_suffix(".md").unwrap_or(name)
                }
            };
            out.push_str(label);
            rest = after;
        } else if let Some((label, after)) = link[1..].split_once("](")
            && !label.contains('[')
            && let Some((_, after)) = after.split_once(')')
        {
            out.push_str(before);
            out.push_str(label);
            rest = after;
        } else {
            out.push_str(before);
            out.push('[');
            rest = &link[1..];
        }
    }
    out.push_str(rest);
    for mark in ["**", "__", "~~", "==", "`"] {
        out = out.replace(mark, "");
    }
    let out = out.trim();
    if out.is_empty() { "Untitled task" } else { out }.to_owned()
}

/// What the widget calls, whether the app is open or not (`FrostflakeCore.kt`).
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

    use super::List;

    fn text(env: &mut JNIEnv<'_>, value: &JString<'_>) -> String {
        env.get_string(value).map(Into::into).unwrap_or_default()
    }

    /// A list as JSON, or null when it failed. A panic must not cross into Java.
    fn answer(env: &mut JNIEnv<'_>, work: impl FnOnce() -> List) -> jstring {
        catch_unwind(AssertUnwindSafe(work))
            .ok()
            .and_then(|list| serde_json::to_string(&list).ok())
            .and_then(|json| env.new_string(json).ok())
            .map_or(std::ptr::null_mut(), |json| json.into_raw())
    }

    /// [`super::shown`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_tasksShown(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        answer(&mut env, || super::shown(&data))
    }

    /// [`super::refresh`]. The app's configuration and data share one folder on Android.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_tasksRefresh(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        today: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        let today = text(&mut env, &today);
        answer(&mut env, || super::refresh(&data, &data, &today))
    }

    /// [`super::tick`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_taskTick(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        today: JString<'_>,
        id: jlong,
        done: jboolean,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        let today = text(&mut env, &today);
        answer(&mut env, || {
            super::tick(&data, &data, &today, id as u64, done != 0)
        })
    }

    /// [`super::ask`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_taskAsk(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        kind: JString<'_>,
        id: jlong,
    ) {
        let data = PathBuf::from(text(&mut env, &data));
        let kind = text(&mut env, &kind);
        let _ = catch_unwind(AssertUnwindSafe(|| super::ask(&data, &kind, id as u64)));
    }
}

#[cfg(test)]
#[path = "task_widget_tests.rs"]
mod tests;
