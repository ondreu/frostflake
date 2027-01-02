//! Whatever a model asks for, the planner answers: with patches or with a
//! refusal, and never with a fault. One took the whole app down on January 1,
//! 2027: a label of two lines made two lines of one, and the next operation
//! read past the end of its line.

use std::sync::atomic::{AtomicUsize, Ordering};

use pkm_mermaid::edit_json;
use serde_json::{Value, json};

static FAULTS: AtomicUsize = AtomicUsize::new(0);

/// Its type, its text and its fields with their kinds.
type Operation = (String, String, Vec<(String, String)>);

#[test]

fn a_label_of_two_lines_stays_one_line() {
    let body =
        "flowchart TD\n    A[Start] --> B\n    B --> C[A rather long label at the end of it]\n";
    let request = json!({ "operations": [
        { "op": "relabel_node", "id": "A", "label": "First\nsecond" },
        { "op": "relabel_node", "id": "C", "label": "Done" },
    ] });
    let reply: Value = serde_json::from_str(&edit_json(body, &request.to_string())).unwrap();
    let text = reply.to_string();
    assert!(
        text.contains("A[First<br/>second]") && text.contains("C[Done]"),
        "{reply}"
    );
}

#[test]
fn no_operation_is_a_fault() {
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        FAULTS.fetch_add(1, Ordering::SeqCst);
        before(info);
    }));
    let bodies = [
        "flowchart TD\n    A[Start] --> B{Ok?} -->|yes| C\n  subgraph S [Box]\n    D((x)) & E --> F\n  end\n  B -- no --> D; A-->C\n  A@{ shape: cyl, label: \"Dáta\" }\n",
        "graph LR\nA\nA --> A\n%% note\nclassDef x fill:#fff\nA:::x --> B[\"čaj | káva\"]",
        "sequenceDiagram\n  participant A as Aleš\n  actor B\n  A->>+B: Hi: there\n  B-->>-A: ok\n  alt one\n    A->>B: x\n  else two\n    Note over A,B: text\n  end\n",
        "stateDiagram-v2\n  [*] --> S1\n  S1 --> S2: go: on\n  state \"Long ž\" as S2\n  S2: more\n  state S3 {\n    [*] --> S4\n  }\n  S3 --> [*]\n",
        "classDiagram\n  class Animal {\n    +String name\n    +run() void\n  }\n  Animal <|-- Duck : is\n  Duck \"1\" --> \"*\" Egg\n  class Egg[\"Vejce\"]\n  Animal : +age\n",
        "",
        "flowchart TD",
        "pie\n  a: 1\n",
    ];
    let words = [
        "A",
        "B",
        "C",
        "D",
        "S",
        "S1",
        "S2",
        "S3",
        "S4",
        "[*]",
        "Duck",
        "Animal",
        "Egg",
        "new one",
        "",
        " ",
        "\n",
        "two\nlines\r\nhere",
        "x: y",
        "a|b",
        "žluťoučký kůň",
        "\"q\"",
        "]",
        "[",
        "}",
        "end",
        "-->",
        "->>",
        "--x",
        "LR",
        "rect",
        "cyl",
        "a;b",
        "over",
        "left of",
        "alt",
        "+run() void",
        "%%",
    ];
    let source = include_str!("../src/edit.rs");
    let shape = source
        .split("pub enum Operation {")
        .nth(1)
        .unwrap()
        .split("\n}")
        .next()
        .unwrap();
    // The operations and their fields, as the planner itself declares them.
    let mut operations: Vec<Operation> = Vec::new();
    let mut group = String::new();
    for line in shape.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix("// ") {
            group = name.to_lowercase();
        } else if let Some(name) = line.strip_suffix(" {") {
            let mut snake = String::new();
            for letter in name.chars() {
                if letter.is_uppercase() && !snake.is_empty() {
                    snake.push('_');
                }
                snake.extend(letter.to_lowercase());
            }
            operations.push((group.clone(), snake, Vec::new()));
        } else if let Some((name, kind)) = line.trim_end_matches(',').split_once(": ")
            && let Some((_, _, fields)) = operations.last_mut()
        {
            fields.push((name.to_owned(), kind.to_owned()));
        }
    }
    assert!(operations.len() > 40, "{operations:?}");
    let mut seed = 7u64;
    let mut pick = |of: usize| {
        seed = seed
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        (seed >> 33) as usize % of
    };
    let (mut planned, mut refused) = (0, 0);
    for _ in 0..40_000 {
        let body = bodies[pick(bodies.len())];
        let list: Vec<Value> = (0..1 + pick(4))
            .map(|_| {
                let fitting: Vec<_> = operations
                    .iter()
                    .filter(|(group, ..)| body.to_lowercase().starts_with(group.as_str()))
                    .collect();
                let (_, name, fields) = if fitting.is_empty() || pick(20) == 0 {
                    &operations[pick(operations.len())]
                } else {
                    fitting[pick(fitting.len())]
                };
                let mut one = json!({ "op": name });
                for (field, kind) in fields {
                    if kind.starts_with("Option") && pick(3) == 0 {
                        continue;
                    }
                    one[field] = if kind.contains("usize") {
                        json!(pick(6))
                    } else if kind.contains("bool") {
                        json!(pick(2) == 0)
                    } else if kind.contains("Vec<") {
                        json!([words[pick(words.len())], words[pick(words.len())]])
                    } else {
                        // Mostly a name that is there.
                        json!(
                            words[if pick(4) > 0 {
                                pick(12)
                            } else {
                                pick(words.len())
                            }]
                        )
                    };
                }
                one
            })
            .collect();
        let faults = FAULTS.load(Ordering::SeqCst);
        let request = json!({ "operations": list }).to_string();
        let reply: Value = serde_json::from_str(&edit_json(body, &request)).unwrap();
        assert_eq!(
            FAULTS.load(Ordering::SeqCst),
            faults,
            "a fault for {body:?} with {request}"
        );
        if reply.get("error").is_some() {
            refused += 1
        } else {
            planned += 1
        }
    }
    assert!(
        planned > 1_000 && refused > 2_000,
        "{planned} planned, {refused} refused"
    );
}
