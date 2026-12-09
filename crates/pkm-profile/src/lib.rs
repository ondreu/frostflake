//! Vault profiles: how a vault is organized, and how new notes are made.
//!
//! A profile is app configuration outside the vault (see `plan.md`, "Vault
//! profiles"). A preset sets the starting position of two sliders, folder
//! nesting and structure; the sliders decide the navigation the apps show
//! and the object types "new note" offers. Each object type has a target
//! folder, a file name, default metadata, and a template, all of which may
//! use variables such as `{{year}}` and `{{title}}`.
//!
//! Nothing here touches the vault. [`Profile::new_note`] returns the path
//! and the bytes of a note; the caller creates it through the shared core's
//! revision-checked write path, which refuses to replace an existing file.
//! Switching a profile changes navigation only and never moves files.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// The starting point the setup step offers.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    /// Steph Ango's flat vault: notes at the root, found through links,
    /// properties, and saved views.
    Kepano,
    /// A folder per kind of note.
    Folders,
    /// Projects, Areas, Resources, Archive.
    Para,
    /// Numbered areas and categories, such as `10-19 Work/11 Meetings`.
    JohnnyDecimal,
}

/// Highest value of each slider.
pub const MAX_LEVEL: u8 = 3;

/// A vault's profile. `nesting` runs from 0 (flat) to [`MAX_LEVEL`] (deep
/// folders, by type and date); `structure` from 0 (plain notes) to
/// [`MAX_LEVEL`] (templates whose metadata is required).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub preset: Preset,
    pub nesting: u8,
    pub structure: u8,
    /// Types the user changed or added, by name; they replace the generated
    /// type of the same name.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_types: Vec<ObjectType>,
}

impl Profile {
    /// Without a configured profile: one plain Note type at the vault's
    /// root. Desktop, MCP, and the web app all start from this.
    pub fn plain() -> Self {
        Self {
            preset: Preset::Kepano,
            nesting: 0,
            structure: 0,
            custom_types: Vec::new(),
        }
    }
}

/// A kind of note "new note" can create.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ObjectType {
    /// Shown in the menu and available as `{{type}}`.
    pub name: String,
    /// The folder, vault-relative with `/`, empty for the root.
    #[serde(default)]
    pub folder: String,
    /// The file name without `.md`.
    #[serde(default = "default_file_name")]
    pub file_name: String,
    /// Frontmatter properties in order; values may use variables.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub metadata: Vec<(String, Value)>,
    /// Properties that must have a value before the note counts as complete.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub required: Vec<String>,
    /// The body after the frontmatter, below a generated `# title` heading,
    /// unless the template opens with its own `# ` heading.
    #[serde(default)]
    pub template: String,
    /// Whether callers may set properties the type does not declare.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub additional_properties: bool,
}

fn default_file_name() -> String {
    "{{title}}".into()
}

/// A property value: text, or a list of texts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Value {
    Text(String),
    List(Vec<String>),
}

/// Which navigation the apps show for a profile.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct Navigation {
    /// The folder tree.
    pub explorer: bool,
    /// Saved views over metadata (filtered lists and tables).
    pub views: bool,
}

/// The local date and time the note is created at; the caller converts
/// from its clock and time zone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
pub struct LocalTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
}

/// A note to create.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct NewNote {
    pub path: String,
    pub source: String,
    /// The properties written, after variables and the caller's values.
    pub metadata: Vec<(String, Value)>,
    /// Required properties that are still empty. Agents' creates are
    /// refused while any is; the apps may create the note and ask for them.
    pub missing_required: Vec<String>,
}

/// What the caller adds to a type's defaults.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Additions {
    /// Property values, taken literally (no variables); they replace the
    /// type's default for the key, lists included.
    pub metadata: Vec<(String, Value)>,
    /// Text after the template.
    pub body: Option<String>,
}

