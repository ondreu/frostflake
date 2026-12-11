//! Sequence diagram corpus round-trips and operations.

use pkm_mermaid::{Diagram, DiagramKind, edit_json};
use serde_json::{Value, json};

fn apply_patches(source: &str, patches: &[Value]) -> String {
    let mut out = String::new();
    let mut cursor = 0usize;
    for patch in patches {
        let start = patch["start_byte"].as_u64().unwrap() as usize;
        let end = patch["end_byte"].as_u64().unwrap() as usize;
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

const CORPUS: &[&str] = &[
    // 1: the basic exchange
    "sequenceDiagram\n    participant A as Alice\n    participant B as Bob\n    A->>B: Hello Bob!\n    B-->>A: Hi Alice!\n",
    // 2: every arrow form
    "sequenceDiagram\n    A->B: solid\n    A-->B: dotted\n    A->>B: solid arrow\n    A-->>B: dotted arrow\n    A-xB: lost\n    A--xB: lost dotted\n    A-)B: async\n    A--+)B: async dotted\n    autonumber\n",
    // 3: notes, all three positions
    "sequenceDiagram\n    participant A\n    participant B\n    Note right of A: A note\n    Note left of B: lefty\n    Note over A,B: over both\n    Note over A: just A\n",
    // 4: activations, standalone and inline
    "sequenceDiagram\n    Alice->>Bob: Authentication Request\n    Bob-->Alice: Authentication Response\n    activate Bob\n    Bob->>Alice: ok\n    deactivate Bob\n    Alice->>+Bob: again\n    Bob-->>-Alice: done\n",
    // 5: loop, alt/else, opt
    "sequenceDiagram\n    loop Healthcheck\n        Alice->>Bob: ping\n        Bob-->>Alice: pong\n    end\n    alt happy path\n        Alice->>Bob: go\n    else sad path\n        Alice->>Bob: stop\n    end\n    opt optional step\n        Alice->>Bob: maybe\n    end\n",
    // 6: par/and, critical/option, break, rect
    "sequenceDiagram\n    par branch one\n        A->>B: one\n    and branch two\n        A->>C: two\n    end\n    critical Do it\n        A->>B: go\n    option retry later\n        A->>B: again\n    end\n    break when off\n        A->>B: never\n    end\n    rect rgb(0, 255, 0)\n        A->>B: shaded\n    end\n",
    // 7: actors, create, destroy, box
    "sequenceDiagram\n    actor User\n    User->>System: act\n    create participant Temp\n    User->>Temp: make\n    destroy Temp\n    box Ensemble\n        participant X\n        participant Y\n    end\n    X->>Y: inside\n",
    // 8: self messages, text with colons and semicolons
    "sequenceDiagram\n    A->>A: loop: again; and again\n    A-->>B: see http://x.test/a:b\n    B-->>A: reply: done!\n",
    // 9: CRLF
    "sequenceDiagram\r\n    A->>B: one\r\n    B-->>A: two\r\n",
    // 10: tabs and a comment
    "sequenceDiagram\n\t%% a comment\n\tA->>B: tabbed\n\tB-->>A: done\n",
    // 11: quoted participant names
    "sequenceDiagram\n    participant \"Alice L.\" as AL\n    AL->>\"Bob S.\": hi\n",
    // 12: nested blocks
    "sequenceDiagram\n    loop outer\n        alt inner\n            A->>B: x\n        else other\n            A->>B: y\n        end\n    end\n",
];

#[test]
fn sequence_corpus_round_trips_byte_for_byte() {
    assert!(CORPUS.len() >= 10);
    for body in CORPUS {
        let diagram = Diagram::parse(body);
        assert_eq!(diagram.kind(), DiagramKind::Sequence, "kind of {body:?}");
        assert_eq!(diagram.print(), *body, "round trip changed {body:?}");
    }
}

#[test]
fn sequence_model_lists_participants_messages_notes_and_blocks() {
    let value = model(CORPUS[0]);
    let participants = value["participants"].as_array().unwrap();
    assert_eq!(participants.len(), 2, "{value}");
    assert_eq!(participants[0]["id"], "A");
    assert_eq!(participants[0]["alias"], "Alice");
    assert_eq!(participants[1]["alias"], "Bob");
    let messages = value["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_eq!(messages[0]["from"], "A");
    assert_eq!(messages[0]["to"], "B");
    assert_eq!(messages[0]["arrow"], "->>");
    assert_eq!(messages[0]["text"], "Hello Bob!");

    let bound = model(CORPUS[1]);
    let arrows: Vec<&str> = bound["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|message| message["arrow"].as_str().unwrap())
        .collect();
    for arrow in ["->", "-->", "->>", "-->>", "-x", "--x", "-)", "--+)"] {
        assert!(
            arrows.contains(&arrow),
            "missing arrow {arrow} in {arrows:?}"
        );
    }

    let value = model(CORPUS[2]);
    let notes = value["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 4, "{value}");
    assert_eq!(notes[0]["position"], "right");
    assert_eq!(notes[2]["position"], "over");
    assert_eq!(notes[2]["participants"], json!(["A", "B"]));

    let value = model(CORPUS[4]);
    let blocks = value["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 3, "{value}");
    let kinds: Vec<&str> = blocks
        .iter()
        .map(|block| block["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["loop", "alt", "opt"]);
    assert_eq!(blocks[0]["label"], "Healthcheck");
}

#[test]
fn sequence_add_participant_actor_and_rename_alias() {
    let body = "sequenceDiagram\n    A->>B: hi\n";
    let edited = edit(body, json!([{"op": "add_participant", "id": "C"}]));
    let participants = model(&edited)["participants"].as_array().unwrap().clone();
    assert!(participants.iter().any(|p| p["id"] == "C"), "{edited}");
    let edited = edit(
        body,
        json!([{"op": "add_actor", "id": "U", "alias": "User"}]),
    );
    let actor = model(&edited);
    let actor = actor["participants"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == "U")
        .unwrap()
        .clone();
    assert_eq!(actor["kind"], "actor");
    assert_eq!(actor["alias"], "User");
    // A participant with no id gets P1, P2, ... skipping used ids.
    let edited = edit(body, json!([{"op": "add_participant", "alias": "Carol"}]));
    let carol = model(&edited);
    let carol = carol["participants"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["alias"] == "Carol")
        .unwrap()
        .clone();
    assert_eq!(carol["id"], "P1");

    let body = "sequenceDiagram\n    participant A as Alice\n    A->>B: hi\n";
    let edited = edit(
        body,
        json!([{"op": "rename_participant", "id": "A", "alias": "Alicia"}]),
    );
    assert_eq!(
        model(&edited)["participants"].as_array().unwrap()[0]["alias"],
        "Alicia"
    );
    assert_eq!(Diagram::parse(&edited).print(), edited);
}

#[test]
fn sequence_delete_participant_removes_its_messages() {
    let body = "sequenceDiagram\n    participant A\n    participant B\n    A->>B: one\n    B-->>A: two\n    A->>C: three\n";
    let edited = edit(body, json!([{"op": "delete_participant", "id": "B"}]));
    let value = model(&edited);
    let participants = value["participants"].as_array().unwrap();
    assert!(!participants.iter().any(|p| p["id"] == "B"), "{edited}");
    let messages = value["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 1, "{edited}");
    assert_eq!(messages[0]["to"], "C");
}

#[test]
fn sequence_reorder_participants() {
    let body =
        "sequenceDiagram\n    participant A\n    participant B\n    participant C\n    A->>B: hi\n";
    let edited = edit(
        body,
        json!([{"op": "reorder_participant", "id": "C", "to_index": 0}]),
    );
    let bound = model(&edited);
    let ids: Vec<&str> = bound["participants"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["C", "A", "B"], "{edited}");
}

#[test]
fn sequence_add_edit_delete_and_move_message() {
    let body = "sequenceDiagram\n    A->>B: first\n    B-->>A: second\n";
    let edited = edit(
        body,
        json!([
            {"op": "add_message", "from": "A", "to": "B", "text": "third", "arrow": "-->>"}
        ]),
    );
    let messages = model(&edited)["messages"].as_array().unwrap().clone();
    assert_eq!(messages.len(), 3);
    assert_eq!(messages[2]["text"], "third");
    assert_eq!(messages[2]["arrow"], "-->>");

    let edited = edit(
        &edited,
        json!([{"op": "edit_message", "index": 0, "text": "uno"}]),
    );
    assert_eq!(
        model(&edited)["messages"].as_array().unwrap()[0]["text"],
        "uno"
    );
    let edited = edit(
        &edited,
        json!([{"op": "edit_message", "index": 0, "arrow": "->"}]),
    );
    assert_eq!(
        model(&edited)["messages"].as_array().unwrap()[0]["arrow"],
        "->"
    );
    let edited = edit(
        &edited,
        json!([{"op": "move_message", "index": 2, "to_index": 0}]),
    );
    let bound = model(&edited);
    let texts: Vec<&str> = bound["messages"]
        .as_array()
        .unwrap()
        .iter()
        .map(|message| message["text"].as_str().unwrap())
        .collect();
    assert_eq!(texts, ["third", "uno", "second"], "{edited}");
    let edited = edit(&edited, json!([{"op": "delete_message", "index": 1}]));
    assert_eq!(model(&edited)["messages"].as_array().unwrap().len(), 2);
}

#[test]
fn sequence_notes_add_edit_delete() {
    let body = "sequenceDiagram\n    A->>B: hi\n";
    let edited = edit(
        body,
        json!([
            {"op": "add_note", "position": "right", "participant": "A", "text": "remember"}
        ]),
    );
    let notes = model(&edited)["notes"].as_array().unwrap().clone();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0]["text"], "remember");
    let edited = edit(
        &edited,
        json!([{"op": "edit_note", "index": 0, "text": "changed"}]),
    );
    assert_eq!(
        model(&edited)["notes"].as_array().unwrap()[0]["text"],
        "changed"
    );
    let edited = edit(&edited, json!([{"op": "delete_note", "index": 0}]));
    assert!(
        model(&edited)["notes"].as_array().unwrap().is_empty(),
        "{edited}"
    );
}

#[test]
fn sequence_activations_add_and_delete() {
    let body = "sequenceDiagram\n    A->>B: hi\n";
    let edited = edit(body, json!([{"op": "add_activation", "participant": "B"}]));
    assert!(edited.contains("activate B"), "{edited}");
    let edited = edit(
        &edited,
        json!([{"op": "delete_activation", "participant": "B"}]),
    );
    assert!(!edited.contains("activate B"), "{edited}");
}

#[test]
fn sequence_blocks_add_delete_and_edit_condition() {
    let body = "sequenceDiagram\n    A->>B: hi\n";
    let edited = edit(
        body,
        json!([
            {"op": "add_block", "kind": "loop", "label": "Retry", "after_index": 0}
        ]),
    );
    let blocks = model(&edited)["blocks"].as_array().unwrap().clone();
    assert_eq!(blocks.len(), 1, "{edited}");
    assert_eq!(blocks[0]["kind"], "loop");
    assert_eq!(blocks[0]["label"], "Retry");
    let edited = edit(
        &edited,
        json!([{"op": "edit_block", "index": 0, "label": "Try again"}]),
    );
    assert_eq!(
        model(&edited)["blocks"].as_array().unwrap()[0]["label"],
        "Try again"
    );
    let edited = edit(&edited, json!([{"op": "delete_block", "index": 0}]));
    assert!(
        model(&edited)["blocks"].as_array().unwrap().is_empty(),
        "{edited}"
    );
    // The message that was inside the block survives.
    assert!(edited.contains("A->>B: hi"), "{edited}");
}

#[test]
fn sequence_alt_else_condition_edits() {
    let body = CORPUS[4];
    let edited = edit(
        body,
        json!([{"op": "edit_block", "index": 1, "label": "fine path"}]),
    );
    let blocks = model(&edited)["blocks"].as_array().unwrap().clone();
    assert_eq!(blocks[1]["label"], "fine path");
    assert!(edited.contains("else sad path"), "{edited}");
}

#[test]
fn sequence_operation_errors_are_named() {
    let body = "sequenceDiagram\n    A->>B: hi\n";
    assert_eq!(
        edit_error(body, json!([{"op": "delete_participant", "id": "ZZ"}]))["error"],
        "participant_not_found"
    );
    assert_eq!(
        edit_error(
            body,
            json!([{"op": "edit_message", "index": 9, "text": "x"}])
        )["error"],
        "message_not_found"
    );
    assert_eq!(
        edit_error(body, json!([{"op": "add_participant", "id": "A"}]))["error"],
        "duplicate_id"
    );
    assert_eq!(
        edit_error(
            body,
            json!([{"op": "add_block", "kind": "weird", "label": "x"}])
        )["error"],
        "invalid_value"
    );
    assert_eq!(
        edit_error(body, json!([{"op": "bogus"}]))["error"],
        "invalid_operation"
    );
}

#[test]
fn sequence_crlf_and_tabs_survive_an_edit() {
    let body = "sequenceDiagram\r\n\tA->>B: one\r\n\tB-->>A: two\r\n";
    let edited = edit(
        body,
        json!([{"op": "edit_message", "index": 1, "text": "dos"}]),
    );
    assert!(edited.contains("\r\n\tB-->>A: dos\r\n"), "{edited:?}");
    assert_eq!(Diagram::parse(&edited).print(), edited);
}

#[test]
fn sequence_arrow_without_text_edits_cleanly() {
    let body = "sequenceDiagram\n    A->>\n    B-->>A:\n";
    let edited = edit(
        body,
        json!([{"op": "edit_message", "index": 0, "text": "now"}]),
    );
    assert_eq!(
        model(&edited)["messages"].as_array().unwrap()[0]["text"],
        "now"
    );
    assert_eq!(Diagram::parse(&edited).print(), edited);
}
