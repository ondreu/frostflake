//! Changes to many objects at once, planned on synthetic notebooks.

use std::collections::BTreeMap;

use pkm_objects::join::{Pick, values};
use pkm_retrieval::bulk::{BulkChange, BulkError, BulkPlan, BulkVault, Selection, plan};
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
    let flat = refused(&vault, &change).0;
    assert_eq!(flat, "property_kind_conflict");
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
        "---\ntype: Review\nof: Dune # it\nsee:\n  - '[[Dune#Two|x]]' # y\n  - [[Dune]]\n---\n"
    );
    assert!(after["Map.canvas"].contains("\"file\":\"Shelf/Dune.md\""));
    assert!(after[".frostflake/pinned.json"].contains("Shelf/Dune.md"));
    // The Trash holds the second object exactly as it was.
    assert_eq!(after[".trash/Old/Dune copy.md"], vault.notes[4].1);
    assert!(after[".trash-meta/Old/Dune copy.md.json"].contains("\"deleted_at_ms\":5"));
    assert!(!after.contains_key("Old/Dune copy.md"));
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
    assert!(plan(&pair("[l]: a\n", "[l]: a\n"), &merge(&[])).is_ok());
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
        "---\ntype: Book\nauthor: \"[[P]]\"\nstatus:\n---\n[[P]] and ![x](../Papers/pic.png)\n"
    );
    assert_eq!(
        after["Books/P.md"],
        "---\ntype: Book\nauthor:\nstatus:\n---\nP é\n"
    );
    assert_eq!(
        after["Notes/N.md"],
        "---\nabout: \"[[Same 2|it]]\"\n---\n[[Books/Same 2#Top]] [[Books/Same]] [p](../Books/P.md) [[P]]\r\n"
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
