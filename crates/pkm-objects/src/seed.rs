//! The default-vault seed plan: every file a new vault starts with, planned
//! from the date alone. Pure and free of I/O so the web module can share it;
//! desktop writes it through `pkm_vault_fs::Vault::seed`, the web app
//! through WASM `pkm_seed_plan` and its store.

/// One file of a new vault: its vault-relative path and exact bytes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SeedFile {
    pub path: String,
    pub bytes: Vec<u8>,
}

/// The files a new vault starts with for `today` (`YYYY-MM-DD`), in write
/// order. Pure and deterministic: the same date plans the same bytes on
/// every host. Only the daily note's path and heading carry the date.
pub fn seed_plan(today: &str) -> Vec<SeedFile> {
    let mut files: Vec<SeedFile> = vec![SeedFile {
        path: ".frostflake/tasks.json".into(),
        bytes: TASK_SETTING.to_vec(),
    }];
    let set = crate::default_types();
    for kind in set.types() {
        files.push(SeedFile {
            path: kind.template.clone(),
            bytes: crate::default_template(&kind.name)
                .expect("every default type ships a template")
                .as_bytes()
                .to_vec(),
        });
    }
    for kind in set.types() {
        files.push(SeedFile {
            path: kind.base.clone(),
            bytes: crate::plan_type_base(kind).into_bytes(),
        });
    }
    files.push(SeedFile {
        path: "Templates/Daily.md".into(),
        bytes: "# {{date}}\n\n## Tasks\n\n".as_bytes().to_vec(),
    });
    files.push(SeedFile {
        path: "Inbox.base".into(),
        bytes: INBOX_BASE.as_bytes().to_vec(),
    });
    files.push(SeedFile {
        path: "Tasks.base".into(),
        bytes: TASKS_BASE.as_bytes().to_vec(),
    });
    files.push(SeedFile {
        path: format!("Daily/{today}.md"),
        bytes: format!(
            "# {today}\n\nWelcome to your new vault.\n\n- [ ] Try editing this note #task\n- Review [[Start here]] and [[Projects/Atlas]].\n"
        )
        .into_bytes(),
    });
    files.push(SeedFile {
        path: "Start here.md".into(),
        bytes: with_today(START_HERE, today).into_bytes(),
    });
    files.push(SeedFile {
        path: "Inbox/Welcome capture.md".into(),
        bytes: with_today(WELCOME_CAPTURE, today).into_bytes(),
    });
    files.push(SeedFile {
        path: "Projects/Atlas.md".into(),
        bytes: ATLAS.as_bytes().to_vec(),
    });
    files.push(SeedFile {
        path: "People/Ada Example.md".into(),
        bytes: ADA_EXAMPLE.as_bytes().to_vec(),
    });
    files.push(SeedFile {
        path: "Tasks/Plan the week.md".into(),
        bytes: PLAN_THE_WEEK.as_bytes().to_vec(),
    });
    files
}

/// The kinds of the types' properties. A template holds an empty date like
/// an empty text, so without this a new Book's `finished` reads as text.
fn kind_registry(types: &[crate::ObjectType]) -> String {
    let mut text: Option<String> = None;
    for kind in types {
        for property in &kind.properties {
            let word = crate::schema::property_kind_registry_word(property.kind);
            if word != "text" {
                text = Some(crate::schema::set_property_type_text(
                    text.as_deref(),
                    &property.key,
                    Some(word),
                ));
            }
        }
    }
    text.unwrap_or_else(|| "{}\n".into())
}

