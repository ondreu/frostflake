//! Presets, object types, variables, and the notes they produce.

use std::collections::BTreeMap;

use pkm_profile::{
    Additions, LocalTime, ObjectType, Preset, Profile, ProfileError, Value, file_name_part,
};

const NOW: LocalTime = LocalTime {
    year: 2026,
    month: 3,
    day: 7,
    hour: 9,
    minute: 5,
};

fn names(profile: &Profile) -> Vec<String> {
    profile
        .object_types()
        .into_iter()
        .map(|kind| kind.name)
        .collect()
}

fn folder_profile(preset: Preset) -> Profile {
    let (nesting, structure) = match preset {
        Preset::Kepano => (0, 2),
        Preset::Folders => (2, 0),
        Preset::Para => (1, 2),
        Preset::JohnnyDecimal => (3, 1),
    };
    Profile {
        preset,
        nesting,
        structure,
        custom_types: Vec::new(),
    }
}

#[test]
fn navigation_follows_folder_nesting() {
    let mut profile = folder_profile(Preset::Kepano);
    let navigation = profile.navigation();
    assert!(!navigation.explorer && navigation.views, "flat: views only");
    profile.nesting = 1;
    let navigation = profile.navigation();
    assert!(navigation.explorer && navigation.views, "mixed: both");
    let profile = folder_profile(Preset::Folders);
    let navigation = profile.navigation();
    assert!(
        navigation.explorer && !navigation.views,
        "folder-first: explorer"
    );
}

#[test]
fn a_flat_vault_puts_every_note_at_the_root() {
    let profile = folder_profile(Preset::Kepano);
    assert_eq!(names(&profile), ["Note", "Person", "Project", "Meeting"]);
    let note = profile.new_note("Meeting", "Budget review", NOW).unwrap();
    assert_eq!(note.path, "2026-03-07 Budget review.md");
    assert_eq!(
        note.source,
        "---\ntype: Meeting\ncreated: 2026-03-07\ndate: 2026-03-07\nattendees: []\n---\n\
         # Budget review\n\n## Agenda\n\n## Notes\n\n## Actions\n\n- [ ] \n"
    );
}

#[test]
fn folders_and_dates_follow_nesting() {
    let mut profile = folder_profile(Preset::Folders);
    assert_eq!(names(&profile), ["Note"], "plain notes offer one type");
    let note = profile.new_note("Note", "Reading list", NOW).unwrap();
    assert_eq!(note.path, "Notes/Reading list.md");
    assert_eq!(
        note.source, "# Reading list\n",
        "plain notes have no frontmatter"
    );

    profile.structure = 1;
    assert_eq!(
        profile.new_note("Meeting", "Standup", NOW).unwrap().path,
        "Meetings/2026/2026-03-07 Standup.md"
    );
    profile.nesting = 3;
    assert_eq!(
        profile.new_note("Meeting", "Standup", NOW).unwrap().path,
        "Meetings/2026/03/2026-03-07 Standup.md"
    );
    assert_eq!(
        profile.new_note("Person", "Mira Okafor", NOW).unwrap().path,
        "People/Mira Okafor.md"
    );
}

#[test]
fn para_and_johnny_decimal_use_their_folders() {
    let para = folder_profile(Preset::Para);
    let paths: Vec<String> = ["Note", "Person", "Project", "Meeting"]
        .iter()
        .map(|kind| para.new_note(kind, "Atlas", NOW).unwrap().path)
        .collect();
    assert_eq!(
        paths,
        [
            "Resources/Atlas.md",
            "Areas/People/Atlas.md",
            "Projects/Atlas.md",
            "Areas/Meetings/2026-03-07 Atlas.md"
        ]
    );
    let decimal = folder_profile(Preset::JohnnyDecimal);
    assert_eq!(
        decimal.new_note("Meeting", "Kickoff", NOW).unwrap().path,
        "10-19 Work/12 Meetings/2026/03/2026-03-07 Kickoff.md"
    );
}

