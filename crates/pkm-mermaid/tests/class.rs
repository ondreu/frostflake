//! Class diagram corpus round-trips, model and operations (red first:
//! written before the class parser exists).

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

fn classes(body: &str) -> Vec<Value> {
    model(body)["classes"].as_array().unwrap().clone()
}

fn class_of(body: &str, name: &str) -> Value {
    classes(body)
        .into_iter()
        .find(|c| c["name"] == name)
        .expect("class present")
}

fn relationships(body: &str) -> Vec<Value> {
    model(body)["relationships"].as_array().unwrap().clone()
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
    // 1: the Animal example: inheritance, colon members, brace members
    "classDiagram\n    Animal <|-- Duck\n    Animal <|-- Fish\n    Animal <|-- Zebra\n    Animal : +int age\n    Animal : +String gender\n    Animal: +isMammal()\n    Animal: +mate()\n    class Duck{\n        +String beakColor\n        +swim()\n        +quack()\n    }\n    class Fish{\n        -int sizeInFeet\n        -canEat()\n    }\n    class Zebra{\n        +bool is_wild\n        +run()\n    }\n",
    // 2: every relationship kind, both directions
    "classDiagram\n    classA <|-- classB\n    classC *-- classD\n    classE o-- classF\n    classG <-- classH\n    classI -- classJ\n    classK <.. classL\n    classM <|.. classN\n    classO .. classP\n    classQ ..> classR\n    classS --|> classT\n    classU --* classV\n    classW --o classX\n    classY --> classZ\n    classAA ..|> classAB\n",
    // 3: cardinality and labels
    "classDiagram\n    Customer \"1\" --> \"*\" Order : places\n    Order \"1\" *-- \"1..*\" LineItem : contains\n    Order \"0..1\" --> \"0..n\" Payment : settled by\n    Team \"1\" o-- \"n\" Player\n",
    // 4: annotations, methods with return types, classifiers
    "classDiagram\n    class BankAccount{\n        <<interface>>\n        +String owner\n        +BigDecimal balance\n        +deposit(amount) bool\n        +withdrawal(amount) int\n        +String name$\n        +compute()*\n    }\n    class Shape{\n        <<abstract>>\n        +area() float*\n    }\n",
    // 5: generics on classes and members
    "classDiagram\n    class Square~Shape~{\n        int id\n        List~int~ position\n        setPoints(List~int~ points)\n        getPoints() List~int~\n    }\n    Square : -List~string~ messages\n    Square : +getDistanceMatrix() List~List~int~~\n",
    // 6: visibility of every kind, package on a member
    "classDiagram\n    class Repo{\n        +publicField\n        -privateField\n        #protectedField\n        ~packageField\n        plainField\n        +publicMethod()\n        -privateMethod() void\n    }\n",
    // 7: namespaces, nested namespaces, dotted namespace
    "classDiagram\n    namespace BaseShapes {\n        class Triangle\n        class Rectangle {\n          double width\n          double height\n        }\n    }\n    namespace Platform {\n        namespace Auth {\n            class UserService {\n                +login()\n            }\n        }\n        class Gateway {\n            +route()\n        }\n    }\n    namespace Company.Engineering.Backend {\n        class Developer {\n            +writeCode()\n        }\n    }\n    Gateway --> UserService : delegates\n",
    // 8: notes, both forms
    "classDiagram\n    note \"From Duck till Zebra\"\n    note for Duck \"can fly\"\n    Animal <|-- Duck\n    class Duck{\n        +swim()\n    }\n",
    // 9: two-way relations and lollipops
    "classDiagram\n    Animal <|--|> Zebra\n    bar ()-- foo\n    foo --() bar\n",
    // 10: CRLF
    "classDiagram\r\n    class Customer {\r\n        +String name\r\n    }\r\n    Customer \"1\" --> \"*\" Order : places\r\n    class Order {\r\n        +String id\r\n    }\r\n",
    // 11: tabs, odd spacing, comments
    "classDiagram\n\t%% a comment\n\tclass   Customer{\n\t+String   name\n\t}\n\tCustomer-->Order:places\n",
    // 12: backtick names and bracket labels
    "classDiagram\n    class Animal[\"Animal with a label\"]\n    class `Animal Class!`\n    class `Car Class`\n    `Animal Class!` --> `Car Class`\n    Animal --> `Car Class`\n",
    // 13: non-ASCII
    "classDiagram\n    class Živočich {\n        +String jméno\n    }\n    Živočich <|-- Pes\n",
    // 14: colon members with spaces around the colon and generics
    "classDiagram\n    class IdCard{\n        -id : int\n        -name : string\n    }\n    class Bike{\n        -id : int\n        -name : string\n    }\n    Student \"1\" --o \"1\" IdCard : carries\n    Student \"1\" --o \"1\" Bike : rides\n",
    // 15: frontmatter before the header
    "---\ntitle: Shop\n---\nclassDiagram\n    class A\n    A --> B\n",
    // 16: a real-world-style shop model
    "classDiagram\n    class Customer {\n        +String name\n        +String email\n        +placeOrder() Order\n    }\n    class Order {\n        +String id\n        +Date placedAt\n        +total() Money\n    }\n    class LineItem {\n        +int quantity\n        +Money price\n    }\n    class Payment {\n        <<interface>>\n        +authorise() bool\n    }\n    Customer \"1\" --> \"*\" Order : places\n    Order \"1\" *-- \"*\" LineItem : contains\n    Order --> Payment : settled by\n",
];

