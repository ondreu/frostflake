//! The mermaid editor boundary, native side of the ABI (the same
//! functions `pkm_mermaid.wasm` exports).

use pkm_mermaid_web::{mermaid_edit, mermaid_model};

const NOTE: &str = "# Doc\n\n```mermaid\nflowchart TD\n    A[One] --> B[Two]\n```\n";

#[test]
fn mermaid_model_and_edit_follow_the_host_request() {
    let (code, json) = mermaid_model(NOTE.as_bytes(), b"{}");
    assert_eq!(code, 0);
    let value: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(value["fences"][0]["kind"], "flowchart");
    assert_eq!(
        value["fences"][0]["model"]["nodes"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let request = br#"{"index":0,"operations":[{"op":"relabel_node","id":"A","label":"Uno"}]}"#;
    let (code, json) = mermaid_edit(NOTE.as_bytes(), request);
    assert_eq!(code, 0, "{json}");
    let reply: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(reply["changed"], true);
    let patches = reply["patches"].as_array().unwrap();
    assert_eq!(patches.len(), 1);
    let (start, end) = (
        patches[0]["start_byte"].as_u64().unwrap() as usize,
        patches[0]["end_byte"].as_u64().unwrap() as usize,
    );
    let edited = format!(
        "{}{}{}",
        &NOTE[..start],
        patches[0]["replacement"].as_str().unwrap(),
        &NOTE[end..]
    );
    assert!(edited.contains("A[Uno]"), "{edited}");
    assert!(edited.contains("B[Two]"), "{edited}");

    let (code, _) = mermaid_model(b"\xff", b"{}");
    assert_eq!(code, 3);
}
