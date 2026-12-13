//! A minimal WebAssembly boundary over `pkm-core` for browser hosts.
//!
//! The host owns storage. It passes note bytes in, receives the revision or an
//! edited snapshot back, and stores the bytes itself. The ABI uses plain linear
//! memory so it needs no generated JavaScript glue: the host allocates input
//! buffers with `pkm_alloc`, calls an operation, and reads the last result from
//! `pkm_result_ptr` and `pkm_result_len`.

use std::cell::RefCell;

use pkm_core::transaction::Patch;
use pkm_core::{EditError, Note, Revision};
use pkm_retrieval::search::{SearchCriteria, SearchError, SearchIndex, SearchPage};
#[cfg(feature = "bench")]
use pkm_syntax::parsed::Parsed;
#[cfg(feature = "bench")]
use pkm_syntax::reparse::{Edit, Reparsed, reparse};

/// Status codes returned by the exported operations.
pub mod status {
    pub const OK: i32 = 0;
    pub const CONFLICT: i32 = 1;
    pub const INVALID_RANGE: i32 = 2;
    pub const INVALID_UTF8: i32 = 3;
    pub const INVALID_REVISION: i32 = 4;
    /// The request is not the JSON the operation expects.
    pub const INVALID_REQUEST: i32 = 5;
    /// The profile refused (result: `{"code", "message"}`).
    pub const PROFILE_ERROR: i32 = 6;
    /// The result would exceed the operation's byte budget.
    pub const TOO_LARGE: i32 = 7;
    /// Two patches touch the same bytes, or are not sorted.
    pub const OVERLAP: i32 = 8;
    /// A plain-note plan was refused (result: `{"code", "message"}`).
    pub const NOTE_ERROR: i32 = 13;
    /// A daily-note call was refused (result: `{"code", "message"}`).
    pub const DAILY_ERROR: i32 = 9;
    /// An object-type or object-create call was refused (result:
    /// `{"code", "message"}`).
    pub const OBJECT_ERROR: i32 = 10;
    /// A config path was not under `.frostflake/`.
    pub const INVALID_CONFIG_PATH: i32 = 11;
    /// A pinned-note call was refused (result: `{"code", "message"}`).
    pub const PINNED_ERROR: i32 = 14;
    /// The comment edit was refused (result: `{"error", "message"}`).
    pub const COMMENT_ERROR: i32 = 12;
}

/// Result of an edit, independent of the WebAssembly ABI.
#[derive(Debug, Eq, PartialEq)]
pub enum EditOutcome {
    /// The new revision and the complete edited source.
    Applied {
        revision: String,
        source: String,
    },
    /// The snapshot has a different revision; carries the current one.
    Conflict {
        current_revision: String,
    },
    InvalidRange,
    InvalidUtf8,
    InvalidRevision,
    /// The patches overlap; nothing is written.
    Overlap,
}

pub fn revision(source: &[u8]) -> Option<String> {
    let source = std::str::from_utf8(source).ok()?;
    Some(Note::from_source(source.to_owned()).revision().to_string())
}

/// Applies a list of byte patches (a JSON array of `{startByte, endByte,
/// replacement}`) atomically: every patch or none.
pub fn apply_patches(source: &[u8], expected_revision: &str, patches_json: &[u8]) -> EditOutcome {
    let Ok(source) = std::str::from_utf8(source) else {
        return EditOutcome::InvalidUtf8;
    };
    // Revisions are lowercase hex everywhere else in the product.
    if expected_revision
        .bytes()
        .any(|byte| byte.is_ascii_uppercase())
    {
        return EditOutcome::InvalidRevision;
    }
    let Ok(expected) = expected_revision.parse::<Revision>() else {
        return EditOutcome::InvalidRevision;
    };
    let patches: Vec<Patch> = match std::str::from_utf8(patches_json) {
        Ok(json) => match serde_json::from_str(json) {
            Ok(patches) => patches,
            Err(_) => return EditOutcome::InvalidRange,
        },
        Err(_) => return EditOutcome::InvalidUtf8,
    };
    let note = Note::from_source(source.to_owned());
    match note.apply_patches(expected, &patches) {
        Ok(edited) => EditOutcome::Applied {
            revision: edited.revision().to_string(),
            source: edited.into_source(),
        },
        Err(EditError::StaleRevision { actual }) => EditOutcome::Conflict {
            current_revision: actual.to_string(),
        },
        Err(EditError::InvalidRange) => EditOutcome::InvalidRange,
        Err(EditError::OverlappingPatches) => EditOutcome::Overlap,
    }
}

/// A typed create from the web app: the same profile rules as desktop
/// and MCP. The host passes its local date and time (it knows the user's
/// zone) and creates the note itself through its revision-checked write.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewNoteRequest {
    /// The vault's profile; `null` for the plain default.
    pub profile: Option<pkm_profile::Profile>,
    #[serde(rename = "type")]
    pub note_type: String,
    pub title: String,
    pub now: pkm_profile::LocalTime,
    #[serde(default)]
    pub metadata: serde_json::Map<String, serde_json::Value>,
    pub body: Option<String>,
}

/// What `pkm_new_note` returns: the note as JSON, or a status and an
/// error as JSON.
pub fn new_note(request: &[u8]) -> (i32, String) {
    let request: NewNoteRequest = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(error) => {
            return (
                status::INVALID_REQUEST,
                serde_json::json!({"code": "invalid_request", "message": error.to_string()})
                    .to_string(),
            );
        }
    };
    let profile = request.profile.unwrap_or_else(pkm_profile::Profile::plain);
    let made = pkm_profile::Additions::from_json(&request.metadata, request.body.as_deref())
        .and_then(|additions| {
            profile.new_note_with(&request.note_type, &request.title, request.now, &additions)
        });
    match made {
        Ok(note) => (
            status::OK,
            serde_json::to_string(&note).expect("a new note serializes"),
        ),
        Err(error) => (
            status::PROFILE_ERROR,
            serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
        ),
    }
}

/// Renders one vault template into a plain note (T5): the template's text
/// with the shared template variables (title, date, time), the caller's
/// body appended after it, at `folder/title.md`. The host passes the
/// template text it read and its local time, exactly as the daily-note
/// plan does; planning stays in the core, identical to the native
/// `Vault::plan_note_from_template` apart from where the template came from.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateNoteRequest {
    pub title: String,
    pub folder: Option<String>,
    #[serde(default)]
    pub body: String,
    pub template: String,
    pub now: pkm_profile::LocalTime,
}

/// What `pkm_plan_note` returns: `{path, source}`, or a status and an
/// error as JSON (`invalid_title`, `unsafe_path`, `invalid_template`).
pub fn plan_note(request: &[u8]) -> (i32, String) {
    let request: TemplateNoteRequest = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(error) => {
            return (
                status::INVALID_REQUEST,
                serde_json::json!({"code": "invalid_request", "message": error.to_string()})
                    .to_string(),
            );
        }
    };
    let title = request
        .title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let name = pkm_profile::file_name_part(&title);
    if name.is_empty() || !name.chars().any(char::is_alphanumeric) {
        return (
            status::NOTE_ERROR,
            serde_json::json!({
                "code": "invalid_title",
                "message": "the title has no characters a file name can use",
            })
            .to_string(),
        );
    }
    let folder = match request.folder.as_deref() {
        Some(folder) => {
            let folder = folder.trim_matches('/');
            if folder.is_empty()
                || folder
                    .split('/')
                    .any(|seg| seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.'))
                || pkm_core::portable::check_relative_path(folder).is_err()
            {
                return (
                    status::NOTE_ERROR,
                    serde_json::json!({
                        "code": "unsafe_path",
                        "message": format!("{folder:?} is not a folder in the vault"),
                    })
                    .to_string(),
                );
            }
            folder.to_owned()
        }
        None => String::new(),
    };
    let now = request.now;
    let date = format!("{:04}-{:02}-{:02}", now.year, now.month, now.day);
    let time = format!("{:02}:{:02}", now.hour, now.minute);
    let mut source = match pkm_daily::render_template(&request.template, &date, &time, &title) {
        Ok(source) => source,
        Err(error) => {
            return (
                status::NOTE_ERROR,
                serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
            );
        }
    };
    if !request.body.is_empty() {
        if !source.is_empty() && !source.ends_with('\n') {
            source.push('\n');
        }
        if !source.is_empty() && !source.ends_with("\n\n") {
            source.push('\n');
        }
        source.push_str(&request.body);
        if !request.body.ends_with('\n') {
            source.push('\n');
        }
    }
    let path = if folder.is_empty() {
        format!("{name}.md")
    } else {
        format!("{folder}/{name}.md")
    };
    (
        status::OK,
        serde_json::json!({"path": path, "source": source}).to_string(),
    )
}

/// The presets a new vault can start from, with where each puts the
/// sliders, and the sliders' highest value, as JSON
/// `{"presets": [{"preset", "label", "nesting", "structure"}], "max"}`:
/// the same choices the desktop offers.
pub fn profile_presets() -> String {
    let presets: Vec<serde_json::Value> = pkm_profile::Preset::ALL
        .iter()
        .map(|preset| {
            let profile = preset.profile();
            serde_json::json!({
                "preset": preset,
                "label": preset.label(),
                "nesting": profile.nesting,
                "structure": profile.structure,
            })
        })
        .collect();
    serde_json::json!({ "presets": presets, "max": pkm_profile::MAX_LEVEL }).to_string()
}

/// The profile's object types and navigation as JSON, for the "new note"
/// menu (`null` profile: the plain default).
pub fn note_types(profile: &[u8]) -> (i32, String) {
    let profile: Option<pkm_profile::Profile> = match serde_json::from_slice(profile) {
        Ok(profile) => profile,
        Err(error) => {
            return (
                status::INVALID_REQUEST,
                serde_json::json!({"code": "invalid_request", "message": error.to_string()})
                    .to_string(),
            );
        }
    };
    let profile = profile.unwrap_or_else(pkm_profile::Profile::plain);
    if let Err(error) = profile.check() {
        return (
            status::PROFILE_ERROR,
            serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
        );
    }
    (
        status::OK,
        serde_json::json!({
            "preset": profile.preset.label(),
            "navigation": profile.navigation(),
            "variables": pkm_profile::VARIABLES,
            "types": profile.object_types(),
        })
        .to_string(),
    )
}

/// Maps a UTF-16 editor offset to a byte offset or back; the request is
/// `{"utf16": n}` or `{"byte": n}`, the answer `{"offset": n}` or
/// `{"error": "invalid_offset" | "out_of_bounds" | "invalid_request"}`.
pub fn offset(source: &[u8], request: &[u8]) -> (i32, String) {
    let (Ok(source), Ok(request)) = (std::str::from_utf8(source), std::str::from_utf8(request))
    else {
        return (status::INVALID_UTF8, String::new());
    };
    (status::OK, pkm_core::offset_json(source, request))
}

/// The note's edit units as JSON (see [`pkm_core::blocks::blocks_json`]).
pub fn blocks(source: &[u8]) -> (i32, String) {
    match std::str::from_utf8(source) {
        Ok(source) => (status::OK, pkm_core::blocks::blocks_json(source)),
        Err(_) => (status::INVALID_UTF8, String::new()),
    }
}

/// The note's properties for an editor (see
/// [`pkm_retrieval::metadata::properties_json`]).
pub fn properties(source: &[u8]) -> (i32, String) {
    match std::str::from_utf8(source) {
        Ok(source) => (status::OK, pkm_retrieval::metadata::properties_json(source)),
        Err(_) => (status::INVALID_UTF8, String::new()),
    }
}

/// Plans a property edit: the byte patch as JSON, `null` for no change, or
/// `{"code", "message", ...}` with `INVALID_REQUEST` (the same codes as MCP's
/// `set_frontmatter`). A declared kind mismatch names the property, its kind,
/// and the given value; the caller may pass the vault's types text in the
/// request's `types` field.
pub fn frontmatter_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let (Ok(source), Ok(request)) = (std::str::from_utf8(source), std::str::from_utf8(request))
    else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::metadata::frontmatter_edit_json_with_types(source, request, None) {
        Ok(json) => (status::OK, json),
        Err(error) => (status::INVALID_REQUEST, error.json()),
    }
}

/// The request [`tasks`] reads: the global filter tag, or null (or
/// omitted) for every checkbox.
#[derive(serde::Deserialize)]
struct TasksRequest {
    #[serde(default)]
    global_filter: Option<String>,
}

