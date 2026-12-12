//! The shared rename planner the browser host calls: exact byte edits, once.
use pkm_retrieval::tags::{tag_notes_json, tag_rename_plan_json};

#[test]
fn a_planned_subtree_rename_returns_exact_byte_edits() {
    // A raw string with two hashes: `#project` inside the JSON cannot close it.
    let request = r##"{"notes":[
      {"path":"A.md","source":"---\ntags: [project/alpha]\n---\n#project/design\n","revision":"r1"},
      {"path":"B.md","source":"Nothing here.\n","revision":"r2"},
      {"path":"C.md","source":"#project/other\n","revision":"r3"}
    ],"from":"project","to":"work"}"##;
    let json = tag_rename_plan_json(request).expect("the plan is valid");
    let plan: serde_json::Value = serde_json::from_str(&json).unwrap();
    let updates = plan["updates"].as_array().unwrap();
    assert_eq!(updates.len(), 3, "{json}");
    assert_eq!(updates[0]["path"], "A.md");
    assert_eq!(updates[0]["expected_revision"], "r1");
    assert_eq!(updates[2]["path"], "C.md");
    assert_eq!(plan["skipped"].as_array().unwrap().len(), 0);
    assert_eq!(plan["plan"].as_str().unwrap().len(), 32);

    // Applying the two edits in reverse keeps every other byte exactly.
    let source = "---\ntags: [project/alpha]\n---\n#project/design\n";
    let mut bytes = source.as_bytes().to_vec();
    for edit in updates.iter().rev() {
        if edit["path"] != "A.md" {
            continue;
        }
        let start = edit["start_byte"].as_u64().unwrap() as usize;
        let end = edit["end_byte"].as_u64().unwrap() as usize;
        let replacement = edit["replacement"].as_str().unwrap().as_bytes();
        bytes.splice(start..end, replacement.iter().copied());
    }
    assert_eq!(
        String::from_utf8(bytes).unwrap(),
        "---\ntags: [work/alpha]\n---\n#work/design\n"
    );
}

#[test]
fn a_parent_tag_lists_descendant_notes_only() {
    let request = r##"{"notes":[
      {"path":"A.md","source":"#research/source\n"},
      {"path":"B.md","source":"the word research in prose\n"}
    ],"tag":"research"}"##;
    let plan: serde_json::Value = serde_json::from_str(&tag_notes_json(request).unwrap()).unwrap();
    assert_eq!(plan["paths"].as_array().unwrap().len(), 1);
    assert_eq!(plan["paths"][0], "A.md");
}

#[test]
fn an_invalid_target_is_reported_without_writing() {
    let request = r##"{"notes":[{"path":"A.md","source":"#a\n","revision":"r"}],"from":"a","to":"two words"}"##;
    assert!(tag_rename_plan_json(request).is_err());
}
