//! Flowchart corpus round-trips and operations (red first: the crate is
//! written to make these pass).

use pkm_mermaid::{Diagram, DiagramKind, edit_json, edit_note_json, model_json};
use serde_json::{Value, json};

fn apply_patches(source: &str, patches: &[Value]) -> String {
    let mut out = String::new();
    let mut cursor = 0usize;
    for patch in patches {
        let start = patch["start_byte"].as_u64().unwrap() as usize;
        let end = patch["end_byte"].as_u64().unwrap() as usize;
        assert!(
            start >= cursor,
            "patches must be sorted and non-overlapping: {patches:?}"
        );
        assert!(
            end >= start && end <= source.len(),
            "patch out of range: {patch}"
        );
        out.push_str(&source[cursor..start]);
        out.push_str(patch["replacement"].as_str().unwrap());
        cursor = end;
    }
    out.push_str(&source[cursor..]);
    out
}

fn edit(body: &str, operations: Value) -> String {
    let request = json!({ "operations": operations }).to_string();
    let reply: Value = serde_json::from_str(&edit_json(body, &request)).unwrap();
    assert!(reply.get("error").is_none(), "edit failed: {reply}");
    apply_patches(body, reply["patches"].as_array().unwrap())
}

fn edit_patches(body: &str, operations: Value) -> Vec<Value> {
    let request = json!({ "operations": operations }).to_string();
    let reply: Value = serde_json::from_str(&edit_json(body, &request)).unwrap();
    assert!(reply.get("error").is_none(), "edit failed: {reply}");
    reply["patches"].as_array().unwrap().clone()
}

fn edit_error(body: &str, operations: Value) -> Value {
    let request = json!({ "operations": operations }).to_string();
    let reply: Value = serde_json::from_str(&edit_json(body, &request)).unwrap();
    assert!(
        reply.get("error").is_some(),
        "expected an error, got {reply}"
    );
    reply
}

fn model(body: &str) -> Value {
    Diagram::parse(body).to_json()
}

fn nodes(body: &str) -> Vec<Value> {
    model(body)["nodes"].as_array().unwrap().clone()
}

fn edges(body: &str) -> Vec<Value> {
    model(body)["edges"].as_array().unwrap().clone()
}

/// Everything outside the patches is byte-identical to the original.
fn outside_patches_unchanged(original: &str, edited: &str, patches: &[Value]) {
    let mut orig_cursor = 0usize;
    let mut edit_cursor = 0usize;
    for patch in patches {
        let start = patch["start_byte"].as_u64().unwrap() as usize;
        let end = patch["end_byte"].as_u64().unwrap() as usize;
        let replacement = patch["replacement"].as_str().unwrap();
        assert_eq!(
            &edited[edit_cursor..edit_cursor + (start - orig_cursor)],
            &original[orig_cursor..start],
            "bytes before a patch changed"
        );
        edit_cursor += (start - orig_cursor) + replacement.len();
        orig_cursor = end;
    }
    assert_eq!(
        &edited[edit_cursor..],
        &original[orig_cursor..],
        "tail bytes changed"
    );
}

// ---------------------------------------------------------------- corpus

