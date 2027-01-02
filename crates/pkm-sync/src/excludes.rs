//! The one rule that decides which vault paths sync, shared by server sync,
//! the mesh, and the web app. Every device reads the same
//! `.frostflake/sync.json` from the vault, so a path that syncs on one device
//! syncs on all of them.
//!
//! Patterns are vault-relative and case and Unicode folded like other paths
//! ([`pkm_core::paths::path_key`]). A pattern without a slash matches any
//! path component; a pattern with a slash is anchored at the vault root; a
//! trailing slash means that folder and everything below it. `*` matches any
//! run of characters and `?` one character. An include always wins over an
//! exclude, so a user can bring back a default exclusion.
//!
//! Two more kinds of pattern look into a note: `#medical` is a tag (with those
//! below it), `status: private` a property with that value, and `private:` a
//! property that is filled in. A canvas, drawing or table goes by the
//! properties kept beside it.
//!
//! [`DEVICE_PATH`] is the one rule that is this device's own: what is not
//! wanted here. Such files leave this device and stay on all the others.

use std::borrow::Cow;

use pkm_core::paths::path_key;
use serde::Deserialize;

/// Vault settings for sync, synced like any other file. It is never
/// excluded, so devices always agree on the rule.
pub const SETTINGS_PATH: &str = ".frostflake/sync.json";

/// What is not wanted on this device. It never leaves it.
pub const DEVICE_PATH: &str = ".frostflake/this-device.json";

/// Largest config file the vault reads into memory; larger files use defaults.
pub const MAX_SETTINGS_BYTES: u64 = 1 << 20;

/// Default exclusions (proposed December 10, pending the user's confirmation).
/// Obsidian settings, Obsidian plugins, and the trash sync unless a toggle
/// or a user pattern says otherwise.
pub const DEFAULT_EXCLUDES: &[&str] = &[
    ".git/",
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini",
    ".obsidian/workspace.json",
    ".obsidian/workspace-mobile.json",
    ".obsidian/workspaces.json",
    ".pkm-staging-*",
    "*.tmp",
    "~$*",
];

/// The per-vault settings written by Settings → Sync.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct SyncSettings {
    pub sync_obsidian: bool,
    pub sync_obsidian_plugins: bool,
    pub sync_trash: bool,
    pub exclude: Vec<String>,
    pub include: Vec<String>,
}

impl Default for SyncSettings {
    fn default() -> Self {
        Self {
            sync_obsidian: true,
            sync_obsidian_plugins: true,
            sync_trash: true,
            exclude: Vec::new(),
            include: Vec::new(),
        }
    }
}

impl SyncSettings {
    /// Reads the settings from the vault file. A missing, unreadable, or
    /// invalid file means the defaults; it never stops a sync round.
    pub fn parse(bytes: Option<&[u8]>) -> Self {
        let Some(bytes) = bytes else {
            return Self::default();
        };
        serde_json::from_slice(bytes).unwrap_or_default()
    }
}

/// The settings of [`DEVICE_PATH`].
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct DeviceSettings {
    /// Patterns, as in [`SyncSettings::exclude`], of what stays off this device.
    pub hide: Vec<String>,
    /// The sync between devices took files out of this folder. Set before the
    /// first one goes; the sync through a server brings them back first.
    pub away: bool,
}

impl DeviceSettings {
    /// [`Self::away`]. A file that cannot be read says nothing about it, which
    /// must not pass for a no.
    pub fn took_away(bytes: Option<&[u8]>) -> Result<bool, String> {
        bytes.map_or(Ok(false), |bytes| {
            serde_json::from_slice::<Self>(bytes)
                .map(|device| device.away)
                .map_err(|_| format!("{DEVICE_PATH} is damaged; correct it, but do not delete it: it says that files are kept off this device"))
        })
    }

    /// The same file with files taken out (`true`), or all back and nothing
    /// hidden any more; what this app does not know in it stays.
    pub fn marked(bytes: Option<&[u8]>, away: bool) -> Option<String> {
        let mut kept: serde_json::Value = match bytes {
            Some(bytes) => serde_json::from_slice(bytes).ok()?,
            None => serde_json::json!({}),
        };
        let fields = kept.as_object_mut()?;
        fields.insert("away".into(), away.into());
        if !away {
            fields.insert("hide".into(), serde_json::json!([]));
        }
        Some(format!("{kept:#}\n"))
    }

