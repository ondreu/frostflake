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
use pkm_retrieval::find::{FindFile, FindIndex, FindRequest};
use pkm_retrieval::search::SearchError;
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

// Typed creates (`pkm_new_note`) and note-template planning
// (`pkm_plan_note`) live in the lazily loaded `pkm_template` module
// (`crates/pkm-template-web`): the shared Knap renderer stays out of this
// size-capped module. The host loads it on first create or template use
// (see `loadTemplate` in `apps/web/src/core.ts`).

// Inserting a template is planned in the lazily loaded `pkm_template`
// module (`crates/pkm-template-web`): the shared `pkm_daily` planner, kept
// out of this size-capped module. The host loads it on first insert.

// Bases, daily notes, object types, conventions, the seed plan, tags,
// the graph, similar pairs, conflicts, and table recalculation are planned
// in the lazily loaded `pkm_workflows` module (`crates/pkm-workflows-web`):
// the shared cores, kept out of this size-capped module. The host loads it
// on first use (see `loadWorkflows` in `apps/web/src/core.ts`).

// Profile presets and the note-type list live in the lazy `pkm_template`
// module with the typed-create planners; they keep `pkm_profile` and its
// renderer out of this size-capped module.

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
                    text_size: None,
                    color: None,
                    label: None,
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

/// Reads or changes a drawing's elements in the agents' compact form
/// ([`pkm_excalidraw::host::elements_json`]).
pub fn drawing_elements(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (status::INVALID_UTF8, String::new());
    };
    (status::OK, pkm_excalidraw::host::elements_json(request))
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
/// and the move itself. Without `from` a new file is made at `to`: then
/// `files` are all others that are neither a note nor a canvas, and the text
/// of the canvases counts too.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanMoveLinks {
    notes: Vec<NoteSource>,
    #[serde(default)]
    files: Vec<String>,
    #[serde(default)]
    canvases: Vec<NoteSource>,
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

