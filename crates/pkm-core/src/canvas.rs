//! JSON Canvas edits as byte patches. A card moved, resized, or given new
//! text changes only those values in the file; nodes and edges added or
//! removed are written in the file's own layout. Every other byte (key
//! order, spacing, line endings, unknown fields, a BOM) stays.
//!
//! [`plan_changes`] applies a list of operations in order: each one is
//! applied to the text the previous one produced, which is read again, so a
//! later operation sees an earlier one's effect. The one patch returned
//! spans from the first byte that differs between the source and the final
//! text to the last, so applying it gives exactly the final text.

use std::{collections::BTreeSet, fmt};

use serde::{Deserialize, Deserializer};

use crate::sheet::{Patch, json_string};

/// Why a canvas edit cannot be planned.
#[derive(Debug, PartialEq, Eq)]
pub enum CanvasError {
    /// The file is not JSON; the byte where reading stopped.
    NotJson(usize),
    /// The JSON has no `nodes` list (or its `edges` is not a list).
    NotACanvas,
    /// No node has this id.
    NodeNotFound(String),
    /// A value that cannot be written: a position or offset that is not a
    /// finite number, a size below 1, an empty id, a color that is not a
    /// preset or a hex color, or a node field missing, empty, or not
    /// allowed for the node's type.
    InvalidValue(&'static str),
    /// Text set on a node that is not a text card.
    NotATextCard(String),
    /// An added node or edge would reuse an id a node or edge already has.
    DuplicateId(String),
    /// No edge has this id.
    EdgeNotFound(String),
    /// A JSON change request that does not have the expected form.
    InvalidRequest(String),
}

impl fmt::Display for CanvasError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotJson(at) => write!(f, "The canvas file is not valid JSON (at byte {at})."),
            Self::NotACanvas => f.write_str("The file has no list of canvas nodes."),
            Self::NodeNotFound(id) => write!(f, "The card {id} is no longer on the canvas."),
            Self::InvalidValue(field) => match *field {
                "x" | "y" | "dx" | "dy" => write!(f, "The {field} must be a finite number."),
                "width" | "height" => write!(f, "The {field} must be a number of at least 1."),
                "id" => f.write_str("The id must not be empty."),
                "color" => f.write_str(
                    "The color must be a preset from \"1\" to \"6\" or a hex color like #FF0000.",
                ),
                "subpath" => f.write_str("The subpath must start with #."),
                _ => write!(
                    f,
                    "The {field} is missing, empty, or not allowed for this type of card."
                ),
            },
            Self::NotATextCard(id) => write!(f, "The card {id} is not a text card."),
            Self::DuplicateId(id) => write!(f, "The id {id} is already used on the canvas."),
            Self::EdgeNotFound(id) => {
                write!(f, "The connection {id} is no longer on the canvas.")
            }
            Self::InvalidRequest(reason) => {
                write!(f, "The canvas change request is not valid: {reason}")
            }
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
            Self::DuplicateId(_) => "duplicate_id",
            Self::EdgeNotFound(_) => "edge_not_found",
            Self::InvalidRequest(_) => "invalid_request",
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
    /// `Some(Some(s))` sets the size of a text card's text; `Some(None)`
    /// removes the `textSize` member, so the card has the usual size.
    pub text_size: Option<Option<TextSize>>,
    /// `Some(Some(c))` sets the color (a preset or hex, as for [`NewNode`]);
    /// `Some(None)` removes the `color` member.
    pub color: Option<Option<String>>,
    /// `Some(Some(s))` names a group; `Some(None)` removes its `label`.
    pub label: Option<Option<String>>,
}

/// The size of a text card's text, kept in the member `textSize`. JSON Canvas
/// has no such member: a card without it has the usual size, and other
/// programs show every card so.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum TextSize {
    Large,
}

impl TextSize {
    fn name(self) -> &'static str {
        match self {
            Self::Large => "large",
        }
    }
}

/// A side of a node an edge attaches to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum Side {
    Top,
    Right,
    Bottom,
    Left,
}

impl Side {
    fn name(self) -> &'static str {
        match self {
            Self::Top => "top",
            Self::Right => "right",
            Self::Bottom => "bottom",
            Self::Left => "left",
        }
    }
}

/// The shape of an edge's end: none, or an arrow.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
pub enum EdgeEnd {
    #[serde(rename = "none")]
    Plain,
    #[serde(rename = "arrow")]
    Arrow,
}

impl EdgeEnd {
    fn name(self) -> &'static str {
        match self {
            Self::Plain => "none",
            Self::Arrow => "arrow",
        }
    }
}

/// One of an edge's two ends: where it starts or where it arrives.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum EdgeTip {
    From,
    To,
}

/// What a new node shows.
#[derive(Debug, Clone, PartialEq)]
pub enum NodeKind {
    /// A text card with Markdown text, in the usual size or another.
    Text {
        text: String,
        size: Option<TextSize>,
    },
    /// A vault file, optionally at a heading or block (`subpath`, from `#`).
    File {
        file: String,
        subpath: Option<String>,
    },
    /// A web page.
    Link { url: String },
    /// A group around other nodes, optionally labelled.
    Group { label: Option<String> },
}

/// A node to add; the caller chooses its id.
#[derive(Debug, Clone, PartialEq)]
pub struct NewNode {
    pub id: String,
    pub kind: NodeKind,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// A preset `"1"` to `"6"` or a hex color `#RRGGBB`.
    pub color: Option<String>,
}

/// An edge to add between two nodes on the canvas; the caller chooses its
/// id. Deserialized with JSON Canvas names (`fromNode`, `toSide`, ...).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewEdge {
    /// The new edge's id, unique among the canvas's nodes and edges.
    pub id: String,
    /// The id of the node the edge starts at.
    pub from_node: String,
    /// The id of the node the edge ends at.
    pub to_node: String,
    /// The side of the start node the edge leaves from.
    #[serde(default)]
    pub from_side: Option<Side>,
    /// The side of the end node the edge arrives at.
    #[serde(default)]
    pub to_side: Option<Side>,
    /// The shape of the start: "none" (the default) or "arrow".
    #[serde(default)]
    pub from_end: Option<EdgeEnd>,
    /// The shape of the end: "arrow" (the default) or "none".
    #[serde(default)]
    pub to_end: Option<EdgeEnd>,
    /// A label shown on the edge.
    #[serde(default)]
    pub label: Option<String>,
    /// A preset "1" to "6" or a hex color like "#FF0000".
    #[serde(default)]
    pub color: Option<String>,
}

/// One change of [`plan_changes`].
#[derive(Debug, Clone, PartialEq)]
pub enum CanvasOp {
    /// Moves, resizes, or retexts one card, as [`edit_card`] does.
    Edit { id: String, edit: CardEdit },
    /// Moves each listed node by the offset. A listed group also moves
    /// every node whose bounds lie entirely inside it, and, through nested
    /// groups, theirs; each node moves once.
    Move { ids: Vec<String>, dx: f64, dy: f64 },
    /// Appends a node at the end of `nodes`.
    Add { node: NewNode },
    /// Removes a node and every edge from or to it.
    Remove { id: String },
    /// Appends an edge at the end of `edges`, adding the list if the file
    /// has none.
    Connect { edge: NewEdge },
    /// Removes an edge.
    Disconnect { id: String },
    /// Moves one end of an edge to `node`: only that end's node and side
    /// change, and everything else the edge holds stays. A `side` of `None`
    /// removes the stored side, so the apps choose one for drawing.
    Reconnect {
        id: String,
        end: EdgeTip,
        node: String,
        side: Option<Side>,
    },
    /// Sets or removes the label and color of an edge, as [`CardEdit`]
    /// does for a card: `Some(Some(_))` sets, `Some(None)` removes, `None`
    /// leaves it.
    EdgeEdit {
        id: String,
        label: Option<Option<String>>,
        color: Option<Option<String>>,
    },
}

/// A list of canvas changes in the JSON form the apps and MCP send:
/// `{"ops": [{"op": "edit", ...}, ...]}`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ChangeRequest {
    /// The changes, applied in order.
    pub ops: Vec<Change>,
}

impl ChangeRequest {
    /// The operations to plan, or the first change that is not valid.
    pub fn into_ops(self) -> Result<Vec<CanvasOp>, CanvasError> {
        self.ops.into_iter().map(Change::into_op).collect()
    }
}

/// One change in JSON form, tagged by `op`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    /// Move (x, y), resize (width, height), or set the Markdown text of one
    /// card; leave out what stays. A missing field is added.
    Edit {
        /// The id of the card to change.
        id: String,
        /// New position of the card's top-left corner.
        #[serde(default)]
        x: Option<f64>,
        #[serde(default)]
        y: Option<f64>,
        /// New size, at least 1.
        #[serde(default)]
        width: Option<f64>,
        #[serde(default)]
        height: Option<f64>,
        /// New Markdown text of a text card.
        #[serde(default)]
        text: Option<String>,
        /// "large" makes the text of a text card larger; `null` gives it
        /// the usual size; a missing field leaves it.
        #[serde(default, rename = "textSize", deserialize_with = "nullable")]
        text_size: Option<Option<TextSize>>,
        /// A preset "1" to "6" or a hex color like "#FF0000" sets the
        /// color; `null` removes it; a missing field leaves it.
        #[serde(default, deserialize_with = "nullable")]
        color: Option<Option<String>>,
        /// The name of a group; `null` removes it; a missing field leaves
        /// it. Only a group has one.
        #[serde(default, deserialize_with = "nullable")]
        label: Option<Option<String>>,
    },
    /// Move nodes by an offset. A listed group also moves every node
    /// entirely inside it (nested groups with their contents); each node
    /// moves once.
    Move {
        /// The ids of the nodes to move.
        ids: Vec<String>,
        /// Horizontal offset.
        dx: f64,
        /// Vertical offset.
        dy: f64,
    },
    /// Add a node at the end of the node list.
    Add {
        /// The node to add.
        node: NodeSpec,
    },
    /// Remove a node and every edge from or to it.
    Remove {
        /// The id of the node to remove.
        id: String,
    },
    /// Add an edge between two nodes on the canvas.
    Connect {
        /// The edge to add.
        edge: NewEdge,
    },
    /// Remove an edge.
    Disconnect {
        /// The id of the edge to remove.
        id: String,
    },
    /// Move one end of an edge to another node or side. Its label, color,
    /// arrows, other end and unknown fields stay as they are.
    Reconnect {
        /// The id of the edge to change.
        id: String,
        /// The end to move: "from" (its start) or "to" (its end).
        end: EdgeTip,
        /// The id of the node this end attaches to.
        node: String,
        /// The side of that node; leave it out to let the app choose.
        #[serde(default)]
        side: Option<Side>,
    },
    /// Set or remove the label and color of one edge. A string sets the
    /// value, `null` removes it, and a missing field leaves it as it is.
    #[serde(rename = "edit_edge")]
    EdgeEdit {
        /// The id of the edge to change.
        id: String,
        /// The new label, or `null` to remove it.
        #[serde(default, deserialize_with = "nullable")]
        label: Option<Option<String>>,
        /// A preset "1" to "6" or a hex color; `null` removes it.
        #[serde(default, deserialize_with = "nullable")]
        color: Option<Option<String>>,
    },
}

/// Reads a field that may be `null`: a JSON `null` is `Some(None)`, a
/// value is `Some(Some(_))`, and a missing field (with `default`) is
/// `None`. Plain `Option` would read `null` as missing.
fn nullable<'de, D, T>(deserializer: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

impl Change {
    /// The operation to plan, or [`CanvasError::InvalidValue`] for a node
    /// whose fields do not fit its type.
    pub fn into_op(self) -> Result<CanvasOp, CanvasError> {
        Ok(match self {
            Self::Edit {
                id,
                x,
                y,
                width,
                height,
                text,
                text_size,
                color,
                label,
            } => CanvasOp::Edit {
                id,
                edit: CardEdit {
                    x,
                    y,
                    width,
                    height,
                    text,
                    text_size,
                    color,
                    label,
                },
            },
            Self::Move { ids, dx, dy } => CanvasOp::Move { ids, dx, dy },
            Self::Add { node } => CanvasOp::Add {
                node: node.into_node()?,
            },
            Self::Remove { id } => CanvasOp::Remove { id },
            Self::Connect { edge } => CanvasOp::Connect { edge },
            Self::Disconnect { id } => CanvasOp::Disconnect { id },
            Self::Reconnect {
                id,
                end,
                node,
                side,
            } => CanvasOp::Reconnect {
                id,
                end,
                node,
                side,
            },
            Self::EdgeEdit { id, label, color } => CanvasOp::EdgeEdit { id, label, color },
        })
    }
}

/// The type of a node in JSON form.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(rename_all = "lowercase")]
pub enum NodeType {
    Text,
    File,
    Link,
    Group,
}

/// A node to add, in JSON Canvas form: `text` for a text card, `file` (and
/// optionally `subpath`) for a file, `url` for a link, and optionally
/// `label` for a group.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct NodeSpec {
    /// The new node's id, unique among the canvas's nodes and edges.
    pub id: String,
    /// text, file, link, or group.
    #[serde(rename = "type")]
    pub kind: NodeType,
    /// Position of the top-left corner.
    pub x: f64,
    pub y: f64,
    /// Size, at least 1.
    pub width: f64,
    pub height: f64,
    /// The Markdown text of a text card (required for text).
    #[serde(default)]
    pub text: Option<String>,
    /// "large" for larger text (text only); leave it out for the usual size.
    #[serde(default, rename = "textSize")]
    pub text_size: Option<TextSize>,
    /// The vault path of a file card (required for file).
    #[serde(default)]
    pub file: Option<String>,
    /// A heading or block in the file, starting with # (file only).
    #[serde(default)]
    pub subpath: Option<String>,
    /// The address of a link card (required for link).
    #[serde(default)]
    pub url: Option<String>,
    /// The label of a group (group only).
    #[serde(default)]
    pub label: Option<String>,
    /// A preset "1" to "6" or a hex color like "#FF0000".
    #[serde(default)]
    pub color: Option<String>,
}

impl NodeSpec {
    /// The node, or [`CanvasError::InvalidValue`] naming the first field
    /// that is missing for its type or not allowed on it.
    pub fn into_node(self) -> Result<NewNode, CanvasError> {
        let present = [
            ("text", self.text.is_some()),
            ("textSize", self.text_size.is_some()),
            ("file", self.file.is_some()),
            ("subpath", self.subpath.is_some()),
            ("url", self.url.is_some()),
            ("label", self.label.is_some()),
        ];
        let allowed: &[&str] = match self.kind {
            NodeType::Text => &["text", "textSize"],
            NodeType::File => &["file", "subpath"],
            NodeType::Link => &["url"],
            NodeType::Group => &["label"],
        };
        if let Some((field, _)) = present
            .iter()
            .find(|(field, present)| *present && !allowed.contains(field))
        {
            return Err(CanvasError::InvalidValue(field));
        }
        let kind = match self.kind {
            NodeType::Text => NodeKind::Text {
                text: self.text.ok_or(CanvasError::InvalidValue("text"))?,
                size: self.text_size,
            },
            NodeType::File => NodeKind::File {
                file: self.file.ok_or(CanvasError::InvalidValue("file"))?,
                subpath: self.subpath,
            },
            NodeType::Link => NodeKind::Link {
                url: self.url.ok_or(CanvasError::InvalidValue("url"))?,
            },
            NodeType::Group => NodeKind::Group { label: self.label },
        };
        Ok(NewNode {
            id: self.id,
            kind,
            x: self.x,
            y: self.y,
            width: self.width,
            height: self.height,
            color: self.color,
        })
    }
}

