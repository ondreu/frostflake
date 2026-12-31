//! A lazily loaded WebAssembly boundary for the vault workflows that are
//! not needed to open, read, edit, search, or sync a note: Bases
//! evaluation, the daily-note and Inbox planners, object types and
//! creation, convention detection, the seed plan, the tag tree,
//! tag pointers, and the rename planner, the note graph and similar pairs,
//! conflict-copy listing and version comparison, and table formula
//! recalculation.
//!
//! The main browser module (`pkm_web`) is size-capped, so this code lives
//! here: `apps/web` fetches `pkm_workflows.wasm` only on first use of one
//! of these features. Every entry point calls the shared core crates the
//! desktop host uses, so the hosts keep byte-identical behaviour. The ABI
//! is the plain linear-memory shape of `pkm-web` with no imports.
//!
//! Status codes match `pkm_web::status`: 0 ok, 3 invalid UTF-8,
//! 5 invalid request, 9 daily error, 10 object error.

pub mod kept;

use std::cell::RefCell;

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

/// Reads a request as text: serde_json makes every reader twice, for bytes and
/// for text, and the crates below read text.
pub(crate) fn from_request<'a, T: serde::Deserialize<'a>>(
    request: &'a [u8],
) -> Result<T, serde_json::Error> {
    let text = std::str::from_utf8(request).map_err(serde::de::Error::custom)?;
    serde_json::from_str(text)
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

/// Status codes matched to `pkm_web::status` (only the ones used here).
pub mod status {
    pub const OK: i32 = 0;
    pub const INVALID_UTF8: i32 = 3;
    pub const INVALID_REQUEST: i32 = 5;
    pub const DAILY_ERROR: i32 = 9;
    pub const OBJECT_ERROR: i32 = 10;
}

fn invalid_request(error: serde_json::Error) -> (i32, String) {
    (
        status::INVALID_REQUEST,
        serde_json::json!({"code": "invalid_request", "message": error.to_string()}).to_string(),
    )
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

/// The notes that link to or embed one vault file of any kind, from a JSON
/// request (`pkm_retrieval::file_backlinks::FileBacklinksRequest`); errors
/// are `{"message"}`.
pub fn file_backlinks(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (status::INVALID_UTF8, String::new());
    };
    match pkm_retrieval::file_backlinks::file_backlinks_json(request) {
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

/// The conflict copies among `paths` (a JSON list), each with its note
/// and whether that note is among them; the same rule as native devices
/// ([`pkm_core::paths::conflict_note`]). Hidden paths are skipped.
pub fn conflicts(request: &[u8]) -> (i32, String) {
    let Ok(paths) = from_request::<Vec<String>>(request) else {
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
    let Ok(header) = from_request::<Header>(header) else {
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
    /// Where this runs, for `{{platform}}` and `{{device}}`.
    #[serde(default)]
    place: pkm_template::Place,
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

/// The vault's own rules ([`pkm_rules::call`]): `rules` is the text of the
/// rules file (for `task_filter`, of the task settings) or null, `request`
/// one question. Refusals are `{"code", "message"}`.
pub fn rules(request: &[u8]) -> (i32, String) {
    let mut request: serde_json::Value = match from_request(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    let asked = request.get_mut("request").map(serde_json::Value::take);
    let rules = request.get("rules").and_then(serde_json::Value::as_str);
    match pkm_rules::call(rules, asked.unwrap_or_default()) {
        Ok(value) => (status::OK, value.to_string()),
        Err(error) => (
            status::INVALID_REQUEST,
            serde_json::json!({"code": error.code, "message": error.message}).to_string(),
        ),
    }
}

/// The vault path of the daily note for a date ([`pkm_daily::daily_path`]);
/// result `{"path"}` or `{"code", "message"}`.
pub fn daily_path(request: &[u8]) -> (i32, String) {
    let request = match from_request::<DailyPathRequest>(request) {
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
    let request = match from_request::<DailyPlanRequest>(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    pkm_template::set_place(request.place);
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
    let request = match from_request::<DailyDatesRequest>(request) {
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
    /// Where this runs, for `{{platform}}` and `{{device}}`.
    #[serde(default)]
    place: pkm_template::Place,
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

impl From<ObjectNow> for pkm_template::LocalTime {
    fn from(now: ObjectNow) -> Self {
        Self {
            year: now.year,
            month: now.month,
            day: now.day,
            hour: now.hour,
            minute: now.minute,
        }
    }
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
    let request = match from_request::<ObjectTypesRequest>(request) {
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
    let request = match from_request::<ObjectCreateRequest>(request) {
        Ok(request) => request,
        Err(error) => return invalid_request(error),
    };
    pkm_template::set_place(request.place);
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
    let now = request.now.into();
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
                "cursor_from_end": plan.cursor_from_end,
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

/// Detects a vault's conventions from files the browser host read itself.
/// The module never touches storage: the host passes bounded note prefixes and
/// the small `.obsidian` configs through the same store API sync settings use.
pub fn detect_conventions(request: &[u8]) -> (i32, String) {
    let input = match from_request::<pkm_core::conventions::DetectionFiles>(request) {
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

/// The object-seed files a new vault starts with, as JSON
/// `[{"path", "bytes"}]` with the bytes as UTF-8 text: the
/// Shared pure notebook operations for the browser vault host.
pub fn notebook(request: &[u8]) -> (i32, String) {
    use pkm_objects::{
        dates,
        notebook::{NotebookKind, file_object, file_wrapper, object_capture, object_daily},
        schema::{
            ByteSplice, SchemaChange, TypeChangeMode, plan_base_schema_edit, plan_link_retarget,
            plan_schema_edit, plan_template_schema_edit, plan_template_schema_edit_as,
            plan_type_frontmatter, property_kind_registry_word, set_property_type_text,
        },
    };
    use serde::Deserialize;
    use serde_json::{Value, json};

    /// What a type says a property is: a kind of its own, or what it is in the
    /// rest of the vault.
    #[derive(Deserialize)]
    struct Own {
        kind: Option<pkm_objects::PropertyKind>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "snake_case")]
    enum Request {
        Kind {
            marker: Option<String>,
        },
        Placement {
            kind: NotebookKind,
            path: String,
            plural: Option<String>,
        },
        Schema {
            source: String,
            change: SchemaChange,
            #[serde(default)]
            template: bool,
            #[serde(default)]
            own: Option<Own>,
        },
        Overview {
            source: String,
            type_name: String,
            change: SchemaChange,
        },
        Retarget {
            source: String,
            from: String,
            to: String,
        },
        FurtherTemplates {
            notes: Vec<(String, String)>,
            name: String,
        },
        NewTemplate {
            source: String,
            name: String,
        },
        Type {
            source: String,
            destination: Box<pkm_objects::ObjectType>,
            mode: TypeChangeMode,
        },
        Registry {
            source: Option<String>,
            key: String,
            kind: pkm_objects::PropertyKind,
            word: Option<String>,
        },
        Wrapper {
            path: String,
            /// The types, the File type's template and the time, when they could be read.
            #[serde(default)]
            types: Option<String>,
            #[serde(default)]
            template: Option<String>,
            #[serde(default)]
            now: Option<ObjectNow>,
        },
        Daily {
            source: String,
        },
        Capture {
            source: String,
        },
        /// The patches of an edit with the object's `updated` among them, for
        /// the first save of an editing session; `null` when it has none.
        Stamp {
            path: String,
            source: String,
            patches: Vec<ByteSplice>,
            /// The time this session wrote before, when it did.
            stamped: Option<String>,
            #[serde(flatten)]
            dates: Dates,
        },
        /// A change to many objects, planned on the whole notebook.
        Bulk {
            vault: Box<pkm_retrieval::bulk::BulkVault>,
            change: Box<pkm_retrieval::bulk::BulkChange>,
        },
        /// A note being made, with the dates its type keeps.
        Fill {
            source: String,
            #[serde(flatten)]
            dates: Dates,
        },
    }

    #[derive(Deserialize)]
    struct Dates {
        /// The notes directly in the templates folder.
        templates: Vec<(String, String)>,
        /// The text of the vault-wide property registry.
        registry: Option<String>,
        now: String,
        /// The texts that say which notes are daily notes, where the host
        /// read them for a path that may be one.
        #[serde(default)]
        rules: Option<String>,
        #[serde(default)]
        daily_notes: Option<String>,
        #[serde(default)]
        periodic_notes: Option<String>,
    }

    impl Dates {
        fn day_of(&self, path: &str, source: &str) -> Option<String> {
            // Unreadable rules are none, as on the native host.
            let rules = pkm_rules::VaultRules::parse(self.rules.as_deref()).ok();
            pkm_rules::DailyPlace {
                rule: rules.as_ref().and_then(|rules| rules.daily.as_ref()),
                daily_notes: self.daily_notes.as_deref(),
                periodic_notes: self.periodic_notes.as_deref(),
            }
            .day(path, source)
        }

        fn kind_of(&self, source: &str) -> Option<pkm_objects::ObjectType> {
            let name = dates::type_of(source)?;
            let registry: Value = self
                .registry
                .as_deref()
                .and_then(|text| serde_json::from_str(text).ok())
                .unwrap_or_default();
            self.templates.iter().find_map(|(path, template)| {
                dates::dated_type(path, template, &name, |key| {
                    registry.get(key)?.as_str().map(str::to_owned)
                })
            })
        }
    }

    fn stamp(
        path: &str,
        source: &str,
        mut patches: Vec<ByteSplice>,
        stamped: Option<String>,
        request: &Dates,
    ) -> Option<Value> {
        patches.sort_by_key(|patch| (patch.start_byte, patch.end_byte));
        let fits = patches
            .iter()
            .all(|patch| source.get(patch.start_byte..patch.end_byte).is_some())
            && patches
                .windows(2)
                .all(|pair| pair[0].end_byte <= pair[1].start_byte);
        let template = request.templates.iter().any(|(known, _)| known == path);
        if !fits
            || (template && dates::is_template(source))
            || stamped.is_some_and(|time| dates::still_stamped(source, &time))
        {
            return None;
        }
        let after = dates::apply(source, &patches);
        let kind = request.kind_of(&after);
        let day = request.day_of(path, &after);
        let splice =
            pkm_rules::plan_saved(source, &after, kind.as_ref(), day.as_deref(), &request.now)?;
        let saved = dates::apply(&after, std::slice::from_ref(&splice));
        let by = splice.replacement.len() as i64 - (splice.end_byte - splice.start_byte) as i64;
        Some(json!({
            "at": splice.end_byte,
            "by": by,
            // Whether the save says the time, or only the day of a daily note.
            "timed": dates::updated_of(&saved).as_ref() == Some(&request.now),
            "patches": dates::with_splice(source, &patches, splice),
        }))
    }

    fn result(request: Request) -> Result<Value, &'static str> {
        Ok(match request {
            Request::Kind { marker } => json!(
                NotebookKind::from_marker(marker.as_deref().map(str::as_bytes))
                    .map_err(|_| "invalid_notebook")?
            ),
            Request::Placement { kind, path, plural } => {
                json!(kind.file_path(&path, plural.as_deref()))
            }
            Request::Schema {
                source,
                change,
                template,
                own,
            } => json!(if let Some(own) = own.filter(|_| template) {
                plan_template_schema_edit_as(&source, &change, own.kind)?
            } else if template {
                plan_template_schema_edit(&source, &change)?
            } else {
                plan_schema_edit(&source, &change)?
            }),
            Request::Overview {
                source,
                type_name,
                change,
            } => json!(plan_base_schema_edit(&source, &type_name, &change)),
            Request::Retarget { source, from, to } => {
                json!(plan_link_retarget(&source, &from, &to)?)
            }
            Request::FurtherTemplates { notes, name } => {
                let notes = notes.iter().map(|(path, source)| (&**path, &**source));
                let (templates, default) = pkm_objects::further_templates(notes, &name);
                json!({ "templates": templates, "default": default })
            }
            Request::NewTemplate { source, name } => json!({
                "file": pkm_objects::template_file_name(&name).ok_or("empty_title")?,
                "source": pkm_objects::extra_template(&source)?,
            }),
            Request::Type {
                source,
                destination,
                mode,
            } => json!(plan_type_frontmatter(&source, &destination, &mode)?),
            Request::Registry {
                source,
                key,
                kind,
                word,
            } => json!(set_property_type_text(
                source.as_deref(),
                &key,
                Some(
                    word.as_deref()
                        .unwrap_or_else(|| property_kind_registry_word(kind))
                )
            )),
            Request::Wrapper {
                path,
                types,
                template,
                now,
            } => {
                let types = types.and_then(|text| pkm_objects::TypeSet::parse(&text).ok());
                let kind = types.as_ref().and_then(|types| types.get("File"));
                let made = match (kind, &template, now) {
                    (Some(kind), Some(source), Some(now)) => file_object(
                        &path,
                        pkm_objects::ObjectTemplate { kind, source },
                        now.into(),
                    ),
                    _ => file_wrapper(&path),
                };
                json!(made.ok_or("invalid_attachment_name")?)
            }
            Request::Daily { source } => json!(object_daily(&source)),
            Request::Capture { source } => json!(object_capture(&source)),
            Request::Stamp {
                path,
                source,
                patches,
                stamped,
                dates,
            } => json!(stamp(&path, &source, patches, stamped, &dates)),
            Request::Bulk { vault, change } => match pkm_retrieval::bulk::plan(&vault, &change) {
                Ok(plan) => json!({ "plan": plan }),
                Err(refused) => json!({ "refused": refused }),
            },
            Request::Fill { source, dates } => json!(match dates.kind_of(&source) {
                Some(kind) => dates::fill_new(&source, &kind, &dates.now),
                None => source,
            }),
        })
    }

    let response = pkm_core::request::by_op(request)
        .map_err(|_| "invalid_request")
        .and_then(result);
    match response {
        Ok(value) => (status::OK, value.to_string()),
        Err(code) => (status::INVALID_REQUEST, json!({ "code": code }).to_string()),
    }
}

/// # Safety
/// `ptr` and `len` identify readable bytes from a live WASM allocation.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_notebook(ptr: *const u8, len: usize) -> i32 {
    let (status, json) = notebook(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    status
}

/// `pkm_objects::seed::seed_plan` part of the plan `Vault::seed` writes on
/// native hosts, for the injected `today` (`YYYY-MM-DD`). The Hearth
/// starter files are planned by the lazily loaded Hearth module
/// (`pkm-hearth-web`) and appended by the web host. The web host writes
/// each file through its store and nothing else; a non-empty store is
/// refused by the host before it writes (the native check lives in
/// `Vault::seed`).
pub fn seed_plan(request: &[u8]) -> (i32, String) {
    let request: serde_json::Value = match from_request(request) {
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
    let plan = if request.get("objects").and_then(serde_json::Value::as_bool) == Some(true) {
        pkm_objects::seed::object_seed_plan(
            today,
            request
                .get("guide")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false),
        )
    } else {
        pkm_objects::seed::seed_plan(today)
    };
    let files: Vec<serde_json::Value> = plan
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

/// # Safety
/// `ptr` and `len` must come from one earlier `pkm_alloc` call in this module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_free(ptr: *mut u8, len: usize) {
    // SAFETY: the allocation was made by `pkm_alloc` with this capacity.
    drop(unsafe { Vec::from_raw_parts(ptr, 0, len.max(1)) });
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_ptr() -> *const u8 {
    RESULT.with(|result| result.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_len() -> usize {
    RESULT.with(|result| result.borrow().len())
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

/// The input is the JSON request of [`kept::update`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_base_update(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = kept::update(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The input is the JSON request of [`kept::ask`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_base_ask(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = kept::ask(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The input is the JSON request of [`kept::page`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_base_page(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = kept::page(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The input is the JSON request of [`kept::automatic_source`].
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_base_source(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = kept::automatic_source(unsafe { input(ptr, len) });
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

/// Backlinks to one vault file; the input is the JSON request of [`file_backlinks`].
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_file_backlinks(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = file_backlinks(unsafe { input(ptr, len) });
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

/// [`rules`] over the WebAssembly ABI.
///
/// # Safety
/// `ptr` must point to `len` readable bytes, or `len` must be zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_rules_call(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = rules(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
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
        assert_eq!(value["types"][0]["base"], "People/Person.base");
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
        let native = pkm_objects::seed::seed_plan("2026-12-11");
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
        assert_eq!(value["base"]["path"], "People/Person.base");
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
mod daily_tests {
    use super::*;

    fn json(output: &(i32, String)) -> serde_json::Value {
        serde_json::from_str(&output.1).unwrap()
    }

    #[test]
    fn rules_export_answers_and_reports_codes() {
        let (code, output) = rules(br#"{"rules":null,"request":{"op":"read"}}"#);
        assert_eq!((code, output.as_str()), (status::OK, r#"{"version":1}"#));
        let (code, output) = rules(br#"{"rules":"{oops","request":{"op":"read"}}"#);
        assert_eq!(code, status::INVALID_REQUEST);
        assert!(output.contains("invalid_rules"));
        assert_eq!(rules(b"not json").0, status::INVALID_REQUEST);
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
            "---\ndate: 2026-12-09\n---\n# 2026-12-09\n\n08:15\n\n## Carried over\n\n- [ ] Pump check\n- [/] Working\n"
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
