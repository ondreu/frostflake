//! A lazily loaded WebAssembly boundary for task completion planning and
//! natural-date parsing.
//!
//! The main browser module (`pkm_web`) has a user-set size cap of 570,000
//! Brotli bytes, so the task completion planner (which pulls in the
//! natural-date and recurrence rules of `pkm_core::task_dates`) lives
//! here instead: `apps/web` fetches `pkm_tasks.wasm` only when a task is
//! completed or a natural date is parsed. Both entry points call the
//! shared core functions the desktop host uses, so the hosts keep the
//! same semantics. The ABI is the plain linear-memory shape of
//! `pkm-web` with no imports.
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

/// Plans a task completion: the completion patch (with `next_line` when
/// a recurring task spawns its next occurrence), `null` for no change,
/// or `{"code"}` with status 5 (see
/// [`pkm_retrieval::metadata::task_completion_json`]).
pub fn task_completion(source: &[u8], request: &[u8]) -> (i32, String) {
    let (Ok(source), Ok(request)) = (std::str::from_utf8(source), std::str::from_utf8(request))
    else {
        return (3, String::new());
    };
    match pkm_retrieval::metadata::task_completion_json(source, request) {
        Ok(json) => (0, json),
        Err(code) => (
            5,
            serde_json::json!({ "code": code }).to_string(),
        ),
    }
}

/// Parses one natural-language date: `{"text", "today"}` ->
/// `{"date": "YYYY-MM-DD"}` or `{"error": "invalid_date"}` (see
/// [`pkm_core::task_dates::natural_date_json`]); a malformed request is
/// `{"code"}` with status 5, invalid UTF-8 is status 3.
pub fn natural_date(request: &[u8]) -> (i32, String) {
    let Ok(request) = std::str::from_utf8(request) else {
        return (3, String::new());
    };
    match pkm_core::task_dates::natural_date_json(request) {
        Ok(json) => (0, json),
        Err(code) => (
            5,
            serde_json::json!({ "code": code }).to_string(),
        ),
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

/// Plans a task completion; inputs are the note source and the JSON
/// request.
///
/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_task_completion(
    source_ptr: *const u8,
    source_len: usize,
    request_ptr: *const u8,
    request_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe {
        task_completion(
            input(source_ptr, source_len),
            input(request_ptr, request_len),
        )
    };
    set_result(json.into_bytes());
    code
}

/// Parses one natural-language date; the input is the JSON request.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_natural_date(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = unsafe { natural_date(input(ptr, len)) };
    set_result(json.into_bytes());
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn completion_and_natural_date_round_trip() {
        let source = b"- [ ] Sweep [due:: 2026-12-11] [repeat:: every week]\n";
        let text = std::str::from_utf8(source).unwrap();
        let task = &pkm_retrieval::metadata::tasks(text)[0];
        let request = format!(
            "{{\"start_byte\":{},\"end_byte\":{},\"done\":true,\"today\":\"2026-12-11\"}}",
            task.start_byte, task.end_byte
        );
        let (code, json) = task_completion(source, request.as_bytes());
        assert_eq!(code, 0);
        let patch: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(
            patch["next_line"],
            "- [ ] Sweep [due:: 2026-12-18] [repeat:: every week]"
        );
        assert_eq!(task_completion(b"\xff", b"{}").0, 3);
        assert_eq!(task_completion(source, b"{}").0, 5);

        let (code, json) = natural_date(br#"{"text":"tomorrow","today":"2026-12-11"}"#);
        assert_eq!(code, 0);
        assert!(json.contains("2026-12-12"), "{json}");
        let (code, json) = natural_date(br#"{"text":"whenever","today":"2026-12-11"}"#);
        assert_eq!(code, 0);
        assert!(json.contains("invalid_date"), "{json}");
        assert_eq!(natural_date(b"\xff").0, 3);
        assert_eq!(natural_date(b"{}").0, 5);
    }
}