/// A JSON value with the byte span of every part. `end` is exclusive.
#[derive(Debug)]
enum Value {
    Object {
        members: Vec<Member>,
        start: usize,
        end: usize,
    },
    Array {
        items: Vec<Value>,
        start: usize,
        end: usize,
    },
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

#[derive(Debug)]
struct Member {
    key: String,
    key_start: usize,
    key_end: usize,
    value: Value,
}

impl Value {
    fn start(&self) -> usize {
        match self {
            Self::Object { start, .. }
            | Self::Array { start, .. }
            | Self::String { start, .. }
            | Self::Other { start, .. } => *start,
        }
    }

    fn end(&self) -> usize {
        match self {
            Self::Object { end, .. }
            | Self::Array { end, .. }
            | Self::String { end, .. }
            | Self::Other { end, .. } => *end,
        }
    }

    /// The member `name` of an object; the last one when the key repeats,
    /// as JSON readers (and Obsidian) take it.
    fn member(&self, name: &str) -> Option<&Member> {
        match self {
            Self::Object { members, .. } => members.iter().rev().find(|member| member.key == name),
            _ => None,
        }
    }

    fn field(&self, name: &str) -> Option<&Value> {
        self.member(name).map(|member| &member.value)
    }

    fn text(&self) -> Option<&str> {
        match self {
            Self::String { text, .. } => Some(text),
            _ => None,
        }
    }

    fn string_field(&self, name: &str) -> Option<&str> {
        self.field(name).and_then(Value::text)
    }