/// Properties the note's identity depends on; callers cannot set them.
pub const RESERVED_KEYS: [&str; 2] = ["title", "type"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProfileError {
    UnknownType(String),
    /// A pattern names a variable that does not exist (`{{yaer}}`).
    UnknownVariable(String),
    /// A pattern has `{{` without a matching `}}`.
    Unclosed(String),
    /// The title has no letter or digit to name a file after.
    EmptyTitle,
    /// A folder pattern expands to a path outside the vault or with an
    /// invalid segment.
    InvalidFolder(String),
    /// A slider is above [`MAX_LEVEL`].
    InvalidLevel,
    /// The caller set properties the type does not declare.
    UnknownMetadata(Vec<String>),
    /// The caller set a reserved property or an unusable key.
    InvalidMetadata(String),
    /// A property value that is not text, a number, true or false, or a
    /// list of those.
    InvalidValue(String),
}

impl ProfileError {
    /// The stable error code MCP, the apps, and the web binding report.
    pub fn code(&self) -> &'static str {
        match self {
            Self::UnknownType(_) => "unknown_type",
            Self::UnknownMetadata(_) | Self::InvalidMetadata(_) | Self::InvalidValue(_) => {
                "invalid_metadata"
            }
            Self::EmptyTitle => "invalid_title",
            Self::InvalidFolder(_) => "unsafe_path",
            Self::UnknownVariable(_) | Self::Unclosed(_) | Self::InvalidLevel => "invalid_profile",
        }
    }
}

impl Additions {
    /// The caller's property values as JSON (text, numbers, booleans,
    /// null for empty, or lists of those) and an optional body.
    pub fn from_json(
        metadata: &serde_json::Map<String, serde_json::Value>,
        body: Option<&str>,
    ) -> Result<Self, ProfileError> {
        let scalar = |key: &str, value: &serde_json::Value| match value {
            serde_json::Value::String(text) => Ok(text.clone()),
            serde_json::Value::Number(number) => Ok(number.to_string()),
            serde_json::Value::Bool(flag) => Ok(flag.to_string()),
            serde_json::Value::Null => Ok(String::new()),
            _ => Err(ProfileError::InvalidValue(key.to_owned())),
        };
        let mut values = Vec::with_capacity(metadata.len());
        for (key, value) in metadata {
            let value = match value {
                serde_json::Value::Array(items) => Value::List(
                    items
                        .iter()
                        .map(|item| scalar(key, item))
                        .collect::<Result<_, _>>()?,
                ),
                value => Value::Text(scalar(key, value)?),
            };
            values.push((key.clone(), value));
        }
        Ok(Self {
            metadata: values,
            body: body.map(str::to_owned),
        })
    }
}

impl std::fmt::Display for ProfileError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::UnknownType(name) => write!(formatter, "no object type is called {name:?}"),
            Self::UnknownVariable(name) => write!(
                formatter,
                "unknown variable {{{{{name}}}}}; use one of {}",
                VARIABLES.join(", ")
            ),
            Self::Unclosed(pattern) => write!(formatter, "{pattern:?} has {{{{ without }}}}"),
            Self::EmptyTitle => {
                formatter.write_str("the title has no characters a file name can use")
            }
            Self::InvalidFolder(folder) => {
                write!(formatter, "{folder:?} is not a folder in the vault")
            }
            Self::InvalidLevel => write!(formatter, "slider values run from 0 to {MAX_LEVEL}"),
            Self::UnknownMetadata(keys) => {
                write!(formatter, "the type does not declare {}", keys.join(", "))
            }
            Self::InvalidMetadata(key) => write!(formatter, "{key:?} cannot be set"),
            Self::InvalidValue(key) => write!(
                formatter,
                "{key:?} must be text, a number, true or false, or a list of those"
            ),
        }
    }
}

impl std::error::Error for ProfileError {}

