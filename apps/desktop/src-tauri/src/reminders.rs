//! Reminders of tasks: a summary of the day, a notification for each task whose
//! date has come, and one at the time of a task that has a time. What is sent, when and by which dates is the user's
//! choice on each device (Settings → Tasks), kept in `reminders.json`.
//!
//! They are for the notebook opened last. On a computer the app has to run:
//! its page asks every half a minute ([`reminders_tick`]). On a phone Android
//! wakes `Reminders.kt`, also with the app closed.
//!
//! Each is sent once, and noted before it is shown: one that is lost is
//! better than one that comes again and again. Reading the tasks opens the
//! notebook read-only and writes nothing in it.

use std::{
    io,
    path::Path,
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use pkm_core::{
    task_dates::{parse_clock, parse_natural_date},
    tasks_query::QueryTask,
};
use pkm_vault_fs::{SeenTask, Vault};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::{
    AppConfig, CommandError, Session, command_task, failed,
    task_widget::{Opening, title},
    vaults::Registry,
};

const FILE: &str = "reminders.json";
/// The tasks of the last notifications, for a tap on one of them.
const SHOWN: &str = "reminders-shown.json";
/// More tasks than this at once are one notification for the rest.
const MOST: usize = 6;
/// What a summary names.
const NAMED: usize = 4;
const KEPT: usize = 60;
/// A notebook that could not be read is tried again after this.
const AGAIN: Duration = Duration::from_secs(15 * 60);

static FILES: Mutex<()> = Mutex::new(());
static FAILED: Mutex<Option<Instant>> = Mutex::new(None);
static TIMES: Mutex<Option<Times>> = Mutex::new(None);

/// When the tasks with a time come, as last read. A computer asks every minute,
/// and reading a very large notebook takes seconds: it is then read less often.
struct Times {
    vault: String,
    choices: Choices,
    read: Instant,
    took: Duration,
    /// `YYYY-MM-DD HH:MM`
    moments: Vec<String>,
}

impl Times {
    fn holds(&self, vault: &str, choices: &Choices) -> bool {
        self.vault == vault && self.choices == *choices && self.read.elapsed() < self.took * 100
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Choices {
    on: bool,
    /// The dates that count.
    due: bool,
    scheduled: bool,
    start: bool,
    /// One notification for the whole day, at `HH:MM`.
    summary: bool,
    summary_at: String,
    /// One for each task whose date has come, at `HH:MM`.
    each: bool,
    each_at: String,
    /// One at the time of each task that has a time.
    timed: bool,
}

impl Default for Choices {
    fn default() -> Self {
        Self {
            on: false,
            due: true,
            scheduled: false,
            start: false,
            summary: true,
            summary_at: "08:00".into(),
            each: false,
            each_at: "09:00".into(),
            timed: true,
        }
    }
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Saved {
    choices: Choices,
    /// The last day each was sent.
    summary_day: String,
    each_day: String,
    /// Up to when tasks with a time were told, `YYYY-MM-DD HH:MM`.
    timed_to: String,
    next: u64,
}

/// One notification.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Notice {
    /// What [`opening`] knows it by.
    pub id: u64,
    pub title: String,
    pub body: String,
}

#[derive(Debug, Default, Serialize)]
pub struct Answer {
    pub notices: Vec<Notice>,
    /// When to look again, `YYYY-MM-DD HH:MM` by the device's clock; it may be
    /// over already. None when nothing is to be sent.
    pub next: Option<String>,
    /// The notebook could not be read: try again soon.
    pub retry: bool,
}

#[derive(Deserialize, Serialize)]
struct Shown {
    id: u64,
    vault: String,
    task: Option<SeenTask>,
}

fn read<T: serde::de::DeserializeOwned + Default>(folder: &Path, name: &str) -> T {
    std::fs::read(folder.join(name))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn write<T: Serialize>(folder: &Path, name: &str, value: &T) -> io::Result<()> {
    let bytes = serde_json::to_vec(value).map_err(io::Error::other)?;
    crate::durable_file::write_file_durably(&folder.join(name), &bytes, None)
}

/// `2026-12-31 08:00` as its day and its time.
fn moment(now: &str) -> Option<(&str, &str)> {
    let (day, time) = now.split_once(' ')?;
    (parse_natural_date(day, day).as_deref() == Some(day) && is_time(time)).then_some((day, time))
}

fn is_time(time: &str) -> bool {
    parse_clock(time).as_deref() == Some(time)
}

impl Choices {
    /// Whether a date is chosen, without which there is nothing to send.
    fn any(&self) -> bool {
        self.on && (self.due || self.scheduled || self.start)
    }
    fn wants_summary(&self) -> bool {
        self.any() && self.summary
    }
    fn wants_each(&self) -> bool {
        self.any() && self.each
    }
    fn wants_timed(&self) -> bool {
        self.any() && self.timed
    }

    /// When a task with a time comes, by each chosen date.
    fn moments<'a>(
        &self,
        task: &'a QueryTask,
    ) -> impl Iterator<Item = (String, &'a str, &'static str)> {
        let time = task.time.as_deref().filter(|_| self.timed);
        self.dates(task)
            .filter_map(move |(date, field)| Some((format!("{date} {}", time?), date, field)))
    }

    /// The chosen dates of a task, with what each means.
    fn dates<'a>(&self, task: &'a QueryTask) -> impl Iterator<Item = (&'a str, &'static str)> {
        [
            (self.due, &task.due, "due"),
            (self.scheduled, &task.scheduled, "scheduled"),
            (self.start, &task.start, "start"),
        ]
        .into_iter()
        .filter(|(chosen, _, field)| *chosen && !task.invalid_dates.iter().any(|bad| bad == field))
        .filter_map(|(_, date, field)| Some((date.as_deref()?, field)))
    }
}

impl Saved {
    /// Takes new choices. A time that is over today counts from tomorrow on:
    /// nobody who switches this on in the evening wants the morning's summary.
    fn choose(&mut self, choices: Choices, day: &str, time: &str) {
        let since = |at: &str| {
            if at <= time {
                day.to_owned()
            } else {
                String::new()
            }
        };
        let before = std::mem::replace(&mut self.choices, choices);
        let now = &self.choices;
        if now.wants_summary() && (!before.wants_summary() || before.summary_at != now.summary_at) {
            self.summary_day = since(&now.summary_at);
        }
        if now.wants_each() && (!before.wants_each() || before.each_at != now.each_at) {
            self.each_day = since(&now.each_at);
        }
        self.timed_to = format!("{day} {time}");
    }

    fn next(&self, day: &str, moments: &[String]) -> Option<String> {
        let at = |wanted: bool, at: &str, sent: &str| {
            let on = if sent == day {
                parse_natural_date("tomorrow", day)?
            } else {
                day.to_owned()
            };
            wanted.then(|| format!("{on} {at}"))
        };
        let choices = &self.choices;
        let summary = at(
            choices.wants_summary(),
            &choices.summary_at,
            &self.summary_day,
        );
        let each = at(choices.wants_each(), &choices.each_at, &self.each_day);
        let timed = moments
            .iter()
            .filter(|moment| choices.wants_timed() && **moment > self.timed_to)
            .min();
        summary.into_iter().chain(each).chain(timed.cloned()).min()
    }
}

fn load(config: &Path) -> Saved {
    let _one = FILES.lock().unwrap_or_else(PoisonError::into_inner);
    read(config, FILE)
}

fn save(config: &Path, choices: Choices, now: &str) -> io::Result<()> {
    let (Some((day, time)), true) = (
        moment(now),
        is_time(&choices.summary_at) && is_time(&choices.each_at),
    ) else {
        return Err(io::ErrorKind::InvalidInput.into());
    };
    let _one = FILES.lock().unwrap_or_else(PoisonError::into_inner);
    let mut saved: Saved = read(config, FILE);
    saved.choose(choices, day, time);
    write(config, FILE, &saved)
}

/// When the next one is to be sent.
#[cfg(any(target_os = "android", test))]
pub fn next(config: &Path, data: &Path, now: &str) -> Answer {
    let Some((day, _)) = moment(now) else {
        return Answer::default();
    };
    let saved = load(config);
    if saved.choices.wants_timed() {
        // Without the tasks, the rest is still sent in time.
        let read = read_tasks(config, data, None, &saved.choices);
        if let Some(Err(error)) = read {
            log_line!("reminders: the tasks could not be read: {error}");
        }
    }
    Answer {
        next: saved.next(day, &known_moments(&place(config, &None), &saved.choices)),
        ..Answer::default()
    }
}

fn known_moments(vault: &str, choices: &Choices) -> Vec<String> {
    let known = TIMES.lock().unwrap_or_else(PoisonError::into_inner);
    known
        .as_ref()
        .filter(|times| times.vault == vault && times.choices == *choices)
        .map(|times| times.moments.clone())
        .unwrap_or_default()
}

/// What [`TIMES`] knows a notebook by: the open one, or the one opened last.
fn place(config: &Path, open: &Option<(String, Arc<Vault>)>) -> String {
    let id = open.as_ref().map_or("", |(id, _)| id);
    format!("{}\n{id}", config.display())
}

type Read = Result<(String, Vec<SeenTask>), String>;

/// The open tasks of the `open` notebook, or else of the one opened last. None
/// when there is no notebook.
fn read_tasks(
    config: &Path,
    data: &Path,
    open: Option<(String, Arc<Vault>)>,
    choices: &Choices,
) -> Option<Read> {
    let read = Instant::now();
    let vault = place(config, &open);
    let found = open.map(Ok).or_else(|| opened_last(config, data))?;
    let all = found.and_then(|(id, vault)| Ok((id, open_tasks(&vault)?)));
    let moments = all.iter().flat_map(|(_, tasks)| tasks);
    let moments = moments.flat_map(|seen| choices.moments(&seen.task));
    let times = Times {
        vault,
        choices: choices.clone(),
        moments: moments.map(|(moment, ..)| moment).collect(),
        read,
        took: read.elapsed(),
    };
    *TIMES.lock().unwrap_or_else(PoisonError::into_inner) = Some(times);
    Some(all)
}

/// What is to be shown at `now`, from the `open` notebook with its id, or else
/// the one opened last. It counts as shown from then on.
pub fn remind(config: &Path, data: &Path, now: &str, open: Option<(String, Arc<Vault>)>) -> Answer {
    let Some((day, time)) = moment(now) else {
        return Answer::default();
    };
    let _one = FILES.lock().unwrap_or_else(PoisonError::into_inner);
    let mut saved: Saved = read(config, FILE);
    let choices = saved.choices.clone();
    let summary =
        choices.wants_summary() && saved.summary_day != day && *choices.summary_at <= *time;
    let each = choices.wants_each() && saved.each_day != day && *choices.each_at <= *time;
    let vault = place(config, &open);
    let came = |moment: &str| *saved.timed_to < *moment && *moment <= *now;
    let timed = choices.wants_timed() && *saved.timed_to < *now && {
        let known = TIMES.lock().unwrap_or_else(PoisonError::into_inner);
        let known = known.as_ref().filter(|times| times.holds(&vault, &choices));
        known.is_none_or(|times| times.moments.iter().any(|moment| came(moment)))
    };
    let mut answer = Answer::default();
    if summary || each || timed {
        // Without a notebook there is nothing to remind of.
        if let Some(read_now) = read_tasks(config, data, open, &choices) {
            let (id, tasks) = match read_now {
                Ok(tasks) => tasks,
                Err(error) => {
                    log_line!("reminders: the tasks could not be read: {error}");
                    answer.retry = true;
                    answer.next = saved.next(day, &[]);
                    return answer;
                }
            };
            let (each_day, timed_to) = (saved.each_day.clone(), saved.timed_to.clone());
            let mut shown: Vec<Shown> = read(data, SHOWN);
            let mut tell = |(title, body, task): Words| {
                saved.next += 1;
                shown.push(Shown {
                    id: saved.next,
                    vault: id.clone(),
                    task,
                });
                answer.notices.push(Notice {
                    id: saved.next,
                    title,
                    body,
                });
            };
            if summary && let Some(words) = summary_of(&choices, &tasks, day) {
                tell(words);
            }
            if each {
                each_of(&choices, &tasks, &each_day, day)
                    .into_iter()
                    .for_each(&mut tell);
            }
            if timed {
                timed_of(&choices, &tasks, &timed_to, now)
                    .into_iter()
                    .for_each(&mut tell);
            }
            shown.drain(..shown.len().saturating_sub(KEPT));
            if !answer.notices.is_empty()
                && let Err(error) = write(data, SHOWN, &shown)
            {
                // They then open the list instead of the task.
                log_line!("reminders: {error}");
            }
        }
        if summary {
            day.clone_into(&mut saved.summary_day);
        }
        if each {
            day.clone_into(&mut saved.each_day);
        }
        // Not a write every minute only to say that nothing came.
        let hour = |moment: &str| moment.get(..13).map(str::to_owned);
        let note =
            summary || each || !answer.notices.is_empty() || hour(&saved.timed_to) != hour(now);
        now.clone_into(&mut saved.timed_to);
        if note && let Err(error) = write(config, FILE, &saved) {
            log_line!("reminders: not shown, because they would come again: {error}");
            answer.notices.clear();
            answer.retry = true;
        }
    }
    answer.next = saved.next(day, &known_moments(&vault, &choices));
    answer
}

/// The notebook opened last, read-only.
fn opened_last(config: &Path, data: &Path) -> Option<Result<(String, Arc<Vault>), String>> {
    let last = Registry::new(config.to_path_buf())
        .list()
        .into_iter()
        .find(|vault| vault.location.is_dir())?;
    let opened = crate::open_vault_at(&last.location, false, None, Some(data), &last.id);
    Some(match opened {
        Ok((vault, _)) => Ok((last.id, Arc::new(vault))),
        Err(error) => Err(error.to_string()),
    })
}

fn open_tasks(vault: &Vault) -> Result<Vec<SeenTask>, String> {
    let filter = vault
        .task_filter()
        .map_err(|error| error.code().to_owned())?;
    let mut tasks: Vec<SeenTask> = vault
        .index_tasks(Some(&filter))
        .map_err(|error| error.code().to_owned())?
        .into_iter()
        .filter(|hit| !matches!(hit.task.status.as_str(), "done" | "cancelled"))
        .map(|hit| SeenTask {
            revision: hit.revision,
            task: hit.task,
        })
        .collect();
    tasks.sort_by(|a, b| {
        let key = |seen: &SeenTask| (crate::task_widget::rank(&seen.task), seen.task.path.clone());
        key(a)
            .cmp(&key(b))
            .then_with(|| a.task.start_byte.cmp(&b.task.start_byte))
    });
    Ok(tasks)
}

/// Title, body, and the task it opens; without one, the list.
type Words = (String, String, Option<SeenTask>);

fn count(number: usize) -> String {
    match number {
        1 => "1 task".into(),
        number => format!("{number} tasks"),
    }
}

/// The day in one notification: what has a chosen date today, and what is
/// overdue. Nothing for a day without any.
fn summary_of(choices: &Choices, tasks: &[SeenTask], day: &str) -> Option<Words> {
    let (mut today, mut late) = (Vec::new(), Vec::new());
    let mut ordered: Vec<&SeenTask> = tasks.iter().collect();
    // What has a time comes first, in its order.
    ordered.sort_by_key(|seen| seen.task.time.as_deref().unwrap_or("~"));
    for SeenTask { task, .. } in ordered {
        if choices.dates(task).any(|(date, _)| date == day) {
            today.push(match &task.time {
                Some(time) => format!("{time} {}", title(task)),
                None => title(task),
            });
        } else if choices
            .dates(task)
            .any(|(date, field)| field == "due" && date < day)
        {
            late.push(title(task));
        }
    }
    let said = match (today.len(), late.len()) {
        (0, 0) => return None,
        (0, late) => format!("{} overdue", count(late)),
        (today, 0) => format!("{} for today", count(today)),
        (today, late) => format!("{} for today, {late} overdue", count(today)),
    };
    today.append(&mut late);
    let more = today.len().saturating_sub(NAMED);
    today.truncate(NAMED);
    let mut names = today.join("\n");
    if more > 0 {
        names.push_str(&format!("\nand {more} more"));
    }
    Some((said, names, None))
}

/// A notification for each task whose date has come since the `last` day this
/// was done, without those that come at a time of their own.
fn each_of(choices: &Choices, tasks: &[SeenTask], last: &str, day: &str) -> Vec<Words> {
    let found = tasks
        .iter()
        .filter(|seen| !choices.timed || seen.task.time.is_none())
        .filter_map(|seen| {
            let (date, field) = choices.dates(&seen.task).find(|(date, _)| {
                // The computer was off for a few days: what came then counts, too.
                *date == day || (!last.is_empty() && last < *date && *date < day)
            })?;
            Some((
                title(&seen.task),
                come(field, date, day),
                Some(seen.clone()),
            ))
        })
        .collect();
    few(found)
}

/// A notification for each task whose time came after `last`, up to `now`.
fn timed_of(choices: &Choices, tasks: &[SeenTask], last: &str, now: &str) -> Vec<Words> {
    let day = now.split(' ').next().unwrap_or_default();
    let mut found: Vec<(String, Words)> = tasks
        .iter()
        .filter_map(|seen| {
            let came = choices
                .moments(&seen.task)
                .filter(|(moment, ..)| *last < **moment && **moment <= *now);
            let (moment, date, field) = came.max_by(|a, b| a.0.cmp(&b.0))?;
            let body = format!("{}, {}", come(field, date, day), &moment[date.len() + 1..]);
            Some((moment, (title(&seen.task), body, Some(seen.clone()))))
        })
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    few(found.into_iter().map(|(_, words)| words).collect())
}

/// What a date of a task means on `day`.
fn come(field: &str, date: &str, day: &str) -> String {
    let when = if date == day {
        "today".to_owned()
    } else if parse_natural_date("yesterday", day).as_deref() == Some(date) {
        "yesterday".to_owned()
    } else {
        format!("on {date}")
    };
    match (field, date != day) {
        ("due", false) => format!("Due {when}"),
        ("due", true) => format!("Was due {when}"),
        ("scheduled", false) => format!("Scheduled for {when}"),
        ("scheduled", true) => format!("Was scheduled {when}"),
        (_, false) => format!("Starts {when}"),
        (_, true) => format!("Started {when}"),
    }
}

fn few(mut found: Vec<Words>) -> Vec<Words> {
    if found.len() > MOST {
        let rest = found.split_off(MOST - 1);
        found.push((
            format!("{} more tasks", rest.len()),
            "Open the tasks to see them all.".into(),
            None,
        ));
    }
    found
}

/// What a tap on a notification opens. One long gone opens the list.
pub fn opening(data: &Path, id: u64) -> Opening {
    let shown: Vec<Shown> = read(data, SHOWN);
    let (vault, task) = shown
        .into_iter()
        .find(|shown| shown.id == id)
        .map(|shown| (shown.vault, shown.task))
        .unwrap_or_default();
    Opening {
        kind: if task.is_some() { "task" } else { "list" }.into(),
        vault,
        task,
        path: None,
    }
}

/// What a test notification says.
const SAMPLE: (&str, &str) = (
    "This is a reminder",
    "Frostflake will tell you about your tasks like this.",
);

#[tauri::command]
pub async fn reminders_load(config: State<'_, AppConfig>) -> Result<Choices, CommandError> {
    let dir = config.dir.clone();
    command_task(move || Ok(load(&dir).choices)).await
}

/// `now` is the device's own clock, `YYYY-MM-DD HH:MM`.
#[tauri::command]
pub async fn reminders_save(
    config: State<'_, AppConfig>,
    choices: Choices,
    now: String,
) -> Result<(), CommandError> {
    let dir = config.dir.clone();
    command_task(move || {
        save(&dir, choices, &now)
            .map_err(|_| failed("settings_failed", "The reminders could not be saved."))
    })
    .await
}

/// Shows one now, so that the user sees what it looks like and that it comes.
#[tauri::command]
pub async fn reminders_try(app: AppHandle) -> Result<(), CommandError> {
    command_task(move || {
        let (title, body) = SAMPLE;
        let sample = Notice {
            id: 0,
            title: title.into(),
            body: body.into(),
        };
        send::show(&app, &sample).map_err(|error| {
            log_line!("reminders: {error}");
            failed(
                "notification_failed",
                "This computer did not take the notification.",
            )
        })
    })
    .await
}

/// Computers only: the page asks this every half a minute.
#[tauri::command]
pub async fn reminders_tick(app: AppHandle, now: String) -> Result<(), CommandError> {
    let waits = |failed: &Option<Instant>| failed.is_some_and(|at| at.elapsed() < AGAIN);
    if waits(&FAILED.lock().unwrap_or_else(PoisonError::into_inner)) {
        return Ok(());
    }
    command_task(move || {
        let config = app.state::<AppConfig>().dir.clone();
        let data = app.path().app_data_dir().unwrap_or_else(|_| config.clone());
        let open = app
            .state::<Session>()
            .get()
            .map(|open| (open.info().id.unwrap_or_default(), open.vault.clone()));
        let answer = remind(&config, &data, &now, open);
        *FAILED.lock().unwrap_or_else(PoisonError::into_inner) = answer.retry.then(Instant::now);
        for notice in &answer.notices {
            if let Err(error) = send::show(&app, notice) {
                log_line!("reminders: a notification was not shown: {error}");
            }
        }
        Ok(())
    })
    .await
}

/// A click on a notification: the window comes to the front, and its page asks
/// what to open, as after a tap on the phone's widget.
#[cfg(any(target_os = "linux", windows))]
fn clicked(app: &AppHandle, id: u64) {
    if id != 0
        && let Ok(data) = app.path().app_data_dir()
    {
        crate::task_widget::ask_for(opening(&data, id));
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.eval("dispatchEvent(new Event('focus'))");
    }
}

/// The system's own notifications. From a Flatpak they go through its portal.
#[cfg(target_os = "linux")]
mod send {
    use std::{
        collections::HashMap,
        sync::{Mutex, PoisonError},
    };

    use tauri::AppHandle;
    use zbus::{
        blocking::{Connection, MessageIterator, Proxy},
        message::Type,
        zvariant::{OwnedValue, Value},
    };

    use super::Notice;

    const PLAIN: (&str, &str) = (
        "org.freedesktop.Notifications",
        "/org/freedesktop/Notifications",
    );
    const PORTAL: (&str, &str) = (
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
    );
    const PORTAL_NOTIFICATION: &str = "org.freedesktop.portal.Notification";

    /// Kept, because a click is told to the connection that asked.
    static BUS: Mutex<Option<Connection>> = Mutex::new(None);
    /// The desktop's numbers of what is shown, and ours.
    static NUMBERS: Mutex<Vec<(u32, u64)>> = Mutex::new(Vec::new());

    fn sandboxed() -> bool {
        std::path::Path::new("/.flatpak-info").exists()
    }

    fn bus(app: &AppHandle) -> zbus::Result<Connection> {
        let mut kept = BUS.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(bus) = &*kept {
            return Ok(bus.clone());
        }
        let bus = Connection::session()?;
        let portal = sandboxed();
        let rule = zbus::MatchRule::builder()
            .msg_type(Type::Signal)
            .interface(if portal { PORTAL_NOTIFICATION } else { PLAIN.0 })?
            .member("ActionInvoked")?
            .build();
        let clicks = MessageIterator::for_match_rule(rule, &bus, Some(16))?;
        let app = app.clone();
        std::thread::spawn(move || {
            for message in clicks.flatten() {
                let body = message.body();
                let id = if portal {
                    body.deserialize::<(String, String, Vec<OwnedValue>)>()
                        .ok()
                        .and_then(|(id, ..)| id.strip_prefix("reminder-")?.parse().ok())
                } else {
                    body.deserialize::<(u32, String)>()
                        .ok()
                        .and_then(|(number, _)| {
                            let numbers = NUMBERS.lock().unwrap_or_else(PoisonError::into_inner);
                            Some(numbers.iter().find(|(shown, _)| *shown == number)?.1)
                        })
                };
                if let Some(id) = id {
                    super::clicked(&app, id);
                }
            }
            // The bus went away, for example with the session.
            *BUS.lock().unwrap_or_else(PoisonError::into_inner) = None;
        });
        *kept = Some(bus.clone());
        Ok(bus)
    }

    pub fn show(app: &AppHandle, notice: &Notice) -> Result<(), String> {
        shown(app, notice).map_err(|error| error.to_string())
    }

    fn shown(app: &AppHandle, notice: &Notice) -> zbus::Result<()> {
        let bus = bus(app)?;
        if sandboxed() {
            let about: HashMap<&str, Value<'_>> = HashMap::from([
                ("title", Value::from(notice.title.as_str())),
                ("body", Value::from(notice.body.as_str())),
                ("default-action", Value::from("open")),
            ]);
            let portal = Proxy::new(&bus, PORTAL.0, PORTAL.1, PORTAL_NOTIFICATION)?;
            return portal.call(
                "AddNotification",
                &(format!("reminder-{}", notice.id), about),
            );
        }
        // The desktop may read the text as markup.
        let body = notice
            .body
            .replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;");
        let hints: HashMap<&str, Value<'_>> =
            HashMap::from([("desktop-entry", Value::from("dev.frostflake.Frostflake"))]);
        let number: u32 = Proxy::new(&bus, PLAIN.0, PLAIN.1, PLAIN.0)?.call(
            "Notify",
            &(
                "Frostflake",
                0_u32,
                "dev.frostflake.Frostflake",
                &notice.title,
                body,
                ["default", "Open"].as_slice(),
                hints,
                -1_i32,
            ),
        )?;
        let mut numbers = NUMBERS.lock().unwrap_or_else(PoisonError::into_inner);
        numbers.push((number, notice.id));
        let old = numbers.len().saturating_sub(super::KEPT);
        numbers.drain(..old);
        Ok(())
    }
}

