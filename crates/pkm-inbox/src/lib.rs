//! The Inbox: one definition of a capture, one set of processing plans,
//! and the exact bytes a capture is written with — shared by the desktop,
//! the web app, and the MCP `capture` tool so no surface can disagree
//! about what a capture is or what processing it does.
//!
//! Pure: nothing here touches the filesystem or the vault. Hosts gather a
//! note's properties and source, plan here, and apply through their own
//! revision-checked write path (a frontmatter byte patch, a previewed
//! batch move, a task append, or a note append), so every byte outside
//! the edited range is kept on every host.

use serde::{Deserialize, Serialize};

use pkm_profile::Value;

/// The folder a capture goes to when processing by move names none (or an
/// unusable one), and where Archive puts it.
pub const DEFAULT_PROCESSED_FOLDER: &str = "Inbox/Processed";
/// The folder a capture is created in when the caller names none.
pub const DEFAULT_CAPTURE_FOLDER: &str = "Inbox";

/// Why a capture cannot be planned or rendered. Codes match what the MCP
/// tools and the hosts return.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CaptureError {
    /// The `inbox` source is not one word of letters, digits, and `-`.
    InvalidSource(String),
    /// The title is empty.
    EmptyTitle,
    /// The capture has no body line to turn into a task.
    NoTaskLine,
}

impl CaptureError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidSource(_) => "invalid_source",
            Self::EmptyTitle => "empty_title",
            Self::NoTaskLine => "no_task_line",
        }
    }
}

impl std::fmt::Display for CaptureError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidSource(source) => {
                write!(
                    formatter,
                    "the capture source {source:?} is not one word of letters, digits, and `-`"
                )
            }
            Self::EmptyTitle => formatter.write_str("the title is empty"),
            Self::NoTaskLine => formatter.write_str("the capture has no line to turn into a task"),
        }
    }
}

impl std::error::Error for CaptureError {}

/// One word of letters, digits, and `-`: the capture-source rule every
/// surface shares (MCP `capture` has always required it).
pub fn valid_source(source: &str) -> bool {
    !source.is_empty()
        && source
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || character == '-')
}

/// The capture's source from its frontmatter properties (key/value pairs
/// in source order, values as written), or `None` when the note is not an
/// unprocessed capture: its `inbox` property names a source other than
/// `"processed"` and it carries no `processed: true`.
pub fn capture_source(properties: &[(String, String)]) -> Option<String> {
    let value = |name: &str| {
        properties
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.trim().to_owned())
    };
    let source = value("inbox")?;
    if source.is_empty() || source.eq_ignore_ascii_case("processed") {
        return None;
    }
    if value("processed").is_some_and(|flag| flag.eq_ignore_ascii_case("true")) {
        return None;
    }
    Some(source)
}

/// Whether the properties mark an unprocessed capture.
pub fn is_capture(properties: &[(String, String)]) -> bool {
    capture_source(properties).is_some()
}

/// What processing a capture does, planned from the chosen mode.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProcessPlan {
    /// Add `processed: true`; the source stays.
    Flag,
    /// Set the source itself to `processed`.
    Replace,
    /// Move the note to this vault path (links rewritten by the host's
    /// move planner, or the move refuses).
    Move(String),
    /// Move to this vault path, then flag. Applied in that order by the
    /// caller, each step revision-checked.
    Archive(String),
    /// The mode is not one of the four: refuse, never guess.
    Invalid,
}

/// Where processing by move (or archive) puts the note: the folder (its
/// default when empty or unusable) plus its file name. Folder segments
/// that are empty, `.`, or `..` are dropped; backslashes become slashes,
/// so a Windows-typed folder lands the same everywhere.
pub fn move_target(path: &str, folder: &str) -> String {
    let replaced = folder.replace('\\', "/");
    let segments: Vec<&str> = replaced
        .split('/')
        .map(str::trim)
        .filter(|segment| !segment.is_empty() && *segment != "." && *segment != "..")
        .collect();
    let target = if segments.is_empty() {
        DEFAULT_PROCESSED_FOLDER.to_owned()
    } else {
        segments.join("/")
    };
    format!("{target}/{}", path.rsplit('/').next().unwrap_or(path))
}