const CORPUS: &[&str] = &[
    // 1: basic directions and a diamond
    "flowchart TD\n    A[Start] --> B{Decision}\n    B -->|Yes| C[End]\n    B -->|No| A\n",
    // 2: legacy graph header, one of every bracket shape
    "graph LR\n    A(Rounded) --> B((Circle))\n    B --> C(((Double)))\n    C --> D[[Subroutine]]\n    D --> E[(Database)]\n    E --> F[/Parallelogram/]\n    F --> G[\\Para alt\\]\n    G --> H[/Trapezoid\\]\n    H --> I[\\Trap alt/]\n    I --> J{{Hexagon}}\n    J --> K>Flag]\n    K --> L([Stadium])\n",
    // 3: the @{ shape: ..., label: ... } form
    "flowchart LR\n    A@{ shape: cylinder, label: \"Database\" }\n    B@{ shape: odd, label: \"Odd one\" }\n    A --> B\n",
    // 4: every arrow kind
    "flowchart TD\n    A --- B\n    A --> C\n    A === D\n    A ==> E\n    A -.-> F\n    A -.- G\n    A --x H\n    A --o I\n    A x--x J\n    A o--o K\n    A <--> L\n    A ~~~ M\n    A -- loose text --> N\n    A2 ===|thick label| B2\n",
    // 5: chained edges, quoted labels with semicolons, entities
    "flowchart TD\n    A[\"one; two\"] --> B[\"#9829; heart\"] --> C[\"a (b) [c]\"]\n    C -.- D[plain]\n",
    // 6: nested subgraphs, subgraph direction, styling lines
    "flowchart TD\n    subgraph Outer[\"Outer group\"]\n        direction LR\n        subgraph Inner[Inner]\n            A[One]\n        end\n        B[Two]\n    end\n    A --> B\n    classDef hot fill:#f96,stroke:#333\n    class A hot\n    style B fill:#09f\n    linkStyle 0 stroke:#f00\n    click A \"https://example.com\" \"Tip\"\n",
    // 7: comments, blank lines, an init directive, an opaque line
    "%%{init: {'theme': 'dark'}}%%\nflowchart TD\n    %% the start\n    A[Start] --> B{Ok?}\n\n    B --> C[Done]\n    this line is not mermaid at all @@@\n    B -->|again| A\n",
    // 8: CRLF line endings
    "flowchart RL\r\n    A[Right] --> B[Left]\r\n    B --> C[End]\r\n",
    // 9: tab indentation
    "flowchart BT\n\tA[Bottom] --> B[Top]\n\tB --> C[End]\n",
    // 10: non-ASCII labels
    "flowchart TD\n    A[Příliš žluťoučký kůň] --> B[Úpěl ďábelských ód 🐎]\n    B --> C[Řetězec]\n",
    // 11: quoted ids with spaces, bare nodes
    "flowchart TD\n    \"node one\"[First] --> \"node two\"\n    Lonely\n    \"node two\" --> Lonely2\n",
    // 12: elk header
    "flowchart elk\n    A --> B\n",
    // 13: a link into a subgraph id
    "flowchart TD\n    subgraph SG[\"Group\"]\n        A[Inside]\n    end\n    B[Outside] --> SG\n    SG --> C[After]\n",
    // 14: frontmatter before the header
    "---\ntitle: Demo\n---\nflowchart TD\n    A --> B\n",
    // 15: semicolon statement separators
    "flowchart TD; A[One] --> B[Two]; B --> C[Three]\n",
];

#[test]
fn flowchart_corpus_round_trips_byte_for_byte() {
    assert!(CORPUS.len() >= 15);
    for body in CORPUS {
        let diagram = Diagram::parse(body);
        assert_eq!(diagram.kind(), DiagramKind::Flowchart, "kind of {body:?}");
        assert_eq!(diagram.print(), *body, "round trip changed {body:?}");
    }
}

#[test]
fn unsupported_diagram_kinds_survive_as_opaque() {
    for body in [
        "classDiagram\n    class Animal\n    Animal <|-- Duck\n    Animal : +int age\n",
        "stateDiagram-v2\n    [*] --> Idle\n    Idle --> [*]\n",
        "gantt\n    title Plan\n    section Work\n    Task :2026-01-01, 3d\n",
        "pie title Pets\n    \"Dogs\" : 40\n    \"Cats\" : 60\n",
    ] {
        let diagram = Diagram::parse(body);
        assert_ne!(diagram.kind(), DiagramKind::Flowchart);
        assert_eq!(diagram.print(), body);
    }
}

#[test]
fn flowchart_model_lists_nodes_edges_subgraphs_and_styles() {
    let body = CORPUS[5];
    let value = model(body);
    let bound = nodes(body);
    let ids: Vec<&str> = bound.iter().map(|n| n["id"].as_str().unwrap()).collect();
    assert!(ids.contains(&"A") && ids.contains(&"B"), "{ids:?}");
    let a = nodes(body).into_iter().find(|n| n["id"] == "A").unwrap();
    assert_eq!(a["label"], "One");
    assert_eq!(a["subgraph"], "Inner");
    let subgraphs = value["subgraphs"].as_array().unwrap();
    assert_eq!(subgraphs.len(), 2, "{value}");
    assert_eq!(subgraphs[0]["id"], "Outer");
    assert_eq!(subgraphs[1]["parent"], "Outer");
    assert_eq!(value["direction"], "TD");
    assert!(!value["class_defs"].as_array().unwrap().is_empty());
    assert!(!value["styles"].as_array().unwrap().is_empty());
    assert!(!value["link_styles"].as_array().unwrap().is_empty());
}