/// The variables patterns may use.
pub const VARIABLES: [&str; 8] = [
    "title", "type", "date", "year", "month", "day", "time", "datetime",
];

impl Preset {
    pub const ALL: [Preset; 4] = [
        Preset::Kepano,
        Preset::Folders,
        Preset::Para,
        Preset::JohnnyDecimal,
    ];

    /// The menu label.
    pub fn label(self) -> &'static str {
        match self {
            Self::Kepano => "Kepano (flat)",
            Self::Folders => "Folders",
            Self::Para => "PARA",
            Self::JohnnyDecimal => "Johnny Decimal",
        }
    }

    /// The profile this preset starts from: (nesting, structure).
    pub fn profile(self) -> Profile {
        let (nesting, structure) = match self {
            Self::Kepano => (0, 2),
            Self::Folders => (2, 0),
            Self::Para => (1, 2),
            Self::JohnnyDecimal => (3, 1),
        };
        Profile {
            preset: self,
            nesting,
            structure,
            custom_types: Vec::new(),
        }
    }
}

/// The built-in kinds of notes.
const KINDS: [&str; 4] = ["Note", "Person", "Project", "Meeting"];

impl Profile {
    pub fn check(&self) -> Result<(), ProfileError> {
        if self.nesting > MAX_LEVEL || self.structure > MAX_LEVEL {
            return Err(ProfileError::InvalidLevel);
        }
        for kind in &self.custom_types {
            for pattern in [&kind.folder, &kind.file_name, &kind.template]
                .into_iter()
                .chain(kind.metadata.iter().flat_map(|(_, value)| match value {
                    Value::Text(text) => vec![text],
                    Value::List(items) => items.iter().collect(),
                }))
            {
                check_pattern(pattern)?;
            }
        }
        Ok(())
    }

    /// Flat vaults browse through saved views; deep ones through folders;
    /// in between, both.
    pub fn navigation(&self) -> Navigation {
        Navigation {
            explorer: self.nesting >= 1,
            views: self.nesting <= 1 || self.structure >= 2,
        }
    }

    /// The object types "new note" offers, in menu order.
    pub fn object_types(&self) -> Vec<ObjectType> {
        let kinds: &[&str] = if self.structure == 0 {
            &KINDS[..1]
        } else {
            &KINDS
        };
        let mut types: Vec<ObjectType> = kinds.iter().map(|kind| self.generated(kind)).collect();
        for custom in &self.custom_types {
            match types.iter_mut().find(|kind| kind.name == custom.name) {
                Some(kind) => *kind = custom.clone(),
                None => types.push(custom.clone()),
            }
        }
        types
    }

