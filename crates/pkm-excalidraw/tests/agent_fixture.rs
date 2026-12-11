//! The "drawing an agent created" fixture: the app tests open
//! `Drawings/Agent.excalidraw.md`, which is this scene written by the core.
//! Run with `UPDATE_FIXTURES=1` once to rewrite the checked-in file.

use pkm_excalidraw::agent::{Context, ElementInput, Shape, create_scene, list};
use pkm_excalidraw::format::{new_file, parse};

const PATH: &str = "Agent.excalidraw.md";
const FIXTURE: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/Agent.excalidraw.md"
);

fn cx() -> Context {
    Context {
        seed: "fixture".into(),
        now_ms: 1_765_350_000_000,
    }
}

fn element(id: &str, kind: Shape, x: f64, y: f64) -> ElementInput {
    ElementInput {
        id: Some(id.into()),
        shape: Some(kind),
        x: Some(x),
        y: Some(y),
        ..Default::default()
    }
}

fn agent_file() -> String {
    let elements = vec![
        ElementInput {
            text: Some("Pump".into()),
            ..element("pump", Shape::Rectangle, 0.0, 0.0)
        },
        element("tank", Shape::Ellipse, 300.0, 0.0),
        ElementInput {
            start: Some("pump".into()),
            end: Some("tank".into()),
            ..element("flow", Shape::Arrow, 0.0, 0.0)
        },
        ElementInput {
            text: Some("Agent drawing".into()),
            ..element("note", Shape::Text, 0.0, 150.0)
        },
    ];
    let scene = create_scene(&elements, &cx()).expect("scene");
    new_file(PATH, &scene).expect("new file")
}

#[test]
fn agent_fixture_matches_checked_in_file() {
    let text = agent_file();
    if std::env::var("UPDATE_FIXTURES").is_ok() {
        std::fs::write(FIXTURE, &text).expect("write fixture");
    }
    let expected = std::fs::read_to_string(FIXTURE).expect("read fixture");
    assert_eq!(
        text, expected,
        "rerun with UPDATE_FIXTURES=1 after an intended change"
    );
}

#[test]
fn agent_fixture_parses_back_with_its_elements() {
    let drawing = parse(PATH, &agent_file()).expect("the fixture parses as a drawing");
    let views = list(&drawing.scene).expect("list");
    let kinds: Vec<&str> = views.iter().map(|view| view.kind.as_str()).collect();
    assert!(kinds.contains(&"rectangle"), "{kinds:?}");
    assert!(kinds.contains(&"ellipse"), "{kinds:?}");
    assert!(kinds.contains(&"arrow"), "{kinds:?}");
    assert!(kinds.contains(&"text"), "{kinds:?}");
    assert_eq!(views.iter().filter(|view| view.kind == "text").count(), 2);
}
