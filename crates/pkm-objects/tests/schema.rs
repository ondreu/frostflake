//! Property and type changes: exact bytes, both line endings, unknown fields.

use pkm_objects::{
    ObjectType, PropertyKind, definition_of, extra_template, has_definition,
    schema::{
        SchemaChange, TypeChangeMode, plan_base_schema_edit, plan_schema_edit,
        plan_template_schema_edit, plan_template_schema_edit_as, plan_type_frontmatter,
    },
    sync_template, template_of,
};
use serde_json::{Value, json};

const BOOK: &str = "\u{feff}---\r\ntype: Book # the type\r\nfrostflake:\r\n  plural: Books\r\n  shelf: {wide: true} # unknown field\r\n  links:\r\n    author: Person\r\n  choices:\r\n    status: [To read, Read]\r\nauthor:\r\nstatus: To read # start here\r\nrating:\r\n---\r\n# {{title}}\r\n";

fn change(value: Value) -> SchemaChange {
    serde_json::from_value(value).unwrap()
}

fn template(source: &str, value: Value) -> Result<String, &'static str> {
    let edit = plan_template_schema_edit(source, &change(value))?;
    let mut next = source.to_owned();
    if let Some(splice) = edit.splice {
        next.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
    }
    Ok(next)
}

fn book() -> ObjectType {
    let mut kind = definition_of(BOOK)
        .unwrap()
        .into_type("Templates/Book.md", &[])
        .unwrap();
    // The host reads an empty property's kind from the vault's registry.
    kind.properties[2].kind = PropertyKind::Number;
    kind
}

#[test]
fn a_definition_reads_options_and_stars() {
    let next = template(
        BOOK,
        json!({"action": "define", "key": "rating", "kind": "number", "stars": 5}),
    )
    .unwrap();
    assert_eq!(
        next,
        BOOK.replace(
            "    status: [To read, Read]\r\n",
            "    status: [To read, Read]\r\n  stars:\r\n    rating: 5\r\n"
        )
    );
    let kind = definition_of(&next).unwrap();
    assert_eq!(kind.properties[1].choices.as_ref().unwrap().len(), 2);
    assert_eq!(kind.properties[2].stars, Some(5));
}

#[test]
fn options_are_added_renamed_joined_and_removed_with_their_property() {
    let added = template(
        BOOK,
        json!({"action": "define", "key": "status", "kind": "text",
               "choices": ["To read", "Reading, slowly", "Read"], "preset": "Read"}),
    )
    .unwrap();
    assert_eq!(
        added,
        BOOK.replace("[To read, Read]", "[To read, \"Reading, slowly\", Read]")
            .replace("status: To read # start", "status: Read # start")
    );
    let renamed = template(
        BOOK,
        json!({"action": "rename_choice", "key": "status", "from": "To read", "to": "Wanted"}),
    )
    .unwrap();
    assert_eq!(renamed, BOOK.replace("To read", "Wanted"));
    let joined = template(
        BOOK,
        json!({"action": "rename_choice", "key": "status", "from": "To read", "to": "Read"}),
    )
    .unwrap();
    assert!(joined.contains("status: [Read]\r\n"), "{joined}");
    let removed = template(BOOK, json!({"action": "remove", "key": "status"})).unwrap();
    assert_eq!(
        removed,
        BOOK.replace("  choices:\r\n    status: [To read, Read]\r\n", "")
            .replace("status: To read # start here", "# start here")
    );
    assert_eq!(
        template(
            BOOK,
            json!({"action": "rename_choice", "key": "status", "from": "Lost", "to": "Read"})
        ),
        Err("unknown_choice")
    );
}

#[test]
fn a_note_follows_a_renamed_option_only_when_it_has_it() {
    let action = change(
        json!({"action": "rename_choice", "key": "status", "from": "Read", "to": "Finished"}),
    );
    let edit = plan_schema_edit("---\nstatus: \"Read\" # yes\nx: 1\n---\n", &action).unwrap();
    assert_eq!(edit.splice.unwrap().replacement, "status: Finished # yes\n");
    assert_eq!(edit.former_value, Some(json!("Read")));
    let other = plan_schema_edit("---\nstatus: Reading\n---\n", &action).unwrap();
    assert!(other.splice.is_none());
}

