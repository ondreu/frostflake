//! The property editor plans its patch through the shared core, not through
//! the frontmatter writer alone. A value of the wrong declared kind must be
//! refused before a byte patch exists; a value of the right kind is written
//! by one patch that leaves every other byte alone.

use serde_json::Value;

const TYPES: &str = r#"{
  "version": 1,
  "types": [
    {
      "name": "Person",
      "folder": "People",
      "template": "Templates/Person.md",
      "properties": [{ "key": "age", "kind": "number" }]
    }
  ]
}"#;

fn note() -> &'static str {
    "\u{feff}---\r\n# owner\r\ntype: Person\r\nage: 41\r\n---\r\nBody\r\n"
}

fn request(set: &str) -> String {
    serde_json::json!({
        "set": serde_json::from_str::<Value>(set).unwrap(),
        "types": TYPES,
    })
    .to_string()
}

fn apply(source: &str, plan: &str) -> String {
    let plan: Value = serde_json::from_str(plan).unwrap();
    let start = plan["start_byte"].as_u64().unwrap() as usize;
    let end = plan["end_byte"].as_u64().unwrap() as usize;
    let mut edited = source.to_owned();
    edited.replace_range(start..end, plan["replacement"].as_str().unwrap());
    edited
}

#[test]
fn a_wrong_kind_property_edit_is_refused_before_any_byte_is_planned() {
    let result =
        pkm_retrieval::metadata::frontmatter_edit_json(note(), &request(r#"{"age":"soon"}"#));
    assert_eq!(result, Err("property_kind_mismatch"));
}

#[test]
fn a_right_kind_property_edit_is_normalized_and_keeps_every_other_byte() {
    // The editor sends text even for a number field; the shared value rule
    // writes it as a number, not as a quoted string.
    let plan = pkm_retrieval::metadata::frontmatter_edit_json(note(), &request(r#"{"age":"42"}"#))
        .unwrap();
    let edited = apply(note(), &plan);
    assert_eq!(edited, note().replace("age: 41", "age: 42"));
    assert!(edited.starts_with('\u{feff}'));
    assert!(edited.contains("# owner\r\n"));
    assert!(edited.ends_with("Body\r\n"));
}
