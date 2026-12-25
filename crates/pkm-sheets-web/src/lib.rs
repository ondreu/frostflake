//! A lazily loaded WebAssembly boundary for sheet formulas and XLSX export.
//!
//! The main browser module (`pkm_web`) has a tight size cap, so formula
//! evaluation and the export writer live here: `apps/web` fetches
//! `pkm_sheets.wasm` only when a sheet formula is read or a workbook is
//! exported. Both entry points call the shared `pkm_core` functions the
//! desktop host uses, so the two hosts keep the same semantics. The ABI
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

/// Computed formula values as JSON `{"values"}` or `{"error"}`. The CSV
/// keeps its formula text; nothing is written to the vault.
#[derive(serde::Deserialize)]
struct CellEdit {
    row: usize,
    column: usize,
    value: String,
}

/// The CSV sheet as JSON `{"delimiter", "rows"}`, or `{"error"}`.
pub fn sheet(source: &[u8]) -> (i32, String) {
    match std::str::from_utf8(source) {
        Ok(source) => (0, pkm_core::sheet::sheet_json(source)),
        Err(_) => (3, String::new()),
    }
}

/// One cell edit as a JSON byte patch, `null` or `{"error"}`.
pub fn cell_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (3, String::new());
    };
    match serde_json::from_slice::<CellEdit>(request) {
        Ok(edit) => (
            0,
            pkm_core::sheet::cell_edit_json(source, edit.row, edit.column, &edit.value),
        ),
        Err(_) => (
            5,
            serde_json::json!({ "code": "invalid_request" }).to_string(),
        ),
    }
}

pub fn sheet_formulas(source: &[u8]) -> (i32, String) {
    match std::str::from_utf8(source) {
        Ok(source) => (0, pkm_core::sheet::sheet_formulas_json(source)),
        Err(_) => (3, String::new()),
    }
}

/// What is wrong with a cell's text as a formula, as a JSON string or `null`.
pub fn check_cell(value: &[u8]) -> (i32, String) {
    match std::str::from_utf8(value) {
        Ok(value) => (0, pkm_core::sheet::check_cell_json(value)),
        Err(_) => (3, String::new()),
    }
}

/// An export-only XLSX workbook from a JSON request, or an error message.
pub fn xlsx_export(request: &[u8]) -> (i32, Vec<u8>) {
    match pkm_core::xlsx_export::export(request) {
        Ok(bytes) => (0, bytes),
        Err(message) => (5, message.into_bytes()),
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

// CSV fenced blocks in notes: the same core planners the desktop and MCP
// hosts use, behind this lazy module so `pkm_web.wasm` keeps its size.

#[derive(serde::Deserialize)]
struct BlockIndex {
    index: usize,
}

#[derive(serde::Deserialize)]
struct BlockEditRequest {
    /// None: the source is a CSV file, not a note.
    index: Option<usize>,
    edit: pkm_core::csv_block::CsvBlockEdit,
}

#[derive(serde::Deserialize)]
struct TableBlockRequest {
    start: usize,
    end: usize,
    info: String,
}

#[derive(serde::Deserialize)]
struct CsvToTableRequest {
    delimiter: Option<char>,
}

fn patch_json(
    source: &str,
    plan: impl FnOnce(&str) -> Result<pkm_core::sheet::Patch, String>,
) -> (i32, String) {
    match plan(source) {
        Ok(patch) => (
            0,
            serde_json::json!({
                "start_byte": patch.start,
                "end_byte": patch.end,
                "replacement": patch.replacement,
            })
            .to_string(),
        ),
        Err(error) => (5, serde_json::json!({ "error": error }).to_string()),
    }
}

/// A CSV/TSV block's grid, display values and byte range, or `{"error"}`.
pub fn csv_block(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (3, String::new());
    };
    match serde_json::from_slice::<BlockIndex>(request) {
        Ok(index) => match pkm_core::csv_block::csv_block_json(source, index.index) {
            Ok(json) => (0, json),
            Err(error) => (
                5,
                serde_json::json!({ "error": error.to_string() }).to_string(),
            ),
        },
        Err(_) => (
            5,
            serde_json::json!({ "error": "invalid_request" }).to_string(),
        ),
    }
}

/// One cell or row edit inside a block, as a note-level byte patch,
/// `null` when nothing changes, or `{"error"}`.
pub fn csv_block_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (3, String::new());
    };
    match serde_json::from_slice::<BlockEditRequest>(request) {
        Ok(request) => (
            0,
            pkm_core::csv_block::edit_json(
                source,
                request.index,
                &serde_json::to_string(&request.edit).unwrap_or_default(),
            ),
        ),
        Err(_) => (
            5,
            serde_json::json!({ "error": "invalid_request" }).to_string(),
        ),
    }
}

/// Wraps a Markdown table in a CSV/TSV fence as one note-level patch.
pub fn table_to_csv_block(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (3, String::new());
    };
    match serde_json::from_slice::<TableBlockRequest>(request) {
        Ok(request) => patch_json(source, |source| {
            pkm_core::csv_block::table_to_block(source, request.start, request.end, &request.info)
        }),
        Err(_) => (
            5,
            serde_json::json!({ "error": "invalid_request" }).to_string(),
        ),
    }
}

/// Converts a block back to a Markdown table of its shown values.
pub fn csv_block_to_table(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (3, String::new());
    };
    match serde_json::from_slice::<BlockIndex>(request) {
        Ok(request) => patch_json(source, |source| {
            pkm_core::csv_block::block_to_table(source, request.index)
                .map_err(|error| error.to_string())
        }),
        Err(_) => (
            5,
            serde_json::json!({ "error": "invalid_request" }).to_string(),
        ),
    }
}

/// CSV text as a Markdown table of shown values (formulas dropped).
pub fn csv_to_markdown_table(source: &[u8], request: &[u8]) -> (i32, String) {
    let Ok(source) = std::str::from_utf8(source) else {
        return (3, String::new());
    };
    match serde_json::from_slice::<CsvToTableRequest>(request) {
        Ok(request) => (
            0,
            serde_json::json!({
                "markdown": pkm_core::table::csv_to_markdown_table(source, request.delimiter),
            })
            .to_string(),
        ),
        Err(_) => (
            5,
            serde_json::json!({ "error": "invalid_request" }).to_string(),
        ),
    }
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_csv_block(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    let (code, json) = unsafe {
        csv_block(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_csv_block_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    let (code, json) = unsafe {
        csv_block_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_table_to_csv_block(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    let (code, json) = unsafe {
        table_to_csv_block(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_csv_block_to_table(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    let (code, json) = unsafe {
        csv_block_to_table(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_csv_to_markdown_table(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    let (code, json) = unsafe {
        csv_to_markdown_table(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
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

/// Computed formula values; the input is the CSV text.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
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

/// Computed formula values; the input is the CSV text.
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

/// What is wrong with a cell's text as a formula; the input is that text.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_check_cell(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = check_cell(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// Computes formula values for a JSON array of named workbook sheets.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_workbook_formulas(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    match serde_json::from_slice(unsafe { input(ptr, len) }) {
        Ok(workbook) => {
            set_result(pkm_core::sheet::workbook_formulas_json(workbook).into_bytes());
            0
        }
        Err(error) => {
            set_result(error.to_string().into_bytes());
            1
        }
    }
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
