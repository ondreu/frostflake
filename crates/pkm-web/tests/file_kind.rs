//! The file-kind export gives exactly what `pkm_core::classify` gives.

use pkm_web::{pkm_file_kind, pkm_result_len, pkm_result_ptr, status};
use serde_json::{Value, json};

/// Calls the export with a path and a head, and returns its status and result.
fn file_kind(path: &[u8], head: &[u8]) -> (i32, Vec<u8>) {
    // SAFETY: both slices are valid for their lengths for the whole call.
    let code = unsafe { pkm_file_kind(path.as_ptr(), path.len(), head.as_ptr(), head.len()) };
    // SAFETY: the export has just set the result, which lives until the next call.
    let result = unsafe { std::slice::from_raw_parts(pkm_result_ptr(), pkm_result_len()) };
    (code, result.to_vec())
}

#[test]
fn the_export_gives_the_core_classification() {
    let png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR";
    for (path, head) in [
        ("Photos/Cat.JPG", &png[..]),
        ("Notes/Plan.md", &b"# Plan\n"[..]),
        ("Data/blob", &[0u8, 1, 2][..]),
    ] {
        let (code, json) = file_kind(path.as_bytes(), head);
        assert_eq!(code, status::OK, "{path}");
        let web: Value = serde_json::from_slice(&json).unwrap();
        let native = serde_json::to_value(pkm_core::classify(path, head)).unwrap();
        assert_eq!(web, native, "{path}");
    }
    let (_, json) = file_kind(b"Photos/Cat.JPG", b"\x89PNG\r\n\x1a\n");
    assert_eq!(json, br#"{"kind":"image","mime":"image/png"}"#);
    let (_, json) = file_kind(b"Notes/Plan.md", b"");
    assert_eq!(json, br#"{"kind":"note"}"#);
    assert_eq!(
        serde_json::from_slice::<Value>(&file_kind(b"Notes/Plan.md", b"").1).unwrap(),
        json!({"kind": "note"})
    );
}

#[test]
fn a_path_that_is_not_utf8_is_refused() {
    let (code, json) = file_kind(&[0xFF, b'.', b'p', b'n', b'g'], b"");
    assert_eq!(code, status::INVALID_UTF8);
    assert!(json.is_empty());
}
