//! What people call things: the kinds an import recognises by name, and the
//! small word rules (plurals, number and emoji prefixes) around them.

use pkm_objects::PropertyKind;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

/// A kind of thing people keep notes about.
pub struct Known {
    pub name: &'static str,
    pub plural: &'static str,
    pub icon: &'static str,
    /// Its names in the singular, as folders, `type:` values and tags say it.
    pub words: &'static [&'static str],
    /// The tag also marks notes *about* the thing, so alone it is a hint.
    pub loose_tag: bool,
    /// A folder of one thing holds its working files, not more such things.
    pub container: bool,
    /// Properties that tend to belong to this kind.
    pub signature: &'static [&'static str],
    /// Property names that mean one the built-in type already has.
    pub same: &'static [(&'static str, &'static str)],
}

const fn known(
    name: &'static str,
    plural: &'static str,
    icon: &'static str,
    words: &'static [&'static str],
    signature: &'static [&'static str],
) -> Known {
    Known {
        name,
        plural,
        icon,
        words,
        loose_tag: false,
        container: false,
        signature,
        same: &[],
    }
}

pub const KNOWN: &[Known] = &[
    Known {
        same: &[
            ("company", "organization"),
            ("organisation", "organization"),
            ("employer", "organization"),
            ("role", "roles"),
        ],
        ..known(
            "Person",
            "People",
            "user",
            &[
                "person",
                "contact",
                "people",
                "colleague",
                "friend",
                "family member",
                "author",
            ],
            &[
                "email",
                "phone",
                "birthday",
                "company",
                "organization",
                "organisation",
                "employer",
                "role",
                "roles",
                "met",
            ],
        )
    },
    Known {
        loose_tag: true,
        container: true,
        same: &[("deadline", "due"), ("due_date", "due"), ("owner", "lead")],
        ..known(
            "Project",
            "Projects",
            "project",
            &["project"],
            &[
                "deadline",
                "due",
                "due_date",
                "lead",
                "owner",
                "client",
                "budget",
                "goal",
                "milestone",
            ],
        )
    },
    Known {
        same: &[
            ("participants", "attendees"),
            ("people", "attendees"),
            ("meeting_date", "held_on"),
            ("date", "held_on"),
        ],
        ..known(
            "Meeting",
            "Meetings",
            "people",
            &[
                "meeting",
                "meeting note",
                "standup",
                "1on1",
                "1-1",
                "one on one",
            ],
            &[
                "attendees",
                "participants",
                "agenda",
                "meeting_date",
                "held_on",
            ],
        )
    },
    Known {
        same: &[
            ("score", "rating"),
            ("finished_on", "finished"),
            ("date_finished", "finished"),
        ],
        ..known(
            "Book",
            "Books",
            "book",
            &["book", "book note", "reading"],
            &[
                "isbn",
                "isbn13",
                "pages",
                "publisher",
                "author",
                "authors",
                "genre",
                "started",
                "finished",
                "rating",
            ],
        )
    },
    Known {
        loose_tag: true,
        ..known("Idea", "Ideas", "lightbulb", &["idea"], &[])
    },
    Known {
        loose_tag: true,
        same: &[("deadline", "due"), ("due_date", "due")],
        ..known(
            "Task",
            "Tasks",
            "tasks",
            &["task", "todo", "to-do"],
            &["assignee", "due", "priority", "effort"],
        )
    },
    known(
        "Recipe",
        "Recipes",
        "pot",
        &["recipe", "cooking"],
        &[
            "ingredients",
            "servings",
            "serves",
            "cook_time",
            "prep_time",
            "cooktime",
            "preptime",
            "cuisine",
            "course",
            "calories",
        ],
    ),
    known(
        "Movie",
        "Movies",
        "clapper",
        &["movie", "film"],
        &[
            "director",
            "imdb",
            "runtime",
            "watched",
            "cast",
            "actors",
            "release_year",
            "year",
        ],
    ),
    known(
        "Show",
        "Shows",
        "tv",
        &["tv show", "tv", "show", "tv series"],
        &["seasons", "episodes", "network", "imdb"],
    ),
    known(
        "Album",
        "Albums",
        "disc",
        &["album", "music", "record"],
        &["artist", "label", "tracks", "genre", "released"],
    ),
    known(
        "Game",
        "Games",
        "gamepad",
        &["game", "video game", "board game"],
        &["platform", "developer", "playtime", "players", "publisher"],
    ),
    known(
        "Podcast",
        "Podcasts",
        "microphone",
        &["podcast", "episode", "podcast episode"],
        &["host", "guest", "episode", "show"],
    ),
    Known {
        loose_tag: true,
        ..known(
            "Article",
            "Articles",
            "bookmark",
            &[
                "article",
                "clipping",
                "paper",
                "web clipping",
                "literature note",
            ],
            &[
                "url",
                "source",
                "source_url",
                "site",
                "doi",
                "journal",
                "published",
                "publication",
                "citekey",
            ],
        )
    },
    Known {
        container: true,
        ..known(
            "Course",
            "Courses",
            "cap",
            &["course", "class", "lecture"],
            &["instructor", "teacher", "semester", "credits", "university"],
        )
    },
    known(
        "Place",
        "Places",
        "place",
        &["place", "location", "restaurant", "city"],
        &[
            "address",
            "coordinates",
            "lat",
            "lng",
            "location",
            "country",
            "city",
        ],
    ),
    Known {
        container: true,
        ..known(
            "Trip",
            "Trips",
            "suitcase",
            &["trip", "travel", "journey"],
            &["destination", "departure", "return", "flight", "hotel"],
        )
    },
    Known {
        container: true,
        ..known(
            "Company",
            "Companies",
            "building",
            &[
                "company",
                "organization",
                "organisation",
                "client",
                "customer",
                "vendor",
            ],
            &["industry", "website", "employees", "ceo", "headquarters"],
        )
    },
    Known {
        container: true,
        ..known(
            "Event",
            "Events",
            "ticket",
            &["event", "conference"],
            &[
                "venue",
                "starts",
                "ends",
                "start_date",
                "end_date",
                "tickets",
            ],
        )
    },
    Known {
        loose_tag: true,
        ..known(
            "Quote",
            "Quotes",
            "quote",
            &["quote", "quotation"],
            &["quote", "said_by"],
        )
    },
    Known {
        loose_tag: true,
        ..known(
            "Decision",
            "Decisions",
            "signpost",
            &["decision", "adr"],
            &["decided", "decided_on", "alternatives", "consequences"],
        )
    },
];

