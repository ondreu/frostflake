//! Notebooks of many shapes turned into objects. Every plan made here also
//! goes through [`check`]: nothing dropped, every link still leading to the
//! same note, every property still there.

use std::collections::{BTreeMap, HashMap, HashSet};

use pkm_import::{
    ImportPlan,
    objects::{Choices, From, PropertyChoice, ReasonKind, Suggestion, Suggestions, TypeChoice},
    planning::{Prepared, Snapshot, SourceEntry},
    planning_pure::{build_snapshot, finish, plan_snapshot, rebuild_snapshot, suggest},
};
use pkm_retrieval::{links::LinkResolver, metadata};
use serde_json::Value;

fn vault(files: &[(&str, &str)]) -> Snapshot {
    let entries = files
        .iter()
        .map(|(path, text)| SourceEntry {
            path: (*path).to_owned(),
            size: text.len(),
            bytes: text.as_bytes().to_vec(),
        })
        .collect();
    build_snapshot(entries, Vec::new(), Vec::new(), false).unwrap()
}

fn kind<'a>(found: &'a Suggestions, name: &str) -> &'a Suggestion {
    found
        .types
        .iter()
        .find(|kind| kind.name == name)
        .unwrap_or_else(|| panic!("no {name} in {:#?}", found.types))
}

fn sure(found: &Suggestions, name: &str) -> usize {
    found
        .types
        .iter()
        .find(|kind| kind.name == name)
        .map_or(0, |kind| kind.sure.len())
}

fn recommended(found: &Suggestions) -> Vec<&str> {
    let mut names: Vec<&str> = found
        .types
        .iter()
        .filter(|kind| kind.recommended)
        .map(|kind| kind.name.as_str())
        .collect();
    names.sort_unstable();
    names
}

fn convert(snapshot: &Snapshot, choices: &Choices) -> (ImportPlan, Vec<Prepared>) {
    let (plan, files) = plan_snapshot("Old notes", "New", snapshot, Some(choices)).unwrap();
    check(snapshot, &plan, &files);
    (plan, files)
}

fn as_suggested(snapshot: &Snapshot) -> (Suggestions, ImportPlan, Vec<Prepared>) {
    let found = suggest(snapshot);
    let (plan, files) = convert(snapshot, &found.as_suggested());
    (found, plan, files)
}

fn text<'a>(files: &'a [Prepared], path: &str) -> &'a str {
    let file = files
        .iter()
        .find(|item| item.file.destination == path)
        .unwrap_or_else(|| {
            panic!(
                "no {path} in {:#?}",
                files
                    .iter()
                    .filter(|item| !item.file.source.is_empty())
                    .map(|item| &item.file.destination)
                    .collect::<Vec<_>>()
            )
        });
    std::str::from_utf8(&file.bytes).unwrap()
}

fn destination<'a>(plan: &'a ImportPlan, source: &str) -> &'a str {
    &plan
        .files
        .iter()
        .find(|file| file.source == source)
        .unwrap()
        .destination
}

/// The text with every link target cut out, so only links may differ.
fn without_links(text: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    loop {
        let wiki = rest.find("[[");
        let markdown = rest.find("](");
        let Some((at, end)) = (match (wiki, markdown) {
            (Some(a), Some(b)) if a < b => Some((a, "]]")),
            (Some(a), None) => Some((a, "]]")),
            (_, Some(b)) => Some((b, ")")),
            (None, None) => None,
        }) else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..at]);
        out.push('@');
        rest = rest[at..].find(end).map_or("", |stop| &rest[at + stop..]);
        rest = rest.strip_prefix(end).unwrap_or(rest);
    }
}

fn properties(text: &str) -> BTreeMap<String, Value> {
    match metadata::frontmatter(text).and_then(|found| found.value) {
        Some(Value::Object(map)) => map.into_iter().collect(),
        _ => BTreeMap::new(),
    }
}

