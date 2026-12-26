//! The tasks a window shows. Of a vault with very many only some go there,
//! with how many there are: the core counts, filters and chooses. What it
//! needs of each task is kept in a few bytes, so that a question after one
//! changed note reads that note only.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};

use serde::{Deserialize, Serialize};

use pkm_core::tasks::TaskSettings;
use pkm_retrieval::metadata::{self, TagMatch, Task, tag_matches};
use pkm_retrieval::task_api::query_task;
use pkm_retrieval::task_objects;

use crate::bases::is_template_file;
use crate::note_cache::{Need, NoteTasks};
use crate::tasks::QueryTaskHit;
use crate::{Vault, VaultError};

/// Tasks one answer holds at most.
pub const MOST_TASKS: usize = 20_000;

/// Which tasks to give. Every part that is there must fit.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct TaskAsk {
    /// As in [`Vault::index_tasks`].
    pub global_filter: Option<String>,
    /// Only of these notes.
    pub paths: Option<Vec<String>>,
    /// In this folder or below it.
    pub folder: Option<String>,
    /// In the task or in its note's name.
    pub words: Option<String>,
    /// This tag or one below it.
    pub tag: Option<String>,
    /// `none` for tasks without one.
    pub priority: Option<String>,
    /// Inclusive bounds; a task without a due date is outside.
    pub due_from: Option<String>,
    pub due_to: Option<String>,
    /// Only of these columns.
    pub columns: Option<Vec<Column>>,
    /// `YYYY-MM-DD`: what was due before it is overdue.
    pub today: String,
    /// At most [`MOST_TASKS`], which is also the default.
    pub most: Option<usize>,
}

/// Where the board shows a task.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Column {
    Todo,
    InProgress,
    Done,
    Cancelled,
}

impl Column {
    fn of(status: &str, settings: &TaskSettings) -> Self {
        match status {
            "open" => return Self::Todo,
            "in_progress" => return Self::InProgress,
            "done" => return Self::Done,
            "cancelled" => return Self::Cancelled,
            _ => {}
        }
        let own = settings
            .statuses
            .iter()
            .find(|own| own.symbol == status || own.name == status);
        match own {
            Some(own) if own.symbol != "h" => match own.kind.as_str() {
                "IN_PROGRESS" => Self::InProgress,
                "DONE" => Self::Done,
                "CANCELLED" => Self::Cancelled,
                _ => Self::Todo,
            },
            _ => Self::Todo,
        }
    }
}

/// How many tasks there are, by column: `columns` and the due dates asked for
/// do not count here, all other parts of the question do.
#[derive(Clone, Copy, Debug, Default, Serialize, PartialEq, Eq)]
pub struct TaskTally {
    pub todo: usize,
    pub in_progress: usize,
    pub done: usize,
    pub cancelled: usize,
    /// Of those to do and in progress.
    pub overdue: usize,
    /// The notes they are in.
    pub notes: usize,
}

#[derive(Debug, Serialize)]
pub struct TasksFound {
    /// By path and position. When there are more than asked for, each column
    /// gives its share: what is due first, and what was done last.
    pub tasks: Vec<QueryTaskHit>,
    /// How many fit the whole question.
    pub total: usize,
    pub counts: TaskTally,
}

/// What choosing needs of a task.
#[derive(Clone, Copy)]
struct Slim {
    /// As a number like 20261231; [`NEVER`] without one.
    due: u32,
    ended: u32,
    column: Column,
    priority: u8,
}

const NEVER: u32 = u32::MAX;
const PRIORITIES: [&str; 5] = ["highest", "high", "medium", "low", "lowest"];

fn day(text: Option<&str>) -> u32 {
    let digits = text.map(|text| text.replace('-', ""));
    digits
        .filter(|digits| digits.len() == 8)
        .and_then(|digits| digits.parse().ok())
        .unwrap_or(NEVER)
}

fn priority(name: Option<&str>) -> u8 {
    let at = |name| PRIORITIES.iter().position(|known| *known == name);
    name.and_then(at).unwrap_or(PRIORITIES.len()) as u8
}

impl Slim {
    fn of(task: &Task, settings: &TaskSettings) -> Self {
        let ended = task.completion.as_deref().or(task.cancelled.as_deref());
        Self {
            due: day(task.due.as_deref()),
            ended: day(ended),
            column: Column::of(&task.state, settings),
            priority: priority(task.priority.as_deref()),
        }
    }