/// Frontmatter keys whose link points at one kind of thing.
pub const ROLES: &[(&str, &str)] = &[
    ("author", "person"),
    ("authors", "person"),
    ("attendees", "person"),
    ("participants", "person"),
    ("people", "person"),
    ("person", "person"),
    ("lead", "person"),
    ("owner", "person"),
    ("assignee", "person"),
    ("contact", "person"),
    ("host", "person"),
    ("guest", "person"),
    ("director", "person"),
    ("project", "project"),
    ("projects", "project"),
    ("company", "company"),
    ("employer", "company"),
    ("client", "company"),
    ("book", "book"),
    ("course", "course"),
];

/// Values of `type:` that only say "a note".
pub const PLAIN: &[&str] = &[
    "note",
    "default",
    "page",
    "document",
    "misc",
    "other",
    "general",
    "moc",
    "index",
    "map",
    "hub",
    "dashboard",
    "home",
    "template",
    "attachment",
    "markdown",
];

/// Keys the app, Obsidian or a plugin keeps for itself; never a property of
/// a kind of thing, and no evidence for one.
pub const SYSTEM_KEYS: &[&str] = &[
    "type",
    "class",
    "fileclass",
    "file_class",
    "aliases",
    "alias",
    "cssclass",
    "cssclasses",
    "publish",
    "permalink",
    "position",
    "id",
    "uid",
    "uuid",
    "frostflake",
    "created",
    "updated",
    "modified",
    "created_at",
    "updated_at",
    "date_created",
    "date_modified",
    "ctime",
    "mtime",
    "kanban-plugin",
    "excalidraw-plugin",
    "original_type",
    "original_folder",
    "tags",
    "tag",
    "title",
];

