//! Agent element operations: list, create_scene, apply.

use pkm_excalidraw::agent::{
    Context, EditOp, ElementInput, ElementView, Shape, apply, create_scene, list,
};
use serde_json::{Value, json};

const NOW: i64 = 1_700_000_000_000;

fn cx(seed: &str) -> Context {
    Context {
        seed: seed.to_owned(),
        now_ms: NOW,
    }
}

fn shape(id: &str, kind: Shape, x: f64, y: f64) -> ElementInput {
    ElementInput {
        id: Some(id.to_owned()),
        shape: Some(kind),
        x: Some(x),
        y: Some(y),
        ..Default::default()
    }
}

fn rect(id: &str, x: f64, y: f64, text: Option<&str>) -> ElementInput {
    ElementInput {
        text: text.map(str::to_owned),
        ..shape(id, Shape::Rectangle, x, y)
    }
}

fn ellipse(id: &str, x: f64, y: f64) -> ElementInput {
    shape(id, Shape::Ellipse, x, y)
}

fn arrow(id: &str, start: &str, end: &str) -> ElementInput {
    ElementInput {
        start: Some(start.to_owned()),
        end: Some(end.to_owned()),
        ..shape(id, Shape::Arrow, 0.0, 0.0)
    }
}

fn update(id: &str, changes: ElementInput) -> EditOp {
    EditOp::Update {
        id: id.to_owned(),
        changes,
    }
}

fn raw_elements(scene: &Value) -> Vec<Value> {
    scene["elements"].as_array().cloned().unwrap_or_default()
}

fn raw<'a>(scene: &'a Value, id: &str) -> &'a Value {
    scene["elements"]
        .as_array()
        .and_then(|items| items.iter().find(|e| e["id"] == id))
        .unwrap_or_else(|| panic!("no raw element {id}"))
}

fn set_raw(scene: &mut Value, id: &str, key: &str, value: Value) {
    let items = scene["elements"].as_array_mut().expect("elements array");
    let element = items
        .iter_mut()
        .find(|e| e["id"] == id)
        .expect("element exists");
    element[key] = value;
}

fn view(scene: &Value, id: &str) -> ElementView {
    list(scene)
        .expect("list")
        .into_iter()
        .find(|e| e.id == id)
        .unwrap_or_else(|| panic!("no listed element {id}"))
}

fn approx(actual: f64, expected: f64) {
    assert!(
        (actual - expected).abs() < 1e-6,
        "expected {expected}, got {actual}"
    );
}

/// The label of the shape `container`, in the raw scene.
fn label_of<'a>(scene: &'a Value, container: &str) -> &'a Value {
    scene["elements"]
        .as_array()
        .and_then(|items| {
            items
                .iter()
                .find(|e| e["containerId"] == container && e["isDeleted"] == false)
        })
        .unwrap_or_else(|| panic!("no live label on {container}"))
}

const COMMON_FIELDS: &[&str] = &[
    "id",
    "type",
    "x",
    "y",
    "width",
    "height",
    "angle",
    "strokeColor",
    "backgroundColor",
    "fillStyle",
    "strokeWidth",
    "strokeStyle",
    "roughness",
    "opacity",
    "groupIds",
    "frameId",
    "roundness",
    "seed",
    "version",
    "versionNonce",
    "isDeleted",
    "boundElements",
    "updated",
    "link",
    "locked",
];

