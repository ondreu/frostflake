//! Changes to many objects at once, planned on synthetic notebooks.

use std::collections::BTreeMap;

use pkm_objects::{
    PropertyKind,
    join::{Pick, values},
};
use pkm_retrieval::bulk::{
    BulkChange, BulkError, BulkPlan, BulkVault, ListedBase, RenameScope, Selection, plan,
};
use serde_json::json;

const NOW: &str = "2026-12-22T10:00:00+01:00";
const BOOK: &str = "---\ntype: Book\nauthor: \"\"\nstatus: \"\"\nfrostflake:\n  plural: Books\n  choices:\n    status: [Reading, Read]\n---\n# {{title}}\n";
const PAPER: &str = "---\ntype: Paper\nwriter: \"\"\nstatus: \"\"\njournal: \"\"\nfrostflake:\n  plural: Papers\n  choices:\n    status: [Queued]\n---\n# {{title}}\n";
const QUOTE: &str =
    "---\ntype: Quote\nsource:\nfrostflake:\n  plural: Quotes\n  links:\n    source: Paper\n---\n";

fn vault(notes: &[(&str, &str)]) -> BulkVault {
    let owned = |list: &[(&str, &str)]| -> Vec<(String, String)> {
        list.iter()
            .map(|(path, source)| ((*path).to_owned(), (*source).to_owned()))
            .collect()
    };
    let mut all = owned(&[
        ("Templates/Book.md", BOOK),
        ("Templates/Paper.md", PAPER),
        ("Templates/Quote.md", QUOTE),
    ]);
    all.extend(owned(notes));
    BulkVault {
        paths: all.iter().map(|(path, _)| path.clone()).collect(),
        notes: all,
        templates: "Templates".into(),
        now: NOW.into(),
        now_ms: 5,
        ..BulkVault::default()
    }
}

/// The notebook after the plan, checking every revision on the way.
fn apply(vault: &BulkVault, plan: &BulkPlan) -> BTreeMap<String, String> {
    let mut files: BTreeMap<String, String> = vault
        .notes
        .iter()
        .chain(&vault.canvases)
        .chain(&vault.bases)
        .cloned()
        .collect();
    if let Some(text) = &vault.registry {
        files.insert(".obsidian/types.json".into(), text.clone());
    }
    if let Some(text) = &vault.pinned {
        files.insert(".frostflake/pinned.json".into(), text.clone());
    }
    let before = files.clone();
    for file in &plan.files {
        let Some(expected) = &file.expected_revision else {
            assert!(!before.contains_key(&file.path), "{} exists", file.path);
            files.insert(file.path.clone(), file.source.clone().unwrap());
            continue;
        };
        let mut text = before[&file.path].clone();
        assert_eq!(
            pkm_core::Revision::of(text.as_bytes()).to_string(),
            *expected
        );
        if let Some(splice) = &file.splice {
            text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
        }
        files.remove(&file.path);
        files.insert(file.to.clone().unwrap_or(file.path.clone()), text);
    }
    files
}

fn refused(vault: &BulkVault, change: &BulkChange) -> (&'static str, Option<String>) {
    let BulkError { code, at } = plan(vault, change).unwrap_err();
    (code, at)
}

#[test]
fn existing_types_get_dates_without_a_guess() {
    let mut vault = vault(&[
        (
            "A.md",
            "---\ntype: Book\ncreated: 2020-01-02\nauthor: é\n---\nText\n",
        ),
        ("B.md", "---\r\ntype: Book\r\n---\r\nText\r\n"),
        ("C.md", "---\ntype: Paper\n---\n"),
        ("Plain.md", "No type\n"),
    ]);
    let change = BulkChange::AddDates {
        types: vec!["Book".into()],
        keys: vec!["created".into(), "updated".into()],
    };
    let made = plan(&vault, &change).unwrap();
    assert_eq!(made.objects, ["A.md", "B.md"]);
    let after = apply(&vault, &made);
    assert_eq!(
        after["A.md"],
        "---\ntype: Book\ncreated: 2020-01-02\nauthor: é\nupdated:\n---\nText\n"
    );
    assert_eq!(
        after["B.md"],
        "---\r\ntype: Book\r\ncreated:\r\nupdated:\r\n---\r\nText\r\n"
    );
    assert_eq!(after["C.md"], "---\ntype: Paper\n---\n");
    let book = pkm_objects::definition_of(&after["Templates/Book.md"]).unwrap();
    for key in ["created", "updated"] {
        assert!(book.properties.iter().any(|p| p.key == key && p.auto));
    }
    assert!(after[".obsidian/types.json"].contains("datetime"));
    // Same request, same files, same ID; another request, another ID.
    assert_eq!(plan(&vault, &change).unwrap().id, made.id);
    vault.registry = Some("{\"created\":\"number\"}".into());
    // Something else by this name elsewhere: the type says it is a date here.
    let after = apply(&vault, &plan(&vault, &change).unwrap());
    let book = pkm_objects::definition_of(&after["Templates/Book.md"]).unwrap();
    let own = |key| {
        let mut all = book.properties.iter();
        all.any(|p| p.key == key && p.auto && p.own)
    };
    assert!(own("created") && !own("updated"));
    let registry = &after[".obsidian/types.json"];
    assert!(registry.contains("\"created\":\"number\""), "{registry}");
}

#[test]
fn the_files_of_a_new_type_take_no_link_over() {
    let vault = vault(&[
        ("Reading/Shelf/Novel.md", "# A novel\n"),
        ("C.md", "---\ntype: Book\n---\n"),
        (
            "N.md",
            "---\nof: '[[Novel]]'\n---\n[[Novel]] [[Novels.base]]\n",
        ),
    ]);
    let change = BulkChange::SplitType {
        from: "Book".into(),
        name: "Novel".into(),
        plural: "Novels".into(),
        select: Selection::Paths {
            paths: vec!["C.md".into()],
        },
    };
    let after = apply(&vault, &plan(&vault, &change).unwrap());
    assert!(after.contains_key("Templates/Novel.md"));
    assert_eq!(
        after["N.md"],
        "---\nof: '[[Shelf/Novel]]'\n---\n[[Shelf/Novel]] [[Novels.base]]\n"
    );
}

