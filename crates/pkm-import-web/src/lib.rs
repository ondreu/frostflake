//! A lazily loaded WebAssembly boundary for import planning.
//!
//! Desktop/MCP and the browser call the same pure `pkm_import` planner; this
//! crate only marshals a manifest and a byte blob across linear memory. The
//! result is `[u32 LE json_len][JSON UTF-8][optional byte blob]` so note bytes
//! are never JSON or base64. Like the other lazy modules it has no imports.
//!
//! Status codes match the other web modules: 0 ok, 5 invalid/refused request.

use std::cell::RefCell;

use pkm_import::planning_pure::validate_path;
use pkm_import::{
    ImportError, ImportPlan, Skip,
    objects::Choices,
    planning::{Prepared, Snapshot, SourceEntry},
    planning_pure as pure,
};
use serde::Deserialize;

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
        unsafe { std::slice::from_raw_parts(ptr, len) }
    }
}

#[derive(Deserialize)]
struct ManifestEntry {
    path: String,
    #[serde(default)]
    size: usize,
    offset: Option<usize>,
    len: Option<usize>,
    #[serde(default)]
    skip: Option<String>,
}

#[derive(Deserialize)]
struct Manifest {
    source: String,
    destination: String,
    #[serde(default)]
    kind: String,
    entries: Vec<ManifestEntry>,
    /// What the notes become; without it they stay as they are.
    #[serde(default)]
    choices: Option<Choices>,
}

/// Wrap JSON plus an optional byte blob in the length-prefixed result shape.
fn packed(json: String, blob: &[u8]) -> Vec<u8> {
    let json = json.into_bytes();
    let mut out = Vec::with_capacity(4 + json.len() + blob.len());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(&json);
    out.extend_from_slice(blob);
    out
}

fn refused(message: &str) -> (i32, Vec<u8>) {
    (
        5,
        packed(
            serde_json::json!({ "error": "refused", "message": message }).to_string(),
            &[],
        ),
    )
}

fn parse_manifest(bytes: &[u8]) -> Result<Manifest, ImportError> {
    serde_json::from_slice::<Manifest>(bytes)
        .map_err(|_| ImportError("invalid import request: the manifest is not JSON".to_owned()))
}

/// Gather a snapshot from a manifest. Folder note bytes come from the blob;
/// folder attachment bytes stay in the browser (`bytes_offset` is null). A
/// ZIP source passes the whole archive in the blob.
fn snapshot_from(manifest: &Manifest, blob: &[u8]) -> Result<Snapshot, ImportError> {
    let zip_source = manifest.kind == "zip";
    if zip_source {
        let archive = pkm_import::zip::read_zip_bytes(blob)?;
        let mut entries = Vec::with_capacity(archive.entries.len());
        for (path, bytes) in archive.entries {
            entries.push(SourceEntry {
                path,
                size: bytes.len(),
                bytes,
            });
        }
        return pure::build_snapshot(entries, archive.skipped, archive.names, true);
    }
    // Every manifest path is validated, including host-prefilled skips, and
    // all raw paths feed detection before any skip is applied.
    let mut names = Vec::with_capacity(manifest.entries.len());
    for item in &manifest.entries {
        validate_path(&item.path)?;
        names.push(item.path.clone());
    }
    let mut entries = Vec::with_capacity(manifest.entries.len());
    let mut skipped = Vec::new();
    for item in &manifest.entries {
        if let Some(reason) = &item.skip {
            skipped.push(Skip {
                path: item.path.clone(),
                reason: reason.clone(),
            });
            continue;
        }
        if item.len.is_some_and(|len| len > item.size) {
            return Err(ImportError(
                "invalid import request: note bytes exceed the declared size".to_owned(),
            ));
        }
        let bytes = match (item.offset, item.len) {
            (Some(offset), Some(len)) => blob
                .get(offset..offset.saturating_add(len))
                .ok_or_else(|| {
                    ImportError("invalid import request: note bytes are out of range".to_owned())
                })?
                .to_vec(),
            _ => Vec::new(),
        };
        entries.push(SourceEntry {
            path: item.path.clone(),
            bytes,
            size: item.size,
        });
    }
    pure::build_snapshot(entries, skipped, names, false)
}

fn answer(result: Result<Vec<u8>, ImportError>) -> (i32, Vec<u8>) {
    match result {
        Ok(bytes) => (0, bytes),
        Err(error) => refused(&error.to_string()),
    }
}

/// Read-only: what the source is, and the kinds of thing in its notes.
pub fn suggest_request(manifest: &[u8], blob: &[u8]) -> (i32, Vec<u8>) {
    answer((|| {
        let manifest = parse_manifest(manifest)?;
        let snapshot = snapshot_from(&manifest, blob)?;
        let probe = pure::probe_snapshot(&manifest.source, &snapshot);
        let suggestions = pure::suggest(&snapshot);
        Ok(packed(
            serde_json::json!({ "probe": probe, "suggestions": suggestions }).to_string(),
            &[],
        ))
    })())
}

