//! A whole tree rearranged at once, as an import into objects does.

use pkm_retrieval::link_update::{
    LinkEdit, TreeMove, plan_file_links, plan_folder_links, plan_link_updates, plan_tree_links,
};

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
        <img src=\"../img/photo.png\"> `[[People/Ada Example]]`\n\n[ref]: ../img/photo.png\n[[Nowhere]]\n";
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
        <img src=\"../Attachments/photo.png\"> `[[People/Ada Example]]`\n\n[ref]: ../Attachments/photo.png\n[[Nowhere]]\n"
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

/// The app shows `![[photo.png]]` wherever the picture is, so a rename has to
/// reach that form too, and no other link of the vault.
#[test]
fn every_link_to_a_renamed_picture_follows_it_and_no_other_changes() {
    let note = "---\nfile: \"[[Assets/My photo.png]]\"\n---\n\
        ![[My photo.png|200]] ![[Assets/My photo.png]] ![p](../Assets/My%20photo.png) ![q](<../Assets/My photo.png>)\n\
        <img src=\"../Assets/My photo.png\"> `![[My photo.png]]`\n\n[ref]: ../Assets/My%20photo.png\n\
        [other](Elsewhere.md) ![[assets/OTHER.png]] <img src=\"../assets/other.png\"> [[Nowhere]]\n";
    let canvas = r#"{"nodes":[{"id":"a","type":"file","file":"Assets/My photo.png","x":0,"y":0,"width":1,"height":1},{"id":"b","type":"text","text":"![[My photo.png]] [[elsewhere]]","x":0,"y":0,"width":1,"height":1},{"id":"c","type":"file","file":"assets/other.png","x":0,"y":0,"width":1,"height":1}],"edges":[]}"#;
    let notes = [("Notes/A.md", note), ("Deep/Elsewhere.md", "")];
    let files = [
        "Assets/My photo.png".to_owned(),
        "Assets/other.png".to_owned(),
    ];
    let plan = plan_file_links(
        &notes,
        &[("Map.canvas", canvas)],
        &files,
        "Assets/My photo.png",
        "Assets/Sea view.png",
    );
    assert_eq!(plan.problems, []);
    assert_eq!(
        applied(note, "Notes/A.md", &plan.edits),
        note.replace("`![[My photo.png]]`", "`KEEP`")
            .replace("My photo", "Sea view")
            .replace("My%20photo", "Sea%20view")
            .replace("src=\"../Assets/Sea view", "src=\"../Assets/Sea%20view")
            .replace("`KEEP`", "`![[My photo.png]]`")
    );
    assert_eq!(
        applied(canvas, "Map.canvas", &plan.edits),
        canvas.replace("My photo", "Sea view")
    );
}

#[test]
fn what_looks_like_a_link_in_code_or_a_comment_stays() {
    let kept = "    <img src=\"Assets/pic.png\">\n    [r]: Assets/pic.png\n\n\
        > ```html\n> <img src=\"Assets/pic.png\">\n> ```\n\n\
        - item\n\n  ```html\n  <img src=\"Assets/pic.png\">\n  ```\n\n\
        <!--\n<img src=\"Assets/pic.png\">\n-->\n\n\
        %%\n<img src=\"Assets/pic.png\">\n%%\n\n";
    let note = format!("Text.\n\n{kept}<img src=\"Assets/pic.png\">\n\n[s]: Assets/pic.png\n");
    let files = ["Assets/pic.png".to_owned()];
    let plan = plan_file_links(
        &[("Home.md", &note)],
        &[],
        &files,
        "Assets/pic.png",
        "Assets/sea.png",
    );
    assert_eq!(
        applied(&note, "Home.md", &plan.edits),
        format!("Text.\n\n{kept}<img src=\"Assets/sea.png\">\n\n[s]: Assets/sea.png\n")
    );
}

#[test]
fn a_note_that_moves_alone_keeps_the_links_in_it() {
    let notes = [
        ("Work/A.md".to_owned(), "[Manual](manual.pdf)\n".to_owned()),
        ("B.md".to_owned(), "[A](Work/A.md)\n".to_owned()),
    ];
    let paths = ["Work/A.md", "Work/manual.pdf", "B.md"].map(str::to_owned);
    let plan = plan_folder_links(&notes, &[], &paths, "Work/A.md", "People/A.md");
    assert_eq!(plan.problems, []);
    assert_eq!(
        applied(&notes[0].1, "People/A.md", &plan.edits),
        "[Manual](../Work/manual.pdf)\n"
    );
    assert_eq!(
        applied(&notes[1].1, "B.md", &plan.edits),
        "[A](People/A.md)\n"
    );
}

#[test]
fn a_canvas_with_a_card_of_itself_is_edited_where_it_goes() {
    let canvas = r#"{"nodes":[{"id":"a","type":"file","file":"Board.canvas","x":0,"y":0,"width":1,"height":1}],"edges":[]}"#;
    let plan = plan_file_links(
        &[],
        &[("Board.canvas", canvas)],
        &["Board.canvas".to_owned()],
        "Board.canvas",
        "Deep/Moved.canvas",
    );
    assert_eq!(plan.edits.len(), 1);
    assert_eq!(plan.edits[0].path, "Deep/Moved.canvas");
    assert_eq!(
        applied(canvas, "Deep/Moved.canvas", &plan.edits),
        canvas.replace("Board.canvas", "Deep/Moved.canvas")
    );
}

#[test]
fn a_link_that_leads_nowhere_stops_a_picture_from_taking_its_name() {
    let notes = [("A.md", "![[Sea.png]]")];
    let canvas = r#"{"nodes":[{"id":"a","type":"file","file":"Sea.png","x":0,"y":0,"width":1,"height":1}],"edges":[]}"#;
    let files = ["Lake.png".to_owned()];
    let plan = plan_file_links(
        &notes,
        &[("M.canvas", canvas)],
        &files,
        "Lake.png",
        "Sea.png",
    );
    assert_eq!(plan.edits, []);
    assert_eq!(plan.problems.len(), 2);
    assert!(
        plan.problems
            .iter()
            .all(|problem| problem.reason == "would_resolve_elsewhere")
    );
}

#[test]
fn canvas_cards_follow_a_folder() {
    let card = |file: &str| {
        format!(
            r#"{{"nodes":[{{"id":"a","type":"file","file":"{file}","x":0,"y":0,"width":1,"height":1}}],"edges":[]}}"#
        )
    };
    let canvases = [
        ("Map.canvas".to_owned(), card("Old/Plan.md")),
        ("Old/In.canvas".to_owned(), card("Old/pic.png")),
    ];
    let paths = ["Map.canvas", "Old/In.canvas", "Old/Plan.md", "Old/pic.png"].map(str::to_owned);
    let plan = plan_folder_links(
        &[("Old/Plan.md".to_owned(), String::new())],
        &canvases,
        &paths,
        "Old",
        "New",
    );
    assert_eq!(plan.problems, []);
    assert_eq!(
        applied(&canvases[0].1, "Map.canvas", &plan.edits),
        card("New/Plan.md")
    );
    assert_eq!(
        applied(&canvases[1].1, "New/In.canvas", &plan.edits),
        card("New/pic.png")
    );
}