#[cfg(windows)]
mod send {
    use std::sync::{Mutex, PoisonError};

    use tauri::AppHandle;
    use windows::{
        Data::Xml::Dom::XmlDocument,
        Foundation::TypedEventHandler,
        UI::Notifications::{ToastNotification, ToastNotificationManager},
        core::{HSTRING, IInspectable},
    };

    use super::Notice;

    /// Windows tells a click only to what still exists.
    static SHOWN: Mutex<Vec<ToastNotification>> = Mutex::new(Vec::new());

    fn plain(text: &str) -> String {
        text.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    }

    pub fn show(app: &AppHandle, notice: &Notice) -> Result<(), String> {
        shown(app, notice).map_err(|error| error.to_string())
    }

    fn shown(app: &AppHandle, notice: &Notice) -> windows::core::Result<()> {
        let text = XmlDocument::new()?;
        text.LoadXml(&HSTRING::from(format!(
            "<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>",
            plain(&notice.title),
            plain(&notice.body)
        )))?;
        let toast = ToastNotification::CreateToastNotification(&text)?;
        let (id, handle) = (notice.id, app.clone());
        toast.Activated(&TypedEventHandler::<ToastNotification, IInspectable>::new(
            move |_, _| {
                super::clicked(&handle, id);
                Ok(())
            },
        ))?;
        // The installer gives the app's shortcut this name; Windows asks for it.
        let name = HSTRING::from(app.config().identifier.as_str());
        ToastNotificationManager::CreateToastNotifierWithId(&name)?.Show(&toast)?;
        let mut shown = SHOWN.lock().unwrap_or_else(PoisonError::into_inner);
        shown.push(toast);
        let old = shown.len().saturating_sub(super::KEPT);
        shown.drain(..old);
        Ok(())
    }
}

