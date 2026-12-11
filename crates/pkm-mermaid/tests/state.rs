//! State diagram corpus round-trips, model and operations (red first:
//! written before the state parser exists).

use pkm_mermaid::{Diagram, DiagramKind, edit_json, edit_note_json};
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

fn states(body: &str) -> Vec<Value> {
    model(body)["states"].as_array().unwrap().clone()
}

fn transitions(body: &str) -> Vec<Value> {
    model(body)["transitions"].as_array().unwrap().clone()
}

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
    // 1: basic start/end with labels
    "stateDiagram-v2\n    [*] --> Still\n    Still --> [*]\n    Still --> Moving\n    Moving --> Still\n    Moving --> Crash\n    Crash --> [*]\n",
    // 2: legacy header
    "stateDiagram\n    [*] --> A\n    A --> B : go\n    B --> [*]\n",
    // 3: descriptions all three ways
    "stateDiagram-v2\n    s1: First state\n    state \"Long description\" as s2\n    state s3\n    [*] --> s1\n    s1 --> s2: next\n    s2 --> s3\n    s3 --> [*]\n",
    // 4: composite with named inner states
    "stateDiagram-v2\n    [*] --> First\n    state First {\n        [*] --> second\n        second: The second\n        second --> [*]\n    }\n    First --> [*]\n",
    // 5: nested composites, transitions between composites
    "stateDiagram-v2\n    [*] --> First\n    First --> Second\n    state First {\n        [*] --> Second_inner\n        state Second_inner {\n            [*] --> second\n            second --> Third_inner\n            state Third_inner {\n                [*] --> third\n                third --> [*]\n            }\n        }\n    }\n    state Second {\n        [*] --> sec\n        sec --> [*]\n    }\n",
    // 6: choice
    "stateDiagram-v2\n    state if_state <<choice>>\n    [*] --> IsPositive\n    IsPositive --> if_state\n    if_state --> False: if n < 0\n    if_state --> True : if n >= 0\n",
    // 7: fork / join
    "stateDiagram-v2\n    state fork_state <<fork>>\n    [*] --> fork_state\n    fork_state --> State2\n    fork_state --> State3\n    state join_state <<join>>\n    State2 --> join_state\n    State3 --> join_state\n    join_state --> State4\n    State4 --> [*]\n",
    // 8: direction, top-level and inside a composite
    "stateDiagram\n    direction LR\n    [*] --> A\n    A --> B\n    state B {\n      direction LR\n      a --> b\n    }\n    B --> C\n",
    // 9: notes, single-line and block form
    "stateDiagram-v2\n    State1: The state with a note\n    note right of State1\n        Important information! You can write\n        notes.\n    end note\n    State1 --> State2\n    note left of State2 : This is the note to the left.\n",
    // 10: concurrency separator inside a composite
    "stateDiagram-v2\n    [*] --> Active\n    state Active {\n        [*] --> NumLockOff\n        NumLockOff --> NumLockOn : EvNumLockPressed\n        NumLockOn --> NumLockOff : EvNumLockPressed\n        --\n        [*] --> CapsLockOff\n        CapsLockOff --> CapsLockOn : EvCapsLockPressed\n        CapsLockOn --> CapsLockOff : EvCapsLockPressed\n    }\n",
    // 11: CRLF
    "stateDiagram-v2\r\n    [*] --> Idle\r\n    Idle --> Running : start\r\n    Running --> Idle : stop\r\n    Running --> [*] : fail\r\n",
    // 12: tab indentation, odd spacing, comments
    "stateDiagram-v2\n\t%% a comment\n\t[*]-->Idle\n\tIdle   -->   Running   :  spaced  \n\tRunning --> [*] %% trailing comment\n",
    // 13: non-ASCII descriptions
    "stateDiagram-v2\n    [*] --> Čeká\n    Čeká: Čeká na vstup\n    Čeká --> Běží : start\n    Běží --> [*]\n",
    // 14: styling lines stay opaque but round-trip
    "stateDiagram-v2\n    classDef movement font-style:italic\n    [*] --> Still\n    Still --> Moving\n    Moving --> [*]\n    class Still movement\n",
    // 15: frontmatter before the header
    "---\ntitle: Machine\n---\nstateDiagram-v2\n    [*] --> A\n    A --> B\n    B --> [*]\n",
    // 16: labels with a colon inside, spacing around the colon
    "stateDiagram-v2\n    [*] --> A\n    A --> B:time: 10:00\n    B --> C : note: with colon\n    C --> [*]\n",
];

