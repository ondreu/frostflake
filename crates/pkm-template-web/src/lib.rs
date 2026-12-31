//! A lazily loaded WebAssembly boundary for template planning. The main
//! browser module (`pkm_web`) is at its size cap, so the typed-create
//! planners (`pkm_new_note`, `pkm_plan_note`) and the insert planner
//! (`pkm_plan_template_insert`) live here: `apps/web` fetches
//! `pkm_template.wasm` on first create or template use. Planning calls the
//! shared `pkm_daily`/`pkm_profile` cores the desktop host and MCP use,
//! byte for byte. The ABI is the plain linear-memory shape of `pkm-web`
//! with no imports.

use std::cell::RefCell;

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

/// Status codes matched to `pkm_web::status` (only the ones used here).
pub mod status {
    pub const OK: i32 = 0;
    pub const INVALID_REQUEST: i32 = 5;
    pub const NOTE_ERROR: i32 = 13;
    /// The profile refused (result: `{"code", "message"}`).
    pub const PROFILE_ERROR: i32 = 6;
}

/// Plans inserting a rendered template into a note. Request:
/// `{target, template, title, kind, date, time, at_byte, replace_len?}`.
/// Success: `{patches, cursor_byte}`; errors carry `invalid_range`,
/// `invalid_frontmatter`, `invalid_template`, `invalid_date`.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateInsertRequest {
    pub target: String,
    pub template: String,
    pub title: String,
    #[serde(default)]
    pub kind: String,
    pub date: String,
    pub time: String,
    pub at_byte: usize,
    #[serde(default)]
    pub replace_len: usize,
    /// Where this runs, for `{{platform}}` and `{{device}}`.
    #[serde(default)]
    pub place: pkm_template::Place,
}

pub fn plan_template_insert(request: &[u8]) -> (i32, String) {
    let request: TemplateInsertRequest = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(error) => {
            return (
                status::INVALID_REQUEST,
                serde_json::json!({"code": "invalid_request", "message": error.to_string()})
                    .to_string(),
            );
        }
    };
    pkm_template::set_place(request.place.clone());
    let rendered = match pkm_daily::render_note(
        &request.template,
        &request.title,
        &request.kind,
        &request.time,
        &request.date,
    ) {
        Ok(rendered) => rendered,
        Err(error) => {
            return (
                status::NOTE_ERROR,
                serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
            );
        }
    };
    match pkm_daily::plan_insert_template(
        &request.target,
        &rendered,
        request.at_byte,
        request.replace_len,
    ) {
        Ok(plan) => (
            status::OK,
            serde_json::json!({
                "patches": plan.patches.iter().map(|patch| serde_json::json!({
                    "start_byte": patch.start_byte,
                    "end_byte": patch.end_byte,
                    "replacement": patch.replacement,
                })).collect::<Vec<_>>(),
                "cursor_byte": plan.cursor_byte,
            })
            .to_string(),
        ),
        Err(error) => (
            status::NOTE_ERROR,
            serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
        ),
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
    /// Where this runs, for `{{platform}}` and `{{device}}`.
    #[serde(default)]
    pub place: pkm_template::Place,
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
    pkm_template::set_place(request.place.clone());
    let profile = request.profile.unwrap_or_else(pkm_profile::Profile::plain);
    let made = pkm_profile::Additions::from_json(&request.metadata, request.body.as_deref())
        .and_then(|additions| {
            // The app creates typed notes by their own templates, not by a
            // profile's, so this small module goes without the syntax tree.
            profile.new_note_with(
                &request.note_type,
                &request.title,
                request.now,
                &additions,
                |_| false,
            )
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
/// with the shared note-template variables (every built-in, `{{date:FORMAT}}`,
/// `{{cursor}}`), the caller's body appended after it, at `folder/title.md`.
/// The host passes the template text it read and its local time, exactly as
/// the daily-note plan does; planning stays in the core, identical to the
/// native `Vault::plan_template_note` apart from where the template came
/// from. Success returns `{path, source, cursor_byte?}`.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateNoteRequest {
    pub title: String,
    pub folder: Option<String>,
    #[serde(default)]
    pub body: String,
    pub template: String,
    pub now: pkm_profile::LocalTime,
    /// The `{{type}}` value (empty for a plain new note).
    #[serde(default)]
    pub kind: String,
    /// Where this runs, for `{{platform}}` and `{{device}}`.
    #[serde(default)]
    pub place: pkm_template::Place,
}

/// What `pkm_plan_note` returns: `{path, source, cursor_byte?}`, or a
/// status and an error as JSON (`invalid_title`, `unsafe_path`,
/// `invalid_template`).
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
    pkm_template::set_place(request.place.clone());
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
            // "" is the root, as in the native vault.
            if !folder.is_empty()
                && (folder
                    .split('/')
                    .any(|seg| seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.'))
                    || pkm_core::portable::check_relative_path(folder).is_err())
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
    let rendered =
        match pkm_daily::render_note(&request.template, &title, &request.kind, &time, &date) {
            Ok(rendered) => rendered,
            Err(error) => {
                return (
                    status::NOTE_ERROR,
                    serde_json::json!({"code": error.code(), "message": error.to_string()})
                        .to_string(),
                );
            }
        };
    let mut source = rendered.text;
    let cursor_byte = rendered.cursor_byte;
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
    let mut result = serde_json::json!({"path": path, "source": source});
    if let Some(byte) = cursor_byte {
        result["cursor_byte"] = serde_json::json!(byte);
    }
    (status::OK, result.to_string())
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
            "preset": profile.layout_name(),
            "navigation": profile.navigation(),
            "variables": pkm_profile::VARIABLES,
            "types": profile.object_types(),
        })
        .to_string(),
    )
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

