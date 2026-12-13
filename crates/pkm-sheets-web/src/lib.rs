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
