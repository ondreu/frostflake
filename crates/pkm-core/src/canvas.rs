//! JSON Canvas edits as byte patches: a card moved, resized, or given new
//! text changes only those values in the file; every other byte (key order,
//! spacing, unknown fields) stays.

use std::fmt;

use crate::sheet::{Patch, json_string};

/// Why a canvas edit cannot be planned.
#[derive(Debug, PartialEq, Eq)]
pub enum CanvasError {
    /// The file is not JSON; the byte where reading stopped.
    NotJson(usize),
    /// The JSON has no `nodes` list.
    NotACanvas,
    /// No node has this id.
    NodeNotFound(String),
    /// A position or size that is not a finite number, or a size below 1.
    InvalidValue(&'static str),
    /// Text set on a node that is not a text card.
    NotATextCard(String),
}

impl fmt::Display for CanvasError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotJson(at) => write!(f, "The canvas file is not valid JSON (at byte {at})."),
            Self::NotACanvas => f.write_str("The file has no list of canvas nodes."),
            Self::NodeNotFound(id) => write!(f, "The card {id} is no longer on the canvas."),
            Self::InvalidValue(field) => {
                write!(f, "The {field} must be a number (a size at least 1).")
            }
            Self::NotATextCard(id) => write!(f, "The card {id} is not a text card."),
        }
    }
}

impl std::error::Error for CanvasError {}

impl CanvasError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotJson(_) => "invalid_json",
            Self::NotACanvas => "not_a_canvas",
            Self::NodeNotFound(_) => "node_not_found",
            Self::InvalidValue(_) => "invalid_value",
            Self::NotATextCard(_) => "not_a_text_card",
        }
    }
}

/// What to change on one card; `None` leaves a field as it is.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct CardEdit {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub text: Option<String>,
}

#[derive(Debug)]
enum Value {
    Object {
        members: Vec<(String, Value)>,
        /// The byte of the closing brace.
        close: usize,
    },
    Array(Vec<Value>),
    String {
        text: String,
        start: usize,
        end: usize,
    },
    Other {
        start: usize,
        end: usize,
    },
}