    /// Lower comes first in its column.
    fn rank(self) -> u32 {
        match self.column {
            Column::Todo | Column::InProgress => self.due,
            // Without a day last.
            Column::Done | Column::Cancelled if self.ended == NEVER => NEVER,
            Column::Done | Column::Cancelled => NEVER - 1 - self.ended,
        }
    }
}

/// The tasks of the notes of one vault, for one filter and its settings.
#[derive(Default)]
pub(crate) struct KnownTasks {
    known: Mutex<Known>,
    /// The last question with words: an older one stops.
    asked: AtomicU64,
    /// Held by a `tasks` query while it runs.
    pub(crate) query: Mutex<()>,
}

#[derive(Default)]
struct Known {
    /// What else they depend on.
    under: String,
    /// By a hash of the path, with the mark of the note as it was read.
    notes: HashMap<u64, (u64, Box<[Slim]>)>,
}

impl Vault {
    /// The tasks that fit `ask`. A question with words or a tag, which has to
    /// look at every task, ends with [`VaultError::Stopped`] when another one
    /// comes.
    pub fn find_tasks(&self, ask: &TaskAsk) -> Result<TasksFound, VaultError> {
        let settings = self.task_settings()?;
        let filter = ask.global_filter.as_deref().filter(|tag| !tag.is_empty());
        let templates = self.templates_folder();
        let folder = ask.folder.as_deref().unwrap_or("").trim_matches('/');
        let words = ask.words.as_deref().unwrap_or("").trim().to_lowercase();
        let tag = metadata::normalize_tag(ask.tag.as_deref().unwrap_or(""));
        let in_text = !words.is_empty() || !tag.is_empty();
        let asked = &self.known_tasks.asked;
        let number = asked.fetch_add(u64::from(in_text), Ordering::Relaxed) + 1;
        let wanted: Option<std::collections::HashSet<&str>> = ask
            .paths
            .as_ref()
            .map(|paths| paths.iter().map(String::as_str).collect());
        let under = format!("{filter:?} {:?}", settings.statuses);
        // Held to the end: those who ask at the same time read nothing twice, and
        // only one of them has the list of the notes.
        let mut known = self
            .known_tasks
            .known
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if known.under != under {
            *known = Known {
                under,
                ..Known::default()
            };
        }
        let notes = self.scan_notes(Need::Tasks(filter), |path| {
            !is_template_file(path, &templates)
                && wanted.as_ref().is_none_or(|wanted| wanted.contains(path))
                && (folder.is_empty()
                    || path
                        .strip_prefix(folder)
                        .is_some_and(|rest| rest.starts_with('/')))
        })?;
        let (from, to) = (ask.due_from.as_deref(), ask.due_to.as_deref());
        let (from, to) = (from.map(|from| day(Some(from))), to.map(|to| day(Some(to))));
        let with = ask.priority.as_deref().filter(|name| !name.is_empty());
        let with = with.map(|name| priority(Some(name)));
        // The parts that say when and where a task is shown, which are not counted by.
        let fits = |task: &Slim| {
            let column = |columns: &Vec<Column>| columns.contains(&task.column);
            ask.columns.as_ref().is_none_or(column)
                && from.is_none_or(|from| task.due != NEVER && task.due >= from)
                && to.is_none_or(|to| task.due <= to)
        };
        let text_fits = |path: &str, tasks: &NoteTasks, at: usize| {
            let task = &tasks.tasks[at];
            let title = || task_objects::plain_title(&task.text).to_lowercase();
            let name = || pkm_retrieval::find::label(path).to_lowercase();
            let tagged = |own: &String| tag_matches(own, &tag, TagMatch::Descendants);
            (tag.is_empty() || task.tags.iter().any(tagged))
                && (words.is_empty() || title().contains(&words) || name().contains(&words))
        };

        let today = day(Some(&ask.today));
        let mut counts = TaskTally::default();
        // Which task of which note, with its rank and column.
        let mut found: Vec<(Column, u32, u32, u32)> = Vec::new();
        let mut seen = 0;
        let read = notes.each_marked(|note, path, mark, parsed| {
            if in_text && asked.load(Ordering::Relaxed) != number {
                return Err(VaultError::Stopped);
            }
            let key = key_of(path);
            let kept = known
                .notes
                .get(&key)
                .filter(|(at, _)| mark != 0 && *at == mark);
            let mut own = None;
            if kept.is_none() || in_text {
                let Some(parsed) = parsed()? else {
                    return Ok(());
                };
                let tasks = parsed.tasks_for(path, filter)?;
                if kept.is_none() {
                    let slim = tasks.tasks.iter().map(|task| Slim::of(task, &settings));
                    let slim = slim.collect();
                    known.notes.insert(key, (mark, slim));
                }
                own = Some(tasks);
            }
            seen += 1;
            let mut counted = false;
            for (at, task) in known.notes[&key].1.iter().enumerate() {
                let text = |own: &NoteTasks| !in_text || text_fits(path, own, at);
                if with.is_some_and(|with| task.priority != with) || !own.as_ref().is_none_or(text)
                {
                    continue;
                }
                match task.column {
                    Column::Todo => counts.todo += 1,
                    Column::InProgress => counts.in_progress += 1,
                    Column::Done => counts.done += 1,
                    Column::Cancelled => counts.cancelled += 1,
                }
                let open = matches!(task.column, Column::Todo | Column::InProgress);
                counts.overdue += usize::from(open && task.due < today);
                counted = true;
                if fits(task) {
                    found.push((task.column, task.rank(), note as u32, at as u32));
                }
            }
            counts.notes += usize::from(counted);
            Ok(())
        });
        // Notes that are gone. A question about some notes sees only those.
        if known.notes.len() > 2 * seen + 1024 && wanted.is_none() && folder.is_empty() {
            known.notes.clear();
        }
        drop(known);
        read?;

        let total = found.len();
        let most = ask.most.unwrap_or(MOST_TASKS).clamp(1, MOST_TASKS);
        if total > most {
            found = shares(found, most);
        }
        found.sort_unstable_by_key(|(_, _, note, at)| (*note, *at));
        let mut tasks = Vec::with_capacity(found.len());
        for of_note in found.chunk_by(|a, b| a.2 == b.2) {
            notes.one(of_note[0].2 as usize, |path, parsed| {
                let NoteTasks {
                    tasks: own,
                    headings,
                } = parsed.tasks_for(path, filter)?;
                for (_, _, _, at) in of_note {
                    let at = *at as usize;
                    // It may have changed a moment ago: the next question sees it.
                    if let (Some(task), Some((_, heading))) = (own.get(at), headings.get(at)) {
                        tasks.push(QueryTaskHit {
                            revision: parsed.revision.as_ref().to_owned(),
                            task: query_task(path, task, heading.clone()),
                        });
                    }
                }
                Ok(())
            })?;
        }
        Ok(TasksFound {
            tasks,
            total,
            counts,
        })
    }
}