/// The note's checkbox tasks under a global filter as JSON (see
/// [`pkm_retrieval::metadata::tasks_filtered`]): an array of tasks with
/// `status`, display `text`, line `tags` without the filter tag, and the
/// inline fields. The request is `{"global_filter": "#task" | null}`.
pub fn tasks(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    let Ok(request) = serde_json::from_slice::<TasksRequest>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        );
    };
    let found = pkm_retrieval::metadata::tasks_filtered(source, request.global_filter.as_deref());
    (
        status::OK,
        serde_json::to_string(&found).unwrap_or_default(),
    )
}

/// The request [`tasks_query`] reads: the block source, the injected
/// today (`YYYY-MM-DD`), the vault's global filter, and the vault index
/// as `[{path, revision, tasks}]` (every note's tasks with path and
/// revision attached by the host).
#[derive(serde::Deserialize)]
struct TasksQueryRequest {
    source: String,
    today: String,
    #[serde(default)]
    notes: Vec<TasksQueryNote>,
}

#[derive(serde::Deserialize)]
struct TasksQueryNote {
    path: String,
    #[serde(default)]
    tasks: Vec<pkm_core::tasks_query::QueryTask>,
}

/// Runs one `tasks` query block over the host-supplied index with the
/// pure core (see `pkm_core::tasks_query`): the `tasks` tasks filtered,
/// sorted, limited, and grouped, with headings taken from each note's
/// `heading` fields. An unsupported instruction is
/// `{code: "invalid_task_query", message}` naming the line.
pub fn tasks_query(request: &[u8]) -> (i32, String) {
    let Ok(request) = serde_json::from_slice::<TasksQueryRequest>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        );
    };
    let query = match pkm_core::tasks_query::parse(&request.source) {
        Ok(query) => query,
        Err(error) => {
            return (
                status::INVALID_REQUEST,
                serde_json::json!({
                    "code": "invalid_task_query",
                    "line": error.line,
                    "message": error.to_string(),
                })
                .to_string(),
            );
        }
    };
    let mut tasks: Vec<pkm_core::tasks_query::QueryTask> = Vec::new();
    for note in &request.notes {
        for task in &note.tasks {
            let mut task = task.clone();
            if task.path.is_empty() {
                task.path = note.path.clone();
            }
            tasks.push(task);
        }
    }
    let result = pkm_core::tasks_query::evaluate(&query, &tasks, &request.today);
    if !result.error.is_empty() {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({
                "code": "invalid_task_query",
                "message": format!("invalid_today: {:?} is not a YYYY-MM-DD date", request.today),
            })
            .to_string(),
        );
    }
    (
        status::OK,
        serde_json::to_string(&result).unwrap_or_default(),
    )
}

/// Parses the vault's task-filter setting file into the filter string. An
/// empty input means the file is missing and the default is used.
pub fn task_filter(config: &[u8]) -> (i32, String) {
    let Ok(config) = std::str::from_utf8(config) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_core::tasks::task_filter((!config.is_empty()).then_some(config)) {
        Ok(filter) => (
            status::OK,
            serde_json::to_string(&filter).unwrap_or_default(),
        ),
        Err(error) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_task_settings", "message": error }).to_string(),
        ),
    }
}

/// The request [`add_task`] reads: the task text and the global filter.
#[derive(serde::Deserialize)]
struct AddTaskRequest {
    text: String,
    filter: Option<String>,
}

/// Plans one task append as a byte patch (see `pkm_core::tasks::append_line`):
/// `{"start_byte", "end_byte", "replacement"}`. The host applies it to the
/// note at its revision; no byte outside the insertion changes.
pub fn add_task(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    let Ok(request) = serde_json::from_slice::<AddTaskRequest>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        );
    };
    let filter = request
        .filter
        .unwrap_or_else(|| pkm_core::tasks::DEFAULT_GLOBAL_FILTER.to_owned());
    match pkm_core::tasks::append_line(source, &request.text, &filter) {
        Ok((start, replacement)) => (
            status::OK,
            serde_json::json!({
                "start_byte": start,
                "end_byte": start,
                "replacement": replacement,
            })
            .to_string(),
        ),
        Err(message) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_task_text", "message": message }).to_string(),
        ),
    }
}

/// Plans a task edit: the byte patch as JSON, `null` for no change, or
/// `{"code"}` with `INVALID_REQUEST` (see
/// [`pkm_retrieval::metadata::task_edit_json`]).
pub fn task_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let (Ok(source), Ok(request)) = (std::str::from_utf8(source), std::str::from_utf8(request))
    else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::metadata::task_edit_json(source, request) {
        Ok(json) => (status::OK, json),
        Err(code) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": code }).to_string(),
        ),
    }
}

/// The note's Obsidian comments as JSON (see
/// [`pkm_core::comments::comments_json`]): text, byte ranges, the annotated
/// range or null, the kind, and the containing block.
pub fn comments(source: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    (status::OK, pkm_core::comments::comments_json(source))
}

/// The request [`comment_add`] reads: the annotated byte range and text.
#[derive(serde::Deserialize)]
struct CommentAdd {
    start_byte: usize,
    end_byte: usize,
    text: String,
}

/// Plans adding a comment on a byte range (see
/// [`pkm_core::comments::add_comment`]): the byte patch, or `{"error",
/// "message"}` with `COMMENT_ERROR`. The host applies it at the note's
/// revision; no byte outside the range changes.
pub fn comment_add(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    let Ok(request) = serde_json::from_slice::<CommentAdd>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({"code": "invalid_request"}).to_string(),
        );
    };
    let edit = pkm_core::comments::add_comment(
        source,
        request.start_byte,
        request.end_byte,
        &request.text,
    );
    match &edit {
        Ok(_) => (status::OK, pkm_core::comments::comment_edit_json(&edit)),
        Err(_) => (
            status::COMMENT_ERROR,
            pkm_core::comments::comment_edit_json(&edit),
        ),
    }
}

/// One comment as [`comments`] reports it, as the edit requests take it.
#[derive(serde::Deserialize)]
struct CommentRef {
    text: String,
    start_byte: usize,
    end_byte: usize,
    marker_start_byte: Option<usize>,
    marker_end_byte: Option<usize>,
    anchor_start_byte: Option<usize>,
    anchor_end_byte: Option<usize>,
    kind: String,
    block_start_byte: usize,
    block_end_byte: usize,
}

impl From<&CommentRef> for pkm_core::comments::Comment {
    fn from(reference: &CommentRef) -> Self {
        let range = |start: Option<usize>, end: Option<usize>| Some(start?..end?);
        Self {
            text: reference.text.clone(),
            range: reference.start_byte..reference.end_byte,
            marker: range(reference.marker_start_byte, reference.marker_end_byte),
            anchor: range(reference.anchor_start_byte, reference.anchor_end_byte),
            kind: match reference.kind.as_str() {
                "range" => pkm_core::comments::CommentKind::Range,
                "block" => pkm_core::comments::CommentKind::Block,
                _ => pkm_core::comments::CommentKind::Word,
            },
            block: reference.block_start_byte..reference.block_end_byte,
        }
    }
}

/// The request [`comment_edit`] reads.
#[derive(serde::Deserialize)]
struct CommentEdit {
    comment: CommentRef,
    text: String,
}

/// Plans replacing a comment's text (see
/// [`pkm_core::comments::edit_comment_text`]).
pub fn comment_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    let Ok(request) = serde_json::from_slice::<CommentEdit>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({"code": "invalid_request"}).to_string(),
        );
    };
    let comment = pkm_core::comments::Comment::from(&request.comment);
    let edit = pkm_core::comments::edit_comment_text(source, &comment, &request.text);
    match &edit {
        Ok(_) => (status::OK, pkm_core::comments::comment_edit_json(&edit)),
        Err(_) => (
            status::COMMENT_ERROR,
            pkm_core::comments::comment_edit_json(&edit),
        ),
    }
}

/// The request [`comment_remove`] reads.
#[derive(serde::Deserialize)]
struct CommentRemove {
    comment: CommentRef,
}

/// Plans removing a comment (see [`pkm_core::comments::remove_comment`]).
pub fn comment_remove(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    let Ok(request) = serde_json::from_slice::<CommentRemove>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({"code": "invalid_request"}).to_string(),
        );
    };
    let comment = pkm_core::comments::Comment::from(&request.comment);
    let edit = pkm_core::comments::remove_comment(source, &comment);
    match &edit {
        Ok(_) => (status::OK, pkm_core::comments::comment_edit_json(&edit)),
        Err(_) => (
            status::COMMENT_ERROR,
            pkm_core::comments::comment_edit_json(&edit),
        ),
    }
}

/// A sheet (CSV text) as JSON `{"delimiter", "rows"}` or `{"error"}`
/// ([`pkm_core::sheet::sheet_json`]).
pub fn sheet(source: &[u8]) -> (i32, String) {
    match std::str::from_utf8(source) {
        Ok(source) => (status::OK, pkm_core::sheet::sheet_json(source)),
        Err(_) => (status::INVALID_UTF8, String::new()),
    }
}

/// A sheet's computed formula values as JSON `{"values"}` or `{"error"}`
/// ([`pkm_core::sheet::sheet_formulas_json`]). This never writes the CSV.
pub fn sheet_formulas(source: &[u8]) -> (i32, String) {
    match std::str::from_utf8(source) {
        Ok(source) => (status::OK, pkm_core::sheet::sheet_formulas_json(source)),
        Err(_) => (status::INVALID_UTF8, String::new()),
    }
}

/// An export-only XLSX workbook from JSON rows, or an error message.
pub fn xlsx_export(request: &[u8]) -> (i32, Vec<u8>) {
    match pkm_core::xlsx_export::export(request) {
        Ok(bytes) => (status::OK, bytes),
        Err(message) => (status::INVALID_REQUEST, message.into_bytes()),
    }
}

/// Plans a minimal YAML patch of one view of a `.base` file. The request is
/// `{"source", "edit"}`; the result is `{"patches"}` or `{"error"}`.
pub fn base_view_edit(request: &[u8]) -> (i32, String) {
    #[derive(serde::Deserialize)]
    struct Request {
        source: String,
        edit: pkm_retrieval::bases::ViewEdit,
    }
    let Ok(request) = serde_json::from_slice::<Request>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({ "error": "invalid request" }).to_string(),
        );
    };
    match pkm_retrieval::bases::plan_view_edit(&request.source, &request.edit) {
        Ok(patches) => (status::OK, serde_json::json!({
            "patches": patches.iter().map(|patch| serde_json::json!({
                "start_byte": patch.start, "end_byte": patch.end, "replacement": patch.replacement,
            })).collect::<Vec<_>>(),
        }).to_string()),
        Err(error) => (status::INVALID_REQUEST, serde_json::json!({ "error": error }).to_string()),
    }
}

/// The request [`cell_edit`] reads.
#[derive(serde::Deserialize)]
struct CellEdit {
    row: usize,
    column: usize,
    value: String,
}

/// Plans one cell edit from JSON `{"row", "column", "value"}`: the byte
/// patch, `null` for no change, or `{"error"}`
/// ([`pkm_core::sheet::cell_edit_json`]).
pub fn cell_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    match serde_json::from_slice::<CellEdit>(request) {
        Ok(edit) => (
            status::OK,
            pkm_core::sheet::cell_edit_json(source, edit.row, edit.column, &edit.value),
        ),
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// The request [`table_cell_edit`] reads: the table unit's byte range and
/// the cell.
#[derive(serde::Deserialize)]
struct TableCellEdit {
    start: usize,
    end: usize,
    row: usize,
    column: usize,
    value: String,
}

/// The request [`canvas_edit`] reads: the card and what to change.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct CanvasEdit {
    id: String,
    x: Option<f64>,
    y: Option<f64>,
    width: Option<f64>,
    height: Option<f64>,
    text: Option<String>,
}