    /// A missing or damaged file hides nothing: what is hidden by mistake
    /// would be gone from the folder, what is shown by mistake is only there.
    pub fn parse(bytes: Option<&[u8]>) -> Self {
        bytes
            .and_then(|bytes| serde_json::from_slice(bytes).ok())
            .unwrap_or_default()
    }
}

/// The compiled rule for one vault.
#[derive(Clone, Debug)]
pub struct SyncRules {
    settings: SyncSettings,
    hide: Vec<String>,
}

impl Default for SyncRules {
    fn default() -> Self {
        Self::new(SyncSettings::default())
    }
}

impl SyncRules {
    pub fn new(settings: SyncSettings) -> Self {
        Self {
            settings,
            hide: Vec::new(),
        }
    }

    /// The same rule with what is not wanted on this device.
    #[must_use]
    pub fn on_device(mut self, device: DeviceSettings) -> Self {
        self.hide = device.hide;
        self
    }

    /// The settings this rule came from, for hosts that show them.
    pub fn settings(&self) -> &SyncSettings {
        &self.settings
    }

    /// Whether `path` is kept on its device instead of syncing.
    pub fn excluded(&self, path: &str) -> bool {
        if path.is_empty() || path_key(path) == path_key(SETTINGS_PATH) {
            return false;
        }
        if path_key(path) == path_key(DEVICE_PATH) {
            return true;
        }
        // The properties kept beside a canvas, drawing or table sync exactly
        // when the file does: one without the other is of no use there.
        let owner = pkm_core::companion::companion_owner(path);
        let path = owner.as_deref().unwrap_or(path);
        if self.settings.include.iter().any(|p| glob(p, path)) {
            return false;
        }
        if default_excluded(path) {
            return true;
        }
        let key = path_key(path);
        let plugins = ".obsidian/plugins";
        let obsidian_folder = key == ".obsidian" || key.starts_with(".obsidian/");
        if !self.settings.sync_obsidian && obsidian_folder {
            let keep_plugins = self.settings.sync_obsidian_plugins
                && (key == ".obsidian"
                    || key == plugins
                    || key.starts_with(&format!("{plugins}/")));
            if !keep_plugins {
                return true;
            }
        }
        if !self.settings.sync_obsidian_plugins && under(&key, plugins) {
            return true;
        }
        if !self.settings.sync_trash && under(&key, ".trash") {
            return true;
        }
        self.settings.exclude.iter().any(|p| glob(p, path))
    }

    /// Whether a folder holds nothing that syncs. One that is excluded may
    /// still hold a file an include brings back.
    pub fn excluded_folder(&self, path: &str) -> bool {
        self.excluded(path) && (self.settings.include.is_empty() || default_excluded(path))
    }

    /// Whether any pattern about syncing looks into a note.
    pub fn looks_inside(&self) -> bool {
        let SyncSettings {
            include, exclude, ..
        } = &self.settings;
        include.iter().chain(exclude).any(|p| inside(p).is_some())
    }

    /// Whether `path` is kept on its device, given the text that decides for
    /// it: see [`decided_by`].
    pub fn excluded_with(&self, path: &str, text: Option<&str>) -> bool {
        let by_path = self.excluded(path);
        let Some(text) = text.filter(|_| self.looks_inside()) else {
            return by_path;
        };
        let owner = pkm_core::companion::companion_owner(path);
        let owner = owner.as_deref().unwrap_or(path);
        // Nothing in a note brings back what never syncs.
        let key = path_key(path);
        if key == path_key(SETTINGS_PATH) || key == path_key(DEVICE_PATH) || default_excluded(owner)
        {
            return by_path;
        }
        let says = |patterns: &[String]| {
            let mut patterns = patterns.iter().filter_map(|p| inside(p));
            patterns.any(|p| p.matches(text))
        };
        if by_path {
            return !says(&self.settings.include);
        }
        let included = self.settings.include.iter().any(|p| glob(p, owner));
        !included && says(&self.settings.exclude) && !says(&self.settings.include)
    }

    /// Whether anything is kept off this device.
    pub fn hides_any(&self) -> bool {
        !self.hide.is_empty()
    }