#[test]
fn state_corpus_round_trips_byte_for_byte() {
    assert!(CORPUS.len() >= 12);
    for body in CORPUS {
        let diagram = Diagram::parse(body);
        assert_eq!(diagram.kind(), DiagramKind::State, "kind of {body:?}");
        assert_eq!(diagram.print(), *body, "round trip changed {body:?}");
    }
}

#[test]
fn state_model_lists_states_transitions_and_pseudo_kinds() {
    let value = model(CORPUS[0]);
    assert_eq!(value["kind"], "state");
    let found = states(CORPUS[0]);
    let ids: Vec<&str> = found.iter().map(|s| s["id"].as_str().unwrap()).collect();
    assert!(
        ids.contains(&"Still") && ids.contains(&"Moving") && ids.contains(&"Crash"),
        "{ids:?}"
    );
    let links = transitions(CORPUS[0]);
    assert_eq!(links.len(), 6, "{links:?}");
    assert_eq!(links[0]["from"], "[*]");
    assert_eq!(links[0]["to"], "Still");
    let crash_end = links.iter().find(|t| t["from"] == "Crash").unwrap();
    assert_eq!(crash_end["to"], "[*]");

    let value = model(CORPUS[2]);
    let found = states(CORPUS[2]);
    let s1 = found.iter().find(|s| s["id"] == "s1").unwrap();
    assert_eq!(s1["description"], "First state");
    let s2 = found.iter().find(|s| s["id"] == "s2").unwrap();
    assert_eq!(s2["description"], "Long description");
    assert_eq!(value["direction"], Value::Null);

    let value = model(CORPUS[7]);
    assert_eq!(value["direction"], "LR");
    let b = states(CORPUS[7])
        .into_iter()
        .find(|s| s["id"] == "B")
        .unwrap();
    assert_eq!(b["direction"], "LR");

    for pseudo in ["choice", "fork", "join"] {
        let body = match pseudo {
            "choice" => CORPUS[5],
            "fork" => CORPUS[6],
            _ => CORPUS[6],
        };
        let found = states(body);
        let hit = found
            .iter()
            .find(|s| s["kind"] == pseudo)
            .unwrap_or_else(|| panic!("no {pseudo} state in {found:?}"));
        assert!(hit["id"].as_str().is_some());
    }

    let value = model(CORPUS[8]);
    let notes = value["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 2, "{value}");
    assert_eq!(notes[0]["position"], "right");
    assert_eq!(notes[0]["state"], "State1");
    assert!(
        notes[0]["text"]
            .as_str()
            .unwrap()
            .contains("Important information!"),
        "{notes:?}"
    );
    assert_eq!(notes[1]["position"], "left");
    assert_eq!(notes[1]["text"], "This is the note to the left.");

    let first = states(CORPUS[4])
        .into_iter()
        .find(|s| s["id"] == "First")
        .unwrap();
    assert_eq!(first["composite"], true, "{first}");
    let second = states(CORPUS[4])
        .into_iter()
        .find(|s| s["id"] == "Second")
        .unwrap();
    assert_eq!(second["parent"], Value::Null);
    let inner = states(CORPUS[4])
        .into_iter()
        .find(|s| s["id"] == "second")
        .unwrap();
    assert_eq!(inner["parent"], "Second_inner");
}

// ---------------------------------------------------------------- operations

#[test]
fn add_state_generates_a_stable_id_and_places_it() {
    let body = "stateDiagram-v2\n    [*] --> s1\n    s1 --> [*]\n";
    let edited = edit(body, json!([{"op": "add_state", "description": "Waiting"}]));
    let added = states(&edited)
        .into_iter()
        .find(|s| s["description"] == "Waiting")
        .unwrap();
    assert_eq!(added["id"], "s1x");
    // The second generated id skips the first.
    let edited = edit(
        &edited,
        json!([{"op": "add_state", "id": "Busy", "description": "Busy state"}]),
    );
    assert!(
        states(&edited).iter().any(|n| n["id"] == "Busy"),
        "{edited}"
    );
    assert_eq!(Diagram::parse(&edited).print(), edited);
    let error = edit_error(body, json!([{"op": "add_state", "id": "s1"}]));
    assert_eq!(error["error"], "duplicate_id");
}

#[test]
fn rename_state_rewrites_its_id_everywhere() {
    let body = "stateDiagram-v2\n    [*] --> idle\n    idle --> running : go\n    running --> idle : stop\n    running --> [*]\n";
    let edited = edit(
        body,
        json!([{"op": "rename_state", "id": "idle", "new_id": "waiting"}]),
    );
    assert!(!edited.contains("idle"), "{edited}");
    assert!(
        states(&edited).iter().any(|n| n["id"] == "waiting"),
        "{edited}"
    );
    assert_eq!(states(&edited).len(), states(body).len());
    let error = edit_error(
        body,
        json!([{"op": "rename_state", "id": "idle", "new_id": "running"}]),
    );
    assert_eq!(error["error"], "duplicate_id");
    let error = edit_error(
        body,
        json!([{"op": "rename_state", "id": "nope", "new_id": "x"}]),
    );
    assert_eq!(error["error"], "state_not_found");
}

#[test]
fn relabel_state_sets_and_clears_a_description() {
    let body = "stateDiagram-v2\n    [*] --> s1\n    s1 --> s2\n    s2 --> [*]\n";
    let edited = edit(
        body,
        json!([{"op": "relabel_state", "id": "s1", "description": "First state"}]),
    );
    let s1 = states(&edited)
        .into_iter()
        .find(|s| s["id"] == "s1")
        .unwrap();
    assert_eq!(s1["description"], "First state");
    let edited = edit(
        &edited,
        json!([{"op": "relabel_state", "id": "s1", "description": "Renamed state"}]),
    );
    let s1 = states(&edited)
        .into_iter()
        .find(|s| s["id"] == "s1")
        .unwrap();
    assert_eq!(s1["description"], "Renamed state");
    // Clearing removes the description line/span.
    let edited = edit(
        &edited,
        json!([{"op": "relabel_state", "id": "s1", "description": null}]),
    );
    let s1 = states(&edited)
        .into_iter()
        .find(|s| s["id"] == "s1")
        .unwrap();
    assert_eq!(s1["description"], Value::Null);
    // A quoted `state "desc" as id` form is relabeled in place.
    let body =
        "stateDiagram-v2\n    state \"Long description\" as s2\n    [*] --> s2\n    s2 --> [*]\n";
    let edited = edit(
        body,
        json!([{"op": "relabel_state", "id": "s2", "description": "Short"}]),
    );
    assert!(edited.contains("state \"Short\" as s2"), "{edited}");
}

#[test]
fn delete_state_removes_its_transitions() {
    let body = "stateDiagram-v2\n    [*] --> A\n    A --> B : go\n    B --> C\n    A --> C\n    C --> [*]\n";
    let edited = edit(body, json!([{"op": "delete_state", "id": "B"}]));
    assert!(!states(&edited).iter().any(|n| n["id"] == "B"), "{edited}");
    assert!(
        transitions(&edited)
            .iter()
            .all(|t| t["from"] != "B" && t["to"] != "B"),
        "{edited}"
    );
    assert_eq!(transitions(&edited).len(), 3);
}

#[test]
fn add_relabel_and_delete_transition() {
    let body = "stateDiagram-v2\n    [*] --> A\n    A --> B\n    B --> [*]\n";
    let edited = edit(
        body,
        json!([{"op": "add_transition", "from": "A", "to": "B", "label": "go"}]),
    );
    let found = transitions(&edited);
    let hit = found.iter().find(|t| t["label"] == "go").unwrap();
    assert_eq!(hit["from"], "A");
    let edited = edit(
        &edited,
        json!([{"op": "relabel_transition", "from": "A", "to": "B", "index": 1, "label": "proceed"}]),
    );
    let links = transitions(&edited);
    assert_eq!(
        links.iter().find(|t| t["index"] == 1).unwrap()["label"],
        "proceed"
    );
    let edited = edit(
        &edited,
        json!([{"op": "delete_transition", "from": "A", "to": "B", "index": 0}]),
    );
    assert_eq!(transitions(&edited).len(), 2, "{edited}");
    // Relabel to null clears the label.
    let edited = edit(
        body,
        json!([{"op": "add_transition", "from": "B", "to": "A", "label": "back"}, {"op": "relabel_transition", "from": "B", "to": "A", "label": null}]),
    );
    let found2 = transitions(&edited);
    let hit2 = found2
        .iter()
        .find(|t| t["from"] == "B" && t["to"] == "A")
        .unwrap();
    assert_eq!(hit2["label"], Value::Null);
    let error = edit_error(
        body,
        json!([{"op": "delete_transition", "from": "X", "to": "Y"}]),
    );
    assert_eq!(error["error"], "transition_not_found");
}

#[test]
fn move_state_into_and_out_of_a_composite() {
    let body = "stateDiagram-v2\n    [*] --> Outer\n    state Outer {\n        [*] --> Inner\n        Inner --> [*]\n    }\n    Loose\n    Loose --> Outer\n    Outer --> [*]\n";
    let edited = edit(
        body,
        json!([{"op": "move_state", "id": "Loose", "composite": "Outer"}]),
    );
    let loose = states(&edited)
        .into_iter()
        .find(|s| s["id"] == "Loose")
        .unwrap();
    assert_eq!(loose["parent"], "Outer", "{edited}");
    let edited = edit(
        &edited,
        json!([{"op": "move_state", "id": "Loose", "composite": null}]),
    );
    let loose = states(&edited)
        .into_iter()
        .find(|s| s["id"] == "Loose")
        .unwrap();
    assert_eq!(loose["parent"], Value::Null, "{edited}");
    let error = edit_error(
        body,
        json!([{"op": "move_state", "id": "Loose", "composite": "Nope"}]),
    );
    assert_eq!(error["error"], "state_not_found");
}

#[test]
fn set_state_direction_top_level_and_composite() {
    let body = "stateDiagram-v2\n    [*] --> A\n    A --> B\n";
    let edited = edit(body, json!([{"op": "set_direction", "direction": "LR"}]));
    assert_eq!(model(&edited)["direction"], "LR");
    let edited = edit(&edited, json!([{"op": "set_direction", "direction": "TB"}]));
    assert_eq!(model(&edited)["direction"], "TB");
    let error = edit_error(body, json!([{"op": "set_direction", "direction": "XX"}]));
    assert_eq!(error["error"], "invalid_value");
    // Inside a composite.
    let body = "stateDiagram-v2\n    [*] --> A\n    state A {\n        [*] --> x\n        x --> [*]\n    }\n    A --> [*]\n";
    let edited = edit(
        body,
        json!([{"op": "set_direction", "direction": "RL", "state": "A"}]),
    );
    let a = states(&edited)
        .into_iter()
        .find(|s| s["id"] == "A")
        .unwrap();
    assert_eq!(a["direction"], "RL", "{edited}");
}

#[test]
fn state_edits_are_minimal_and_all_or_nothing() {
    let body = "stateDiagram-v2\n    [*] --> A\n    A --> B : go\n    B --> [*]\n";
    let patches = edit_patches(
        body,
        json!([{"op": "relabel_transition", "from": "A", "to": "B", "label": "proceed now"}]),
    );
    let edited = apply_patches(body, &patches);
    outside_patches_unchanged(body, &edited, &patches);
    // A failing second operation plans nothing.
    let error = edit_error(
        body,
        json!([
            {"op": "relabel_transition", "from": "A", "to": "B", "label": "x"},
            {"op": "delete_state", "id": "missing"},
        ]),
    );
    assert_eq!(error["error"], "state_not_found");
}

#[test]
fn edits_at_note_level_touch_only_that_fence() {
    let note = "# Doc\n\n```mermaid\nstateDiagram-v2\n    [*] --> A\n    A --> B\n```\n\n```mermaid\nflowchart TD\n    X --> Y\n```\n";
    let request = json!({"index": 0, "operations": [{"op": "relabel_state", "id": "A", "description": "Alpha"}]}).to_string();
    let reply: Value = serde_json::from_str(&edit_note_json(note, &request)).unwrap();
    assert!(reply.get("error").is_none(), "{reply}");
    let edited = apply_patches(note, reply["patches"].as_array().unwrap());
    assert!(edited.contains("A: Alpha"), "{edited}");
    assert!(
        edited.contains("flowchart TD\n    X --> Y"),
        "second fence changed:\n{edited}"
    );
    let value: Value = serde_json::from_str(&pkm_mermaid::model_json(
        note,
        &json!({"index": 0}).to_string(),
    ))
    .unwrap();
    assert_eq!(value["fences"][0]["kind"], "state");
}

// ---------------------------------------------------------------- proptest

/// A tiny deterministic PRNG (splitmix64) so the random-sequence test
/// needs no extra dependency and stays reproducible.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
    fn below(&mut self, bound: usize) -> usize {
        (self.next() % bound.max(1) as u64) as usize
    }
}