#[test]
fn flowchart_model_reads_shapes_and_arrow_kinds() {
    let bound = nodes(CORPUS[1]);
    let shapes: Vec<&str> = bound.iter().map(|n| n["shape"].as_str().unwrap()).collect();
    for shape in [
        "round",
        "circle",
        "double-circle",
        "subroutine",
        "cylindrical",
        "parallelogram",
        "parallelogram-alt",
        "trapezoid",
        "trapezoid-alt",
        "hexagon",
        "flag",
        "stadium",
    ] {
        assert!(
            shapes.contains(&shape),
            "missing shape {shape} in {shapes:?}"
        );
    }
    let bound = edges(CORPUS[3]);
    let arrows: Vec<&str> = bound.iter().map(|e| e["arrow"].as_str().unwrap()).collect();
    for arrow in [
        "---", "-->", "===", "==>", "-.->", "-.-", "--x", "--o", "x--x", "o--o", "<-->", "~~~",
    ] {
        assert!(
            arrows.contains(&arrow),
            "missing arrow {arrow} in {arrows:?}"
        );
    }
    let loose = bound.iter().find(|e| e["to"] == "N").expect("loose edge");
    assert_eq!(loose["label"], "loose text");
    let thick = bound
        .iter()
        .find(|e| e["from"] == "A2")
        .expect("thick edge");
    assert_eq!(thick["label"], "thick label");
}

#[test]
fn flowchart_model_reads_at_shape_form_and_quoted_special_labels() {
    let body = CORPUS[4];
    let chain = edges(body);
    assert_eq!(chain[0]["from"], "A");
    assert_eq!(chain[1]["from"], "B");
    assert_eq!(chain[1]["to"], "C");
    let a = nodes(body).into_iter().find(|n| n["id"] == "A").unwrap();
    assert_eq!(a["label"], "one; two");
    let cyl = nodes(CORPUS[2])
        .into_iter()
        .find(|n| n["id"] == "A")
        .unwrap();
    assert_eq!(cyl["shape"], "cylindrical");
    assert_eq!(cyl["label"], "Database");
}

// ---------------------------------------------------------------- operations

#[test]
fn add_node_generates_a_stable_unique_id() {
    let body = "flowchart TD\n    A[Start] --> B[End]\n";
    let edited = edit(body, json!([{"op": "add_node", "label": "Middle"}]));
    let added = nodes(&edited)
        .into_iter()
        .find(|n| n["label"] == "Middle")
        .unwrap();
    assert_eq!(added["id"], "n1");
    let edited = edit(
        &edited,
        json!([{"op": "add_node", "label": "Second", "shape": "rhombus"}]),
    );
    let second = nodes(&edited)
        .into_iter()
        .find(|n| n["label"] == "Second")
        .unwrap();
    assert_eq!(second["id"], "n2");
    assert_eq!(second["shape"], "rhombus");
    // The generated id skips ids that already exist.
    let body = "flowchart TD\n    n1[Taken]\n";
    let edited = edit(body, json!([{"op": "add_node", "label": "Fresh"}]));
    assert!(
        nodes(&edited)
            .iter()
            .any(|n| n["id"] == "n2" && n["label"] == "Fresh"),
        "{edited}"
    );
}

