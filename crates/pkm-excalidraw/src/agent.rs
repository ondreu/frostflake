//! A compact, agent-friendly view of a scene's elements and simple element
//! operations for MCP (see `docs/excalidraw.md`, "MCP tools"). Works on the
//! scene as `serde_json::Value`; unknown element fields are kept as they are.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// Deterministic inputs for new ids, seeds, and timestamps, so a resent
/// batch plans the same file.
#[derive(Clone, Debug)]
pub struct Context {
    /// Mixed into new ids and seeds (for example the batch id).
    pub seed: String,
    /// `updated` for new and changed elements, in Unix milliseconds.
    pub now_ms: i64,
}

/// Why an element operation failed. `code()` is stable.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AgentError {
    /// No element with this id (or it is deleted).
    NotFound(String),
    /// An `add` with an id another element already has.
    DuplicateId(String),
    /// A value the operation cannot use (message says which).
    InvalidValue(String),
    /// The scene itself is not usable.
    InvalidScene(String),
}

impl AgentError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound(_) => "element_not_found",
            Self::DuplicateId(_) => "duplicate_id",
            Self::InvalidValue(_) => "invalid_value",
            Self::InvalidScene(_) => "invalid_scene",
        }
    }
}

impl std::fmt::Display for AgentError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotFound(id) => write!(f, "No element has the id {id}."),
            Self::DuplicateId(id) => write!(f, "Another element already has the id {id}."),
            Self::InvalidValue(message) | Self::InvalidScene(message) => f.write_str(message),
        }
    }
}

impl std::error::Error for AgentError {}

/// The element kinds an agent can create.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(rename_all = "snake_case")]
pub enum Shape {
    Rectangle,
    Ellipse,
    Diamond,
    Text,
    Arrow,
    Line,
}

/// One element as an agent gives it. A shape with `text` gets a bound label;
/// an arrow or line with `start`/`end` (element ids) is bound to those
/// shapes and drawn between them; otherwise `points` (relative to x, y) or
/// width/height give its path.
#[derive(Clone, Debug, Default, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(deny_unknown_fields)]
pub struct ElementInput {
    /// Optional id; generated when missing.
    pub id: Option<String>,
    #[serde(rename = "type")]
    pub shape: Option<Shape>,
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub text: Option<String>,
    /// CSS color of the outline and text, such as `#1e1e1e`.
    pub stroke_color: Option<String>,
    /// CSS color of the fill, or `transparent`.
    pub background_color: Option<String>,
    pub font_size: Option<f64>,
    /// Arrow or line: the element it starts at.
    pub start: Option<String>,
    /// Arrow or line: the element it ends at.
    pub end: Option<String>,
    /// Arrow or line: points relative to x, y.
    pub points: Option<Vec<[f64; 2]>>,
}

/// One edit operation, applied in order; later ones see earlier ones.
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(feature = "schemars", derive(schemars::JsonSchema))]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum EditOp {
    /// Adds an element (`type` required).
    Add {
        element: ElementInput,
    },
    /// Changes the given fields of element `id`; `type` cannot change.
    Update {
        id: String,
        #[serde(flatten)]
        changes: ElementInput,
    },
    /// Deletes element `id` (marked `isDeleted`, as Excalidraw does), its
    /// bound label, and the bindings of arrows to it.
    Delete {
        id: String,
    },
}

/// One element in the compact view: what an agent needs, not the raw fields.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ElementView {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub stroke_color: String,
    pub background_color: String,
    /// A text element's container (the shape it labels).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub container: Option<String>,
    /// Arrow or line: bound start and end element ids.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<String>,
    /// Arrow or line: points relative to x, y.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub points: Option<Vec<[f64; 2]>>,
    /// Ids of arrows bound to this shape.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub arrows: Vec<String>,
}

/// The scene's elements that are not deleted, in scene order. A shape's
/// bound label is listed as its own text element with `container`, and also
/// given as the shape's `text`.
pub fn list(scene: &Value) -> Result<Vec<ElementView>, AgentError> {
    let _ = scene;
    todo!("A2")
}

/// A new scene (the plugin's blank scene) holding `elements`.
pub fn create_scene(elements: &[ElementInput], cx: &Context) -> Result<Value, AgentError> {
    let _ = (elements, cx);
    todo!("A2")
}

/// Applies `ops` to `scene` in order. All or nothing: on an error `scene`
/// is unchanged.
pub fn apply(scene: &mut Value, ops: &[EditOp], cx: &Context) -> Result<(), AgentError> {
    let _ = (scene, ops, cx);
    todo!("A2")
}