#[test]
fn a_link_property_names_its_type() {
    let add = json!({"action": "add", "key": "editor", "kind": "link", "target": "Person"});
    let next = template(BOOK, add).unwrap();
    assert!(
        next.contains("    author: Person\r\n    editor: Person\r\n"),
        "{next}"
    );
    assert!(next.contains("rating:\r\neditor:\r\n---"), "{next}");
    for bad in [
        json!({"action": "add", "key": "n", "kind": "text", "target": "Person"}),
        json!({"action": "add", "key": "n", "kind": "number", "choices": ["a"]}),
        json!({"action": "add", "key": "n", "kind": "text", "choices": ["a", "a"]}),
        json!({"action": "add", "key": "n", "kind": "text", "stars": 5}),
    ] {
        assert!(change(bad.clone()).validate().is_err(), "{bad}");
    }
}

#[test]
fn a_link_without_a_type_points_at_any_note() {
    let kind_of = |source: &str| {
        let definition = definition_of(source).unwrap();
        let property = definition.properties.into_iter().find(|p| p.key == "about");
        property.map(|p| (p.kind, p.target, p.many)).unwrap()
    };
    let add = json!({"action": "add", "key": "about", "kind": "link", "many": true});
    let any = template(BOOK, add).unwrap();
    // A block an older app passes over, so the type stays readable there.
    assert!(any.contains("  kinds:\r\n    about: link\r\n"), "{any}");
    assert_eq!(kind_of(&any), (PropertyKind::Link, None, true));
    let kind = definition_of(&any)
        .unwrap()
        .into_type("T/Book.md", &[])
        .unwrap();
    let again = pkm_objects::generated_template(&kind);
    assert_eq!(kind_of(&again), (PropertyKind::Link, None, true));
    // It can get a type later, and lose it again.
    let define = json!({"action": "define", "key": "about", "kind": "link", "target": "Person"});
    let typed = template(&any, define).unwrap();
    assert!(!typed.contains("kinds:"), "{typed}");
    assert_eq!(
        kind_of(&typed),
        (PropertyKind::Link, Some("Person".into()), false)
    );
    let define = json!({"action": "define", "key": "about", "kind": "text"});
    let text = template(&typed, define).unwrap();
    assert_ne!(kind_of(&text).0, PropertyKind::Link);
}

#[test]
fn a_type_can_say_a_kind_of_its_own() {
    let run = |source: &str, value: Value, own| {
        let edit = plan_template_schema_edit_as(source, &change(value), own).unwrap();
        let mut next = source.to_owned();
        if let Some(splice) = edit.splice {
            next.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
        }
        next
    };
    let own = |source: &str, key: &str| {
        let definition = definition_of(source).unwrap();
        let property = definition.properties.into_iter().find(|p| p.key == key);
        property.map(|p| (p.kind, p.own)).unwrap()
    };
    let number = Some(PropertyKind::Number);
    let add = json!({"action": "add", "key": "size", "kind": "number"});
    let next = run(BOOK, add, number);
    assert!(next.contains("  kinds:\r\n    size: number\r\n"), "{next}");
    assert_eq!(own(&next, "size"), (PropertyKind::Number, true));
    let renamed = run(
        &next,
        json!({"action": "rename", "key": "size", "to": "length"}),
        number,
    );
    assert_eq!(own(&renamed, "length"), (PropertyKind::Number, true));
    assert!(!renamed.contains("size"), "{renamed}");
    let same = run(
        &next,
        json!({"action": "define", "key": "size", "kind": "text"}),
        None,
    );
    assert!(!same.contains("kinds"), "{same}");
}