    fn generated(&self, kind: &str) -> ObjectType {
        let dated = kind == "Meeting";
        let by_date = match self.nesting {
            0 | 1 => "",
            2 => "/{{year}}",
            _ => "/{{year}}/{{month}}",
        };
        let folder = match (self.nesting, self.preset) {
            (0, _) => String::new(),
            (_, Preset::Para) => match kind {
                "Project" => "Projects".into(),
                "Person" => "Areas/People".into(),
                "Meeting" => format!("Areas/Meetings{by_date}"),
                _ => "Resources".into(),
            },
            (_, Preset::JohnnyDecimal) => match kind {
                "Project" => "10-19 Work/11 Projects".into(),
                "Meeting" => format!("10-19 Work/12 Meetings{by_date}"),
                "Person" => "20-29 People/21 Contacts".into(),
                _ => "90-99 Notes/91 Inbox".into(),
            },
            (_, _) => {
                let folder = match kind {
                    "Person" => "People",
                    "Project" => "Projects",
                    "Meeting" => "Meetings",
                    _ => "Notes",
                };
                if dated {
                    format!("{folder}{by_date}")
                } else {
                    folder.into()
                }
            }
        };
        let file_name = if dated {
            "{{date}} {{title}}"
        } else {
            "{{title}}"
        }
        .to_owned();
        let text = |value: &str| Value::Text(value.to_owned());
        let mut metadata = Vec::new();
        let mut required = Vec::new();
        let mut template = String::new();
        if self.structure >= 1 {
            metadata.push(("type".into(), text("{{type}}")));
            metadata.push(("created".into(), text("{{date}}")));
        }
        if self.structure >= 2 {
            match kind {
                "Person" => {
                    metadata.push(("aliases".into(), Value::List(Vec::new())));
                    metadata.push(("organization".into(), text("")));
                    template = "## Notes\n\n".into();
                }
                "Project" => {
                    metadata.push(("status".into(), text("active")));
                    metadata.push(("due".into(), text("")));
                    template = "## Goal\n\n## Tasks\n\n- [ ] \n".into();
                    required.push("status".into());
                }
                "Meeting" => {
                    metadata.push(("date".into(), text("{{date}}")));
                    metadata.push(("attendees".into(), Value::List(Vec::new())));
                    template = "## Agenda\n\n## Notes\n\n## Actions\n\n- [ ] \n".into();
                    required.push("date".into());
                }
                _ => {}
            }
        }
        if self.structure >= 3 && kind == "Meeting" {
            required.push("attendees".into());
        }
        if self.structure >= 3 && kind == "Project" {
            required.push("due".into());
        }
        ObjectType {
            name: kind.into(),
            folder,
            file_name,
            metadata,
            required,
            template,
            additional_properties: false,
        }
    }

    /// The path and text of a new note of `type_name` called `title`.
    pub fn new_note(
        &self,
        type_name: &str,
        title: &str,
        now: LocalTime,
    ) -> Result<NewNote, ProfileError> {
        self.new_note_with(type_name, title, now, &Additions::default())
    }

    /// Like [`Profile::new_note`], with the caller's property values and
    /// body. Only declared properties may be set, unless the type allows
    /// additional ones; `title` and `type` never.
    pub fn new_note_with(
        &self,
        type_name: &str,
        title: &str,
        now: LocalTime,
        additions: &Additions,
    ) -> Result<NewNote, ProfileError> {
        self.check()?;
        let kind = self
            .object_types()
            .into_iter()
            .find(|kind| kind.name == type_name)
            .ok_or_else(|| ProfileError::UnknownType(type_name.into()))?;
        // One line: a title never breaks the heading or the frontmatter.
        let title = &title.split_whitespace().collect::<Vec<_>>().join(" ");
        if !file_name_part(title).chars().any(char::is_alphanumeric) {
            return Err(ProfileError::EmptyTitle);
        }
        let variables = Variables {
            title,
            kind: &kind.name,
            now,
        };
        let folder = expand(&kind.folder, &variables, file_name_part)?;
        let folder = folder.trim_matches('/');
        if !folder.is_empty()
            && folder
                .split('/')
                .any(|segment| segment.is_empty() || segment == "." || segment == "..")
        {
            return Err(ProfileError::InvalidFolder(folder.into()));
        }

        let name = file_name_part(&expand(&kind.file_name, &variables, |value| {
            file_name_part(value)
        })?);
        if name.is_empty() {
            return Err(ProfileError::EmptyTitle);
        }
        let path = if folder.is_empty() {
            format!("{name}.md")
        } else {
            format!("{folder}/{name}.md")
        };
        // The type's defaults with variables expanded, then the caller's
        // literal values in their place or, when allowed, after them.
        let mut metadata: Vec<(String, Value)> = Vec::with_capacity(kind.metadata.len());
        for (key, value) in &kind.metadata {
            let value = match value {
                Value::Text(pattern) => Value::Text(expand(pattern, &variables, str::to_owned)?),
                Value::List(items) => Value::List(
                    items
                        .iter()
                        .map(|item| expand(item, &variables, str::to_owned))
                        .collect::<Result<_, _>>()?,
                ),
            };
            metadata.push((key.clone(), value));
        }
        let mut unknown = Vec::new();
        for (key, value) in &additions.metadata {
            if RESERVED_KEYS.contains(&key.as_str())
                || key.trim().is_empty()
                || key.chars().any(char::is_control)
                || additions
                    .metadata
                    .iter()
                    .filter(|(other, _)| other == key)
                    .count()
                    > 1
            {
                return Err(ProfileError::InvalidMetadata(key.clone()));
            }
            match metadata.iter_mut().find(|(declared, _)| declared == key) {
                Some((_, slot)) => *slot = value.clone(),
                None if kind.additional_properties => metadata.push((key.clone(), value.clone())),
                None => unknown.push(key.clone()),
            }
        }
        if !unknown.is_empty() {
            return Err(ProfileError::UnknownMetadata(unknown));
        }
        let missing_required = kind
            .required
            .iter()
            .filter(|key| {
                metadata
                    .iter()
                    .find(|(declared, _)| declared == *key)
                    .is_none_or(|(_, value)| match value {
                        Value::Text(text) => text.trim().is_empty(),
                        Value::List(items) => items.iter().all(|item| item.trim().is_empty()),
                    })
            })
            .cloned()
            .collect();
        let mut source = if metadata.is_empty() {
            String::new()
        } else {
            frontmatter_block(&metadata)
        };
        let template = expand(&kind.template, &variables, str::to_owned)?;
        // A template that opens with its own title heading replaces the
        // generated one, so the title never appears twice.
        if template.starts_with("# ") {
            source.push_str(&template);
        } else {
            source.push_str("# ");
            source.push_str(title);
            source.push('\n');
            if !template.is_empty() {
                source.push('\n');
                source.push_str(&template);
            }
        }
        if let Some(body) = additions.body.as_deref().filter(|body| !body.is_empty()) {
            if !source.ends_with("\n\n") {
                source.push('\n');
            }
            source.push_str(body);
            if !body.ends_with('\n') {
                source.push('\n');
            }
        }
        Ok(NewNote {
            path,
            source,
            metadata,
            missing_required,
        })
    }