#[test]
fn create_scene_lists_every_kind_with_full_raw_fields() {
    let elements = vec![
        rect("rect", 0.0, 0.0, Some("Pump")),
        ellipse("ell", 300.0, 0.0),
        shape("dia", Shape::Diamond, 300.0, 200.0),
        ElementInput {
            text: Some("Note".to_owned()),
            ..shape("txt", Shape::Text, 0.0, 300.0)
        },
        arrow("arr", "rect", "ell"),
        ElementInput {
            points: Some(vec![[0.0, 0.0], [100.0, 50.0], [200.0, 0.0]]),
            ..shape("line", Shape::Line, 0.0, 400.0)
        },
    ];
    let scene = create_scene(&elements, &cx("s")).expect("create");

    let listed = list(&scene).expect("list");
    let kinds: Vec<&str> = listed.iter().map(|e| e.kind.as_str()).collect();
    assert_eq!(
        kinds,
        [
            "rectangle",
            "text",
            "ellipse",
            "diamond",
            "text",
            "arrow",
            "line"
        ]
    );
    let rect_view = view(&scene, "rect");
    assert_eq!(rect_view.text.as_deref(), Some("Pump"));
    assert_eq!(rect_view.arrows, ["arr"]);
    let label = listed
        .iter()
        .find(|e| e.container.is_some())
        .expect("label");
    assert_eq!(label.container.as_deref(), Some("rect"));
    let arrow_view = view(&scene, "arr");
    assert_eq!(arrow_view.start.as_deref(), Some("rect"));
    assert_eq!(arrow_view.end.as_deref(), Some("ell"));
    assert_eq!(arrow_view.points.as_ref().map(Vec::len), Some(2));

    for element in raw_elements(&scene) {
        let object = element.as_object().expect("object");
        for field in COMMON_FIELDS {
            assert!(object.contains_key(*field), "{field} missing in {element}");
        }
        assert!(!object.contains_key("index"), "index must not be written");
        assert_eq!(element["angle"], 0);
        assert_eq!(element["fillStyle"], "solid");
        assert_eq!(element["strokeWidth"], 2);
        assert_eq!(element["strokeStyle"], "solid");
        assert_eq!(element["roughness"], 1);
        assert_eq!(element["opacity"], 100);
        assert_eq!(element["groupIds"], json!([]));
        assert_eq!(element["frameId"], Value::Null);
        assert_eq!(element["version"], 1);
        assert_eq!(element["isDeleted"], false);
        assert_eq!(element["link"], Value::Null);
        assert_eq!(element["locked"], false);
        assert_eq!(element["updated"], json!(NOW));
        assert!(element["seed"].is_u64());
        assert!(element["versionNonce"].is_u64());
    }

    let ell = raw(&scene, "ell");
    assert_eq!(ell["strokeColor"], "#1e1e1e");
    assert_eq!(ell["backgroundColor"], "transparent");
    assert_eq!(ell["width"], 160);
    assert_eq!(ell["height"], 80);
    assert_eq!(ell["roundness"], Value::Null);
    assert_eq!(raw(&scene, "rect")["roundness"], json!({"type": 3}));
    assert_eq!(raw(&scene, "dia")["roundness"], json!({"type": 2}));
    assert_eq!(raw(&scene, "arr")["roundness"], json!({"type": 2}));
    assert_eq!(raw(&scene, "txt")["roundness"], Value::Null);
    assert_eq!(raw(&scene, "rect")["boundElements"][0]["type"], "text");

    let arrow_raw = raw(&scene, "arr");
    assert_eq!(arrow_raw["startBinding"]["elementId"], "rect");
    assert_eq!(arrow_raw["endBinding"]["elementId"], "ell");
    assert_eq!(arrow_raw["endArrowhead"], "arrow");
    assert_eq!(arrow_raw["startArrowhead"], Value::Null);
    assert_eq!(arrow_raw["elbowed"], false);
    assert_eq!(arrow_raw["lastCommittedPoint"], Value::Null);

    let line_raw = raw(&scene, "line");
    assert_eq!(line_raw["endArrowhead"], Value::Null);
    assert_eq!(line_raw["points"], json!([[0, 0], [100, 50], [200, 0]]));

    let text_raw = raw(&scene, "txt");
    assert_eq!(text_raw["text"], "Note");
    assert_eq!(text_raw["originalText"], "Note");
    assert_eq!(text_raw["fontSize"], 20);
    assert_eq!(text_raw["fontFamily"], 5);
    assert_eq!(text_raw["textAlign"], "left");
    assert_eq!(text_raw["verticalAlign"], "top");
    assert_eq!(text_raw["containerId"], Value::Null);
    assert_eq!(text_raw["autoResize"], true);
    assert_eq!(text_raw["lineHeight"], 1.25);

    let label_raw = label_of(&scene, "rect");
    assert_eq!(label_raw["text"], "Pump");
    assert_eq!(label_raw["textAlign"], "center");
    assert_eq!(label_raw["verticalAlign"], "middle");
}

#[test]
fn create_scene_is_deterministic_and_seed_changes_ids() {
    // Without ids, so every id comes from the seed.
    let elements = vec![
        ElementInput {
            id: None,
            ..rect("", 0.0, 0.0, Some("A"))
        },
        ElementInput {
            id: None,
            ..ellipse("", 300.0, 0.0)
        },
    ];

    let first = create_scene(&elements, &cx("seed-a")).expect("first");
    let second = create_scene(&elements, &cx("seed-a")).expect("second");
    assert_eq!(first, second);

    let other = create_scene(&elements, &cx("seed-b")).expect("other");
    let ids = |scene: &Value| -> Vec<String> {
        raw_elements(scene)
            .iter()
            .map(|e| e["id"].as_str().unwrap_or_default().to_owned())
            .collect()
    };
    assert_ne!(ids(&first), ids(&other));
    for id in ids(&first) {
        assert_eq!(id.len(), 8);
        assert!(id.chars().all(|c| c.is_ascii_alphanumeric()), "bad id {id}");
    }
}

