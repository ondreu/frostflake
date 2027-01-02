//! What the home screen's widgets say of notes: the lines of one note as plain
//! words, its name, icon and colour, and what there is to choose from when a
//! widget is set up. Reads only; `task_widget.rs` keeps the lists and ticks.

use std::collections::BTreeSet;

use pkm_core::blocks::{BlockKind, blocks};
use pkm_objects::TypeSet;
use pkm_retrieval::task_api::{note_tasks, note_title, query_task};
use pkm_vault_fs::{PathAsk, SeenTask, Vault, VaultError};
use serde::Serialize;

use crate::task_widget::title;

/// Notes offered at once when a widget is set up; words find the others.
const OFFERED: usize = 40;

/// One line of a note.
#[derive(Debug, PartialEq)]
pub struct Line {
    /// `heading`, `text`, `item` or `check`.
    pub kind: &'static str,
    pub words: String,
    /// How deep a list item is, from 0, or a heading's level.
    pub level: u8,
    /// Ticked, or cancelled.
    pub done: bool,
    pub seen: Option<SeenTask>,
}

/// A note to take the lines of.
pub struct Asked<'a> {
    pub path: &'a str,
    pub source: &'a str,
    pub revision: &'a str,
    /// The tag that makes a checkbox a task of the vault.
    pub filter: &'a str,
    /// What the note is called: a first heading that only repeats it is left out.
    pub name: &'a str,
    /// Ticked boxes too.
    pub ticked: bool,
    /// At most this many.
    pub most: usize,
}

/// The lines of a note without its properties, and how many there are in all.
pub fn lines(asked: &Asked<'_>) -> (Vec<Line>, usize) {
    let Asked {
        path,
        source,
        revision,
        filter,
        name,
        ticked,
        most,
    } = *asked;
    let every = note_tasks(path, source, None);
    let tasks = note_tasks(path, source, Some(filter));
    let tree = pkm_syntax::parse(source);
    let mut found: Vec<Line> = Vec::new();
    let mut total = 0;
    let mut first = true;
    let mut indents: Vec<u8> = Vec::new();
    for block in blocks(source) {
        let mut add = |line: Line| {
            total += 1;
            if found.len() < most {
                found.push(line);
            }
        };
        let words = |from: usize, to: usize| pkm_syntax::query::words(source, &tree, from..to);
        let plain = |kind, words, level| Line {
            kind,
            words,
            level,
            done: false,
            seen: None,
        };
        if block.kind != BlockKind::ListItem && block.kind != BlockKind::Blank {
            indents.clear();
        }
        match block.kind {
            BlockKind::Heading => {
                let said = words(block.start, block.end);
                let repeats = first && said == name;
                first = false;
                if !said.is_empty() && !repeats {
                    add(plain("heading", said, block.level));
                }
            }
            BlockKind::ListItem => {
                first = false;
                indents.retain(|indent| *indent < block.level);
                let level = u8::try_from(indents.len()).unwrap_or(u8::MAX);
                indents.push(block.level);
                let Some(mark) = block.task else {
                    let said = words(block.content_start, block.content_end);
                    let number = source[block.start..block.content_start].trim();
                    add(plain(
                        "item",
                        if block.ordered {
                            format!("{number} {said}")
                        } else {
                            format!("\u{2022} {said}")
                        },
                        level,
                    ));
                    continue;
                };
                let here = |task: &&pkm_retrieval::metadata::Task| {
                    !task.object && (task.start_byte..task.end_byte).contains(&mark.offset)
                };
                let Some(task) = every.iter().find(here) else {
                    continue;
                };
                // A task's own mark and fields are never shown.
                let shown = tasks.iter().find(here).unwrap_or(task);
                let seen = query_task(path, task, None);
                let cancelled = task.state == "cancelled";
                let done = cancelled || task.state == "done";
                if done && !ticked {
                    continue;
                }
                add(Line {
                    kind: if cancelled { "item" } else { "check" },
                    words: title(&query_task(path, shown, None)),
                    level,
                    done,
                    seen: (!cancelled).then(|| SeenTask {
                        revision: revision.to_owned(),
                        task: seen,
                    }),
                });
                // What was written under it is not part of the box.
                let mut from = task.end_byte.max(block.start);
                for line in source[from.min(block.end)..block.end].split_inclusive('\n') {
                    let to = from + line.len();
                    let said = words(from, to);
                    from = to;
                    if !said.is_empty() {
                        add(plain("text", said, level));
                    }
                }
            }
            BlockKind::Paragraph
            | BlockKind::ListParagraph
            | BlockKind::Quote
            | BlockKind::Table
            | BlockKind::Fence
            | BlockKind::IndentedCode => {
                first = false;
                // A line break somebody typed stays one.
                let mut from = block.start;
                for line in source[block.start..block.end].split_inclusive('\n') {
                    let to = from + line.len();
                    let said = match block.kind {
                        BlockKind::Fence | BlockKind::IndentedCode => {
                            let line = line.trim();
                            if line.starts_with("```") || line.starts_with("~~~") {
                                String::new()
                            } else {
                                line.to_owned()
                            }
                        }
                        _ => words(from, to),
                    };
                    from = to;
                    if !said.is_empty() {
                        add(plain("text", said, 0));
                    }
                }
            }
            _ => {}
        }
    }
    (found, total)
}