/// A phone's come from `Reminders.kt`.
#[cfg(not(any(target_os = "linux", windows)))]
mod send {
    pub fn show(_app: &tauri::AppHandle, _notice: &super::Notice) -> Result<(), String> {
        Err("not on this system".into())
    }
}

/// What `Reminders.kt` calls, whether the app is open or not.
#[cfg(target_os = "android")]
mod android {
    use std::{
        panic::{AssertUnwindSafe, catch_unwind},
        path::PathBuf,
    };

    use jni::{
        JNIEnv,
        objects::{JClass, JString},
        sys::{jboolean, jstring},
    };

    /// [`super::remind`], or with `look` only [`super::next`], as JSON; null
    /// when it failed. A panic must not cross into Java.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_remind(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        now: JString<'_>,
        look: jboolean,
    ) -> jstring {
        let mut text = |value: &JString<'_>| -> String {
            env.get_string(value).map(Into::into).unwrap_or_default()
        };
        let (data, now) = (PathBuf::from(text(&data)), text(&now));
        catch_unwind(AssertUnwindSafe(|| {
            if look != 0 {
                super::next(&data, &data, &now)
            } else {
                super::remind(&data, &data, &now, None)
            }
        }))
        .ok()
        .and_then(|answer| serde_json::to_string(&answer).ok())
        .and_then(|json| env.new_string(json).ok())
        .map_or(std::ptr::null_mut(), |json| json.into_raw())
    }
}

#[cfg(test)]
#[path = "reminders_tests.rs"]
mod tests;
