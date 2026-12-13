//! A lazily loaded WebAssembly boundary for attachment import planning.
//!
//! The main browser module (`pkm_web`) has a tight size cap, so the two
//! planners live here: `apps/web` fetches `pkm_attachments.wasm` only when
//! a file or a folder is imported. Both entry points call the shared
//! `pkm_core::attachments` functions the desktop host uses, so the two
//! hosts keep the same folder and unique-name rules. The ABI is the plain
//! linear-memory shape of `pkm-web` with no imports.
//!
//! Status codes match `pkm_web::status`: 0 ok, 5 invalid request.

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

/// The plan for importing one attachment: where the file goes and what the
/// note inserts. The request is JSON: `{name, size, limit, app_json,
/// folder, note_path, taken}` (the middle text fields optional); the
/// result is `{path, embed}`, or a status and `{error, message}`.
pub fn plan_attachment(request: &[u8]) -> (i32, String) {
    let Ok(request) = serde_json::from_slice::<serde_json::Value>(request) else {
        return (5, "{}".to_owned());
    };
    let text = |key: &str| {
        request
            .get(key)
            .and_then(|value| value.as_str())
            .map(str::to_owned)
    };
    let name = request.get("name").and_then(|v| v.as_str()).unwrap_or("");
    let size = request.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
    let limit = request
        .get("limit")
        .and_then(|v| v.as_u64())
        .unwrap_or(64 * 1024 * 1024);
    let taken: Vec<String> = request
        .get("taken")
        .and_then(|v| v.as_array())
        .map(|items| {
            items
                .iter()
                .filter_map(|item| item.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default();
    match pkm_core::attachments::plan_attachment(
        name,
        size,
        limit,
        text("app_json").as_deref(),
        text("folder").as_deref(),
        text("note_path").as_deref(),
        &taken,
    ) {
        Ok(plan) => (0, serde_json::json!(plan).to_string()),
        Err(error) => (
            5,
            serde_json::json!({
                "error": error.code(),
                "message": error.to_string(),
            })
            .to_string(),
        ),
    }
}

/// The plan for importing a whole folder: `{taken, sources}` in,
/// `{copied, skipped}` out. The web host writes the bytes for `copied`
/// under the planned names; nothing is ever overwritten.
pub fn plan_folder_import(request: &[u8]) -> (i32, String) {
    let Ok(request) = serde_json::from_slice::<serde_json::Value>(request) else {
        return (5, "{}".to_owned());
    };
    let strings = |key: &str| -> Vec<String> {
        request
            .get(key)
            .and_then(|v| v.as_array())
            .map(|items| {
                items
                    .iter()
                    .filter_map(|item| item.as_str().map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default()
    };
    let plan = pkm_core::attachments::plan_folder_import(&strings("taken"), &strings("sources"));
    (
        0,
        serde_json::json!({
            "copied": plan.copied,
            "skipped": plan.skipped,
        })
        .to_string(),
    )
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

/// The plan for importing one attachment (see [`plan_attachment`]).
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_attachment(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = plan_attachment(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

/// The plan for importing a whole folder (see [`plan_folder_import`]).
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_folder_import(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = plan_folder_import(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}