#[test]
fn a_type_is_split_by_each_selection() {
    let vault = vault(&[
        (
            "Shelf/A.md",
            "---\ntype: Book\ntags: [sf/space]\nstatus: Read\n---\nA\n",
        ),
        ("Shelf/B.md", "---\ntype: Book\nstatus: Reading\n---\n#sf\n"),
        ("C.md", "---\ntype: Book\ntags: [sfx]\n---\n"),
        ("Shelf/P.md", "---\ntype: Paper\ntags: [sf]\n---\n"),
    ]);
    let split = |select| BulkChange::SplitType {
        from: "Book".into(),
        name: "Novel".into(),
        plural: "Novels".into(),
        select,
    };
    let taken = |select| plan(&vault, &split(select)).unwrap().objects;
    let both = ["Shelf/A.md", "Shelf/B.md"];
    assert_eq!(taken(Selection::Tag { tag: "#SF".into() }), both);
    assert_eq!(
        taken(Selection::Folder {
            folder: "Shelf/".into()
        }),
        both
    );
    let status = |value| Selection::Property {
        key: "status".into(),
        value,
    };
    assert_eq!(taken(status(None)), both);
    assert_eq!(taken(status(Some(json!("Read")))), ["Shelf/A.md"]);
    let paths = |path: &str| Selection::Paths {
        paths: vec![path.into()],
    };
    assert_eq!(taken(paths("C.md")), ["C.md"]);
    assert_eq!(
        refused(&vault, &split(paths("Shelf/P.md"))).0,
        "nothing_selected"
    );
    assert_eq!(
        refused(
            &vault,
            &split(Selection::Paths {
                paths: vec!["C.md".into(), "Shelf/P.md".into()]
            })
        ),
        ("not_this_type", Some("Shelf/P.md".into()))
    );

    let after = apply(&vault, &plan(&vault, &split(paths("C.md"))).unwrap());
    assert_eq!(after["Novels/C.md"], "---\ntype: Novel\ntags: [sfx]\n---\n");
    assert_eq!(after["Templates/Book.md"], BOOK);
    let novel = pkm_objects::definition_of(&after["Templates/Novel.md"]).unwrap();
    let book = pkm_objects::definition_of(BOOK).unwrap();
    assert_eq!(novel.properties, book.properties);
    assert!(after["Views/Novels.base"].contains("Novel"));
    let taken_name = BulkChange::SplitType {
        from: "Book".into(),
        name: "paper".into(),
        plural: "Others".into(),
        select: paths("C.md"),
    };
    assert_eq!(refused(&vault, &taken_name).0, "exists");
}

#[test]
fn merged_types_keep_every_value() {
    let mut vault = vault(&[
        (
            "P.md",
            "---\ntype: Paper\nwriter: Ada\nstatus: Queued\njournal: J\nown: 1\n---\nP\n",
        ),
        ("Q.md", "---\ntype: Paper\nwriter: [x, y]\n---\nQ\n"),
        ("Quote.md", "---\ntype: Quote\nsource: \"[[P]]\"\n---\n"),
    ]);
    vault.bases = vec![(
        "Reading.base".into(),
        "filters:\n  and:\n    - type == \"Paper\"\n".into(),
    )];
    let change = BulkChange::MergeTypes {
        from: "Paper".into(),
        into: "Book".into(),
        mapping: BTreeMap::from([("writer".into(), "author".into())]),
        add: vec![],
    };
    let made = plan(&vault, &change).unwrap();
    assert_eq!(made.objects, ["P.md", "Q.md"]);
    let notices: Vec<_> = made
        .notices
        .iter()
        .map(|n| (n.code.as_str(), n.name.as_deref().unwrap_or_default()))
        .collect();
    assert_eq!(
        notices,
        [("value_kept", "writer"), ("only_in_notes", "journal")]
    );
    let after = apply(&vault, &made);
    let paper = values(&after["Books/P.md"]).unwrap();
    assert_eq!(paper["type"], "Book");
    assert_eq!(paper["author"], "Ada");
    assert_eq!((&paper["journal"], &paper["own"]), (&json!("J"), &json!(1)));
    // A list does not fit a text property, so it stays under its name.
    let kept = values(&after["Books/Q.md"]).unwrap();
    assert_eq!(kept["writer"], json!(["x", "y"]));
    assert_eq!(after["Quote.md"], vault.notes[5].1);
    let quote = pkm_objects::definition_of(&after["Templates/Quote.md"]).unwrap();
    assert_eq!(quote.properties[0].target.as_deref(), Some("Book"));
    assert_eq!(
        pkm_objects::template_of(&after["Templates/Paper.md"]).as_deref(),
        Some("Book")
    );
    let book = pkm_objects::definition_of(&after["Templates/Book.md"]).unwrap();
    let status = book.properties.iter().find(|p| p.key == "status").unwrap();
    assert_eq!(
        status.choices.as_deref().unwrap(),
        ["Reading", "Read", "Queued"]
    );
    assert!(after["Reading.base"].contains("type == \"Book\""));

    let with = BulkChange::MergeTypes {
        from: "Paper".into(),
        into: "Book".into(),
        mapping: BTreeMap::new(),
        add: vec!["journal".into()],
    };
    let after = apply(&vault, &plan(&vault, &with).unwrap());
    let book = pkm_objects::definition_of(&after["Templates/Book.md"]).unwrap();
    assert!(book.properties.iter().any(|p| p.key == "journal"));
}

#[test]
fn one_unreadable_note_stops_the_whole_change() {
    let vault = vault(&[
        ("P.md", "---\ntype: Paper\n---\n"),
        ("Bad.md", "---\ntype: Paper\nwriter: a\nwriter: b\n---\n"),
    ]);
    let change = BulkChange::MergeTypes {
        from: "Paper".into(),
        into: "Book".into(),
        mapping: BTreeMap::new(),
        add: vec![],
    };
    assert_eq!(
        refused(&vault, &change),
        ("unreadable_note", Some("Bad.md".into()))
    );
}

fn merge(choices: &[(&str, Pick)]) -> BulkChange {
    BulkChange::MergeObjects {
        keep: "Shelf/Dune.md".into(),
        other: "Old/Dune copy.md".into(),
        choices: choices
            .iter()
            .map(|(key, pick)| ((*key).to_owned(), *pick))
            .collect(),
    }
}