    /// The required properties `frontmatter` (key to value, as read from a
    /// note of `type_name`) leaves empty.
    pub fn missing(&self, type_name: &str, frontmatter: &BTreeMap<String, String>) -> Vec<String> {
        self.object_types()
            .into_iter()
            .find(|kind| kind.name == type_name)
            .map(|kind| {
                kind.required
                    .into_iter()
                    .filter(|key| {
                        frontmatter
                            .get(key)
                            .is_none_or(|value| value.trim().is_empty() || value.trim() == "[]")
                    })
                    .collect()
            })
            .unwrap_or_default()
    }
}

/// The YAML frontmatter block for `metadata`, the two `---` lines
/// included, as a new note writes it. A value is plain when YAML reads it
/// back unchanged and double-quoted otherwise, so titles and other text
/// with colons or quotes cannot break the block.
pub fn frontmatter_block(metadata: &[(String, Value)]) -> String {
    let mut block = String::from("---\n");
    for (key, value) in metadata {
        block.push_str(&yaml_key(key));
        block.push(':');
        match value {
            Value::Text(text) => {
                if !text.is_empty() {
                    block.push(' ');
                    block.push_str(&yaml_scalar(text));
                }
            }
            Value::List(items) if items.is_empty() => block.push_str(" []"),
            Value::List(items) => {
                for item in items {
                    block.push_str("\n  - ");
                    block.push_str(&yaml_scalar(item));
                }
            }
        }
        block.push('\n');
    }
    block.push_str("---\n");
    block
}

struct Variables<'a> {
    title: &'a str,
    kind: &'a str,
    now: LocalTime,
}

