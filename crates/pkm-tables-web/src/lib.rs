//! A lazily loaded WebAssembly boundary for CSV sheets and their formulas.
//!
//! The main browser module (`pkm_web`) has a tight size cap, so `apps/web`
//! fetches `pkm_tables.wasm` only when a sheet is shown, edited, imported or
//! exported. It calls the shared `pkm_core` functions the desktop host uses,
//! so the two hosts keep the same semantics. The ABI is the plain
//! linear-memory shape of `pkm-web` with no imports.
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
    /// The files in the folder of a CSV file.
    beside: Option<pkm_core::csv_block::Beside>,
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
    /// The sheets that its formulas read.
    #[serde(default)]
    sheets: Vec<pkm_core::sheet::WorkbookSheet>,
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
                request.beside.as_ref(),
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
        Ok(request) => {
            match pkm_core::table::csv_to_markdown_table(source, request.delimiter, request.sheets)
            {
                Ok(markdown) => (0, serde_json::json!({ "markdown": markdown }).to_string()),
                Err(error) => (
                    5,
                    serde_json::json!({ "error": error.to_string() }).to_string(),
                ),
            }
        }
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

/// Cells on their way to or from an XLSX file, see `pkm_core::sheet_exchange`.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_sheet_exchange(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    match pkm_core::sheet_exchange::exchange_json(unsafe { input(ptr, len) }) {
        Ok(json) => {
            set_result(json.into_bytes());
            0
        }
        Err(error) => {
            set_result(error.into_bytes());
            5
        }
    }
}

/// The local time for `TODAY` and `NOW`, in days as a spreadsheet counts them.
/// The module has no clock of its own.
#[unsafe(no_mangle)]
pub extern "C" fn pkm_set_clock(serial: f64) {
    pkm_core::sheet::set_now(serial);
}