#[test]
fn two_objects_become_one_and_links_follow() {
    let mut vault = vault(&[
        (
            "Shelf/Dune.md",
            "---\ntype: Book\nauthor: Herbert\n---\n# Dune\nSee [[Dune copy#Two]].[^1]\n\n[^1]: mine",
        ),
        (
            "Old/Dune copy.md",
            "---\ntype: Book\nauthor: Frank\nstatus: Read\n---\n## Two\n[n](Near.md) ![p](pic.png) me [[Dune copy]] `[^1]`[^1]\n\n[^1]: theirs\n",
        ),
        ("Old/Near.md", "[d](<Dune copy.md>)\n"),
        ("Index.md", "[[Old/Dune copy|D]] [[Dune]]\n"),
        ("Q.md", "---\ntype: Quote\nsource: \"[[Dune copy]]\"\n---\n"),
        (
            "R.md",
            "---\ntype: Review\nof: Dune copy # it\nsee:\n  - '[[Old/Dune copy#Two|x]]' # y\n  - [[Dune copy]]\n---\n",
        ),
        (
            "Templates/Review.md",
            "---\ntype: Review\nof:\nfrostflake:\n  links:\n    of: Book\n---\n",
        ),
    ]);
    vault.paths.push("Old/pic.png".into());
    vault.paths.push("Map.canvas".into());
    vault.canvases = vec![(
        "Map.canvas".into(),
        "{\"nodes\":[{\"id\":\"a\",\"type\":\"file\",\"file\":\"Old/Dune copy.md\",\"x\":0,\"y\":0,\"width\":1,\"height\":1}],\"edges\":[]}".into(),
    )];
    vault.pinned = Some("{\"pinned\":[\"Old/Dune copy.md\"]}".into());
    let asked = plan(&vault, &merge(&[])).unwrap();
    assert!(!asked.decided());
    assert_eq!(asked.differences[0].key, "author");
    let made = plan(&vault, &merge(&[("author", Pick::Other)])).unwrap();
    assert!(made.decided());
    assert_ne!(asked.id, made.id);
    let after = apply(&vault, &made);
    assert_eq!(
        after["Shelf/Dune.md"],
        "---\ntype: Book\nauthor: Frank\nstatus: Read\n---\n# Dune\nSee [[Dune#Two]].[^1]\n\n[^1]: mine\n\n## Two\n[n](../Old/Near.md) ![p](../Old/pic.png) me [[Dune]] `[^1]`[^1-2]\n\n[^1-2]: theirs\n"
    );
    assert_eq!(after["Old/Near.md"], "[d](<../Shelf/Dune.md>)\n");
    assert_eq!(after["Index.md"], "[[Shelf/Dune|D]] [[Dune]]\n");
    assert_eq!(
        after["Q.md"],
        "---\ntype: Quote\nsource: \"[[Dune]]\"\n---\n"
    );
    assert_eq!(
        after["R.md"],
        "---\ntype: Review\nof: Dune # it\nsee:\n  - '[[Shelf/Dune#Two|x]]' # y\n  - [[Dune]]\n---\n"
    );
    assert!(after["Map.canvas"].contains("\"file\":\"Shelf/Dune.md\""));
    assert!(after[".frostflake/pinned.json"].contains("Shelf/Dune.md"));
    // The Trash holds the second object exactly as it was.
    assert_eq!(after[".trash/Old/Dune copy.md"], vault.notes[4].1);
    assert!(after[".trash-meta/Old/Dune copy.md.json"].contains("\"deleted_at_ms\":5"));
    assert!(!after.contains_key("Old/Dune copy.md"));
}

#[test]
fn a_footnote_in_code_over_two_lines_keeps_its_name() {
    let head = "---\ntype: Book\n---\n";
    let vault = vault(&[
        ("Shelf/Dune.md", &format!("{head}a[^1]\n\n[^1]: mine\n")),
        (
            "Old/Dune copy.md",
            &format!("{head}b[^1] `x\n[^1]` \\[^1] %%[^1]%% [^2]\n\n[^1]: see[^1]\n"),
        ),
    ]);
    let made = plan(&vault, &merge(&[])).unwrap();
    assert_eq!(
        apply(&vault, &made)["Shelf/Dune.md"],
        format!(
            "{head}a[^1]\n\n[^1]: mine\n\nb[^1-2] `x\n[^1]` \\[^1] %%[^1]%% [^2]\n\n[^1-2]: see[^1-2]\n"
        )
    );
}

#[test]
fn what_would_change_meaning_is_refused() {
    let pair = |a: &str, b: &str| {
        let head = "---\ntype: Book\n---\n";
        vault(&[
            ("Shelf/Dune.md", &format!("{head}{a}")),
            ("Old/Dune copy.md", &format!("{head}{b}")),
        ])
    };
    let code = |a, b| refused(&pair(a, b), &merge(&[])).0;
    assert_eq!(code("one ^x\n", "two ^x\n"), "same_block_id");
    assert_eq!(code("[l]: a\n", "[L]: b\n"), "same_link_label");
    assert_eq!(code("```\nopen\n", "x\n"), "open_code_block");
    assert_eq!(code("%%\nopen\n", "x\n"), "open_code_block");
    assert!(plan(&pair("[l]: a\n", "[l]: a\n"), &merge(&[])).is_ok());
    // What only looks like a name of a block or a link, in code or a quote.
    for (a, b) in [
        ("one ^x\n", "`a\n^x`\n"),
        ("[l]: a\n", "- one\n\n      [l]: b\n"),
        ("> ```\n> open\n\nend\n", "x\n"),
    ] {
        assert!(plan(&pair(a, b), &merge(&[])).is_ok(), "{a:?} {b:?}");
    }
    let other = vault(&[
        ("Shelf/Dune.md", "---\ntype: Book\n---\n"),
        ("Old/Dune copy.md", "---\ntype: Paper\n---\n"),
    ]);
    assert_eq!(refused(&other, &merge(&[])).0, "different_types");
}

#[test]
fn objects_move_to_the_folder_of_their_type_with_every_link() {
    let mut vault = vault(&[
        ("Books/Same.md", "---\ntype: Book\n---\nThe book\n"),
        (
            "Papers/Same.md",
            "---\ntype: Paper\nwriter: \"[[Papers/P]]\"\n---\n[[P]] and ![x](pic.png)\n",
        ),
        ("Papers/P.md", "---\ntype: Paper\n---\nP é\n"),
        (
            "Notes/N.md",
            "---\nabout: \"[[Papers/Same|it]]\"\n---\n[[Papers/Same#Top]] [[Books/Same]] [p](../Papers/P.md) [[P]]\r\n",
        ),
    ]);
    vault.paths.push("Papers/pic.png".into());
    vault.canvases = vec![(
        "Map.canvas".into(),
        "{\"nodes\":[{\"id\":\"a\",\"type\":\"file\",\"file\":\"Papers/P.md\",\"x\":0,\"y\":0,\"width\":9,\"height\":9}],\"edges\":[]}".into(),
    )];
    vault.pinned = Some("{\"pinned\": [\"Papers/P.md\"]}\n".into());
    let change = BulkChange::MergeTypes {
        from: "Paper".into(),
        into: "Book".into(),
        mapping: BTreeMap::from([("writer".into(), "author".into())]),
        add: vec![],
    };
    let made = plan(&vault, &change).unwrap();
    let after = apply(&vault, &made);
    assert_eq!(after["Books/Same.md"], "---\ntype: Book\n---\nThe book\n");
    assert_eq!(
        after["Books/Same 2.md"],
        "---\ntype: Book\nauthor: \"[[Books/P]]\"\nstatus:\n---\n[[P]] and ![x](../Papers/pic.png)\n"
    );
    assert_eq!(
        after["Books/P.md"],
        "---\ntype: Book\nauthor:\nstatus:\n---\nP é\n"
    );
    assert_eq!(
        after["Notes/N.md"],
        "---\nabout: \"[[Books/Same 2|it]]\"\n---\n[[Books/Same 2#Top]] [[Books/Same]] [p](../Books/P.md) [[P]]\r\n"
    );
    assert!(!after.keys().any(|path| path.starts_with("Papers/")));
    // The further template of the merged type is a definition, not an object.
    assert!(after.contains_key("Templates/Paper.md"));
    assert!(after["Map.canvas"].contains("\"Books/P.md\""));
    assert!(after[".frostflake/pinned.json"].contains("Books/P.md"));
    let notice = &made.notices[0];
    assert_eq!(
        (notice.code.as_str(), notice.name.as_deref()),
        ("renamed", Some("Same 2"))
    );
}

