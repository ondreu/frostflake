//! The search model's runtime for the browser: the same pinned model and code
//! as the desktop (`pkm-embed`), as a module of its own that a browser loads
//! only after its user has asked for search by meaning. It has no imports: no
//! network, no storage, no clock. The host hands it the model's bytes, which
//! it checks against their pinned SHA-256 before use.

use std::cell::RefCell;

use pkm_embed::{EmbedError, Embedder, Role, SNOWFLAKE_ARCTIC_EMBED_XS};

/// What a call answered; the same numbers as `apps/web/src/model-worker.ts`.
pub mod status {
    pub const OK: i32 = 0;
    pub const NOT_OPEN: i32 = 1;
    pub const WRONG_FILE: i32 = 2;
    pub const FAILED: i32 = 3;
}

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static MODEL: RefCell<Option<Embedder>> = const { RefCell::new(None) };
}

fn set_result(bytes: Vec<u8>) {
    RESULT.with(|result| *result.borrow_mut() = bytes);
}

/// Opens the model from its two files, in the order of `ModelSpec::files`.
pub fn open(model: &[u8], tokenizer: &[u8]) -> i32 {
    match Embedder::from_bytes(&SNOWFLAKE_ARCTIC_EMBED_XS, &[model, tokenizer]) {
        Ok(embedder) => {
            MODEL.with(|slot| *slot.borrow_mut() = Some(embedder));
            status::OK
        }
        Err(EmbedError::Checksum { .. } | EmbedError::Missing(_)) => status::WRONG_FILE,
        Err(_) => status::FAILED,
    }
}

/// The vector of `text`, as little-endian `f32`.
pub fn embed(text: &str, role: Role) -> Result<Vec<u8>, i32> {
    MODEL.with(|slot| {
        let slot = slot.borrow();
        let embedder = slot.as_ref().ok_or(status::NOT_OPEN)?;
        let vector = embedder.embed(text, role).map_err(|_| status::FAILED)?;
        Ok(vector
            .iter()
            .flat_map(|value| value.to_le_bytes())
            .collect())
    })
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

/// # Safety
/// Each pointer must point to its length of readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_model_open(
    model: *const u8,
    model_len: usize,
    tokenizer: *const u8,
    tokenizer_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    unsafe { open(input(model, model_len), input(tokenizer, tokenizer_len)) }
}

/// Embeds UTF-8 text: a query when `query` is not zero, else a passage.
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_model_embed(ptr: *const u8, len: usize, query: i32) -> i32 {
    // SAFETY: guaranteed by the caller.
    let Ok(text) = std::str::from_utf8(unsafe { input(ptr, len) }) else {
        return status::FAILED;
    };
    match embed(
        text,
        if query == 0 {
            Role::Document
        } else {
            Role::Query
        },
    ) {
        Ok(bytes) => {
            set_result(bytes);
            status::OK
        }
        Err(code) => code,
    }
}

/// # Safety
/// `ptr` and `len` must come from one [`pkm_alloc`] call.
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

/// Hash seeds only: nothing here is secret, and a fixed answer keeps the
/// module without imports and its results the same on every run.
#[cfg(all(target_arch = "wasm32", getrandom_backend = "custom"))]
#[unsafe(no_mangle)]
unsafe extern "Rust" fn __getrandom_v03_custom(
    dest: *mut u8,
    len: usize,
) -> Result<(), getrandom::Error> {
    // SAFETY: the getrandom crate passes `len` writable bytes.
    unsafe { std::ptr::write_bytes(dest, 0x5a, len) };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn altered_model_files_are_refused_and_nothing_embeds_without_a_model() {
        assert_eq!(open(b"not the model", b"{}"), status::WRONG_FILE);
        assert_eq!(embed("pump", Role::Query), Err(status::NOT_OPEN));
    }
}
