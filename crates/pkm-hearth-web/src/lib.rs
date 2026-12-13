//! A lazily loaded WebAssembly boundary for the Hearth home layout.
//!
//! The main browser module (`pkm_web`) has a tight size cap, so the Hearth
//! layout validation, serialization, card paths and default layout live
//! here: `apps/web` fetches `pkm_hearth.wasm` only when a Hearth layout is
//! read or written. This module calls the shared `pkm_core::hearth`
//! functions the desktop host uses, so the two hosts keep the same
//! semantics. The ABI is the plain linear-memory shape of `pkm-web` with
//! no imports.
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

/// Validates a Hearth layout JSON document and returns its typed canonical
/// form as JSON, retaining every unknown field recognized by the shared
/// core, or `{"code", "message"}`.
pub fn layout_validate(source: &[u8]) -> (i32, Vec<u8>) {
    let result = std::str::from_utf8(source)
        .map_err(|_| "invalid_utf8".to_owned())
        .and_then(|source| {
            pkm_core::hearth::validate_layout(source).map_err(|error| error.to_string())
        })
        .and_then(|layout| serde_json::to_vec(&layout).map_err(|error| error.to_string()));
    match result {
        Ok(json) => (0, json),
        Err(message) => (
            5,
            serde_json::json!({"code":"invalid_hearth_layout","message":message})
                .to_string()
                .into_bytes(),
        ),
    }
}

/// Validates and serializes a Hearth layout using the shared stable JSON
/// formatting (two-space indentation and one final newline), or
/// `{"code", "message"}`.
pub fn layout_serialize(source: &[u8]) -> (i32, Vec<u8>) {
    let result = std::str::from_utf8(source)
        .map_err(|_| "invalid_utf8".to_owned())
        .and_then(|source| {
            pkm_core::hearth::validate_layout(source).map_err(|error| error.to_string())
        })
        .and_then(|layout| {
            pkm_core::hearth::serialize_layout(&layout).map_err(|error| error.to_string())
        });
    match result {
        Ok(source) => (0, source.into_bytes()),
        Err(message) => (
            5,
            serde_json::json!({"code":"invalid_hearth_layout","message":message})
                .to_string()
                .into_bytes(),
        ),
    }
}

/// Resolves one safe card ID to its dedicated hidden storage path, or
/// `{"code":"unsafe_card_id"}`.
pub fn card_path(source: &[u8]) -> (i32, Vec<u8>) {
    let result = std::str::from_utf8(source)
        .ok()
        .and_then(pkm_core::hearth::card_path);
    match result {
        Some(path) => (0, path.into_bytes()),
        None => (
            5,
            serde_json::json!({"code":"unsafe_card_id"})
                .to_string()
                .into_bytes(),
        ),
    }
}

/// The Hearth starter files of a new vault for `today`: the four starter
/// card files the native seed writes plus the serialized default layout.
/// Order and bytes match `pkm_vault_fs::seed_plan`'s Hearth tail exactly.
pub fn seed_files(_today: &str) -> Vec<(String, String)> {
    let mut files: Vec<(String, String)> = pkm_core::hearth::default_card_sources()
        .iter()
        .map(|(id, source)| {
            (
                pkm_core::hearth::card_path(id).expect("fixed starter card id is safe"),
                (*source).to_owned(),
            )
        })
        .collect();
    let layout = pkm_core::hearth::serialize_layout(&pkm_core::hearth::default_layout())
        .expect("default Hearth layout serializes");
    files.push((pkm_core::hearth::LAYOUT_PATH.to_owned(), layout));
    files
}

/// The default Hearth layout for newly seeded vaults, as JSON.
pub fn default_layout() -> Vec<u8> {
    serde_json::to_vec(&pkm_core::hearth::default_layout()).unwrap_or_default()
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_hearth_layout_validate(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, bytes) = layout_validate(unsafe { input(ptr, len) });
    set_result(bytes);
    code
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_hearth_layout_serialize(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, bytes) = layout_serialize(unsafe { input(ptr, len) });
    set_result(bytes);
    code
}

/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_hearth_card_path(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, bytes) = card_path(unsafe { input(ptr, len) });
    set_result(bytes);
    code
}

/// The default Hearth layout for newly seeded vaults.
#[unsafe(no_mangle)]
pub extern "C" fn pkm_hearth_default_layout() -> i32 {
    set_result(default_layout());
    0
}

/// The Hearth starter files for a new vault; the input is the `today`
/// date as plain `YYYY-MM-DD` text, the result JSON `{"files"}`.
///
/// # Safety
/// The pointer must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_hearth_seed_files(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let today = std::str::from_utf8(unsafe { input(ptr, len) }).unwrap_or("");
    let files: Vec<serde_json::Value> = seed_files(today)
        .into_iter()
        .map(|(path, source)| serde_json::json!({"path": path, "source": source}))
        .collect();
    set_result(serde_json::json!({"files": files}).to_string().into_bytes());
    0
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout_validate_round_trips_and_refuses_invalid_layouts() {
        let source = serde_json::to_string(&pkm_core::hearth::default_layout()).unwrap();
        let (code, json) = layout_validate(source.as_bytes());
        assert_eq!(code, 0);
        let layout: pkm_core::hearth::HearthLayout = serde_json::from_slice(&json).unwrap();
        assert_eq!(layout, pkm_core::hearth::default_layout());

        let (code, json) = layout_validate(b"not json");
        assert_eq!(code, 5);
        let value: serde_json::Value = serde_json::from_slice(&json).unwrap();
        assert_eq!(value["code"], "invalid_hearth_layout");
    }

    #[test]
    fn layout_serialize_uses_stable_formatting() {
        let source = serde_json::to_string(&pkm_core::hearth::default_layout()).unwrap();
        let (code, bytes) = layout_serialize(source.as_bytes());
        assert_eq!(code, 0);
        let expected =
            pkm_core::hearth::serialize_layout(&pkm_core::hearth::default_layout()).unwrap();
        assert_eq!(bytes, expected.into_bytes());
    }

    #[test]
    fn card_path_resolves_safe_ids_only() {
        let (code, bytes) = card_path(b"card-1");
        assert_eq!(code, 0);
        assert_eq!(bytes, b".frostflake/home/cards/card-1.html");
        let (code, json) = card_path(b"../outside");
        assert_eq!(code, 5);
        let value: serde_json::Value = serde_json::from_slice(&json).unwrap();
        assert_eq!(value["code"], "unsafe_card_id");
    }

    #[test]
    fn seed_files_match_the_native_hearth_tail() {
        let files = seed_files("2026-12-13");
        assert_eq!(files.len(), 5);
        for (id, source) in pkm_core::hearth::default_card_sources() {
            let path = pkm_core::hearth::card_path(id).unwrap();
            assert!(
                files.iter().any(|(p, s)| p == &path && s == source),
                "{path}"
            );
        }
        let (path, layout) = files.last().unwrap();
        assert_eq!(path, pkm_core::hearth::LAYOUT_PATH);
        assert_eq!(
            *layout,
            pkm_core::hearth::serialize_layout(&pkm_core::hearth::default_layout()).unwrap()
        );
    }

    #[test]
    fn default_layout_matches_the_shared_core() {
        let bytes = default_layout();
        let layout: pkm_core::hearth::HearthLayout = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(layout, pkm_core::hearth::default_layout());
    }
}