    /// Whether `path` is not wanted on this device, given the text that
    /// decides for it. The app's own files always are.
    pub fn hidden(&self, path: &str, text: Option<&str>) -> bool {
        let owner = pkm_core::companion::companion_owner(path);
        let path = owner.as_deref().unwrap_or(path);
        let config = path_key(pkm_core::paths::CONFIG_FOLDER);
        if path.is_empty() || under(&path_key(path), &config) {
            return false;
        }
        self.hide.iter().any(|pattern| match inside(pattern) {
            Some(pattern) => text.is_some_and(|text| pattern.matches(text)),
            None => glob(pattern, path),
        })
    }

    /// Whether a folder is not wanted here as a whole.
    pub fn hides_folder(&self, path: &str) -> bool {
        self.hide.iter().any(|pattern| glob(pattern, path))
    }
}

/// The file whose text decides for `path`, where a pattern looks inside: the
/// note itself, or the properties beside a canvas, drawing or table.
pub fn decided_by(path: &str) -> Option<String> {
    let note = path
        .rsplit_once('.')
        .is_some_and(|(_, ending)| ending.eq_ignore_ascii_case("md"));
    if note {
        Some(path.to_owned())
    } else {
        pkm_core::companion::companion_path(path)
    }
}

/// A note's text for the patterns that look inside. Windows also writes UTF-16.
pub fn text_from(bytes: &[u8]) -> Cow<'_, str> {
    let wide = |read: fn([u8; 2]) -> u16| {
        let pairs = bytes[2..].as_chunks().0;
        let units: Vec<u16> = pairs.iter().map(|pair| read(*pair)).collect();
        Cow::Owned(String::from_utf16_lossy(&units))
    };
    match bytes {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        _ => String::from_utf8_lossy(bytes),
    }
}

fn default_excluded(path: &str) -> bool {
    DEFAULT_EXCLUDES.iter().any(|p| glob(p, path))
}

/// A pattern that looks into a note.
enum Inside<'a> {
    Tag(&'a str),
    Property(&'a str, &'a str),
}

/// `None` for a pattern that is about a path.
fn inside(pattern: &str) -> Option<Inside<'_>> {
    let pattern = pattern.trim();
    if let Some(tag) = pattern.strip_prefix('#') {
        let whole = !tag.is_empty() && !tag.ends_with('/') && tag.chars().all(in_tag);
        return whole.then_some(Inside::Tag(tag));
    }
    let (key, value) = pattern.split_once(':')?;
    let key = key.trim();
    (!key.is_empty() && !key.contains(['/', '*', '?', '\\']))
        .then(|| Inside::Property(key, value.trim()))
}

fn in_tag(letter: char) -> bool {
    letter.is_alphanumeric() || matches!(letter, '_' | '-' | '/') || !letter.is_ascii()
}

impl Inside<'_> {
    fn matches(&self, text: &str) -> bool {
        let (front, body) = parts(text);
        match self {
            Self::Tag(tag) => {
                let tag = path_key(tag);
                let is = |found: &str| {
                    let found = path_key(found.trim().trim_start_matches('#'));
                    under(&found, &tag)
                };
                ["tags", "tag"].iter().any(|key| {
                    let values = values(front, key);
                    values.iter().any(|value| {
                        let mut words = value.split([',', ' ']);
                        words.any(is)
                    })
                }) || tags_in(body).any(is)
            }
            Self::Property(key, wanted) => {
                let plain = |value: &str| {
                    let value = value.trim();
                    let link = value.strip_prefix("[[").and_then(|v| v.strip_suffix("]]"));
                    path_key(link.unwrap_or(value).trim())
                };
                let wanted = plain(wanted);
                let found = values(front, key);
                found
                    .iter()
                    .any(|value| !value.is_empty() && (wanted.is_empty() || plain(value) == wanted))
            }
        }
    }
}

/// The lines of the properties, and the text below them.
fn parts(text: &str) -> (&str, &str) {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let Some(rest) = text
        .strip_prefix("---\n")
        .or_else(|| text.strip_prefix("---\r\n"))
    else {
        return ("", text);
    };
    let mut at = 0;
    for line in rest.split_inclusive('\n') {
        if matches!(line.trim_end(), "---" | "...") {
            return (&rest[..at], &rest[at + line.len()..]);
        }
        at += line.len();
    }
    ("", text)
}

/// Whether a list has its last bracket; those of a link in it do not count.
fn closes(list: &str) -> bool {
    list.matches(']').count() > list.matches('[').count()
}

