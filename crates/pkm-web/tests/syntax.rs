//! The range-scoped syntax export: schema version, stable field order, range
//! scoping, and a byte cap that refuses instead of truncating.

use pkm_web::{status, syntax, syntax_range};

fn export(source: &str, request: &str) -> (i32, String) {
    syntax_range(source.as_bytes(), request.as_bytes())
}

#[test]
fn the_schema_is_versioned_and_the_field_order_is_stable() {
    let (code, json) = export("", "{}");
    assert_eq!(code, status::OK);
    assert_eq!(
        json,
        r#"{"version":1,"nodes":[{"id":0,"node":{"kind":"Document","start":0,"end":0,"parent":null}}]}"#
    );
}

#[test]
fn the_whole_document_matches_the_full_export() {
    let source = "# Heading\n\nA [link](/target) and `code`.\n";
    let (code, ranged) = export(source, "{}");
    assert_eq!(code, status::OK);
    assert_eq!(ranged, syntax(source.as_bytes()).1);
    assert!(ranged.contains("\"version\":1"));
}

#[test]
fn a_range_returns_only_nodes_that_intersect_it() {
    let source = "# Heading\n\nThe second paragraph.\n";
    let start = source.find("second").unwrap();
    let end = source.find("paragraph").unwrap() + "paragraph".len();
    let (code, json) = export(source, &format!(r#"{{"start":{start},"end":{end}}}"#));
    assert_eq!(code, status::OK);
    let value: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(value["version"], 1);
    let nodes = value["nodes"].as_array().unwrap();
    assert!(!nodes.is_empty());
    for node in nodes {
        let node = &node["node"];
        let node_start = node["start"].as_u64().unwrap() as usize;
        let node_end = node["end"].as_u64().unwrap() as usize;
        assert!(node_start <= end && node_end >= start, "{json}");
    }
}

#[test]
fn the_size_cap_refuses_instead_of_truncating() {
    let source = "# Heading\n\nA paragraph with enough text to export.\n";
    let (full, json) = export(source, "{}");
    assert_eq!(full, status::OK);
    let (code, refused) = export(source, &format!(r#"{{"max_bytes":{}}}"#, json.len() - 1));
    assert_eq!(code, status::TOO_LARGE);
    assert_eq!(refused, "");
    let (code, exact) = export(source, &format!(r#"{{"max_bytes":{}}}"#, json.len()));
    assert_eq!(code, status::OK);
    assert_eq!(exact, json);
}

#[test]
fn the_export_is_deterministic_and_ranges_are_consistent() {
    let source = "---\ntitle: Plan\n---\n# Heading\n\nA [link](/target), [[Note|alias]], #tag.\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n";
    let (code, first) = export(source, "{}");
    assert_eq!(code, status::OK);
    let (_, second) = export(source, "{}");
    assert_eq!(first, second, "the export must be deterministic");
    let value: serde_json::Value = serde_json::from_str(&first).unwrap();
    let nodes = value["nodes"].as_array().unwrap();
    let mut previous_start = 0;
    for (index, entry) in nodes.iter().enumerate() {
        assert_eq!(entry["id"], index, "a full export numbers nodes in order");
        let node = &entry["node"];
        let start = node["start"].as_u64().unwrap() as usize;
        let end = node["end"].as_u64().unwrap() as usize;
        assert!(start <= end && end <= source.len());
        assert!(start >= previous_start, "nodes are in source order");
        previous_start = start;
        if let Some(parent) = node["parent"].as_u64() {
            assert!((parent as usize) < index, "a parent precedes its child");
            let parent = &nodes[parent as usize]["node"];
            assert!(parent["start"].as_u64().unwrap() as usize <= start);
            assert!(end <= parent["end"].as_u64().unwrap() as usize);
        }
    }
}

#[test]
fn invalid_ranges_and_requests_are_reported() {
    let source = "Café\n";
    assert_eq!(
        export(source, r#"{"start":2,"end":1}"#).0,
        status::INVALID_RANGE
    );
    assert_eq!(export(source, r#"{"end":999}"#).0, status::INVALID_RANGE);
    assert_eq!(export(source, "not json").0, status::INVALID_REQUEST);
    assert_eq!(syntax_range(&[0xff], b"{}").0, status::INVALID_UTF8);
}
