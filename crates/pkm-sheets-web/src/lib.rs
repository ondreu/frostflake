//! A lazily loaded WebAssembly boundary for object types and Bases:
//! template notes, type definitions and view edits.
//!
//! The main browser module (`pkm_web`) has a tight size cap, so `apps/web`
//! fetches `pkm_sheets.wasm` only when one of these is needed. Tables and
//! their formulas have a module of their own, `pkm-tables-web`. The ABI
//! is the plain linear-memory shape of `pkm-web` with no imports.
//!
//! Status codes match `pkm_web::status`: 0 ok, 3 invalid UTF-8,
//! 5 invalid request.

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

/// Renders a template note from a type's fields; the request is
/// `{"type_name", "properties": [["key", "kind"]]}`, the result a JSON string.
pub fn template_from_fields(request: &[u8]) -> (i32, String) {
    #[derive(serde::Deserialize)]
    struct Request {
        type_name: String,
        properties: Vec<(String, String)>,
    }
    let Ok(request) = serde_json::from_slice::<Request>(request) else {
        return (
            5,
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
                    5,
                    serde_json::json!({ "error": format!("unknown property kind: {kind}") })
                        .to_string(),
                );
            }
        };
        properties.push((key.clone(), kind));
    }
    let text = pkm_objects::template_from_fields(&request.type_name, &properties);
    (0, serde_json::json!(text).to_string())
}