#[test]
fn update_move_recenters_label_and_reroutes_arrow() {
    let mut scene = create_scene(
        &[
            rect("rect", 0.0, 0.0, Some("Pump")),
            ellipse("ell", 300.0, 0.0),
            arrow("arr", "rect", "ell"),
        ],
        &cx("s"),
    )
    .expect("create");
    set_raw(&mut scene, "ell", "customData", json!({"keep": 1}));
    set_raw(&mut scene, "ell", "x-obsidian", json!("z"));
    let ellipse_before = raw(&scene, "ell").clone();

    apply(
        &mut scene,
        &[update(
            "rect",
            ElementInput {
                x: Some(100.0),
                y: Some(100.0),
                ..Default::default()
            },
        )],
        &cx("s"),
    )
    .expect("move");

    let rect_raw = raw(&scene, "rect");
    assert_eq!(rect_raw["x"], 100);
    assert_eq!(rect_raw["version"], 2);
    assert_ne!(rect_raw["versionNonce"], json!(0));

    // The label stays centered in the rectangle (160 x 80).
    let label = label_of(&scene, "rect");
    let (lw, lh) = (
        label["width"].as_f64().unwrap(),
        label["height"].as_f64().unwrap(),
    );
    approx(label["x"].as_f64().unwrap(), 100.0 + (160.0 - lw) / 2.0);
    approx(label["y"].as_f64().unwrap(), 100.0 + (80.0 - lh) / 2.0);

    // Rectangle box grown by the gap 5 is [95, 265] x [95, 185]; the ray
    // from its center (180, 140) to the ellipse center (380, 40) leaves at
    // (265, 97.5). The ellipse box grown by 5 is [295, 465] x [-5, 85]; the
    // ray leaves it at (295, 82.5).
    let arrow_raw = raw(&scene, "arr");
    let start = (
        arrow_raw["x"].as_f64().unwrap(),
        arrow_raw["y"].as_f64().unwrap(),
    );
    let points = arrow_raw["points"].as_array().unwrap();
    let end = (
        start.0 + points[1][0].as_f64().unwrap(),
        start.1 + points[1][1].as_f64().unwrap(),
    );
    approx(start.0, 265.0);
    approx(start.1, 97.5);
    approx(end.0, 295.0);
    approx(end.1, 82.5);
    assert_eq!(arrow_raw["version"], 2);
    assert_eq!(arrow_raw["endBinding"]["elementId"], "ell");

    // The untouched ellipse keeps its unknown fields and its version.
    assert_eq!(raw(&scene, "ell")["customData"], json!({"keep": 1}));
    assert_eq!(raw(&scene, "ell")["x-obsidian"], "z");
    assert_eq!(raw(&scene, "ell")["x"], ellipse_before["x"]);

    // Updating only the ellipse color keeps the unknown fields.
    apply(
        &mut scene,
        &[update(
            "ell",
            ElementInput {
                stroke_color: Some("#e03131".to_owned()),
                ..Default::default()
            },
        )],
        &cx("s"),
    )
    .expect("color");
    let ellipse_after = raw(&scene, "ell");
    assert_eq!(ellipse_after["strokeColor"], "#e03131");
    assert_eq!(ellipse_after["customData"], json!({"keep": 1}));
    assert_eq!(ellipse_after["x-obsidian"], "z");
    assert_eq!(ellipse_after["version"], 2);
}

