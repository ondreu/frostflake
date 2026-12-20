//! Obsidian-shaped canvas files (tab layout, one object per line, plugin
//! keys, CRLF, non-ASCII, another tool's pretty print) through the canvas
//! planner: nothing changes when nothing is asked, and a card move or a
//! connection drawn in the canvas editor changes only its own bytes.

use pkm_core::canvas::{CanvasOp, CardEdit, NewEdge, Side, plan_changes};
use serde_json::Value;

const FIXTURES: &[(&str, &str, &str)] = &[
    // (file, a card to move, a second card to connect it to)
    (
        "project-board.canvas",
        "aabbccddeeff0011",
        "1122334455667788",
    ),
    (
        "research-map.canvas",
        "3c4d5e6f7a8b9cad",
        "1a2b3c4d5e6f7a8b",
    ),
    ("plugin-keys.canvas", "8888888888888888", "7777777777777777"),
    (
        "crlf-unicode.canvas",
        "5e6f708192a3b4c5",
        "4d5e6f708192a3b4",
    ),
    ("pretty-printed.canvas", "n2", "n1"),
];

fn fixture(name: &str) -> String {
    let path = format!(
        "{}/tests/fixtures/canvas/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read_to_string(&path).unwrap_or_else(|error| panic!("{path}: {error}"))
}

fn apply(source: &str, ops: &[CanvasOp]) -> String {
    match plan_changes(source, ops).expect("plans") {
        None => source.to_owned(),
        Some(patch) => format!(
            "{}{}{}",
            &source[..patch.start],
            patch.replacement,
            &source[patch.end..]
        ),
    }
}

fn node<'a>(value: &'a Value, id: &str) -> &'a Value {
    value["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|node| node["id"] == id)
        .unwrap()
}

/// The byte span of the object that holds `"id": "<id>"` in `source`.
fn object_span(source: &str, id: &str) -> (usize, usize) {
    let compact = format!("\"id\":\"{id}\"");
    let spaced = format!("\"id\": \"{id}\"");
    let at = source
        .find(&compact)
        .or_else(|| source.find(&spaced))
        .expect("id in file");
    let start = source[..at].rfind('{').unwrap();
    let mut depth = 0;
    for (offset, byte) in source[start..].bytes().enumerate() {
        match byte {
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return (start, start + offset + 1);
                }
            }
            _ => {}
        }
    }
    panic!("unclosed object");
}

#[test]
fn obsidian_files_are_byte_exact_when_nothing_changes() {
    for (name, card, _) in FIXTURES {
        let source = fixture(name);
        assert_eq!(plan_changes(&source, &[]).unwrap(), None, "{name}: no ops");
        let value: Value = serde_json::from_str(&source).unwrap();
        let x = node(&value, card)["x"].as_f64().unwrap();
        let same = CanvasOp::Edit {
            id: (*card).to_owned(),
            edit: CardEdit {
                x: Some(x),
                ..CardEdit::default()
            },
        };
        assert_eq!(
            plan_changes(&source, &[same]).unwrap(),
            None,
            "{name}: same x"
        );
        let still = CanvasOp::Move {
            ids: vec![(*card).to_owned()],
            dx: 0.0,
            dy: 0.0,
        };
        assert_eq!(
            plan_changes(&source, &[still]).unwrap(),
            None,
            "{name}: zero move"
        );
    }
}

#[test]
fn moving_one_card_changes_only_its_position() {
    for (name, card, _) in FIXTURES {
        let source = fixture(name);
        let before: Value = serde_json::from_str(&source).unwrap();
        let op = CanvasOp::Move {
            ids: vec![(*card).to_owned()],
            dx: 40.0,
            dy: 20.0,
        };
        let patch = plan_changes(&source, std::slice::from_ref(&op))
            .unwrap()
            .expect("a patch");
        let (start, end) = object_span(&source, card);
        assert!(
            patch.start >= start && patch.end <= end,
            "{name}: the patch stays inside the card"
        );
        let after_text = apply(&source, &[op]);
        let after: Value = serde_json::from_str(&after_text).unwrap();
        let mut expected = before.clone();
        let moved = expected["nodes"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|node| node["id"] == *card)
            .unwrap();
        let shift = |value: &Value, by: f64| Value::from(value.as_f64().unwrap() + by);
        moved["x"] = shift(&before_value(&before, card, "x"), 40.0);
        moved["y"] = shift(&before_value(&before, card, "y"), 20.0);
        assert_eq!(
            normalize(&after),
            normalize(&expected),
            "{name}: only x and y moved"
        );
        // Everything outside the card's object is the same bytes.
        let (_, after_end) = object_span(&after_text, card);
        assert_eq!(
            &after_text[..start],
            &source[..start],
            "{name}: bytes before"
        );
        assert_eq!(
            &after_text[after_end..],
            &source[end..],
            "{name}: bytes after"
        );
    }
}

fn before_value(value: &Value, id: &str, key: &str) -> Value {
    node(value, id)[key].clone()
}

/// Numbers compared as numbers (40 and 40.0 are one position).
fn normalize(value: &Value) -> Value {
    match value {
        Value::Number(number) => Value::from(number.as_f64().unwrap()),
        Value::Array(items) => Value::Array(items.iter().map(normalize).collect()),
        Value::Object(map) => {
            Value::Object(map.iter().map(|(k, v)| (k.clone(), normalize(v))).collect())
        }
        other => other.clone(),
    }
}

#[test]
fn a_drawn_connection_stores_its_sides_and_keeps_the_rest() {
    for (name, from, to) in FIXTURES {
        let source = fixture(name);
        let op = CanvasOp::Connect {
            edge: NewEdge {
                id: "c0ffee00c0ffee00".to_owned(),
                from_node: (*from).to_owned(),
                to_node: (*to).to_owned(),
                from_side: Some(Side::Bottom),
                to_side: Some(Side::Top),
                from_end: None,
                to_end: None,
                label: None,
                color: None,
            },
        };
        let after_text = apply(&source, &[op]);
        let after: Value = serde_json::from_str(&after_text).unwrap();
        let before: Value = serde_json::from_str(&source).unwrap();
        let edge = after["edges"].as_array().unwrap().last().unwrap();
        assert_eq!(edge["fromSide"], "bottom", "{name}");
        assert_eq!(edge["toSide"], "top", "{name}");
        assert_eq!(after["nodes"], before["nodes"], "{name}: nodes untouched");
        let old_edges = before["edges"].as_array().unwrap();
        assert_eq!(
            &after["edges"].as_array().unwrap()[..old_edges.len()],
            old_edges.as_slice(),
            "{name}"
        );
        // The line ending of the file is kept.
        assert_eq!(
            after_text.contains("\r\n"),
            source.contains("\r\n"),
            "{name}: line endings"
        );
        assert!(
            after_text.matches('\n').count() > source.matches('\n').count(),
            "{name}: one more line"
        );
        // Unknown keys survive byte for byte.
        for key in [
            "styleAttributes",
            "portalToFile",
            "metadata",
            "custom",
            "background",
        ] {
            assert_eq!(
                after_text.matches(key).count(),
                source.matches(key).count(),
                "{name}: {key}"
            );
        }
    }
}