/// The plan for processing one capture under its mode (`flag`, `replace`,
/// `move`, `archive`). An unknown mode is [`ProcessPlan::Invalid`].
pub fn plan_process(mode: &str, path: &str, folder: &str) -> ProcessPlan {
    match mode {
        "flag" => ProcessPlan::Flag,
        "replace" => ProcessPlan::Replace,
        "move" => ProcessPlan::Move(move_target(path, folder)),
        "archive" => ProcessPlan::Archive(move_target(path, folder)),
        _ => ProcessPlan::Invalid,
    }
}

/// The two steps of Archive: move to `new_path`, then flag. Keeping them
/// together pins the order (and that a refused move never flags).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ArchivePlan {
    pub new_path: String,
    pub flag: ProcessPlan,
}

/// The archive plan for one capture under the configured folder.
pub fn plan_archive(path: &str, folder: &str) -> ArchivePlan {
    ArchivePlan {
        new_path: move_target(path, folder),
        flag: ProcessPlan::Flag,
    }
}

/// The file name of a new capture, without `.md`: `YYYYMMDDHHmm` of the
/// local time it was made at, as `created` spells it (`2026-12-24T09:05:00+01:00`
/// is `202612240905`). Never made from the title, which is a property: a long
/// one would be cut off wherever a file name shows. `None` when `created` does
/// not start with a date and a time.
pub fn capture_file_name(created: &str) -> Option<String> {
    let bytes = created.as_bytes().get(..16)?;
    let mut name = String::with_capacity(12);
    for (at, byte) in bytes.iter().enumerate() {
        match (at, byte) {
            (4 | 7, b'-') | (10, b'T' | b't' | b' ') | (13, b':') => {}
            (4 | 7 | 10 | 13, _) => return None,
            (_, b'0'..=b'9') => name.push(char::from(*byte)),
            _ => return None,
        }
    }
    Some(name)
}

/// Whether the note still has the name [`capture_file_name`] and
/// [`capture_path`] gave it: only such a note gets its title as its name when
/// it is finished. Sync adds ` (2)` when two devices made the same name; that
/// is still not a name somebody chose, and those are never changed.
pub fn has_capture_name(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return false;
    };
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let stem = match stem
        .strip_suffix(')')
        .and_then(|rest| rest.rsplit_once(" ("))
    {
        Some((before, copy)) if digits(copy) => before,
        _ => stem,
    };
    let (minute, number) = stem.split_once(' ').unwrap_or((stem, "2"));
    extension.eq_ignore_ascii_case("md") && minute.len() == 12 && digits(minute) && digits(number)
}

/// The file name (without `.md`) a finished capture gets from its title, made
/// safe exactly as every surface makes it (`file_name_part`: refused
/// characters become `-`, reserved device names gain `_`). `None` when the
/// title has nothing a file name can use; the note then keeps its name.
pub fn title_file_name(title: &str) -> Option<String> {
    let name = pkm_template::file_name_part(title);
    name.chars().any(char::is_alphanumeric).then_some(name)
}

/// The vault path of a capture: `folder/name.md`, numbered ` 2`, ` 3`, …
/// for the next free name when `number` is past the first. The folder is
/// trimmed of surrounding slashes; an empty folder is the vault root.
/// `number` 1 is the plain name.
pub fn capture_path(folder: &str, name: &str, number: usize) -> String {
    let file = if number <= 1 {
        format!("{name}.md")
    } else {
        format!("{name} {number}.md")
    };
    let folder = folder.trim().trim_matches('/');
    if folder.is_empty() {
        file
    } else {
        format!("{folder}/{file}")
    }
}

/// The title as it was typed, on one line: only line breaks and blank edges,
/// which nobody sees, are taken out.
pub fn capture_title(title: &str) -> String {
    title.trim().replace("\r\n", " ").replace(['\r', '\n'], " ")
}

/// The exact bytes of a capture note: frontmatter `title`, `inbox`,
/// `created`, and `tags` (only when given, in that order, through the
/// shared serializer so a title with a colon or quotes round-trips),
/// then the body verbatim with exactly one trailing newline when the
/// body is non-empty. Identical on every surface — MCP `capture` has
/// always written these bytes, and the apps now plan them here too.
pub fn render_capture(
    title: &str,
    body: &str,
    source: &str,
    created: &str,
    tags: &[String],
) -> Result<String, CaptureError> {
    if !valid_source(source) {
        return Err(CaptureError::InvalidSource(source.to_owned()));
    }
    let title = capture_title(title);
    if title.is_empty() {
        return Err(CaptureError::EmptyTitle);
    }
    let mut metadata = vec![
        ("title".to_owned(), Value::Text(title)),
        ("inbox".to_owned(), Value::Text(source.to_owned())),
        ("created".to_owned(), Value::Text(created.to_owned())),
    ];
    if !tags.is_empty() {
        metadata.push(("tags".to_owned(), Value::List(tags.to_vec())));
    }
    let mut text = pkm_profile::frontmatter_block(&metadata);
    if !body.is_empty() {
        text.push('\n');
        text.push_str(body);
        if !body.ends_with('\n') {
            text.push('\n');
        }
    }
    Ok(text)
}