/// Plans one canvas card edit: the byte patch, `null` for no change, or
/// `{"error", "message"}` ([`pkm_core::canvas::card_edit_json`]).
pub fn canvas_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    match serde_json::from_slice::<CanvasEdit>(request) {
        Ok(edit) => (
            status::OK,
            pkm_core::canvas::card_edit_json(
                source,
                &edit.id,
                &pkm_core::canvas::CardEdit {
                    x: edit.x,
                    y: edit.y,
                    width: edit.width,
                    height: edit.height,
                    text: edit.text,
                    color: None,
                },
            ),
        ),
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// Plans a list of canvas changes from JSON `{"ops": [...]}` (see
/// [`pkm_core::canvas::Change`]) as one byte patch: the patch, `null` for no
/// change, or `{"error", "message"}` ([`pkm_core::canvas::changes_json`]).
/// A request that is not of that form is `invalid_request`.
pub fn canvas_changes(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    match serde_json::from_slice::<pkm_core::canvas::ChangeRequest>(request) {
        Ok(request) => (status::OK, pkm_core::canvas::changes_json(source, request)),
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// Reads a drawing (`.excalidraw.md` or `.excalidraw`) from its path and
/// text: `{"kind", "compressed", "scene"}`, or `{"error", "message"}`
/// ([`pkm_excalidraw::host::read_json`]).
pub fn drawing_read(path: &[u8], source: &[u8]) -> (i32, String) {
    let (Ok(path), Ok(source)) = (std::str::from_utf8(path), std::str::from_utf8(source)) else {
        return (status::INVALID_UTF8, String::new());
    };
    (status::OK, pkm_excalidraw::host::read_json(path, source))
}

/// Plans the save of a scene (JSON) into a drawing: the byte patch
/// (`{"startByte", "endByte", "replacement"}`), `null` for no change, or
/// `{"error", "message"}` ([`pkm_excalidraw::host::save_json`]).
pub fn drawing_save(path: &[u8], source: &[u8], scene: &[u8]) -> (i32, String) {
    let (Ok(path), Ok(source), Ok(scene)) = (
        std::str::from_utf8(path),
        std::str::from_utf8(source),
        std::str::from_utf8(scene),
    ) else {
        return (status::INVALID_UTF8, String::new());
    };
    (
        status::OK,
        pkm_excalidraw::host::save_json(path, source, scene),
    )
}

/// The text of a new drawing at `path` holding the scene (JSON; empty for
/// the blank scene): `{"text"}`, or `{"error", "message"}`
/// ([`pkm_excalidraw::host::new_json`]).
pub fn drawing_new(path: &[u8], scene: &[u8]) -> (i32, String) {
    let (Ok(path), Ok(scene)) = (std::str::from_utf8(path), std::str::from_utf8(scene)) else {
        return (status::INVALID_UTF8, String::new());
    };
    (status::OK, pkm_excalidraw::host::new_json(path, scene))
}

/// Plans one Markdown table cell edit: the byte patch, `null` for no
/// change, or `{"error"}` ([`pkm_core::table::table_cell_edit_json`]).
pub fn table_cell_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    match serde_json::from_slice::<TableCellEdit>(request) {
        Ok(edit) => (
            status::OK,
            pkm_core::table::table_cell_edit_json(
                source,
                edit.start,
                edit.end,
                edit.row,
                edit.column,
                &edit.value,
            ),
        ),
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// The request [`table_recalculate`] reads: the table unit's byte range.
#[derive(serde::Deserialize)]
struct TableRecalculate {
    start: usize,
    end: usize,
}

/// Plans the formula recalculation of one Markdown table: the patches as
/// JSON `{"patches"}`, or `{"error"}` ([`pkm_core::table_recalc::recalculate_table_json`]).
pub fn table_recalculate(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    match serde_json::from_slice::<TableRecalculate>(request) {
        Ok(request) => (
            status::OK,
            pkm_core::table_recalc::recalculate_table_json(source, request.start, request.end),
        ),
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// The request [`table_edit`] reads: the table unit's byte range and
/// the edit (`{"op": …}`, see [`pkm_core::table::TableEdit`]).
#[derive(serde::Deserialize)]
struct TableEditRequest {
    start: usize,
    end: usize,
    #[serde(flatten)]
    edit: pkm_core::table::TableEdit,
}

/// Plans one structural Markdown table edit: the byte patch, `null` for
/// no change, or `{"error"}` ([`pkm_core::table::table_edit_json`]).
pub fn table_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (status::INVALID_UTF8, String::new());
    };
    match serde_json::from_slice::<TableEditRequest>(request) {
        Ok(request) => (
            status::OK,
            pkm_core::table::table_edit_json(source, request.start, request.end, &request.edit),
        ),
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// Evaluates a base from a JSON request (`pkm_retrieval::bases::QueryRequest`:
/// the `.base` text or none for the automatic base, the view, the local
/// wall-clock time, and the notes with their text): the result as JSON, or
/// `{"message"}` in words with `INVALID_REQUEST`.
pub fn query_base(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::bases::query_json(request) {
        Ok(json) => (status::OK, json),
        Err(message) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "message": message }).to_string(),
        ),
    }
}

/// Builds the note graph from a JSON request
/// (`pkm_retrieval::graph::GraphRequest`); errors are `{"message"}`.
pub fn graph(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::graph::graph_json(request) {
        Ok(json) => (status::OK, json),
        Err(message) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "message": message }).to_string(),
        ),
    }
}

/// The top similar-note pairs of the notes in a JSON request
/// (`pkm_retrieval::similar::SimilarRequest`); errors are `{"message"}`.
pub fn similar_pairs(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::similar::similar_pairs_json(request) {
        Ok(json) => (status::OK, json),
        Err(message) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "message": message }).to_string(),
        ),
    }
}

/// The tag tree of the notes the host passes:
/// `{"notes": [{"path", "source"}], "prefix"?}`, answered with the JSON shape
/// of the native `Vault::tag_tree` ([`pkm_retrieval::tags::tag_tree_json`]);
/// errors are `{"message"}`.
pub fn tag_tree(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::tags::tag_tree_json(request) {
        Ok(json) => (status::OK, json),
        Err(message) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "message": message }).to_string(),
        ),
    }
}

/// The notes carrying a tag (or one of its descendants), read by the host
/// and filtered with the shared rules.
pub fn tag_notes(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::tags::tag_notes_json(request) {
        Ok(json) => (status::OK, json),
        Err(message) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "message": message }).to_string(),
        ),
    }
}

/// Plans a tag subtree rename with the shared core; the input is a JSON
/// request of `{notes:[{path,source,revision}],from,to}` and the answer lists
/// the exact byte updates and the plan hash. Nothing is written here.
pub fn tag_rename_plan(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::tags::tag_rename_plan_json(request) {
        Ok(json) => (status::OK, json),
        Err(message) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "message": message }).to_string(),
        ),
    }
}

/// The request [`resolve_link`] reads: the vault's paths, the note the
/// link is in, and the link target as written.
#[derive(serde::Deserialize)]
struct ResolveLink {
    paths: Vec<String>,
    source: String,
    target: String,
}

/// The request [`plan_move_links`] reads: the vault's notes (path and
/// source before the move), the paths of its sheets, canvases, and bases,
/// and the move itself.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanMoveLinks {
    notes: Vec<NoteSource>,
    #[serde(default)]
    files: Vec<String>,
    from: String,
    to: String,
}

/// One note of a link plan request.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteSource {
    path: String,
    source: String,
}