/// Without the fix the whole block was generated again and `shelf` was lost.
#[test]
fn syncing_a_template_keeps_unknown_block_fields() {
    let before = book();
    let mut after = before.clone();
    after.icon = "book".into();
    after.properties[0].target = Some("Author".into());
    after.properties[1].choices = None;
    let synced = sync_template(BOOK, &before, &after);
    assert!(
        synced.contains("  shelf: {wide: true} # unknown field\r\n"),
        "{synced}"
    );
    assert!(synced.contains("    author: Author\r\n"), "{synced}");
    assert!(synced.contains("  icon: book\r\n"), "{synced}");
    assert!(!synced.contains("choices"), "{synced}");
}

#[test]
fn a_further_template_is_no_second_definition() {
    let extra = extra_template(BOOK).unwrap();
    assert_eq!(template_of(&extra).as_deref(), Some("Book"));
    assert_eq!(template_of(BOOK), None);
    assert!(!has_definition(&extra));
    assert!(
        extra.contains("status: To read # start here\r\n"),
        "{extra}"
    );
}

fn retype(source: &str, mapping: Value) -> (String, Vec<String>) {
    let mode: TypeChangeMode =
        serde_json::from_value(json!({"mode": "map", "mapping": mapping})).unwrap();
    let edit = plan_type_frontmatter(source, &book(), &mode).unwrap();
    let mut next = source.to_owned();
    next.replace_range(
        edit.splice.start_byte..edit.splice.end_byte,
        &edit.splice.replacement,
    );
    (next, edit.kept)
}

/// Without the fix, properties the new type does not have were dropped.
#[test]
fn a_type_change_keeps_what_the_new_type_does_not_have() {
    let source = "\u{feff}---\r\n# top\r\ntype: Note # was a note\r\nstate: Read\r\nfirst name: Ada\r\nweird: |\r\n  # not a comment\r\n  text\r\n# end\r\n---\r\nbody\r\n";
    let (next, kept) = retype(source, json!({"state": "status"}));
    assert_eq!(
        next,
        "\u{feff}---\r\n# top\r\ntype: Book # was a note\r\nstatus: Read\r\nfirst name: Ada\r\nweird: |\r\n  # not a comment\r\n  text\r\n# end\r\nauthor:\r\nrating:\r\n---\r\nbody\r\n"
    );
    assert_eq!(kept, ["first name", "weird"]);
}

#[test]
fn a_value_that_does_not_fit_stays_under_its_name() {
    let source = "---\ntype: Note\nscore: very good\nstatus: keep\nstate: other\n---\n";
    // `status` is taken by a value of its own, so `state` cannot replace it.
    let (next, kept) = retype(source, json!({"score": "rating", "state": "status"}));
    assert!(
        next.contains("score: very good\nstatus: keep\nstate: other\n"),
        "{next}"
    );
    assert_eq!(kept, ["score", "state"]);
    // Trading places works, and an empty value gives way.
    let (next, _) = retype(
        "---\ntype: Note\nauthor: Read\nstatus: Ada\nrating:\nscore: \"4\"\n---\n",
        json!({"author": "status", "status": "author", "score": "rating"}),
    );
    assert_eq!(
        next,
        "---\ntype: Book\nstatus: Read\nauthor: Ada\nrating: 4\n---\n"
    );
}

#[test]
fn a_moved_property_takes_its_lines_along() {
    let source = "\u{feff}---\r\ntype: Book\r\nauthor:\r\nroles: # many\r\n  - a\r\nstatus: To read\r\nfrostflake:\r\n  plural: Books\r\n---\r\nBody\r\n";
    let moved = |value: Value| {
        let edit = plan_template_schema_edit(source, &change(value)).unwrap();
        let splice = edit.splice.unwrap();
        let mut text = source.to_owned();
        text.replace_range(splice.start_byte..splice.end_byte, &splice.replacement);
        text
    };
    let lines = "roles: # many\r\n  - a\r\n";
    let without = source.replace(lines, "");
    assert_eq!(
        moved(json!({"action": "move", "key": "roles", "before": "author"})),
        without.replace("author:", &format!("{lines}author:"))
    );
    assert_eq!(
        moved(json!({"action": "move", "key": "roles"})),
        without.replace("frostflake:", &format!("{lines}frostflake:"))
    );
}