fn check(snapshot: &Snapshot, plan: &ImportPlan, files: &[Prepared]) {
    // Every file once, each in a place of its own.
    let mut sources: Vec<&str> = files
        .iter()
        .map(|item| item.file.source.as_str())
        .filter(|path| !path.is_empty())
        .collect();
    sources.sort_unstable();
    let mut expected: Vec<&str> = snapshot
        .entries
        .iter()
        .map(|entry| entry.path.as_str())
        .collect();
    expected.sort_unstable();
    assert_eq!(sources, expected, "every source file exactly once");
    let objects = plan.objects.as_ref().unwrap();
    let mut places = HashSet::new();
    for path in files
        .iter()
        .map(|item| &item.file.destination)
        .chain([&plan.report_path, &objects.changes_path])
    {
        assert!(places.insert(path.to_lowercase()), "{path} twice");
        assert!(!path.contains(".."), "{path}");
        let hidden = path.starts_with(".frostflake/") || path.starts_with(".obsidian/");
        assert!(hidden || path.matches('/').count() == 1, "flat: {path}");
    }

    let moved: HashMap<&str, &Prepared> = files
        .iter()
        .map(|item| (item.file.source.as_str(), item))
        .collect();
    let before = LinkResolver::new(snapshot.entries.iter().map(|entry| entry.path.clone()));
    let after = LinkResolver::new(files.iter().map(|item| item.file.destination.clone()));
    for entry in &snapshot.entries {
        let item = moved[entry.path.as_str()];
        let Some(old) = entry
            .text()
            .filter(|_| entry.path.to_lowercase().ends_with(".md"))
        else {
            if !entry.path.ends_with(".canvas") {
                assert_eq!(item.bytes, entry.bytes, "{}", entry.path);
            }
            continue;
        };
        let new = std::str::from_utf8(&item.bytes).unwrap();
        // The body, except where links lead.
        let body = |text: &str| {
            let start = metadata::frontmatter(text).map_or(0, |front| front.end_byte);
            text[start..].trim_start_matches('\u{feff}').to_owned()
        };
        assert_eq!(
            without_links(&body(old)),
            without_links(&body(new)),
            "{}",
            entry.path
        );
        // Every property, under its own name or the one the plan names.
        let (was, is) = (properties(old), properties(new));
        let flat = |value: &Value| without_links(&value.to_string()).to_lowercase();
        for (name, value) in &was {
            let kept = is.get(name).is_some_and(|now| flat(now) == flat(value))
                || is
                    .iter()
                    .any(|(now, found)| !was.contains_key(now) && flat(found) == flat(value))
                || name == "type" && value.is_null();
            assert!(kept, "{}: {name} lost\n{old}\n{new}", entry.path);
        }
        // Every link leads to the same file as before.
        if entry.path.ends_with(".excalidraw.md") {
            continue;
        }
        let (links, now) = (metadata::links(&body(old)), metadata::links(&body(new)));
        assert_eq!(links.len(), now.len(), "{}", entry.path);
        for (link, now) in links.iter().zip(&now) {
            if let Some(to) = before.resolve(&entry.path, link)
                && !link.target.is_empty()
            {
                assert_eq!(
                    after.resolve(&item.file.destination, now).as_deref(),
                    Some(moved[to.as_str()].file.destination.as_str()),
                    "{}: {} became {}",
                    entry.path,
                    link.target,
                    now.target
                );
            }
        }
    }

    // The app reads the same types back from the templates it will find.
    let templates: Vec<(String, String)> = files
        .iter()
        .filter(|item| item.file.destination.starts_with("Templates/"))
        .map(|item| {
            (
                item.file.destination.clone(),
                String::from_utf8(item.bytes.clone()).unwrap(),
            )
        })
        .collect();
    let read = pkm_objects::definitions_from_templates(&templates);
    let mut names: Vec<&str> = read.iter().map(|kind| kind.name.as_str()).collect();
    names.sort_unstable();
    let count = names.len();
    names.dedup();
    assert_eq!(count, names.len(), "a type defined twice: {names:?}");
    for planned in &objects.types {
        let kind = read
            .iter()
            .find(|kind| kind.name == planned.name)
            .unwrap_or_else(|| panic!("{} is not defined", planned.name));
        assert_eq!(kind.plural, planned.plural);
    }
    let of_type = files
        .iter()
        .filter(|item| {
            item.file.object_type.is_some()
                && item.file.object_type.as_deref() != Some("Note")
                && !item.file.destination.starts_with("Templates/")
        })
        .count();
    assert_eq!(
        of_type,
        objects.types.iter().map(|kind| kind.notes).sum::<usize>()
    );

    let done = finish(plan, Vec::new());
    let table = done.changes_text.unwrap();
    for entry in &snapshot.entries {
        let name = entry.path.replace('"', "\"\"");
        assert!(table.contains(&name), "{} not in the table", entry.path);
    }
    for skip in &plan.skipped {
        assert!(table.contains(&skip.path), "{}", skip.path);
    }
}

#[test]
fn folders_say_what_notes_are() {
    let source = vault(&[
        (
            "Books/Dune.md",
            "---\nauthor: \"[[Frank Herbert]]\"\nrating: 5\nDate Read: 2026-01-02\n---\nBig sand. See [[Emma]].\n",
        ),
        (
            "Books/Emma.md",
            "---\nauthor: \"[[Jane Austen]]\"\nrating: 4\nDate Read: 2026-02-02\n---\n",
        ),
        (
            "Books/Classics/Ulysses.md",
            "---\nauthor: \"[[James Joyce]]\"\nrating: 3\nshelf: top\n---\n",
        ),
        (
            "People/Frank Herbert.md",
            "Wrote [Dune](../Books/Dune.md).\n",
        ),
        ("People/Jane Austen.md", "Wrote ![[cover.png]]\n"),
        ("People/James Joyce.md", ""),
        (
            "Loose thought.md",
            "Just text about [[Dune#Part|the book]] #reading\n",
        ),
        ("files/cover.png", "png"),
    ]);
    let (found, plan, files) = as_suggested(&source);
    assert_eq!(recommended(&found), ["Book", "Person"]);
    let book = kind(&found, "Book");
    assert_eq!(book.sure.len(), 3);
    assert!(book.built_in);
    assert_eq!(book.reasons[0].kind, ReasonKind::Folder);
    assert_eq!(
        (book.reasons[0].value.as_str(), book.reasons[0].notes),
        ("Books", 3)
    );
    assert!(!book.examples.is_empty());
    let map = |from: &str| book.properties.iter().find(|map| map.from == from).unwrap();
    assert_eq!(map("Date Read").to.as_deref(), Some("date_read"));
    assert_eq!(map("Date Read").kind, "date");
    assert_eq!(map("author").kind, "link");
    assert_eq!(found.plain, 1);

    assert_eq!(
        text(&files, "Books/Dune.md"),
        "---\ntype: Book\nauthor: \"[[Frank Herbert]]\"\nrating: 5\ndate_read: 2026-01-02\n---\nBig sand. See [[Emma]].\n"
    );
    let ulysses = text(&files, "Books/Ulysses.md");
    assert!(
        ulysses.contains("original_folder: Books/Classics\n"),
        "{ulysses}"
    );
    assert!(ulysses.contains("shelf: top\n"), "{ulysses}");
    assert!(text(&files, "Notes/Loose thought.md").starts_with("---\ntype: Note\n---\nJust text"));
    assert_eq!(
        text(&files, "Files/cover.png.md"),
        "---\ntype: File\nfile: \"[[Attachments/cover.png]]\"\n---\n"
    );
    let template = text(&files, "Templates/Book.md");
    assert!(template.contains("author: Person"), "{template}");
    assert!(template.contains("rating: 5"), "{template}");
    assert_eq!(plan.objects.unwrap().plain_notes, 1);
}