/// Plans the link edits a move of `from` to `to` needs, as
/// `{"edits": [{"path", "start_byte", "end_byte", "removed", "inserted"}],
/// "problems": [{"path", "start_byte", "end_byte", "reason"}]}`
/// ([`pkm_retrieval::link_update::plan_link_updates`]), the same planner
/// the desktop batch move uses. Edits refer to each note's path after the
/// move.
pub fn plan_move_links(request: &[u8]) -> (i32, String) {
    match serde_json::from_slice::<PlanMoveLinks>(request) {
        Ok(request) => {
            let notes: Vec<(String, String)> = request
                .notes
                .into_iter()
                .map(|note| (note.path, note.source))
                .collect();
            let plan = pkm_retrieval::link_update::plan_link_updates(
                &notes,
                &request.files,
                &request.from,
                &request.to,
            );
            (
                status::OK,
                serde_json::to_string(&plan)
                    .unwrap_or_else(|_| "{\"edits\": [], \"problems\": []}".to_owned()),
            )
        }
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// The request [`plan_broken_links`] reads: the vault's notes (path and
/// source before the deletion), the paths of its sheets, canvases, and
/// bases, the vault's canvases (path and source) and every file's path
/// for which file a canvas card shows, and the file being deleted.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanBrokenLinks {
    notes: Vec<NoteSource>,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    canvases: Vec<NoteSource>,
    #[serde(default)]
    all_paths: Vec<String>,
    deleted: String,
}

/// Plans the inbound links deleting `deleted` would break, as a JSON list
/// of `{"path", "link", "target", "start_byte", "end_byte"}`
/// ([`pkm_retrieval::link_update::plan_broken_links`]).
pub fn plan_broken_links(request: &[u8]) -> (i32, String) {
    match serde_json::from_slice::<PlanBrokenLinks>(request) {
        Ok(request) => {
            let notes: Vec<(String, String)> = request
                .notes
                .into_iter()
                .map(|note| (note.path, note.source))
                .collect();
            let canvases: Vec<(String, String)> = request
                .canvases
                .into_iter()
                .map(|note| (note.path, note.source))
                .collect();
            let broken = pkm_retrieval::link_update::plan_broken_links(
                &notes,
                &request.files,
                &canvases,
                &request.all_paths,
                &request.deleted,
            );
            (
                status::OK,
                serde_json::to_string(&broken).unwrap_or_else(|_| "[]".to_owned()),
            )
        }
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// Resolves a wikilink: `{"path", "heading"?, "block"?}`, or `null` when no
/// file matches ([`pkm_retrieval::links::resolve_wikilink`]).
pub fn resolve_link(request: &[u8]) -> (i32, String) {
    match serde_json::from_slice::<ResolveLink>(request) {
        Ok(request) => (
            status::OK,
            serde_json::to_string(&pkm_retrieval::links::resolve_wikilink(
                request.paths,
                &request.source,
                &request.target,
            ))
            .unwrap_or_else(|_| "null".to_owned()),
        ),
        Err(_) => (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

/// The conflict copies among `paths` (a JSON list), each with its note
/// and whether that note is among them; the same rule as native devices
/// ([`pkm_core::paths::conflict_note`]). Hidden paths are skipped.
pub fn conflicts(request: &[u8]) -> (i32, String) {
    let Ok(paths) = serde_json::from_slice::<Vec<String>>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        );
    };
    let visible = |path: &&String| !path.split('/').any(|part| part.starts_with('.'));
    let known: std::collections::BTreeSet<&str> =
        paths.iter().filter(visible).map(String::as_str).collect();
    let mut copies: Vec<serde_json::Value> = paths
        .iter()
        .filter(visible)
        .filter_map(|path| {
            let note = pkm_core::paths::conflict_note(path)?;
            Some(serde_json::json!({
                "copy": path,
                "note_exists": known.contains(note.as_str()),
                "note": note,
            }))
        })
        .collect();
    copies.sort_by(|a, b| a["copy"].as_str().cmp(&b["copy"].as_str()));
    (status::OK, serde_json::Value::Array(copies).to_string())
}

/// Compares a note and its conflict copy line by line
/// ([`pkm_core::compare::compare_json`]).
pub fn compare(note: &[u8], copy: &[u8]) -> (i32, String) {
    match (std::str::from_utf8(note), std::str::from_utf8(copy)) {
        (Ok(note), Ok(copy)) => (status::OK, pkm_core::compare::compare_json(note, copy)),
        _ => (status::INVALID_UTF8, String::new()),
    }
}

/// Whether a note and its conflict copy look like one note
/// ([`pkm_core::compare::kinship`]): `{"kinship": "related" | "unrelated"
/// | "unknown"}`.
pub fn kinship(note: &[u8], copy: &[u8]) -> (i32, String) {
    use pkm_core::compare::Kinship;
    let kinship = match pkm_core::compare::kinship(note, copy) {
        Kinship::Related(_) => "related",
        Kinship::Unrelated(_) => "unrelated",
        Kinship::Unknown => "unknown",
    };
    (
        status::OK,
        serde_json::json!({ "kinship": kinship }).to_string(),
    )
}

/// Where the note of an orphan conflict copy probably went
/// ([`pkm_core::compare::moved_note`]). `header` is JSON
/// `{"copy": path, "candidates": [[path, length], ...]}`; `bytes` holds the
/// copy's bytes, then each candidate's in order. Candidates that the
/// shared rule does not allow are skipped. Result: `{"moved_to": path}`
/// or `{"moved_to": null}`.
pub fn moved_note(header: &[u8], bytes: &[u8]) -> (i32, String) {
    #[derive(serde::Deserialize)]
    struct Header {
        copy: String,
        copy_len: usize,
        candidates: Vec<(String, usize)>,
    }
    let invalid = || {
        (
            status::INVALID_REQUEST,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        )
    };
    let Ok(header) = serde_json::from_slice::<Header>(header) else {
        return invalid();
    };
    let Some(copy) = bytes.get(..header.copy_len) else {
        return invalid();
    };
    let mut at = header.copy_len;
    let mut candidates = Vec::with_capacity(header.candidates.len());
    for (path, len) in &header.candidates {
        let Some(candidate) = at.checked_add(*len).and_then(|end| bytes.get(at..end)) else {
            return invalid();
        };
        at += len;
        if pkm_core::compare::moved_candidate(&header.copy, copy.len() as u64, path, *len as u64) {
            candidates.push((path.as_str(), candidate));
        }
    }
    if at != bytes.len() {
        return invalid();
    }
    let moved = pkm_core::compare::moved_note(copy, candidates);
    (
        status::OK,
        serde_json::json!({ "moved_to": moved }).to_string(),
    )
}

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

fn set_result(bytes: Vec<u8>) {
    RESULT.with(|result| *result.borrow_mut() = bytes);
}

/// # Safety
/// `ptr` must point to `len` readable bytes, or `len` must be zero.
unsafe fn input<'a>(ptr: *const u8, len: usize) -> &'a [u8] {
    if len == 0 {
        &[]
    } else {
        // SAFETY: guaranteed by the caller.
        unsafe { std::slice::from_raw_parts(ptr, len) }
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

/// # Safety
/// `ptr` and `len` must come from one earlier `pkm_alloc` call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_free(ptr: *mut u8, len: usize) {
    // SAFETY: the allocation was made by `pkm_alloc` with this capacity.
    drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) });
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_ptr() -> *const u8 {
    RESULT.with(|result| result.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_len() -> usize {
    RESULT.with(|result| result.borrow().len())
}

/// Computes the revision of a UTF-8 snapshot. The result holds 64 hex digits.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_revision(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    match revision(unsafe { input(ptr, len) }) {
        Some(revision) => {
            set_result(revision.into_bytes());
            status::OK
        }
        None => {
            set_result(Vec::new());
            status::INVALID_UTF8
        }
    }
}

/// Applies a revision-checked list of byte patches (a JSON array of
/// `{"startByte", "endByte", "replacement"}`), all or none.
///
/// On success the result holds the 64-digit new revision followed by the
/// edited source. On a conflict it holds the current revision.
///
/// # Safety
/// Every pointer must point to the given number of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_apply_patches(
    source_ptr: *const u8,
    source_len: usize,
    revision_ptr: *const u8,
    revision_len: usize,
    patches_ptr: *const u8,
    patches_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (source, expected, patches) = unsafe {
        (
            input(source_ptr, source_len),
            input(revision_ptr, revision_len),
            input(patches_ptr, patches_len),
        )
    };
    let expected = std::str::from_utf8(expected).unwrap_or("");
    let (code, bytes) = match apply_patches(source, expected, patches) {
        EditOutcome::Applied { revision, source } => {
            let mut bytes = revision.into_bytes();
            bytes.extend_from_slice(source.as_bytes());
            (status::OK, bytes)
        }
        EditOutcome::Conflict { current_revision } => {
            (status::CONFLICT, current_revision.into_bytes())
        }
        EditOutcome::InvalidRange => (status::INVALID_RANGE, Vec::new()),
        EditOutcome::InvalidUtf8 => (status::INVALID_UTF8, Vec::new()),
        EditOutcome::InvalidRevision => (status::INVALID_REVISION, Vec::new()),
        EditOutcome::Overlap => (status::OVERLAP, Vec::new()),
    };
    set_result(bytes);
    code
}

/// Plans an editor transaction: the request is the JSON
/// `{"steps": [...]}` and the answer `{"patches": [...]}` or
/// `{"error": code}` ([`pkm_core::transaction::plan_transaction_json`]).
fn utf8_pair<'a>(source: &'a [u8], request: &'a [u8]) -> Option<(&'a str, &'a str)> {
    match (std::str::from_utf8(source), std::str::from_utf8(request)) {
        (Ok(source), Ok(request)) => Some((source, request)),
        _ => None,
    }
}

pub fn plan_transaction(source: &[u8], request: &[u8]) -> (i32, String) {
    let Some((source, request)) = utf8_pair(source, request) else {
        return (status::INVALID_UTF8, String::new());
    };
    (
        status::OK,
        pkm_core::transaction::plan_transaction_json(source, request),
    )
}

/// Plans a block-handle operation (move, transform, duplicate, delete) as
/// `Step[]` for `plan_transaction`: the request is the JSON in
/// [`pkm_core::blocks_edit::plan_block_json`] and the answer
/// `{"steps": [...]}` or `{"error": code}`.
pub fn plan_block(source: &[u8], request: &[u8]) -> (i32, String) {
    let Some((source, request)) = utf8_pair(source, request) else {
        return (status::INVALID_UTF8, String::new());
    };
    (
        status::OK,
        pkm_core::blocks_edit::plan_block_json(source, request),
    )
}

/// Plans an editor transaction (see [`plan_transaction`]). The result is the
/// answer JSON.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_transaction(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        plan_transaction(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Three-way merges `ours` and `theirs`, two edits of `base`, with the
/// shared core merge (`pkm_core::merge::merge3`, the sync auto-merge rules).
/// The request is `{"base": "...", "ours": "...", "theirs": "..."}`; the
/// answer is `{"clean": true, "text": "..."}` or `{"clean": false}`.
pub fn merge_notes(base: &[u8], ours: &[u8], theirs: &[u8]) -> (i32, String) {
    let (Ok(base), Ok(ours), Ok(theirs)) = (
        std::str::from_utf8(base),
        std::str::from_utf8(ours),
        std::str::from_utf8(theirs),
    ) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_core::merge::merge3(base, ours, theirs) {
        pkm_core::merge::Merge::Clean(text) => (
            status::OK,
            serde_json::json!({ "clean": true, "text": text }).to_string(),
        ),
        pkm_core::merge::Merge::Conflict => (
            status::OK,
            serde_json::json!({ "clean": false }).to_string(),
        ),
    }
}

/// Three-way merges `ours` and `theirs` over `base`
/// (see [`merge_notes`]). Each pointer must point to its length of
/// readable bytes.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_merge_notes(
    base_ptr: *const u8,
    base_len: usize,
    ours_ptr: *const u8,
    ours_len: usize,
    theirs_ptr: *const u8,
    theirs_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        merge_notes(
            input(base_ptr, base_len),
            input(ours_ptr, ours_len),
            input(theirs_ptr, theirs_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans a block-handle operation (see [`plan_block`]). The result is the
/// answer JSON.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_block(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        plan_block(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Runs the windowed reparse for one edit on the supplied note, for the
/// feature-gated WASM latency harness. The first call for a source parses it;
/// later calls reuse that parsed note so the measured time is the reparse, as
/// in `crates/pkm-core/tests/transaction_bench.rs`. The result is a small
/// JSON object with the node count and reparsed window.
#[cfg(feature = "bench")]
fn bench_reparse(
    source: &[u8],
    start: usize,
    end: usize,
    replacement: &[u8],
) -> Result<Reparsed, i32> {
    let (Ok(source), Ok(replacement)) = (
        std::str::from_utf8(source),
        std::str::from_utf8(replacement),
    ) else {
        return Err(status::INVALID_UTF8);
    };
    if start > end
        || end > source.len()
        || !source.is_char_boundary(start)
        || !source.is_char_boundary(end)
    {
        return Err(status::INVALID_RANGE);
    }
    Ok(REPARSE_BENCH.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.as_ref().is_none_or(|(cached, _)| cached != source) {
            *cache = Some((source.to_owned(), Parsed::new(source)));
        }
        let parsed = &cache.as_ref().expect("the bench parse was just stored").1;
        reparse(
            parsed,
            Edit {
                start,
                end,
                replacement,
            },
        )
    }))
}

#[cfg(feature = "bench")]
pub fn reparse_bench(source: &[u8], start: usize, end: usize, replacement: &[u8]) -> (i32, String) {
    match bench_reparse(source, start, end, replacement) {
        Ok(reparsed) => (
            status::OK,
            serde_json::json!({
                "nodes": reparsed.parsed.tree().nodes().count(),
                "window": [reparsed.window.start, reparsed.window.end],
                "full": reparsed.full,
            })
            .to_string(),
        ),
        Err(code) => (code, String::new()),
    }
}

#[cfg(feature = "bench")]
thread_local! {
    /// The original parsed note, kept outside the timed reparse calls.
    static REPARSE_BENCH: RefCell<Option<(String, Parsed)>> = const { RefCell::new(None) };
}

/// Runs [`reparse_bench`] across the C ABI without building the result JSON.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[cfg(feature = "bench")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_reparse_bench_raw(
    source_ptr: *const u8,
    source_len: usize,
    start: usize,
    end: usize,
    replacement_ptr: *const u8,
    replacement_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let code = unsafe {
        match bench_reparse(
            input(source_ptr, source_len),
            start,
            end,
            input(replacement_ptr, replacement_len),
        ) {
            Ok(_) => status::OK,
            Err(code) => code,
        }
    };
    set_result(Vec::new());
    code
}

/// Runs [`reparse_bench`] across the C ABI.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[cfg(feature = "bench")]
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_reparse_bench(
    source_ptr: *const u8,
    source_len: usize,
    start: usize,
    end: usize,
    replacement_ptr: *const u8,
    replacement_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        reparse_bench(
            input(source_ptr, source_len),
            start,
            end,
            input(replacement_ptr, replacement_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Renders one vault template into a plain note (see [`plan_note`]). On
/// success the result is `{"path", "source"}`; otherwise `{"code", "message"}`.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_note(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = plan_note(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Makes a typed note from a JSON request (see [`NewNoteRequest`]). On
/// success the result is the note as JSON (`path`, `source`, `metadata`,
/// `missing_required`); otherwise `{"code", "message"}`.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_new_note(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = new_note(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The profile's object types as JSON; the input is the profile as JSON
/// or `null`.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_note_types(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = note_types(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The presets a new vault can start from (see [`profile_presets`]).
#[unsafe(no_mangle)]
pub extern "C" fn pkm_profile_presets() -> i32 {
    set_result(profile_presets().into_bytes());
    status::OK
}

/// UTF-16 editor offsets and byte offsets as JSON.
///
/// # Safety
/// Both pointers must point to their lengths.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_offset(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = offset(unsafe { input(source_ptr, source_len) }, unsafe {
        input(request_ptr, request_len)
    });
    set_result(json.into_bytes());
    code
}

/// The note's edit units as JSON; the input is the note's UTF-8 source.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_blocks(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = blocks(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Maximum serialized size of the full-document ABI response, in bytes.
pub const SYNTAX_RESULT_LIMIT: usize = 16 * 1024 * 1024;

/// The note's lossless syntax tree as versioned byte-range JSON.
pub fn syntax(bytes: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(bytes) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_syntax::parse(source).to_json(0..source.len(), SYNTAX_RESULT_LIMIT) {
        Ok(json) => (status::OK, json),
        Err(_) => (status::TOO_LARGE, String::new()),
    }
}

/// The note's lossless syntax tree as JSON; the input is the note's UTF-8 source.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_syntax(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = syntax(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// A range-scoped syntax export request: byte offsets and a JSON byte budget.
#[derive(serde::Deserialize)]
struct SyntaxRange {
    start: Option<usize>,
    end: Option<usize>,
    max_bytes: Option<usize>,
}

/// The note's syntax tree as versioned JSON for `start..end`, refused rather
/// than truncated above `max_bytes`. Defaults are the whole note and
/// `SYNTAX_RESULT_LIMIT`.
pub fn syntax_range(bytes: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(bytes) else {
        return (status::INVALID_UTF8, String::new());
    };
    let Ok(request) = serde_json::from_slice::<SyntaxRange>(request) else {
        return (status::INVALID_REQUEST, String::new());
    };
    let start = request.start.unwrap_or(0);
    let end = request.end.unwrap_or(source.len());
    if start > end || end > source.len() {
        return (status::INVALID_RANGE, String::new());
    }
    match pkm_syntax::parse(source)
        .to_json(start..end, request.max_bytes.unwrap_or(SYNTAX_RESULT_LIMIT))
    {
        Ok(json) => (status::OK, json),
        Err(_) => (status::TOO_LARGE, String::new()),
    }
}