/// Read-only preview: the same `Probe` and `ImportPlan` as desktop.
pub fn preview_request(manifest: &[u8], blob: &[u8]) -> (i32, Vec<u8>) {
    answer((|| {
        let manifest = parse_manifest(manifest)?;
        let snapshot = snapshot_from(&manifest, blob)?;
        let probe = pure::probe_snapshot(&manifest.source, &snapshot);
        let (plan, _) = pure::plan_snapshot(
            &manifest.source,
            &manifest.destination,
            &snapshot,
            manifest.choices.as_ref(),
        )?;
        Ok(packed(
            serde_json::json!({ "probe": probe, "plan": plan }).to_string(),
            &[],
        ))
    })())
}

/// Rebuild from a fresh source and refuse a stale expected plan. Returns the
/// plan plus a byte map; folder attachments have null offsets because their
/// bytes stay in the browser's picked `File` objects.
pub fn prepare_request(manifest: &[u8], blob: &[u8], expected: &[u8]) -> (i32, Vec<u8>) {
    answer((|| {
        let manifest = parse_manifest(manifest)?;
        let snapshot = snapshot_from(&manifest, blob)?;
        let expected = serde_json::from_slice::<ImportPlan>(expected).map_err(|_| {
            ImportError("invalid import request: the expected plan is not JSON".to_owned())
        })?;
        let (plan, prepared) = pure::rebuild_snapshot(
            &manifest.source,
            &manifest.destination,
            &snapshot,
            &expected,
        )?;
        let (json, bytes) = pack_prepared(&plan, &prepared);
        Ok(packed(json, &bytes))
    })())
}

fn pack_prepared(plan: &ImportPlan, prepared: &[Prepared]) -> (String, Vec<u8>) {
    let mut blob = Vec::new();
    let mut files = Vec::with_capacity(prepared.len());
    for item in prepared {
        // A file whose bytes were not sent is copied by the browser from its
        // own File; what was read (and all of a ZIP) travels through wasm.
        let offset = if item.copy {
            None
        } else {
            let at = blob.len();
            blob.extend_from_slice(&item.bytes);
            Some(at)
        };
        files.push(serde_json::json!({
            "source": item.file.source,
            "destination": item.file.destination,
            "kind": item.file.kind,
            "bytes_offset": offset,
            "bytes_len": offset.map(|_| item.bytes.len()),
        }));
    }
    (
        serde_json::json!({ "plan": plan, "files": files }).to_string(),
        blob,
    )
}

/// Render the report from the plan and the files the browser could not write.
pub fn report_request(plan: &[u8], failures: &[u8]) -> (i32, Vec<u8>) {
    answer((|| {
        let plan = serde_json::from_slice::<ImportPlan>(plan)
            .map_err(|_| ImportError("invalid import request: the plan is not JSON".to_owned()))?;
        let failures = serde_json::from_slice::<Vec<Skip>>(failures).map_err(|_| {
            ImportError("invalid import request: the list of failures is not JSON".to_owned())
        })?;
        let run = pure::finish(&plan, failures);
        Ok(packed(serde_json::json!(run).to_string(), &[]))
    })())
}

#[unsafe(no_mangle)]
pub extern "C" fn pkm_alloc(len: usize) -> *mut u8 {
    let mut buffer = Vec::<u8>::with_capacity(len.max(1));
    let ptr = buffer.as_mut_ptr();
    std::mem::forget(buffer);
    ptr
}

/// # Safety
/// `ptr` and `len` must come from one earlier `pkm_alloc` call in this module.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_free(ptr: *mut u8, len: usize) {
    unsafe {
        drop(Vec::from_raw_parts(ptr, 0, len.max(1)));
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

/// # Safety
/// `manifest_ptr`/`blob_ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_import_suggest(
    manifest_ptr: *const u8,
    manifest_len: usize,
    blob_ptr: *const u8,
    blob_len: usize,
) -> i32 {
    let (status, bytes) = suggest_request(unsafe { input(manifest_ptr, manifest_len) }, unsafe {
        input(blob_ptr, blob_len)
    });
    set_result(bytes);
    status
}

/// # Safety
/// `manifest_ptr`/`blob_ptr` must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_import_preview(
    manifest_ptr: *const u8,
    manifest_len: usize,
    blob_ptr: *const u8,
    blob_len: usize,
) -> i32 {
    let (status, bytes) = preview_request(unsafe { input(manifest_ptr, manifest_len) }, unsafe {
        input(blob_ptr, blob_len)
    });
    set_result(bytes);
    status
}

/// # Safety
/// All three pointers must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_import_prepare(
    manifest_ptr: *const u8,
    manifest_len: usize,
    blob_ptr: *const u8,
    blob_len: usize,
    expected_ptr: *const u8,
    expected_len: usize,
) -> i32 {
    let (status, bytes) = prepare_request(
        unsafe { input(manifest_ptr, manifest_len) },
        unsafe { input(blob_ptr, blob_len) },
        unsafe { input(expected_ptr, expected_len) },
    );
    set_result(bytes);
    status
}

/// # Safety
/// Both pointers must point to `len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn pkm_import_report(
    plan_ptr: *const u8,
    plan_len: usize,
    failures_ptr: *const u8,
    failures_len: usize,
) -> i32 {
    let (status, bytes) = report_request(unsafe { input(plan_ptr, plan_len) }, unsafe {
        input(failures_ptr, failures_len)
    });
    set_result(bytes);
    status
}