impl Variables<'_> {
    fn get(&self, name: &str) -> Option<String> {
        let LocalTime {
            year,
            month,
            day,
            hour,
            minute,
        } = self.now;
        Some(match name {
            "title" => self.title.to_owned(),
            "type" => self.kind.to_owned(),
            "date" => format!("{year:04}-{month:02}-{day:02}"),
            "year" => format!("{year:04}"),
            "month" => format!("{month:02}"),
            "day" => format!("{day:02}"),
            "time" => format!("{hour:02}.{minute:02}"),
            "datetime" => format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}"),
            _ => return None,
        })
    }
}

fn check_pattern(pattern: &str) -> Result<(), ProfileError> {
    let now = LocalTime {
        year: 2000,
        month: 1,
        day: 1,
        hour: 0,
        minute: 0,
    };
    let variables = Variables {
        title: "t",
        kind: "t",
        now,
    };
    expand(pattern, &variables, str::to_owned).map(|_| ())
}

/// Replaces `{{name}}` (spaces inside allowed) with `escape(value)`.
fn expand(
    pattern: &str,
    variables: &Variables,
    escape: impl Fn(&str) -> String,
) -> Result<String, ProfileError> {
    let mut output = String::with_capacity(pattern.len());
    let mut rest = pattern;
    while let Some(start) = rest.find("{{") {
        output.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let end = after
            .find("}}")
            .ok_or_else(|| ProfileError::Unclosed(pattern.into()))?;
        let name = after[..end].trim();
        let value = variables
            .get(name)
            .ok_or_else(|| ProfileError::UnknownVariable(name.into()))?;
        output.push_str(&escape(&value));
        rest = &after[end + 2..];
    }
    output.push_str(rest);
    Ok(output)
}

/// `text` made safe as one path segment on Linux, Windows, Android, and in
/// browser storage: no separators or characters Windows refuses, no control
/// characters, no leading dot (hidden files), no trailing dots or spaces,
/// not a reserved device name, and at most 120 bytes.
pub fn file_name_part(text: &str) -> String {
    let mut name: String = text
        .chars()
        .map(|character| match character {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            '#' | '^' | '[' | ']' => ' ',
            character if character.is_control() => ' ',
            character => character,
        })
        .collect();
    name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = name
        .trim_start_matches(['.', ' '])
        .trim_end_matches(['.', ' ']);
    let mut name = trimmed.to_owned();
    if name.len() > 120 {
        let mut end = 120;
        while !name.is_char_boundary(end) {
            end -= 1;
        }
        name.truncate(end);
        name = name.trim_end_matches(['.', ' ']).to_owned();
    }
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit());
    if reserved {
        name.insert(0, '_');
    }
    name
}

fn yaml_key(key: &str) -> String {
    if !key.is_empty()
        && key
            .chars()
            .all(|character| character.is_alphanumeric() || matches!(character, '_' | '-'))
    {
        key.to_owned()
    } else {
        serde_json::to_string(key).expect("a string serializes")
    }
}

/// Plain when YAML reads it back as the same text (or as the date it
/// spells, which Obsidian shows as a date), double-quoted otherwise.
fn yaml_scalar(value: &str) -> String {
    let lower = value.to_ascii_lowercase();
    let keyword = matches!(
        lower.as_str(),
        "true" | "false" | "yes" | "no" | "on" | "off" | "null" | "~" | "y" | "n"
    );
    let number = value.parse::<f64>().is_ok() && !is_date(value);
    let plain = !keyword
        && !number
        && value
            .chars()
            .next()
            .is_some_and(|first| first.is_alphanumeric())
        && !value.ends_with(' ')
        && !value.contains(": ")
        && !value.contains(" #")
        && value
            .chars()
            .all(|character| character.is_alphanumeric() || " _-./:,()'".contains(character));
    if plain {
        value.to_owned()
    } else {
        serde_json::to_string(value).expect("a string serializes")
    }
}

fn is_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(index, byte)| index == 4 || index == 7 || byte.is_ascii_digit())
}