#[test]
fn frontmatter_spellings_meet_in_one_type() {
    let source = vault(&[
        ("a.md", "---\ntype: book\n---\n"),
        ("b.md", "---\ntype: Books\n---\n"),
        ("c.md", "---\ntype: \"[[Book]]\"\n---\n"),
        ("d.md", "---\ntype: [book]\nextra: {x: 1}\n---\n"),
        ("e.md", "type:: book\n\nText.\n"),
        ("f.md", "---\ntype: note\n---\n"),
        ("w1.md", "---\ntype: wine\n---\n"),
        ("w2.md", "---\ntype: Wine\n---\n"),
        ("w3.md", "---\ntype: wines\n---\n"),
        ("one.md", "---\ntype: sonnet\n---\n"),
    ]);
    let (found, _, files) = as_suggested(&source);
    assert_eq!(recommended(&found), ["Book", "Wine"]);
    assert_eq!((sure(&found, "Book"), sure(&found, "Wine")), (5, 3));
    assert_eq!(kind(&found, "Wine").plural, "Wines");
    assert_eq!(text(&files, "Books/a.md"), "---\ntype: Book\n---\n");
    assert_eq!(
        text(&files, "Books/d.md"),
        "---\ntype: Book\noriginal_type: [book]\nextra: {x: 1}\n---\n"
    );
    // One note is not a type, and its word is kept.
    assert_eq!(
        text(&files, "Notes/one.md"),
        "---\ntype: Note\noriginal_type: sonnet\n---\n"
    );
}

#[test]
fn tags_links_and_names_combine() {
    let source = vault(&[
        ("Dune.md", "---\ntags: [book]\n---\n"),
        ("Emma.md", "---\ntags: [book, person/austen]\n---\n"),
        ("Ulysses.md", "Reading it. #book\n"),
        (
            "On books.md",
            "I like every #book there is, and [[Ada]] does as well.\n",
        ),
        ("Atlas.md", "---\nlead: \"[[Ada]]\"\n---\n"),
        ("Borealis.md", "---\nlead: \"[[Ada]]\"\n---\n"),
        ("Ada.md", "No words about herself.\n"),
        ("Bob.md", ""),
        (
            "Kick-off.md",
            "---\nattendees: [\"[[Bob]]\"]\nagenda: x\n---\n",
        ),
        (
            "2026-03-07 Meeting with Ada.md",
            "---\nattendees: [\"[[Ada]]\"]\nagenda: Plans\n---\n",
        ),
        (
            "Pancakes.md",
            "---\ntags: recipe\nservings: 4\ncook_time: 10\n---\n",
        ),
        (
            "Bread.md",
            "---\nservings: 2\ncook_time: 50\noven: 220\n---\n",
        ),
    ]);
    let found = suggest(&source);
    assert_eq!(sure(&found, "Book"), 2, "a word in the text is not enough");
    let person = kind(&found, "Person");
    assert_eq!(person.sure, ["Ada.md"], "two notes name them in a role");
    assert_eq!(person.unsure, ["Bob.md"], "one does");
    assert!(
        person
            .reasons
            .iter()
            .any(|reason| reason.kind == ReasonKind::Link)
    );
    let meeting = kind(&found, "Meeting");
    assert_eq!(meeting.sure, ["2026-03-07 Meeting with Ada.md"]);
    assert_eq!(meeting.unsure, ["Kick-off.md"]);
    let recipe = kind(&found, "Recipe");
    assert_eq!(recipe.sure, ["Pancakes.md"]);
    assert_eq!(recipe.unsure, ["Bread.md"]);
    assert!(
        recipe.recommended,
        "a new notebook has the type, so one recipe is enough"
    );
    let (plan, _) = convert(&source, &found.as_suggested());
    assert_eq!(destination(&plan, "Bob.md"), "Notes/Bob.md");
}

