//! The lazily loaded WebAssembly module for everything about tasks.
//!
//! The main browser module (`pkm_web`) has a user-set size cap of 570,000
//! Brotli bytes, so tasks live here instead: `apps/web` fetches
//! `pkm_tasks.wasm` when a note with checkboxes, the task overview or a
//! query block first needs it. The one entry point calls the same function
//! as the desktop app, so the hosts keep the same semantics. The ABI is the
//! plain linear-memory shape of `pkm-web` with no imports.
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

/// Answers one request about tasks (see [`pkm_retrieval::task_api`]):
/// JSON, or `{"code", "message"}` with status 5.
pub fn task_api(source: &[u8], request: &[u8]) -> (i32, String) {
    let (Ok(source), Ok(request)) = (std::str::from_utf8(source), std::str::from_utf8(request))
    else {
        return (3, String::new());
    };
    match pkm_retrieval::task_api::call(source, request) {
        Ok(json) => (0, json),
        Err(error) => (5, error.json()),
    }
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

/// [`task_api`] over the WebAssembly ABI; inputs are the source (a note, a
/// query block, or the settings file) and the JSON request.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_task_api(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        task_api(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answers_requests_and_names_refusals() {
        let (code, json) = task_api(
            b"",
            br#"{"op":"date","text":"tomorrow","today":"2026-12-11"}"#,
        );
        assert_eq!((code, json.as_str()), (0, r#"{"date":"2026-12-12"}"#));
        assert_eq!(task_api(b"\xff", b"{}").0, 3);
        let (code, json) = task_api(b"", b"{}");
        assert_eq!(code, 5);
        assert!(json.contains("invalid_request"), "{json}");
    }
}
