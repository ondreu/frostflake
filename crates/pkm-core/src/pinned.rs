//! Pinned notes: the vault's sidebar pin list, as `.frostflake/pinned.json`.
//!
//! The file is `{"pinned": ["path/a.md", ...]}` in display order, so it syncs
//! with the vault. This module is the pure planner: it parses the stored
//! text, plans one pin, unpin, or move, and renders the file back with
//! byte-stable formatting (2-space indent, keys in the stored order with
//! `pinned` first, one trailing newline). Unknown top-level fields are kept:
//! a file written by a newer app loses nothing on a rewrite here. A missing
//! file is an empty list. A pinned path whose file is gone is reported by
//! the caller as missing; a rewrite never drops it silently (only an
//! explicit unpin or a delete of the note itself removes an entry).
//!
//! Only vault note paths (`.md`, not hidden, portable) may be pinned, and
//! duplicates are refused, so the list the sidebar shows is always a list of
//! distinct notes in the order the user put them.

use serde::de::{MapAccess, Visitor};
use serde_json::Value as Json;

/// The vault-relative path of the pin list file.
pub const PINNED_PATH: &str = ".frostflake/pinned.json";

/// Why a pin operation was refused. The codes are stable for hosts.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PinError {
    /// The stored file is not a pin list object.
    InvalidPinned(String),
    /// The path is not a vault note path that may be pinned.
    InvalidPinnedPath(String),
    /// The path is already in the list.
    AlreadyPinned,
    /// The path is not in the list.
    NotPinned,
    /// The requested position is past the end of the list.
    InvalidPosition(usize),
}

impl PinError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidPinned(_) => "invalid_pinned",
            Self::InvalidPinnedPath(_) => "invalid_pinned_path",
            Self::AlreadyPinned => "already_pinned",
            Self::NotPinned => "not_pinned",
            Self::InvalidPosition(_) => "invalid_position",
        }
    }
}

impl std::fmt::Display for PinError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidPinned(message) => write!(formatter, "pinned.json: {message}"),
            Self::InvalidPinnedPath(path) => {
                write!(
                    formatter,
                    "{path:?} is not a vault note path that may be pinned"
                )
            }
            Self::AlreadyPinned => formatter.write_str("the note is already pinned"),
            Self::NotPinned => formatter.write_str("the note is not pinned"),
            Self::InvalidPosition(position) => {
                write!(
                    formatter,
                    "position {position} is past the end of the pin list"
                )
            }
        }
    }
}

impl std::error::Error for PinError {}