#[test]
fn add_and_delete_edge() {
    let body = "flowchart TD\n    A[Start]\n    B[End]\n";
    let edited = edit(
        body,
        json!([
            {"op": "add_edge", "from": "A", "to": "B", "label": "goes", "arrow": "-->"}
        ]),
    );
    let link = edges(&edited)
        .into_iter()
        .find(|e| e["from"] == "A" && e["to"] == "B")
        .unwrap();
    assert_eq!(link["label"], "goes");
    let edited = edit(
        &edited,
        json!([{"op": "delete_edge", "from": "A", "to": "B"}]),
    );
    assert!(edges(&edited).is_empty(), "{edited}");
    // Adding an edge to a new endpoint creates the node implicitly.
    let edited = edit(body, json!([{"op": "add_edge", "from": "A", "to": "C"}]));
    assert!(nodes(&edited).iter().any(|n| n["id"] == "C"), "{edited}");
}

#[test]
fn deleting_an_edge_keeps_its_boxes_and_their_labels() {
    let without = |body: &str, from: &str, to: &str| {
        edit(body, json!([{"op": "delete_edge", "from": from, "to": to}]))
    };
    assert_eq!(
        without(
            "flowchart TD\n    A[Rain barrel] -->|by hose| B[Pump]\n    B --> C\n",
            "A",
            "B"
        ),
        "flowchart TD\n    A[Rain barrel]\n    B[Pump]\n    B --> C\n"
    );
    // A chain falls into its two halves.
    assert_eq!(
        without("flowchart TD\n  A[One] --> B[Two] --> C[Three]\n", "A", "B"),
        "flowchart TD\n  A[One]\n  B[Two] --> C[Three]\n"
    );
    // A bare box stays when only this line names it, and once is enough.
    assert_eq!(
        without("flowchart TD\n  A --> B\n  B --> C\n", "A", "B"),
        "flowchart TD\n  A\n  B --> C\n"
    );
}

#[test]
fn rename_node_rewrites_its_id_everywhere() {
    let body = "flowchart TD\n    start[Start] --> mid{Mid?}\n    mid --> done[Done]\n    start --> done\n";
    let edited = edit(
        body,
        json!([{"op": "rename_node", "id": "mid", "new_id": "check"}]),
    );
    assert!(
        nodes(&edited)
            .iter()
            .any(|n| n["id"] == "check" && n["label"] == "Mid?")
    );
    assert!(!edited.contains("mid"), "{edited}");
    assert_eq!(nodes(&edited).len(), nodes(body).len());
    let error = edit_error(
        body,
        json!([{"op": "rename_node", "id": "mid", "new_id": "done"}]),
    );
    assert_eq!(error["error"], "duplicate_id");
}

#[test]
fn relabel_and_reshape_touch_only_that_line() {
    let body = "flowchart TD\n    A[Alpha] --> B[Beta]\n    B --> C[Gamma]\n";
    let patches = edit_patches(
        body,
        json!([{"op": "relabel_node", "id": "B", "label": "Be; ta ]x["}]),
    );
    let edited = apply_patches(body, &patches);
    outside_patches_unchanged(body, &edited, &patches);
    let b = nodes(&edited).into_iter().find(|n| n["id"] == "B").unwrap();
    assert_eq!(b["label"], "Be; ta ]x[");
    let patches = edit_patches(
        &edited,
        json!([{"op": "reshape_node", "id": "B", "shape": "cylindrical"}]),
    );
    let edited = apply_patches(&edited, &patches);
    let b = nodes(&edited).into_iter().find(|n| n["id"] == "B").unwrap();
    assert_eq!(b["shape"], "cylindrical");
    assert_eq!(b["label"], "Be; ta ]x[");
}

#[test]
fn delete_node_removes_its_edges_too() {
    let body = "flowchart TD\n    A[Start] --> B[Middle]\n    B --> C[End]\n    A --> C\n";
    let edited = edit(body, json!([{"op": "delete_node", "id": "B"}]));
    assert!(!nodes(&edited).iter().any(|n| n["id"] == "B"), "{edited}");
    assert_eq!(edges(&edited).len(), 1);
    assert_eq!(edges(&edited)[0]["from"], "A");
    // A chained line keeps the surviving link.
    let body = "flowchart TD\n    A --> B --> C\n";
    let edited = edit(body, json!([{"op": "delete_node", "id": "B"}]));
    assert_eq!(edges(&edited).len(), 1, "{edited}");
    assert_eq!(edges(&edited)[0]["from"], "A");
    assert_eq!(edges(&edited)[0]["to"], "C");
}