/// The hidden properties of a canvas follow too, and a link YAML would read
/// otherwise stays and is named by the file a person knows.
#[test]
fn properties_beside_a_canvas_follow_a_moved_object() {
    let mut vault = vault(&[
        ("Papers/Old/Shelf/P.md", "---\ntype: Paper\n---\nP\n"),
        ("Papers/Old/Shelf/Q.md", "---\ntype: Paper\n---\nQ\n"),
        ("Short, one/P.md", "Another P\n"),
        (
            ".Map.canvas.properties.md",
            "---\na: 'don''t [[Papers/Old/Shelf/Q]]'\nb: [[P]]\nc: '[[P]]'\n---\n",
        ),
    ]);
    vault.paths.retain(|path| !path.starts_with('.'));
    vault.paths.push("Map.canvas".into());
    let change = BulkChange::SplitType {
        from: "Paper".into(),
        name: "Essay".into(),
        plural: "Essays".into(),
        select: Selection::Paths {
            paths: vec![
                "Papers/Old/Shelf/P.md".into(),
                "Papers/Old/Shelf/Q.md".into(),
            ],
        },
    };
    let made = plan(&vault, &change).unwrap();
    let after = apply(&vault, &made);
    assert!(after.contains_key("Essays/P.md"), "{after:?}");
    // Two entries of a list is what a comma would make of the bare one.
    assert_eq!(
        after[".Map.canvas.properties.md"],
        "---\na: 'don''t [[Essays/Q]]'\nb: [[P]]\nc: '[[Short, one/P]]'\n---\n"
    );
    let named: Vec<_> = made
        .notices
        .iter()
        .filter(|notice| notice.code == "link_unwritten")
        .map(|notice| notice.path.as_deref())
        .collect();
    assert_eq!(named, [Some("Map.canvas")]);
}

/// The hidden note is where the properties are, not what the person changed.
#[test]
fn a_changed_canvas_is_named_by_its_file_and_stays_with_its_properties() {
    let mut vault = vault(&[
        ("Papers/P.md", "---\ntype: Paper\nstatus: Queued\n---\n"),
        (
            "Plans/.Map.canvas.properties.md",
            "---\ntype: Paper\nstatus: Queued\n---\n",
        ),
    ]);
    vault.paths.retain(|path| !path.contains("/."));
    vault.paths.push("Plans/Map.canvas".into());
    let both = ["Papers/P.md", "Plans/Map.canvas"];
    let rename = BulkChange::RenameProperty {
        key: "status".into(),
        to: "state".into(),
        only: None,
    };
    let made = plan(&vault, &rename).unwrap();
    assert_eq!(made.objects, both);
    let kind = BulkChange::ChangeKind {
        key: "status".into(),
        kind: PropertyKind::Number,
        target: None,
        many: false,
    };
    let made = plan(&vault, &kind).unwrap();
    let kept: Vec<_> = made
        .notices
        .iter()
        .filter(|notice| notice.code == "value_kept")
        .map(|notice| notice.path.as_deref().unwrap())
        .collect();
    assert_eq!(kept, both);
    let split = BulkChange::SplitType {
        from: "Paper".into(),
        name: "Essay".into(),
        plural: "Essays".into(),
        select: Selection::Paths {
            paths: both.map(str::to_owned).to_vec(),
        },
    };
    let made = plan(&vault, &split).unwrap();
    assert_eq!(made.objects, both);
    let after = apply(&vault, &made);
    assert!(after.contains_key("Essays/P.md"), "{after:?}");
    assert_eq!(
        after["Plans/.Map.canvas.properties.md"],
        "---\ntype: Essay\nstatus: Queued\n---\n"
    );
}

type Change<'a> = &'a dyn Fn(&mut BulkVault);

#[test]
fn the_id_names_everything_the_plan_read_but_not_the_time() {
    const DATED: &str = "---\ntype: Book\nauthor: \"\"\nupdated:\nfrostflake:\n  plural: Books\n  auto:\n    updated: true\n---\n";
    let made = |change: Change| {
        let mut vault = vault(&[
            (
                "Shelf/Dune.md",
                "---\ntype: Book\nupdated: 2020-01-01T00:00:00Z\n---\nOne\n",
            ),
            ("Old/Dune copy.md", "---\ntype: Book\n---\nTwo\n"),
            ("Aside.md", "Nothing to do with it\n"),
        ]);
        vault.notes[0].1 = DATED.into();
        vault.paths.push("Map.canvas".into());
        vault.canvases = vec![("Map.canvas".into(), "{}".into())];
        vault.paths.push("Views/Books.base".into());
        vault.bases = vec![("Views/Books.base".into(), "views: []\n".into())];
        vault.registry = Some("{}".into());
        vault.pinned = Some("{\"pinned\":[]}".into());
        vault.trash = vec![".trash/Gone.md".into()];
        change(&mut vault);
        plan(&vault, &merge(&[])).unwrap()
    };
    let first = made(&|_| {});
    let later = made(&|vault| {
        vault.now = "2026-12-23T11:00:00+01:00".into();
        vault.now_ms = 9;
        vault.paths.reverse();
    });
    assert_ne!(first.files, later.files);
    assert_eq!(first.id, later.id);
    let inputs: [(&str, Change); 10] = [
        ("template", &|vault| vault.notes[0].1.push('x')),
        ("other template", &|vault| vault.notes[1].1.push('x')),
        ("note", &|vault| vault.notes.last_mut().unwrap().1.push('x')),
        ("canvas", &|vault| vault.canvases[0].1.push(' ')),
        ("base", &|vault| vault.bases[0].1.push('\n')),
        ("path", &|vault| vault.paths.push("New.png".into())),
        ("registry", &|vault| vault.registry = None),
        ("pins", &|vault| vault.pinned = None),
        ("trash", &|vault| vault.trash.clear()),
        ("templates folder", &|vault| {
            // The same definitions, found elsewhere.
            vault.templates = "Forms".into();
            for (path, _) in &mut vault.notes {
                *path = path.replace("Templates/", "Forms/");
            }
        }),
    ];
    for (name, change) in inputs {
        assert_ne!(made(change).id, first.id, "{name}");
    }
}