    fn items(&self) -> &[Value] {
        match self {
            Self::Array { items, .. } => items,
            _ => &[],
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
        let start = self.at;
        match self.bytes.get(self.at) {
            Some(b'{') => {
                self.at += 1;
                let mut members = Vec::new();
                self.space();
                if self.bytes.get(self.at) == Some(&b'}') {
                    self.at += 1;
                    return Ok(Value::Object {
                        members,
                        start,
                        end: self.at,
                    });
                }
                loop {
                    self.space();
                    let (key, key_start, key_end) = self.string()?;
                    self.eat(b':')?;
                    let value = self.value(depth + 1)?;
                    members.push(Member {
                        key,
                        key_start,
                        key_end,
                        value,
                    });
                    self.space();
                    match self.bytes.get(self.at) {
                        Some(b',') => self.at += 1,
                        Some(b'}') => {
                            self.at += 1;
                            return Ok(Value::Object {
                                members,
                                start,
                                end: self.at,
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
                    return Ok(Value::Array {
                        items,
                        start,
                        end: self.at,
                    });
                }
                loop {
                    items.push(self.value(depth + 1)?);
                    self.space();
                    match self.bytes.get(self.at) {
                        Some(b',') => self.at += 1,
                        Some(b']') => {
                            self.at += 1;
                            return Ok(Value::Array {
                                items,
                                start,
                                end: self.at,
                            });
                        }
                        _ => return self.fail(),
                    }
                }
            }
            Some(b'"') => {
                let (text, start, end) = self.string()?;
                Ok(Value::String { text, start, end })
            }
            Some(_) => {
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

    /// A string: its text, and the span of its quotes.
    fn string(&mut self) -> Result<(String, usize, usize), CanvasError> {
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
        Ok((String::from_utf8_lossy(&text).into_owned(), start, self.at))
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

/// Reads a canvas: one JSON object (after an optional BOM) with a `nodes`
/// list, and nothing after it but whitespace.
fn parse(source: &str) -> Result<Value, CanvasError> {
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
    if !matches!(root.field("nodes"), Some(Value::Array { .. })) {
        return Err(CanvasError::NotACanvas);
    }
    Ok(root)
}

fn number_text(value: f64) -> String {
    if value.fract() == 0.0 && value.abs() < 1e15 {
        format!("{}", value as i64)
    } else {
        format!("{value}")
    }
}

/// The number a value holds, if it is one.
fn number(source: &str, value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Other { start, end }) => source[*start..*end].parse().ok(),
        _ => None,
    }
}

/// A replacement of the bytes `.0..1` by `.2`.
type Piece = (usize, usize, String);

/// The text with non-overlapping pieces applied.
fn splice(source: &str, mut pieces: Vec<Piece>) -> String {
    pieces.sort_by_key(|piece| (piece.0, piece.1));
    let mut out = String::with_capacity(source.len());
    let mut cursor = 0;
    for (start, end, text) in pieces {
        debug_assert!(cursor <= start && start <= end, "overlapping canvas pieces");
        out.push_str(&source[cursor..start]);
        out.push_str(&text);
        cursor = end;
    }
    out.push_str(&source[cursor..]);
    out
}

/// The one patch that turns `source` into `changed`: the bytes between
/// their common prefix and common suffix, both cut at character
/// boundaries. None when the texts are equal.
fn difference(source: &str, changed: &str) -> Option<Patch> {
    if source == changed {
        return None;
    }
    let (old, new) = (source.as_bytes(), changed.as_bytes());
    let mut prefix = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    while !(source.is_char_boundary(prefix) && changed.is_char_boundary(prefix)) {
        prefix -= 1;
    }
    let room = old.len().min(new.len()) - prefix;
    let mut suffix = old
        .iter()
        .rev()
        .zip(new.iter().rev())
        .take(room)
        .take_while(|(a, b)| a == b)
        .count();
    while !(source.is_char_boundary(old.len() - suffix)
        && changed.is_char_boundary(new.len() - suffix))
    {
        suffix -= 1;
    }
    Some(Patch {
        start: prefix,
        end: old.len() - suffix,
        replacement: changed[prefix..new.len() - suffix].to_owned(),
    })
}

/// A canvas read from `text`, with the lookups the operations share.
struct Canvas<'a> {
    text: &'a str,
    root: &'a Value,
}

impl<'a> Canvas<'a> {
    fn nodes(&self) -> &'a Value {
        // `parse` checked that `nodes` is a list.
        self.root.field("nodes").unwrap_or(self.root)
    }

    /// The `edges` list, None when the file has none.
    fn edges(&self) -> Result<Option<&'a Value>, CanvasError> {
        match self.root.field("edges") {
            None => Ok(None),
            Some(edges @ Value::Array { .. }) => Ok(Some(edges)),
            Some(_) => Err(CanvasError::NotACanvas),
        }
    }

    fn node_index(&self, id: &str) -> Option<usize> {
        index_of(self.nodes(), id)
    }

    fn node(&self, id: &str) -> Result<&'a Value, CanvasError> {
        self.node_index(id)
            .map(|index| &self.nodes().items()[index])
            .ok_or_else(|| CanvasError::NodeNotFound(id.to_owned()))
    }

    /// Fails when a node or an edge already has `id`.
    fn check_unused(&self, id: &str) -> Result<(), CanvasError> {
        let edges = self.edges()?;
        if self.node_index(id).is_some() || edges.is_some_and(|edges| index_of(edges, id).is_some())
        {
            return Err(CanvasError::DuplicateId(id.to_owned()));
        }
        Ok(())
    }

    fn number(&self, value: &Value, name: &str) -> Option<f64> {
        number(self.text, value.field(name))
    }

    /// A node's x, y, width, and height, when all four are numbers.
    fn bounds(&self, node: &Value) -> Option<[f64; 4]> {
        Some([
            self.number(node, "x")?,
            self.number(node, "y")?,
            self.number(node, "width")?,
            self.number(node, "height")?,
        ])
    }
}

/// The index of the first object in a list whose `id` is `id`.
fn index_of(list: &Value, id: &str) -> Option<usize> {
    list.items()
        .iter()
        .position(|item| item.string_field("id") == Some(id))
}

fn is_group(node: &Value) -> bool {
    node.string_field("type") == Some("group")
}

/// Whether bounds `inner` lie entirely inside `outer`.
fn inside(inner: [f64; 4], outer: [f64; 4]) -> bool {
    let [x, y, width, height] = inner;
    let [left, top, outer_width, outer_height] = outer;
    x >= left && y >= top && x + width <= left + outer_width && y + height <= top + outer_height
}

/// The pieces that apply `edit` to `node`: each changed value is replaced
/// where it stands, a missing field is added after the last member, and a
/// removed color takes its member out.
fn edit_pieces(
    source: &str,
    node: &Value,
    id: &str,
    edit: &CardEdit,
) -> Result<Vec<Piece>, CanvasError> {
    if !matches!(node, Value::Object { .. }) {
        return Err(CanvasError::NodeNotFound(id.to_owned()));
    }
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
        if node.string_field("type") != Some("text") {
            return Err(CanvasError::NotATextCard(id.to_owned()));
        }
        changes.push(("text", json_string(text)));
    }
    let mut removes = Vec::new();
    if let Some(size) = edit.text_size {
        if node.string_field("type") != Some("text") {
            return Err(CanvasError::NotATextCard(id.to_owned()));
        }
        match size {
            Some(size) => changes.push(("textSize", json_string(size.name()))),
            None => removes.push("textSize"),
        }
    }
    match &edit.color {
        Some(Some(color)) => {
            check_color(Some(color))?;
            changes.push(("color", json_string(color)));
        }
        Some(None) => removes.push("color"),
        None => {}
    }
    if let Some(label) = &edit.label {
        if !is_group(node) {
            return Err(CanvasError::InvalidValue("label"));
        }
        match label {
            Some(label) => changes.push(("label", json_string(label))),
            None => removes.push("label"),
        }
    }
    Ok(object_pieces(source, node, changes, &removes))
}

/// The pieces that set the members `changes` (name and JSON value) and
/// remove the members named in `removes` from the object `object`. A set
/// member is replaced where it stands (when it differs); a missing one is
/// added after the last member; a removed one goes with its separator.
fn object_pieces(
    source: &str,
    object: &Value,
    changes: Vec<(&'static str, String)>,
    removes: &[&str],
) -> Vec<Piece> {
    let Value::Object { members, end, .. } = object else {
        return Vec::new();
    };
    let mut pieces = Vec::new();
    let mut added = String::new();
    for (name, replacement) in changes {
        match object.field(name) {
            Some(value) => {
                let (start, end) = (value.start(), value.end());
                let same = source[start..end] == replacement
                    || (name != "text"
                        && matches!(value, Value::Other { .. })
                        && source[start..end].parse::<f64>().ok()
                            == replacement.parse::<f64>().ok());
                if !same {
                    pieces.push((start, end, replacement));
                }
            }
            None => added.push_str(&format!(",{}:{replacement}", json_string(name))),
        }
    }
    // The last member with each removed name, as `field` reads it.
    let mut removed: Vec<usize> = removes
        .iter()
        .filter_map(|name| members.iter().rposition(|member| member.key == *name))
        .collect();
    removed.sort_unstable();
    removed.dedup();
    pieces.extend(member_removal(members, &removed));
    if !added.is_empty() {
        // After the last member, before the whitespace and closing brace.
        let mut at = end - 1;
        while matches!(source.as_bytes()[at - 1], b' ' | b'\t' | b'\n' | b'\r') {
            at -= 1;
        }
        // Without members left, the first one takes no separator.
        if members.len() == removed.len() {
            added.remove(0);
        }
        pieces.push((at, at, added));
    }
    pieces
}

/// The pieces that remove the members at `indices` (ascending, distinct)
/// from an object, as [`removal`] does for list entries: a run of removed
/// members followed by one goes up to that member's key; a run at the end
/// goes from the value of the member before it.
fn member_removal(members: &[Member], indices: &[usize]) -> Vec<Piece> {
    let mut pieces = Vec::new();
    let mut at = 0;
    while at < indices.len() {
        let first = indices[at];
        let mut last = first;
        while at + 1 < indices.len() && indices[at + 1] == last + 1 {
            at += 1;
            last += 1;
        }
        at += 1;
        if last + 1 < members.len() {
            pieces.push((
                members[first].key_start,
                members[last + 1].key_start,
                String::new(),
            ));
        } else if first > 0 {
            pieces.push((
                members[first - 1].value.end(),
                members[last].value.end(),
                String::new(),
            ));
        } else {
            pieces.push((
                members[first].key_start,
                members[last].value.end(),
                String::new(),
            ));
        }
    }
    pieces
}

fn move_pieces(
    canvas: &Canvas<'_>,
    ids: &[String],
    dx: f64,
    dy: f64,
) -> Result<Vec<Piece>, CanvasError> {
    if !dx.is_finite() {
        return Err(CanvasError::InvalidValue("dx"));
    }
    if !dy.is_finite() {
        return Err(CanvasError::InvalidValue("dy"));
    }
    let nodes = canvas.nodes().items();
    let mut moved = BTreeSet::new();
    let mut groups = Vec::new();
    for id in ids {
        let index = canvas
            .node_index(id)
            .ok_or_else(|| CanvasError::NodeNotFound(id.clone()))?;
        if moved.insert(index) && is_group(&nodes[index]) {
            groups.push(index);
        }
    }
    // Each group reached takes along the nodes entirely inside it,
    // including nested groups, whose contents follow in turn.
    while let Some(group) = groups.pop() {
        let Some(outer) = canvas.bounds(&nodes[group]) else {
            continue;
        };
        for (index, node) in nodes.iter().enumerate() {
            if !moved.contains(&index)
                && canvas
                    .bounds(node)
                    .is_some_and(|inner| inside(inner, outer))
            {
                moved.insert(index);
                if is_group(node) {
                    groups.push(index);
                }
            }
        }
    }
    let mut pieces = Vec::new();
    for index in moved {
        let node = &nodes[index];
        let x = canvas
            .number(node, "x")
            .ok_or(CanvasError::InvalidValue("x"))?;
        let y = canvas
            .number(node, "y")
            .ok_or(CanvasError::InvalidValue("y"))?;
        let edit = CardEdit {
            x: (dx != 0.0).then_some(x + dx),
            y: (dy != 0.0).then_some(y + dy),
            ..CardEdit::default()
        };
        let id = node.string_field("id").unwrap_or_default();
        pieces.extend(edit_pieces(canvas.text, node, id, &edit)?);
    }
    Ok(pieces)
}

fn valid_color(color: &str) -> bool {
    matches!(color, "1" | "2" | "3" | "4" | "5" | "6")
        || (color.len() == 7
            && color.starts_with('#')
            && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit()))
}

fn check_color(color: Option<&String>) -> Result<(), CanvasError> {
    match color {
        Some(color) if !valid_color(color) => Err(CanvasError::InvalidValue("color")),
        _ => Ok(()),
    }
}

/// The members of a new node, in the order Obsidian writes them.
fn node_members(node: &NewNode) -> Result<Vec<(&'static str, String)>, CanvasError> {
    if node.id.is_empty() {
        return Err(CanvasError::InvalidValue("id"));
    }
    for (name, value) in [("x", node.x), ("y", node.y)] {
        if !value.is_finite() {
            return Err(CanvasError::InvalidValue(name));
        }
    }
    for (name, value) in [("width", node.width), ("height", node.height)] {
        if !value.is_finite() || value < 1.0 {
            return Err(CanvasError::InvalidValue(name));
        }
    }
    check_color(node.color.as_ref())?;
    let mut members = vec![("id", json_string(&node.id))];
    match &node.kind {
        NodeKind::Text { text, size } => {
            members.push(("type", json_string("text")));
            members.push(("text", json_string(text)));
            if let Some(size) = size {
                members.push(("textSize", json_string(size.name())));
            }
        }
        NodeKind::File { file, subpath } => {
            if file.is_empty() {
                return Err(CanvasError::InvalidValue("file"));
            }
            members.push(("type", json_string("file")));
            members.push(("file", json_string(file)));
            if let Some(subpath) = subpath {
                if !subpath.starts_with('#') {
                    return Err(CanvasError::InvalidValue("subpath"));
                }
                members.push(("subpath", json_string(subpath)));
            }
        }
        NodeKind::Link { url } => {
            if url.is_empty() {
                return Err(CanvasError::InvalidValue("url"));
            }
            members.push(("type", json_string("link")));
            members.push(("url", json_string(url)));
        }
        NodeKind::Group { label } => {
            members.push(("type", json_string("group")));
            if let Some(label) = label {
                members.push(("label", json_string(label)));
            }
        }
    }
    for (name, value) in [
        ("x", node.x),
        ("y", node.y),
        ("width", node.width),
        ("height", node.height),
    ] {
        members.push((name, number_text(value)));
    }
    if let Some(color) = &node.color {
        members.push(("color", json_string(color)));
    }
    Ok(members)
}

/// The members of a new edge, in the order Obsidian writes them.
fn edge_members(edge: &NewEdge) -> Result<Vec<(&'static str, String)>, CanvasError> {
    if edge.id.is_empty() {
        return Err(CanvasError::InvalidValue("id"));
    }
    check_color(edge.color.as_ref())?;
    let mut members = vec![
        ("id", json_string(&edge.id)),
        ("fromNode", json_string(&edge.from_node)),
    ];
    if let Some(side) = edge.from_side {
        members.push(("fromSide", json_string(side.name())));
    }
    if let Some(end) = edge.from_end {
        members.push(("fromEnd", json_string(end.name())));
    }
    members.push(("toNode", json_string(&edge.to_node)));
    if let Some(side) = edge.to_side {
        members.push(("toSide", json_string(side.name())));
    }
    if let Some(end) = edge.to_end {
        members.push(("toEnd", json_string(end.name())));
    }
    if let Some(color) = &edge.color {
        members.push(("color", json_string(color)));
    }
    if let Some(label) = &edge.label {
        members.push(("label", json_string(label)));
    }
    Ok(members)
}

/// How a list or an object is laid out: the whitespace after the opening
/// bracket, the separator between entries (a comma and its whitespace),
/// the text between a key and its value (a colon and its whitespace), and
/// the whitespace before the closing bracket. Every part is copied from the
/// file, so it holds only JSON whitespace and the punctuation the grammar
/// requires there.
struct Layout {
    open: String,
    separator: String,
    colon: String,
    close: String,
}

impl Layout {
    fn compact() -> Self {
        Self {
            open: String::new(),
            separator: ",".to_owned(),
            colon: ":".to_owned(),
            close: String::new(),
        }
    }

    /// The layout of a list with at least one item (`colon` unused).
    fn of_list(source: &str, list: &Value) -> Option<Self> {
        let Value::Array { items, start, end } = list else {
            return None;
        };
        let (first, last) = (items.first()?, items.last()?);
        let open = source[start + 1..first.start()].to_owned();
        let separator = match items.len() {
            1 => format!(",{open}"),
            count => source[items[count - 2].end()..last.start()].to_owned(),
        };
        Some(Self {
            separator,
            colon: ":".to_owned(),
            close: source[last.end()..end - 1].to_owned(),
            open,
        })
    }

    /// The layout of an object with at least one member.
    fn of_object(source: &str, object: &Value) -> Option<Self> {
        let Value::Object {
            members,
            start,
            end,
        } = object
        else {
            return None;
        };
        let (first, last) = (members.first()?, members.last()?);
        let open = source[start + 1..first.key_start].to_owned();
        let separator = match members.len() {
            1 => format!(",{open}"),
            _ => source[first.value.end()..members[1].key_start].to_owned(),
        };
        Some(Self {
            separator,
            colon: source[first.key_end..first.value.start()].to_owned(),
            close: source[last.value.end()..end - 1].to_owned(),
            open,
        })
    }

    /// An object of `members` (keys and JSON values) in this layout.
    fn object(&self, members: &[(&str, String)]) -> String {
        let members: Vec<String> = members
            .iter()
            .map(|(key, value)| format!("{}{}{value}", json_string(key), self.colon))
            .collect();
        format!(
            "{{{}{}{}}}",
            self.open,
            members.join(&self.separator),
            self.close
        )
    }
}

/// The last object with members in a list, to copy its layout.
fn sample(list: Option<&Value>) -> Option<&Value> {
    list?
        .items()
        .iter()
        .rev()
        .find(|item| matches!(item, Value::Object { members, .. } if !members.is_empty()))
}

#[derive(Clone, Copy, PartialEq)]
enum List {
    Nodes,
    Edges,
}

/// The piece that appends an object to `nodes` or `edges` in the file's
/// layout: after the last entry with the list's own separator; into an
/// empty `edges` (or a missing one, added after `nodes`) laid out like
/// `nodes`; into an empty `nodes` compactly.
fn append(
    canvas: &Canvas<'_>,
    list: List,
    members: &[(&str, String)],
) -> Result<Piece, CanvasError> {
    let source = canvas.text;
    let nodes = canvas.nodes();
    let edges = canvas.edges()?;
    let (target, other) = match list {
        List::Nodes => (Some(nodes), edges),
        List::Edges => (edges, Some(nodes)),
    };
    // Entries are written like the last object with members in the list,
    // else in the other list (both lists sit at the same depth).
    let entry_layout = |object: Option<&Value>| {
        object
            .and_then(|object| Layout::of_object(source, object))
            .unwrap_or_else(Layout::compact)
    };
    match target {
        Some(target @ Value::Array { items, .. }) if !items.is_empty() => {
            let layout = Layout::of_list(source, target).unwrap_or_else(Layout::compact);
            let entry = entry_layout(sample(Some(target)).or_else(|| sample(other)));
            let at = target.items()[items.len() - 1].end();
            Ok((
                at,
                at,
                format!("{}{}", layout.separator, entry.object(members)),
            ))
        }
        Some(Value::Array { start, end, .. }) => {
            let (layout, entry) = match Layout::of_list(source, nodes) {
                Some(layout) if list == List::Edges => (layout, entry_layout(sample(Some(nodes)))),
                _ => (Layout::compact(), Layout::compact()),
            };
            Ok((
                start + 1,
                end - 1,
                format!("{}{}{}", layout.open, entry.object(members), layout.close),
            ))
        }
        Some(_) => Err(CanvasError::NotACanvas),
        None => {
            // Only `edges` can be missing: `parse` requires `nodes`.
            let (layout, entry) = match Layout::of_list(source, nodes) {
                Some(layout) => (layout, entry_layout(sample(Some(nodes)))),
                None => (Layout::compact(), Layout::compact()),
            };
            let root = Layout::of_object(source, canvas.root).unwrap_or_else(Layout::compact);
            let Some(member) = canvas.root.member("nodes") else {
                return Err(CanvasError::NotACanvas);
            };
            let colon = &source[member.key_end..member.value.start()];
            let at = member.value.end();
            Ok((
                at,
                at,
                format!(
                    "{}{}{colon}[{}{}{}]",
                    root.separator,
                    json_string("edges"),
                    layout.open,
                    entry.object(members),
                    layout.close
                ),
            ))
        }
    }
}

/// The pieces that remove the entries at `indices` (ascending, distinct)
/// from a list, each with one separator and its whitespace, so the rest
/// keeps its layout. A run of removed entries followed by an entry goes
/// up to that entry's start; a run at the end goes from the end of the
/// entry before it; a list left empty becomes `[]`.
fn removal(list: &Value, indices: &[usize]) -> Vec<Piece> {
    let Value::Array { items, start, end } = list else {
        return Vec::new();
    };
    let mut pieces = Vec::new();
    let mut at = 0;
    while at < indices.len() {
        let first = indices[at];
        let mut last = first;
        while at + 1 < indices.len() && indices[at + 1] == last + 1 {
            at += 1;
            last += 1;
        }
        at += 1;
        if last + 1 < items.len() {
            pieces.push((items[first].start(), items[last + 1].start(), String::new()));
        } else if first > 0 {
            pieces.push((items[first - 1].end(), items[last].end(), String::new()));
        } else {
            pieces.push((start + 1, end - 1, String::new()));
        }
    }
    pieces
}

/// The text after one operation.
fn apply(source: &str, op: &CanvasOp) -> Result<String, CanvasError> {
    let root = parse(source)?;
    let canvas = Canvas {
        text: source,
        root: &root,
    };
    let pieces = match op {
        CanvasOp::Edit { id, edit } => edit_pieces(source, canvas.node(id)?, id, edit)?,
        CanvasOp::Move { ids, dx, dy } => move_pieces(&canvas, ids, *dx, *dy)?,
        CanvasOp::Add { node } => {
            let members = node_members(node)?;
            canvas.check_unused(&node.id)?;
            vec![append(&canvas, List::Nodes, &members)?]
        }
        CanvasOp::Remove { id } => {
            let index = canvas
                .node_index(id)
                .ok_or_else(|| CanvasError::NodeNotFound(id.clone()))?;
            let mut pieces = removal(canvas.nodes(), &[index]);
            if let Some(edges) = canvas.edges()? {
                let attached: Vec<usize> = edges
                    .items()
                    .iter()
                    .enumerate()
                    .filter(|(_, edge)| {
                        edge.string_field("fromNode") == Some(id)
                            || edge.string_field("toNode") == Some(id)
                    })
                    .map(|(index, _)| index)
                    .collect();
                pieces.extend(removal(edges, &attached));
            }
            pieces
        }
        CanvasOp::Connect { edge } => {
            let members = edge_members(edge)?;
            canvas.node(&edge.from_node)?;
            canvas.node(&edge.to_node)?;
            canvas.check_unused(&edge.id)?;
            vec![append(&canvas, List::Edges, &members)?]
        }
        CanvasOp::Disconnect { id } => {
            let not_found = || CanvasError::EdgeNotFound(id.clone());
            let edges = canvas.edges()?.ok_or_else(not_found)?;
            let index = index_of(edges, id).ok_or_else(not_found)?;
            removal(edges, &[index])
        }
        CanvasOp::Reconnect {
            id,
            end,
            node,
            side,
        } => {
            let not_found = || CanvasError::EdgeNotFound(id.clone());
            let edges = canvas.edges()?.ok_or_else(not_found)?;
            let index = index_of(edges, id).ok_or_else(not_found)?;
            canvas.node(node)?;
            let (node_name, side_name) = match end {
                EdgeTip::From => ("fromNode", "fromSide"),
                EdgeTip::To => ("toNode", "toSide"),
            };
            let mut changes = vec![(node_name, json_string(node))];
            let mut removes = Vec::new();
            match side {
                Some(side) => changes.push((side_name, json_string(side.name()))),
                None => removes.push(side_name),
            }
            object_pieces(source, &edges.items()[index], changes, &removes)
        }
        CanvasOp::EdgeEdit { id, label, color } => {
            let not_found = || CanvasError::EdgeNotFound(id.clone());
            let edges = canvas.edges()?.ok_or_else(not_found)?;
            let index = index_of(edges, id).ok_or_else(not_found)?;
            let mut changes: Vec<(&'static str, String)> = Vec::new();
            let mut removes = Vec::new();
            for (name, value) in [("label", label), ("color", color)] {
                match value {
                    Some(Some(text)) => {
                        if name == "color" {
                            check_color(Some(text))?;
                        }
                        changes.push((name, json_string(text)));
                    }
                    Some(None) => removes.push(name),
                    None => {}
                }
            }
            object_pieces(source, &edges.items()[index], changes, &removes)
        }
    };
    Ok(splice(source, pieces))
}

/// The text after every operation, in order.
fn apply_all(source: &str, ops: &[CanvasOp]) -> Result<String, CanvasError> {
    // A list without operations still has to be a canvas.
    parse(source)?;
    let mut text = source.to_owned();
    for op in ops {
        text = apply(&text, op)?;
    }
    Ok(text)
}

/// The one patch that applies `ops` in order, each to the result of the
/// ones before it: it covers the bytes from the first that changed to the
/// last, and the bytes between that no operation changed are copied as
/// they are. None when the final text equals the source; the first error
/// stops the plan.
pub fn plan_changes(source: &str, ops: &[CanvasOp]) -> Result<Option<Patch>, CanvasError> {
    let changed = apply_all(source, ops)?;
    Ok(difference(source, &changed))
}

/// The patch that applies `edit` to the card `id`: each changed value is
/// replaced where it stands, a missing field is added at the end of the
/// card. None when nothing changes.
pub fn edit_card(source: &str, id: &str, edit: &CardEdit) -> Result<Option<Patch>, CanvasError> {
    plan_changes(
        source,
        &[CanvasOp::Edit {
            id: id.to_owned(),
            edit: edit.clone(),
        }],
    )
}

/// Where a file card names its file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileReference {
    /// The vault-relative path the card shows, unescaped.
    pub file: String,
    /// The byte span of the `file` value in the source: the JSON string
    /// literal with its quotes, so a replacement is a whole literal such as
    /// [`file_value`] writes.
    pub start: usize,
    pub end: usize,
}

/// The `file` value of every file card (a node whose `type` is `"file"`
/// and whose `file` is a string), in file order. A repeated key counts
/// once, as the last one, as JSON readers take it. The `subpath` is a
/// separate value and is not part of the span.
pub fn file_references(source: &str) -> Result<Vec<FileReference>, CanvasError> {
    let root = parse(source)?;
    // `parse` checked that `nodes` is a list.
    let nodes = root.field("nodes").map_or(&[][..], Value::items);
    Ok(nodes
        .iter()
        .filter(|node| node.string_field("type") == Some("file"))
        .filter_map(|node| match node.field("file") {
            Some(Value::String { text, start, end }) => Some(FileReference {
                file: text.clone(),
                start: *start,
                end: *end,
            }),
            _ => None,
        })
        .collect())
}

/// A path as the JSON string literal a file card's `file` holds, quotes
/// included, escaped as this module writes every string.
pub fn file_value(path: &str) -> String {
    json_string(path)
}

/// A planned patch as JSON: `{"start_byte","end_byte","replacement"}`,
/// `null` when nothing changes, or `{"error","message"}`.
fn patch_json(plan: Result<Option<Patch>, CanvasError>) -> String {
    match plan {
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

/// [`edit_card`] as JSON for the apps: `{"start_byte","end_byte","replacement"}`,
/// `null` when nothing changes, or `{"error","message"}`.
pub fn card_edit_json(source: &str, id: &str, edit: &CardEdit) -> String {
    patch_json(edit_card(source, id, edit))
}

/// [`plan_changes`] for a request already read from JSON, as JSON:
/// `{"start_byte","end_byte","replacement"}`, `null` when nothing changes,
/// or `{"error","message"}`.
pub fn changes_json(source: &str, request: ChangeRequest) -> String {
    patch_json(
        request
            .into_ops()
            .and_then(|ops| plan_changes(source, &ops)),
    )
}

/// [`plan_changes`] for a JSON request `{"ops": [...]}` (see [`Change`]),
/// as JSON: `{"start_byte","end_byte","replacement"}`, `null` when nothing
/// changes, or `{"error","message"}` (`invalid_request` when the request
/// does not have that form).
pub fn canvas_changes_json(source: &str, request_json: &str) -> String {
    match serde_json::from_str::<ChangeRequest>(request_json) {
        Ok(request) => changes_json(source, request),
        Err(error) => patch_json(Err(CanvasError::InvalidRequest(error.to_string()))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANVAS: &str = "\u{feff}{\n\t\"nodes\":[\n\t\t{\"id\":\"a\",\"type\":\"text\",\"text\":\"Pump \\u00e9\",\"x\":-20,\"y\":0,\"width\":250,\"height\":60,\"extra\":{\"keep\":[1,2]}},\n\t\t{\"id\":\"b\",\"type\":\"file\",\"file\":\"Note.md\",\"x\":300,\"y\":0,\"width\":200,\"height\":60}\n\t],\n\t\"edges\":[]\n}\n";

    fn patched(source: &str, patch: &Patch) -> String {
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
        let after = patched(CANVAS, &patch);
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
        let after = patched(CANVAS, &edit_card(CANVAS, "a", &edit).unwrap().unwrap());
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
        let after = patched(source, &edit_card(source, "g", &edit).unwrap().unwrap());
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
    fn a_group_is_named_renamed_and_loses_its_name() {
        let source = "{ \"nodes\": [\n  {\"id\":\"g\",\"type\":\"group\",\"theirs\":[1, 2.50],\"x\":0,\"y\":0,\"width\":9,\"height\":9 },\n  {\"id\":\"t\",\"type\":\"text\",\"text\":\"\"}\n] }";
        let plan = |source: &str, op: &str| -> String {
            let change: Change = serde_json::from_str(op).unwrap();
            match plan_changes(source, &[change.into_op().unwrap()]).unwrap() {
                Some(patch) => patched(source, &patch),
                None => source.to_owned(),
            }
        };
        let named = plan(source, r#"{"op":"edit","id":"g","label":"Zima \"A\""}"#);
        assert_eq!(
            named,
            source.replace(
                "\"height\":9 }",
                "\"height\":9,\"label\":\"Zima \\\"A\\\"\" }"
            )
        );
        let renamed = plan(&named, r#"{"op":"edit","id":"g","label":"Ice"}"#);
        assert_eq!(renamed, named.replace("Zima \\\"A\\\"", "Ice"));
        assert_eq!(
            plan(&renamed, r#"{"op":"edit","id":"g","x":0}"#),
            renamed,
            "a missing label stays"
        );
        assert_eq!(
            plan(&renamed, r#"{"op":"edit","id":"g","label":null}"#),
            source
        );
        let card = CardEdit {
            label: Some(Some("no".into())),
            ..CardEdit::default()
        };
        assert_eq!(
            edit_card(source, "t", &card),
            Err(CanvasError::InvalidValue("label"))
        );
    }

    #[test]
    fn ids_with_escapes_are_found() {
        let source = "{\"nodes\":[{\"id\":\"caf\\u00e9 \\ud83d\\ude00\",\"type\":\"text\",\"x\":1,\"y\":2}]}";
        let edit = CardEdit {
            y: Some(3.0),
            ..CardEdit::default()
        };
        let after = patched(
            source,
            &edit_card(source, "café 😀", &edit).unwrap().unwrap(),
        );
        assert!(after.ends_with("\"x\":1,\"y\":3}]}"));
    }

    // Plans for lists of changes.

    const BOM: &str = "\u{feff}";
    const N_A: &str = r#"{"id":"a","type":"text","text":"A","x":0,"y":0,"width":100,"height":50}"#;
    const N_B: &str =
        r#"{"id":"b","type":"file","file":"B.md","x":200,"y":0,"width":100,"height":50}"#;
    const N_C: &str = r#"{"id":"c","type":"link","url":"https://example.com","x":400,"y":0,"width":100,"height":50}"#;
    const E_1: &str = r#"{"id":"e1","fromNode":"a","toNode":"b"}"#;
    const E_2: &str =
        r#"{"id":"e2","fromNode":"b","fromSide":"right","toNode":"c","toSide":"left"}"#;
    const NEW: &str =
        r#"{"id":"n","type":"text","text":"New","x":10,"y":-20,"width":120,"height":60.5}"#;

    /// A canvas with no whitespace.
    fn compact(nodes: &[&str], edges: &[&str]) -> String {
        format!(
            "{{\"nodes\":[{}],\"edges\":[{}]}}",
            nodes.join(","),
            edges.join(",")
        )
    }

    /// A canvas as Obsidian writes it: tabs, one entry per line.
    fn indented(nodes: &[&str], edges: &[&str]) -> String {
        let list = |items: &[&str]| {
            if items.is_empty() {
                "[]".to_owned()
            } else {
                format!("[\n\t\t{}\n\t]", items.join(",\n\t\t"))
            }
        };
        format!(
            "{{\n\t\"nodes\":{},\n\t\"edges\":{}\n}}\n",
            list(nodes),
            list(edges)
        )
    }

    /// The text after the planned patch, checked against the text the
    /// operations produce and as JSON.
    fn after(source: &str, ops: &[CanvasOp]) -> String {
        let patch = plan_changes(source, ops).unwrap();
        let text = match &patch {
            Some(patch) => {
                assert!(patch.start <= patch.end && patch.end <= source.len());
                patched(source, patch)
            }
            None => source.to_owned(),
        };
        assert_eq!(text, apply_all(source, ops).unwrap());
        assert_eq!(patch.is_none(), text == source);
        let json = text.strip_prefix(BOM).unwrap_or(&text);
        if let Err(error) = serde_json::from_str::<serde_json::Value>(json) {
            panic!("{error}: {text}");
        }
        text
    }

    fn failure(source: &str, ops: &[CanvasOp]) -> CanvasError {
        plan_changes(source, ops).unwrap_err()
    }

    fn edit(id: &str, edit: CardEdit) -> CanvasOp {
        CanvasOp::Edit {
            id: id.into(),
            edit,
        }
    }

    fn shift(ids: &[&str], dx: f64, dy: f64) -> CanvasOp {
        CanvasOp::Move {
            ids: ids.iter().map(|id| id.to_string()).collect(),
            dx,
            dy,
        }
    }

    fn node(id: &str, kind: NodeKind, bounds: [f64; 4]) -> NewNode {
        let [x, y, width, height] = bounds;
        NewNode {
            id: id.into(),
            kind,
            x,
            y,
            width,
            height,
            color: None,
        }
    }

    fn text_node(id: &str, text: &str, bounds: [f64; 4]) -> NewNode {
        node(
            id,
            NodeKind::Text {
                text: text.into(),
                size: None,
            },
            bounds,
        )
    }

    fn add(node: NewNode) -> CanvasOp {
        CanvasOp::Add { node }
    }

    fn new_node() -> CanvasOp {
        add(text_node("n", "New", [10.0, -20.0, 120.0, 60.5]))
    }

    fn remove(id: &str) -> CanvasOp {
        CanvasOp::Remove { id: id.into() }
    }

    fn edge(id: &str, from: &str, to: &str) -> NewEdge {
        NewEdge {
            id: id.into(),
            from_node: from.into(),
            to_node: to.into(),
            from_side: None,
            to_side: None,
            from_end: None,
            to_end: None,
            label: None,
            color: None,
        }
    }

    fn connect(id: &str, from: &str, to: &str) -> CanvasOp {
        CanvasOp::Connect {
            edge: edge(id, from, to),
        }
    }

    fn disconnect(id: &str) -> CanvasOp {
        CanvasOp::Disconnect { id: id.into() }
    }

    #[test]
    fn edits_and_moves_change_only_values_in_compact_and_indented_files() {
        for layout in [compact, indented] {
            let source = layout(&[N_A, N_B, N_C], &[E_1]);
            let changed = after(
                &source,
                &[edit(
                    "a",
                    CardEdit {
                        x: Some(-7.25),
                        height: Some(80.0),
                        text: Some("Line\none".into()),
                        ..CardEdit::default()
                    },
                )],
            );
            let card = N_A
                .replace("\"A\"", "\"Line\\none\"")
                .replace("\"x\":0", "\"x\":-7.25")
                .replace("\"height\":50", "\"height\":80");
            assert_eq!(changed, layout(&[&card, N_B, N_C], &[E_1]));

            let moved = after(&source, &[shift(&["a", "c"], 15.0, -5.0)]);
            let a = N_A.replace("\"x\":0,\"y\":0", "\"x\":15,\"y\":-5");
            let c = N_C.replace("\"x\":400,\"y\":0", "\"x\":415,\"y\":-5");
            assert_eq!(moved, layout(&[&a, N_B, &c], &[E_1]));
            // Only one coordinate changes when the other offset is zero.
            let across = after(&source, &[shift(&["b"], 0.0, 2.5)]);
            let b = N_B.replace("\"y\":0", "\"y\":2.5");
            assert_eq!(across, layout(&[N_A, &b, N_C], &[E_1]));
        }
    }

    #[test]
    fn a_group_moves_with_nested_groups_and_nodes_entirely_inside() {
        let nodes = [
            r#"{"id":"g","type":"group","label":"Outer","x":0,"y":0,"width":500,"height":500}"#,
            r#"{"id":"h","type":"group","x":50,"y":50,"width":200,"height":200}"#,
            r#"{"id":"in-h","type":"text","text":"","x":60,"y":60,"width":50,"height":50}"#,
            r#"{"id":"edge-of-h","type":"text","text":"","x":240,"y":60,"width":50,"height":50}"#,
            r#"{"id":"in-g","type":"text","text":"","x":300,"y":300,"width":200,"height":200}"#,
            r#"{"id":"partly","type":"text","text":"","x":450,"y":450,"width":100,"height":100}"#,
            r#"{"id":"far","type":"text","text":"","x":1000,"y":1000,"width":10,"height":10}"#,
            r#"{"id":"unplaced","type":"text","text":""}"#,
        ];
        let source = indented(&nodes, &[]);
        let moved_by = |text: &str| -> Vec<String> {
            let value: serde_json::Value = serde_json::from_str(text).unwrap();
            let before: serde_json::Value = serde_json::from_str(&source).unwrap();
            value["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .zip(before["nodes"].as_array().unwrap())
                .filter(|(now, was)| now != was)
                .map(|(now, was)| {
                    assert_eq!(now["x"].as_f64().unwrap(), was["x"].as_f64().unwrap() + 5.0);
                    assert_eq!(now["y"].as_f64().unwrap(), was["y"].as_f64().unwrap() - 3.0);
                    now["id"].as_str().unwrap().to_owned()
                })
                .collect()
        };
        // The outer group takes the nested group, its contents, and every
        // node entirely inside; a node partly inside stays.
        let outer = after(&source, &[shift(&["g"], 5.0, -3.0)]);
        assert_eq!(moved_by(&outer), ["g", "h", "in-h", "edge-of-h", "in-g"]);
        // The nested group takes only what lies entirely inside it.
        let nested = after(&source, &[shift(&["h"], 5.0, -3.0)]);
        assert_eq!(moved_by(&nested), ["h", "in-h"]);
        // A node reached twice (listed and inside a listed group) moves once.
        let twice = after(&source, &[shift(&["in-h", "h", "g", "h"], 5.0, -3.0)]);
        assert_eq!(moved_by(&twice), ["g", "h", "in-h", "edge-of-h", "in-g"]);
        // Only the position values change.
        assert_eq!(
            nested,
            source
                .replace("\"x\":50,\"y\":50", "\"x\":55,\"y\":47")
                .replace("\"x\":60,\"y\":60", "\"x\":65,\"y\":57")
        );
    }

    #[test]
    fn an_added_node_is_written_in_the_files_layout() {
        for layout in [compact, indented] {
            let source = layout(&[N_A, N_B], &[E_1]);
            assert_eq!(
                after(&source, &[new_node()]),
                layout(&[N_A, N_B, NEW], &[E_1])
            );
            let single = layout(&[N_A], &[]);
            assert_eq!(after(&single, &[new_node()]), layout(&[N_A, NEW], &[]));
        }
        // Each type with its fields, and colors.
        let source = compact(&[N_A], &[]);
        let mut file = node(
            "f",
            NodeKind::File {
                file: "Notes/Café.md".into(),
                subpath: Some("#Plan".into()),
            },
            [1.0, 2.0, 3.0, 4.0],
        );
        file.color = Some("#00ff7A".into());
        let link = node(
            "l",
            NodeKind::Link {
                url: "https://example.org/?q=\"x\"".into(),
            },
            [0.0, 0.0, 1.0, 1.0],
        );
        let mut group = node(
            "g",
            NodeKind::Group {
                label: Some("Plant".into()),
            },
            [-10.0, -10.0, 900.0, 600.0],
        );
        group.color = Some("4".into());
        let bare = node("h", NodeKind::Group { label: None }, [0.0, 0.0, 1.0, 1.0]);
        assert_eq!(
            after(&source, &[add(file), add(link), add(group), add(bare)]),
            compact(
                &[
                    N_A,
                    r##"{"id":"f","type":"file","file":"Notes/Café.md","subpath":"#Plan","x":1,"y":2,"width":3,"height":4,"color":"#00ff7A"}"##,
                    r#"{"id":"l","type":"link","url":"https://example.org/?q=\"x\"","x":0,"y":0,"width":1,"height":1}"#,
                    r#"{"id":"g","type":"group","label":"Plant","x":-10,"y":-10,"width":900,"height":600,"color":"4"}"#,
                    r#"{"id":"h","type":"group","x":0,"y":0,"width":1,"height":1}"#,
                ],
                &[]
            )
        );
    }

    #[test]
    fn an_added_node_copies_spaced_and_multiline_entries() {
        // Spaces after commas and colons, on one line.
        let source = "{ \"nodes\": [ {\"id\": \"a\", \"type\": \"text\", \"text\": \"A\"} ] }";
        assert_eq!(
            after(source, &[new_node()]),
            "{ \"nodes\": [ {\"id\": \"a\", \"type\": \"text\", \"text\": \"A\"}, {\"id\": \"n\", \"type\": \"text\", \"text\": \"New\", \"x\": 10, \"y\": -20, \"width\": 120, \"height\": 60.5} ] }"
        );
        // One member per line, two spaces, CRLF (as JSON.stringify writes,
        // with Windows line endings).
        let source = "{\r\n  \"nodes\": [\r\n    {\r\n      \"id\": \"a\",\r\n      \"type\": \"group\"\r\n    }\r\n  ]\r\n}";
        assert_eq!(
            after(source, &[new_node(), connect("e", "a", "n")]),
            "{\r\n  \"nodes\": [\r\n    {\r\n      \"id\": \"a\",\r\n      \"type\": \"group\"\r\n    },\r\n    {\r\n      \"id\": \"n\",\r\n      \"type\": \"text\",\r\n      \"text\": \"New\",\r\n      \"x\": 10,\r\n      \"y\": -20,\r\n      \"width\": 120,\r\n      \"height\": 60.5\r\n    }\r\n  ],\r\n  \"edges\": [\r\n    {\r\n      \"id\": \"e\",\r\n      \"fromNode\": \"a\",\r\n      \"toNode\": \"n\"\r\n    }\r\n  ]\r\n}"
        );
    }

    #[test]
    fn an_empty_node_list_takes_a_compact_entry() {
        assert_eq!(
            after("{\"nodes\":[ ],\"edges\":[]}", &[new_node()]),
            format!("{{\"nodes\":[{NEW}],\"edges\":[]}}")
        );
        assert_eq!(
            after(&indented(&[], &[]), &[new_node()]),
            format!("{{\n\t\"nodes\":[{NEW}],\n\t\"edges\":[]\n}}\n")
        );
    }

    #[test]
    fn removal_takes_the_node_its_edges_and_one_separator() {
        for layout in [compact, indented] {
            let source = layout(&[N_A, N_B, N_C], &[E_1, E_2]);
            assert_eq!(after(&source, &[remove("a")]), layout(&[N_B, N_C], &[E_2]));
            assert_eq!(after(&source, &[remove("b")]), layout(&[N_A, N_C], &[]));
            assert_eq!(after(&source, &[remove("c")]), layout(&[N_A, N_B], &[E_1]));
            let only = layout(&[N_A], &[r#"{"id":"loop","fromNode":"a","toNode":"a"}"#]);
            assert_eq!(after(&only, &[remove("a")]), layout(&[], &[]));
        }
        // Spaced lists keep their spacing; runs of edges go together.
        let source = "{\"nodes\": [ {\"id\":\"a\"} , {\"id\":\"b\"}, {\"id\":\"c\"} ], \"edges\": [ {\"id\":\"1\",\"fromNode\":\"b\",\"toNode\":\"a\"}, {\"id\":\"2\",\"fromNode\":\"b\",\"toNode\":\"c\"}, {\"id\":\"3\",\"fromNode\":\"a\",\"toNode\":\"c\"}, {\"id\":\"4\",\"fromNode\":\"c\",\"toNode\":\"b\"} ]}";
        assert_eq!(
            after(source, &[remove("b")]),
            "{\"nodes\": [ {\"id\":\"a\"} , {\"id\":\"c\"} ], \"edges\": [ {\"id\":\"3\",\"fromNode\":\"a\",\"toNode\":\"c\"} ]}"
        );
        assert_eq!(
            after(source, &[remove("a")]),
            "{\"nodes\": [ {\"id\":\"b\"}, {\"id\":\"c\"} ], \"edges\": [ {\"id\":\"2\",\"fromNode\":\"b\",\"toNode\":\"c\"}, {\"id\":\"4\",\"fromNode\":\"c\",\"toNode\":\"b\"} ]}"
        );
        // Without an edge list only the node goes.
        assert_eq!(
            after("{\"nodes\":[{\"id\":\"a\"}]}", &[remove("a")]),
            "{\"nodes\":[]}"
        );
    }

    #[test]
    fn edges_are_connected_and_disconnected_in_the_files_layout() {
        for layout in [compact, indented] {
            let source = layout(&[N_A, N_B, N_C], &[E_1]);
            let mut full = edge("e3", "c", "a");
            full.from_side = Some(Side::Bottom);
            full.to_side = Some(Side::Top);
            full.from_end = Some(EdgeEnd::Arrow);
            full.to_end = Some(EdgeEnd::Plain);
            full.label = Some("feeds \"A\"".into());
            full.color = Some("2".into());
            let written = r#"{"id":"e3","fromNode":"c","fromSide":"bottom","fromEnd":"arrow","toNode":"a","toSide":"top","toEnd":"none","color":"2","label":"feeds \"A\""}"#;
            assert_eq!(
                after(&source, &[CanvasOp::Connect { edge: full }]),
                layout(&[N_A, N_B, N_C], &[E_1, written])
            );
            // The first edge of an empty list is laid out like the nodes.
            let empty = layout(&[N_A, N_B], &[]);
            assert_eq!(
                after(&empty, &[connect("e1", "a", "b")]),
                layout(&[N_A, N_B], &[E_1])
            );
            let two = layout(&[N_A, N_B, N_C], &[E_1, E_2]);
            assert_eq!(
                after(&two, &[disconnect("e1")]),
                layout(&[N_A, N_B, N_C], &[E_2])
            );
            assert_eq!(
                after(&two, &[disconnect("e2")]),
                layout(&[N_A, N_B, N_C], &[E_1])
            );
            assert_eq!(
                after(&two, &[disconnect("e1"), disconnect("e2")]),
                layout(&[N_A, N_B, N_C], &[])
            );
        }
        let e_3 = r#"{"id":"e3","fromNode":"c","toNode":"a"}"#;
        let three = compact(&[N_A, N_B, N_C], &[E_1, E_2, e_3]);
        assert_eq!(
            after(&three, &[disconnect("e2")]),
            compact(&[N_A, N_B, N_C], &[E_1, e_3])
        );
    }

    #[test]
    fn a_missing_edge_list_is_added_after_the_nodes() {
        assert_eq!(
            after(
                &format!("{{\"nodes\":[{N_A},{N_B}],\"x-app\":1}}"),
                &[connect("e1", "a", "b")]
            ),
            format!("{{\"nodes\":[{N_A},{N_B}],\"edges\":[{E_1}],\"x-app\":1}}")
        );
        let source =
            format!("{BOM}{{\r\n\t\"nodes\":[\r\n\t\t{N_A},\r\n\t\t{N_B}\r\n\t]\r\n}}\r\n");
        assert_eq!(
            after(&source, &[connect("e1", "a", "b")]),
            format!(
                "{BOM}{{\r\n\t\"nodes\":[\r\n\t\t{N_A},\r\n\t\t{N_B}\r\n\t],\r\n\t\"edges\":[\r\n\t\t{E_1}\r\n\t]\r\n}}\r\n"
            )
        );
        let spaced = format!("{{ \"nodes\" : [{N_A}], \"meta\": {{}} }}");
        assert_eq!(
            after(&spaced, &[connect("e1", "a", "a")]),
            format!(
                "{{ \"nodes\" : [{N_A}], \"edges\" : [{}], \"meta\": {{}} }}",
                r#"{"id":"e1","fromNode":"a","toNode":"a"}"#
            )
        );
    }

    fn edge_edit(id: &str, label: Option<Option<&str>>, color: Option<Option<&str>>) -> CanvasOp {
        CanvasOp::EdgeEdit {
            id: id.into(),
            label: label.map(|label| label.map(str::to_owned)),
            color: color.map(|color| color.map(str::to_owned)),
        }
    }

    /// `object` with one more member, written last.
    fn with_member(object: &str, member: &str) -> String {
        object.replacen('}', &format!(",{member}}}"), 1)
    }

    #[test]
    fn a_card_color_is_set_changed_and_removed_in_both_layouts() {
        let set = |color: Option<Option<&str>>| {
            edit(
                "a",
                CardEdit {
                    color: color.map(|color| color.map(str::to_owned)),
                    ..CardEdit::default()
                },
            )
        };
        for layout in [compact, indented] {
            let source = layout(&[N_A, N_B], &[E_1]);
            let colored = |color: &str| {
                layout(
                    &[&with_member(N_A, &format!("\"color\":\"{color}\"")), N_B],
                    &[E_1],
                )
            };
            let one = after(&source, &[set(Some(Some("1")))]);
            assert_eq!(one, colored("1"));
            let four = after(&one, &[set(Some(Some("4")))]);
            assert_eq!(four, colored("4"));
            assert_eq!(after(&four, &[set(Some(None))]), source);
            // A color that is not last goes with its own separator.
            let first = layout(
                &[
                    r#"{"color":"2","id":"a","type":"text","text":"A","x":0,"y":0,"width":100,"height":50}"#,
                    N_B,
                ],
                &[E_1],
            );
            assert_eq!(
                after(&first, &[set(Some(None))]),
                layout(&[N_A, N_B], &[E_1])
            );
            // Removing an absent color changes nothing.
            assert_eq!(plan_changes(&source, &[set(Some(None))]).unwrap(), None);
        }
        assert_eq!(
            failure(&compact(&[N_A], &[]), &[set(Some(Some("9")))]),
            CanvasError::InvalidValue("color")
        );
        assert_eq!(
            failure(&compact(&[N_A], &[]), &[set(Some(Some("#ABC")))]),
            CanvasError::InvalidValue("color")
        );
        assert_eq!(
            failure(&compact(&[N_A], &[]), &[set(Some(Some("#GGGGGG")))]),
            CanvasError::InvalidValue("color")
        );
        assert!(plan_changes(&compact(&[N_A], &[]), &[set(Some(Some("#AABBCC")))]).is_ok());
    }

    #[test]
    fn a_text_size_is_added_set_and_removed_and_every_other_byte_stays() {
        let strange =
            r#"{"id":"s","type":"sticker","x":0,"y":0,"width":9,"height":9,"pack":{"n":[1,2]}}"#;
        let ops = |json: &str| {
            serde_json::from_str::<ChangeRequest>(json)
                .unwrap()
                .into_ops()
                .unwrap()
        };
        for layout in [compact, indented] {
            let source = layout(&[N_A, strange], &[E_1]);
            let large = after(
                &source,
                &ops(r#"{"ops":[{"op":"edit","id":"a","textSize":"large"}]}"#),
            );
            assert_eq!(
                large,
                layout(
                    &[&with_member(N_A, r#""textSize":"large""#), strange],
                    &[E_1]
                )
            );
            // Another change of the card leaves the size alone, and `null` takes it out.
            let same = ops(r#"{"ops":[{"op":"edit","id":"a","x":0}]}"#);
            assert_eq!(plan_changes(&large, &same).unwrap(), None);
            let usual = ops(r#"{"ops":[{"op":"edit","id":"a","textSize":null}]}"#);
            assert_eq!(after(&large, &usual), source);
        }
        let added = after(
            &compact(&[strange], &[]),
            &ops(
                r#"{"ops":[{"op":"add","node":{"id":"n","type":"text","text":"Hi","textSize":"large","x":0,"y":0,"width":10,"height":10}}]}"#,
            ),
        );
        assert!(added.contains(strange), "{added}");
        assert!(
            added.contains(r#""text":"Hi","textSize":"large","x":0"#),
            "{added}"
        );
        // Only text cards have it.
        assert_eq!(
            failure(
                &compact(&[strange], &[]),
                &ops(r#"{"ops":[{"op":"edit","id":"s","textSize":"large"}]}"#)
            ),
            CanvasError::NotATextCard("s".into())
        );
    }

    #[test]
    fn a_color_removed_from_a_card_with_tab_layout_keeps_the_other_bytes() {
        let colored = patched(
            CANVAS,
            &edit_card(
                CANVAS,
                "a",
                &CardEdit {
                    color: Some(Some("2".into())),
                    ..CardEdit::default()
                },
            )
            .unwrap()
            .unwrap(),
        );
        assert_eq!(
            colored,
            CANVAS.replacen(
                "\"extra\":{\"keep\":[1,2]}}",
                "\"extra\":{\"keep\":[1,2]},\"color\":\"2\"}",
                1
            )
        );
        let removed = patched(
            &colored,
            &edit_card(
                &colored,
                "a",
                &CardEdit {
                    color: Some(None),
                    ..CardEdit::default()
                },
            )
            .unwrap()
            .unwrap(),
        );
        assert_eq!(removed, CANVAS);
    }

    #[test]
    fn an_edge_label_and_color_are_set_changed_and_removed_in_both_layouts() {
        const LABELED: &str = r#"{"id":"e3","label":"mid","fromNode":"a","toNode":"b"}"#;
        for layout in [compact, indented] {
            let source = layout(&[N_A, N_B], &[E_1]);
            let labeled = after(&source, &[edge_edit("e1", Some(Some("check")), None)]);
            assert_eq!(
                labeled,
                layout(&[N_A, N_B], &[&with_member(E_1, "\"label\":\"check\"")])
            );
            let colored = after(&labeled, &[edge_edit("e1", None, Some(Some("#AABBCC")))]);
            assert_eq!(
                colored,
                layout(
                    &[N_A, N_B],
                    &[&with_member(
                        E_1,
                        "\"label\":\"check\",\"color\":\"#AABBCC\""
                    )]
                )
            );
            let relabeled = after(&colored, &[edge_edit("e1", Some(Some("done")), None)]);
            assert_eq!(
                relabeled,
                layout(
                    &[N_A, N_B],
                    &[&with_member(
                        E_1,
                        "\"label\":\"done\",\"color\":\"#AABBCC\""
                    )]
                )
            );
            let uncolored = after(&relabeled, &[edge_edit("e1", None, Some(None))]);
            assert_eq!(
                uncolored,
                layout(&[N_A, N_B], &[&with_member(E_1, "\"label\":\"done\"")])
            );
            assert_eq!(
                after(&uncolored, &[edge_edit("e1", Some(None), None)]),
                source
            );
            // A label that is not last goes with its own separator.
            let middle = layout(&[N_A, N_B], &[LABELED]);
            assert_eq!(
                after(&middle, &[edge_edit("e3", Some(None), None)]),
                layout(&[N_A, N_B], &[r#"{"id":"e3","fromNode":"a","toNode":"b"}"#])
            );
            // Removing what is not there changes nothing.
            assert_eq!(
                plan_changes(&source, &[edge_edit("e1", Some(None), Some(None))]).unwrap(),
                None
            );
            assert_eq!(
                plan_changes(&source, &[edge_edit("e1", None, None)]).unwrap(),
                None
            );
        }
        assert_eq!(
            failure(
                &compact(&[N_A, N_B], &[E_1]),
                &[edge_edit("e1", None, Some(Some("7")))]
            ),
            CanvasError::InvalidValue("color")
        );
        assert_eq!(
            failure(
                &compact(&[N_A, N_B], &[E_1]),
                &[edge_edit("zz", Some(Some("x")), None)]
            ),
            CanvasError::EdgeNotFound("zz".into())
        );
        assert_eq!(
            failure(
                &compact(&[N_A, N_B], &[]),
                &[edge_edit("e1", Some(Some("x")), None)]
            ),
            CanvasError::EdgeNotFound("e1".into())
        );
    }

    #[test]
    fn the_json_form_tells_null_from_absent() {
        let card_color = |json: &str| match serde_json::from_str::<Change>(json)
            .unwrap()
            .into_op()
            .unwrap()
        {
            CanvasOp::Edit { edit, .. } => edit.color,
            other => panic!("{other:?}"),
        };
        assert_eq!(card_color(r#"{"op":"edit","id":"a","x":1}"#), None);
        assert_eq!(
            card_color(r#"{"op":"edit","id":"a","color":null}"#),
            Some(None)
        );
        assert_eq!(
            card_color(r#"{"op":"edit","id":"a","color":"4"}"#),
            Some(Some("4".into()))
        );
        let edge = |json: &str| match serde_json::from_str::<Change>(json)
            .unwrap()
            .into_op()
            .unwrap()
        {
            CanvasOp::EdgeEdit { label, color, .. } => (label, color),
            other => panic!("{other:?}"),
        };
        assert_eq!(edge(r#"{"op":"edit_edge","id":"e"}"#), (None, None));
        assert_eq!(
            edge(r#"{"op":"edit_edge","id":"e","label":null,"color":"2"}"#),
            (Some(None), Some(Some("2".into())))
        );
        assert_eq!(
            edge(r#"{"op":"edit_edge","id":"e","label":"check"}"#),
            (Some(Some("check".into())), None)
        );
        // Through the whole request too, as the apps and MCP send it.
        let source = compact(&[N_A, N_B], &[E_1]);
        let request = r#"{"ops":[{"op":"edit_edge","id":"e1","label":"check"}]}"#;
        assert!(canvas_changes_json(&source, request).contains("\"replacement\""));
    }

    #[test]
    fn a_reconnected_edge_keeps_everything_but_the_moved_end() {
        const FULL: &str = r##"{"x-first":[1, 2],"id":"e9","fromNode":"a","fromSide":"right","fromEnd":"arrow","toNode":"b","toSide":"left","toEnd":"none","color":"#A0B1C2","label":"why \u00e9","x-last":{"k":null}}"##;
        let reconnect =
            |id: &str, end: EdgeTip, node: &str, side: Option<Side>| CanvasOp::Reconnect {
                id: id.into(),
                end,
                node: node.into(),
                side,
            };
        for layout in [compact, indented] {
            let source = layout(&[N_A, N_B, N_C], &[FULL, E_1]);
            // Each end moves alone; the edge keeps its place, its other
            // members (known or not) and every byte of theirs.
            assert_eq!(
                after(
                    &source,
                    &[reconnect("e9", EdgeTip::To, "c", Some(Side::Top))]
                ),
                source.replacen(
                    r#""toNode":"b","toSide":"left""#,
                    r#""toNode":"c","toSide":"top""#,
                    1
                )
            );
            assert_eq!(
                after(
                    &source,
                    &[reconnect("e9", EdgeTip::From, "c", Some(Side::Bottom))]
                ),
                source.replacen(
                    r#""fromNode":"a","fromSide":"right""#,
                    r#""fromNode":"c","fromSide":"bottom""#,
                    1
                )
            );
            // Another side of the same card changes the side alone.
            assert_eq!(
                after(
                    &source,
                    &[reconnect("e9", EdgeTip::To, "b", Some(Side::Bottom))]
                ),
                source.replacen(r#""toSide":"left""#, r#""toSide":"bottom""#, 1)
            );
            // Without a side, the stored one goes; the other end's stays.
            assert_eq!(
                after(&source, &[reconnect("e9", EdgeTip::To, "c", None)]),
                source.replacen(r#""toNode":"b","toSide":"left""#, r#""toNode":"c""#, 1)
            );
            // The same place again changes nothing.
            assert_eq!(
                plan_changes(
                    &source,
                    &[reconnect("e9", EdgeTip::To, "b", Some(Side::Left))]
                )
                .unwrap(),
                None
            );
            assert_eq!(
                failure(&source, &[reconnect("nope", EdgeTip::To, "c", None)]),
                CanvasError::EdgeNotFound("nope".into())
            );
            assert_eq!(
                failure(&source, &[reconnect("e9", EdgeTip::To, "nope", None)]),
                CanvasError::NodeNotFound("nope".into())
            );
        }
        // As the apps and MCP send it.
        let source = compact(&[N_A, N_B, N_C], &[E_1]);
        let request =
            r#"{"ops":[{"op":"reconnect","id":"e1","end":"to","node":"c","side":"top"}]}"#;
        assert!(canvas_changes_json(&source, request).contains("\"replacement\""));
    }

    #[test]
    fn bytes_outside_the_changes_stay() {
        // BOM, CRLF, unknown fields, unusual key order, escapes.
        let source = "\u{feff}{\r\n\t\"x-app\":{\"v\":[1,2,{\"k\":null}]},\r\n\t\"nodes\":[\r\n\t\t{\"x\":0,\"id\":\"a\",\"y\":0,\"type\":\"text\",\"text\":\"\\u00e9\\/\",\"width\":10,\"height\":10,\"x-z\":true},\r\n\t\t{\"type\":\"group\",\"id\":\"g\",\"x\":-100,\"y\":-100,\"width\":400,\"height\":400,\"styleAttributes\":{}},\r\n\t\t{\"id\":\"b\",\"type\":\"file\",\"file\":\"B.md\",\"x\":500,\"y\":0,\"width\":10,\"height\":10}\r\n\t],\r\n\t\"edges\":[\r\n\t\t{\"toNode\":\"b\",\"id\":\"e\",\"fromNode\":\"a\",\"x-w\":1.5e3}\r\n\t]\r\n}\r\n";
        let ops = [
            shift(&["g"], 1.0, 1.0),
            add(text_node("n", "N", [600.0, 0.0, 10.0, 10.0])),
            connect("e2", "n", "b"),
            disconnect("e"),
        ];
        let changed = after(source, &ops);
        assert_eq!(
            changed,
            "\u{feff}{\r\n\t\"x-app\":{\"v\":[1,2,{\"k\":null}]},\r\n\t\"nodes\":[\r\n\t\t{\"x\":1,\"id\":\"a\",\"y\":1,\"type\":\"text\",\"text\":\"\\u00e9\\/\",\"width\":10,\"height\":10,\"x-z\":true},\r\n\t\t{\"type\":\"group\",\"id\":\"g\",\"x\":-99,\"y\":-99,\"width\":400,\"height\":400,\"styleAttributes\":{}},\r\n\t\t{\"id\":\"b\",\"type\":\"file\",\"file\":\"B.md\",\"x\":500,\"y\":0,\"width\":10,\"height\":10},\r\n\t\t{\"id\":\"n\",\"type\":\"text\",\"text\":\"N\",\"x\":600,\"y\":0,\"width\":10,\"height\":10}\r\n\t],\r\n\t\"edges\":[\r\n\t\t{\"id\":\"e2\",\"fromNode\":\"n\",\"toNode\":\"b\"}\r\n\t]\r\n}\r\n"
        );
        // The patch runs from the first changed byte to the last; the
        // bytes around it are the source's.
        let patch = plan_changes(source, &ops).unwrap().unwrap();
        assert!(source[..patch.start].ends_with("{\"x\":"));
        assert_eq!(&source[patch.end..], "}\r\n\t]\r\n}\r\n");
        assert!(changed.starts_with(&source[..patch.start]));
        assert!(changed.ends_with(&source[patch.end..]));
    }

    #[test]
    fn a_patch_never_splits_a_character() {
        let source = compact(&[r#"{"id":"a","type":"text","text":"Pumpé"}"#], &[]);
        let patch = plan_changes(
            &source,
            &[edit(
                "a",
                CardEdit {
                    text: Some("Pumpê".into()),
                    ..CardEdit::default()
                },
            )],
        )
        .unwrap()
        .unwrap();
        // é and ê share their first UTF-8 byte; the patch starts before it.
        assert_eq!(&source[patch.start..patch.end], "é");
        assert_eq!(patch.replacement, "ê");
        let shared_tail = difference("aé", "bé").unwrap();
        assert_eq!((shared_tail.start, shared_tail.end), (0, 1));
        let grown = difference("x😀", "x😀😀").unwrap();
        assert_eq!(grown.replacement, "😀");
        assert_eq!(grown.start, grown.end);
    }

    #[test]
    fn later_operations_see_earlier_ones() {
        let source = indented(&[N_A], &[]);
        let ops = [
            new_node(),
            connect("e", "a", "n"),
            edit(
                "n",
                CardEdit {
                    text: Some("Renamed".into()),
                    ..CardEdit::default()
                },
            ),
            shift(&["n"], -10.0, 20.0),
        ];
        let new = NEW
            .replace("\"New\"", "\"Renamed\"")
            .replace("\"x\":10,\"y\":-20", "\"x\":0,\"y\":0");
        assert_eq!(
            after(&source, &ops),
            indented(&[N_A, &new], &[r#"{"id":"e","fromNode":"a","toNode":"n"}"#])
        );
        assert_eq!(
            failure(&source, &[new_node(), remove("n"), connect("e", "a", "n")]),
            CanvasError::NodeNotFound("n".into())
        );
        assert_eq!(
            failure(&source, &[new_node(), new_node()]),
            CanvasError::DuplicateId("n".into())
        );
        assert_eq!(
            failure(
                &source,
                &[connect("e", "a", "a"), disconnect("e"), disconnect("e")]
            ),
            CanvasError::EdgeNotFound("e".into())
        );
        // Removing a node takes the edges added to it before.
        assert_eq!(
            after(&source, &[new_node(), connect("e", "n", "a"), remove("n")]),
            indented(&[N_A], &[])
        );
    }

    #[test]
    fn nothing_changed_is_none() {
        let source = indented(&[N_A, N_B], &[E_1]);
        assert_eq!(plan_changes(&source, &[]), Ok(None));
        assert_eq!(
            plan_changes(&source, &[shift(&["a", "b"], 0.0, 0.0)]),
            Ok(None)
        );
        let same = CardEdit {
            x: Some(0.0),
            width: Some(100.0),
            text: Some("A".into()),
            ..CardEdit::default()
        };
        assert_eq!(plan_changes(&source, &[edit("a", same)]), Ok(None));
        assert_eq!(plan_changes(&source, &[new_node(), remove("n")]), Ok(None));
        assert_eq!(
            plan_changes(&source, &[connect("e2", "b", "a"), disconnect("e2")]),
            Ok(None)
        );
        assert_eq!(
            plan_changes(
                &source,
                &[shift(&["a"], 4.0, 0.0), shift(&["a"], -4.0, 0.0)]
            ),
            Ok(None)
        );
        assert_eq!(canvas_changes_json(&source, "{\"ops\":[]}"), "null");
    }

    #[test]
    fn duplicate_ids_are_refused_across_nodes_and_edges() {
        let source = compact(&[N_A, N_B], &[E_1]);
        for id in ["a", "e1"] {
            assert_eq!(
                failure(&source, &[add(text_node(id, "", [0.0, 0.0, 1.0, 1.0]))]),
                CanvasError::DuplicateId(id.into())
            );
            assert_eq!(
                failure(&source, &[connect(id, "a", "b")]),
                CanvasError::DuplicateId(id.into())
            );
        }
    }

    #[test]
    fn every_error_is_named() {
        let source = compact(&[N_A, N_B], &[E_1]);
        let invalid = |op: CanvasOp| failure(&source, &[op]);
        assert_eq!(failure("{\"nodes\":[", &[]), CanvasError::NotJson(10));
        assert_eq!(failure("[]", &[new_node()]), CanvasError::NotACanvas);
        assert_eq!(failure("{\"edges\":[]}", &[]), CanvasError::NotACanvas);
        assert_eq!(failure("{\"nodes\":{}}", &[]), CanvasError::NotACanvas);
        // An edges value that is not a list is not a canvas for edge work.
        let odd = "{\"nodes\":[{\"id\":\"a\"}],\"edges\":7}";
        assert_eq!(
            failure(odd, &[connect("e", "a", "a")]),
            CanvasError::NotACanvas
        );
        assert_eq!(failure(odd, &[disconnect("e")]), CanvasError::NotACanvas);
        assert_eq!(failure(odd, &[remove("a")]), CanvasError::NotACanvas);
        assert_eq!(failure(odd, &[new_node()]), CanvasError::NotACanvas);
        // A node without a position cannot be moved.
        assert_eq!(
            failure(odd, &[shift(&["a"], 1.0, 1.0)]),
            CanvasError::InvalidValue("x")
        );

        for op in [
            edit("zz", CardEdit::default()),
            shift(&["a", "zz"], 1.0, 1.0),
            remove("zz"),
            connect("e", "zz", "a"),
            connect("e", "a", "zz"),
        ] {
            assert_eq!(invalid(op), CanvasError::NodeNotFound("zz".into()));
        }
        assert_eq!(
            invalid(edit(
                "b",
                CardEdit {
                    text: Some("x".into()),
                    ..CardEdit::default()
                }
            )),
            CanvasError::NotATextCard("b".into())
        );
        assert_eq!(
            invalid(disconnect("zz")),
            CanvasError::EdgeNotFound("zz".into())
        );
        assert_eq!(
            failure(&format!("{{\"nodes\":[{N_A}]}}"), &[disconnect("e1")]),
            CanvasError::EdgeNotFound("e1".into())
        );

        let value = CanvasError::InvalidValue;
        assert_eq!(invalid(shift(&["a"], f64::NAN, 0.0)), value("dx"));
        assert_eq!(invalid(shift(&["a"], 0.0, f64::INFINITY)), value("dy"));
        // A move past the largest number.
        let far = shift(&["a"], f64::MAX, 0.0);
        assert_eq!(failure(&source, &[far.clone(), far]), value("x"));
        let unit = [0.0, 0.0, 1.0, 1.0];
        let colored = |color: &str| NewNode {
            color: Some(color.into()),
            ..text_node("n", "", unit)
        };
        let bad_nodes = [
            (text_node("", "", unit), "id"),
            (text_node("n", "", [f64::NAN, 0.0, 1.0, 1.0]), "x"),
            (text_node("n", "", [0.0, f64::NEG_INFINITY, 1.0, 1.0]), "y"),
            (text_node("n", "", [0.0, 0.0, 0.5, 1.0]), "width"),
            (text_node("n", "", [0.0, 0.0, 1.0, f64::NAN]), "height"),
            (colored("7"), "color"),
            (colored("#12345"), "color"),
            (colored("#12345G"), "color"),
            (
                node(
                    "n",
                    NodeKind::File {
                        file: String::new(),
                        subpath: None,
                    },
                    unit,
                ),
                "file",
            ),
            (
                node(
                    "n",
                    NodeKind::File {
                        file: "B.md".into(),
                        subpath: Some("Plan".into()),
                    },
                    unit,
                ),
                "subpath",
            ),
            (
                node("n", NodeKind::Link { url: String::new() }, unit),
                "url",
            ),
        ];
        for (node, field) in bad_nodes {
            assert_eq!(invalid(add(node)), value(field));
        }
        assert_eq!(invalid(connect("", "a", "b")), value("id"));
        let mut red = edge("e", "a", "b");
        red.color = Some("red".into());
        assert_eq!(invalid(CanvasOp::Connect { edge: red }), value("color"));
        // An error after valid operations stops the whole plan.
        assert_eq!(
            failure(&source, &[new_node(), remove("zz")]),
            CanvasError::NodeNotFound("zz".into())
        );
        for error in [
            CanvasError::NotJson(1),
            CanvasError::NotACanvas,
            CanvasError::NodeNotFound("a".into()),
            value("x"),
            value("width"),
            value("id"),
            value("color"),
            value("subpath"),
            value("url"),
            CanvasError::NotATextCard("a".into()),
            CanvasError::DuplicateId("a".into()),
            CanvasError::EdgeNotFound("a".into()),
        ] {
            assert!(error.to_string().ends_with('.'), "{error}");
        }
        assert_eq!(
            CanvasError::InvalidValue("dx").to_string(),
            "The dx must be a finite number."
        );
        assert_eq!(CanvasError::DuplicateId("a".into()).code(), "duplicate_id");
        assert_eq!(
            CanvasError::EdgeNotFound("a".into()).code(),
            "edge_not_found"
        );
        assert_eq!(
            CanvasError::InvalidRequest(String::new()).code(),
            "invalid_request"
        );
    }

    #[test]
    fn changes_read_from_json() {
        let source = compact(&[N_A, N_B], &[E_1]);
        let request = serde_json::json!({"ops": [
            {"op": "edit", "id": "a", "x": 5, "text": "A2"},
            {"op": "move", "ids": ["b"], "dx": 1, "dy": 0.5},
            {"op": "add", "node": {"id": "l", "type": "link", "url": "https://example.com/",
                "x": 0, "y": 90, "width": 10, "height": 10, "color": "#ABCDEF"}},
            {"op": "connect", "edge": {"id": "e2", "fromNode": "a", "toNode": "l",
                "fromSide": "left", "toEnd": "arrow", "label": "see"}},
            {"op": "disconnect", "id": "e1"},
            {"op": "add", "node": {"id": "f", "type": "file", "file": "F.md", "subpath": "#^b1",
                "x": 0, "y": 0, "width": 1, "height": 1}},
            {"op": "add", "node": {"id": "g", "type": "group", "x": -5, "y": -5,
                "width": 1000, "height": 1000}},
            {"op": "remove", "id": "f"},
        ]});
        let json = canvas_changes_json(&source, &request.to_string());
        let plan: serde_json::Value = serde_json::from_str(&json).unwrap();
        let start = plan["start_byte"].as_u64().unwrap() as usize;
        let end = plan["end_byte"].as_u64().unwrap() as usize;
        let changed = format!(
            "{}{}{}",
            &source[..start],
            plan["replacement"].as_str().unwrap(),
            &source[end..]
        );
        let a = N_A.replace("\"A\",\"x\":0", "\"A2\",\"x\":5");
        let b = N_B.replace("\"x\":200,\"y\":0", "\"x\":201,\"y\":0.5");
        assert_eq!(
            changed,
            compact(
                &[
                    &a,
                    &b,
                    r##"{"id":"l","type":"link","url":"https://example.com/","x":0,"y":90,"width":10,"height":10,"color":"#ABCDEF"}"##,
                    r#"{"id":"g","type":"group","x":-5,"y":-5,"width":1000,"height":1000}"#,
                ],
                &[
                    r#"{"id":"e2","fromNode":"a","fromSide":"left","toNode":"l","toEnd":"arrow","label":"see"}"#
                ]
            )
        );
        assert_eq!(
            canvas_changes_json(&source, r#"{"ops":[{"op":"remove","id":"zz"}]}"#),
            "{\"error\":\"node_not_found\",\"message\":\"The card zz is no longer on the canvas.\"}"
        );
        // Text that is not a request of this form.
        for request in [
            "",
            "{}",
            r#"{"ops":{}}"#,
            r#"{"ops":[{"op":"rotate","id":"a"}]}"#,
            r#"{"ops":[{"op":"edit","id":"a","colour":"1"}]}"#,
            r#"{"ops":[{"op":"move","ids":["a"],"dx":1}]}"#,
            r#"{"ops":[],"extra":1}"#,
            r#"{"ops":[{"op":"connect","edge":{"id":"e","fromNode":"a","toNode":"b","fromSide":"middle"}}]}"#,
            r#"{"ops":[{"op":"connect","edge":{"id":"e","from_node":"a","toNode":"b"}}]}"#,
            r#"{"ops":[{"op":"add","node":{"id":"n","type":"card","x":0,"y":0,"width":1,"height":1}}]}"#,
        ] {
            let answer: serde_json::Value =
                serde_json::from_str(&canvas_changes_json(&source, request)).unwrap();
            assert_eq!(answer["error"], "invalid_request", "{request}: {answer}");
            assert!(
                answer["message"]
                    .as_str()
                    .unwrap()
                    .starts_with("The canvas change request is not valid: "),
                "{answer}"
            );
        }
        // Node fields that do not fit the node's type.
        for (node, field) in [
            (
                r#"{"id":"n","type":"text","x":0,"y":0,"width":1,"height":1}"#,
                "text",
            ),
            (
                r#"{"id":"n","type":"text","text":"","url":"u","x":0,"y":0,"width":1,"height":1}"#,
                "url",
            ),
            (
                r#"{"id":"n","type":"file","x":0,"y":0,"width":1,"height":1}"#,
                "file",
            ),
            (
                r#"{"id":"n","type":"link","label":"l","url":"u","x":0,"y":0,"width":1,"height":1}"#,
                "label",
            ),
            (
                r#"{"id":"n","type":"link","x":0,"y":0,"width":1,"height":1}"#,
                "url",
            ),
            (
                r##"{"id":"n","type":"group","subpath":"#a","x":0,"y":0,"width":1,"height":1}"##,
                "subpath",
            ),
            (
                r#"{"id":"n","type":"group","file":"F.md","x":0,"y":0,"width":1,"height":1}"#,
                "file",
            ),
        ] {
            let request = format!(r#"{{"ops":[{{"op":"add","node":{node}}}]}}"#);
            let answer: serde_json::Value =
                serde_json::from_str(&canvas_changes_json(&source, &request)).unwrap();
            assert_eq!(answer["error"], "invalid_value", "{node}");
            assert_eq!(
                answer["message"],
                CanvasError::InvalidValue(field).to_string(),
                "{node}"
            );
        }
        // A request read by the caller gives the same answer.
        let request: ChangeRequest =
            serde_json::from_str(r#"{"ops":[{"op":"move","ids":["a"],"dx":3,"dy":0}]}"#).unwrap();
        let at = source.find("\"x\":0").unwrap() + 4;
        assert_eq!(
            changes_json(&source, request),
            format!(
                "{{\"start_byte\":{at},\"end_byte\":{},\"replacement\":\"3\"}}",
                at + 1
            )
        );
    }

    /// Canvases and operation lists from a seeded generator, checked
    /// against a model that applies the operations to parsed JSON.
    mod generated {
        use super::*;
        use serde_json::{Map, Value as Json, json};

        struct Rng(u64);

        impl Rng {
            fn next(&mut self) -> u64 {
                // xorshift64*
                self.0 ^= self.0 >> 12;
                self.0 ^= self.0 << 25;
                self.0 ^= self.0 >> 27;
                self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
            }

            fn below(&mut self, bound: usize) -> usize {
                (self.next() % bound as u64) as usize
            }

            fn chance(&mut self, percent: usize) -> bool {
                self.below(100) < percent
            }

            fn pick<'a, T>(&mut self, items: &'a [T]) -> &'a T {
                &items[self.below(items.len())]
            }

            fn coordinate(&mut self) -> f64 {
                let value = self.below(81) as f64 * 10.0 - 200.0;
                if self.chance(15) { value + 0.5 } else { value }
            }

            fn size(&mut self, largest: usize) -> f64 {
                (1 + self.below(largest / 10)) as f64 * 10.0
            }
        }

        #[derive(Clone, Copy, Debug)]
        enum Style {
            Compact,
            Obsidian,
            Pretty,
            Spaced,
        }

        fn pairs(members: &[(String, String)], colon: &str) -> Vec<String> {
            members
                .iter()
                .map(|(key, value)| format!("{}{colon}{value}", json_string(key)))
                .collect()
        }

        /// A list entry in a style.
        fn object(style: Style, members: &[(String, String)]) -> String {
            match style {
                Style::Compact | Style::Obsidian => {
                    format!("{{{}}}", pairs(members, ":").join(","))
                }
                Style::Pretty => format!(
                    "{{\n      {}\n    }}",
                    pairs(members, ": ").join(",\n      ")
                ),
                Style::Spaced => format!("{{ {} }}", pairs(members, ": ").join(", ")),
            }
        }

        fn list(style: Style, items: &[String]) -> String {
            if items.is_empty() {
                return match style {
                    Style::Spaced => "[ ]".to_owned(),
                    _ => "[]".to_owned(),
                };
            }
            match style {
                Style::Compact => format!("[{}]", items.join(",")),
                Style::Obsidian => format!("[\n\t\t{}\n\t]", items.join(",\n\t\t")),
                Style::Pretty => format!("[\n    {}\n  ]", items.join(",\n    ")),
                Style::Spaced => format!("[ {} ]", items.join(" , ")),
            }
        }

        fn root(style: Style, members: &[(String, String)]) -> String {
            match style {
                Style::Compact => format!("{{{}}}", pairs(members, ":").join(",")),
                Style::Obsidian => format!("{{\n\t{}\n}}\n", pairs(members, ":").join(",\n\t")),
                Style::Pretty => format!("{{\n  {}\n}}", pairs(members, ": ").join(",\n  ")),
                Style::Spaced => format!("{{ {} }}", pairs(members, " : ").join(", ")),
            }
        }

        /// A color change: a set (some valid, some not), or a removal.
        fn color_change(rng: &mut Rng) -> Option<String> {
            const COLORS: [&str; 4] = ["1", "4", "#ABCDEF", "9"];
            rng.chance(70).then(|| rng.pick(&COLORS).to_string())
        }

        const TEXTS: [&str; 5] = [
            "",
            "Pump",
            "Résumé ☃ 😀",
            "Line \"one\"\nTwo\\",
            "tab\there",
        ];

        fn quoted(text: &str) -> String {
            serde_json::to_string(text).unwrap()
        }

        fn canvas(rng: &mut Rng) -> String {
            let style = *rng.pick(&[
                Style::Compact,
                Style::Obsidian,
                Style::Pretty,
                Style::Spaced,
            ]);
            let mut ids = Vec::new();
            let mut nodes = Vec::new();
            for index in 0..rng.below(7) {
                let id = if rng.chance(10) {
                    format!("ü{index}")
                } else {
                    format!("n{index}")
                };
                ids.push(id.clone());
                let mut members = vec![("id".to_owned(), quoted(&id))];
                let group = rng.chance(30);
                let kind = rng.below(3);
                if group {
                    members.push(("type".into(), quoted("group")));
                    if rng.chance(50) {
                        members.push(("label".into(), quoted(rng.pick(&TEXTS))));
                    }
                } else if kind == 0 {
                    members.push(("type".into(), quoted("text")));
                    members.push(("text".into(), quoted(rng.pick(&TEXTS))));
                } else if kind == 1 {
                    members.push(("type".into(), quoted("file")));
                    members.push(("file".into(), quoted("Notes/Plan.md")));
                } else {
                    members.push(("type".into(), quoted("link")));
                    members.push(("url".into(), quoted("https://example.com/")));
                }
                // A few nodes have no position.
                if !rng.chance(5) {
                    let largest = if group { 600 } else { 200 };
                    members.push(("x".into(), number_text(rng.coordinate())));
                    members.push(("y".into(), number_text(rng.coordinate())));
                    members.push(("width".into(), number_text(rng.size(largest))));
                    members.push(("height".into(), number_text(rng.size(largest))));
                }
                if rng.chance(20) {
                    members.push(("x-plugin".into(), "{\"keep\":[1,\"two\",null]}".into()));
                }
                if rng.chance(20) {
                    let last = members.len() - 1;
                    members.swap(0, last);
                }
                nodes.push(object(style, &members));
            }
            let mut edges = Vec::new();
            if !ids.is_empty() {
                for index in 0..rng.below(5) {
                    let mut members = vec![
                        ("id".to_owned(), quoted(&format!("e{index}"))),
                        ("fromNode".to_owned(), quoted(rng.pick(&ids))),
                        ("toNode".to_owned(), quoted(rng.pick(&ids))),
                    ];
                    if rng.chance(30) {
                        members.push(("fromSide".into(), quoted("right")));
                    }
                    if rng.chance(20) {
                        members.push(("x-weight".into(), "1.5e3".into()));
                    }
                    edges.push(object(style, &members));
                }
            }
            let mut members = vec![("nodes".to_owned(), list(style, &nodes))];
            if rng.chance(80) {
                members.push(("edges".into(), list(style, &edges)));
            }
            if rng.chance(25) {
                let at = rng.below(members.len() + 1);
                members.insert(at, ("x-app".into(), "{\"v\":1}".into()));
            }
            let mut text = root(style, &members);
            if rng.chance(25) {
                text = text.replace('\n', "\r\n");
            }
            if rng.chance(20) {
                text.insert(0, '\u{feff}');
            }
            text
        }

        fn ids_of(list: Option<&Json>) -> Vec<String> {
            list.and_then(Json::as_array)
                .map(|items| {
                    items
                        .iter()
                        .filter_map(|item| item["id"].as_str().map(str::to_owned))
                        .collect()
                })
                .unwrap_or_default()
        }

        /// Mostly an id in use; sometimes a new one or one never used.
        fn an_id(rng: &mut Rng, ids: &[String], fresh: &str) -> String {
            match rng.below(25) {
                0 => fresh.to_owned(),
                1 => "zz".to_owned(),
                _ if ids.is_empty() => fresh.to_owned(),
                _ => rng.pick(ids).clone(),
            }
        }

        fn maybe_bad(rng: &mut Rng, value: f64, bad: f64) -> f64 {
            if rng.chance(2) { bad } else { value }
        }

        fn operation(rng: &mut Rng, doc: &Json, serial: usize) -> CanvasOp {
            let nodes = ids_of(doc.get("nodes"));
            let edges = ids_of(doc.get("edges"));
            let all = [nodes.clone(), edges.clone()].concat();
            let fresh = format!("new{serial}");
            // Mostly operations that can apply: an add when there is no
            // node, a connect when there is no edge.
            let kind = match rng.below(8) {
                0 | 1 | 3 | 4 if nodes.is_empty() => 2,
                5..=7 if edges.is_empty() => 4,
                kind => kind,
            };
            match kind {
                0 => {
                    let id = an_id(rng, &nodes, &fresh);
                    let holds = doc["nodes"].as_array().and_then(|nodes| {
                        nodes.iter().find(|node| node["id"].as_str() == Some(&id))
                    });
                    let words = holds.is_some_and(|node| node["type"] == "text");
                    CanvasOp::Edit {
                        id,
                        edit: CardEdit {
                            x: rng.chance(50).then(|| rng.coordinate()),
                            y: rng.chance(50).then(|| rng.coordinate()),
                            width: rng.chance(30).then(|| maybe_bad(rng, 40.0, 0.0)),
                            height: rng.chance(30).then(|| maybe_bad(rng, 40.0, f64::NAN)),
                            text: rng.chance(15).then(|| rng.pick(&TEXTS).to_string()),
                            text_size: (words && serial.is_multiple_of(3))
                                .then_some((serial.is_multiple_of(2)).then_some(TextSize::Large)),
                            label: (holds.is_some_and(|node| node["type"] == "group")
                                && serial.is_multiple_of(4))
                            .then(|| serial.is_multiple_of(8).then(|| "Shelf \"é\"".to_string())),
                            color: rng.chance(10).then(|| color_change(rng)),
                        },
                    }
                }
                1 => CanvasOp::Move {
                    ids: (0..1 + rng.below(3))
                        .map(|_| an_id(rng, &nodes, &fresh))
                        .collect(),
                    dx: {
                        let dx = rng.coordinate();
                        maybe_bad(rng, dx, f64::INFINITY)
                    },
                    dy: if rng.chance(20) {
                        0.0
                    } else {
                        rng.coordinate()
                    },
                },
                2 => {
                    let kind = match rng.below(4) {
                        0 => NodeKind::Text {
                            text: rng.pick(&TEXTS).to_string(),
                            size: (serial.is_multiple_of(2)).then_some(TextSize::Large),
                        },
                        1 => NodeKind::File {
                            file: if rng.chance(5) {
                                String::new()
                            } else {
                                "F.md".into()
                            },
                            subpath: rng.chance(30).then(|| {
                                if rng.chance(10) {
                                    "Plan".into()
                                } else {
                                    "#Plan".into()
                                }
                            }),
                        },
                        2 => NodeKind::Link {
                            url: "https://example.org/".into(),
                        },
                        _ => NodeKind::Group {
                            label: rng.chance(50).then(|| rng.pick(&TEXTS).to_string()),
                        },
                    };
                    let id = if rng.chance(10) {
                        an_id(rng, &all, &fresh)
                    } else {
                        fresh
                    };
                    let (x, y) = (rng.coordinate(), rng.coordinate());
                    let width = rng.size(600);
                    CanvasOp::Add {
                        node: NewNode {
                            id,
                            kind,
                            x,
                            y: maybe_bad(rng, y, f64::NAN),
                            width: maybe_bad(rng, width, 0.5),
                            height: rng.size(200),
                            color: rng
                                .chance(20)
                                .then(|| rng.pick(&["1", "6", "#a0B1c2", "7", "#abc"]).to_string()),
                        },
                    }
                }
                3 => CanvasOp::Remove {
                    id: an_id(rng, &nodes, &fresh),
                },
                4 => {
                    let id = if rng.chance(10) {
                        an_id(rng, &all, &fresh)
                    } else {
                        fresh.clone()
                    };
                    CanvasOp::Connect {
                        edge: NewEdge {
                            id,
                            from_node: an_id(rng, &nodes, &fresh),
                            to_node: an_id(rng, &nodes, &fresh),
                            from_side: rng.chance(30).then_some(Side::Left),
                            to_side: rng.chance(30).then_some(Side::Bottom),
                            from_end: rng.chance(10).then_some(EdgeEnd::Arrow),
                            to_end: rng.chance(10).then_some(EdgeEnd::Plain),
                            label: rng.chance(20).then(|| rng.pick(&TEXTS).to_string()),
                            color: rng.chance(10).then(|| "3".to_owned()),
                        },
                    }
                }
                6 => CanvasOp::EdgeEdit {
                    id: an_id(rng, &edges, &fresh),
                    label: rng
                        .chance(30)
                        .then(|| rng.chance(70).then(|| rng.pick(&TEXTS).to_string())),
                    color: rng.chance(15).then(|| color_change(rng)),
                },
                7 => CanvasOp::Reconnect {
                    id: an_id(rng, &edges, &fresh),
                    end: if rng.chance(50) {
                        EdgeTip::From
                    } else {
                        EdgeTip::To
                    },
                    node: an_id(rng, &nodes, &fresh),
                    side: rng.chance(70).then_some(Side::Top),
                },
                _ => CanvasOp::Disconnect {
                    id: an_id(rng, &edges, &fresh),
                },
            }
        }

        fn position(list: &[Json], id: &str) -> Option<usize> {
            list.iter().position(|item| item["id"].as_str() == Some(id))
        }

        fn bounds(node: &Json) -> Option<[f64; 4]> {
            Some([
                node.get("x")?.as_f64()?,
                node.get("y")?.as_f64()?,
                node.get("width")?.as_f64()?,
                node.get("height")?.as_f64()?,
            ])
        }

        fn color_ok(color: &Option<String>) -> Result<(), &'static str> {
            match color {
                Some(color) if !valid_color(color) => Err("invalid_value"),
                _ => Ok(()),
            }
        }

        /// The operation applied to parsed JSON, with the planner's checks
        /// in the planner's order.
        fn model(doc: &mut Json, op: &CanvasOp) -> Result<(), &'static str> {
            let in_use = |doc: &Json, id: &str| {
                ids_of(doc.get("nodes")).iter().any(|known| known == id)
                    || ids_of(doc.get("edges")).iter().any(|known| known == id)
            };
            match op {
                CanvasOp::Edit { id, edit } => {
                    let nodes = doc["nodes"].as_array_mut().unwrap();
                    let index = position(nodes, id).ok_or("node_not_found")?;
                    let node = nodes[index].as_object_mut().unwrap();
                    let numbers = [
                        ("x", edit.x),
                        ("y", edit.y),
                        ("width", edit.width),
                        ("height", edit.height),
                    ];
                    for (name, value) in numbers {
                        if let Some(value) = value {
                            let size = name == "width" || name == "height";
                            if !value.is_finite() || (size && value < 1.0) {
                                return Err("invalid_value");
                            }
                        }
                    }
                    if (edit.text.is_some() || edit.text_size.is_some())
                        && node.get("type") != Some(&json!("text"))
                    {
                        return Err("not_a_text_card");
                    }
                    if let Some(Some(color)) = &edit.color {
                        color_ok(&Some(color.clone()))?;
                    }
                    for (name, value) in numbers {
                        if let Some(value) = value {
                            node.insert(name.into(), json!(value));
                        }
                    }
                    if let Some(text) = &edit.text {
                        node.insert("text".into(), json!(text));
                    }
                    match edit.text_size {
                        Some(Some(size)) => {
                            node.insert("textSize".into(), json!(size.name()));
                        }
                        Some(None) => {
                            node.remove("textSize");
                        }
                        None => {}
                    }
                    match &edit.label {
                        Some(Some(label)) => {
                            node.insert("label".into(), json!(label));
                        }
                        Some(None) => {
                            node.remove("label");
                        }
                        None => {}
                    }
                    match &edit.color {
                        Some(Some(color)) => {
                            node.insert("color".into(), json!(color));
                        }
                        Some(None) => {
                            node.remove("color");
                        }
                        None => {}
                    }
                }
                CanvasOp::EdgeEdit { id, label, color } => {
                    let edges = doc
                        .get_mut("edges")
                        .and_then(Json::as_array_mut)
                        .ok_or("edge_not_found")?;
                    let index = position(edges, id).ok_or("edge_not_found")?;
                    let edge = edges[index].as_object_mut().unwrap();
                    if let Some(Some(text)) = color {
                        color_ok(&Some(text.clone()))?;
                    }
                    for (name, value) in [("label", label), ("color", color)] {
                        match value {
                            Some(Some(text)) => {
                                edge.insert(name.into(), json!(text));
                            }
                            Some(None) => {
                                edge.remove(name);
                            }
                            None => {}
                        }
                    }
                }
                CanvasOp::Reconnect {
                    id,
                    end,
                    node,
                    side,
                } => {
                    let known = position(doc["nodes"].as_array().unwrap(), node).is_some();
                    let edges = doc
                        .get_mut("edges")
                        .and_then(Json::as_array_mut)
                        .ok_or("edge_not_found")?;
                    let index = position(edges, id).ok_or("edge_not_found")?;
                    if !known {
                        return Err("node_not_found");
                    }
                    let edge = edges[index].as_object_mut().unwrap();
                    let (node_name, side_name) = match end {
                        EdgeTip::From => ("fromNode", "fromSide"),
                        EdgeTip::To => ("toNode", "toSide"),
                    };
                    edge.insert(node_name.into(), json!(node));
                    match side {
                        Some(side) => {
                            edge.insert(side_name.into(), json!(side.name()));
                        }
                        None => {
                            edge.remove(side_name);
                        }
                    }
                }
                CanvasOp::Move { ids, dx, dy } => {
                    if !dx.is_finite() || !dy.is_finite() {
                        return Err("invalid_value");
                    }
                    let nodes = doc["nodes"].as_array_mut().unwrap();
                    let mut moved = BTreeSet::new();
                    for id in ids {
                        moved.insert(position(nodes, id).ok_or("node_not_found")?);
                    }
                    let is_group = |node: &Json| node["type"] == "group";
                    let mut groups: Vec<usize> = moved
                        .iter()
                        .copied()
                        .filter(|&index| is_group(&nodes[index]))
                        .collect();
                    while let Some(group) = groups.pop() {
                        let Some(outer) = bounds(&nodes[group]) else {
                            continue;
                        };
                        for (index, node) in nodes.iter().enumerate() {
                            if !moved.contains(&index)
                                && bounds(node).is_some_and(|inner| inside(inner, outer))
                            {
                                moved.insert(index);
                                if is_group(node) {
                                    groups.push(index);
                                }
                            }
                        }
                    }
                    for index in moved {
                        let node = &mut nodes[index];
                        let x = node.get("x").and_then(Json::as_f64);
                        let y = node.get("y").and_then(Json::as_f64);
                        let (Some(x), Some(y)) = (x, y) else {
                            return Err("invalid_value");
                        };
                        if !(x + dx).is_finite() || !(y + dy).is_finite() {
                            return Err("invalid_value");
                        }
                        node["x"] = json!(x + dx);
                        node["y"] = json!(y + dy);
                    }
                }
                CanvasOp::Add { node } => {
                    if node.id.is_empty()
                        || !node.x.is_finite()
                        || !node.y.is_finite()
                        || !node.width.is_finite()
                        || node.width < 1.0
                        || !node.height.is_finite()
                        || node.height < 1.0
                    {
                        return Err("invalid_value");
                    }
                    color_ok(&node.color)?;
                    let mut object = Map::new();
                    object.insert("id".into(), json!(node.id));
                    match &node.kind {
                        NodeKind::Text { text, size } => {
                            object.insert("type".into(), json!("text"));
                            object.insert("text".into(), json!(text));
                            if let Some(size) = size {
                                object.insert("textSize".into(), json!(size.name()));
                            }
                        }
                        NodeKind::File { file, subpath } => {
                            if file.is_empty()
                                || subpath.as_ref().is_some_and(|path| !path.starts_with('#'))
                            {
                                return Err("invalid_value");
                            }
                            object.insert("type".into(), json!("file"));
                            object.insert("file".into(), json!(file));
                            if let Some(subpath) = subpath {
                                object.insert("subpath".into(), json!(subpath));
                            }
                        }
                        NodeKind::Link { url } => {
                            object.insert("type".into(), json!("link"));
                            object.insert("url".into(), json!(url));
                        }
                        NodeKind::Group { label } => {
                            object.insert("type".into(), json!("group"));
                            if let Some(label) = label {
                                object.insert("label".into(), json!(label));
                            }
                        }
                    }
                    for (name, value) in [
                        ("x", node.x),
                        ("y", node.y),
                        ("width", node.width),
                        ("height", node.height),
                    ] {
                        object.insert(name.into(), json!(value));
                    }
                    if let Some(color) = &node.color {
                        object.insert("color".into(), json!(color));
                    }
                    if in_use(doc, &node.id) {
                        return Err("duplicate_id");
                    }
                    doc["nodes"]
                        .as_array_mut()
                        .unwrap()
                        .push(Json::Object(object));
                }
                CanvasOp::Remove { id } => {
                    let nodes = doc["nodes"].as_array_mut().unwrap();
                    let index = position(nodes, id).ok_or("node_not_found")?;
                    nodes.remove(index);
                    if let Some(edges) = doc.get_mut("edges").and_then(Json::as_array_mut) {
                        edges.retain(|edge| {
                            edge["fromNode"].as_str() != Some(id)
                                && edge["toNode"].as_str() != Some(id)
                        });
                    }
                }
                CanvasOp::Connect { edge } => {
                    if edge.id.is_empty() {
                        return Err("invalid_value");
                    }
                    color_ok(&edge.color)?;
                    let nodes = ids_of(doc.get("nodes"));
                    if !nodes.contains(&edge.from_node) || !nodes.contains(&edge.to_node) {
                        return Err("node_not_found");
                    }
                    if in_use(doc, &edge.id) {
                        return Err("duplicate_id");
                    }
                    let mut object = Map::new();
                    object.insert("id".into(), json!(edge.id));
                    object.insert("fromNode".into(), json!(edge.from_node));
                    object.insert("toNode".into(), json!(edge.to_node));
                    if let Some(side) = edge.from_side {
                        object.insert("fromSide".into(), json!(side.name()));
                    }
                    if let Some(side) = edge.to_side {
                        object.insert("toSide".into(), json!(side.name()));
                    }
                    if let Some(end) = edge.from_end {
                        object.insert("fromEnd".into(), json!(end.name()));
                    }
                    if let Some(end) = edge.to_end {
                        object.insert("toEnd".into(), json!(end.name()));
                    }
                    if let Some(label) = &edge.label {
                        object.insert("label".into(), json!(label));
                    }
                    if let Some(color) = &edge.color {
                        object.insert("color".into(), json!(color));
                    }
                    doc.as_object_mut()
                        .unwrap()
                        .entry("edges")
                        .or_insert_with(|| json!([]))
                        .as_array_mut()
                        .unwrap()
                        .push(Json::Object(object));
                }
                CanvasOp::Disconnect { id } => {
                    let edges = doc
                        .get_mut("edges")
                        .and_then(Json::as_array_mut)
                        .ok_or("edge_not_found")?;
                    let index = position(edges, id).ok_or("edge_not_found")?;
                    edges.remove(index);
                }
            }
            Ok(())
        }

        /// Every number as a float, so 10 and 10.0 compare equal.
        fn normalized(value: Json) -> Json {
            match value {
                Json::Number(number) => json!(number.as_f64().unwrap()),
                Json::Array(items) => Json::Array(items.into_iter().map(normalized).collect()),
                Json::Object(members) => Json::Object(
                    members
                        .into_iter()
                        .map(|(key, value)| (key, normalized(value)))
                        .collect(),
                ),
                other => other,
            }
        }

        fn parsed(text: &str) -> Json {
            serde_json::from_str(text.strip_prefix(BOM).unwrap_or(text))
                .unwrap_or_else(|error| panic!("{error}: {text:?}"))
        }

        #[test]
        fn generated_canvases_and_changes_match_the_model() {
            let mut rng = Rng(0x5eed_cafe_f00d_1234);
            let mut planned = 0;
            let mut errors = std::collections::BTreeMap::new();
            for case in 0..4000 {
                let source = canvas(&mut rng);
                let mut doc = parsed(&source);
                let mut ops = Vec::new();
                let mut expected = Ok(());
                for serial in 0..1 + rng.below(6) {
                    let op = operation(&mut rng, &doc, serial);
                    expected = model(&mut doc, &op);
                    ops.push(op);
                    if expected.is_err() {
                        break;
                    }
                }
                let context = || format!("case {case}\n{source:?}\n{ops:#?}");
                match (plan_changes(&source, &ops), expected) {
                    (Err(error), Err(code)) => {
                        assert_eq!(error.code(), code, "{}", context());
                        *errors.entry(code).or_insert(0) += 1;
                    }
                    (Ok(patch), Ok(())) => {
                        planned += 1;
                        let changed = apply_all(&source, &ops).unwrap();
                        let applied = match &patch {
                            Some(patch) => {
                                assert!(patch.start <= patch.end && patch.end <= source.len());
                                patched(&source, patch)
                            }
                            None => source.clone(),
                        };
                        assert_eq!(applied, changed, "{}", context());
                        assert_eq!(patch.is_none(), changed == source, "{}", context());
                        assert_eq!(
                            normalized(parsed(&changed)),
                            normalized(doc),
                            "{}\n{changed}",
                            context()
                        );
                        assert_eq!(source.starts_with(BOM), changed.starts_with(BOM));
                        // Compact files stay on one line, LF files take no
                        // CR, and CRLF files no lone LF.
                        if !source.contains('\n') {
                            assert!(!changed.contains('\n'), "{}\n{changed}", context());
                        }
                        if !source.contains('\r') {
                            assert!(!changed.contains('\r'), "{}\n{changed}", context());
                        }
                        if source.contains("\r\n") {
                            assert!(
                                !changed.replace("\r\n", "").contains('\n'),
                                "{}\n{changed}",
                                context()
                            );
                        }
                    }
                    (planned, expected) => {
                        panic!("planned {planned:?}, model {expected:?}\n{}", context())
                    }
                }
            }
            // Most lists plan; the rest end in an error both agree on.
            assert!((2000..3800).contains(&planned), "{planned} {errors:?}");
            // Every error an operation can meet here came up.
            let codes: Vec<&str> = errors.keys().copied().collect();
            assert_eq!(
                codes,
                [
                    "duplicate_id",
                    "edge_not_found",
                    "invalid_value",
                    "node_not_found",
                    "not_a_text_card"
                ],
                "{errors:?}"
            );
        }
    }

    #[test]
    fn file_references_span_the_file_literal_of_file_cards_only() {
        let source = indented(
            &[
                r##"{"id":"a","type":"file","file":"Research/Spills.md","subpath":"#Steps","x":0,"y":0,"width":200,"height":60}"##,
                r#"{"id":"b","type":"text","text":"x","file":"Ignored.md","x":0,"y":0,"width":200,"height":60}"#,
                r#"{"id":"c","type":"file","file":"Data/Par\"ts é.csv","file":"Data/Last.csv","x":0,"y":0,"width":200,"height":60}"#,
                r#"{"id":"d","type":"file","file":7,"x":0,"y":0,"width":200,"height":60}"#,
            ],
            &[],
        );
        let found = file_references(&source).unwrap();
        let files: Vec<&str> = found.iter().map(|found| found.file.as_str()).collect();
        assert_eq!(files, ["Research/Spills.md", "Data/Last.csv"]);
        for reference in &found {
            assert_eq!(
                &source[reference.start..reference.end],
                file_value(&reference.file)
            );
        }
        let escaped = file_value("Data/a \"b\"\\c.csv");
        assert_eq!(escaped, r#""Data/a \"b\"\\c.csv""#);
        assert_eq!(
            file_references("{\"nodes\":[").unwrap_err().code(),
            "invalid_json"
        );
        assert_eq!(
            file_references("{\"edges\":[]}").unwrap_err(),
            CanvasError::NotACanvas
        );
        assert!(
            file_references("\u{feff}{\"nodes\":[]}")
                .unwrap()
                .is_empty()
        );
    }
}
