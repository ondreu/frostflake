//! A whole tree rearranged at once, as an import into objects does.

use pkm_retrieval::link_update::{LinkEdit, TreeMove, plan_link_updates, plan_tree_links};

fn applied(source: &str, path: &str, edits: &[LinkEdit]) -> String {
    let mut out = source.to_owned();
    for edit in edits.iter().filter(|edit| edit.path == path).rev() {
        assert_eq!(&source[edit.start_byte..edit.end_byte], edit.removed);
        out.replace_range(edit.start_byte..edit.end_byte, &edit.inserted);
    }
    out
}

#[test]
fn a_title_of_a_markdown_link_survives_a_move() {
    let notes = [
        (
            "A.md".to_owned(),
            "[b](B.md \"The title\") [c](<B.md> 'T')".to_owned(),
        ),
        ("B.md".to_owned(), String::new()),
    ];
    let plan = plan_link_updates(&notes, &[], "B.md", "Sub/B.md");
    assert_eq!(plan.problems, []);
    assert_eq!(
        applied(&notes[0].1, "A.md", &plan.edits),
        "[b](Sub/B.md \"The title\") [c](<Sub/B.md> 'T')"
    );
}

#[test]
fn every_kind_of_link_follows_its_file() {
    let note = "---\nauthor: \"[[People/Ada Example|Ada]]\"\n---\n\
        [[Ada Example]] ![[img/photo.png|200]] ![p](../img/photo.png) [m](Ada%20Example.md)\n\
        <img src=\"../img/photo.png\"> `[[People/Ada Example]]`\n[ref]: ../img/photo.png\n[[Nowhere]]\n";
    let canvas = r#"{"nodes":[{"id":"a","type":"file","file":"Books/Dune.md","x":0,"y":0,"width":1,"height":1},{"id":"b","type":"text","text":"[[Books/Dune]]","x":0,"y":0,"width":1,"height":1}],"edges":[]}"#;
    let moved = |path: &str| match path {
        "Books/Dune.md" => "Read/Dune.md".to_owned(),
        "People/Ada Example.md" => "Contacts/Ada Example.md".to_owned(),
        "img/photo.png" => "Attachments/photo.png".to_owned(),
        "map.canvas" => "Canvases/map.canvas".to_owned(),
        other => other.to_owned(),
    };
    let result = plan_tree_links(&TreeMove {
        notes: &[("Books/Dune.md", note), ("People/Ada Example.md", "")],
        canvases: &[("map.canvas", canvas)],
        files: &["img/photo.png".to_owned()],
        added: &["Files/photo.png.md".to_owned()],
        moved: &moved,
    });
    assert_eq!(
        applied(note, "Read/Dune.md", &result.plan.edits),
        "---\nauthor: \"[[Contacts/Ada Example|Ada]]\"\n---\n\
        [[Ada Example]] ![[Attachments/photo.png|200]] ![p](../Attachments/photo.png) [m](../Contacts/Ada%20Example.md)\n\
        <img src=\"../Attachments/photo.png\"> `[[People/Ada Example]]`\n[ref]: ../Attachments/photo.png\n[[Nowhere]]\n"
    );
    let new_canvas = applied(canvas, "Canvases/map.canvas", &result.plan.edits);
    assert!(
        new_canvas.contains(r#""file":"Read/Dune.md""#),
        "{new_canvas}"
    );
    assert!(new_canvas.contains("[[Read/Dune]]"), "{new_canvas}");
    assert_eq!(result.plan.problems, []);
    assert_eq!(
        result.broken,
        [("Books/Dune.md".to_owned(), "Nowhere".to_owned())]
    );
}

#[test]
fn names_that_differ_only_in_case_stay_apart() {
    let canvas = r#"{"nodes":[{"id":"a","type":"file","file":"Dune.md","x":0,"y":0,"width":1,"height":1}],"edges":[]}"#;
    let result = plan_tree_links(&TreeMove {
        notes: &[("Dune.md", ""), ("dune.MD", "")],
        canvases: &[("map.canvas", canvas)],
        files: &[],
        added: &[],
        moved: &|path| match path {
            "Dune.md" => "A/One.md".to_owned(),
            "dune.MD" => "A/Two.md".to_owned(),
            other => other.to_owned(),
        },
    });
    let out = applied(canvas, "map.canvas", &result.plan.edits);
    assert!(out.contains(r#""file":"A/One.md""#), "{out}");
}