#[test]
fn custom_types_replace_or_extend_the_generated_ones() {
    let mut profile = folder_profile(Preset::Folders);
    profile.structure = 2;
    profile.custom_types = vec![
        ObjectType {
            name: "Meeting".into(),
            folder: "Calendar/{{year}}/{{month}}-{{day}}".into(),
            file_name: "{{time}} {{title}}".into(),
            metadata: vec![
                ("kind".into(), Value::Text("{{type}}".into())),
                ("when".into(), Value::Text("{{datetime}}".into())),
                (
                    "tags".into(),
                    Value::List(vec!["meeting".into(), "{{year}}".into()]),
                ),
            ],
            required: vec!["when".into()],
            template: "Notes for {{title}} on {{ date }}.\n".into(),
            additional_properties: false,
        },
        ObjectType {
            name: "Recipe".into(),
            folder: "Kitchen".into(),
            file_name: "{{title}}".into(),
            metadata: Vec::new(),
            required: Vec::new(),
            template: String::new(),
            additional_properties: false,
        },
    ];
    profile.check().unwrap();
    assert_eq!(
        names(&profile),
        ["Note", "Person", "Project", "Meeting", "Recipe"]
    );
    let note = profile.new_note("Meeting", "Design sync", NOW).unwrap();
    assert_eq!(note.path, "Calendar/2026/03-07/09.05 Design sync.md");
    assert_eq!(
        note.source,
        "---\nkind: Meeting\nwhen: 2026-03-07T09:05\ntags:\n  - meeting\n  - \"2026\"\n---\n\
         # Design sync\n\nNotes for Design sync on 2026-03-07.\n"
    );
    assert_eq!(
        profile.new_note("Recipe", "Soup", NOW).unwrap().source,
        "# Soup\n"
    );
}

#[test]
fn titles_become_safe_file_names_and_stay_in_the_heading() {
    let profile = folder_profile(Preset::Folders);
    let note = profile
        .new_note("Note", "  Q3: plans/ideas? <draft> #1\n[x]  ", NOW)
        .unwrap();
    assert_eq!(note.path, "Notes/Q3- plans-ideas- -draft- 1 x.md");
    assert_eq!(note.source, "# Q3: plans/ideas? <draft> #1 [x]\n");
    assert_eq!(file_name_part("..hidden"), "hidden");
    assert_eq!(file_name_part("trailing. . "), "trailing");
    assert_eq!(file_name_part("con"), "_con");
    assert_eq!(file_name_part("COM1.txt"), "_COM1.txt");
    assert_eq!(file_name_part("Concert"), "Concert");
    let long = "é".repeat(100);
    let cut = file_name_part(&long);
    assert!(cut.len() <= 120 && cut.chars().all(|c| c == 'é'), "{cut}");
    assert_eq!(
        profile.new_note("Note", " ?? ", NOW),
        Err(ProfileError::EmptyTitle)
    );
}

#[test]
fn a_title_cannot_leave_its_folder() {
    let mut profile = folder_profile(Preset::Folders);
    profile.custom_types = vec![ObjectType {
        name: "Note".into(),
        folder: "Notes/{{title}}".into(),
        file_name: "index".into(),
        metadata: Vec::new(),
        required: Vec::new(),
        template: String::new(),
        additional_properties: false,
    }];
    assert_eq!(
        profile.new_note("Note", "../../etc", NOW).unwrap().path,
        "Notes/-..-etc/index.md"
    );
    assert_eq!(
        profile.new_note("Note", "..", NOW),
        Err(ProfileError::EmptyTitle)
    );
    profile.custom_types[0].folder = "../outside".into();
    assert_eq!(
        profile.new_note("Note", "x", NOW),
        Err(ProfileError::InvalidFolder("../outside".into()))
    );
}

#[test]
fn values_that_yaml_would_misread_are_quoted() {
    let mut profile = folder_profile(Preset::Folders);
    profile.custom_types = vec![ObjectType {
        name: "Note".into(),
        folder: String::new(),
        file_name: "{{title}}".into(),
        metadata: [
            ("plain", "Mira Okafor"),
            ("keyword", "yes"),
            ("number", "0042"),
            ("colon", "a: b"),
            ("comment", "a #b"),
            ("quote", "say \"hi\""),
            ("title", "{{title}}"),
            ("odd key", "x"),
        ]
        .into_iter()
        .map(|(key, value)| (key.into(), Value::Text(value.into())))
        .collect(),
        required: Vec::new(),
        template: String::new(),
        additional_properties: false,
    }];
    let note = profile.new_note("Note", "Dash - [link]", NOW).unwrap();
    assert_eq!(
        note.source,
        "---\nplain: Mira Okafor\nkeyword: \"yes\"\nnumber: \"0042\"\ncolon: \"a: b\"\n\
         comment: \"a #b\"\nquote: \"say \\\"hi\\\"\"\ntitle: \"Dash - [link]\"\n\"odd key\": x\n---\n\
         # Dash - [link]\n"
    );
}