/// The note's syntax tree as range-scoped JSON; inputs are the source and the
/// JSON request (`{"start", "end", "max_bytes"}`, each optional).
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_syntax_range(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = syntax_range(unsafe { input(source_ptr, source_len) }, unsafe {
        input(request_ptr, request_len)
    });
    set_result(json.into_bytes());
    code
}

/// The note's properties as JSON; the input is the note's UTF-8 source.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_properties(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = properties(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Plans a property edit; inputs are the note's source and the JSON request.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_frontmatter_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        frontmatter_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Lists a note's tasks under a global filter; inputs are the note's
/// source and the JSON request of [`tasks`].
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_tasks(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        tasks(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// The note's comments over the WebAssembly ABI; the input is the note's
/// UTF-8 source.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_comments(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = comments(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Reads the state-free artifact source and trust/state revisions. Request:
/// `{"selection":{"kind":"file"}}` or
/// `{"selection":{"kind":"inline","fenceStartByte":N}`.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_artifact_snapshot(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    #[derive(serde::Deserialize)]
    struct Request {
        selection: pkm_core::artifact::Selection,
    }
    // SAFETY: pointers are supplied by the caller.
    let (source, request) = unsafe {
        (
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    let result = std::str::from_utf8(source).ok().and_then(|source| {
        serde_json::from_slice::<Request>(request)
            .ok()
            .map(|r| (source, r))
    });
    let (code, json) = match result {
        Some((source, request)) => match pkm_core::artifact::snapshot(source, &request.selection) {
            Ok(snapshot) => (
                status::OK,
                serde_json::to_string(&snapshot).unwrap_or_default(),
            ),
            Err(error) => (
                status::INVALID_REQUEST,
                serde_json::json!({"code":error.code(),"message":format!("{error:?}")}).to_string(),
            ),
        },
        None => (
            status::INVALID_REQUEST,
            serde_json::json!({"code":"invalid_request"}).to_string(),
        ),
    };
    set_result(json.into_bytes());
    code
}

/// Plans an artifact state change. Request has `selection` and an `edit` tagged
/// with `kind` (`append` or `replace`).
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_artifact_state_patch(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    #[derive(serde::Deserialize)]
    struct Request {
        selection: pkm_core::artifact::Selection,
        edit: pkm_core::artifact::StateEdit,
    }
    // SAFETY: pointers are supplied by the caller.
    let (source, request) = unsafe {
        (
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    let result = std::str::from_utf8(source).ok().and_then(|source| {
        serde_json::from_slice::<Request>(request)
            .ok()
            .map(|r| (source, r))
    });
    let (code, json) = match result {
        Some((source, request)) => {
            let plan = match request.edit {
                pkm_core::artifact::StateEdit::Append { record } => {
                    pkm_core::artifact::append_state(source, &request.selection, &record)
                }
                pkm_core::artifact::StateEdit::Replace {
                    expected_state_revision,
                    records,
                } => expected_state_revision
                    .parse::<Revision>()
                    .map_err(|_| pkm_core::artifact::ArtifactError::InvalidHtml)
                    .and_then(|revision| {
                        pkm_core::artifact::replace_state(
                            source,
                            &request.selection,
                            revision,
                            &records,
                        )
                    }),
            };
            match plan {
                Ok(patch) => (
                    status::OK,
                    serde_json::to_string(&patch).unwrap_or_default(),
                ),
                Err(pkm_core::artifact::ArtifactError::State(
                    pkm_core::artifact_state::StateError::StateConflict,
                )) => (
                    status::CONFLICT,
                    serde_json::json!({"code":"state_conflict"}).to_string(),
                ),
                Err(error) => (
                    status::INVALID_REQUEST,
                    serde_json::json!({"code":error.code(),"message":format!("{error:?}")})
                        .to_string(),
                ),
            }
        }
        None => (
            status::INVALID_REQUEST,
            serde_json::json!({"code":"invalid_request"}).to_string(),
        ),
    };
    set_result(json.into_bytes());
    code
}

/// Plans appending a line to the daily note (UTF-8 source plus
/// `{"line":"…"}` request), returning one EOF byte patch.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_daily_append_line(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    #[derive(serde::Deserialize)]
    struct Request {
        line: String,
    }
    // SAFETY: pointers are supplied by the caller.
    let (source, request) = unsafe {
        (
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    let result = std::str::from_utf8(source).ok().and_then(|source| {
        serde_json::from_slice::<Request>(request)
            .ok()
            .map(|r| (source, r))
    });
    let (code, json) = match result {
        Some((source, request)) => {
            match pkm_core::artifact::plan_daily_append(source, &request.line) {
                Ok(patch) => (
                    status::OK,
                    serde_json::to_string(&patch).unwrap_or_default(),
                ),
                Err(error) => (
                    status::INVALID_REQUEST,
                    serde_json::json!({"code":"invalid_daily_line","message":format!("{error:?}")})
                        .to_string(),
                ),
            }
        }
        None => (
            status::INVALID_REQUEST,
            serde_json::json!({"code":"invalid_request"}).to_string(),
        ),
    };
    set_result(json.into_bytes());
    code
}

/// Plans adding a comment over the WebAssembly ABI; inputs are the note's
/// source and the JSON request of [`comment_add`].
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_comment_add(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        comment_add(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans a comment text edit over the WebAssembly ABI; inputs are the
/// note's source and the JSON request of [`comment_edit`].
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_comment_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        comment_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans removing a comment over the WebAssembly ABI; inputs are the note's
/// source and the JSON request of [`comment_remove`].
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_comment_remove(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        comment_remove(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// [`task_filter`] over the WebAssembly ABI. The input is the setting file's
/// text; an empty input means the file is missing.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_task_filter(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = task_filter(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// [`tasks_query`] over the WebAssembly ABI; the input is the JSON
/// request of [`tasks_query`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_tasks_query(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = tasks_query(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// [`add_task`] over the WebAssembly ABI.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_add_task(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        add_task(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans a task edit; inputs are the note's source and the JSON request
/// of [`task_edit`].
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_task_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        task_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// One note supplied to the web search: its path, saved UTF-8 source, and
/// revision. The host gets these from its own storage.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchNote {
    path: String,
    source: String,
    revision: String,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchRequest {
    notes: Vec<SearchNote>,
    query: String,
    #[serde(default)]
    criteria: Option<SearchCriteria>,
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

/// Full-text search over notes supplied by the browser host, using the same
/// `pkm-retrieval` BM25 ranking, excerpt, deduplication and cursor as the
/// desktop/MCP search. Returns `{"ranking","hits","next_cursor"}`.
pub fn search(request: &[u8]) -> (i32, String) {
    let request: SearchRequest = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    let notes: Vec<pkm_retrieval::search::SearchNote<'_>> = request
        .notes
        .iter()
        .map(|note| pkm_retrieval::search::SearchNote {
            path: &note.path,
            source: &note.source,
            revision: &note.revision,
        })
        .collect();
    let criteria = request.criteria.unwrap_or_default();
    if criteria.validate().is_err() {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({"code": "invalid_search_criteria"}).to_string(),
        );
    }
    page_result(pkm_retrieval::search::search_notes_criteria(
        &notes,
        &request.query,
        &criteria,
        request.cursor.as_deref(),
        request.limit.unwrap_or(5),
    ))
}

fn invalid_request(error: serde_json::Error) -> (i32, String) {
    (
        status::INVALID_REQUEST,
        serde_json::json!({"code": "invalid_request", "message": error.to_string()}).to_string(),
    )
}

/// A search page as JSON, or the cursor error's code.
fn page_result(result: Result<SearchPage, SearchError>) -> (i32, String) {
    match result {
        Ok(page) => (status::OK, serde_json::to_string(&page).unwrap_or_default()),
        Err(error) => (
            status::INVALID_REQUEST,
            serde_json::json!({"code": match error {
                SearchError::InvalidCursor => "invalid_cursor",
                SearchError::CursorExpired => "cursor_expired",
                SearchError::InvalidCriteria => "invalid_search_criteria",
            }})
            .to_string(),
        ),
    }
}

thread_local! {
    /// The persistent search index of this module instance; the search worker
    /// holds the only instance that uses it.
    static INDEX: RefCell<SearchIndex> = RefCell::new(SearchIndex::new());
}

/// Notes for the index: one `{"path","source","revision"}` object, or an array.
#[derive(serde::Deserialize)]
#[serde(untagged)]
pub enum IndexNotes {
    One(SearchNote),
    Many(Vec<SearchNote>),
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct IndexSearchRequest {
    query: String,
    #[serde(default)]
    criteria: Option<SearchCriteria>,
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
}

/// The index calls answer `{"indexed": n}`: the number of notes now indexed.
fn indexed(count: usize) -> (i32, String) {
    (
        status::OK,
        serde_json::json!({ "indexed": count }).to_string(),
    )
}

/// Clears the index. Result: `{"indexed": 0}`.
pub fn index_clear() -> (i32, String) {
    INDEX.with(|index| index.borrow_mut().clear());
    indexed(0)
}

/// Adds or replaces the notes in `request`. A request that does not parse
/// changes nothing. Result: `{"indexed": n}`.
pub fn index_upsert(request: &[u8]) -> (i32, String) {
    let notes = match serde_json::from_slice(request) {
        Ok(IndexNotes::One(note)) => vec![note],
        Ok(IndexNotes::Many(notes)) => notes,
        Err(error) => return invalid_request(error),
    };
    INDEX.with(|index| {
        let mut index = index.borrow_mut();
        for note in &notes {
            index.upsert(&note.path, &note.source, &note.revision);
        }
        indexed(index.len())
    })
}

/// Removes the notes at the JSON array of paths. Result: `{"indexed": n}`.
pub fn index_remove(request: &[u8]) -> (i32, String) {
    let paths: Vec<String> = match serde_json::from_slice(request) {
        Ok(paths) => paths,
        Err(error) => return invalid_request(error),
    };
    INDEX.with(|index| {
        let mut index = index.borrow_mut();
        for path in &paths {
            index.remove(path);
        }
        indexed(index.len())
    })
}

/// Searches the index with `{"query","cursor","limit"}`. The result is the
/// same JSON as [`search`] over the same notes.
pub fn index_search(request: &[u8]) -> (i32, String) {
    let request: IndexSearchRequest = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    let criteria = request.criteria.unwrap_or_default();
    if criteria.validate().is_err() {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({"code": "invalid_search_criteria"}).to_string(),
        );
    }
    INDEX.with(|index| {
        page_result(index.borrow().search_criteria(
            &request.query,
            &criteria,
            request.cursor.as_deref(),
            request.limit.unwrap_or(5),
        ))
    })
}

/// Stores a function's JSON result for the host and returns its status.
fn reply((code, json): (i32, String)) -> i32 {
    set_result(json.into_bytes());
    code
}

/// Clears the persistent search index.
#[unsafe(no_mangle)]
pub extern "C" fn pkm_index_clear() -> i32 {
    reply(index_clear())
}

/// Upserts notes into the persistent index from JSON; see [`index_upsert`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_index_upsert(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(index_upsert(unsafe { input(ptr, len) }))
}

/// Removes notes from the persistent index from a JSON array of paths.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_index_remove(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(index_remove(unsafe { input(ptr, len) }))
}

/// Searches the persistent index from JSON `{"query","cursor","limit"}`.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_index_search(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(index_search(unsafe { input(ptr, len) }))
}

/// Full-text search over JSON `SearchRequest`; result as JSON.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_search(ptr: *const u8, len: usize) -> i32 {
    let (code, json) = search(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// A sheet's grid; the input is the CSV text.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_sheet(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = sheet(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// A sheet's computed formula values; the input is the CSV text.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_sheet_formulas(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = sheet_formulas(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// An export-only XLSX workbook; the input is the JSON request.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_xlsx_export(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, bytes) = xlsx_export(unsafe { input(ptr, len) });
    set_result(bytes);
    code
}

/// Plans a minimal YAML patch of a base's view definition.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_base_view_edit(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = base_view_edit(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Plans a cell edit; inputs are the CSV text and the JSON request.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_cell_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        cell_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans a Markdown table cell edit; inputs are the note and the JSON
/// request.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_table_cell_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        table_cell_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans the formula recalculation of a Markdown table; inputs are the note
/// and the JSON request `{"start", "end"}`.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_table_recalculate(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        table_recalculate(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans a structural Markdown table edit; inputs are the note and the
/// JSON request `{"start", "end", "op", …}`.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_table_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        table_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans a canvas card edit; inputs are the canvas and the JSON request.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_canvas_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        canvas_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans a list of canvas changes; inputs are the canvas and the JSON
/// request of [`canvas_changes`].
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_canvas_changes(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        canvas_changes(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Reads a drawing; inputs are its path and text (see [`drawing_read`]).
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_drawing_read(
    path_ptr: *const u8,
    path_len: usize,
    source_ptr: *const u8,
    source_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) =
        unsafe { drawing_read(input(path_ptr, path_len), input(source_ptr, source_len)) };
    set_result(json.into_bytes());
    code
}

/// Plans a drawing save; inputs are the path, the text, and the scene JSON
/// (see [`drawing_save`]).
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_drawing_save(
    path_ptr: *const u8,
    path_len: usize,
    source_ptr: *const u8,
    source_len: usize,
    scene_ptr: *const u8,
    scene_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        drawing_save(
            input(path_ptr, path_len),
            input(source_ptr, source_len),
            input(scene_ptr, scene_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Creates the text of a new drawing; inputs are the path and the scene JSON
/// (see [`drawing_new`]).
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_drawing_new(
    path_ptr: *const u8,
    path_len: usize,
    scene_ptr: *const u8,
    scene_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) =
        unsafe { drawing_new(input(path_ptr, path_len), input(scene_ptr, scene_len)) };
    set_result(json.into_bytes());
    code
}

/// Evaluates a base; the input is the JSON request of [`query_base`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_query_base(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = query_base(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Plans the link edits of a move; the input is the JSON request of
/// [`plan_move_links`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_move_links(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = plan_move_links(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Plans the broken links of a delete; the input is the JSON request of
/// [`plan_broken_links`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_broken_links(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = plan_broken_links(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Resolves a wikilink; the input is the JSON request of [`resolve_link`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_resolve_link(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = resolve_link(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The tag tree; the input is the JSON request of [`tag_tree`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_tag_tree(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = tag_tree(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The notes carrying a tag; the input is the JSON request of [`tag_notes`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_tag_notes(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = tag_notes(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Plans a tag subtree rename; the input is the JSON request of
/// [`tag_rename_plan`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_tag_rename_plan(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = tag_rename_plan(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Builds the note graph; the input is the JSON request of [`graph`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_graph(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = graph(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The top similar-note pairs; the input is the JSON request of [`similar_pairs`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_similar_pairs(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = similar_pairs(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Lists conflict copies; the input is a JSON list of paths.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_conflicts(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = conflicts(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Whether a note (first input) and its conflict copy (second input)
/// look like one note.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_kinship(
    note_ptr: *const u8,
    note_len: usize,
    copy_ptr: *const u8,
    copy_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe { kinship(input(note_ptr, note_len), input(copy_ptr, copy_len)) };
    set_result(json.into_bytes());
    code
}

/// Where the note of an orphan conflict copy went; see [`moved_note`].
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_moved_note(
    header_ptr: *const u8,
    header_len: usize,
    bytes_ptr: *const u8,
    bytes_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) =
        unsafe { moved_note(input(header_ptr, header_len), input(bytes_ptr, bytes_len)) };
    set_result(json.into_bytes());
    code
}

/// Compares a note (first input) with its conflict copy (second input).
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_compare(
    note_ptr: *const u8,
    note_len: usize,
    copy_ptr: *const u8,
    copy_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe { compare(input(note_ptr, note_len), input(copy_ptr, copy_len)) };
    set_result(json.into_bytes());
    code
}

/// The kind of a vault file as JSON (see `pkm_core::FileKind`): the path is
/// UTF-8 and the head holds the file's first bytes. Status `INVALID_UTF8`
/// with an empty result when the path is not UTF-8.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_file_kind(
    path_ptr: *const u8,
    path_len: usize,
    head_ptr: *const u8,
    head_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (path, head) = unsafe { (input(path_ptr, path_len), input(head_ptr, head_len)) };
    match std::str::from_utf8(path) {
        Ok(path) => {
            let kind = pkm_core::classify(path, head);
            set_result(serde_json::to_vec(&kind).unwrap_or_default());
            status::OK
        }
        Err(_) => {
            set_result(Vec::new());
            status::INVALID_UTF8
        }
    }
}

/// A daily path from a date: `{"date": "2026-12-09", "settings": {...}}`.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DailyPathRequest {
    date: String,
    settings: pkm_daily::DailySettings,
}

/// One earlier note for carry-over: its vault path and source.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DailyEarlier {
    path: String,
    source: String,
}

/// A daily-note plan: `{"date", "time", "settings", "template", "earlier"}`.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DailyPlanRequest {
    date: String,
    time: String,
    settings: pkm_daily::DailySettings,
    #[serde(default)]
    template: Option<String>,
    #[serde(default)]
    earlier: Vec<DailyEarlier>,
}

/// The daily notes among `paths`: `{"settings": {...}, "paths": [...]}`.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DailyDatesRequest {
    settings: pkm_daily::DailySettings,
    paths: Vec<String>,
}

fn daily_error(error: pkm_daily::DailyError) -> (i32, String) {
    (
        status::DAILY_ERROR,
        serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
    )
}

/// The vault path of the daily note for a date ([`pkm_daily::daily_path`]);
/// result `{"path"}` or `{"code", "message"}`.
pub fn daily_path(request: &[u8]) -> (i32, String) {
    let request = match serde_json::from_slice::<DailyPathRequest>(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    match pkm_daily::daily_path(&request.date, &request.settings) {
        Ok(path) => (status::OK, serde_json::json!({"path": path}).to_string()),
        Err(error) => daily_error(error),
    }
}

/// The daily note to write ([`pkm_daily::plan_daily_note`]): its path, source,
/// and how many tasks were carried over. The browser host reads the template
/// and the earlier notes and writes the result itself.
pub fn daily_plan(request: &[u8]) -> (i32, String) {
    let request = match serde_json::from_slice::<DailyPlanRequest>(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    let earlier: Vec<(String, String)> = request
        .earlier
        .into_iter()
        .map(|earlier| (earlier.path, earlier.source))
        .collect();
    match pkm_daily::plan_daily_note(
        &request.settings,
        &request.date,
        &request.time,
        request.template.as_deref(),
        &earlier,
    ) {
        Ok(plan) => (
            status::OK,
            serde_json::json!({
                "path": plan.path,
                "source": plan.source,
                "carried": plan.carried,
            })
            .to_string(),
        ),
        Err(error) => daily_error(error),
    }
}

/// The daily notes among the given paths, as `{"notes": [{"date", "path"}]}`
/// in the order given; other files are skipped.
pub fn daily_dates(request: &[u8]) -> (i32, String) {
    let request = match serde_json::from_slice::<DailyDatesRequest>(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    if let Err(error) = pkm_daily::validate(&request.settings) {
        return daily_error(error);
    }
    let notes: Vec<serde_json::Value> = request
        .paths
        .iter()
        .filter_map(|path| {
            pkm_daily::daily_date(path, &request.settings)
                .map(|date| serde_json::json!({"date": date, "path": path}))
        })
        .collect();
    (status::OK, serde_json::json!({"notes": notes}).to_string())
}

/// [`daily_path`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_daily_path(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = daily_path(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// [`daily_plan`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_daily_plan(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = daily_plan(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// [`daily_dates`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_daily_dates(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = daily_dates(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The object types in a `.frostflake/types.json` text: `{"json": text}`, or
/// `null` when the vault has none. Result `{"version", "types"}` or
/// `{"code", "message"}`.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ObjectTypesRequest {
    #[serde(default)]
    json: Option<String>,
}

/// One object to plan: the types text, its type, the title, the property
/// values as text, the template note's source, and the caller's local time.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ObjectCreateRequest {
    types: String,
    #[serde(rename = "type")]
    type_name: String,
    title: String,
    #[serde(default)]
    properties: std::collections::BTreeMap<String, String>,
    template: String,
    now: ObjectNow,
}

/// The caller's local wall-clock fields, as `newNote` takes them.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct ObjectNow {
    year: u16,
    month: u8,
    day: u8,
    hour: u8,
    minute: u8,
}

fn object_error(code: &str, message: String) -> (i32, String) {
    (
        status::OBJECT_ERROR,
        serde_json::json!({"code": code, "message": message}).to_string(),
    )
}

/// The vault's object types ([`pkm_objects::TypeSet::parse`]); no file is no
/// types, not an error for a reader.
pub fn object_types(request: &[u8]) -> (i32, String) {
    let request = match serde_json::from_slice::<ObjectTypesRequest>(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    let Some(json) = request.json else {
        return (
            status::OK,
            serde_json::json!({"version": pkm_objects::VERSION, "types": []}).to_string(),
        );
    };
    match pkm_objects::TypeSet::parse(&json) {
        Ok(set) => match serde_json::to_string(&set) {
            Ok(text) => (status::OK, text),
            Err(error) => object_error("invalid_json", error.to_string()),
        },
        Err(error) => object_error(error.code(), error.to_string()),
    }
}

/// The object to write ([`pkm_objects::plan_object`]): its path and source,
/// and the type's base path and generated source. The browser host reads the
/// template, writes both files, and reports the base status itself.
pub fn create_object(request: &[u8]) -> (i32, String) {
    let request = match serde_json::from_slice::<ObjectCreateRequest>(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    let set = match pkm_objects::TypeSet::parse(&request.types) {
        Ok(set) => set,
        Err(error) => return object_error(error.code(), error.to_string()),
    };
    let Some(kind) = set.get(&request.type_name) else {
        return object_error(
            "unknown_type",
            format!("no object type is called {:?}", request.type_name),
        );
    };
    let now = pkm_template::LocalTime {
        year: request.now.year,
        month: request.now.month,
        day: request.now.day,
        hour: request.now.hour,
        minute: request.now.minute,
    };
    let template = pkm_objects::ObjectTemplate {
        kind,
        source: &request.template,
    };
    match pkm_objects::plan_object(template, &request.title, now, &request.properties) {
        Ok(plan) => (
            status::OK,
            serde_json::json!({
                "path": plan.path,
                "source": plan.source,
                "base": {
                    "path": kind.base,
                    "source": pkm_objects::plan_type_base(kind),
                },
            })
            .to_string(),
        ),
        Err(error) => object_error(error.code(), error.to_string()),
    }
}

/// Checks a host's config path with the same rule the native core uses
/// before it stages a write. The host stores the bytes; this decides whether
/// the path may be written at all.
pub fn config_path(path: &[u8]) -> (i32, String) {
    let Ok(path) = std::str::from_utf8(path) else {
        return (
            status::INVALID_REQUEST,
            r#"{"code":"invalid_request","message":"a path must be UTF-8"}"#.to_owned(),
        );
    };
    if pkm_core::paths::is_config_path(path) {
        (status::OK, String::new())
    } else {
        (
            status::INVALID_CONFIG_PATH,
            r#"{"code":"invalid_config_path","message":"a vault config path must be under .frostflake/"}"#
                .to_owned(),
        )
    }
}

/// [`object_types`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_object_types(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = object_types(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// [`config_path`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_config_path(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = config_path(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Detects a vault's conventions from files the browser host read itself.
/// The module never touches storage: the host passes bounded note prefixes and
/// the small `.obsidian` configs through the same store API sync settings use.
pub fn detect_conventions(request: &[u8]) -> (i32, String) {
    let input = match serde_json::from_slice::<pkm_core::conventions::DetectionFiles>(request) {
        Ok(input) => input,
        Err(error) => {
            return (
                status::INVALID_REQUEST,
                serde_json::json!({
                    "code": "invalid_request",
                    "message": error.to_string(),
                })
                .to_string(),
            );
        }
    };
    let found = pkm_core::conventions::detect_from_files(input);
    match serde_json::to_string(&found) {
        Ok(json) => (status::OK, json),
        Err(error) => (
            status::INVALID_REQUEST,
            serde_json::json!({
                "code": "invalid_request",
                "message": error.to_string(),
            })
            .to_string(),
        ),
    }
}

/// [`detect_conventions`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_detect_conventions(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = detect_conventions(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The files a new vault starts with, as JSON `[{"path", "bytes"}]` with
/// the bytes as UTF-8 text: the same plan `Vault::seed` writes on native
/// hosts, for the injected `today` (`YYYY-MM-DD`). The web host writes each
/// file through its store and nothing else; a non-empty store is refused by
/// the host before it writes (the native check lives in `Vault::seed`).
pub fn seed_plan(request: &[u8]) -> (i32, String) {
    let request: serde_json::Value = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(error) => {
            return (
                status::INVALID_REQUEST,
                serde_json::json!({"code": "invalid_request", "message": error.to_string()})
                    .to_string(),
            );
        }
    };
    let Some(today) = request.get("today").and_then(serde_json::Value::as_str) else {
        return (
            status::INVALID_REQUEST,
            r#"{"code":"invalid_request","message":"today (YYYY-MM-DD) is required"}"#.to_owned(),
        );
    };
    let files: Vec<serde_json::Value> = pkm_objects::seed::seed_plan(today)
        .iter()
        .map(|file| {
            serde_json::json!({
                "path": file.path,
                "source": String::from_utf8_lossy(&file.bytes),
            })
        })
        .collect();
    (status::OK, serde_json::json!({"files": files}).to_string())
}

/// [`seed_plan`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_seed_plan(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = seed_plan(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// [`create_object`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_create_object(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = create_object(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// One pin operation over the ABI: `{"json": text|null, "op": "pin"|"unpin"|"move", "path": ..., "position": ...}`.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PinnedRequest {
    #[serde(default)]
    json: Option<String>,
    op: String,
    path: String,
    #[serde(default)]
    position: Option<usize>,
}

fn pinned_error(error: pkm_core::pinned::PinError) -> (i32, String) {
    (
        status::PINNED_ERROR,
        serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
    )
}

/// Plans one pin operation (`pkm_core::pinned::plan`): the new pin file
/// text, or null when nothing changes. Result `{"text"}` or
/// `{"code", "message"}`.
pub fn pinned_plan(request: &[u8]) -> (i32, String) {
    let request = match serde_json::from_slice::<PinnedRequest>(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    let operation = match request.op.as_str() {
        "pin" => pkm_core::pinned::PinOp::Pin(&request.path, request.position),
        "unpin" => pkm_core::pinned::PinOp::Unpin(&request.path),
        "move" => {
            let Some(to_index) = request.position else {
                return (
                    status::INVALID_REQUEST,
                    r#"{"code":"invalid_request","message":"a move needs a position"}"#.to_owned(),
                );
            };
            pkm_core::pinned::PinOp::Move(&request.path, to_index)
        }
        _ => {
            return (
                status::INVALID_REQUEST,
                r#"{"code":"invalid_request","message":"op must be pin, unpin, or move"}"#
                    .to_owned(),
            );
        }
    };
    match pkm_core::pinned::plan(request.json.as_deref(), operation) {
        Ok(text) => (status::OK, serde_json::json!({"text": text}).to_string()),
        Err(error) => pinned_error(error),
    }
}

/// [`pinned_plan`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_pinned_plan(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = pinned_plan(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

#[cfg(test)]
mod config_tests {
    use super::*;

    #[test]
    fn config_path_only_accepts_frostflake_files() {
        assert_eq!(config_path(b".frostflake/sync.json").0, status::OK);
        assert_eq!(config_path(b".frostflake/sub/sync.json").0, status::OK);
        for path in [
            "sync.json",
            ".frostflake",
            ".frostflake/../note.md",
            "/tmp/sync.json",
            ".frostflake\\sync.json",
            ".obsidian/app.json",
        ] {
            assert_eq!(
                config_path(path.as_bytes()).0,
                status::INVALID_CONFIG_PATH,
                "{path}"
            );
        }
    }
}

#[cfg(test)]
mod object_tests {
    use super::*;

    const TYPES: &str = r#"{"version": 1, "types": [{
        "name": "Person",
        "folder": "People",
        "template": "Templates/Person.md",
        "properties": [{"key": "company", "kind": "text"}]
    }]}"#;

    fn json(output: &(i32, String)) -> serde_json::Value {
        serde_json::from_str(&output.1).unwrap()
    }

    #[test]
    fn object_types_export_fills_defaults_and_reports_codes() {
        let request = serde_json::json!({"json": TYPES}).to_string();
        let (code, output) = object_types(request.as_bytes());
        assert_eq!(code, status::OK);
        let value = json(&(code, output));
        assert_eq!(value["version"], 1);
        assert_eq!(value["types"][0]["name"], "Person");
        assert_eq!(value["types"][0]["icon"], "file");
        assert_eq!(value["types"][0]["file_name"], "{{title}}");
        assert_eq!(value["types"][0]["base"], "Person.base");
        assert_eq!(value["types"][0]["view"]["kind"], "table");

        let (code, _) = object_types(br#"{"json": null}"#);
        assert_eq!(code, status::OK);

        let (code, output) = object_types(br#"{"json": "{oops"}"#);
        assert_eq!(code, status::OBJECT_ERROR);
        assert_eq!(json(&(code, output))["code"], "invalid_json");

        let (code, _) = object_types(b"not json");
        assert_eq!(code, status::INVALID_REQUEST);
    }

    #[test]
    fn seed_plan_export_returns_the_native_plan_byte_for_byte() {
        let request = br#"{"today": "2026-12-11"}"#;
        let (code, output) = seed_plan(request);
        assert_eq!(code, status::OK, "{output}");
        let value = json(&(code, output));
        let files = value["files"].as_array().unwrap();
        let native = pkm_vault_fs::seed_plan("2026-12-11");
        assert_eq!(files.len(), native.len());
        for (planned, expected) in files.iter().zip(&native) {
            assert_eq!(planned["path"], expected.path);
            assert_eq!(
                planned["source"].as_str().unwrap().as_bytes(),
                expected.bytes.as_slice(),
                "{}",
                expected.path
            );
        }
        let (code, _) = seed_plan(br#"{}"#);
        assert_eq!(code, status::INVALID_REQUEST);
    }

    #[test]
    fn create_object_export_plans_the_note_and_the_base() {
        let request = serde_json::json!({
            "types": TYPES,
            "type": "Person",
            "title": "Ada Lovelace",
            "properties": {"company": "Analytical Engines"},
            "template": "---\ncompany:\n---\n\nNotes.\n",
            "now": {"year": 2026, "month": 12, "day": 9, "hour": 9, "minute": 5},
        })
        .to_string();
        let (code, output) = create_object(request.as_bytes());
        assert_eq!(code, status::OK, "{}", output);
        let value = json(&(code, output));
        assert_eq!(value["path"], "People/Ada Lovelace.md");
        let source = value["source"].as_str().unwrap();
        assert!(source.contains("type: Person"), "{source}");
        assert!(source.contains("# Ada Lovelace"), "{source}");
        assert_eq!(value["base"]["path"], "Person.base");
        assert!(
            value["base"]["source"]
                .as_str()
                .unwrap()
                .starts_with("filters: 'type == \"Person\""),
            "{value}"
        );

        let missing = serde_json::json!({
            "types": TYPES,
            "type": "Project",
            "title": "Apollo",
            "template": "x",
            "now": {"year": 2026, "month": 12, "day": 9, "hour": 9, "minute": 5},
        })
        .to_string();
        let (code, output) = create_object(missing.as_bytes());
        assert_eq!(code, status::OBJECT_ERROR);
        assert_eq!(json(&(code, output))["code"], "unknown_type");
    }
}

#[cfg(test)]
mod index_tests {
    use super::*;

    fn json(output: &(i32, String)) -> serde_json::Value {
        serde_json::from_str(&output.1).unwrap()
    }

    fn note(path: &str, source: &str) -> serde_json::Value {
        serde_json::json!({
            "path": path,
            "source": source,
            "revision": Note::from_source(source.to_owned()).revision().to_string(),
        })
    }

    fn search_json(query: &str, cursor: Option<&str>, limit: usize) -> Vec<u8> {
        serde_json::json!({"query": query, "cursor": cursor, "limit": limit})
            .to_string()
            .into_bytes()
    }

    #[test]
    fn index_search_matches_the_stateless_search_and_follows_remove() {
        let notes = [
            ("Ops/Pump.md", "# Pump\n\nThe pump is noisy.\n"),
            ("Ops/Freezer.md", "# Freezer\n\nThe pump is fine.\n"),
            ("Archive/Old.md", "# Old\n\nThe pump is archived.\n"),
        ];
        let array = serde_json::Value::Array(notes.iter().map(|(p, s)| note(p, s)).collect());
        assert_eq!(json(&index_clear()), serde_json::json!({"indexed": 0}));
        assert_eq!(index_upsert(array.to_string().as_bytes()).0, status::OK);
        let extra = note("Ops/Extra.md", "# Extra\n\nA pump line.\n");
        assert_eq!(
            json(&index_upsert(extra.to_string().as_bytes())),
            serde_json::json!({"indexed": 4})
        );

        let mut all: Vec<serde_json::Value> = notes.iter().map(|(p, s)| note(p, s)).collect();
        all.push(extra);
        for limit in [1, 2, 20] {
            let mut cursor: Option<String> = None;
            loop {
                let indexed = index_search(&search_json("pump", cursor.as_deref(), limit));
                let request = serde_json::json!({
                    "notes": all, "query": "pump", "cursor": cursor, "limit": limit,
                });
                let stateless = search(request.to_string().as_bytes());
                assert_eq!(indexed.0, stateless.0);
                assert_eq!(
                    json(&indexed),
                    json(&stateless),
                    "limit {limit}, cursor {cursor:?}"
                );
                match json(&indexed)["next_cursor"].as_str() {
                    Some(next) => cursor = Some(next.to_owned()),
                    None => break,
                }
            }
        }

        let removed = index_remove(br#"["Ops/Pump.md","Never.md"]"#);
        assert_eq!(json(&removed), serde_json::json!({"indexed": 3}));
        let page = json(&index_search(br#"{"query":"pump","limit":20}"#));
        let paths: Vec<&str> = page["hits"]
            .as_array()
            .unwrap()
            .iter()
            .map(|hit| hit["citation"]["path"].as_str().unwrap())
            .collect();
        assert!(!paths.contains(&"Ops/Pump.md"), "{paths:?}");
        assert!(paths.contains(&"Ops/Freezer.md"), "{paths:?}");

        assert_eq!(json(&index_clear()), serde_json::json!({"indexed": 0}));
        assert_eq!(
            json(&index_search(br#"{"query":"pump"}"#))["hits"],
            serde_json::json!([])
        );
    }

    #[test]
    fn index_reports_bad_requests_and_an_upsert_that_fails_changes_nothing() {
        index_clear();
        index_upsert(note("Ops/A.md", "# A\nfreezer\n").to_string().as_bytes());
        let bad = br#"[{"path":"Ops/B.md","source":"pump","revision":"r","extra":1}]"#;
        let (code, output) = index_upsert(bad);
        assert_eq!(code, status::INVALID_REQUEST);
        assert!(output.contains("invalid_request"), "{output}");
        assert_eq!(
            json(&index_search(br#"{"query":"pump"}"#))["hits"],
            serde_json::json!([])
        );
        assert_eq!(index_remove(b"not json").0, status::INVALID_REQUEST);
        assert_eq!(
            index_search(br#"{"query":"x","unknown":1}"#).0,
            status::INVALID_REQUEST
        );
    }

    #[test]
    fn a_cursor_expires_when_an_indexed_note_changes() {
        index_clear();
        index_upsert(
            br#"[{"path":"Ops/A.md","source":"pump one\npump two\n","revision":"r1"},
                {"path":"Ops/B.md","source":"pump three\n","revision":"r2"}]"#,
        );
        let first = json(&index_search(&search_json("pump", None, 1)));
        let cursor = first["next_cursor"].as_str().unwrap().to_owned();
        assert_eq!(
            index_search(&search_json("pump", Some(&cursor), 1)).0,
            status::OK
        );

        index_upsert(br#"{"path":"Ops/B.md","source":"pump three changed\n","revision":"r3"}"#);
        let (code, output) = index_search(&search_json("pump", Some(&cursor), 1));
        assert_eq!(code, status::INVALID_REQUEST);
        assert!(output.contains("cursor_expired"), "{output}");
    }

    #[test]
    fn tasks_and_task_edit_follow_the_host_request() {
        let source = "- [/] Call #task [due:: 2026-12-12] [priority:: high]\n- [ ] Plain\n";
        let (code, output) = tasks(source.as_bytes(), br##"{"global_filter":"#task"}"##);
        assert_eq!(code, status::OK);
        let found: serde_json::Value = serde_json::from_str(&output).unwrap();
        let found = found.as_array().unwrap();
        assert_eq!(found.len(), 1, "{output}");
        assert_eq!(found[0]["status"], "in_progress");
        assert_eq!(found[0]["text"], "Call");
        assert_eq!(found[0]["due"], "2026-12-12");
        assert_eq!(found[0]["priority"], "high");

        let (start, end) = (
            found[0]["start_byte"].as_u64().unwrap(),
            found[0]["end_byte"].as_u64().unwrap(),
        );
        let request = format!(
            "{{\"start_byte\":{start},\"end_byte\":{end},\"edit\":{{\"kind\":\"status\",\"status\":\"done\",\"today\":\"2026-12-09\"}}}}"
        );
        let (code, output) = task_edit(source.as_bytes(), request.as_bytes());
        assert_eq!(code, status::OK, "{output}");
        let patch: serde_json::Value = serde_json::from_str(&output).unwrap();
        assert_eq!(
            patch["replacement"],
            "- [x] Call #task [due:: 2026-12-12] [priority:: high] [completion:: 2026-12-09]"
        );
        assert_eq!(
            tasks(source.as_bytes(), b"not json").0,
            status::INVALID_REQUEST
        );
    }
}

#[cfg(test)]
mod comment_tests {
    use super::*;

    fn json(output: &(i32, String)) -> serde_json::Value {
        serde_json::from_str(&output.1).unwrap()
    }

    #[test]
    fn comments_and_comment_edits_follow_the_host_request() {
        let source = "Second and %%>%%third word%%this is comment%% of this sentence";
        let (code, output) = comments(source.as_bytes());
        assert_eq!(code, status::OK);
        let found = json(&(code, output));
        let items = found.as_array().unwrap();
        assert_eq!(items.len(), 1, "{found}");
        let comment = items[0].clone();
        assert_eq!(comment["kind"], "range");
        assert_eq!(comment["text"], "this is comment");

        // Add: the request names the range of "third word".
        let start = comment["anchor_start_byte"].as_u64().unwrap() as usize;
        let end = comment["anchor_end_byte"].as_u64().unwrap() as usize;
        let request = format!("{{\"start_byte\":{start},\"end_byte\":{end},\"text\":\"why\"}}");
        let (code, output) = comment_add(source.as_bytes(), request.as_bytes());
        assert_eq!(code, status::COMMENT_ERROR, "{output}");
        assert_eq!(json(&(code, output))["error"], "comment_invalid_target");

        // Edit the text: only the comment changes.
        let request = serde_json::json!({"comment": comment, "text": "new words"}).to_string();
        let (code, output) = comment_edit(source.as_bytes(), request.as_bytes());
        assert_eq!(code, status::OK, "{output}");
        let patch = json(&(code, output));
        let (start, end) = (
            patch["start_byte"].as_u64().unwrap() as usize,
            patch["end_byte"].as_u64().unwrap() as usize,
        );
        let after = format!(
            "{}{}{}",
            &source[..start],
            patch["replacement"].as_str().unwrap(),
            &source[end..]
        );
        assert_eq!(
            after,
            "Second and %%>%%third word%%new words%% of this sentence"
        );

        // Remove: marker and comment go, the range stays.
        let request = serde_json::json!({"comment": comment}).to_string();
        let (code, output) = comment_remove(source.as_bytes(), request.as_bytes());
        assert_eq!(code, status::OK, "{output}");
        let patch = json(&(code, output));
        let (start, end) = (
            patch["start_byte"].as_u64().unwrap() as usize,
            patch["end_byte"].as_u64().unwrap() as usize,
        );
        let after = format!(
            "{}{}{}",
            &source[..start],
            patch["replacement"].as_str().unwrap(),
            &source[end..]
        );
        assert_eq!(after, "Second and third word of this sentence");
    }
}

#[cfg(test)]
mod daily_tests {
    use super::*;

    fn json(output: &(i32, String)) -> serde_json::Value {
        serde_json::from_str(&output.1).unwrap()
    }

    #[test]
    fn daily_path_export_matches_the_core_and_reports_codes() {
        let (code, output) = daily_path(
            br#"{"date":"2026-12-09","settings":{"folder":"Daily","format":"YYYY-MM-DD","carryOver":false}}"#,
        );
        assert_eq!(code, status::OK);
        assert_eq!(json(&(code, output))["path"], "Daily/2026-12-09.md");

        let (code, output) = daily_path(br#"{"date":"2026-02-30","settings":{}}"#);
        assert_eq!(code, status::DAILY_ERROR);
        assert_eq!(json(&(code, output))["code"], "invalid_date");

        let (code, output) = daily_path(br#"{"date":"2026-12-09","settings":{"format":"HH"}}"#);
        assert_eq!(json(&(code, output))["code"], "invalid_settings");

        let (code, _) = daily_path(b"not json");
        assert_eq!(code, status::INVALID_REQUEST);
    }

    #[test]
    fn daily_plan_export_carries_tasks_from_a_bom_crlf_note() {
        let request = serde_json::json!({
            "date": "2026-12-09",
            "time": "08:15",
            "settings": {"carryOver": true},
            "template": "# {{title}}\n\n{{time}}\n",
            "earlier": [{
                "path": "Daily/2026-12-08.md",
                "source": "\u{feff}---\r\ntags: [daily]\r\n---\r\n\r\n- [ ] Pump check\r\n- [x] Done\r\n- [/] Working\r\n"
            }]
        });
        let (code, output) = daily_plan(request.to_string().as_bytes());
        assert_eq!(code, status::OK, "{output}");
        let plan = json(&(code, output));
        assert_eq!(plan["path"], "Daily/2026-12-09.md");
        assert_eq!(
            plan["source"],
            "# 2026-12-09\n\n08:15\n\n## Carried over\n\n- [ ] Pump check\n- [/] Working\n"
        );
        assert_eq!(plan["carried"], 2);
    }

    #[test]
    fn daily_dates_export_skips_other_files_and_keeps_the_order() {
        let request = serde_json::json!({
            "settings": {},
            "paths": [
                "Daily/2026-12-09.md",
                "Daily/notes.md",
                "Daily/2026-12-07.md",
                "Other/2026-12-08.md"
            ]
        });
        let (code, output) = daily_dates(request.to_string().as_bytes());
        assert_eq!(code, status::OK);
        let notes = json(&(code, output));
        assert_eq!(
            notes["notes"],
            serde_json::json!([
                {"date": "2026-12-09", "path": "Daily/2026-12-09.md"},
                {"date": "2026-12-07", "path": "Daily/2026-12-07.md"}
            ])
        );
    }
}

#[cfg(test)]
mod property_edit_tests {
    use super::*;

    const TYPES: &str = r#"{
  "version": 1,
  "types": [
    {
      "name": "Person",
      "folder": "People",
      "template": "Templates/Person.md",
      "properties": [{ "key": "age", "kind": "number" }]
    }
  ]
}"#;

    #[test]
    fn a_property_edit_refuses_a_wrong_declared_kind_with_a_readable_message() {
        let note = "\u{feff}---\r\n# owner\r\ntype: Person\r\nage: 41\r\n---\r\nBody\r\n";
        let wrong = serde_json::json!({"set": {"age": "soon"}, "types": TYPES}).to_string();
        let (code, output) = frontmatter_edit(note.as_bytes(), wrong.as_bytes());
        assert_eq!(code, status::INVALID_REQUEST, "{output}");
        let error: serde_json::Value = serde_json::from_str(&output).unwrap();
        assert_eq!(error["code"], "property_kind_mismatch");
        assert_eq!(error["message"], "Age must be a number.");

        let right = serde_json::json!({"set": {"age": "42"}, "types": TYPES}).to_string();
        let (code, output) = frontmatter_edit(note.as_bytes(), right.as_bytes());
        assert_eq!(code, status::OK, "{output}");
        let plan: serde_json::Value = serde_json::from_str(&output).unwrap();
        let start = plan["start_byte"].as_u64().unwrap() as usize;
        let end = plan["end_byte"].as_u64().unwrap() as usize;
        let mut edited = note.to_owned();
        edited.replace_range(start..end, plan["replacement"].as_str().unwrap());
        assert_eq!(edited, note.replace("age: 41", "age: 42"));
    }

    #[test]
    fn task_filter_and_add_task_follow_the_host_request() {
        assert_eq!(task_filter(b"").0, status::OK);
        assert_eq!(task_filter(b"").1, serde_json::json!("#task").to_string());
        assert_eq!(
            task_filter(br##"{"filter":"#todo"}"##).1,
            serde_json::json!("#todo").to_string()
        );
        assert_eq!(task_filter(b"{oops").0, status::INVALID_REQUEST);

        let source = "A\r\nB";
        let request = br##"{"text":"Call Ada","filter":"#todo"}"##;
        let (code, output) = add_task(source.as_bytes(), request);
        assert_eq!(code, status::OK, "{output}");
        let plan: serde_json::Value = serde_json::from_str(&output).unwrap();
        assert_eq!(plan["start_byte"], serde_json::json!(4));
        let mut edited = source.to_owned();
        let start = plan["start_byte"].as_u64().unwrap() as usize;
        let end = plan["end_byte"].as_u64().unwrap() as usize;
        edited.replace_range(start..end, plan["replacement"].as_str().unwrap());
        assert_eq!(edited, "A\r\nB\r\n- [ ] Call Ada #todo\r\n");
        assert_eq!(
            add_task(source.as_bytes(), br##"{"text":" ","filter":"#task"}"##).0,
            status::INVALID_REQUEST
        );
    }
}

#[cfg(test)]
mod table_edit_tests {
    use super::*;

    #[test]
    fn table_edit_plans_and_refuses_bad_requests() {
        let source = "| A | B |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n";
        let request = format!(
            r#"{{"start":0,"end":{},"op":"move_row","from":1,"to":2}}"#,
            source.len()
        );
        let (code, output) = table_edit(source.as_bytes(), request.as_bytes());
        assert_eq!(code, status::OK, "{output}");
        let plan: serde_json::Value = serde_json::from_str(&output).unwrap();
        let start = plan["start_byte"].as_u64().unwrap() as usize;
        let end = plan["end_byte"].as_u64().unwrap() as usize;
        let mut edited = source.to_owned();
        edited.replace_range(start..end, plan["replacement"].as_str().unwrap());
        assert_eq!(edited, "| A | B |\n|---|---|\n| 3 | 4 |\n| 1 | 2 |\n");

        // An unknown operation is an invalid request; a known edit on a
        // non-table carries the core's words.
        let bad = format!(r#"{{"start":0,"end":{},"op":"warp"}}"#, source.len());
        assert_eq!(
            table_edit(source.as_bytes(), bad.as_bytes()).0,
            status::INVALID_REQUEST
        );
        let (code, output) = table_edit(
            b"just text\n",
            br#"{"start":0,"end":10,"op":"delete_row","row":1}"#,
        );
        assert_eq!(code, status::OK);
        assert_eq!(output, r#"{"error":"This is not a table any more."}"#);
    }
}

/// Renders a template note from a type's fields with the shared object
/// engine. The request is `{"type_name", "properties": [["key", "kind"]]}`;
/// the result is the note text as JSON.
pub fn template_from_fields(request: &[u8]) -> (i32, String) {
    #[derive(serde::Deserialize)]
    struct Request {
        type_name: String,
        properties: Vec<(String, String)>,
    }
    let Ok(request) = serde_json::from_slice::<Request>(request) else {
        return (
            status::INVALID_REQUEST,
            serde_json::json!({ "error": "invalid request" }).to_string(),
        );
    };
    let mut properties = Vec::with_capacity(request.properties.len());
    for (key, kind) in &request.properties {
        let kind = match kind.as_str() {
            "text" => pkm_objects::PropertyKind::Text,
            "number" => pkm_objects::PropertyKind::Number,
            "date" => pkm_objects::PropertyKind::Date,
            "checkbox" => pkm_objects::PropertyKind::Checkbox,
            "list" => pkm_objects::PropertyKind::List,
            "link" => pkm_objects::PropertyKind::Link,
            _ => {
                return (
                    status::INVALID_REQUEST,
                    serde_json::json!({ "error": format!("unknown property kind: {kind}") })
                        .to_string(),
                );
            }
        };
        properties.push((key.clone(), kind));
    }
    let text = pkm_objects::template_from_fields(&request.type_name, &properties);
    (status::OK, serde_json::json!(text).to_string())
}

/// Renders a template note from a type's fields; the input is the JSON request.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_template_from_fields(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = template_from_fields(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}
