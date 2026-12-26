//! The rows a page keeps here answer as one whole query over the same notes.

use pkm_workflows_web::{kept, query_base, status};
use serde_json::{Value, json};

fn call(entry: fn(&[u8]) -> (i32, String), request: &Value) -> Value {
    let (code, json) = entry(request.to_string().as_bytes());
    assert_eq!(code, status::OK, "{json}");
    serde_json::from_str(&json).unwrap()
}

fn note(path: &str, text: &str) -> Value {
    json!({"path": path, "size": text.len(), "mtime_ms": null, "text": text})
}

const BASE: &str = "views:\n  - type: table\n    name: T\n    groupBy: status\n    order: [file.name, status, file.backlinks]\n";

fn same(notes: &[Value]) {
    let whole = call(
        query_base,
        &json!({"base": BASE, "path": "T.base", "now_ms": 0, "notes": notes}),
    );
    let ask = json!({"base": BASE, "path": "T.base", "now_ms": 0, "ask": {"rows": 100, "properties": true}});
    let answer = call(kept::ask, &ask);
    for part in [
        "total",
        "columns",
        "views",
        "summaries",
        "properties",
        "definition",
    ] {
        assert_eq!(answer[part], whole[part], "{part}");
    }
    let rows = |answer: &Value| -> Vec<Value> {
        let groups = answer["groups"].as_array().unwrap().iter();
        groups
            .map(|group| json!([group["key"], group["rows"]]))
            .collect()
    };
    assert_eq!(rows(&answer), rows(&whole));
    let page = call(
        kept::page,
        &json!({"id": answer["id"], "ask": {"paths": {"from": 0, "count": 100}}}),
    );
    assert_eq!(page["paths"].as_array().unwrap().len(), notes.len());
}

#[test]
fn notes_that_come_change_and_go_are_as_if_asked_at_once() {
    let (a, b, c) = (
        note("A.md", "---\nstatus: open\n---\n[[B]]\n"),
        note("B.md", "---\nstatus: done\ntype: Book\n---\n"),
        note("C.png", ""),
    );
    let update = |files: Value, gone: Value| {
        call(kept::update, &json!({"files": files, "gone": gone}));
    };
    update(json!([a, c]), json!([]));
    update(json!([b]), json!([]));
    same(&[a.clone(), b.clone(), c.clone()]);
    // Changed twice, and one gone, before anybody asked.
    let edited = note("B.md", "---\nstatus: open\n---\n[[A]]\n");
    update(json!([note("B.md", "---\nstatus: x\n---\n")]), json!([]));
    update(json!([edited]), json!(["C.png"]));
    same(&[a.clone(), edited.clone()]);
    // Gone and there again.
    update(json!([]), json!(["A.md"]));
    update(json!([a]), json!([]));
    same(&[a.clone(), edited.clone()]);
    update(json!([note("D.md", "")]), json!([]));
    update(json!([]), json!(["D.md"]));
    same(&[a, edited]);

    update(json!([note("E.md", "---\ntype: Book\n---\n")]), json!([]));
    let source = call(kept::automatic_source, &json!({"view": 1}));
    assert!(source["source"].as_str().unwrap().contains("Book"));
    let gone = call(kept::page, &json!({"id": "none", "ask": {}}));
    assert_eq!(gone, Value::Null);
    let (code, refused) = kept::ask(br#"{"base": "filters: [\n", "ask": {}, "now_ms": 0}"#);
    assert_eq!(code, status::INVALID_REQUEST, "{refused}");
}