#[test]
fn what_leads_nowhere_never_starts_to_show_a_moved_object() {
    let change = BulkChange::MergeTypes {
        from: "Paper".into(),
        into: "Book".into(),
        mapping: BTreeMap::new(),
        add: vec![],
    };
    let paper = ("Papers/P.md", "---\ntype: Paper\n---\nP\n");
    for card in ["Books/P.md", "books/p.md"] {
        let mut vault = vault(&[paper]);
        vault.paths.push("Map.canvas".into());
        vault.canvases = vec![(
            "Map.canvas".into(),
            json!({"nodes": [{"id": "a", "type": "file", "file": card, "x": 0, "y": 0, "width": 9, "height": 9}], "edges": []}).to_string(),
        )];
        assert_eq!(
            refused(&vault, &change),
            ("link_problems", Some("Map.canvas".into())),
            "{card}"
        );
    }
    // A link in a property is refused as one in the text is.
    for text in [
        "---\nsee: \"[[Books/P]]\"\n---\n",
        "---\nsee: 1\n---\n[[Books/P]]\n",
    ] {
        assert_eq!(
            refused(&vault(&[paper, ("Index.md", text)]), &change),
            ("link_problems", Some("Index.md".into()))
        );
    }
}

fn rename(key: &str, to: &str) -> BulkChange {
    BulkChange::RenameProperty {
        key: key.into(),
        to: to.into(),
        only: None,
    }
}

fn change_kind(key: &str, kind: PropertyKind) -> BulkChange {
    BulkChange::ChangeKind {
        key: key.into(),
        kind,
        target: None,
        many: false,
    }
}

fn notices<'a>(plan: &'a BulkPlan, code: &str) -> Vec<(Option<&'a str>, Option<&'a str>)> {
    plan.notices
        .iter()
        .filter(|notice| notice.code == code)
        .map(|notice| (notice.path.as_deref(), notice.name.as_deref()))
        .collect()
}

#[test]
fn a_property_gets_another_name_everywhere() {
    let mut vault = vault(&[
        (
            "A.md",
            "\u{feff}---\r\ntype: Book\r\nauthor: Herbert # him\r\nodd:   1\r\n---\r\nauthor: é\r\n",
        ),
        ("Plain.md", "---\n\"author\": [x]\n---\n"),
        ("None.md", "author: no frontmatter\n"),
        ("View.md", "```base\nfilters: author == \"x\"\n```\n"),
        ("Words.md", "The author said so.\n```js\nauthor\n```\n"),
    ]);
    vault.registry = Some("{\n  \"author\": \"text\",\n  \"mine\": \"number\"\n}\n".into());
    vault.bases = vec![(
        "Books.base".into(),
        "filters: 'author != \"author\"'\nviews:\n  - type: table\n    name: author\n    groupBy:\n      property: note.author\n      direction: ASC\n    order:\n      - file.name\n      - author\n".into(),
    )];
    let made = plan(&vault, &rename("author", "written_by")).unwrap();
    assert_eq!(made.objects, ["A.md", "Plain.md"]);
    assert_eq!(notices(&made, "view_in_note"), [(Some("View.md"), None)]);
    let after = apply(&vault, &made);
    assert_eq!(
        after["A.md"],
        "\u{feff}---\r\ntype: Book\r\nwritten_by: Herbert # him\r\nodd:   1\r\n---\r\nauthor: é\r\n"
    );
    assert_eq!(after["Plain.md"], "---\nwritten_by: [x]\n---\n");
    for same in ["None.md", "View.md", "Words.md", "Templates/Paper.md"] {
        assert!(made.files.iter().all(|file| file.path != same), "{same}");
    }
    let book = pkm_objects::definition_of(&after["Templates/Book.md"]).unwrap();
    assert_eq!(book.properties[0].key, "written_by");
    let registry: serde_json::Value = serde_json::from_str(&after[".obsidian/types.json"]).unwrap();
    assert_eq!(registry, json!({"written_by": "text", "mine": "number"}));
    assert_eq!(
        after["Books.base"],
        "filters: 'written_by != \"author\"'\nviews:\n  - type: table\n    name: author\n    groupBy:\n      property: note.written_by\n      direction: ASC\n    order:\n      - file.name\n      - written_by\n"
    );
}

#[test]
fn a_rename_that_would_lose_or_mix_values_is_refused() {
    let mut vault = vault(&[
        ("A.md", "---\ntype: Book\nauthor: a\nby: b\n---\n"),
        ("B.md", "---\npages: 3\n---\n"),
        ("Broken.md", "---\nodd: [\n---\n"),
    ]);
    let code = |vault: &BulkVault, key: &str, to: &str| refused(vault, &rename(key, to));
    assert_eq!(
        code(&vault, "author", "by"),
        ("property_exists", Some("A.md".into()))
    );
    assert_eq!(code(&vault, "nowhere", "by").0, "unknown_property");
    assert_eq!(code(&vault, "pages", "a b").0, "invalid_property_key");
    assert_eq!(code(&vault, "pages", "tags").0, "reserved_property");
    assert_eq!(code(&vault, "type", "kind").0, "reserved_property");
    assert_eq!(
        code(&vault, "odd", "even"),
        ("unreadable_note", Some("Broken.md".into()))
    );
    // What the registry says about a name nobody has is left over.
    vault.registry = Some("{\"pages\":\"number\",\"when\":\"date\"}".into());
    let made = plan(&vault, &rename("pages", "when")).unwrap();
    let registry = &apply(&vault, &made)[".obsidian/types.json"];
    let registry: serde_json::Value = serde_json::from_str(registry).unwrap();
    assert_eq!(registry, serde_json::json!({"when": "number"}));
    vault.notes[0].1 = BOOK.replace(
        "frostflake:\n",
        "created:\nfrostflake:\n  auto:\n    created: true\n",
    );
    assert_eq!(code(&vault, "created", "made").0, "automatic_property");
}

#[test]
fn a_rename_to_a_name_used_anywhere_else_is_refused() {
    let taken = |vault: &BulkVault, to: &str, path: &str| {
        assert_eq!(
            refused(vault, &rename("author", to)),
            ("property_exists", Some(path.into())),
            "{to}"
        );
    };
    let holder = ("A.md", "---\ntype: Book\nauthor: a\n---\n");
    // Another note, also one that only names it.
    taken(
        &vault(&[holder, ("B.md", "---\nby: b\n---\n")]),
        "by",
        "B.md",
    );
    taken(&vault(&[holder, ("B.md", "---\nby:\n---\n")]), "by", "B.md");
    // Another type, and a further template.
    taken(&vault(&[holder]), "writer", "Templates/Paper.md");
    let story = (
        "Templates/Story.md",
        "---\ntype: Book\nby: x\nfrostflake:\n  template: Book\n---\n",
    );
    taken(&vault(&[holder, story]), "by", "Templates/Story.md");
    // A note that names it but cannot be read may hold it as well.
    assert_eq!(
        refused(
            &vault(&[holder, ("Broken.md", "---\nby: [\n---\n")]),
            &rename("author", "by")
        ),
        ("unreadable_note", Some("Broken.md".into()))
    );
    // The word in a text is no property.
    assert!(
        plan(
            &vault(&[holder, ("B.md", "by: b\n")]),
            &rename("author", "by")
        )
        .is_ok()
    );
}