#[test]
fn class_corpus_round_trips_byte_for_byte() {
    assert!(CORPUS.len() >= 12);
    for body in CORPUS {
        let diagram = Diagram::parse(body);
        assert_eq!(diagram.kind(), DiagramKind::Class, "kind of {body:?}");
        assert_eq!(diagram.print(), *body, "round trip changed {body:?}");
    }
}

#[test]
fn class_model_lists_classes_members_and_relationships() {
    let value = model(CORPUS[0]);
    assert_eq!(value["kind"], "class");
    let animal = class_of(CORPUS[0], "Animal");
    assert_eq!(animal["parent"], Value::Null);
    let members = animal["members"].as_array().unwrap().clone();
    assert_eq!(members.len(), 4, "{members:?}");
    assert_eq!(members[0]["visibility"], "+");
    assert_eq!(members[0]["type"], "int");
    assert_eq!(members[0]["name"], "age");
    assert_eq!(members[0]["kind"], "attribute");
    assert!(
        members
            .iter()
            .any(|m| m["name"] == "isMammal()" || m["name"] == "isMammal"),
        "{members:?}"
    );
    let duck = class_of(CORPUS[0], "Duck");
    assert_eq!(duck["members"].as_array().unwrap().len(), 3);

    let rels = relationships(CORPUS[1]);
    let arrows: Vec<&str> = rels.iter().map(|r| r["arrow"].as_str().unwrap()).collect();
    for arrow in [
        "<|--", "*--", "o--", "<--", "--", "<..", "<|..", "..", "..>", "--|>", "--*", "--o", "-->",
        "..|>",
    ] {
        assert!(arrows.contains(&arrow), "missing {arrow} in {arrows:?}");
    }

    let rels = relationships(CORPUS[2]);
    let places = rels.iter().find(|r| r["label"] == "places").unwrap();
    assert_eq!(places["left_cardinality"], "1");
    assert_eq!(places["right_cardinality"], "*");
    assert_eq!(places["arrow"], "-->");
    let contains = rels.iter().find(|r| r["label"] == "contains").unwrap();
    assert_eq!(contains["right_cardinality"], "1..*");
    assert_eq!(contains["arrow"], "*--");

    let account = class_of(CORPUS[3], "BankAccount");
    assert_eq!(account["annotation"], "<<interface>>");
    let members = account["members"].as_array().unwrap().clone();
    let deposit = members
        .iter()
        .find(|m| m["name"].as_str().is_some_and(|n| n.contains("deposit")))
        .unwrap();
    assert_eq!(deposit["kind"], "method");
    assert_eq!(deposit["return_type"], "bool");
    let anonymous = members
        .iter()
        .find(|m| m["name"].as_str().is_some_and(|n| n.contains("compute")))
        .unwrap();
    assert_eq!(anonymous["classifier"], "*");

    let square = class_of(CORPUS[4], "Square");
    assert_eq!(square["generic"], "Shape");
    let members = square["members"].as_array().unwrap().clone();
    assert!(
        members.iter().any(|m| m["type"] == json!("List~int~")),
        "{members:?}"
    );

    let value = model(CORPUS[6]);
    let namespaces = value["namespaces"].as_array().unwrap().clone();
    let names: Vec<&str> = namespaces
        .iter()
        .map(|n| n["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"BaseShapes"), "{names:?}");
    let triangle = class_of(CORPUS[6], "Triangle");
    assert_eq!(triangle["namespace"], "BaseShapes");
    let user_service = class_of(CORPUS[6], "UserService");
    assert!(
        user_service["namespace"].as_str().unwrap().contains("Auth"),
        "{user_service}"
    );

    let value = model(CORPUS[7]);
    let notes = value["notes"].as_array().unwrap().clone();
    assert_eq!(notes.len(), 2, "{value}");
    assert_eq!(notes[1]["class"], "Duck");
}

// ---------------------------------------------------------------- operations

#[test]
fn add_class_generates_a_stable_name() {
    let body = "classDiagram\n    class Animal\n    Animal <|-- Duck\n";
    let edited = edit(
        body,
        json!([{"op": "add_class", "annotation": "<<abstract>>"}]),
    );
    let added = classes(&edited)
        .into_iter()
        .find(|c| c["name"] == "Class1")
        .unwrap();
    assert_eq!(added["annotation"], "<<abstract>>");
    let edited = edit(&edited, json!([{"op": "add_class", "name": "Fish"}]));
    assert!(
        classes(&edited).iter().any(|c| c["name"] == "Fish"),
        "{edited}"
    );
    assert_eq!(Diagram::parse(&edited).print(), edited);
    let error = edit_error(body, json!([{"op": "add_class", "name": "Animal"}]));
    assert_eq!(error["error"], "duplicate_id");
}

#[test]
fn rename_class_rewrites_every_reference() {
    let body = "classDiagram\n    class Animal\n    Animal <|-- Duck\n    Animal : +int age\n    Duck --> Animal : guards\n";
    let edited = edit(
        body,
        json!([{"op": "rename_class", "name": "Animal", "new_name": "Creature"}]),
    );
    assert!(!edited.contains("Animal"), "{edited}");
    assert!(
        classes(&edited).iter().any(|c| c["name"] == "Creature"),
        "{edited}"
    );
    assert_eq!(
        class_of(&edited, "Creature")["members"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let error = edit_error(
        body,
        json!([{"op": "rename_class", "name": "Animal", "new_name": "Duck"}]),
    );
    assert_eq!(error["error"], "duplicate_id");
    let error = edit_error(
        body,
        json!([{"op": "rename_class", "name": "Nope", "new_name": "X"}]),
    );
    assert_eq!(error["error"], "class_not_found");
}

#[test]
fn delete_class_removes_its_members_and_relationships() {
    let body = "classDiagram\n    class A {\n        +String name\n    }\n    A --> B : uses\n    B --> C\n";
    let edited = edit(body, json!([{"op": "delete_class", "name": "A"}]));
    assert!(!edited.contains("class A"), "{edited}");
    assert!(
        relationships(&edited)
            .iter()
            .all(|r| r["from"] != "A" && r["to"] != "A"),
        "{edited}"
    );
    assert_eq!(relationships(&edited).len(), 1);
}

#[test]
fn add_edit_and_delete_member() {
    let body = "classDiagram\n    class Animal {\n        +int age\n    }\n";
    let edited = edit(
        body,
        json!([{"op": "add_member", "class": "Animal", "member": "+String name"}]),
    );
    let animal = class_of(&edited, "Animal");
    assert!(
        animal["members"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["name"] == "name"),
        "{edited}"
    );
    // Editing by index changes the text of that member.
    let edited = edit(
        &edited,
        json!([{"op": "edit_member", "class": "Animal", "index": 1, "member": "-String title"}]),
    );
    let animal = class_of(&edited, "Animal");
    let hit = &animal["members"].as_array().unwrap()[1];
    assert_eq!(hit["name"], "title");
    assert_eq!(hit["visibility"], "-");
    // Deleting a member removes its line.
    let edited = edit(
        &edited,
        json!([{"op": "delete_member", "class": "Animal", "index": 0}]),
    );
    let animal = class_of(&edited, "Animal");
    assert_eq!(animal["members"].as_array().unwrap().len(), 1, "{edited}");
    let error = edit_error(
        body,
        json!([{"op": "add_member", "class": "Nope", "member": "+String x"}]),
    );
    assert_eq!(error["error"], "class_not_found");
    let error = edit_error(
        body,
        json!([{"op": "delete_member", "class": "Animal", "index": 9}]),
    );
    assert_eq!(error["error"], "member_not_found");
}

#[test]
fn add_member_to_a_colon_only_class_writes_a_colon_line() {
    let body = "classDiagram\n    class A\n    A : +int x\n";
    let edited = edit(
        body,
        json!([{"op": "add_member", "class": "A", "member": "+String y"}]),
    );
    assert!(
        edited.contains("A : +String y") || edited.contains("A: +String y"),
        "{edited}"
    );
    assert_eq!(
        class_of(&edited, "A")["members"].as_array().unwrap().len(),
        2
    );
}

#[test]
fn add_relabel_retype_and_delete_relationship() {
    let body = "classDiagram\n    class A\n    class B\n    class C\n";
    let edited = edit(
        body,
        json!([{
            "op": "add_relationship", "from": "A", "to": "B", "arrow": "<|--",
            "left_cardinality": "1", "right_cardinality": "*", "label": "parent"
        }]),
    );
    let rels = relationships(&edited);
    assert_eq!(rels.len(), 1, "{edited}");
    assert_eq!(rels[0]["arrow"], "<|--");
    assert_eq!(rels[0]["left_cardinality"], "1");
    assert_eq!(rels[0]["label"], "parent");
    // Retype keeps cardinalities and label.
    let edited = edit(
        &edited,
        json!([{"op": "retype_relationship", "index": 0, "arrow": "*--"}]),
    );
    let rels = relationships(&edited);
    assert_eq!(rels[0]["arrow"], "*--");
    assert_eq!(rels[0]["left_cardinality"], "1");
    // Relabel by from/to.
    let edited = edit(
        &edited,
        json!([{"op": "relabel_relationship", "from": "A", "to": "B", "label": "owns"}]),
    );
    assert_eq!(relationships(&edited)[0]["label"], "owns");
    // Clearing the label removes the colon text.
    let edited = edit(
        &edited,
        json!([{"op": "relabel_relationship", "from": "A", "to": "B", "label": null}]),
    );
    assert_eq!(relationships(&edited)[0]["label"], Value::Null);
    // Delete by index.
    let edited = edit(&edited, json!([{"op": "delete_relationship", "index": 0}]));
    assert!(relationships(&edited).is_empty(), "{edited}");
    let error = edit_error(
        body,
        json!([{"op": "add_relationship", "from": "A", "to": "B", "arrow": "~~~"}]),
    );
    assert_eq!(error["error"], "invalid_value");
    let error = edit_error(
        body,
        json!([{"op": "delete_relationship", "from": "A", "to": "B"}]),
    );
    assert_eq!(error["error"], "relationship_not_found");
}

#[test]
fn class_edits_are_minimal_and_all_or_nothing() {
    let body = "classDiagram\n    class A {\n        +int x\n    }\n    A --> B : uses\n";
    let patches = edit_patches(
        body,
        json!([{"op": "relabel_relationship", "from": "A", "to": "B", "label": "depends on"}]),
    );
    let edited = apply_patches(body, &patches);
    outside_patches_unchanged(body, &edited, &patches);
    let error = edit_error(
        body,
        json!([
            {"op": "relabel_relationship", "from": "A", "to": "B", "label": "x"},
            {"op": "delete_class", "name": "missing"},
        ]),
    );
    assert_eq!(error["error"], "class_not_found");
}

#[test]
fn edits_at_note_level_touch_only_that_fence() {
    let note = "# Doc\n\n```mermaid\nclassDiagram\n    class A\n    A --> B\n```\n\n```mermaid\nflowchart TD\n    X --> Y\n```\n";
    let request = json!({"index": 0, "operations": [{"op": "add_member", "class": "A", "member": "+String name"}]}).to_string();
    let reply: Value = serde_json::from_str(&edit_note_json(note, &request)).unwrap();
    assert!(reply.get("error").is_none(), "{reply}");
    let edited = apply_patches(note, reply["patches"].as_array().unwrap());
    assert!(edited.contains("name"), "{edited}");
    assert!(
        edited.contains("flowchart TD\n    X --> Y"),
        "second fence changed:\n{edited}"
    );
    let value: Value = serde_json::from_str(&pkm_mermaid::model_json(
        note,
        &json!({"index": 0}).to_string(),
    ))
    .unwrap();
    assert_eq!(value["fences"][0]["kind"], "class");
}

// ---------------------------------------------------------------- proptest

/// A tiny deterministic PRNG (splitmix64).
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

fn class_names(body: &str) -> Vec<String> {
    classes(body)
        .iter()
        .map(|c| c["name"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn random_class_op_sequences_always_read_back_with_the_same_model() {
    let seed_body = "classDiagram\n    class Animal {\n        +int age\n        +mate()\n    }\n    Animal <|-- Duck\n    Animal --> Zoo : lives in\n";
    let member_texts = [
        "+String name",
        "-int count",
        "+compute() Money",
        "#helper()",
        "~packageField",
        "+bool flag$",
    ];
    let arrows = ["<|--", "*--", "o--", "-->", "--", "..>", "<|..", ".."];
    for seed in 0..24u64 {
        let mut rng = Rng(0xC1A5_0000 + seed);
        let mut body = seed_body.to_owned();
        for step in 0..40 {
            let names = class_names(&body);
            let rels = relationships(&body);
            let choice = rng.below(8);
            let op = match choice {
                0 => json!({"op": "add_class", "name": format!("C{seed}_{step}")}),
                1 if names.len() > 2 => {
                    let name = &names[rng.below(names.len())];
                    if name == "Animal" {
                        continue;
                    }
                    json!({"op": "delete_class", "name": name})
                }
                2 if !names.is_empty() => {
                    let name = &names[rng.below(names.len())];
                    json!({"op": "add_member", "class": name, "member": member_texts[rng.below(member_texts.len())]})
                }
                3 if !names.is_empty() => {
                    let name = &names[rng.below(names.len())];
                    let count = class_of(&body, name)["members"]
                        .as_array()
                        .map(|m| m.len())
                        .unwrap_or(0);
                    if count == 0 {
                        continue;
                    }
                    json!({"op": "delete_member", "class": name, "index": rng.below(count)})
                }
                4 if names.len() >= 2 => {
                    let a = &names[rng.below(names.len())];
                    let b = &names[rng.below(names.len())];
                    if a == b {
                        continue;
                    }
                    json!({"op": "add_relationship", "from": a, "to": b, "arrow": arrows[rng.below(arrows.len())], "label": format!("r{step}")})
                }
                5 if !rels.is_empty() => {
                    let hit = &rels[rng.below(rels.len())];
                    json!({"op": "relabel_relationship", "index": hit["index"], "label": format!("x{step}")})
                }
                6 if !rels.is_empty() => {
                    let hit = &rels[rng.below(rels.len())];
                    json!({"op": "retype_relationship", "index": hit["index"], "arrow": arrows[rng.below(arrows.len())]})
                }
                _ if !rels.is_empty() => {
                    let hit = &rels[rng.below(rels.len())];
                    json!({"op": "delete_relationship", "index": hit["index"]})
                }
                _ => continue,
            };
            let request = json!({"operations": [op]}).to_string();
            let reply: Value = serde_json::from_str(&edit_json(&body, &request)).unwrap();
            match reply.get("error") {
                Some(code) => {
                    assert!(
                        matches!(
                            code.as_str().unwrap_or(""),
                            "class_not_found"
                                | "relationship_not_found"
                                | "member_not_found"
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
                DiagramKind::Class,
                "seed {seed} step {step}:\n{next}"
            );
            assert_eq!(reparsed.print(), next, "seed {seed} step {step}:\n{next}");
            assert_eq!(model(&next), reparsed.to_json());
            body = next;
        }
    }
}
