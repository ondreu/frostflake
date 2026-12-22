//! Property and type changes: exact bytes, both line endings, unknown fields.

use pkm_objects::{
    ObjectType, PropertyKind, definition_of, extra_template, has_definition,
    schema::{
        SchemaChange, TypeChangeMode, plan_base_schema_edit, plan_schema_edit,
        plan_template_schema_edit, plan_type_frontmatter,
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
        json!({"action": "add", "key": "editor", "kind": "link"}),
        json!({"action": "add", "key": "n", "kind": "number", "choices": ["a"]}),
        json!({"action": "add", "key": "n", "kind": "text", "choices": ["a", "a"]}),
        json!({"action": "add", "key": "n", "kind": "text", "stars": 5}),
    ] {
        assert!(change(bad.clone()).validate().is_err(), "{bad}");
    }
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
        "      - author\n",
        "      - rating\n",
        "    name: All books\n",
        "    name: By status\n",
        "    name: Read this year\n",
    ] {
        assert!(base.contains(line), "{base}");
    }
    assert_eq!(
        yaml_rust2::YamlLoader::load_from_str(base).unwrap()[0]["views"]
            .as_vec()
            .unwrap()
            .len(),
        3
    );
    let person = definition_of(pkm_objects::default_template("Book").unwrap()).unwrap();
    assert_eq!(person.properties[0].kind, PropertyKind::Link);
}