/// One pin-list operation, as hosts and planners pass it around.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PinOp<'a> {
    Pin(&'a str, Option<usize>),
    Unpin(&'a str),
    Move(&'a str, usize),
}

/// Whether `path` names a vault note that may be pinned: a portable,
/// non-hidden vault-relative `.md` path. Hidden segments and the
/// `.frostflake/` folder itself are never notes the sidebar lists.
pub fn is_pinnable_path(path: &str) -> bool {
    if path.is_empty() || path.contains('\\') || path.contains('\0') {
        return false;
    }
    if crate::portable::check_relative_path(path).is_err() {
        return false;
    }
    if path
        .split('/')
        .any(|segment| segment.starts_with('.') || segment.starts_with(' '))
    {
        return false;
    }
    std::path::Path::new(path)
        .extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

/// The pin list of one vault: its paths in order, plus every other top-level
/// field of the stored file, kept in the order they were read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pinned {
    paths: Vec<String>,
    /// Unknown (and, when present, `pinned`-adjacent) fields in read order.
    extra: Vec<(String, Json)>,
}

impl Pinned {
    /// Reads the pin list from the stored file's text (`None`: no file, an
    /// empty list). A missing `pinned` field is an empty list; a present one
    /// must be a list of distinct pinnable paths, or the file is refused and
    /// left untouched by every caller. Unknown fields are kept as read, in
    /// read order (serde_json's map sorts keys, so the top level is read
    /// with a small order-preserving visitor and nested values keep
    /// serde_json's own rendering).
    pub fn parse(source: Option<&str>) -> Result<Self, PinError> {
        let Some(source) = source else {
            return Ok(Self {
                paths: Vec::new(),
                extra: Vec::new(),
            });
        };
        let fields = parse_top_level(source)?;
        let mut paths = Vec::new();
        let mut extra = Vec::new();
        for (key, field) in fields {
            if key == "pinned" {
                let Json::Array(items) = field else {
                    return Err(PinError::InvalidPinned(
                        "the pinned field must be a list of paths".into(),
                    ));
                };
                for item in items {
                    let Json::String(path) = item else {
                        return Err(PinError::InvalidPinned(
                            "pinned paths must be strings".into(),
                        ));
                    };
                    if !is_pinnable_path(&path) {
                        return Err(PinError::InvalidPinned(format!(
                            "{path:?} is not a vault note path"
                        )));
                    }
                    if paths.contains(&path) {
                        return Err(PinError::InvalidPinned(format!(
                            "the path {path:?} is pinned twice"
                        )));
                    }
                    paths.push(path);
                }
            } else {
                extra.push((key, field));
            }
        }
        Ok(Self { paths, extra })
    }

    /// The pinned paths, in display order.
    pub fn paths(&self) -> &[String] {
        &self.paths
    }

    pub fn contains(&self, path: &str) -> bool {
        self.paths.iter().any(|pinned| pinned == path)
    }

    /// Renders `.frostflake/pinned.json`: `pinned` first, then the kept
    /// fields in the order they were read, 2-space indented, one trailing
    /// newline. An empty list with no kept fields renders on one line.
    pub fn to_json(&self) -> String {
        let pinned = Json::Array(
            self.paths
                .iter()
                .map(|path| Json::String(path.clone()))
                .collect::<Vec<_>>(),
        );
        let mut text = String::new();
        if self.paths.is_empty() && self.extra.is_empty() {
            text.push_str("{\"pinned\": []}");
        } else {
            text.push_str("{\n");
            text.push_str("  \"pinned\": ");
            write_value(&pinned, 1, &mut text);
            for (key, value) in &self.extra {
                text.push_str(",\n  ");
                text.push_str(&serde_json::to_string(key).unwrap_or_default());
                text.push_str(": ");
                write_value(value, 1, &mut text);
            }
            text.push_str("\n}");
        }
        text.push('\n');
        text
    }

    /// Pins `path` at `position` (appended when `None`). A duplicate or an
    /// out-of-range position is refused and changes nothing.
    pub fn pin(&mut self, path: &str, position: Option<usize>) -> Result<(), PinError> {
        if !is_pinnable_path(path) {
            return Err(PinError::InvalidPinnedPath(path.to_owned()));
        }
        if self.contains(path) {
            return Err(PinError::AlreadyPinned);
        }
        let at = position.unwrap_or(self.paths.len());
        if at > self.paths.len() {
            return Err(PinError::InvalidPosition(at));
        }
        self.paths.insert(at, path.to_owned());
        Ok(())
    }

    /// Removes `path`; a path that is not pinned is refused.
    pub fn unpin(&mut self, path: &str) -> Result<(), PinError> {
        if !is_pinnable_path(path) {
            return Err(PinError::InvalidPinnedPath(path.to_owned()));
        }
        let Some(index) = self.paths.iter().position(|pinned| pinned == path) else {
            return Err(PinError::NotPinned);
        };
        self.paths.remove(index);
        Ok(())
    }

    /// Moves `path` to `to_index` (0-based, in the list after removal).
    /// Moving to the current index changes nothing.
    pub fn move_to(&mut self, path: &str, to_index: usize) -> Result<(), PinError> {
        if !is_pinnable_path(path) {
            return Err(PinError::InvalidPinnedPath(path.to_owned()));
        }
        let Some(index) = self.paths.iter().position(|pinned| pinned == path) else {
            return Err(PinError::NotPinned);
        };
        if to_index >= self.paths.len() {
            return Err(PinError::InvalidPosition(to_index));
        }
        if index == to_index {
            return Ok(());
        }
        let moved = self.paths.remove(index);
        self.paths.insert(to_index, moved);
        Ok(())
    }

    /// Rewrites the entry `from` as `to` after its note moved, keeping its
    /// place. Returns whether an entry changed. The caller refuses a move
    /// onto an already pinned path before planning, so this never duplicates.
    pub fn rename(&mut self, from: &str, to: &str) -> bool {
        let Some(entry) = self.paths.iter_mut().find(|pinned| pinned.as_str() == from) else {
            return false;
        };
        *entry = to.to_owned();
        true
    }

    /// Rewrites every entry in the folder `from` (or the file `from` itself)
    /// after it moved to `to`, each in its place. One that is pinned there
    /// already is not kept twice. Returns whether an entry changed.
    pub fn rename_folder(&mut self, from: &str, to: &str) -> bool {
        let moved = |path: &str| {
            let rest = path.strip_prefix(from)?;
            (rest.is_empty() || rest.starts_with('/')).then(|| format!("{to}{rest}"))
        };
        let before = std::mem::take(&mut self.paths);
        let mut changed = false;
        for path in &before {
            let next = moved(path).filter(|next| is_pinnable_path(next));
            changed |= next.is_some();
            let next = next.unwrap_or_else(|| path.clone());
            if !self.paths.contains(&next) {
                self.paths.push(next);
            }
        }
        changed
    }

    /// Removes the entry for a deleted note. Returns whether one was removed.
    pub fn remove(&mut self, path: &str) -> bool {
        let Some(index) = self.paths.iter().position(|pinned| pinned == path) else {
            return false;
        };
        self.paths.remove(index);
        true
    }
}

/// Plans one pin operation against the stored text: the new file text, or
/// `None` when the operation changes nothing (a move to the current index),
/// so callers write nothing in that case.
pub fn plan(source: Option<&str>, operation: PinOp<'_>) -> Result<Option<String>, PinError> {
    let mut pinned = Pinned::parse(source)?;
    match operation {
        PinOp::Pin(path, position) => pinned.pin(path, position)?,
        PinOp::Unpin(path) => pinned.unpin(path)?,
        PinOp::Move(path, to_index) => {
            let before = pinned.paths.clone();
            pinned.move_to(path, to_index)?;
            if pinned.paths == before {
                return Ok(None);
            }
        }
    }
    Ok(Some(pinned.to_json()))
}

/// Byte-stable JSON rendering for one value: 2-space indent, one value per
/// line, strings through serde_json (Unicode unescaped apart from the
/// escapes JSON requires). Nested objects render in serde_json's key order;
/// only the top level of the pin file preserves read order (see `parse`).
fn write_value(value: &Json, depth: usize, out: &mut String) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(flag) => out.push_str(if *flag { "true" } else { "false" }),
        Json::Number(number) => out.push_str(&number.to_string()),
        Json::String(text) => out.push_str(&serde_json::to_string(text).unwrap_or_default()),
        Json::Array(items) => {
            if items.is_empty() {
                out.push_str("[]");
                return;
            }
            out.push_str("[\n");
            for (index, item) in items.iter().enumerate() {
                out.push_str(&"  ".repeat(depth + 1));
                write_value(item, depth + 1, out);
                if index + 1 < items.len() {
                    out.push(',');
                }
                out.push('\n');
            }
            out.push_str(&"  ".repeat(depth));
            out.push(']');
        }
        Json::Object(map) => {
            if map.is_empty() {
                out.push_str("{}");
                return;
            }
            out.push_str("{\n");
            let len = map.len();
            for (index, (key, field)) in map.iter().enumerate() {
                out.push_str(&"  ".repeat(depth + 1));
                out.push_str(&serde_json::to_string(key).unwrap_or_default());
                out.push_str(": ");
                write_value(field, depth + 1, out);
                if index + 1 < len {
                    out.push(',');
                }
                out.push('\n');
            }
            out.push_str(&"  ".repeat(depth));
            out.push('}');
        }
    }
}