/// The body of a note with its frontmatter block removed (the block that
/// *starts* the note: a BOM, a `---` line, the keys, a closing `---` line).
/// Leading blank lines after the block go with it. A note with no leading
/// block is its own body. Used when a capture's content moves into
/// another note or becomes a task: the capture's framing never travels.
pub fn body_of(source: &str) -> &str {
    let text = source.strip_prefix('\u{feff}').unwrap_or(source);
    let offset = source.len() - text.len();
    let mut lines = text.line_ranges();
    let first = lines.next();
    let Some((_, first_end)) = first else {
        return source;
    };
    if text[first.map_or(0, |(start, _)| start)..first_end].trim_end_matches(['\r', '\n']) != "---"
    {
        return source;
    }
    for (start, end) in &mut lines {
        if text[start..end].trim_end_matches(['\r', '\n']) == "---" {
            let rest = &source[offset + end..];
            return rest.trim_start_matches(['\r', '\n']);
        }
    }
    source
}

/// The task text a capture turns into: its first non-empty body line that
/// is not a heading, with whitespace collapsed — the same line the Inbox
/// row previews. Refuses when the capture has no such line, so a heading
/// -only capture can never become an empty task.
pub fn plan_turn_into_task(capture_source: &str) -> Result<String, CaptureError> {
    for line in body_of(capture_source).lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed == "---" {
            continue;
        }
        if trimmed.starts_with('#') {
            continue;
        }
        return Ok(trimmed.split_whitespace().collect::<Vec<_>>().join(" "));
    }
    Err(CaptureError::NoTaskLine)
}

/// One append into a target note: the byte range to replace (the empty
/// range at the target's end, widened to the separator) and its
/// replacement. Every byte outside the range is kept.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AppendPlan {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

/// Plans appending a capture's body to the end of `target` (at `target`'s
/// current source): the capture's frontmatter is stripped, its body lines
/// are kept verbatim, and the separator is one blank line — widened by
/// one newline when the target has none (or is empty), and using the
/// target's own line ending for the separator's first newline. The final
/// `\n` is added when the body lacks one. The capture itself is not
/// touched; the caller processes it only after this append applies.
pub fn plan_move_into_note(
    _target_path: &str,
    target: &str,
    capture_source: &str,
) -> Result<AppendPlan, CaptureError> {
    let body = body_of(capture_source);
    let mut replacement = String::new();
    let start = target.len();
    if !target.is_empty() {
        if target.ends_with("\r\n") {
            replacement.push_str("\r\n");
        } else if target.ends_with('\n') {
            replacement.push('\n');
        } else {
            replacement.push_str("\n\n");
        }
    }
    replacement.push_str(body);
    if !body.is_empty() && !body.ends_with('\n') {
        replacement.push('\n');
    }
    Ok(AppendPlan {
        start_byte: start,
        end_byte: start,
        replacement,
    })
}

trait LineRanges {
    fn line_ranges(&self) -> impl Iterator<Item = (usize, usize)> + '_;
}

impl LineRanges for str {
    fn line_ranges(&self) -> impl Iterator<Item = (usize, usize)> + '_ {
        let mut start = 0;
        let bytes = self.as_bytes();
        std::iter::from_fn(move || {
            if start > bytes.len() {
                return None;
            }
            if start == bytes.len() {
                let at = start;
                start = usize::MAX;
                return Some((at, at));
            }
            match bytes[start..].iter().position(|byte| *byte == b'\n') {
                Some(at) => {
                    let end = start + at + 1;
                    let range = (start, end);
                    start = end;
                    Some(range)
                }
                None => {
                    let range = (start, bytes.len());
                    start = bytes.len();
                    Some(range)
                }
            }
        })
    }
}