#[test]
fn values_follow_the_new_kind_or_stay_and_are_named() {
    let notes = [
        ("A.md", "---\npages: \"412\" # thick\n---\nx\n"),
        ("B.md", "---\r\npages: about 300\r\n---\r\n"),
        ("C.md", "---\npages:\n---\n"),
        ("D.md", "---\npages: \"007\"\n---\n"),
        ("E.md", "---\npages:\n  - \"12\"\n---\n"),
        ("F.md", "---\npages: 9.5\n---\n"),
    ];
    let mut vault = vault(&notes);
    vault.registry = Some("{\"pages\": \"text\"}\n".into());
    vault.bases = vec![(
        "V.base".into(),
        "filters: 'pages == \"412\"'\nviews:\n  - type: table\n    name: x\n".into(),
    )];
    let made = plan(&vault, &change_kind("pages", PropertyKind::Number)).unwrap();
    let after = apply(&vault, &made);
    assert_eq!(after["A.md"], "---\npages: 412 # thick\n---\nx\n");
    assert_eq!(after["E.md"], "---\npages: 12\n---\n");
    for same in ["B.md", "C.md", "D.md", "F.md", "V.base"] {
        assert!(made.files.iter().all(|file| file.path != same), "{same}");
    }
    assert_eq!(
        notices(&made, "value_kept"),
        [
            (Some("B.md"), Some("about 300")),
            (Some("D.md"), Some("007"))
        ]
    );
    assert_eq!(notices(&made, "view_compares"), [(Some("V.base"), None)]);
    assert_eq!(after[".obsidian/types.json"], "{\"pages\": \"number\"}\n");
    assert_eq!(made.objects, ["A.md", "E.md"]);
}

#[test]
fn each_kind_takes_what_fits_without_loss() {
    let to = |value: &str, kind| {
        let note = format!("---\nv: {value}\n---\n");
        let vault = vault(&[("A.md", &note)]);
        let made = plan(&vault, &change_kind("v", kind)).unwrap();
        let kept = !notices(&made, "value_kept").is_empty();
        let after = values(&apply(&vault, &made)["A.md"]).unwrap();
        (!kept).then(|| after["v"].clone())
    };
    use PropertyKind::{Checkbox, Date, List, Text};
    assert_eq!(to("[a, b]", Text), Some(json!("a, b")));
    assert_eq!(to("[\"Smith, J\", b]", Text), None);
    assert_eq!(to("412", Text), Some(json!("412")));
    assert_eq!(to("true", Text), Some(json!("true")));
    assert_eq!(
        to("\"[[Smith, J]], b\"", List),
        Some(json!(["[[Smith, J]]", "b"]))
    );
    assert_eq!(to("7", List), Some(json!(["7"])));
    assert_eq!(to("yes", Checkbox), Some(json!(true)));
    assert_eq!(to("maybe", Checkbox), None);
    assert_eq!(to("\"2026-12-24\"", Date), Some(json!("2026-12-24")));
    assert_eq!(to("soon", Date), None);
    assert_eq!(to("{a: 1}", Text), None);
    assert_eq!(to("[]", Text), Some(json!(null)));
}

#[test]
fn a_changed_kind_restates_every_definition() {
    let vault = vault(&[(
        "Templates/Novel.md",
        "---\ntype: Book\nstatus: Reading\nfrostflake:\n  template: true\n---\n",
    )]);
    let made = plan(&vault, &change_kind("status", PropertyKind::Checkbox)).unwrap();
    let after = apply(&vault, &made);
    for path in ["Templates/Book.md", "Templates/Paper.md"] {
        let definition = pkm_objects::definition_of(&after[path]).unwrap();
        let status = definition.properties.iter().find(|p| p.key == "status");
        assert_eq!(status.unwrap().choices, None);
        assert!(notices(&made, "choices_removed").contains(&(Some(path), None)));
    }
    assert_eq!(
        notices(&made, "preset_cleared"),
        [(Some("Templates/Novel.md"), None)]
    );
    assert!(made.objects.is_empty());
    // A link may point at one type or at any note, and only a link has one.
    let link = |target: Option<&str>| BulkChange::ChangeKind {
        key: "author".into(),
        kind: PropertyKind::Link,
        target: target.map(str::to_owned),
        many: false,
    };
    let any = apply(&vault, &plan(&vault, &link(None)).unwrap());
    let book = pkm_objects::definition_of(&any["Templates/Book.md"]).unwrap();
    assert_eq!(book.properties[0].kind, PropertyKind::Link);
    assert_eq!(book.properties[0].target, None);
    assert_eq!(refused(&vault, &link(Some("Nobody"))).0, "unknown_type");
    let linked = apply(&vault, &plan(&vault, &link(Some("Paper"))).unwrap());
    let book = pkm_objects::definition_of(&linked["Templates/Book.md"]).unwrap();
    assert_eq!(book.properties[0].target.as_deref(), Some("Paper"));
}

#[test]
fn a_type_starts_from_the_template_that_was_chosen() {
    let further = |name: &str| {
        format!(
            "---\r\ntype: Book\r\nauthor: {name}\r\nfrostflake:\r\n  template: true\r\n---\r\n{name}\r\n"
        )
    };
    let (novel, essay) = (further("Novel"), further("Essay"));
    let mut vault = vault(&[
        ("Templates/Novel.md", &novel),
        ("Templates/Essay.md", &essay),
    ]);
    let choose = |template: Option<&str>| BulkChange::DefaultTemplate {
        name: "Book".into(),
        template: template.map(str::to_owned),
    };
    let default = |files: &BTreeMap<String, String>| {
        let notes = files.iter().map(|(path, text)| (&**path, &**text));
        pkm_objects::further_templates(notes, "Book").1
    };
    let mut keep = |template: Option<&str>| {
        let made = plan(&vault, &choose(template)).unwrap();
        let after = apply(&vault, &made);
        for (path, text) in &mut vault.notes {
            text.clone_from(&after[path]);
        }
        after
    };
    assert_eq!(
        default(&keep(Some("Templates/Novel.md"))).as_deref(),
        Some("Templates/Novel.md")
    );
    // Another one takes the mark over; the type's own takes it away.
    assert_eq!(
        default(&keep(Some("Templates/Essay.md"))).as_deref(),
        Some("Templates/Essay.md")
    );
    let after = keep(Some("Templates/Book.md"));
    assert_eq!(default(&after), None);
    assert_eq!(after["Templates/Novel.md"], novel);
    assert_eq!(after["Templates/Essay.md"], essay);
    assert_eq!(
        refused(&vault, &choose(Some("Templates/Paper.md"))).0,
        "missing_template"
    );
}