#[test]
fn topics_are_not_types() {
    // PARA with numbers, and a slip box: folders of subjects.
    let mut files: Vec<(String, String)> = Vec::new();
    for (folder, count) in [
        ("02 Areas/Health", 6),
        ("02 Areas/Money", 5),
        ("03 Resources/Rust", 8),
        ("04 Archive/Old job", 4),
    ] {
        for n in 0..count {
            files.push((
                format!("{folder}/{folder_name} {n}.md", folder_name = &folder[3..5]),
                format!(
                    "---\ntags: [x{n}]\nstatus: open\ncreated: 2026-01-0{}\n---\nText\n",
                    n + 1
                ),
            ));
        }
    }
    for n in 0..30 {
        files.push((
            format!("202601{:02}1200 thought {n}.md", n % 28 + 1),
            format!(
                "Linked to [[202601{:02}1200 thought {}]]\n",
                (n + 1) % 28 + 1,
                n + 1
            ),
        ));
    }
    files.push(("01 Projects/House/plan.md".into(), "Paint".into()));
    files.push(("01 Projects/House/House.md".into(), "The project".into()));
    files.push(("01 Projects/Garden/index.md".into(), "Another".into()));
    files.push(("01 Projects/Garden/seeds.md".into(), "Beans".into()));
    files.push((
        "01 Projects/Garden/index of beds.md".into(),
        "[[index]]".into(),
    ));
    files.push(("01 Projects/Short one.md".into(), "Direct".into()));
    let borrowed: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let source = vault(&borrowed);
    let (found, plan, _) = as_suggested(&source);
    assert_eq!(recommended(&found), ["Project"]);
    let mut projects = kind(&found, "Project").sure.clone();
    projects.sort();
    assert_eq!(
        projects,
        [
            "01 Projects/Garden/index.md",
            "01 Projects/House/House.md",
            "01 Projects/Short one.md"
        ]
    );
    // An index that is its folder's project takes the folder's name.
    assert_eq!(
        destination(&plan, "01 Projects/Garden/index.md"),
        "Projects/Garden.md"
    );
    assert_eq!(
        destination(&plan, "01 Projects/Garden/seeds.md"),
        "Notes/seeds.md"
    );
}

#[test]
fn a_folder_with_its_own_properties_is_a_type_of_its_own() {
    let mut files: Vec<(String, String)> = (0..6)
        .map(|n| {
            (
                format!("Vína/Láhev {n}.md"),
                format!("---\nHodnocení: {n}\nročník: 201{n}\nvinařství: X\n---\n"),
            )
        })
        .collect();
    files.extend((0..6).map(|n| (format!("Notes/n{n}.md"), "Text".to_owned())));
    let borrowed: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let source = vault(&borrowed);
    let (found, _, files) = as_suggested(&source);
    assert_eq!(recommended(&found), ["Vína"]);
    let wine = kind(&found, "Vína");
    assert_eq!(wine.properties[0].to.as_deref(), Some("hodnoceni"));
    assert!(text(&files, "Vína/Láhev 1.md").contains("\nhodnoceni: 1\n"));
}

#[test]
fn subfolders_that_only_sort_a_known_kind_stay_one_type() {
    let mut files = Vec::new();
    for shelf in ["Fiction", "Essays"] {
        for n in 0..6 {
            files.push((
                format!("Books/{shelf}/{shelf} {n}.md"),
                "---\nauthor: A\nyear: 2000\nmood: calm\n---\nText\n".to_owned(),
            ));
        }
    }
    for n in 0..20 {
        files.push((format!("Loose/Thought {n}.md"), "Text\n".to_owned()));
    }
    let files: Vec<(&str, &str)> = files.iter().map(|(a, b)| (&a[..], &b[..])).collect();
    let found = suggest(&vault(&files));
    assert_eq!(recommended(&found), ["Book"]);
    assert_eq!(sure(&found, "Book"), 12);
}

#[test]
fn a_tag_in_the_text_and_a_first_word_are_two_weak_signs() {
    let found = suggest(&vault(&[
        ("Meeting with Ada.md", "#meeting\n\nText\n"),
        ("Meeting budget.md", "#meeting\n\nText\n"),
        ("Meeting kickoff.md", "#meeting\n\nText\n"),
        ("Meeting rooms in Brno.md", "A list\n"),
    ]));
    let meeting = kind(&found, "Meeting");
    assert!(
        meeting.sure.is_empty() || !meeting.recommended,
        "{meeting:?}"
    );
    assert_eq!(meeting.sure.len() + meeting.unsure.len(), 3, "{meeting:?}");
}

#[test]
fn what_fits_two_types_stays_plain_until_someone_says() {
    let source = vault(&[
        ("Books/Ada.md", "---\ntags: [person]\n---\n"),
        ("Books/Dune.md", ""),
        ("Books/Emma.md", ""),
        ("People/Bob.md", ""),
    ]);
    let found = suggest(&source);
    assert_eq!(found.undecided.len(), 1);
    assert_eq!(found.undecided[0].path, "Books/Ada.md");
    assert_eq!(found.undecided[0].could_be, ["book", "person"]);
    let mut choices = found.as_suggested();
    let (plan, _) = convert(&source, &choices);
    assert_eq!(destination(&plan, "Books/Ada.md"), "Notes/Ada.md");
    choices
        .notes
        .insert("Books/Ada.md".into(), Some("Person".into()));
    choices.notes.insert("Books/Emma.md".into(), None);
    let (plan, _) = convert(&source, &choices);
    assert_eq!(destination(&plan, "Books/Ada.md"), "People/Ada.md");
    assert_eq!(destination(&plan, "Books/Emma.md"), "Notes/Emma.md");
}

fn library() -> Snapshot {
    let mut files = Vec::new();
    for n in 0..4 {
        files.push((
            format!("Library/Books/Novels/Novel {n}.md"),
            format!("---\ntype: book\nscore: {n}\nstate: read\n---\n"),
        ));
        files.push((
            format!("Library/Books/Manuals/Manual {n}.md"),
            format!("---\ntype: book\nscore: {n}\nstate: todo\n---\n"),
        ));
        files.push((
            format!("Library/Films/Film {n}.md"),
            format!("---\ntype: film\nscore: {n}\ndirector: X\n---\n"),
        ));
        files.push((
            format!("Clippings/Clip {n}.md"),
            format!("---\nurl: https://x/{n}\nsite: x\n---\n"),
        ));
    }
    let borrowed: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    vault(&borrowed)
}