pub(crate) fn key_of(path: &str) -> u64 {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    path.hash(&mut hasher);
    hasher.finish()
}

/// `most` tasks, as many of each column as of the others while it has some.
fn shares(found: Vec<(Column, u32, u32, u32)>, most: usize) -> Vec<(Column, u32, u32, u32)> {
    let mut columns: Vec<Vec<(Column, u32, u32, u32)>> = Vec::new();
    for column in [
        Column::Todo,
        Column::InProgress,
        Column::Done,
        Column::Cancelled,
    ] {
        columns.push(
            found
                .iter()
                .filter(|one| one.0 == column)
                .copied()
                .collect(),
        );
    }
    drop(found);
    // The small ones first: what they do not use is for the others.
    columns.sort_by_key(Vec::len);
    let (mut left, mut waiting) = (most, columns.len());
    let mut chosen = Vec::with_capacity(most);
    for mut column in columns {
        let share = left.div_ceil(waiting).min(column.len());
        if share < column.len() && share > 0 {
            column.select_nth_unstable_by_key(share - 1, |(_, rank, note, at)| (*rank, *note, *at));
            column.truncate(share);
        }
        left -= column.len().min(share);
        waiting -= 1;
        chosen.extend(column.into_iter().take(share));
    }
    chosen
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &std::path::Path, path: &str, text: &str) {
        let file = root.join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    }

    fn texts(found: &TasksFound) -> Vec<&str> {
        let tasks = found.tasks.iter();
        tasks.map(|hit| hit.task.text.as_str()).collect()
    }

    fn ask() -> TaskAsk {
        TaskAsk {
            today: "2026-12-26".into(),
            ..TaskAsk::default()
        }
    }

    fn vault() -> (tempfile::TempDir, Vault) {
        let dir = tempfile::tempdir().unwrap();
        write(
            dir.path(),
            "Home/Garden.md",
            "- [ ] rake \u{1F4C5} 2026-12-20 #out/lawn\n- [x] dig \u{2705} 2026-12-01\n- [/] water \u{23EB}\n",
        );
        write(
            dir.path(),
            "Work/Tax.md",
            "# Now\n\n- [ ] pay [[Bank|the bank]] \u{1F4C5} 2026-12-30\n- [-] call\n- [x] sign \u{2705} 2026-12-24\n",
        );
        write(dir.path(), "Work/None.md", "nothing\n");
        let vault = Vault::open(dir.path()).unwrap();
        (dir, vault)
    }

    #[test]
    fn few_tasks_come_as_the_whole_list() {
        let (_dir, vault) = vault();
        let found = vault.find_tasks(&ask()).unwrap();
        let all = vault.index_tasks(None).unwrap();
        assert_eq!(
            serde_json::to_value(&found.tasks).unwrap(),
            serde_json::to_value(&all).unwrap()
        );
        assert_eq!(found.total, 6);
        assert_eq!(
            found.counts,
            TaskTally {
                todo: 2,
                in_progress: 1,
                done: 2,
                cancelled: 1,
                overdue: 1,
                notes: 2
            }
        );
    }

    #[test]
    fn a_question_leaves_what_does_not_fit() {
        let (_dir, vault) = vault();
        let only = |change: &dyn Fn(&mut TaskAsk)| {
            let mut asked = ask();
            change(&mut asked);
            let found = vault.find_tasks(&asked).unwrap();
            texts(&found).join(", ")
        };
        assert_eq!(
            only(&|ask| ask.words = Some("The Bank".into())),
            "pay [[Bank|the bank]]"
        );
        assert_eq!(
            only(&|ask| ask.words = Some("garden".into()))
                .split(", ")
                .count(),
            3
        );
        assert_eq!(only(&|ask| ask.tag = Some("#out".into())), "rake #out/lawn");
        assert_eq!(only(&|ask| ask.priority = Some("high".into())), "water");
        assert_eq!(
            only(&|ask| ask.folder = Some("Work".into()))
                .split(", ")
                .count(),
            3
        );
        assert_eq!(
            only(&|ask| ask.paths = Some(vec!["Work/None.md".into()])),
            ""
        );
        assert_eq!(
            only(&|ask| ask.columns = Some(vec![Column::Done])),
            "dig, sign"
        );
        assert_eq!(
            only(&|ask| ask.due_to = Some("2026-12-26".into())),
            "rake #out/lawn"
        );
        assert_eq!(
            only(&|ask| ask.due_from = Some("2026-12-26".into())),
            "pay [[Bank|the bank]]"
        );
    }

    #[test]
    fn of_many_each_column_gives_the_next_and_the_last_done() {
        let (_dir, vault) = vault();
        let found = vault
            .find_tasks(&TaskAsk {
                most: Some(4),
                ..ask()
            })
            .unwrap();
        assert_eq!(found.total, 6);
        assert_eq!(texts(&found), ["rake #out/lawn", "water", "call", "sign"]);
        assert_eq!(found.counts.done, 2);
    }

    #[test]
    fn tasks_come_in_the_order_of_their_notes_on_every_disk() {
        let dir = tempfile::tempdir().unwrap();
        for at in (0..60).rev().step_by(2).chain((0..60).step_by(2)) {
            let name = format!("Note {at:02}.md");
            write(dir.path(), &name, &format!("- [ ] do {at:02}\n"));
        }
        let vault = Vault::open(dir.path()).unwrap();
        let found = vault.find_tasks(&ask()).unwrap();
        let expected: Vec<_> = (0..60).map(|at| format!("do {at:02}")).collect();
        assert_eq!(texts(&found), expected);
    }

    #[test]
    fn a_change_of_a_note_is_seen() {
        let (dir, vault) = vault();
        vault.find_tasks(&ask()).unwrap();
        write(dir.path(), "Work/Tax.md", "- [ ] rest a while\n");
        std::fs::remove_file(dir.path().join("Home/Garden.md")).unwrap();
        let found = vault.find_tasks(&ask()).unwrap();
        assert_eq!(texts(&found), ["rest a while"]);
        assert_eq!((found.counts.todo, found.counts.done), (1, 0));
    }
}