fn borrowed(files: &[NoteSource]) -> Vec<(&str, &str)> {
    files
        .iter()
        .map(|file| (file.path.as_str(), file.source.as_str()))
        .collect()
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
            let plan = if request.from.is_empty() {
                pkm_retrieval::link_update::plan_new_file_links(
                    &borrowed(&request.notes),
                    &borrowed(&request.canvases),
                    &request.files,
                    &request.to,
                )
            } else {
                let notes: Vec<(String, String)> = request
                    .notes
                    .into_iter()
                    .map(|note| (note.path, note.source))
                    .collect();
                pkm_retrieval::link_update::plan_link_updates(
                    &notes,
                    &request.files,
                    &request.from,
                    &request.to,
                )
            };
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

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct PlanFolderLinks {
    notes: Vec<NoteSource>,
    #[serde(default)]
    canvases: Vec<NoteSource>,
    paths: Vec<String>,
    from: String,
    to: String,
}

pub fn plan_folder_links(request: &[u8]) -> (i32, String) {
    let Ok(request) = serde_json::from_slice::<PlanFolderLinks>(request) else {
        return (
            status::INVALID_REQUEST,
            r#"{"code":"invalid_request"}"#.into(),
        );
    };
    let texts = |files: Vec<NoteSource>| {
        files
            .into_iter()
            .map(|file| (file.path, file.source))
            .collect::<Vec<_>>()
    };
    let plan = pkm_retrieval::link_update::plan_folder_links(
        &texts(request.notes),
        &texts(request.canvases),
        &request.paths,
        &request.from,
        &request.to,
    );
    (
        status::OK,
        serde_json::to_string(&plan).expect("a link plan serializes"),
    )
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

/// One file for the search index: a note with its saved text, or another file
/// (`source` null), which is found by its name.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct IndexFile {
    path: String,
    source: Option<String>,
    modified: Option<i64>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct IndexUpdate {
    #[serde(default)]
    gone: Vec<String>,
    #[serde(default)]
    files: Vec<IndexFile>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct MeaningRequest {
    request: FindRequest,
    alone: bool,
    /// Path, first and last byte of a passage, and its similarity.
    scored: Vec<(String, usize, usize, f32)>,
}

thread_local! {
    /// The search index of this module instance; the search worker holds the
    /// only instance that uses it.
    static INDEX: RefCell<FindIndex> = RefCell::new(FindIndex::new());
}

fn invalid_request(error: serde_json::Error) -> (i32, String) {
    (
        status::INVALID_REQUEST,
        serde_json::json!({"code": "invalid_request", "message": error.to_string()}).to_string(),
    )
}

/// A search answer as JSON, or the refusal's code.
fn found<T: serde::Serialize>(result: Result<T, SearchError>) -> (i32, String) {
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

/// Takes `{"gone": [path], "files": [{"path","source","modified"}]}` into the
/// index. A request that does not parse changes nothing. Result:
/// `{"indexed": n}`, the number of files now indexed.
pub fn find_update(request: &[u8]) -> (i32, String) {
    let update: IndexUpdate = match serde_json::from_slice(request) {
        Ok(update) => update,
        Err(error) => return invalid_request(error),
    };
    INDEX.with(|index| {
        let mut index = index.borrow_mut();
        for path in &update.gone {
            index.remove(path);
        }
        for file in &update.files {
            index.upsert(FindFile {
                path: &file.path,
                source: file.source.as_deref(),
                modified: file.modified,
            });
        }
        (
            status::OK,
            serde_json::json!({ "indexed": index.len() }).to_string(),
        )
    })
}

/// One page of notes for a [`FindRequest`]; the same answer as
/// `pkm_vault_fs::Vault::find_notes` gives over the same files.
pub fn find(request: &[u8]) -> (i32, String) {
    match serde_json::from_slice::<FindRequest>(request) {
        Ok(request) => INDEX.with(|index| found(index.borrow().find(&request, |_| true))),
        Err(error) => invalid_request(error),
    }
}

/// The types, tags and folders there are to filter by.
pub fn find_choices() -> (i32, String) {
    INDEX.with(|index| found(Ok(index.borrow().choices(|_| true))))
}

/// The passages of the note at a path, for the host's model:
/// `[{"key","start","end","chunk"}]`, without those too short to compare.
pub fn find_passages(path: &[u8]) -> (i32, String) {
    let Ok(path) = std::str::from_utf8(path) else {
        return (status::INVALID_UTF8, "[]".into());
    };
    let passages: Vec<serde_json::Value> = INDEX.with(|index| {
        index
            .borrow()
            .passages(path)
            .into_iter()
            .filter(|passage| !passage.brief)
            .map(|passage| {
                let key = Note::from_source(passage.chunk.clone())
                    .revision()
                    .to_string();
                serde_json::json!({
                    "key": key,
                    "start": passage.range.start,
                    "end": passage.range.end,
                    "chunk": passage.chunk,
                })
            })
            .collect()
    });
    (status::OK, serde_json::Value::from(passages).to_string())
}

#[derive(serde::Deserialize)]
struct SimilarRequest {
    path: String,
    limit: usize,
}

/// The notes in the index most like one of them: `{"path","limit"}`.
pub fn find_similar(request: &[u8]) -> (i32, String) {
    match serde_json::from_slice::<SimilarRequest>(request) {
        Ok(asked) => INDEX.with(|index| {
            found(Ok(index.borrow().similar_to(
                &asked.path,
                asked.limit,
                |_| true,
            )))
        }),
        Err(error) => invalid_request(error),
    }
}

/// What a model is asked for a query: its words without filters.
pub fn find_words(query: &[u8]) -> (i32, String) {
    match std::str::from_utf8(query) {
        Ok(query) => INDEX.with(|index| found(Ok(index.borrow().plain_words(query)))),
        Err(_) => (status::INVALID_UTF8, String::new()),
    }
}

/// The notes near a query in meaning, from passages the host compared:
/// `{"request","alone","scored": [[path, start, end, similarity]]}`.
pub fn find_meaning(request: &[u8]) -> (i32, String) {
    let asked: MeaningRequest = match serde_json::from_slice(request) {
        Ok(asked) => asked,
        Err(error) => return invalid_request(error),
    };
    INDEX.with(|index| {
        found(
            index.borrow().by_meaning(
                &asked.request,
                asked
                    .scored
                    .iter()
                    .map(|(path, start, end, score)| (path.as_str(), *start..*end, *score)),
                asked.alone,
                |_| true,
            ),
        )
    })
}

/// Stores a function's JSON result for the host and returns its status.
fn reply((code, json): (i32, String)) -> i32 {
    set_result(json.into_bytes());
    code
}

/// See [`find_update`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_find_update(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(find_update(unsafe { input(ptr, len) }))
}

/// See [`find`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_find(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(find(unsafe { input(ptr, len) }))
}

/// See [`find_choices`].
#[unsafe(no_mangle)]
pub extern "C" fn pkm_find_choices() -> i32 {
    reply(find_choices())
}

/// See [`find_passages`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_find_passages(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(find_passages(unsafe { input(ptr, len) }))
}

/// See [`find_similar`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_find_similar(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(find_similar(unsafe { input(ptr, len) }))
}

/// See [`find_words`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_find_words(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(find_words(unsafe { input(ptr, len) }))
}

/// See [`find_meaning`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_find_meaning(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    reply(find_meaning(unsafe { input(ptr, len) }))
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

/// Reads or changes a drawing's elements; the input is the JSON request of
/// [`drawing_elements`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_drawing_elements(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = drawing_elements(unsafe { input(ptr, len) });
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

/// Plans a folder tree's link rewrites from its before and after paths.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_folder_links(ptr: *const u8, len: usize) -> i32 {
    let (code, json) = plan_folder_links(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Validates a UTF-8 folder path with the shared portable naming rules.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_validate_folder_path(ptr: *const u8, len: usize) -> i32 {
    let valid = std::str::from_utf8(unsafe { input(ptr, len) })
        .is_ok_and(pkm_retrieval::link_update::valid_folder_path);
    set_result(valid.to_string().into_bytes());
    status::OK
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