impl Value {
    fn span(&self) -> Option<(usize, usize)> {
        match self {
            Self::String { start, end, .. } | Self::Other { start, end } => Some((*start, *end)),
            _ => None,
        }
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

const MAX_DEPTH: usize = 128;

impl Reader<'_> {
    fn space(&mut self) {
        while self.at < self.bytes.len()
            && matches!(self.bytes[self.at], b' ' | b'\t' | b'\n' | b'\r')
        {
            self.at += 1;
        }
    }

    fn fail<T>(&self) -> Result<T, CanvasError> {
        Err(CanvasError::NotJson(self.at))
    }

    fn eat(&mut self, byte: u8) -> Result<(), CanvasError> {
        self.space();
        if self.bytes.get(self.at) == Some(&byte) {
            self.at += 1;
            Ok(())
        } else {
            self.fail()
        }
    }

    fn value(&mut self, depth: usize) -> Result<Value, CanvasError> {
        if depth > MAX_DEPTH {
            return self.fail();
        }
        self.space();
        match self.bytes.get(self.at) {
            Some(b'{') => {
                self.at += 1;
                let mut members = Vec::new();
                self.space();
                if self.bytes.get(self.at) == Some(&b'}') {
                    self.at += 1;
                    return Ok(Value::Object {
                        members,
                        close: self.at - 1,
                    });
                }
                loop {
                    self.space();
                    let Value::String { text: key, .. } = self.string()? else {
                        unreachable!()
                    };
                    self.eat(b':')?;
                    let value = self.value(depth + 1)?;
                    members.push((key, value));
                    self.space();
                    match self.bytes.get(self.at) {
                        Some(b',') => self.at += 1,
                        Some(b'}') => {
                            self.at += 1;
                            return Ok(Value::Object {
                                members,
                                close: self.at - 1,
                            });
                        }
                        _ => return self.fail(),
                    }
                }
            }
            Some(b'[') => {
                self.at += 1;
                let mut items = Vec::new();
                self.space();
                if self.bytes.get(self.at) == Some(&b']') {
                    self.at += 1;
                    return Ok(Value::Array(items));
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    self.space();
                    match self.bytes.get(self.at) {
                        Some(b',') => self.at += 1,
                        Some(b']') => {
                            self.at += 1;
                            return Ok(Value::Array(items));
                        }
                        _ => return self.fail(),
                    }
                }
            }
            Some(b'"') => self.string(),
            Some(_) => {
                let start = self.at;
                for word in [&b"true"[..], b"false", b"null"] {
                    if self.bytes[start..].starts_with(word) {
                        self.at += word.len();
                        return Ok(Value::Other {
                            start,
                            end: self.at,
                        });
                    }
                }
                self.number()?;
                Ok(Value::Other {
                    start,
                    end: self.at,
                })
            }
            None => self.fail(),
        }
    }

    fn number(&mut self) -> Result<(), CanvasError> {
        let start = self.at;
        if self.bytes.get(self.at) == Some(&b'-') {
            self.at += 1;
        }
        let digits = |reader: &mut Self| {
            let from = reader.at;
            while reader.bytes.get(reader.at).is_some_and(u8::is_ascii_digit) {
                reader.at += 1;
            }
            reader.at > from
        };
        if !digits(self) {
            self.at = start;
            return self.fail();
        }
        if self.bytes.get(self.at) == Some(&b'.') {
            self.at += 1;
            if !digits(self) {
                return self.fail();
            }
        }
        if matches!(self.bytes.get(self.at), Some(b'e' | b'E')) {
            self.at += 1;
            if matches!(self.bytes.get(self.at), Some(b'+' | b'-')) {
                self.at += 1;
            }
            if !digits(self) {
                return self.fail();
            }
        }
        Ok(())
    }

    fn string(&mut self) -> Result<Value, CanvasError> {
        let start = self.at;
        if self.bytes.get(self.at) != Some(&b'"') {
            return self.fail();
        }
        self.at += 1;
        let mut text = Vec::new();
        loop {
            let Some(&byte) = self.bytes.get(self.at) else {
                return self.fail();
            };
            self.at += 1;
            match byte {
                b'"' => break,
                b'\\' => {
                    let Some(&escape) = self.bytes.get(self.at) else {
                        return self.fail();
                    };
                    self.at += 1;
                    let simple = match escape {
                        b'"' => Some(b'"'),
                        b'\\' => Some(b'\\'),
                        b'/' => Some(b'/'),
                        b'b' => Some(8),
                        b'f' => Some(12),
                        b'n' => Some(b'\n'),
                        b'r' => Some(b'\r'),
                        b't' => Some(b'\t'),
                        _ => None,
                    };
                    if let Some(simple) = simple {
                        text.push(simple);
                        continue;
                    }
                    if escape != b'u' {
                        return self.fail();
                    }
                    let mut unit = self.hex4()?;
                    if (0xD800..0xDC00).contains(&unit) && self.bytes[self.at..].starts_with(b"\\u")
                    {
                        self.at += 2;
                        let low = self.hex4()?;
                        if (0xDC00..0xE000).contains(&low) {
                            unit = 0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00);
                        }
                    }
                    let c = char::from_u32(unit).unwrap_or('\u{FFFD}');
                    text.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                }
                byte if byte < 0x20 => return self.fail(),
                byte => text.push(byte),
            }
        }
        Ok(Value::String {
            text: String::from_utf8_lossy(&text).into_owned(),
            start,
            end: self.at,
        })
    }

    fn hex4(&mut self) -> Result<u32, CanvasError> {
        let digits = self
            .bytes
            .get(self.at..self.at + 4)
            .ok_or(CanvasError::NotJson(self.at))?;
        let text = std::str::from_utf8(digits).map_err(|_| CanvasError::NotJson(self.at))?;
        let unit = u32::from_str_radix(text, 16).map_err(|_| CanvasError::NotJson(self.at))?;
        self.at += 4;
        Ok(unit)
    }
}