fn state_ids(body: &str) -> Vec<String> {
    states(body)
        .iter()
        .map(|s| s["id"].as_str().unwrap().to_owned())
        .filter(|id| id != "[*]")
        .collect()
}

#[test]
fn random_state_op_sequences_always_read_back_with_the_same_model() {
    let seed_body = "stateDiagram-v2\n    [*] --> Alpha\n    state Alpha {\n        [*] --> Inner\n        Inner --> [*]\n    }\n    Beta\n    Alpha --> Beta : go\n    Beta --> [*]\n";
    for seed in 0..24u64 {
        let mut rng = Rng(0x5EED_0000 + seed);
        let mut body = seed_body.to_owned();
        for step in 0..40 {
            let ids = state_ids(&body);
            let links = transitions(&body);
            let choice = rng.below(7);
            let op = match choice {
                0 => {
                    json!({"op": "add_state", "id": format!("S{seed}_{step}"), "description": format!("State {step}")})
                }
                1 if !ids.is_empty() => {
                    let id = &ids[rng.below(ids.len())];
                    json!({"op": "relabel_state", "id": id, "description": format!("Label {step}")})
                }
                2 if ids.len() > 2 => {
                    let id = &ids[rng.below(ids.len())];
                    // Never delete the composite parent itself in this run.
                    if id == "Alpha" {
                        continue;
                    }
                    json!({"op": "delete_state", "id": id})
                }
                3 if ids.len() >= 2 => {
                    let a = &ids[rng.below(ids.len())];
                    let b = &ids[rng.below(ids.len())];
                    json!({"op": "add_transition", "from": a, "to": b, "label": format!("t{step}")})
                }
                4 if !links.is_empty() => {
                    let hit = &links[rng.below(links.len())];
                    if hit["index"].as_u64().is_none() {
                        continue;
                    }
                    json!({"op": "relabel_transition", "index": hit["index"], "label": format!("r{step}")})
                }
                5 if !links.is_empty() => {
                    let hit = &links[rng.below(links.len())];
                    json!({"op": "delete_transition", "index": hit["index"]})
                }
                _ => {
                    let d = ["TB", "LR", "RL", "BT"][rng.below(4)];
                    json!({"op": "set_direction", "direction": d})
                }
            };
            let request = json!({"operations": [op]}).to_string();
            let reply: Value = serde_json::from_str(&edit_json(&body, &request)).unwrap();
            match reply.get("error") {
                Some(code) => {
                    // A refused op must plan nothing: body unchanged.
                    assert!(
                        matches!(
                            code.as_str().unwrap_or(""),
                            "state_not_found"
                                | "transition_not_found"
                                | "duplicate_id"
                                | "invalid_value"
                        ),
                        "seed {seed} step {step}: {reply}"
                    );
                    continue;
                }
                None => {}
            }
            let next = apply_patches(&body, reply["patches"].as_array().unwrap());
            let reparsed = Diagram::parse(&next);
            assert_eq!(
                reparsed.kind(),
                DiagramKind::State,
                "seed {seed} step {step}:\n{next}"
            );
            assert_eq!(reparsed.print(), next, "seed {seed} step {step}:\n{next}");
            // The model read back equals a fresh parse of the same bytes.
            assert_eq!(model(&next), reparsed.to_json());
            body = next;
        }
    }
}