/// What makes a folder an object notebook of `types`: the marker, each
/// type's template and view, and the kinds of their properties. A type that
/// is still the built-in one keeps its shipped template.
pub fn object_notebook_files(types: &[crate::ObjectType]) -> Vec<SeedFile> {
    use crate::notebook::{NOTEBOOK_PATH, OBJECT_NOTEBOOK_MARKER};
    let built_in = crate::object_notebook_types();
    let mut files = vec![SeedFile {
        path: NOTEBOOK_PATH.into(),
        bytes: OBJECT_NOTEBOOK_MARKER.as_bytes().to_vec(),
    }];
    for kind in types {
        let shipped = (built_in.get(&kind.name) == Some(kind))
            .then(|| crate::default_template(&kind.name))
            .flatten();
        let template = match (kind.name.as_str(), shipped) {
            (_, Some(text)) => text.to_owned(),
            ("Daily", None) => crate::generated_template(kind)
                .replace("# {{title}}\n", "# {{date}}\n\n## Tasks\n\n"),
            _ => crate::generated_template(kind),
        };
        files.push(SeedFile {
            path: kind.template.clone(),
            bytes: template.into_bytes(),
        });
        let mut base = crate::plan_type_base(kind);
        if kind.name == "Book" && shipped.is_some() {
            base.push_str(READ_THIS_YEAR);
        }
        files.push(SeedFile {
            path: kind.base.clone(),
            bytes: base.into_bytes(),
        });
    }
    files.push(SeedFile {
        path: ".obsidian/types.json".into(),
        bytes: kind_registry(types).into_bytes(),
    });
    files
}

/// What a new object notebook holds: its marker, types, views and task
/// setting, and no page. Snowbox, the sample notebook, adds pages that show how the app
/// works, with made-up objects and files of every kind.
pub fn object_seed_plan(today: &str, guide: bool) -> Vec<SeedFile> {
    let mut files = object_notebook_files(crate::object_notebook_types().types());
    files.push(SeedFile {
        path: ".frostflake/tasks.json".into(),
        bytes: TASK_SETTING.to_vec(),
    });
    if guide {
        files.extend(GUIDE.iter().map(|(path, text)| SeedFile {
            path: with_today(path, today),
            bytes: with_today(text, today).into_bytes(),
        }));
    }
    files
}

const TASK_SETTING: &[u8] = b"{\"filter\":\"#task\"}\n";

/// The files of Snowbox, the sample notebook. Everybody and everything in them is made
/// up. `{{TODAY}}` stands for the day the notebook is made.
const GUIDE: &[(&str, &str)] = &[
    // The left panel shows where to start, whatever page the app opens on.
    (
        ".frostflake/pinned.json",
        "{\n  \"pinned\": [\n    \"Notes/Start here.md\"\n  ]\n}\n",
    ),
    ("Notes/Start here.md", include_str!("guide/start-here.md")),
    (
        "Notes/Write and format.md",
        include_str!("guide/write-and-format.md"),
    ),
    (
        "Notes/Objects and types.md",
        include_str!("guide/objects-and-types.md"),
    ),
    (
        "Notes/Lists that work like tables.md",
        include_str!("guide/lists-that-work-like-tables.md"),
    ),
    (
        "Notes/Tables and sheets.md",
        include_str!("guide/tables-and-sheets.md"),
    ),
    (
        "Notes/Drawings, canvases and artifacts.md",
        include_str!("guide/drawings-canvases-and-artifacts.md"),
    ),
    (
        "Notes/Find your way.md",
        include_str!("guide/find-your-way.md"),
    ),
    (
        "Notes/Days, tasks and Inbox.md",
        include_str!("guide/days-tasks-and-inbox.md"),
    ),
    (
        "Notes/Nothing gets lost.md",
        include_str!("guide/nothing-gets-lost.md"),
    ),
    ("Daily/{{TODAY}}.md", include_str!("guide/daily.md")),
    (
        "Inbox/Welcome capture.md",
        include_str!("guide/welcome-capture.md"),
    ),
    ("Projects/Atlas.md", include_str!("guide/atlas.md")),
    (
        "Projects/Seed library.md",
        include_str!("guide/seed-library.md"),
    ),
    (
        "People/Ada Example.md",
        include_str!("guide/ada-example.md"),
    ),
    (
        "People/Ben Example.md",
        include_str!("guide/ben-example.md"),
    ),
    (
        "Books/The Slow Garden.md",
        include_str!("guide/the-slow-garden.md"),
    ),
    (
        "Books/Soil and Patience.md",
        include_str!("guide/soil-and-patience.md"),
    ),
    (
        "Meetings/{{TODAY}} Garden planning.md",
        include_str!("guide/garden-planning.md"),
    ),
    ("Ideas/Swap shelf.md", include_str!("guide/swap-shelf.md")),
    (
        "Tasks/Plan the week.md",
        include_str!("guide/plan-the-week.md"),
    ),
    (
        "Files/Seed packet.svg.md",
        include_str!("guide/seed-packet.md"),
    ),
    (
        "Attachments/Seed packet.svg",
        include_str!("guide/seed-packet.svg"),
    ),
    (
        "Templates/Reading notes.md",
        include_str!("guide/reading-notes.md"),
    ),
    (
        "Tables/Garden budget.csv",
        include_str!("guide/garden-budget.csv"),
    ),
    (
        "Drawings/Garden plan.excalidraw.md",
        include_str!("guide/garden-plan.excalidraw.md"),
    ),
    (
        "Canvases/Garden map.canvas",
        include_str!("guide/garden-map.canvas"),
    ),
    (
        "Artifacts/Watering counter.artifact.html",
        include_str!("guide/watering-counter.artifact.html"),
    ),
];