fn number_text(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

/// The patch that applies `edit` to the card `id`: each changed value is
/// replaced where it stands, a missing field is added at the end of the
/// card. None when nothing changes.
pub fn edit_card(source: &str, id: &str, edit: &CardEdit) -> Result<Option<Patch>, CanvasError> {
    let mut reader = Reader {
        bytes: source.as_bytes(),
        at: 0,
    };
    if source.starts_with('\u{feff}') {
        reader.at = 3;
    }
    let root = reader.value(0)?;
    reader.space();
    if reader.at != source.len() {
        return reader.fail();
    }
    let Value::Object { members, .. } = &root else {
        return Err(CanvasError::NotACanvas);
    };
    let Some(Value::Array(nodes)) = members
        .iter()
        .find(|(key, _)| key == "nodes")
        .map(|(_, value)| value)
    else {
        return Err(CanvasError::NotACanvas);
    };
    let node = nodes.iter().find(|node| {
        matches!(node, Value::Object { members, .. }
            if members.iter().any(|(key, value)| key == "id" && matches!(value, Value::String { text, .. } if text == id)))
    });
    let Some(Value::Object { members, close }) = node else {
        return Err(CanvasError::NodeNotFound(id.to_owned()));
    };
    let field = |name: &str| {
        members
            .iter()
            .rev()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    };

    let mut changes: Vec<(&'static str, String)> = Vec::new();
    for (name, value) in [
        ("x", edit.x),
        ("y", edit.y),
        ("width", edit.width),
        ("height", edit.height),
    ] {
        if let Some(value) = value {
            let size = name == "width" || name == "height";
            if !value.is_finite() || (size && value < 1.0) {
                return Err(CanvasError::InvalidValue(name));
            }
            changes.push((name, number_text(value)));
        }
    }
    if let Some(text) = &edit.text {
        let is_text = matches!(field("type"), Some(Value::String { text, .. }) if text == "text");
        if !is_text {
            return Err(CanvasError::NotATextCard(id.to_owned()));
        }
        changes.push(("text", json_string(text)));
    }

    let mut pieces: Vec<(usize, usize, String)> = Vec::new();
    let mut added = String::new();
    for (name, replacement) in changes {
        match field(name).and_then(Value::span) {
            Some((start, end)) => {
                if source[start..end] != replacement
                    && !(name != "text"
                        && source[start..end].parse::<f64>().ok()
                            == replacement.parse::<f64>().ok())
                {
                    pieces.push((start, end, replacement));
                }
            }
            None => added.push_str(&format!(",{}:{replacement}", json_string(name))),
        }
    }
    if !added.is_empty() {
        // After the last member, before the closing brace.
        let mut at = *close;
        while at > 0 && matches!(source.as_bytes()[at - 1], b' ' | b'\t' | b'\n' | b'\r') {
            at -= 1;
        }
        if members.is_empty() {
            added.remove(0);
        }
        pieces.push((at, at, added));
    }
    if pieces.is_empty() {
        return Ok(None);
    }
    pieces.sort_by_key(|piece| piece.0);
    let start = pieces[0].0;
    let end = pieces.iter().map(|piece| piece.1).max().unwrap_or(start);
    let mut replacement = String::new();
    let mut cursor = start;
    for (from, to, text) in pieces {
        replacement.push_str(&source[cursor..from]);
        replacement.push_str(&text);
        cursor = to;
    }
    replacement.push_str(&source[cursor..end]);
    Ok(Some(Patch {
        start,
        end,
        replacement,
    }))
}

/// [`edit_card`] as JSON for the apps: `{"start_byte","end_byte","replacement"}`,
/// `null` when nothing changes, or `{"error","message"}`.
pub fn card_edit_json(source: &str, id: &str, edit: &CardEdit) -> String {
    match edit_card(source, id, edit) {
        Ok(Some(patch)) => format!(
            "{{\"start_byte\":{},\"end_byte\":{},\"replacement\":{}}}",
            patch.start,
            patch.end,
            json_string(&patch.replacement)
        ),
        Ok(None) => "null".to_owned(),
        Err(error) => format!(
            "{{\"error\":{},\"message\":{}}}",
            json_string(error.code()),
            json_string(&error.to_string())
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANVAS: &str = "\u{feff}{\n\t\"nodes\":[\n\t\t{\"id\":\"a\",\"type\":\"text\",\"text\":\"Pump \\u00e9\",\"x\":-20,\"y\":0,\"width\":250,\"height\":60,\"extra\":{\"keep\":[1,2]}},\n\t\t{\"id\":\"b\",\"type\":\"file\",\"file\":\"Note.md\",\"x\":300,\"y\":0,\"width\":200,\"height\":60}\n\t],\n\t\"edges\":[]\n}\n";

    fn apply(source: &str, patch: &Patch) -> String {
        format!(
            "{}{}{}",
            &source[..patch.start],
            patch.replacement,
            &source[patch.end..]
        )
    }

    #[test]
    fn a_move_changes_only_the_position_values() {
        let edit = CardEdit {
            x: Some(10.0),
            y: Some(-35.5),
            ..CardEdit::default()
        };
        let patch = edit_card(CANVAS, "a", &edit).unwrap().unwrap();
        let after = apply(CANVAS, &patch);
        assert_eq!(
            after,
            CANVAS.replace("\"x\":-20,\"y\":0,", "\"x\":10,\"y\":-35.5,")
        );
        // Same numbers, written differently, are not a change.
        let same = CardEdit {
            x: Some(-20.0),
            width: Some(250.0),
            ..CardEdit::default()
        };
        assert_eq!(edit_card(CANVAS, "a", &same).unwrap(), None);
    }

    #[test]
    fn text_is_escaped_and_only_text_cards_take_it() {
        let edit = CardEdit {
            text: Some("Line \"one\"\nTwo\\".into()),
            ..CardEdit::default()
        };
        let after = apply(CANVAS, &edit_card(CANVAS, "a", &edit).unwrap().unwrap());
        assert_eq!(
            after,
            CANVAS.replace("\"Pump \\u00e9\"", "\"Line \\\"one\\\"\\nTwo\\\\\"")
        );
        assert_eq!(
            edit_card(CANVAS, "b", &edit),
            Err(CanvasError::NotATextCard("b".into()))
        );
    }

    #[test]
    fn a_missing_field_is_added_and_errors_are_named() {
        let source = "{\"nodes\":[{\"id\":\"g\",\"type\":\"text\" }]}";
        let edit = CardEdit {
            x: Some(5.0),
            text: Some("hi".into()),
            ..CardEdit::default()
        };
        let after = apply(source, &edit_card(source, "g", &edit).unwrap().unwrap());
        assert_eq!(
            after,
            "{\"nodes\":[{\"id\":\"g\",\"type\":\"text\",\"x\":5,\"text\":\"hi\" }]}"
        );
        assert_eq!(
            edit_card(CANVAS, "zz", &edit),
            Err(CanvasError::NodeNotFound("zz".into()))
        );
        assert_eq!(
            edit_card("{\"nodes\":[", "a", &edit),
            Err(CanvasError::NotJson(10))
        );
        assert_eq!(edit_card("[]", "a", &edit), Err(CanvasError::NotACanvas));
        assert_eq!(edit_card("{} x", "a", &edit), Err(CanvasError::NotJson(3)));
        let bad = CardEdit {
            width: Some(0.0),
            ..CardEdit::default()
        };
        assert_eq!(
            edit_card(CANVAS, "a", &bad),
            Err(CanvasError::InvalidValue("width"))
        );
        let nan = CardEdit {
            x: Some(f64::NAN),
            ..CardEdit::default()
        };
        assert_eq!(
            edit_card(CANVAS, "a", &nan),
            Err(CanvasError::InvalidValue("x"))
        );
        let deep = format!("{}{}", "[".repeat(10_000), "]".repeat(10_000));
        assert!(matches!(
            edit_card(&deep, "a", &edit),
            Err(CanvasError::NotJson(_))
        ));
        assert_eq!(
            card_edit_json(CANVAS, "zz", &edit),
            "{\"error\":\"node_not_found\",\"message\":\"The card zz is no longer on the canvas.\"}"
        );
    }

    #[test]
    fn ids_with_escapes_are_found() {
        let source = "{\"nodes\":[{\"id\":\"caf\\u00e9 \\ud83d\\ude00\",\"type\":\"text\",\"x\":1,\"y\":2}]}";
        let edit = CardEdit {
            y: Some(3.0),
            ..CardEdit::default()
        };
        let after = apply(
            source,
            &edit_card(source, "café 😀", &edit).unwrap().unwrap(),
        );
        assert!(after.ends_with("\"x\":1,\"y\":3}]}"));
    }
}