/// Keys that say nothing about what a note is, though a type may declare them.
pub const COMMON_KEYS: &[&str] = &[
    "status",
    "date",
    "priority",
    "due",
    "up",
    "parent",
    "related",
    "source",
    "category",
    "categories",
    "topic",
    "topics",
    "area",
    "summary",
    "description",
    "notes",
    "url",
    "rating",
    "description",
    "lang",
    "language",
];

pub fn lookup(key: &str) -> Option<&'static Known> {
    KNOWN.iter().find(|kind| kind.words.contains(&key))
}

pub fn by_name(name: &str) -> Option<&'static Known> {
    KNOWN
        .iter()
        .find(|kind| kind.name.eq_ignore_ascii_case(name))
}

/// Drops what people put before a folder or type name to sort it: numbers
/// (`10 - Books`, `01_Books`), emoji and punctuation.
pub fn without_prefix(name: &str) -> &str {
    let name = name.trim();
    let digits = name.len()
        - name
            .trim_start_matches(|c: char| c.is_ascii_digit() || c == '.')
            .len();
    let mut rest = &name[digits..];
    if digits > 0 && rest.starts_with(|c: char| c.is_alphabetic()) {
        rest = name; // `3D prints` is a name, not a numbered one.
    }
    let rest = rest.trim_start_matches(|c: char| !c.is_alphanumeric());
    let rest = rest.trim_end_matches(|c: char| !c.is_alphanumeric() && c != ')');
    if rest.is_empty() { name } else { rest }
}

/// The singular of an English plural, or the word itself.
pub fn singular(word: &str) -> String {
    let lower = word.to_lowercase();
    let keep = [
        "series", "species", "news", "sms", "gps", "os", "ios", "canvas", "bus", "atlas", "tennis",
    ];
    if lower == "people" {
        return if word.starts_with('P') {
            "Person"
        } else {
            "person"
        }
        .to_owned();
    }
    let last = lower.rsplit([' ', '-']).next().unwrap_or(&lower);
    if !lower.is_ascii()
        || keep.contains(&last)
        || last.len() < 4
        || ["ss", "us", "is"].iter().any(|end| last.ends_with(end))
    {
        return word.to_owned();
    }
    let cut = |count: usize| word[..word.len() - count].to_owned();
    if last == "movies" || last == "cookies" || last == "calories" {
        return cut(1);
    }
    if last.ends_with("ies") {
        return format!("{}y", cut(3));
    }
    if ["sses", "shes", "ches", "xes", "zes"]
        .iter()
        .any(|end| last.ends_with(end))
    {
        return cut(2);
    }
    if last.ends_with('s') {
        cut(1)
    } else {
        word.to_owned()
    }
}

/// The text a `type:` value, tag or folder stands for: no brackets, path,
/// alias, `#` or sorting prefix.
pub fn plain_name(value: &str) -> String {
    let value = value.trim().trim_matches(['"', '\'']);
    let value = value
        .strip_prefix("[[")
        .and_then(|inner| inner.strip_suffix("]]"))
        .map_or(value, |inner| inner.split('|').next().unwrap_or(inner));
    let value = value
        .split('#')
        .rfind(|part| !part.is_empty())
        .unwrap_or(value);
    let value = value.rsplit('/').next().unwrap_or(value);
    let value = value.strip_suffix(".md").unwrap_or(value);
    let spaced: String = value
        .chars()
        .map(|c| if c == '_' { ' ' } else { c })
        .nfc()
        .collect();
    without_prefix(&spaced).to_owned()
}