#[test]
fn relabel_retype_and_parallel_edges_by_index() {
    let body = "flowchart TD\n    A --> B\n    A --> B\n";
    let edited = edit(
        body,
        json!([{"op": "relabel_edge", "index": 1, "label": "second"}]),
    );
    let links = edges(&edited);
    assert_eq!(links.len(), 2);
    assert!(links[0]["label"].is_null(), "{links:?}");
    assert_eq!(links[1]["label"], "second");
    let edited = edit(
        &edited,
        json!([{"op": "retype_edge", "from": "A", "to": "B", "index": 0, "arrow": "==>"}]),
    );
    assert_eq!(edges(&edited)[0]["arrow"], "==>");
    let edited = edit(&edited, json!([{"op": "delete_edge", "index": 0}]));
    assert_eq!(edges(&edited).len(), 1);
    assert_eq!(edges(&edited)[0]["label"], "second");
}

#[test]
fn set_direction_and_subgraph_direction() {
    let body =
        "flowchart TD\n    subgraph SG[Group]\n        direction LR\n        A --> B\n    end\n";
    let edited = edit(body, json!([{"op": "set_direction", "direction": "RL"}]));
    assert_eq!(model(&edited)["direction"], "RL");
    let edited = edit(
        &edited,
        json!([
            {"op": "set_direction", "direction": "BT", "subgraph": "SG"}
        ]),
    );
    let sg = model(&edited)["subgraphs"].as_array().unwrap()[0].clone();
    assert_eq!(sg["direction"], "BT");
    let error = edit_error(body, json!([{"op": "set_direction", "direction": "XX"}]));
    assert_eq!(error["error"], "invalid_value");
}

#[test]
fn subgraph_membership_moves() {
    let body =
        "flowchart TD\n    subgraph SG[Group]\n        A[In]\n    end\n    B[Out]\n    A --> B\n";
    let edited = edit(body, json!([{"op": "remove_from_subgraph", "id": "A"}]));
    let a = nodes(&edited).into_iter().find(|n| n["id"] == "A").unwrap();
    assert!(a["subgraph"].is_null(), "{edited}");
    let edited = edit(
        &edited,
        json!([{"op": "add_to_subgraph", "id": "B", "subgraph": "SG"}]),
    );
    let b = nodes(&edited).into_iter().find(|n| n["id"] == "B").unwrap();
    assert_eq!(b["subgraph"], "SG");
    // Round trip still holds after the moves.
    assert_eq!(Diagram::parse(&edited).print(), edited);
}

#[test]
fn create_and_delete_subgraph() {
    let body = "flowchart TD\n    A --> B\n";
    let edited = edit(
        body,
        json!([{"op": "create_subgraph", "label": "New group"}]),
    );
    let sg = model(&edited)["subgraphs"].as_array().unwrap()[0].clone();
    assert_eq!(sg["label"], "New group");
    let edited = edit(
        &edited,
        json!([
            {"op": "add_node", "label": "Inside", "subgraph": sg["id"].as_str().unwrap()},
            {"op": "create_subgraph", "id": "inner", "label": "Inner", "parent": sg["id"].as_str().unwrap()},
        ]),
    );
    let subgraphs = model(&edited)["subgraphs"].as_array().unwrap().clone();
    assert_eq!(subgraphs.len(), 2, "{edited}");
    let edited = edit(
        &edited,
        json!([{"op": "delete_subgraph", "id": sg["id"].as_str().unwrap()}]),
    );
    // Children survive at the outer level; the inner subgraph remains.
    assert!(
        nodes(&edited).iter().any(|n| n["label"] == "Inside"),
        "{edited}"
    );
    assert_eq!(model(&edited)["subgraphs"].as_array().unwrap().len(), 1);
}