/// What a person knows a note by: its file's name, or of a capture its title
/// (`note-names.ts`).
pub fn shown_name(vault: &Vault, path: &str) -> String {
    let name = note_title(path);
    if pkm_inbox::has_capture_name(path)
        && let Ok(note) = vault.read_note(path)
    {
        let title = pkm_rules::NoteFacts::new(path, note.source()).text("title");
        if !title.trim().is_empty() {
            return title.trim().to_owned();
        }
    }
    name.to_owned()
}

/// A note to choose, or chosen.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct NoteRef {
    pub path: String,
    pub name: String,
    pub folder: String,
    pub icon: String,
    /// By name, as `type-color.ts` has them; empty without one.
    pub color: String,
    pub pinned: bool,
}

const COLORS: [&str; 8] = [
    "blue", "teal", "green", "amber", "orange", "rose", "violet", "gray",
];

/// The colour of a type of object: `typeColor` in `type-color.ts`, held to it
/// by `packages/ui/tests/widget-parity.json`.
pub fn type_color(name: &str, icon: &str, color: Option<&str>) -> &'static str {
    if let Some(own) = COLORS.iter().find(|own| Some(**own) == color) {
        return own;
    }
    if name == "Daily" {
        return "teal";
    }
    match icon {
        "user" => "violet",
        "folder" | "project" => "blue",
        "calendar" | "heart" | "people" | "gift" => "rose",
        "check" | "tasks" | "repeat" => "green",
        "book" => "amber",
        "lightbulb" => "orange",
        "file" | "inbox" | "receipt" => "gray",
        _ => {
            let sum = name
                .chars()
                .fold(0u32, |sum, letter| (sum * 31 + letter as u32) % 9973);
            COLORS[sum as usize % (COLORS.len() - 1)]
        }
    }
}

/// Without types (a folder notebook, or one whose types cannot be read) every
/// note has the plain icon.
pub fn types(vault: &Vault) -> Option<TypeSet> {
    vault.object_types().ok()
}

pub fn note_ref(vault: &Vault, types: Option<&TypeSet>, path: &str) -> NoteRef {
    let folder = path.rsplit_once('/').map_or("", |(folder, _)| folder);
    let kind = types
        .filter(|_| !path.starts_with("Templates/"))
        .and_then(|types| types.types().iter().find(|kind| kind.folder == folder));
    NoteRef {
        path: path.to_owned(),
        name: shown_name(vault, path),
        folder: folder.to_owned(),
        icon: kind.map_or_else(|| "file".into(), |kind| kind.icon.clone()),
        color: kind.map_or_else(String::new, |kind| {
            type_color(&kind.name, &kind.icon, kind.color.as_deref()).to_owned()
        }),
        pinned: false,
    }
}

/// The notes to choose from: the pinned ones first, as in Quick access.
pub fn notes(vault: &Vault, words: &str) -> Result<Vec<NoteRef>, VaultError> {
    let types = types(vault);
    let asks = [
        PathAsk {
            words: words.to_owned(),
            endings: vec![".md".into()],
            outside: Some("Templates".into()),
            limit: Some(OFFERED),
            ..PathAsk::default()
        },
        PathAsk {
            endings: vec![".md".into()],
            captured: true,
            limit: Some(500),
            ..PathAsk::default()
        },
    ];
    let mut answers = vault.find_paths("widget", &asks)?.into_iter();
    let by_path = answers.next().unwrap_or_default().paths;
    let captures = answers.next().unwrap_or_default().paths;
    let wanted: Vec<String> = words.split_whitespace().map(str::to_lowercase).collect();
    let fits = |text: &str| {
        let text = text.to_lowercase();
        wanted.iter().all(|word| text.contains(word))
    };
    let pins = vault
        .read_config(pkm_core::pinned::PINNED_PATH)?
        .and_then(|text| pkm_core::pinned::Pinned::parse(Some(&text)).ok())
        .map(|list| list.paths().to_vec())
        .unwrap_or_default();
    let mut found: Vec<NoteRef> = Vec::new();
    for path in vault.paths_there(&pins)? {
        let mut note = note_ref(vault, types.as_ref(), &path);
        if fits(&format!("{} {path}", note.name)) {
            note.pinned = true;
            found.push(note);
        }
    }
    // A capture is known by its title, which its path does not say.
    let titled = captures
        .iter()
        .filter(|_| !wanted.is_empty())
        .map(|path| note_ref(vault, types.as_ref(), path))
        .filter(|note| fits(&note.name));
    let named = by_path
        .iter()
        .map(|path| note_ref(vault, types.as_ref(), path));
    for note in titled.chain(named) {
        if found.len() >= OFFERED {
            break;
        }
        if found.iter().all(|other| other.path != note.path) {
            found.push(note);
        }
    }
    Ok(found)
}

/// The tags and folders that tasks are in.
#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Places {
    pub tags: BTreeSet<String>,
    pub folders: BTreeSet<String>,
}

pub fn places(vault: &Vault) -> Result<Places, VaultError> {
    let filter = vault.task_filter()?;
    let mut places = Places::default();
    for hit in vault.index_tasks(Some(&filter))? {
        for tag in &hit.task.tags {
            places.tags.insert(tag.trim_start_matches('#').to_owned());
        }
        let mut folder = hit.task.path.as_str();
        while let Some((above, _)) = folder.rsplit_once('/') {
            places.folders.insert(above.to_owned());
            folder = above;
        }
    }
    Ok(places)
}