/// The top-level fields of a pin file, in read order. serde_json's default
/// map sorts keys, so the top level is read with a small visitor instead;
/// nested values parse as ordinary `Json` (their keys render sorted, but
/// they survive a rewrite unchanged in meaning).
fn parse_top_level(source: &str) -> Result<Vec<(String, Json)>, PinError> {
    struct TopLevel;
    struct TopFields(Vec<(String, Json)>);
    impl<'de> serde::Deserialize<'de> for TopFields {
        fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
            deserializer.deserialize_map(TopLevel)
        }
    }
    impl<'de> Visitor<'de> for TopLevel {
        type Value = TopFields;

        fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            formatter.write_str("a pinned.json object")
        }

        fn visit_map<A: MapAccess<'de>>(self, mut access: A) -> Result<Self::Value, A::Error> {
            let mut fields = Vec::new();
            while let Some(key) = access.next_key::<String>()? {
                let value = access.next_value::<Json>()?;
                if fields.iter().any(|(seen, _)| seen == &key) {
                    return Err(serde::de::Error::duplicate_field("pinned.json field"));
                }
                fields.push((key, value));
            }
            Ok(TopFields(fields))
        }
    }
    // serde_json::from_str rejects trailing content after the value, as
    // before.
    let parsed: TopFields =
        serde_json::from_str(source).map_err(|error| PinError::InvalidPinned(error.to_string()))?;
    Ok(parsed.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_keep_their_spelling() {
        // serde_json parses numbers generically; an integer stays an integer.
        let pinned = Pinned::parse(Some("{\"pinned\": [], \"n\": 3, \"f\": 1.5}\n")).unwrap();
        let text = pinned.to_json();
        assert!(text.contains("\"n\": 3"), "{text}");
        assert!(text.contains("\"f\": 1.5"), "{text}");
    }
}