fn whole(id: &str) -> From {
    From {
        suggestion: id.into(),
        ..From::default()
    }
}

#[test]
fn types_are_renamed_merged_split_skipped_and_changed() {
    let source = library();
    let found = suggest(&source);
    assert_eq!(recommended(&found), ["Article", "Book", "Movie"]);
    let book = kind(&found, "Book");
    let by_folder = book
        .splits
        .iter()
        .find(|split| split.by == "folder")
        .unwrap();
    let names: Vec<(&str, &str)> = by_folder
        .parts
        .iter()
        .map(|part| (part.name.as_str(), part.plural.as_str()))
        .collect();
    assert_eq!(names, [("Manual", "Manuals"), ("Novel", "Novels")]);
    let state = book
        .splits
        .iter()
        .find(|split| split.by == "property")
        .unwrap();
    assert_eq!(state.property.as_deref(), Some("state"));
    assert_eq!(state.parts[0].name, "Book (Read)");

    // Split manuals off, merge films into the novels under a new name, skip
    // the clippings, and change two properties.
    let choices = Choices {
        types: vec![
            TypeChoice {
                name: "Work".into(),
                plural: Some("Works of art".into()),
                icon: Some("heart".into()),
                from: vec![whole("book"), whole("movie")],
                properties: vec![
                    PropertyChoice {
                        from: "score".into(),
                        to: Some("stars".into()),
                        kind: Some("number".into()),
                    },
                    PropertyChoice {
                        from: "state".into(),
                        to: None,
                        kind: None,
                    },
                ],
            },
            TypeChoice {
                name: "Manual".into(),
                from: vec![From {
                    suggestion: "book".into(),
                    part: Some("folder:Library/Books/Manuals".into()),
                    include_unsure: false,
                }],
                ..TypeChoice::default()
            },
        ],
        notes: BTreeMap::new(),
    };
    let (plan, files) = convert(&source, &choices);
    let objects = plan.objects.clone().unwrap();
    let counts: Vec<(&str, usize)> = objects
        .types
        .iter()
        .map(|kind| (kind.name.as_str(), kind.notes))
        .collect();
    assert_eq!(counts, [("Work", 8), ("Manual", 4)]);
    assert_eq!(objects.plain_notes, 4);
    assert_eq!(destination(&plan, "Clippings/Clip 1.md"), "Notes/Clip 1.md");
    let novel = text(&files, "Works of art/Novel 1.md");
    assert!(novel.contains("\nstars: 1\nstate: read\n"), "{novel}");
    assert!(
        novel.contains("type: Work\noriginal_type: book\n"),
        "{novel}"
    );
    let template = text(&files, "Templates/Work.md");
    assert!(template.contains("icon: heart"), "{template}");
    assert!(
        template.contains("\nstars:") && !template.contains("state"),
        "{template}"
    );

    // The same name written twice is one type.
    let merged = Choices {
        types: vec![
            TypeChoice {
                name: "Book".into(),
                from: vec![whole("book")],
                ..TypeChoice::default()
            },
            TypeChoice {
                name: "book".into(),
                from: vec![whole("movie")],
                ..TypeChoice::default()
            },
        ],
        ..Choices::default()
    };
    let (plan, _) = convert(&source, &merged);
    assert_eq!(plan.objects.unwrap().types[0].notes, 12);
}

#[test]
fn answers_that_cannot_work_are_refused_in_words() {
    let source = library();
    let choice = |name: &str, plural: Option<&str>, from: &str| Choices {
        types: vec![TypeChoice {
            name: name.into(),
            plural: plural.map(str::to_owned),
            from: vec![whole(from)],
            ..TypeChoice::default()
        }],
        ..Choices::default()
    };
    let property = |to: &str, kind: Option<&str>| {
        let mut choices = choice("Book", None, "book");
        choices.types[0].properties = vec![PropertyChoice {
            from: "score".into(),
            to: Some(to.into()),
            kind: kind.map(str::to_owned),
        }];
        choices
    };
    let note = |path: &str| Choices {
        notes: BTreeMap::from([(path.to_owned(), Some("Book".to_owned()))]),
        ..Choices::default()
    };
    for (choices, part) in [
        (choice("", None, "book"), "type name"),
        (choice("a/b", None, "book"), "type name"),
        (choice("CON", None, "book"), "type name"),
        (choice("File", None, "book"), "attachments"),
        (
            choice("Work", Some("Templates"), "book"),
            "every notebook has",
        ),
        (choice("Work", Some("people"), "book"), "merge"),
        (choice("Work", Some("../x"), "book"), "group of notes"),
        (choice("Work", None, "nothing"), "suggestions"),
        (property("title", None), "app uses"),
        (property("né", None), "property name"),
        (property("ok", Some("thing")), "kind of property"),
        (note("missing.md"), "no note"),
    ] {
        let error = plan_snapshot("Old", "New", &source, Some(&choices)).unwrap_err();
        assert!(error.0.contains(part), "{} should mention {part}", error.0);
    }
}