#[test]
fn update_text_sets_and_clears_the_label() {
    let mut scene = create_scene(
        &[
            rect("rect", 0.0, 0.0, Some("Pump")),
            arrow("arr", "rect", "rect"),
        ],
        &cx("s"),
    )
    .expect("create");
    let label_id = label_of(&scene, "rect")["id"].as_str().unwrap().to_owned();

    apply(
        &mut scene,
        &[update(
            "rect",
            ElementInput {
                text: Some("Pump A".to_owned()),
                ..Default::default()
            },
        )],
        &cx("s"),
    )
    .expect("text");
    assert_eq!(view(&scene, "rect").text.as_deref(), Some("Pump A"));
    assert_eq!(raw(&scene, &label_id)["originalText"], "Pump A");

    apply(
        &mut scene,
        &[update(
            "rect",
            ElementInput {
                text: Some(String::new()),
                ..Default::default()
            },
        )],
        &cx("s"),
    )
    .expect("clear");
    assert_eq!(view(&scene, "rect").text, None);
    assert_eq!(raw(&scene, &label_id)["isDeleted"], true);
    let bound = raw(&scene, "rect")["boundElements"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert!(bound.iter().all(|b| b["type"] != "text"));
    assert!(bound.iter().any(|b| b["id"] == "arr"));
    assert!(
        list(&scene)
            .unwrap()
            .iter()
            .all(|e| e.container.as_deref() != Some("rect"))
    );
}

#[test]
fn delete_marks_element_and_unbinds_arrows() {
    let mut scene = create_scene(
        &[
            rect("rect", 0.0, 0.0, None),
            ellipse("ell", 300.0, 0.0),
            arrow("arr", "rect", "ell"),
        ],
        &cx("s"),
    )
    .expect("create");
    let points_before = raw(&scene, "arr")["points"].clone();

    apply(
        &mut scene,
        &[EditOp::Delete {
            id: "ell".to_owned(),
        }],
        &cx("s"),
    )
    .expect("delete");

    assert_eq!(raw(&scene, "ell")["isDeleted"], true);
    let arrow_raw = raw(&scene, "arr");
    assert_eq!(arrow_raw["endBinding"], Value::Null);
    assert_eq!(arrow_raw["startBinding"]["elementId"], "rect");
    assert_eq!(arrow_raw["points"], points_before);
    assert!(list(&scene).unwrap().iter().all(|e| e.id != "ell"));
    assert_eq!(view(&scene, "arr").end, None);
    assert_eq!(view(&scene, "rect").arrows, ["arr"]);
}

#[test]
fn errors_leave_the_scene_unchanged() {
    let mut scene = create_scene(
        &[
            rect("rect", 0.0, 0.0, None),
            ElementInput {
                text: Some("t".to_owned()),
                ..shape("t", Shape::Text, 0.0, 300.0)
            },
        ],
        &cx("s"),
    )
    .expect("create");
    let before = scene.clone();

    let code = |ops: Vec<EditOp>, scene: &mut Value| -> &'static str {
        apply(scene, &ops, &cx("s"))
            .expect_err("expected an error")
            .code()
    };

    assert_eq!(
        code(vec![update("nope", ElementInput::default())], &mut scene),
        "element_not_found"
    );
    assert_eq!(
        code(
            vec![EditOp::Add {
                element: rect("rect", 0.0, 0.0, None)
            }],
            &mut scene
        ),
        "duplicate_id"
    );
    for bad in ["#12", "bleu", "rgb(1,2,3,4,5,x)", "#ggg"] {
        assert_eq!(
            code(
                vec![EditOp::Add {
                    element: ElementInput {
                        stroke_color: Some(bad.to_owned()),
                        ..rect("", 0.0, 0.0, None)
                    }
                }],
                &mut scene
            ),
            "invalid_value",
            "color {bad}"
        );
    }
    assert_eq!(
        code(
            vec![EditOp::Add {
                element: arrow("a2", "t", "rect")
            }],
            &mut scene
        ),
        "invalid_value"
    );
    assert_eq!(
        code(
            vec![EditOp::Add {
                element: ElementInput {
                    id: Some("no-type".to_owned()),
                    x: Some(0.0),
                    y: Some(0.0),
                    ..Default::default()
                }
            }],
            &mut scene
        ),
        "invalid_value"
    );
    assert_eq!(scene, before);

    // A valid op before a failing one is rolled back too.
    let ops = vec![
        EditOp::Add {
            element: ellipse("new", 500.0, 0.0),
        },
        update("missing", ElementInput::default()),
    ];
    assert_eq!(code(ops, &mut scene), "element_not_found");
    assert_eq!(scene, before);
}

#[test]
fn accepts_documented_color_forms() {
    for color in [
        "#abc",
        "#112233",
        "#11223344",
        "transparent",
        "Tomato",
        "rgb(255, 0, 0)",
        "rgba(0,0,0,0.5)",
        "hsl(120, 50%, 50%)",
    ] {
        let scene = create_scene(
            &[ElementInput {
                stroke_color: Some(color.to_owned()),
                background_color: Some(color.to_owned()),
                ..rect("r", 0.0, 0.0, None)
            }],
            &cx("s"),
        );
        assert!(scene.is_ok(), "{color} should be accepted");
    }
}