#[test]
fn a_merged_type_brings_no_default_template() {
    let further = "---\ntype: Paper\nfrostflake:\n  template: true\n  default: true\n---\n";
    let vault = vault(&[("Templates/Draft.md", further)]);
    let merge = BulkChange::MergeTypes {
        from: "Paper".into(),
        into: "Book".into(),
        mapping: BTreeMap::new(),
        add: Vec::new(),
    };
    let after = apply(&vault, &plan(&vault, &merge).unwrap());
    let notes = after.iter().map(|(path, text)| (&**path, &**text));
    let (all, default) = pkm_objects::further_templates(notes, "Book");
    assert_eq!(all, ["Templates/Draft.md", "Templates/Paper.md"]);
    assert_eq!(default, None);
}

#[test]
fn one_value_reaches_every_object_without_its_own() {
    let mut vault = vault(&[
        ("None.md", "---\ntype: Book\nauthor: é\n---\nText\n"),
        (
            "Empty.md",
            "---\r\ntype: Book\r\ncover: # later\r\n---\r\nText\r\n",
        ),
        ("Own.md", "---\ntype: Book\ncover: \"[[mine.png]]\"\n---\n"),
        ("Paper.md", "---\ntype: Paper\n---\n"),
        ("Plain.md", "No type\n"),
    ]);
    let before: BTreeMap<String, String> = vault.notes.iter().cloned().collect();
    let fill = |value: Option<&str>| BulkChange::FillProperty {
        name: "Book".into(),
        key: "cover".into(),
        value: value.map(str::to_owned),
    };
    let cover = |files: &BTreeMap<String, String>, path: &str| {
        pkm_objects::join::values(&files[path])
            .unwrap()
            .get("cover")
            .cloned()
    };
    let mut keep = |value: Option<&str>| {
        let made = plan(&vault, &fill(value)).unwrap();
        let after = apply(&vault, &made);
        for (path, text) in &mut vault.notes {
            text.clone_from(&after[path]);
        }
        (made.objects, after)
    };
    let (objects, after) = keep(Some("[[shelf.png]]"));
    assert_eq!(objects, ["Empty.md", "None.md"]);
    for path in ["Templates/Book.md", "None.md", "Empty.md"] {
        assert_eq!(cover(&after, path), Some("[[shelf.png]]".into()), "{path}");
    }
    assert!(after["Empty.md"].ends_with("\r\n---\r\nText\r\n"));
    for path in ["Own.md", "Paper.md", "Plain.md"] {
        assert_eq!(after[path], before[path], "{path}");
    }
    // Another one goes to those that had the first; an own one still stays.
    let (objects, after) = keep(Some("frostflake:dawn"));
    assert_eq!(objects, ["Empty.md", "None.md"]);
    assert_eq!(cover(&after, "None.md"), Some("frostflake:dawn".into()));
    assert_eq!(after["Own.md"], before["Own.md"]);
    // Taken away, nothing empty is left.
    let (_, after) = keep(None);
    assert_eq!(after["None.md"], before["None.md"]);
    assert_eq!(cover(&after, "Templates/Book.md"), None);
    assert_eq!(after["Own.md"], before["Own.md"]);
    let asked = |key: &str| {
        let change = BulkChange::FillProperty {
            name: "Book".into(),
            key: key.into(),
            value: Some("x".into()),
        };
        refused(&vault, &change).0
    };
    assert_eq!(asked("type"), "reserved_property");
    assert_eq!(asked(" "), "invalid_request");
}

const LISTS: &str = "filters:\n  and:\n    - file.inFolder(\"Work\")\n    - 'stav != \"done\"'\nformulas:\n  late: if(stav == \"open\", termin, \"\")\nproperties:\n  note.stav:\n    displayName: Stav prace\nviews:\n  - type: table\n    name: All\n    order: [file.name, stav, note.termin]\n    sort:\n      - property: note.stav\n        direction: ASC\n  - type: board\n    name: Board\n    groupBy:\n      property: stav\n      direction: ASC\n";

fn listed(key: &str, to: &str, notes: &[&str], more: RenameScope) -> BulkChange {
    BulkChange::RenameProperty {
        key: key.into(),
        to: to.into(),
        only: Some(Box::new(RenameScope {
            base: if more.base.is_empty() {
                "Work.base".into()
            } else {
                more.base
            },
            notes: notes.iter().map(|path| (*path).to_owned()).collect(),
            ..more
        })),
    }
}

fn codes(plan: &BulkPlan) -> Vec<(&str, Option<&str>)> {
    let told = plan.notices.iter();
    told.map(|n| (n.code.as_str(), n.path.as_deref().or(n.name.as_deref())))
        .collect()
}

fn folder(extra: &[(&str, &str)]) -> BulkVault {
    let mut vault = vault(&[
        (
            "Work/A.md",
            "---\nstav: open # now\ntermin: 2027-01-01\n---\nstav: text\n",
        ),
        ("Work/B.md", "---\r\ntermin:\r\n\"stav\": done\r\n---\r\n"),
        ("Work/C.md", "no properties\n"),
    ]);
    for (path, text) in extra {
        let into = if path.ends_with(".base") {
            &mut vault.bases
        } else {
            &mut vault.notes
        };
        into.push(((*path).to_owned(), (*text).to_owned()));
    }
    vault.bases.push(("Work.base".into(), LISTS.into()));
    vault
}

const WORK: [&str; 3] = ["Work/A.md", "Work/B.md", "Work/C.md"];

#[test]
fn a_rename_from_a_base_writes_its_notes_and_everything_that_reads_them() {
    let mut vault = folder(&[
        ("Other.base", "views:\n  - type: table\n    order: [stav]\n"),
        (
            "Home.md",
            "Intro\n\n```base\nfilters: stav == \"open\"\nviews:\n  - type: list\n```\nstav\n",
        ),
    ]);
    vault.registry = Some("{\"types\": {\"stav\": \"text\"}, \"x\": 1}".into());
    let made = plan(
        &vault,
        &listed("stav", "Stav úkolu", &WORK, RenameScope::default()),
    )
    .unwrap();
    assert_eq!(made.objects, ["Work/A.md", "Work/B.md"]);
    assert_eq!(codes(&made), []);
    let files = apply(&vault, &made);
    assert_eq!(
        files["Work/A.md"],
        "---\nStav úkolu: open # now\ntermin: 2027-01-01\n---\nstav: text\n"
    );
    assert_eq!(
        files["Work/B.md"],
        "---\r\ntermin:\r\nStav úkolu: done\r\n---\r\n"
    );
    assert_eq!(files["Work/C.md"], "no properties\n");
    let base = &files["Work.base"];
    assert!(!base.contains("stav"), "{base}");
    assert!(!base.contains("Stav prace"), "{base}");
    // Filter, formula, the property and its label, column, sort and group.
    assert_eq!(base.matches("Stav úkolu").count(), 7, "{base}");
    assert!(base.contains("displayName: Stav úkolu"), "{base}");
    pkm_retrieval::bases::Base::parse(base).unwrap();
    assert!(files["Other.base"].contains("[Stav úkolu]"));
    assert!(files["Home.md"].contains("note[\"Stav úkolu\"] == \"open\""));
    assert!(files["Home.md"].ends_with("```\nstav\n"));
    let kinds: serde_json::Value = serde_json::from_str(&files[".obsidian/types.json"]).unwrap();
    assert_eq!(kinds, json!({"types": {"Stav úkolu": "text"}, "x": 1}));
}