#[test]
fn a_messy_source_loses_nothing() {
    let files: Vec<(&str, Vec<u8>)> = vec![
        ("Books/Dune.md", b"\xef\xbb\xbf---\r\ntitle: Dune # mine\r\nISBN: 978\r\n---\r\nText\r\n".to_vec()),
        ("Books/dune.MD", b"---\ntype: book\n---\nother case\n".to_vec()),
        ("Archive/Books/Dune.md", b"---\nrating: 2\n---\nolder [[Books/Dune]]\n".to_vec()),
        ("Books/Broken.md", b"---\ntitle: [oops\n---\nBody [[Dune]]\n".to_vec()),
        ("Books/Twice.md", b"---\na: 1\na: 2\n---\n".to_vec()),
        ("Books/Empty props.md", b"---\n---\nBody\n".to_vec()),
        ("Books/Empty.md", Vec::new()),
        ("Books/Latin.md", b"caf\xe9".to_vec()),
        ("Books/What? Why: \"x\".md", b"[[Archive/Books/Dune|old]] [[missing note]]\n".to_vec()),
        ("People/\u{1f600} Ann #1 [x].md", b"Hi\n".to_vec()),
        ("People/Bo.md", "[a](<\u{1f600} Ann #1 [x].md>) ![[pic 1.png|100]] ![](../img/pic%201.png)\n".as_bytes().to_vec()),
        ("img/pic 1.png", vec![0, 1, 2]),
        ("other/pic 1.png", vec![3]),
        ("README", b"plain".to_vec()),
        ("Board.canvas", br#"{"nodes":[{"id":"a","type":"file","file":"Books/Dune.md","x":0,"y":0,"width":1,"height":1}],"edges":[]}"#.to_vec()),
        ("Sketch.excalidraw.md", b"---\nexcalidraw-plugin: parsed\n---\n[[Books/Dune]]\n".to_vec()),
        ("data.csv", b"a,b\n=1,2\n".to_vec()),
        ("Shelf.base", b"filters: 'file.inFolder(\"Books\")'\n".to_vec()),
        ("Lists.md", b"```dataview\nTABLE rating FROM \"Books\"\n```\n".to_vec()),
        ("=cmd.md", b"x".to_vec()),
    ];
    let entries = files
        .iter()
        .map(|(path, bytes)| SourceEntry {
            path: (*path).to_owned(),
            size: bytes.len(),
            bytes: bytes.clone(),
        })
        .collect();
    let source = build_snapshot(entries, Vec::new(), Vec::new(), false).unwrap();
    let (_, plan, files) = as_suggested(&source);
    let bytes = |path: &str| {
        &files
            .iter()
            .find(|item| item.file.source == path)
            .unwrap()
            .bytes
    };
    assert_eq!(
        bytes("Books/Broken.md"),
        b"---\ntitle: [oops\n---\nBody [[Dune]]\n"
    );
    assert_eq!(destination(&plan, "Books/Broken.md"), "Notes/Broken.md");
    assert_eq!(
        bytes("Books/Dune.md"),
        b"\xef\xbb\xbf---\r\ntype: Book\r\ntitle: Dune # mine\r\nISBN: 978\r\n---\r\nText\r\n"
    );
    assert_eq!(bytes("Books/Latin.md"), b"caf\xe9");
    assert_eq!(destination(&plan, "Books/Latin.md"), "Attachments/Latin.md");
    assert!(
        String::from_utf8_lossy(bytes("Board.canvas")).contains(&format!(
            "\"file\":\"{}\"",
            destination(&plan, "Books/Dune.md")
        ))
    );
    assert_eq!(
        String::from_utf8_lossy(bytes("Sketch.excalidraw.md")),
        "---\nexcalidraw-plugin: parsed\n---\n[[Books/Dune]]\n"
    );
    let objects = plan.objects.as_ref().unwrap();
    let notices: Vec<&str> = objects
        .notices
        .iter()
        .map(|notice| notice.kind.as_str())
        .collect();
    assert_eq!(
        notices,
        [
            "folder_queries",
            "folder_views",
            "not_text",
            "unreadable_properties"
        ]
    );
    assert_eq!(plan.broken_links, ["missing note"]);
    let table = finish(&plan, Vec::new()).changes_text.unwrap();
    assert!(table.contains("\n'=cmd.md,"), "no cell runs as a formula");
}

#[test]
fn daily_notes_and_templates_follow_the_settings() {
    let source = vault(&[
        (
            ".obsidian/daily-notes.json",
            "{\"folder\":\"Log\",\"format\":\"DD-MM-YYYY\",\"template\":\"Meta/Tpl/Day\"}",
        ),
        (".obsidian/templates.json", "{\"folder\":\"Meta/Tpl\"}"),
        (
            ".obsidian/types.json",
            "{\"types\":{\"rating\":\"number\",\"when\":\"date\"}}",
        ),
        ("Log/07-03-2026.md", "Saw [[08-03-2026]]\n"),
        ("Log/08-03-2026.md", ""),
        ("Log/Ideas for the log.md", ""),
        ("Meta/Tpl/Day.md", "# {{date}}\n"),
        (
            "Meta/Tpl/Book.md",
            "---\ntype: book\nrating:\n---\n# {{title}}\n",
        ),
        ("Meta/Tpl/Odd.md", "---\ntype: contraption\n---\n"),
        (
            "Books/Dune.md",
            "---\nrating: \"5\"\nwhen: 2026-01-01\n---\n",
        ),
        ("Books/Emma.md", "---\nrating: 3\n---\n"),
        ("Books/Ulysses.md", ""),
    ]);
    let (found, plan, files) = as_suggested(&source);
    assert_eq!(recommended(&found), ["Book", "Daily"]);
    assert_eq!(
        destination(&plan, "Log/07-03-2026.md"),
        "Daily/2026-03-07.md"
    );
    assert!(text(&files, "Daily/2026-03-07.md").contains("[[2026-03-08"));
    assert_eq!(
        destination(&plan, "Log/Ideas for the log.md"),
        "Notes/Ideas for the log.md"
    );
    // The person's own template stays one of the type's, never a second type.
    assert_eq!(
        destination(&plan, "Meta/Tpl/Book.md"),
        "Templates/Book (imported).md"
    );
    assert!(text(&files, "Templates/Book (imported).md").contains("template: true"));
    assert!(
        text(&files, "Templates/Odd.md")
            .contains("type: Note\nfrostflake:\n  template: true\noriginal_type: contraption")
    );
    let registry = text(&files, ".obsidian/types.json");
    assert!(
        registry.contains("\"rating\": \"number\"") || registry.contains("\"rating\":\"number\""),
        "{registry}"
    );
    assert!(registry.contains("when"), "{registry}");
}

#[test]
fn a_notion_export_loses_its_ids_and_keeps_its_links() {
    let id = "0123456789abcdef0123456789abcdef";
    let book = format!("Library {id}/Books {id}/Dune {id}.md");
    let page = format!("Library {id}.md");
    let index = format!("[Dune](Library%20{id}/Books%20{id}/Dune%20{id}.md)\n");
    let source = vault(&[(&book, "# Dune\n\nAuthor: Frank\n"), (&page, &index)]);
    let (_, plan, files) = as_suggested(&source);
    assert_eq!(destination(&plan, &book), "Books/Dune.md");
    let library = text(&files, "Notes/Library.md");
    assert!(library.contains("(../Books/Dune.md)"), "{library}");
}

#[test]
fn a_changed_source_makes_the_plan_stale() {
    let source = library();
    let (_, plan, _) = as_suggested(&source);
    assert!(rebuild_snapshot("Old notes", "New", &source, &plan).is_ok());
    let mut other = source.clone();
    other.entries[0].bytes.extend(b"[[Film 1]]");
    other.entries[0].size = other.entries[0].bytes.len();
    assert!(rebuild_snapshot("Old notes", "New", &other, &plan).is_err());
}

#[test]
fn ten_thousand_notes() {
    let mut files: Vec<(String, String)> = Vec::new();
    for n in 0..3000 {
        files.push((format!("Books/{}/Book {n}.md", n % 40), format!("---\nauthor: \"[[Person {}]]\"\nrating: {}\n---\nSee [[Book {}]] and [[Topic {n}]].\n", n % 500, n % 5, (n + 7) % 3000)));
    }
    for n in 0..500 {
        files.push((
            format!("Contacts/Person {n}.md"),
            format!("---\nemail: p{n}@example.org\n---\n[[Book {n}]]\n"),
        ));
    }
    for n in 0..1000 {
        files.push((
            format!(
                "Journal/{}-{:02}-{:02}.md",
                2020 + n / 336,
                n / 28 % 12 + 1,
                n % 28 + 1
            ),
            format!("Met [[Person {}]]\n", n % 500),
        ));
    }
    for n in 0..5500 {
        files.push((
            format!("Areas/{}/Topic {n}.md", n % 60),
            format!(
                "---\nstatus: open\n---\n#area/{} [[Topic {}]] [[Person {}|them]]\n",
                n % 9,
                (n * 31) % 5500,
                n % 500
            ),
        ));
    }
    let borrowed: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let source = vault(&borrowed);
    let started = std::time::Instant::now();
    let found = suggest(&source);
    let suggested = started.elapsed();
    let (plan, files) = plan_snapshot("Old", "New", &source, Some(&found.as_suggested())).unwrap();
    println!(
        "10,000 notes: suggest {suggested:?}, both {:?}",
        started.elapsed()
    );
    assert_eq!(recommended(&found), ["Book", "Daily", "Person"]);
    assert_eq!(
        (
            sure(&found, "Book"),
            sure(&found, "Person"),
            sure(&found, "Daily")
        ),
        (3000, 500, 1000)
    );
    assert_eq!(plan.objects.as_ref().unwrap().plain_notes, 5500);
    assert!(plan.broken_links.is_empty());
    // Generous: this is an unoptimised build. A walk of all notes per note
    // would take minutes.
    assert!(started.elapsed().as_secs() < 60);
    check(&source, &plan, &files);
}

#[test]
fn notes_in_one_folder_with_their_properties_stay_one_type() {
    let mut files: Vec<(String, String)> = (0..6)
        .map(|n| {
            (
                format!("Lide/Person {n}.md"),
                format!("---\nemail: p{n}@example.com\nphone: 555-000{n}\n---\n"),
            )
        })
        .collect();
    for day in ["2026-12-01", "2026-12-02"] {
        files.push((
            format!("Meetings/{day} Kickoff.md"),
            "---\nattendees: [\"[[Person 0]]\", \"[[Person 1]]\"]\n---\nText\n".to_owned(),
        ));
    }
    let borrowed: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let source = vault(&borrowed);
    let found = suggest(&source);
    let holders: Vec<&Suggestion> = found
        .types
        .iter()
        .filter(|kind| {
            kind.sure
                .iter()
                .chain(&kind.unsure)
                .any(|path| path.starts_with("Lide/"))
        })
        .collect();
    assert_eq!(holders.len(), 1, "one type holds the folder: {holders:#?}");
    let people = holders[0];
    assert_eq!(people.sure.len(), 6, "{people:#?}");
    assert!(
        people.name == "Lide" || people.name == "Person",
        "{people:#?}"
    );
    let (_, plan, _) = as_suggested(&source);
    let folders: HashSet<&str> = (0..6)
        .map(|n| {
            let path = format!("Lide/Person {n}.md");
            destination(&plan, &path).rsplit_once('/').unwrap().0
        })
        .collect();
    assert_eq!(folders.len(), 1, "{folders:?}");
}

#[test]
fn a_link_that_would_start_resolving_is_named_in_the_preview_and_report() {
    let source = vault(&[
        ("Notes/A.md", "See [[Templates/Book]].\n"),
        ("Notes/B.md", "Plain\n"),
    ]);
    let (_, plan, _) = as_suggested(&source);
    let objects = plan.objects.as_ref().unwrap();
    let notice = objects
        .notices
        .iter()
        .find(|notice| notice.kind == "links")
        .expect("a links notice");
    assert!(
        notice
            .paths
            .iter()
            .any(|line| line == "Notes/A.md: [[Templates/Book]]"),
        "{:?}",
        notice.paths
    );
    let report = finish(&plan, Vec::new()).report_text;
    assert!(
        report.contains("Notes/A.md: [[Templates/Book]]"),
        "{report}"
    );
}

#[test]
fn a_note_that_says_its_type_keeps_it_among_many_in_one_folder() {
    let mut files: Vec<(String, String)> = (0..30)
        .map(|n| {
            (
                format!("Lide/Person {n}.md"),
                format!("---\nemail: p{n}@example.com\nphone: 555-00{n}\n---\n"),
            )
        })
        .collect();
    files.push(("Lide/Dune.md".into(), "---\ntype: book\n---\n".into()));
    files.push(("Lide/Trip.md".into(), "---\ntags: [project]\n---\n".into()));
    for day in ["2026-12-01", "2026-12-02"] {
        files.push((
            format!("Meetings/{day} Kickoff.md"),
            "---\nattendees: [\"[[Person 0]]\", \"[[Person 1]]\"]\n---\nText\n".to_owned(),
        ));
    }
    let borrowed: Vec<(&str, &str)> = files
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let found = suggest(&vault(&borrowed));
    let of = |path: &str| {
        found
            .types
            .iter()
            .filter(|kind| kind.sure.iter().any(|sure| sure == path))
            .map(|kind| kind.name.as_str())
            .collect::<Vec<_>>()
    };
    assert_eq!(of("Lide/Dune.md"), ["Book"], "{:#?}", found.types);
    assert_ne!(of("Lide/Trip.md"), of("Lide/Person 0.md"));
    assert_eq!(of("Lide/Person 0.md"), of("Lide/Person 5.md"));
}

#[test]
fn hidden_properties_follow_their_file_and_are_never_objects() {
    let props = "---\ntype: Book\nauthor: \"[[Lib/Jana]]\"\n---\n";
    let source = vault(&[
        ("Books/Dune.md", "---\ntype: Book\nauthor: Frank\n---\n"),
        ("Books/Emma.md", "---\ntype: Book\nauthor: Jane\n---\n"),
        ("Lib/Jana.md", "---\nemail: j@example.com\n---\n"),
        ("Lib/Jana2.md", "See [[Lib/Jana]]\n"),
        ("Plans/Map.canvas", "{}"),
        ("Plans/.Map.canvas.properties.md", props),
        ("Old/Map.canvas", "{\"nodes\":[]}"),
        ("Old/.Map.canvas.properties.md", "---\nstatus: Old\n---\n"),
        ("Data/Parts.csv", "a,b\n"),
        ("Data/.Parts.csv.properties.md", "---\nstatus: Parts\n---\n"),
    ]);
    let found = suggest(&source);
    for kind in &found.types {
        assert!(
            kind.sure.iter().all(|path| !path.contains("/.")),
            "{kind:#?}"
        );
    }
    let (plan, files) =
        plan_snapshot("Old notes", "New", &source, Some(&found.as_suggested())).unwrap();
    let mut seen = 0;
    for item in &files {
        let Some(owner) = pkm_core::companion::companion_owner(&item.file.source) else {
            continue;
        };
        seen += 1;
        let file = files.iter().find(|file| file.file.source == owner).unwrap();
        assert_eq!(
            pkm_core::companion::companion_path(&file.file.destination).as_deref(),
            Some(item.file.destination.as_str())
        );
        assert_eq!(
            (&*item.file.kind, &item.file.object_type),
            ("properties", &None)
        );
    }
    assert_eq!(seen, 3, "none is left out");
    // The link follows; nothing else in the properties changes.
    let jana = files
        .iter()
        .find(|item| item.file.source == "Lib/Jana.md")
        .unwrap();
    let to = jana.file.destination.trim_end_matches(".md");
    let kept = files
        .iter()
        .find(|item| item.file.source == "Plans/.Map.canvas.properties.md")
        .unwrap();
    assert_eq!(
        std::str::from_utf8(&kept.bytes).unwrap(),
        props.replace("Lib/Jana", to)
    );
    assert_eq!(plan.counts.notes, 4);
}