/// The key two names of one kind share: `[[02 Books]]`, `book` and `Books`
/// are all `book`; synonyms meet at the known kind (`film` is `movie`).
pub fn kind_key(value: &str) -> String {
    let name = plain_name(value).to_lowercase();
    if let Some(kind) = lookup(&name) {
        return kind.name.to_lowercase();
    }
    let one = singular(&name);
    lookup(&one).map_or(one, |kind| kind.name.to_lowercase())
}

/// A property name a type can declare, made from any key: `Due Date` is
/// `due_date`, `Hodnocení` is `hodnoceni`. `None` when nothing is left.
pub fn property_slug(key: &str) -> Option<String> {
    if pkm_objects::valid_property_key(key) {
        return Some(key.to_owned());
    }
    let mut slug = String::new();
    for c in key.trim().nfd().filter(|c| !is_combining_mark(*c)) {
        if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') {
            slug.push(c.to_ascii_lowercase());
        } else if c.is_alphanumeric() {
            return None; // Another script: leave the key alone.
        } else if !slug.is_empty() && !slug.ends_with('_') {
            slug.push('_');
        }
    }
    let slug = slug.trim_end_matches('_').to_owned();
    pkm_objects::valid_property_key(&slug).then_some(slug)
}

/// A YAML scalar without its quotes, when it has any.
pub fn unquoted(text: &str) -> &str {
    ['"', '\'']
        .iter()
        .find_map(|quote| text.strip_prefix(*quote)?.strip_suffix(*quote))
        .unwrap_or(text)
}

pub fn title_case(name: &str) -> String {
    let mut chars = name.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().chain(chars).collect()
    })
}

/// The kind of one frontmatter value; `None` for an empty one.
pub fn value_kind(value: &serde_json::Value) -> Option<PropertyKind> {
    use serde_json::Value;
    Some(match value {
        Value::Null | Value::Object(_) => return None,
        Value::Bool(_) => PropertyKind::Checkbox,
        Value::Number(_) => PropertyKind::Number,
        Value::Array(_) => PropertyKind::List,
        Value::String(text) if text.trim().is_empty() => return None,
        Value::String(text) => match pkm_core::conventions::infer_kind(&[text.trim()]) {
            _ if wikilink(text).is_some() => PropertyKind::Link,
            pkm_core::conventions::PropertyKind::Date => PropertyKind::Date,
            _ => PropertyKind::Text,
        },
    })
}

/// The target of a value that is one wikilink and nothing else.
pub fn wikilink(text: &str) -> Option<&str> {
    let inner = text.trim().strip_prefix("[[")?.strip_suffix("]]")?;
    let target = inner.split(['|', '#']).next()?.trim();
    (!inner.contains("[[") && !target.is_empty()).then_some(target)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_meet_at_one_key() {
        for name in [
            "Books",
            "book",
            "[[Books]]",
            "10 - Books",
            "01_Books",
            "📚 Books",
            "#book",
            "[[Library/Books|b]]",
        ] {
            assert_eq!(kind_key(name), "book", "{name}");
        }
        assert_eq!(kind_key("Films"), "movie");
        assert_eq!(kind_key("People"), "person");
        assert_eq!(kind_key("Companies"), "company");
        assert_eq!(kind_key("Species"), "species");
        assert_eq!(kind_key("3D prints"), "3d print");
        assert_eq!(kind_key("Knihy"), "knihy");
    }

    #[test]
    fn property_names_become_usable_or_stay() {
        assert_eq!(property_slug("Due Date").as_deref(), Some("due_date"));
        assert_eq!(property_slug("Hodnocení").as_deref(), Some("hodnoceni"));
        assert_eq!(property_slug("rating").as_deref(), Some("rating"));
        assert_eq!(property_slug("評価"), None);
        assert_eq!(property_slug("2nd"), None);
    }
}