#[test]
fn notes_outside_the_base_keep_the_name_and_so_does_what_lists_them() {
    let both = "views:\n  - type: table\n    order: [stav]\n";
    let mut vault = folder(&[
        ("Home/D.md", "---\nstav: open\n---\n"),
        ("Both.base", both),
        ("Home.base", both),
        ("Inner.base", both),
        ("Unknown.base", both),
    ]);
    vault.registry = Some("{\"stav\": \"text\"}".into());
    let lists = |path: &str, notes: &[&str]| ListedBase {
        path: path.into(),
        fence: None,
        notes: notes.iter().map(|path| (*path).to_owned()).collect(),
    };
    let more = RenameScope {
        listed: vec![
            lists("Both.base", &["Work/A.md", "Home/D.md"]),
            lists("Home.base", &["Home/D.md"]),
            lists("Inner.base", &["Work/A.md"]),
        ],
        ..RenameScope::default()
    };
    let made = plan(&vault, &listed("stav", "state", &WORK, more)).unwrap();
    assert_eq!(
        codes(&made),
        [
            ("view_mixed", Some("Both.base")),
            ("view_unsure", Some("Unknown.base")),
        ]
    );
    let files = apply(&vault, &made);
    assert_eq!(files["Home/D.md"], "---\nstav: open\n---\n");
    assert_eq!(files["Home.base"], both);
    assert_eq!(files["Both.base"], both);
    assert!(files["Inner.base"].contains("[state]"));
    assert!(files["Work.base"].contains("state"));
    let kinds: serde_json::Value = serde_json::from_str(&files[".obsidian/types.json"]).unwrap();
    assert_eq!(kinds, json!({"stav": "text", "state": "text"}));
}

#[test]
fn a_note_changed_meanwhile_or_unreadable_is_left_and_named() {
    let vault = folder(&[("Work/Odd.md", "---\nstav: [a\n---\n")]);
    let notes = ["Work/A.md", "Work/B.md", "Work/Odd.md"];
    let more = RenameScope {
        skip: vec!["Work/B.md".into()],
        ..RenameScope::default()
    };
    let made = plan(&vault, &listed("stav", "state", &notes, more)).unwrap();
    assert_eq!(made.objects, ["Work/A.md"]);
    let mut told = codes(&made);
    told.sort_unstable();
    assert_eq!(
        told,
        [
            ("changed_meanwhile", Some("Work/B.md")),
            ("not_renamed", Some("Work/Odd.md")),
        ]
    );
    assert!(made.files.iter().all(|file| file.path != "Work/B.md"));
}

#[test]
fn a_base_in_a_note_is_renamed_with_the_note_it_is_in() {
    let fence = "filters: file.folder == this.file.folder && stav != this.stav\nviews:\n  - type: table\n    order: [stav]\n";
    let note = format!("---\nstav: open\n---\n~~~ base\n{fence}~~~\n");
    let vault = folder(&[("Work/Home.md", &note), ("Far.md", "---\nstav: x\n---\n")]);
    let more = RenameScope {
        base: "Work/Home.md".into(),
        fence: Some(fence.trim_end().into()),
        ..RenameScope::default()
    };
    let made = plan(
        &vault,
        &listed("stav", "state", &["Work/A.md", "Work/Home.md"], more),
    )
    .unwrap();
    assert_eq!(made.objects, ["Work/A.md", "Work/Home.md"]);
    let files = apply(&vault, &made);
    assert_eq!(
        files["Work/Home.md"],
        "---\nstate: open\n---\n~~~ base\nfilters: file.folder == this.file.folder && state != this.state\nviews:\n  - type: table\n    order: [state]\n~~~\n"
    );
}

#[test]
fn a_property_of_a_type_is_renamed_for_the_type() {
    let mut vault = vault(&[
        ("Books/A.md", "---\ntype: Book\nstatus: Read\n---\n"),
        ("Books/B.md", "---\ntype: Book\nstatus: Reading\n---\n"),
        ("Papers/P.md", "---\ntype: Paper\nstatus: Queued\n---\n"),
    ]);
    vault.bases = vec![(
        "Work.base".into(),
        "views:\n  - type: table\n    order: [status]\n".into(),
    )];
    let change = listed("status", "state", &["Books/A.md"], RenameScope::default());
    let made = plan(&vault, &change).unwrap();
    assert_eq!(made.objects, ["Books/A.md", "Books/B.md"]);
    assert_eq!(codes(&made), [("type_follows", Some("Book"))]);
    let files = apply(&vault, &made);
    let types = pkm_objects::definition_of(&files["Templates/Book.md"]).unwrap();
    assert!(
        types
            .properties
            .iter()
            .any(|p| p.key == "state" && p.choices.is_some())
    );
    assert_eq!(files["Templates/Paper.md"], PAPER);
    let spaced = listed(
        "status",
        "The state",
        &["Books/A.md"],
        RenameScope::default(),
    );
    assert_eq!(refused(&vault, &spaced).0, "invalid_property");
}

#[test]
fn a_rename_from_a_base_never_joins_two_properties() {
    let vault = folder(&[("Work/D.md", "---\nstate: x\n---\n")]);
    let notes = ["Work/A.md", "Work/D.md"];
    let refuse = |to: &str, notes: &[&str]| {
        refused(&vault, &listed("stav", to, notes, RenameScope::default()))
    };
    assert_eq!(
        refuse("state", &notes),
        ("property_exists", Some("Work/D.md".into()))
    );
    assert_eq!(refuse("tags", &WORK).0, "reserved_property");
    assert_eq!(refuse("a: b", &WORK).0, "invalid_property");
    let gone = RenameScope {
        base: "Gone.base".into(),
        ..RenameScope::default()
    };
    let change = listed("stav", "phase", &WORK, gone);
    assert_eq!(refused(&vault, &change).0, "view_not_found");
}
