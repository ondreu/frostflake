//! (Moved from pkm-web with the lazy workflows split.)
//! Base queries over the web boundary: the optional `path` gives `this`
//! its base file; without it, `this` is null, as before.

use pkm_workflows_web::{query_base, status};
use serde_json::{Value, json};

const NOW: i64 = 20_794 * 86_400_000 + 10 * 3_600_000;

fn query(request: &Value) -> Value {
    let (code, json) = query_base(request.to_string().as_bytes());
    assert_eq!(code, status::OK, "{json}");
    serde_json::from_str(&json).unwrap()
}

fn request(base: &str, path: Option<&str>) -> Value {
    let mut request = json!({
        "base": base,
        "view": 0,
        "now_ms": NOW,
        "notes": [
            {"path": "Views/Kanban.md", "size": 0, "mtime_ms": null, "text": "# Kanban\n"},
            {"path": "Other/Note.md", "size": 0, "mtime_ms": null, "text": "# Note\n"}
        ]
    });
    if let Some(path) = path {
        request["path"] = json!(path);
    }
    request
}

const FOLDER_BASE: &str = "formulas:\n  folder: 'this.file.folder'\nviews:\n  - type: table\n    name: Here\n    order: [file.name, formula.folder]\n";

const INSIDE_BASE: &str = "filters: 'file.inFolder(this.file.folder)'\nformulas:\n  folder: 'this.file.folder'\nviews:\n  - type: table\n    name: Here\n    order: [file.name, formula.folder]\n";

#[test]
fn the_path_gives_this_its_folder() {
    let result = query(&request(FOLDER_BASE, Some("Views/Projects.base")));
    assert_eq!(result["unsupported"], json!([]));
    assert_eq!(result["groups"][0]["rows"][0]["cells"][1], json!("Views"));
    let inside = query(&request(INSIDE_BASE, Some("Views/Projects.base")));
    assert_eq!(inside["unsupported"], json!([]));
    let paths: Vec<&str> = inside["groups"][0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["path"].as_str().unwrap())
        .collect();
    assert_eq!(paths, ["Views/Kanban.md"]);
}

#[test]
fn without_a_path_this_is_null() {
    let result = query(&request(FOLDER_BASE, None));
    assert_eq!(result["unsupported"], json!([]));
    assert_eq!(result["groups"][0]["rows"][0]["cells"][1], Value::Null);
    // Nothing is in null's folder.
    let inside = query(&request(INSIDE_BASE, None));
    assert_eq!(inside["unsupported"], json!([]));
    assert_eq!(inside["total"], json!(0));
}

/// The automatic base is built from the same notes the host sends for a
/// starter vault. Every object-type view must show only that type's notes,
/// while "All notes" keeps every note. This pins the web boundary the
/// browser uses (`base: null`, `view: <index>`) end to end.
#[test]
fn automatic_type_views_show_only_notes_of_that_type() {
    let starter = json!({
        "view": 0,
        "now_ms": NOW,
        "notes": [
            {"path": "People/Ada Example.md", "size": 0, "mtime_ms": null,
             "text": "---\ntype: Person\norganization: Example Studio\n---\n# Ada\n"},
            {"path": "People/Grace Hopper.md", "size": 0, "mtime_ms": null,
             "text": "---\ntype: Person\norganization: Navy\n---\n# Grace\n"},
            {"path": "Projects/Atlas.md", "size": 0, "mtime_ms": null,
             "text": "---\ntype: Project\nstatus: Todo\nauthor: Ada\n---\n# Atlas\n"},
            {"path": "Inbox/Welcome capture.md", "size": 0, "mtime_ms": null,
             "text": "# Welcome\n"},
            {"path": "Start here.md", "size": 0, "mtime_ms": null,
             "text": "# Start here\n"},
        ]
    });
    let all = query(&starter);
    let names: Vec<&str> = all["views"]
        .as_array()
        .unwrap()
        .iter()
        .map(|view| view["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["All notes", "Person", "Project"]);
    assert_eq!(all["total"], json!(5), "All notes keeps every note");

    let mut person_request = starter.clone();
    person_request["view"] = json!(1);
    let person = query(&person_request);
    let person_paths: Vec<&str> = person["groups"][0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["path"].as_str().unwrap())
        .collect();
    assert_eq!(
        person_paths,
        ["People/Ada Example.md", "People/Grace Hopper.md"]
    );

    let mut project_request = starter.clone();
    project_request["view"] = json!(2);
    let project = query(&project_request);
    let project_paths: Vec<&str> = project["groups"][0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["path"].as_str().unwrap())
        .collect();
    assert_eq!(project_paths, ["Projects/Atlas.md"]);
}