fn unquoted(value: &str) -> String {
    let value = value.trim();
    for quote in ['"', '\''] {
        if let Some(inner) = value
            .strip_prefix(quote)
            .and_then(|v| v.strip_suffix(quote))
        {
            return inner.trim().to_owned();
        }
    }
    // A comment ends a plain value.
    value
        .split_once(" #")
        .map_or(value, |(value, _)| value)
        .trim()
        .to_owned()
}

/// What a property holds: one value, or those of a list in either way of
/// writing one. It reads what the app and other editors write, not all of YAML.
fn values(front: &str, key: &str) -> Vec<String> {
    let key = path_key(key);
    let mut found = Vec::new();
    let mut lines = front.lines().peekable();
    while let Some(line) = lines.next() {
        if line.starts_with([' ', '\t', '-', '#']) {
            continue;
        }
        let Some((name, value)) = line.split_once(':') else {
            continue;
        };
        if path_key(&unquoted(name)) != key {
            continue;
        }
        let value = value.trim();
        if let Some(list) = value.strip_prefix('[').filter(|_| !value.starts_with("[[")) {
            // It may go on over the next lines, up to its bracket.
            let mut list = list.to_owned();
            while !closes(&list)
                && let Some(more) = lines.next()
            {
                list.push('\n');
                list.push_str(more);
            }
            let list = list.rsplit_once(']').map_or(&*list, |(list, _)| list);
            let items = list.lines().flat_map(|line| line.split(','));
            found.extend(items.map(unquoted));
        } else if value.is_empty() || value.starts_with('#') {
            while let Some(item) = lines.peek().map(|line| line.trim_start()) {
                if item.is_empty() || item.starts_with('#') {
                    lines.next();
                    continue;
                }
                let Some(item) = item.strip_prefix('-') else {
                    break;
                };
                found.push(unquoted(item));
                lines.next();
            }
        } else {
            found.push(unquoted(value));
        }
    }
    found.retain(|value| !value.is_empty() && value != "null" && value != "~");
    found
}

/// The tags written in the text. Code holds none; where it is not clear
/// whether something is a tag it counts as one, which keeps a note back
/// rather than letting it go.
fn tags_in(body: &str) -> impl Iterator<Item = &str> {
    let mut fence: Option<&str> = None;
    body.lines()
        .filter(move |line| {
            let start = line.trim_start();
            // Code within a line may begin one, and is no fence.
            let mark = ["```", "~~~"]
                .into_iter()
                .find(|m| start.starts_with(m) && !start.trim_start_matches('`').contains('`'));
            match (fence, mark) {
                (None, Some(mark)) => {
                    fence = Some(mark);
                    false
                }
                (Some(open), Some(mark)) if open == mark => {
                    fence = None;
                    false
                }
                (Some(_), _) => false,
                (None, None) => true,
            }
        })
        .flat_map(|line| {
            let mut before = ' ';
            let mut code = false;
            line.char_indices().filter_map(move |(at, letter)| {
                let last = std::mem::replace(&mut before, letter);
                if letter == '`' {
                    code = !code;
                }
                let starts = letter == '#'
                    && !(code && line[at..].contains('`'))
                    && !(last.is_alphanumeric() || matches!(last, '#' | '/' | '&' | '_' | '-'));
                if !starts {
                    return None;
                }
                let rest = &line[at + 1..];
                let end = rest.find(|c| !in_tag(c)).unwrap_or(rest.len());
                let tag = rest[..end].trim_end_matches('/');
                // A number alone is none, as `#1`.
                tag.contains(|c: char| !c.is_ascii_digit()).then_some(tag)
            })
        })
}

fn under(path: &str, folder: &str) -> bool {
    path == folder || path.starts_with(&format!("{folder}/"))
}

/// Whether a vault-relative path may be synced: one identity for every
/// platform, and not excluded by rule.
pub fn syncable(path: &str, rules: &SyncRules) -> bool {
    !path.is_empty()
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
        && !rules.excluded(path)
}

/// One simple glob against a folded vault-relative path.
fn glob(pattern: &str, path: &str) -> bool {
    if inside(pattern).is_some() {
        return false;
    }
    let (pattern, anchored) = match path_key(pattern).strip_suffix('/') {
        Some(folder) => (folder.to_owned(), true),
        None => (path_key(pattern), pattern.contains('/')),
    };
    let path = path_key(path);
    if anchored {
        // A folder pattern covers the folder itself and its descendants.
        if path == pattern || path.starts_with(&format!("{pattern}/")) {
            return true;
        }
    } else if path.split('/').any(|part| wild(&pattern, part)) {
        return true;
    }
    // An anchored file pattern still matches its exact path.
    anchored && wild(&pattern, &path)
}