#[test]
fn unknown_variables_and_types_are_errors() {
    let mut profile = folder_profile(Preset::Kepano);
    assert_eq!(
        profile.new_note("Recipe", "Soup", NOW),
        Err(ProfileError::UnknownType("Recipe".into()))
    );
    profile.custom_types = vec![ObjectType {
        name: "Note".into(),
        folder: "{{yaer}}".into(),
        file_name: "{{title}}".into(),
        metadata: Vec::new(),
        required: Vec::new(),
        template: String::new(),
        additional_properties: false,
    }];
    assert_eq!(
        profile.check(),
        Err(ProfileError::UnknownVariable("yaer".into()))
    );
    let message = profile.new_note("Note", "x", NOW).unwrap_err().to_string();
    assert!(
        message.contains("{{yaer}}") && message.contains("year"),
        "{message}"
    );
    profile.custom_types[0].folder = "{{year".into();
    assert!(matches!(profile.check(), Err(ProfileError::Unclosed(_))));
    profile.custom_types.clear();
    profile.nesting = 4;
    assert_eq!(profile.check(), Err(ProfileError::InvalidLevel));
}

#[test]
fn required_metadata_is_reported() {
    let mut profile = folder_profile(Preset::Kepano);
    profile.structure = 3;
    let mut frontmatter = BTreeMap::new();
    frontmatter.insert("date".to_owned(), "2026-03-07".to_owned());
    frontmatter.insert("attendees".to_owned(), "[]".to_owned());
    assert_eq!(profile.missing("Meeting", &frontmatter), ["attendees"]);
    profile.structure = 2;
    assert!(profile.missing("Meeting", &frontmatter).is_empty());
    assert!(profile.missing("Note", &frontmatter).is_empty());
}

