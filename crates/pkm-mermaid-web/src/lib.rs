//! A lazily loaded WebAssembly boundary for the Mermaid editor core.
//!
//! The main browser module (`pkm_web`) has a tight size cap, so the
//! Mermaid model/edit code lives here instead: `apps/web` fetches
//! `pkm_mermaid.wasm` only when a Mermaid block is read or edited.
//! The ABI is the same plain linear-memory shape as `pkm-web`
//! (`pkm_alloc` / `pkm_free` / `pkm_result_ptr` / `pkm_result_len`)
//! with no imports, so the module instantiates bare.
//!
//! Status codes match `pkm_web::status`: 0 ok, 3 invalid UTF-8,
//! 5 invalid request. Errors from the core arrive in the JSON result
//! (`{"error", "message"}`) with status 0, as in `pkm-web`.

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

/// The mermaid diagrams of a note as JSON (see
/// [`pkm_mermaid::model_json`]); the request is `{"index": n}` or `{}`.
pub fn mermaid_model(source: &[u8], request: &[u8]) -> (i32, String) {
    let (Ok(source), Ok(request)) = (std::str::from_utf8(source), std::str::from_utf8(request))
    else {
        return (3, String::new());
    };
    (0, pkm_mermaid::model_json(source, request))
}

/// Plans an edit of one mermaid fence (see
/// [`pkm_mermaid::edit_note_json`]): `{"changed", "index", "patches"}`
/// in note coordinates, or `{"error", "message"}`.
pub fn mermaid_edit(source: &[u8], request: &[u8]) -> (i32, String) {
    let (Ok(source), Ok(request)) = (std::str::from_utf8(source), std::str::from_utf8(request))
    else {
        return (3, String::new());
    };
    (0, pkm_mermaid::edit_note_json(source, request))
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

/// The mermaid model of a note; inputs are the source and JSON request.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_mermaid_model(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        mermaid_model(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Plans a mermaid edit; inputs are the source and JSON request.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_mermaid_edit(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        mermaid_edit(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}