/// `*` matches any run of characters, `?` exactly one.
fn wild(pattern: &str, text: &str) -> bool {
    // Iterative two-pointer match with backtracking to the last `*`: the
    // pattern comes from the vault's synced `.frostflake/sync.json`, so a
    // crafted many-star pattern must not blow the stack or run in
    // exponential time.
    let pattern: Vec<char> = pattern.chars().collect();
    let text: Vec<char> = text.chars().collect();
    let (mut p, mut t) = (0usize, 0usize);
    let mut star: Option<usize> = None;
    let mut star_text = 0usize;
    while t < text.len() {
        if p < pattern.len() && (pattern[p] == '?' || pattern[p] == text[t]) {
            p += 1;
            t += 1;
        } else if p < pattern.len() && pattern[p] == '*' {
            star = Some(p);
            star_text = t;
            p += 1;
        } else if let Some(s) = star {
            p = s + 1;
            star_text += 1;
            t = star_text;
        } else {
            return false;
        }
    }
    while p < pattern.len() && pattern[p] == '*' {
        p += 1;
    }
    p == pattern.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_properties_beside_a_file_sync_exactly_when_the_file_does() {
        let settings = SyncSettings {
            exclude: vec!["*.canvas".into(), ".*".into(), "Private/*.csv".into()],
            ..SyncSettings::default()
        };
        let rules = SyncRules::new(settings);
        for (path, companion) in [
            ("A/Map.canvas", "A/.Map.canvas.properties.md"),
            ("A/Data.csv", "A/.Data.csv.properties.md"),
            ("Private/Data.csv", "Private/.Data.csv.properties.md"),
            (".trash/Data.csv", ".trash/.Data.csv.properties.md"),
        ] {
            assert_eq!(
                syncable(path, &rules),
                syncable(companion, &rules),
                "{path}"
            );
        }
        assert!(syncable("A/.Data.csv.properties.md", &rules));
        assert!(!syncable("A/.Map.canvas.properties.md", &rules));
    }

    #[test]
    fn a_pattern_can_look_into_a_note() {
        let note = "---\ntags: [home, Medical/teeth]\nstatus: \"Private\"\nowner: '[[Ada]]'\npeople:\n  - \"[[Eva]]\"\n  - Jan # not him\ndone: true\nempty:\nzero: 0\n---\n# Title\nAbout #zahrada/růže and #2027, `#code`, a#b, [x](y#z).\n```\n#fenced\n```\n(#after)\n";
        let yes = [
            "#medical",
            "#MEDICAL/teeth",
            "#home",
            "#Zahrada",
            "#zahrada/růže",
            "#after",
            "status: private",
            "Status:Private",
            "status:",
            "owner: Ada",
            "owner: [[ada]]",
            "people: eva",
            "people: Jan",
            "done: true",
            "zero: 0",
        ];
        let no = [
            "#med",
            "#teeth",
            "#2027",
            "#code",
            "#b",
            "#z",
            "#fenced",
            "#Title",
            "status: priv",
            "empty:",
            "missing:",
            "not him:",
            "people: E",
        ];
        for (patterns, matches) in [(&yes[..], true), (&no[..], false)] {
            for pattern in patterns {
                let found = inside(pattern).is_some_and(|p| p.matches(note));
                assert_eq!(found, matches, "{pattern}");
            }
        }
        // However a list is written, and in the text beside code in its line.
        for (text, tag) in [
            ("---\ntags: [a,\n  private]\n---\n", "#private"),
            (
                "---\ntags: [ # mine\n  a,\n  private,\n]\nb: c\n---\n",
                "#private",
            ),
            (
                "---\ntags: # mine\n\n  # more\n  - private\n---\n",
                "#private",
            ),
            (
                "---\nlinks: [\"[[A]]\", \"[[B]]\"]\nx: y\n---\n",
                "links: B",
            ),
            ("```x``` #private\n", "#private"),
            ("```\ncode\n```\n#private\n", "#private"),
        ] {
            assert!(inside(tag).unwrap().matches(text), "{text}");
        }
        let wide: Vec<u8> = [0xff, 0xfe]
            .into_iter()
            .chain("a #private".encode_utf16().flat_map(u16::to_le_bytes))
            .collect();
        assert!(inside("#private").unwrap().matches(&text_from(&wide)));
        for path in ["#notes.md", "#", "#a/", "Plans/a: b.md", "*.md", "Private/"] {
            assert!(inside(path).is_none(), "{path} is a path");
        }
        // Lines of Windows, no properties at all, properties that never end.
        assert!(inside("#x").unwrap().matches("---\r\ntags: x\r\n---\r\n"));
        assert!(
            inside("#x")
                .unwrap()
                .matches("\u{feff}---\ntag: a, x\n---\n")
        );
        assert!(!inside("a: b").unwrap().matches("a: b\n"));
        assert!(!inside("a: b").unwrap().matches("---\na: b\n"));
    }

    #[test]
    fn tags_and_properties_decide_with_the_paths() {
        let rules = |exclude: &[&str], include: &[&str]| {
            let all = |list: &[&str]| list.iter().map(|&p| p.to_owned()).collect();
            SyncRules::new(SyncSettings {
                exclude: all(exclude),
                include: all(include),
                ..SyncSettings::default()
            })
        };
        let private = Some("---\ntags: private\n---\n");
        let shared = Some("---\nshare: true\n---\n");
        let by_tag = rules(&["#private"], &[]);
        assert!(by_tag.looks_inside());
        assert!(by_tag.excluded_with("A.md", private));
        assert!(!by_tag.excluded_with("A.md", shared));
        assert!(!by_tag.excluded_with("A.png", None));
        // A canvas goes by the properties beside it, and so do these.
        assert!(by_tag.excluded_with("Map.canvas", private));
        assert!(by_tag.excluded_with(".Map.canvas.properties.md", private));
        assert!(!by_tag.excluded_with(SETTINGS_PATH, private));
        let back = rules(&["Work/", "#private"], &["share: true", "Work/plan.md"]);
        assert!(back.excluded_with("Work/A.md", private));
        assert!(!back.excluded_with("Work/A.md", shared));
        assert!(!back.excluded_with("Work/plan.md", private));
        assert!(!back.excluded_folder("Work"));
        assert!(back.excluded_folder(".git"));
        assert!(rules(&["Work/"], &[]).excluded_folder("Work"));
        // Nothing in a note brings back what never syncs.
        assert!(back.excluded_with(".git/A.md", shared));
        assert!(back.excluded_with(DEVICE_PATH, shared));
        assert!(!rules(&["Work/"], &[]).looks_inside());
    }

    #[test]
    fn what_is_not_wanted_here_still_syncs_for_the_others() {
        let device = DeviceSettings::parse(Some(br##"{"hide":["Medical/","#medical"]}"##));
        let rules = SyncRules::default().on_device(device);
        let tagged = Some("About #medical things");
        assert!(rules.hides_any());
        assert!(rules.hidden("Medical/A.md", None));
        assert!(rules.hidden("medical/scan.png", None));
        assert!(rules.hidden("B.md", tagged));
        assert!(!rules.hidden("B.md", Some("nothing")));
        assert!(rules.hidden("Medical/.Map.canvas.properties.md", None));
        assert!(!rules.hidden(".frostflake/types.json", tagged));
        assert!(rules.hides_folder("Medical"));
        assert!(!rules.excluded("Medical/A.md"));
        assert!(rules.excluded(DEVICE_PATH));
        for damaged in [None, Some(&b"{"[..]), Some(br#"{"hide":5}"#)] {
            assert!(!DeviceSettings::parse(damaged).hide.iter().any(|_| true));
        }
    }

    #[test]
    fn hidden_folders_sync_except_the_default_exclusions() {
        let rules = SyncRules::default();
        for path in [
            "Note.md",
            ".obsidian/app.json",
            ".obsidian/plugins/my-plugin/main.js",
            ".trash/old note.md",
            ".frostflake/types.json",
            SETTINGS_PATH,
            "Notes/plan.md",
        ] {
            assert!(syncable(path, &rules), "{path}");
        }
        for path in [
            ".obsidian/workspace.json",
            ".obsidian/workspace-mobile.json",
            ".obsidian/workspaces.json",
            ".git/HEAD",
            ".DS_Store",
            "Notes/Thumbs.db",
            "desktop.ini",
            "Notes/.pkm-staging-0.tmp",
            "Notes/.pkm-staging-00000000000000ff.tmp",
            "Notes/draft.tmp",
            "Notes/~$draft.md",
            // Case and Unicode folding applies to exclusions too.
            ".GIT/HEAD",
        ] {
            assert!(!syncable(path, &rules), "{path}");
        }
    }

    #[test]
    fn toggles_off_exclude_their_folders() {
        let rules = SyncRules::new(SyncSettings {
            sync_obsidian: false,
            ..SyncSettings::default()
        });
        assert!(!syncable(".obsidian/app.json", &rules));
        assert!(
            syncable(".obsidian", &rules),
            "folder stays walkable for plugins"
        );
        // Plugins keep syncing on their own toggle.
        assert!(syncable(".obsidian/plugins/p/main.js", &rules));
        assert!(
            syncable(".obsidian/plugins", &rules),
            "folder stays walkable"
        );

        let rules = SyncRules::new(SyncSettings {
            sync_obsidian_plugins: false,
            ..SyncSettings::default()
        });
        assert!(syncable(".obsidian/app.json", &rules));
        assert!(!syncable(".obsidian/plugins/p/main.js", &rules));

        let rules = SyncRules::new(SyncSettings {
            sync_trash: false,
            ..SyncSettings::default()
        });
        assert!(!syncable(".trash/old.md", &rules));
        assert!(!syncable(".trash", &rules));
        assert!(syncable("Note.md", &rules));
    }

    #[test]
    fn user_patterns_exclude_and_include() {
        let settings = SyncSettings {
            exclude: vec!["Private/*.md".into(), ".obsidian/app.json".into()],
            include: vec![".obsidian/workspace.json".into(), "Private/keep.md".into()],
            ..SyncSettings::default()
        };
        let rules = SyncRules::new(settings);
        assert!(!syncable("Private/note.md", &rules));
        assert!(syncable("Private/keep.md", &rules));
        assert!(!syncable(".obsidian/app.json", &rules));
        // An include brings back a default exclusion.
        assert!(syncable(".obsidian/workspace.json", &rules));
        assert!(!syncable(".git/HEAD", &rules));
    }

    #[test]
    fn settings_file_is_read_and_always_syncs() {
        let bytes =
            br#"{"sync_obsidian":false,"sync_trash":false,"exclude":["Private/"],"include":[]}"#;
        let rules = SyncRules::new(SyncSettings::parse(Some(bytes)));
        assert!(!syncable(".obsidian/app.json", &rules));
        assert!(!syncable(".trash/x.md", &rules));
        assert!(!syncable("Private/note.md", &rules));
        assert!(syncable(SETTINGS_PATH, &rules));
        assert!(
            SyncRules::new(SyncSettings::parse(None))
                .settings()
                .sync_obsidian
        );
        assert!(
            SyncRules::new(SyncSettings::parse(Some(b"{oops")))
                .settings()
                .sync_trash
        );
    }

    #[test]
    fn a_many_star_pattern_from_sync_settings_neither_hangs_nor_overflows() {
        // The pattern arrives in the synced `.frostflake/sync.json`; the
        // recursive matcher ran exponentially (and overflowed the stack
        // on long patterns) against a long non-matching component.
        let settings = SyncSettings {
            exclude: vec!["*a*a*a*a*a*a*a*a*b".into()],
            ..SyncSettings::default()
        };
        let rules = SyncRules::new(settings);
        // An unanchored pattern matches a whole path component.
        let path = "a".repeat(200);
        assert!(syncable(&path, &rules), "no trailing b: pattern misses");
        let hit = format!("{}b", "a".repeat(200));
        assert!(!syncable(&hit, &rules), "trailing b: excluded");
        // A very long star run is answered iteratively too.
        let settings = SyncSettings {
            exclude: vec!["*".repeat(10_000)],
            ..SyncSettings::default()
        };
        let rules = SyncRules::new(settings);
        assert!(!syncable("anything.md", &rules));
    }

    #[test]
    fn settings_json_keeps_plugins_when_obsidian_is_off() {
        let bytes = br#"{"sync_obsidian": false, "sync_obsidian_plugins": true, "sync_trash": false, "exclude": ["Private/"], "include": []}"#;
        let rules = SyncRules::new(SyncSettings::parse(Some(bytes)));
        assert!(syncable(".obsidian/plugins/demo/main.js", &rules));
        assert!(!syncable(".obsidian/app.json", &rules));
        assert!(!syncable("Private/secret.md", &rules));
    }
}