#[test]
fn obsidian_fields_survive_unrelated_edits() {
    let source = json!({
        "type": "excalidraw",
        "version": 2,
        "source": "https://excalidraw.com",
        "elements": [
            {
                "id": "obs-rect", "type": "rectangle", "x": 10, "y": 20, "width": 100, "height": 50,
                "angle": 0, "strokeColor": "#1e1e1e", "backgroundColor": "transparent",
                "fillStyle": "hachure", "strokeWidth": 1, "strokeStyle": "solid", "roughness": 1,
                "opacity": 100, "groupIds": [], "frameId": "obs-frame", "roundness": {"type": 3},
                "seed": 12345, "version": 7, "versionNonce": 999, "isDeleted": false,
                "boundElements": null, "updated": 1699999999999i64, "link": null, "locked": false,
                "index": "a1", "customData": {"tag": "keep", "nested": [1, 2, 3]}, "rawText": "untouched"
            },
            {
                "id": "obs-ell", "type": "ellipse", "x": 200, "y": 20, "width": 80, "height": 80,
                "angle": 0, "strokeColor": "#1e1e1e", "backgroundColor": "transparent",
                "fillStyle": "solid", "strokeWidth": 2, "strokeStyle": "solid", "roughness": 1,
                "opacity": 100, "groupIds": ["g1"], "frameId": null, "roundness": null,
                "seed": 777, "version": 3, "versionNonce": 4, "isDeleted": false,
                "boundElements": null, "updated": 1699999999999i64, "link": "https://example.invalid",
                "locked": false, "index": "a2", "x-obsidian": {"plugin": "kept"}
            }
        ],
        "appState": {"viewBackgroundColor": "#ffffff", "gridSize": null},
        "files": {}
    });
    let mut scene = source.clone();
    let rect_before = raw(&scene, "obs-rect").clone();

    apply(
        &mut scene,
        &[update(
            "obs-ell",
            ElementInput {
                stroke_color: Some("#c92a2a".to_owned()),
                ..Default::default()
            },
        )],
        &cx("s"),
    )
    .expect("edit");

    assert_eq!(raw(&scene, "obs-rect"), &rect_before);
    assert_eq!(scene["appState"], source["appState"]);
    assert_eq!(scene["files"], source["files"]);

    let ell = raw(&scene, "obs-ell");
    assert_eq!(ell["strokeColor"], "#c92a2a");
    assert_eq!(ell["index"], "a2");
    assert_eq!(ell["x-obsidian"], json!({"plugin": "kept"}));
    assert_eq!(ell["link"], "https://example.invalid");
    assert_eq!(ell["groupIds"], json!(["g1"]));
    assert_eq!(ell["version"], 4);
}

#[test]
fn type_cannot_change_and_delete_of_missing_fails() {
    let mut scene = create_scene(&[rect("rect", 0.0, 0.0, None)], &cx("s")).expect("create");
    let err = apply(
        &mut scene,
        &[update(
            "rect",
            ElementInput {
                shape: Some(Shape::Ellipse),
                ..Default::default()
            },
        )],
        &cx("s"),
    )
    .expect_err("type change");
    assert_eq!(err.code(), "invalid_value");
    let err = apply(
        &mut scene,
        &[EditOp::Delete {
            id: "gone".to_owned(),
        }],
        &cx("s"),
    )
    .expect_err("missing");
    assert_eq!(err.code(), "element_not_found");
}

#[test]
fn an_update_without_effect_leaves_the_scene_unchanged() {
    use pkm_excalidraw::agent::{Context, EditOp, ElementInput, Shape, apply, create_scene};
    let cx = Context {
        seed: "same".into(),
        now_ms: 1_000,
    };
    let scene = create_scene(
        &[ElementInput {
            id: Some("box".into()),
            shape: Some(Shape::Rectangle),
            x: Some(10.0),
            y: Some(20.0),
            ..Default::default()
        }],
        &cx,
    )
    .unwrap();
    let mut edited = scene.clone();
    let later = Context {
        seed: "later".into(),
        now_ms: 2_000,
    };
    let ops = [EditOp::Update {
        id: "box".into(),
        changes: ElementInput {
            x: Some(10.0),
            ..Default::default()
        },
    }];
    apply(&mut edited, &ops, &later).unwrap();
    assert_eq!(
        edited, scene,
        "same values must not bump version, nonce, or time"
    );
}