const BASE: &str = "# mine\nfilters: 'type == \"Book\" && status != \"status\"'\nproperties:\n  status:\n    displayName: State\nviews:\n  - type: table\n    name: status\n    order:\n      - file.name\n      - status\n      - note.rating\n    sort:\n      - property: status\n        direction: ASC\n  - type: board\n    name: Other\n    groupBy:\n      property: status\n    filters:\n      and:\n        - 'status == \"Read\"'\n    order:\n      - status\n";

#[test]
fn the_overview_follows_its_properties() {
    let edit = |value: Value| plan_base_schema_edit(BASE, "Book", &change(value));
    assert_eq!(
        edit(json!({"action": "add", "key": "pages", "kind": "number"})),
        BASE.replace(
            "      - note.rating\n",
            "      - note.rating\n      - pages\n"
        )
    );
    assert_eq!(
        edit(json!({"action": "remove", "key": "status"})),
        BASE.replace("      - status\n", "")
    );
    let renamed = edit(json!({"action": "rename", "key": "status", "to": "state"}));
    assert_eq!(
        renamed,
        BASE.replace("status", "state")
            .replace("\"state\"", "\"status\"")
            .replace("name: state", "name: status")
    );
    assert_eq!(
        edit(json!({"action": "rename_choice", "key": "status", "from": "Read", "to": "Done"})),
        BASE.replace("\"Read\"", "\"Done\"")
    );
    assert_eq!(
        plan_base_schema_edit(
            "a: [",
            "Book",
            &change(json!({"action": "remove", "key": "status"}))
        ),
        "a: ["
    );
}

#[test]
fn a_property_called_file_is_not_the_file() {
    let base = "filters:\n  and:\n    - type == \"File\"\n    - 'file.ext != \"base\" && file != this.file' # file.ext\n    # file == note.file\n    - note.file != \"file\" && note[\"file\"]\n    - file.hasTag(\"file\") || file(\"file\") == 1\nviews:\n  - type: table\n    name: file\n    order:\n      - file.name\n      # file\n      - note.file\n      - file\n";
    let renamed = plan_base_schema_edit(
        base,
        "File",
        &change(json!({"action": "rename", "key": "file", "to": "attachment"})),
    );
    assert_eq!(
        renamed,
        base.replace(
            "note.file != \"file\" && note[\"file\"]",
            "note.attachment != \"file\" && note[\"attachment\"]"
        )
        .replace(
            "- note.file\n      - file\n",
            "- note.attachment\n      - attachment\n"
        )
    );
}

#[test]
fn a_renamed_property_is_followed_where_its_value_is_read() {
    let edit = |line: &str, to: &str| {
        let base = format!("filters:\n  and:\n    - {line}\n");
        plan_base_schema_edit(
            &base,
            "Book",
            &change(json!({"action": "rename", "key": "genre", "to": to})),
        )
        .replacen("filters:\n  and:\n    - ", "", 1)
    };
    // A method reads the property; a call and a member of something else do not.
    assert_eq!(
        edit("genre.contains(\"genre\")", "kind"),
        "kind.contains(\"genre\")\n"
    );
    assert_eq!(
        edit("genre(1) == author.genre", "kind"),
        "genre(1) == author.genre\n"
    );
    assert_eq!(
        edit("\"genre == \\\"x\\\"\" # genre", "kind"),
        "\"kind == \\\"x\\\"\" # genre\n"
    );
    assert_eq!(
        edit("'genre == ''genre'''", "kind"),
        "'kind == ''genre'''\n"
    );
    // A name an expression cannot spell, or reads as something else.
    assert_eq!(edit("genre == 1", "my-kind"), "note[\"my-kind\"] == 1\n");
    assert_eq!(edit("genre == 1", "file"), "note[\"file\"] == 1\n");
    let formulas = "formulas:\r\n\r\n  genre: genre + 1\n  \"b\": 'genre'\nviews: []\n";
    assert_eq!(
        plan_base_schema_edit(
            formulas,
            "Book",
            &change(json!({"action": "rename", "key": "genre", "to": "kind"}))
        ),
        "formulas:\r\n\r\n  genre: kind + 1\n  \"b\": 'kind'\nviews: []\n"
    );
    // A short name is not looked for inside `note.`.
    assert_eq!(
        plan_base_schema_edit(
            "views:\n  - type: table\n    order:\n      - note.no\n",
            "Book",
            &change(json!({"action": "rename", "key": "no", "to": "number"}))
        ),
        "views:\n  - type: table\n    order:\n      - note.number\n"
    );
}