/// A saved view the Book overview starts with.
const READ_THIS_YEAR: &str = "  - type: table
    name: Read this year
    filters: 'finished.year == today().year'
    order:
      - file.name
      - author
      - rating
      - finished
    sort:
      - property: finished
        direction: DESC
";

const INBOX_BASE: &str = "\
filters:
  and:
    - 'file.inFolder(\"Inbox\")'
    - 'inbox != null && !(processed == true)'
views:
  - type: table
    name: Inbox
    order:
      - file.name
      - inbox
      - created
";

const TASKS_BASE: &str = "\
filters:
  and:
    - 'type == \"Task\"'
    - 'status != \"Done\"'
views:
  - type: table
    name: Tasks
    order:
      - file.name
      - status
      - due
      - priority
";

const START_HERE: &str = "\
---
tags: [start]
---
# Start here

Welcome to your new vault. Everything here is a plain file you can edit or
delete.

- [[Projects/Atlas|An example project]] with properties and a table
- [[People/Ada Example|A person]]
- [[Tasks/Plan the week|A task list]]
- [[Daily/{{TODAY}}|Today's daily note]]
- [[Inbox/Welcome capture|An inbox capture]]

New objects start from the templates in `Templates/`: Note, Person,
Project, Meeting, Book, Idea, and Task.
";

const WELCOME_CAPTURE: &str = "\
---
inbox: welcome
created: {{TODAY}}
---
# Welcome capture

An unprocessed capture, like a note saved from a phone or by an agent.
Process it by adding `processed: true`, or move it where it belongs.
";

const ATLAS: &str = "\
---
type: Project
status: Todo
due:
completed: false
lead: \"[[People/Ada Example]]\"
tags: [project]
---
# Atlas

A sample project. [[People/Ada Example]] leads it, and the plan lives in
[[Tasks/Plan the week]].

| Item | Count |
| --- | ---: |
| Apples | 12 |
| Pears | 8 |
| Total | 20 %% =SUM(B2:B3) %% |
";

const ADA_EXAMPLE: &str = "\
---
type: Person
organization: Example Studio
roles: [Researcher]
met:
active: true
---
# Ada Example

A sample person, leading [[Projects/Atlas]].
";

const PLAN_THE_WEEK: &str = "\
---
type: Task
status: Todo
due:
priority: medium
project: \"[[Projects/Atlas]]\"
---
# Plan the week

- [ ] Outline the Atlas notes #task [priority:: high]
- [x] Create the project #task
";

/// Replaces the `{{TODAY}}` placeholders in the starter texts with the
/// plan's date, so the plan stays a function of the injected date alone.
fn with_today(text: &str, today: &str) -> String {
    text.replace("{{TODAY}}", today)
}