#[test]
fn flowchart_operation_errors_are_named() {
    let body = "flowchart TD\n    A --> B\n";
    assert_eq!(
        edit_error(body, json!([{"op": "delete_node", "id": "ZZ"}]))["error"],
        "node_not_found"
    );
    assert_eq!(
        edit_error(body, json!([{"op": "add_node", "id": "A", "label": "dup"}]))["error"],
        "duplicate_id"
    );
    assert_eq!(
        edit_error(
            body,
            json!([{"op": "add_node", "label": "x", "shape": "nope"}])
        )["error"],
        "invalid_value"
    );
    assert_eq!(
        edit_error(body, json!([{"op": "bogus"}]))["error"],
        "invalid_operation"
    );
    // A failing later operation plans nothing.
    let request = json!({"operations": [{"op": "delete_node", "id": "A"}, {"op": "delete_node", "id": "ZZ"}]})
        .to_string();
    let reply: Value = serde_json::from_str(&edit_json(body, &request)).unwrap();
    assert_eq!(reply["error"], "node_not_found");
}

#[test]
fn no_op_edit_is_changed_false_with_no_patches() {
    let body = "flowchart TD\n    A --> B\n";
    let request = json!({"operations": []}).to_string();
    let reply: Value = serde_json::from_str(&edit_json(body, &request)).unwrap();
    assert_eq!(reply["changed"], false);
    assert_eq!(reply["patches"].as_array().unwrap().len(), 0);
    let reply: Value = serde_json::from_str(&edit_json(body, "{}")).unwrap();
    assert_eq!(reply["error"], "invalid_request");
}

#[test]
fn crlf_and_tabs_survive_an_edit() {
    let body = "flowchart TD\r\n\tA[One] --> B[Two]\r\n\tB --> C[Three]\r\n";
    let edited = edit(
        body,
        json!([{"op": "relabel_node", "id": "B", "label": "Dva"}]),
    );
    assert!(
        edited.contains("B[Dva]") && edited.contains("\r\n\t"),
        "{edited:?}"
    );
    assert_eq!(Diagram::parse(&edited).print(), edited);
}

#[test]
fn edit_in_a_three_fence_note_touches_only_that_fence() {
    let note = "# Doc\n\n```mermaid\nflowchart TD\n    A --> B\n```\n\n```python\nprint('x')\n```\n\n```mermaid\nflowchart LR\n    X[One] --> Y[Two]\n```\n\n```mermaid\nsequenceDiagram\n    A->>B: hi\n```\n";
    let fences: Value = serde_json::from_str(&model_json(note, "{}")).unwrap();
    let list = fences["fences"].as_array().unwrap();
    assert_eq!(list.len(), 3, "{fences}");
    assert_eq!(list[0]["kind"], "flowchart");
    assert_eq!(list[2]["kind"], "sequence");
    let request =
        json!({"index": 1, "operations": [{"op": "relabel_node", "id": "X", "label": "Uno"}]})
            .to_string();
    let reply: Value = serde_json::from_str(&edit_note_json(note, &request)).unwrap();
    assert!(reply.get("error").is_none(), "{reply}");
    let patches = reply["patches"].as_array().unwrap().clone();
    let edited = apply_patches(note, &patches);
    outside_patches_unchanged(note, &edited, &patches);
    assert!(edited.contains("X[Uno]"), "{edited}");
    assert!(
        edited.contains("flowchart TD\n    A --> B"),
        "first fence changed:\n{edited}"
    );
    assert!(
        edited.contains("sequenceDiagram\n    A->>B: hi"),
        "third fence changed:\n{edited}"
    );
    // An index past the last fence is named.
    let request = json!({"index": 9, "operations": []}).to_string();
    let reply: Value = serde_json::from_str(&edit_note_json(note, &request)).unwrap();
    assert_eq!(reply["error"], "diagram_not_found");
}

#[test]
fn note_level_model_reports_each_fence_body_span() {
    let note = "Text.\n\n```mermaid\nflowchart TD\n    A --> B\n```\n";
    let fences: Value = serde_json::from_str(&model_json(note, "{}")).unwrap();
    let fence = &fences["fences"][0];
    let (start, end) = (
        fence["body_start_byte"].as_u64().unwrap() as usize,
        fence["body_end_byte"].as_u64().unwrap() as usize,
    );
    assert_eq!(&note[start..end], "flowchart TD\n    A --> B\n");
    assert_eq!(fence["model"]["nodes"].as_array().unwrap().len(), 2);
}