#[test]
fn a_renamed_type_changes_only_the_test_for_it() {
    let base = "# type == \"Book\"\nfilters: 'type == \"Book\" && title != \"type == Book\" && subtype == \"Book\"' # type == \"Book\"\nviews:\n  - type: table\n    name: 'type == \"Book\"'\n    filters:\n      # type == \"Book\"\n      or:\n        - note.type == \"Book\"\n";
    let renamed = plan_base_schema_edit(
        base,
        "Book",
        &change(json!({"action": "rename_type", "to": "Novel", "plural": "Novels"})),
    );
    assert_eq!(
        renamed,
        base.replace("filters: 'type == \"Book\"", "filters: 'type == \"Novel\"")
            .replace("- note.type == \"Book\"", "- note.type == \"Novel\"")
    );
}

#[test]
fn two_options_trade_names_in_one_step() {
    let swap = json!({"action": "rename_choice", "key": "status", "from": "To read", "to": "Read", "swap": true});
    let swapped = template(BOOK, swap.clone()).unwrap();
    assert_eq!(
        swapped,
        BOOK.replace("[To read, Read]", "[Read, To read]")
            .replace("status: To read # start", "status: Read # start")
    );
    let note = |value: &str| {
        plan_schema_edit(
            &format!("---\nstatus: {value}\n---\n"),
            &change(swap.clone()),
        )
        .unwrap()
        .splice
        .map(|splice| splice.replacement)
    };
    assert_eq!(note("To read").unwrap(), "status: Read\n");
    assert_eq!(note("Read").unwrap(), "status: To read\n");
    assert_eq!(note("To read (3)"), None);
    assert_eq!(
        plan_base_schema_edit(
            "filters: 'status == \"Read\" || status == \"To read\"'\n",
            "Book",
            &change(swap)
        ),
        "filters: 'status == \"To read\" || status == \"Read\"'\n"
    );
    assert_eq!(
        template(
            BOOK,
            json!({"action": "rename_choice", "key": "status", "from": "Read", "to": "Lost", "swap": true})
        ),
        Err("unknown_choice")
    );
}

/// Without the fix a seeded overview showed only the names.
#[test]
fn seeded_overviews_show_their_properties_and_a_board() {
    let files = pkm_objects::seed::object_seed_plan("2026-12-22", false);
    let base = files
        .iter()
        .find(|file| file.path == "Views/Books.base")
        .unwrap();
    let base = std::str::from_utf8(&base.bytes).unwrap();
    for line in [
        "    name: Gallery\n    frostflake:\n      render: gallery\n    image: note.cover\n",
        "      - author\n",
        "      - rating\n",
        "    name: All books\n",
        "    name: By status\n",
        "    name: Calendar\n    frostflake:\n      render: calendar\n      dateField: note.finished\n",
        "    name: Read this year\n",
    ] {
        assert!(base.contains(line), "{base}");
    }
    assert_eq!(
        yaml_rust2::YamlLoader::load_from_str(base).unwrap()[0]["views"]
            .as_vec()
            .unwrap()
            .len(),
        5
    );
    let person = definition_of(pkm_objects::default_template("Book").unwrap()).unwrap();
    assert_eq!(person.properties[1].kind, PropertyKind::Link);
}

