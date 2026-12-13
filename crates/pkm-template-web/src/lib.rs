//! A lazily loaded WebAssembly boundary for inserting a template into a
//! note. The main browser module (`pkm_web`) is at its size cap, so the
//! insert planner lives here: `apps/web` fetches `pkm_template.wasm` only
//! when a template is inserted. Planning calls the shared `pkm_daily`
//! planner the desktop host uses, byte for byte. The ABI is the plain
//! linear-memory shape of `pkm-web` with no imports.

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

/// Status codes matched to `pkm_web::status` (only the ones used here).
mod status {
    pub const OK: i32 = 0;
    pub const INVALID_REQUEST: i32 = 5;
    pub const NOTE_ERROR: i32 = 13;
}

/// Plans inserting a rendered template into a note. Request:
/// `{target, template, title, kind, date, time, at_byte, replace_len?}`.
/// Success: `{patches, cursor_byte}`; errors carry `invalid_range`,
/// `invalid_frontmatter`, `invalid_template`, `invalid_date`.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TemplateInsertRequest {
    pub target: String,
    pub template: String,
    pub title: String,
    #[serde(default)]
    pub kind: String,
    pub date: String,
    pub time: String,
    pub at_byte: usize,
    #[serde(default)]
    pub replace_len: usize,
}

pub fn plan_template_insert(request: &[u8]) -> (i32, String) {
    let request: TemplateInsertRequest = match serde_json::from_slice(request) {
        Ok(request) => request,
        Err(error) => {
            return (
                status::INVALID_REQUEST,
                serde_json::json!({"code": "invalid_request", "message": error.to_string()})
                    .to_string(),
            );
        }
    };
    let rendered = match pkm_daily::render_note(
        &request.template,
        &request.title,
        &request.kind,
        &request.time,
        &request.date,
    ) {
        Ok(rendered) => rendered,
        Err(error) => {
            return (
                status::NOTE_ERROR,
                serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
            );
        }
    };
    match pkm_daily::plan_insert_template(
        &request.target,
        &rendered,
        request.at_byte,
        request.replace_len,
    ) {
        Ok(plan) => (
            status::OK,
            serde_json::json!({
                "patches": plan.patches.iter().map(|patch| serde_json::json!({
                    "start_byte": patch.start_byte,
                    "end_byte": patch.end_byte,
                    "replacement": patch.replacement,
                })).collect::<Vec<_>>(),
                "cursor_byte": plan.cursor_byte,
            })
            .to_string(),
        ),
        Err(error) => (
            status::NOTE_ERROR,
            serde_json::json!({"code": error.code(), "message": error.to_string()}).to_string(),
        ),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len);
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

/// # Safety
/// `ptr` and `len` must come from one earlier `pkm_alloc` call in this module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_free(ptr: *mut u8, len: usize) {
    // SAFETY: the allocation was made by `pkm_alloc` with this capacity.
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len));
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_ptr() -> *const u8 {
    RESULT.with(|result| result.borrow().as_ptr())
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_result_len() -> usize {
    RESULT.with(|result| result.borrow().len())
}

/// Plans inserting a template into a note (see [`plan_template_insert`]).
///
/// # Safety
/// `ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_plan_template_insert(ptr: *const u8, len: usize) -> i32 {
    // SAFETY: guaranteed by the caller.
    let (code, json) = plan_template_insert(unsafe { input(ptr, len) });
    set_result(json.into_bytes());
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn insert_plan_merges_frontmatter_like_the_native_planner() {
        let request = serde_json::json!({
            "target": "---\ntags: [work]\n---\n\n# Ada\n",
            "template": "---\ntags: [person]\ncompany: Acme\n---\n\nBody.\n",
            "title": "Ada",
            "kind": "",
            "date": "2026-12-09",
            "time": "09:05",
            "at_byte": 23,
            "replace_len": 0
        });
        let (code, output) = plan_template_insert(request.to_string().as_bytes());
        assert_eq!(code, status::OK, "{output}");
        let plan: serde_json::Value = serde_json::from_str(&output).unwrap();
        let patches = plan["patches"].as_array().unwrap();
        assert_eq!(patches.len(), 2, "{plan}");
        assert_eq!(patches[0]["replacement"], "company: Acme\n");
        assert_eq!(patches[1]["replacement"], "\nBody.\n");
    }
}