/// # Safety
/// `ptr` and `len` must come from one earlier `pkm_alloc` call in this module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_free(ptr: *mut u8, len: usize) {
    // SAFETY: the allocation was made by `pkm_alloc` with this capacity.
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_ptr() -> *const u8 {
    RESULT.with(|result| result.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_len() -> usize {
    RESULT.with(|result| result.borrow().len())
}

/// Plans inserting a template into a note (see [`plan_template_insert`]).
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_template_insert(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = plan_template_insert(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Renders one vault template into a plain note (see [`plan_note`]).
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

/// Makes a typed note from a JSON request (see [`NewNoteRequest`]).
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

/// The profile's object types as JSON; the input is the profile as JSON or `null`.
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insert_plan_merges_frontmatter_like_the_native_planner() {
        let request = serde_json::json!({
            "target": "---\ntags: [work]\n---\n\n# Ada\n",
            "template": "---\ntags: [person]\ncompany: Acme\n---\n\nBody.\n",
            "title": "Ada",
            "kind": "",
            "date": "2026-12-09",
            "time": "09:05",
            "at_byte": 23,
            "replace_len": 0
        });
        let (code, output) = plan_template_insert(request.to_string().as_bytes());
        assert_eq!(code, status::OK, "{output}");
        let plan: serde_json::Value = serde_json::from_str(&output).unwrap();
        let patches = plan["patches"].as_array().unwrap();
        assert_eq!(patches.len(), 2, "{plan}");
        assert_eq!(patches[0]["replacement"], "company: Acme\n");
        assert_eq!(patches[1]["replacement"], "\nBody.\n");
    }

    #[test]
    fn a_note_from_a_template_can_go_in_the_main_notebook() {
        let plan = |folder: serde_json::Value| {
            let (code, output) = plan_note(
                serde_json::json!({
                    "title": "Ada", "folder": folder, "body": "", "template": "# {{title}}\n",
                    "now": {"year": 2026, "month": 12, "day": 22, "hour": 9, "minute": 5, "second": 0}
                })
                .to_string()
                .as_bytes(),
            );
            let output: serde_json::Value = serde_json::from_str(&output).unwrap();
            (code, output)
        };
        for root in [
            serde_json::json!(""),
            serde_json::json!("/"),
            serde_json::Value::Null,
        ] {
            let (code, output) = plan(root.clone());
            assert_eq!(code, status::OK, "{root}: {output}");
            assert_eq!(output["path"], "Ada.md", "{root}");
        }
        assert_eq!(plan("People".into()).1["path"], "People/Ada.md");
        for bad in ["..", "People/../..", ".obsidian", "a//b"] {
            assert_eq!(plan(bad.into()).1["code"], "unsafe_path", "{bad}");
        }
    }
}