/// Parses template sources into object types: `{templates: [[path, source], ...]}`
/// -> `{types}` or `{error}`.
pub fn object_definitions(request: &[u8]) -> (i32, String) {
    #[derive(serde::Deserialize)]
    struct Request {
        templates: Vec<(String, String)>,
    }
    let Ok(request) = serde_json::from_slice::<Request>(request) else {
        return (
            5,
            serde_json::json!({"error": "invalid request"}).to_string(),
        );
    };
    let mut types = Vec::new();
    for (path, source) in &request.templates {
        let Some(definition) = pkm_objects::definition_of(source) else {
            continue;
        };
        match definition.into_type(path, &[]) {
            Ok(kind) => types.push(kind),
            Err(message) => return (5, serde_json::json!({"error": message}).to_string()),
        }
    }
    let mut json = String::from("{\"version\":1,\"types\":[");
    for (index, kind) in types.iter().enumerate() {
        if index > 0 {
            json.push(',');
        }
        json.push_str(&serde_json::to_string(kind).unwrap_or_default());
    }
    json.push_str("]}");
    match pkm_objects::TypeSet::parse(&json) {
        Ok(set) => (0, serde_json::to_string(&set).unwrap_or_default()),
        Err(error) => (
            5,
            serde_json::json!({"error": error.to_string()}).to_string(),
        ),
    }
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_object_definitions(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = object_definitions(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Host types carry a `template_body` that the strict core type skips. Take
/// it out before parsing and put it back on the parsed type: the planner needs
/// the body, but it is not part of a vault's type definition.
fn host_object_type(value: &mut serde_json::Value) -> Option<pkm_objects::ObjectType> {
    let body = value
        .as_object_mut()?
        .remove("template_body")
        .and_then(|raw| serde_json::from_value::<Option<String>>(raw).ok())
        .flatten();
    let mut kind = serde_json::from_value::<pkm_objects::ObjectType>(value.clone()).ok()?;
    kind.template_body = body;
    Some(kind)
}

/// Syncs a template in step: `{current, before, next}` -> `{text}` or `{error}`.
pub fn sync_template(request: &[u8]) -> (i32, String) {
    #[derive(serde::Deserialize)]
    struct Request {
        current: String,
        before: serde_json::Value,
        next: serde_json::Value,
    }
    let Ok(mut request) = serde_json::from_slice::<Request>(request) else {
        return (
            5,
            serde_json::json!({"error": "invalid request"}).to_string(),
        );
    };
    let (Some(before), Some(next)) = (
        host_object_type(&mut request.before),
        host_object_type(&mut request.next),
    ) else {
        return (
            5,
            serde_json::json!({"error": "invalid request"}).to_string(),
        );
    };
    let text = pkm_objects::sync_template(&request.current, &before, &next);
    (0, serde_json::json!({"text": text}).to_string())
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_sync_template(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = sync_template(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The generated template for a type: `{type}` -> `{text}`.
pub fn generated_template(request: &[u8]) -> (i32, String) {
    let Ok(mut value) = serde_json::from_slice::<serde_json::Value>(request) else {
        return (
            5,
            serde_json::json!({"error": "invalid request"}).to_string(),
        );
    };
    let Some(kind) = host_object_type(&mut value) else {
        return (
            5,
            serde_json::json!({"error": "invalid request"}).to_string(),
        );
    };
    let text = pkm_objects::generated_template(&kind);
    (0, serde_json::json!({"text": text}).to_string())
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_generated_template(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = generated_template(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

#[derive(serde::Deserialize)]
struct Replan {
    current: String,
    before: pkm_objects::ObjectType,
    next: pkm_objects::ObjectType,
}

/// The planned base for a type: `{type}` -> `{text}`. With `{current, before,
/// next}` the base after a change of the type, or null for one edited by hand.
pub fn planned_base(request: &[u8]) -> (i32, String) {
    if let Ok(Replan {
        current,
        before,
        next,
    }) = serde_json::from_slice(request)
    {
        let text = pkm_objects::replan_type_base(&current, &before, &next);
        return (0, serde_json::json!({"text": text}).to_string());
    }
    let Ok(kind) = serde_json::from_slice::<pkm_objects::ObjectType>(request) else {
        return (
            5,
            serde_json::json!({"error": "invalid request"}).to_string(),
        );
    };
    let text = pkm_objects::plan_type_base(&kind);
    (0, serde_json::json!({"text": text}).to_string())
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_planned_base(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = planned_base(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Whether a template source carries a definition: `{source}` -> `{has}`.
pub fn has_definition(request: &[u8]) -> (i32, String) {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(request) else {
        return (
            5,
            serde_json::json!({"error": "invalid request"}).to_string(),
        );
    };
    let source = value
        .get("source")
        .and_then(|value| value.as_str())
        .unwrap_or("");
    (
        0,
        serde_json::json!({"has": pkm_objects::has_definition(source)}).to_string(),
    )
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_has_definition(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = has_definition(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_template_from_fields(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = template_from_fields(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Plans a minimal YAML patch of one view of a `.base` file. The request is
/// `{"source", "edit"}`; the result is `{"patches"}` or `{"error"}`.
/// Materialises one automatic-base view as `.base` source over the given
/// notes, for saving an automatic view's definition as a file.
pub fn automatic_base_source(request: &[u8]) -> (i32, String) {
    #[derive(serde::Deserialize)]
    struct Request {
        view: usize,
        notes: Vec<pkm_retrieval::bases::NoteInput>,
    }
    let Ok(request) = serde_json::from_slice::<Request>(request) else {
        return (
            5,
            serde_json::json!({ "error": "invalid request" }).to_string(),
        );
    };
    match pkm_retrieval::bases::automatic_view_source_for(&request.notes, request.view) {
        Ok(source) => (0, serde_json::json!({ "source": source }).to_string()),
        Err(error) => (5, serde_json::json!({ "error": error }).to_string()),
    }
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_automatic_base_source(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = automatic_base_source(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

pub fn base_view_edit(request: &[u8]) -> (i32, String) {
    #[derive(serde::Deserialize)]
    struct Request {
        source: String,
        edit: pkm_retrieval::bases::ViewEdit,
    }
    let Ok(request) = serde_json::from_slice::<Request>(request) else {
        return (
            5,
            serde_json::json!({ "error": "invalid request" }).to_string(),
        );
    };
    match pkm_retrieval::bases::plan_view_edit(&request.source, &request.edit) {
        Ok(patches) => (0, serde_json::json!({
            "patches": patches.iter().map(|patch| serde_json::json!({
                "start_byte": patch.start, "end_byte": patch.end, "replacement": patch.replacement,
            })).collect::<Vec<_>>(),
        }).to_string()),
        Err(error) => (5, serde_json::json!({ "error": error }).to_string()),
    }
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_base_view_edit(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = base_view_edit(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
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
