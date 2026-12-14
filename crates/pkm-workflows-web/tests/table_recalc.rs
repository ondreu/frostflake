//! (Moved from pkm-web with the lazy workflows split.)
//! Table formula recalculation through the WASM boundary: the golden
//! fixture (shared with scripts/web_core_abi.mjs) and the request errors.

use pkm_workflows_web::{status, table_recalculate};

fn fixture(name: &str) -> String {
    let path = format!(
        "{}/../pkm-core/tests/fixtures/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read_to_string(path).unwrap()
}

#[test]
fn the_fixture_recalculates_to_its_stored_patches() {
    let source = fixture("table_recalc.md");
    let golden: serde_json::Value = serde_json::from_str(&fixture("table_recalc.json")).unwrap();
    let request = serde_json::json!({
        "start": golden["start"],
        "end": golden["end"],
    })
    .to_string();
    let (code, json) = table_recalculate(source.as_bytes(), request.as_bytes());
    assert_eq!(code, status::OK);
    assert_eq!(json, golden["result"].as_str().unwrap());
}

#[test]
fn a_table_without_formulas_gives_no_patches_and_a_bad_range_an_error() {
    let source = "| A | B |\n|---|---|\n| 2 | 4 %% =A2*2 %% |\n";
    let (code, json) = table_recalculate(
        source.as_bytes(),
        format!(r#"{{"start":0,"end":{}}}"#, source.len()).as_bytes(),
    );
    assert_eq!((code, json.as_str()), (status::OK, r#"{"patches":[]}"#));

    let (code, json) = table_recalculate(source.as_bytes(), br#"{"start":0,"end":3}"#);
    assert_eq!(code, status::OK);
    assert!(json.starts_with(r#"{"error":"#), "{json}");
}

#[test]
fn an_invalid_request_is_invalid_request() {
    let source = b"| A |\n|---|\n";
    for request in [&b"{}"[..], b"not json", br#"{"start":0}"#] {
        let (code, json) = table_recalculate(source, request);
        assert_eq!(code, status::INVALID_REQUEST);
        assert_eq!(json, r#"{"code":"invalid_request"}"#);
    }
}

#[test]
fn invalid_utf8_is_invalid_utf8() {
    let (code, json) = table_recalculate(&[0xff, b'|'], br#"{"start":0,"end":1}"#);
    assert_eq!(code, status::INVALID_UTF8);
    assert!(json.is_empty());
}