#[test]
fn starting_over_with_another_type_keeps_the_dates_of_the_object() {
    let mut kind = book();
    pkm_objects::dates::add_dates(&mut kind, &pkm_objects::dates::DATES);
    let source =
        "---\r\ntype: Note\r\nmood: good\r\ncreated: 2025-01-02 # by hand\r\n---\r\nText.\r\n";
    let edit = plan_type_frontmatter(source, &kind, &TypeChangeMode::Template).unwrap();
    let text = edit.splice.replacement;
    assert!(
        text.contains("\r\ncreated: 2025-01-02 # by hand\r\n"),
        "{text}"
    );
    assert!(text.contains("\r\nupdated:\r\n"), "{text}");
    assert!(!text.contains("mood"), "{text}");
}

#[test]
fn a_type_with_nothing_for_a_column_starts_as_cards() {
    let set = pkm_objects::object_notebook_types();
    let first = |name: &str| {
        let base = pkm_objects::plan_type_base(set.get(name).unwrap());
        base.lines()
            .find_map(|line| line.strip_prefix("  - type: ").map(str::to_owned))
            .unwrap()
    };
    // Days are a table (user, 30 December 2026). A Meeting has a place. A Book
    // is known by its cover and a Person by the photo, so their gallery comes
    // first, kept as Obsidian's cards.
    assert_eq!(first("Daily"), "table");
    assert_eq!(first("Person"), "cards");
    assert_eq!(first("File"), "cards");
    assert_eq!(first("Book"), "cards");
    assert_eq!(first("Meeting"), "table");
    let mut tagged = set.get("Daily").unwrap().clone();
    tagged.name = "Moment".into();
    tagged.properties.retain(|property| property.key != "date");
    tagged.properties.push(pkm_objects::Property {
        key: "tags".into(),
        kind: pkm_objects::PropertyKind::List,
        ..Default::default()
    });
    assert!(pkm_objects::plan_type_base(&tagged).contains("  - type: cards\n"));
}

#[test]
fn a_view_that_is_there_never_changes_its_kind_or_place() {
    use pkm_objects::{plan_type_base, replan_type_base};
    let set = pkm_objects::object_notebook_types();
    let book = set.get("Book").unwrap();
    let mut plain = book.clone();
    plain.properties.retain(|property| property.key != "cover");
    let old = plan_type_base(&plain);
    assert!(!old.contains("gallery"), "{old}");
    // A cover added later is a column, not a new first view.
    let next = replan_type_base(&old, &plain, book).unwrap();
    assert!(next.contains("      - cover\n"), "{next}");
    assert!(!next.contains("gallery"), "{next}");
    // A list of people made before the photo came first is still known as ours, and keeps its order.
    let person = set.get("Person").unwrap();
    let now = plan_type_base(person);
    let (gallery, table) = (
        now.find("name: Gallery").unwrap(),
        now.find("name: All").unwrap(),
    );
    assert!(gallery < table, "{now}");
    let start = now.find("views:\n").unwrap() + "views:\n".len();
    let second = now[start + 1..].find("  - type").unwrap() + start + 1;
    let before = format!("{}{}{}", &now[..start], &now[second..], &now[start..second]);
    let mut more = person.clone();
    more.properties.push(pkm_objects::Property {
        key: "shelf".into(),
        ..Default::default()
    });
    let next = replan_type_base(&before, person, &more).expect("ours");
    assert!(next.contains("      - shelf\n"), "{next}");
    assert!(
        next.find("name: All").unwrap() < next.find("name: Gallery").unwrap(),
        "{next}"
    );
    // The views of before galleries and calendars are still known as ours.
    let older = old[..old.find("    name: Calendar").unwrap()]
        .rsplit_once("  - type")
        .unwrap()
        .0
        .to_owned();
    let mut longer = plain.clone();
    longer.properties.push(pkm_objects::Property {
        key: "shelf".into(),
        ..Default::default()
    });
    let next = replan_type_base(&older, &plain, &longer).unwrap();
    assert!(next.contains("      - shelf\n"), "{next}");
    assert!(!next.contains("Calendar"), "{next}");
    assert_eq!(
        replan_type_base(&old.replace("All", "My"), &plain, book),
        None
    );
}