#[test]
fn profiles_round_trip_as_app_config() {
    let mut profile = folder_profile(Preset::Para);
    profile.custom_types.push(ObjectType {
        name: "Recipe".into(),
        folder: "Resources/Recipes".into(),
        file_name: "{{title}}".into(),
        metadata: vec![("servings".into(), Value::Text("2".into()))],
        required: Vec::new(),
        template: String::new(),
        additional_properties: false,
    });
    let json = serde_json::to_string(&profile).unwrap();
    assert!(json.contains("\"preset\":\"para\""), "{json}");
    let back: Profile = serde_json::from_str(&json).unwrap();
    assert_eq!(back, profile);
    let minimal: Profile =
        serde_json::from_str(r#"{"preset": "kepano", "nesting": 0, "structure": 2}"#).unwrap();
    assert_eq!(minimal, folder_profile(Preset::Kepano));
    assert!(
        serde_json::from_str::<Profile>(
            r#"{"preset": "kepano", "nesting": 0, "structure": 2, "x": 1}"#
        )
        .is_err()
    );
}

fn text(value: &str) -> Value {
    Value::Text(value.into())
}

#[test]
fn callers_fill_declared_properties_and_add_a_body() {
    let mut profile = folder_profile(Preset::Kepano);
    profile.structure = 3;
    let additions = Additions {
        metadata: vec![
            (
                "attendees".into(),
                Value::List(vec!["Mira Okafor".into(), "Jonas".into()]),
            ),
            ("date".into(), text("2026-03-09")),
        ],
        body: Some("Decided: ship the survey in April.".into()),
    };
    let note = profile
        .new_note_with("Meeting", "Survey plan", NOW, &additions, |_| false)
        .unwrap();
    assert_eq!(note.path, "2026-03-07 Survey plan.md");
    assert_eq!(
        note.source,
        "---\ntype: Meeting\ncreated: 2026-03-07\ndate: 2026-03-09\nattendees:\n  - Mira Okafor\n  - Jonas\n---\n\
         # Survey plan\n\n## Agenda\n\n## Notes\n\n## Actions\n\n- [ ] \n\nDecided: ship the survey in April.\n"
    );
    assert!(note.missing_required.is_empty());
    assert_eq!(note.metadata[2], ("date".into(), text("2026-03-09")));

    // Caller values are literal: no variables.
    let literal = Additions {
        metadata: vec![("organization".into(), text("{{year}} Ltd"))],
        body: None,
    };
    let person = profile
        .new_note_with("Person", "Ada", NOW, &literal, |_| false)
        .unwrap();
    assert!(
        person.source.contains("organization: \"{{year}} Ltd\""),
        "{}",
        person.source
    );
}

#[test]
fn missing_required_properties_are_reported() {
    let mut profile = folder_profile(Preset::Kepano);
    profile.structure = 3;
    let note = profile.new_note("Meeting", "Standup", NOW).unwrap();
    assert_eq!(note.missing_required, ["attendees"]);
    let note = profile.new_note("Project", "Atlas", NOW).unwrap();
    assert_eq!(note.missing_required, ["due"]);
    let blank = Additions {
        metadata: vec![("status".into(), text("  "))],
        body: None,
    };
    let note = profile
        .new_note_with("Project", "Atlas", NOW, &blank, |_| false)
        .unwrap();
    assert_eq!(note.missing_required, ["status", "due"]);
}

#[test]
fn undeclared_and_reserved_properties_are_refused() {
    let mut profile = folder_profile(Preset::Kepano);
    let with = |metadata: Vec<(String, Value)>| Additions {
        metadata,
        body: None,
    };
    assert_eq!(
        profile.new_note_with(
            "Note",
            "x",
            NOW,
            &with(vec![
                ("mood".into(), text("good")),
                ("tags".into(), text("a"))
            ]),
            |_| false
        ),
        Err(ProfileError::UnknownMetadata(vec![
            "mood".into(),
            "tags".into()
        ]))
    );
    for key in ["type", "title", " ", "a\nb"] {
        assert_eq!(
            profile.new_note_with(
                "Note",
                "x",
                NOW,
                &with(vec![(key.into(), text("v"))]),
                |_| false
            ),
            Err(ProfileError::InvalidMetadata(key.into())),
            "{key:?}"
        );
    }
    assert_eq!(
        profile.new_note_with(
            "Note",
            "x",
            NOW,
            &with(vec![
                ("created".into(), text("1")),
                ("created".into(), text("2"))
            ]),
            |_| false
        ),
        Err(ProfileError::InvalidMetadata("created".into()))
    );
    profile.custom_types.push(ObjectType {
        name: "Note".into(),
        folder: String::new(),
        file_name: "{{title}}".into(),
        metadata: Vec::new(),
        required: Vec::new(),
        template: String::new(),
        additional_properties: true,
    });
    let note = profile
        .new_note_with(
            "Note",
            "x",
            NOW,
            &with(vec![("mood".into(), text("good"))]),
            |_| false,
        )
        .unwrap();
    assert_eq!(note.source, "---\nmood: good\n---\n# x\n");
}

#[test]
fn a_template_with_its_own_title_heading_gets_no_second_one() {
    let made = |profile: &Profile| {
        let read = pkm_syntax::query::opens_with_title;
        profile.new_note_with("Meeting", "Kickoff", NOW, &Additions::default(), read)
    };
    let made = |profile: &Profile| {
        let read = pkm_syntax::query::opens_with_title;
        profile.new_note_with("Meeting", "Kickoff", NOW, &Additions::default(), read)
    };
    let profile = Profile {
        preset: Preset::Kepano,
        nesting: 0,
        structure: 0,
        custom_types: vec![ObjectType {
            name: "Meeting".into(),
            folder: String::new(),
            file_name: "{{title}}".into(),
            metadata: Vec::new(),
            required: Vec::new(),
            template: "# {{title}}\n\nAgenda.\n".into(),
            additional_properties: false,
        }],
    };
    let note = made(&profile).unwrap();
    assert_eq!(note.source, "# Kickoff\n\nAgenda.\n");
    let mut underlined = profile.clone();
    underlined.custom_types[0].template = "{{title}}\n===\n\nAgenda.\n".into();
    let note = made(&underlined).unwrap();
    assert_eq!(note.source, "Kickoff\n===\n\nAgenda.\n");
    // A template without one still starts with the generated heading.
    let plain = Profile {
        custom_types: vec![ObjectType {
            template: "Agenda.\n".into(),
            ..profile.custom_types[0].clone()
        }],
        ..profile
    };
    let note = made(&plain).unwrap();
    assert_eq!(note.source, "# Kickoff\n\nAgenda.\n");
}
