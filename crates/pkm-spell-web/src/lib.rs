//! Spelling for the browser, loaded by a worker of its own
//! (`apps/web/src/spell-worker.ts`) once a language is chosen. The ABI is the
//! plain linear memory of `pkm-web`, with no imports: text goes in as UTF-8,
//! words each on a line, and answers are read from the result.

use std::cell::RefCell;

use pkm_spell::Spelling;

thread_local! {
    static RESULT: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
    static LANGUAGES: RefCell<Vec<Option<Spelling>>> = const { RefCell::new(Vec::new()) };
}

fn answer(bytes: Vec<u8>) {
    RESULT.set(bytes);
}

/// # Safety
/// `ptr` must point to `len` readable bytes, or `len` must be zero.
unsafe fn text<'a>(ptr: *const u8, len: usize) -> &'a str {
    if len == 0 {
        return "";
    }
    // SAFETY: guaranteed by the caller.
    let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(bytes).unwrap_or_default()
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_alloc(len: usize) -> *mut u8 {
    Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
}

/// # Safety
/// `ptr` and `len` must come from one [`pkm_alloc`] call.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_free(ptr: *mut u8, len: usize) {
    // SAFETY: guaranteed by the caller.
    drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) });
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_ptr() -> *const u8 {
    RESULT.with_borrow(|result| result.as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_len() -> usize {
    RESULT.with_borrow(Vec::len)
}

/// Reads a dictionary and gives its number, or -1 with the reason as the result.
///
/// # Safety
/// Both pairs must describe readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_spell_load(
    aff: *const u8,
    aff_len: usize,
    dic: *const u8,
    dic_len: usize,
) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (aff, dic) = unsafe { (text(aff, aff_len), text(dic, dic_len)) };
    match Spelling::new(aff, dic) {
        Ok(language) => LANGUAGES.with_borrow_mut(|all| {
            all.push(Some(language));
            i32::try_from(all.len()).map_or(-1, |count| count - 1)
        }),
        Err(reason) => {
            answer(reason.into_bytes());
            -1
        }
    }
}

/// Forgets a dictionary; its number is not given again.
#[unsafe(no_mangle)]
pub extern "C" fn pkm_spell_forget(language: usize) {
    LANGUAGES.with_borrow_mut(|all| {
        if let Some(language) = all.get_mut(language) {
            *language = None;
        }
    });
}

fn with_language(language: usize, run: impl FnOnce(&Spelling) -> Vec<u8>) {
    let found = LANGUAGES.with_borrow(|all| all.get(language)?.as_ref().map(run));
    answer(found.unwrap_or_default());
}

/// One byte for each word: 1 when the language knows it.
///
/// # Safety
/// `ptr` and `len` must describe readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_spell_check(language: usize, ptr: *const u8, len: usize) {
    // SAFETY: guaranteed by the caller.
    let words = unsafe { text(ptr, len) };
    with_language(language, |language| {
        let words = words.split('\n');
        words.map(|word| u8::from(language.knows(word))).collect()
    });
}

/// What a word may have been meant to be, each on a line.
///
/// # Safety
/// `ptr` and `len` must describe readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_spell_suggest(language: usize, ptr: *const u8, len: usize) {
    // SAFETY: guaranteed by the caller.
    let word = unsafe { text(ptr, len) };
    with_language(language, |language| {
        language.suggest(word).join("\n").into_bytes()
    });
}