#[test]
fn a_new_notebook_has_no_pages_and_the_guide_has_every_kind() {
    let paths = |guide| -> Vec<String> {
        pkm_objects::seed::object_seed_plan("2026-12-22", guide)
            .into_iter()
            .map(|file| file.path)
            .collect()
    };
    for path in paths(false) {
        assert!(
            path.starts_with('.') || path.starts_with("Templates/") || path.starts_with("Views/"),
            "{path} is a page in a new notebook"
        );
    }
    let guide = paths(true);
    let mut kinds: Vec<&str> = guide
        .iter()
        .filter(|path| !path.starts_with('.'))
        .filter_map(|path| path.split_once('/').map(|(folder, _)| folder))
        .collect();
    kinds.sort_unstable();
    kinds.dedup();
    let wanted = [
        "Artifacts",
        "Attachments",
        "Books",
        "Canvases",
        "Daily",
        "Drawings",
        "Files",
        "Ideas",
        "Inbox",
        "Meetings",
        "Notes",
        "People",
        "Projects",
        "Tables",
        "Tasks",
        "Templates",
        "Views",
    ];
    assert_eq!(kinds, wanted);
}

/// Several links are a list in the note. A list becomes one without a value
/// being touched, and one link goes in as the first of several.
#[test]
fn a_link_property_may_hold_several() {
    let source = "---\ntype: Meeting\nattendees:\n  - Ada\n  - \"[[Bo]]\"\n---\n";
    let next = template(
        source,
        json!({"action": "define", "key": "attendees", "kind": "link", "target": "Person", "many": true}),
    )
    .unwrap();
    assert!(
        next.contains("attendees:\n  - Ada\n  - \"[[Bo]]\"\n"),
        "{next}"
    );
    assert!(next.contains("many"), "{next}");
    let kind = definition_of(&next)
        .unwrap()
        .into_type("Templates/Meeting.md", &[])
        .unwrap();
    let property = &kind.properties[0];
    assert_eq!(property.kind, PropertyKind::Link);
    assert!(property.many);
    assert_eq!(property.target.as_deref(), Some("Person"));
    assert_eq!(property.value_kind(), PropertyKind::List);

    let bad = json!({"action": "add", "key": "n", "kind": "text", "many": true});
    assert!(change(bad).validate().is_err());
    assert_eq!(
        pkm_objects::split_items("[[Smith, Ada]], Bo ,, [[C|c, d]]").collect::<Vec<_>>(),
        ["[[Smith, Ada]]", "Bo", "[[C|c, d]]"]
    );
}

/// The template a new notebook starts with says what the built-in type says.
#[test]
fn the_meeting_a_notebook_starts_with_links_to_several_people() {
    let source = pkm_objects::default_template("Meeting").unwrap().to_owned();
    let kinds = pkm_objects::definitions_from_templates(&[("Templates/Meeting.md".into(), source)]);
    let attendees = kinds[0]
        .properties
        .iter()
        .find(|property| property.key == "attendees")
        .unwrap();
    assert_eq!(attendees.kind, pkm_objects::PropertyKind::Link);
    assert_eq!(attendees.target.as_deref(), Some("Person"));
    assert!(attendees.many);
    // The day the template fills in is a property of the type, not of one note.
    let held_on = kinds[0]
        .properties
        .iter()
        .find(|property| property.key == "held_on")
        .unwrap();
    assert_eq!(held_on.kind, pkm_objects::PropertyKind::Date);
}
