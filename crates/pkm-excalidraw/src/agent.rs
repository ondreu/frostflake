//! A compact, agent-friendly view of a scene's elements and simple element
//! operations for MCP (see `docs/excalidraw.md`, "MCP tools"). Works on the
//! scene as `serde_json::Value`; unknown element fields are kept as they are.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

use serde_json::{Map, Value, json};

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
    Add { element: ElementInput },
    /// Changes the given fields of element `id`; `type` cannot change.
    Update {
        id: String,
        #[serde(flatten)]
        changes: ElementInput,
    },
    /// Deletes element `id` (marked `isDeleted`, as Excalidraw does), its
    /// bound label, and the bindings of arrows to it.
    Delete { id: String },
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
    let elems = read_elements(scene)?;
    Ok(elems
        .iter()
        .filter(|o| !is_deleted(o))
        .map(|o| element_view(&elems, o))
        .collect())
}

/// A new scene (the plugin's blank scene) holding `elements`.
pub fn create_scene(elements: &[ElementInput], cx: &Context) -> Result<Value, AgentError> {
    let mut scene = crate::format::blank_scene();
    let ops: Vec<EditOp> = elements
        .iter()
        .cloned()
        .map(|element| EditOp::Add { element })
        .collect();
    apply(&mut scene, &ops, cx)?;
    Ok(scene)
}

/// Applies `ops` to `scene` in order. All or nothing: on an error `scene`
/// is unchanged.
pub fn apply(scene: &mut Value, ops: &[EditOp], cx: &Context) -> Result<(), AgentError> {
    let mut elems = read_elements(scene)?;
    let originals = elems.clone();
    let mut session = Session::new(cx, &elems);
    for op in ops {
        match op {
            EditOp::Add { element } => add(&mut elems, &mut session, element)?,
            EditOp::Update { id, changes } => update(&mut elems, &mut session, id, changes)?,
            EditOp::Delete { id } => delete(&mut elems, &mut session, id)?,
        }
    }
    // An element the ops left as it was keeps its version, nonce, and time,
    // so an edit without effect plans no save.
    let unchanged = |before: &Obj, after: &Obj| {
        let strip = |o: &Obj| {
            let mut o = o.clone();
            for key in ["version", "versionNonce", "updated"] {
                o.remove(key);
            }
            o
        };
        strip(before) == strip(after)
    };
    for elem in &mut elems {
        if let Some(before) = originals.iter().find(|o| id_of(o) == id_of(elem))
            && unchanged(before, elem)
        {
            *elem = before.clone();
        }
    }
    write_elements(scene, elems);
    Ok(())
}

// ---------------------------------------------------------------------------
// Implementation

type Obj = Map<String, Value>;
type Point = (f64, f64);

/// Distance between an arrow's ends and the shapes it attaches to.
const GAP: f64 = 5.0;
/// Average glyph width as a multiple of the font size.
const CHAR_WIDTH: f64 = 0.55;
const LINE_HEIGHT: f64 = 1.25;
const DEFAULT_FONT_SIZE: f64 = 20.0;
const DEFAULT_SHAPE_WIDTH: f64 = 160.0;
const DEFAULT_SHAPE_HEIGHT: f64 = 80.0;
const DEFAULT_STROKE: &str = "#1e1e1e";
const DEFAULT_BACKGROUND: &str = "transparent";
const ID_ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/// CSS named colors (matched case-insensitively).
const CSS_COLOR_NAMES: &str = "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen";

// --- element JSON helpers ---------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Rect {
    fn of(o: &Obj) -> Self {
        Self {
            x: fld(o, "x"),
            y: fld(o, "y"),
            w: fld(o, "width"),
            h: fld(o, "height"),
        }
    }

    fn center(self) -> Point {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }
}

/// A numeric field, 0 when missing.
fn fld(o: &Obj, key: &str) -> f64 {
    o.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn str_of<'a>(o: &'a Obj, key: &str) -> Option<&'a str> {
    o.get(key).and_then(Value::as_str)
}

fn kind_of(o: &Obj) -> &str {
    str_of(o, "type").unwrap_or("")
}

fn id_of(o: &Obj) -> &str {
    str_of(o, "id").unwrap_or("")
}

fn is_deleted(o: &Obj) -> bool {
    o.get("isDeleted").and_then(Value::as_bool).unwrap_or(false)
}

fn is_line_kind(kind: &str) -> bool {
    matches!(kind, "arrow" | "line")
}

fn is_shape_kind(kind: &str) -> bool {
    matches!(kind, "rectangle" | "ellipse" | "diamond")
}

/// Kinds an arrow can attach to.
fn is_bindable(kind: &str) -> bool {
    matches!(
        kind,
        "rectangle" | "ellipse" | "diamond" | "image" | "embeddable" | "iframe"
    )
}

fn shape_name(shape: Shape) -> &'static str {
    match shape {
        Shape::Rectangle => "rectangle",
        Shape::Ellipse => "ellipse",
        Shape::Diamond => "diamond",
        Shape::Text => "text",
        Shape::Arrow => "arrow",
        Shape::Line => "line",
    }
}

/// Whole numbers are written as integers, as Excalidraw does.
fn num(v: f64) -> Value {
    if v.fract() == 0.0 && v.abs() < 9.0e15 {
        Value::from(v as i64)
    } else {
        Value::from(v)
    }
}

fn put<V: Into<Value>>(o: &mut Obj, key: &str, value: V) {
    o.insert(key.to_owned(), value.into());
}

fn set_rect(o: &mut Obj, r: Rect) {
    put(o, "x", num(r.x));
    put(o, "y", num(r.y));
    put(o, "width", num(r.w));
    put(o, "height", num(r.h));
}

fn set_colors(o: &mut Obj, c: &ElementInput) {
    if let Some(stroke) = &c.stroke_color {
        put(o, "strokeColor", stroke.as_str());
    }
    if let Some(background) = &c.background_color {
        put(o, "backgroundColor", background.as_str());
    }
}

fn font_of(o: &Obj) -> f64 {
    let size = fld(o, "fontSize");
    if size > 0.0 { size } else { DEFAULT_FONT_SIZE }
}

/// A text element's text: `originalText`, else `text`.
fn text_content(o: &Obj) -> String {
    str_of(o, "originalText")
        .or_else(|| str_of(o, "text"))
        .unwrap_or("")
        .to_owned()
}

/// The id a binding (`startBinding` or `endBinding`) points at.
fn binding_id(o: &Obj, key: &str) -> Option<String> {
    o.get(key)?.get("elementId")?.as_str().map(str::to_owned)
}

fn binding_value(id: Option<&str>) -> Value {
    id.map_or(
        Value::Null,
        |id| json!({"elementId": id, "focus": 0, "gap": GAP}),
    )
}

fn rel_points(o: &Obj) -> Vec<[f64; 2]> {
    o.get("points")
        .and_then(Value::as_array)
        .map_or_else(Vec::new, |items| {
            items
                .iter()
                .map(|p| {
                    [
                        p.get(0).and_then(Value::as_f64).unwrap_or(0.0),
                        p.get(1).and_then(Value::as_f64).unwrap_or(0.0),
                    ]
                })
                .collect()
        })
}

/// The arrow's path in scene coordinates, first point first.
fn path_of(o: &Obj) -> Vec<Point> {
    let r = Rect::of(o);
    let rel = rel_points(o);
    if rel.len() < 2 {
        return vec![(r.x, r.y), (r.x + r.w, r.y + r.h)];
    }
    rel.iter().map(|p| (r.x + p[0], r.y + p[1])).collect()
}

/// Stores a path as x, y (its first point), relative points, and extents.
fn store_path(path: &[Point]) -> (Rect, Vec<[f64; 2]>) {
    let origin = path.first().copied().unwrap_or((0.0, 0.0));
    let points: Vec<[f64; 2]> = path
        .iter()
        .map(|p| [p.0 - origin.0, p.1 - origin.1])
        .collect();
    let (min_x, max_x, min_y, max_y) = points.iter().fold(
        (0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64),
        |(lo_x, hi_x, lo_y, hi_y), p| {
            (
                lo_x.min(p[0]),
                hi_x.max(p[0]),
                lo_y.min(p[1]),
                hi_y.max(p[1]),
            )
        },
    );
    let rect = Rect {
        x: origin.0,
        y: origin.1,
        w: max_x - min_x,
        h: max_y - min_y,
    };
    (rect, points)
}

fn points_value(points: &[[f64; 2]]) -> Value {
    Value::Array(
        points
            .iter()
            .map(|p| Value::Array(vec![num(p[0]), num(p[1])]))
            .collect(),
    )
}

fn set_path(o: &mut Obj, path: &[Point]) {
    let (rect, points) = store_path(path);
    set_rect(o, rect);
    put(o, "points", points_value(&points));
}

/// Width and height of a text at a font size: the longest line times the
/// average glyph width, and the line count times the line height.
fn text_size(text: &str, font_size: f64) -> (f64, f64) {
    let lines: Vec<&str> = text.split('\n').collect();
    let longest = lines
        .iter()
        .map(|l| l.chars().count())
        .max()
        .unwrap_or(0)
        .max(1);
    (
        longest as f64 * font_size * CHAR_WIDTH,
        lines.len() as f64 * font_size * LINE_HEIGHT,
    )
}

/// Top-left corner that centers a `w` by `h` box in `container`.
fn center_in(container: Rect, w: f64, h: f64) -> Point {
    (
        container.x + (container.w - w) / 2.0,
        container.y + (container.h - h) / 2.0,
    )
}

/// The point where a ray from the centre of `r` toward `toward` leaves `r`
/// grown by GAP. Points inside the grown box are returned unchanged.
fn clip(r: Rect, toward: Point) -> Point {
    let (cx, cy) = r.center();
    let (dx, dy) = (toward.0 - cx, toward.1 - cy);
    if dx == 0.0 && dy == 0.0 {
        return (cx, cy);
    }
    let mut t = f64::INFINITY;
    if dx != 0.0 {
        t = t.min((r.w / 2.0 + GAP) / dx.abs());
    }
    if dy != 0.0 {
        t = t.min((r.h / 2.0 + GAP) / dy.abs());
    }
    let t = t.min(1.0);
    (cx + dx * t, cy + dy * t)
}

/// Routes a path between the shapes it is bound to. Both ends bound: the
/// arrow runs center to center (any other points are dropped). One end
/// bound: that end is clipped toward the neighbouring point. Requires at
/// least two points.
fn route(path: &[Point], start: Option<Rect>, end: Option<Rect>) -> Vec<Point> {
    let mut p = path.to_vec();
    let last = p.len().saturating_sub(1);
    match (start, end) {
        (Some(s), Some(e)) => p = vec![clip(s, e.center()), clip(e, s.center())],
        (Some(s), None) => p[0] = clip(s, p[1]),
        (None, Some(e)) => p[last] = clip(e, p[last - 1]),
        (None, None) => {}
    }
    p
}

// --- scene access -----------------------------------------------------------

fn read_elements(scene: &Value) -> Result<Vec<Obj>, AgentError> {
    let items = scene
        .get("elements")
        .and_then(Value::as_array)
        .ok_or_else(|| AgentError::InvalidScene("The scene has no elements array.".to_owned()))?;
    items
        .iter()
        .map(|item| match item.as_object() {
            Some(o) if str_of(o, "id").is_some() && str_of(o, "type").is_some() => Ok(o.clone()),
            _ => Err(AgentError::InvalidScene(
                "An element has no string id and type.".to_owned(),
            )),
        })
        .collect()
}

fn write_elements(scene: &mut Value, elems: Vec<Obj>) {
    if let Some(object) = scene.as_object_mut() {
        object.insert(
            "elements".to_owned(),
            Value::Array(elems.into_iter().map(Value::Object).collect()),
        );
    }
}

fn index_of_live(elems: &[Obj], id: &str) -> Option<usize> {
    elems.iter().position(|o| id_of(o) == id && !is_deleted(o))
}

fn live_rect(elems: &[Obj], id: &str) -> Option<Rect> {
    elems
        .iter()
        .find(|o| id_of(o) == id && !is_deleted(o))
        .map(Rect::of)
}

/// The label of a shape: a live text element whose container is the shape.
fn find_label(elems: &[Obj], shape_id: &str) -> Option<usize> {
    elems.iter().position(|o| {
        kind_of(o) == "text" && !is_deleted(o) && str_of(o, "containerId") == Some(shape_id)
    })
}

/// The live arrows and lines bound to a shape, from its `boundElements` and
/// from the bindings of the arrows themselves.
fn arrows_bound_to(elems: &[Obj], shape_id: &str) -> Vec<String> {
    let is_live_arrow = |id: &str| {
        elems
            .iter()
            .any(|o| id_of(o) == id && !is_deleted(o) && is_line_kind(kind_of(o)))
    };
    let mut ids: Vec<String> = Vec::new();
    let listed = elems
        .iter()
        .find(|o| id_of(o) == shape_id)
        .and_then(|o| o.get("boundElements"))
        .and_then(Value::as_array);
    ids.extend(
        listed
            .into_iter()
            .flatten()
            .filter(|entry| entry.get("type").and_then(Value::as_str) == Some("arrow"))
            .filter_map(|entry| entry.get("id").and_then(Value::as_str).map(str::to_owned)),
    );
    for o in elems {
        if !is_deleted(o)
            && is_line_kind(kind_of(o))
            && (binding_id(o, "startBinding").as_deref() == Some(shape_id)
                || binding_id(o, "endBinding").as_deref() == Some(shape_id))
        {
            ids.push(id_of(o).to_owned());
        }
    }
    let mut unique: Vec<String> = Vec::new();
    for id in ids {
        if !unique.contains(&id) && is_live_arrow(&id) {
            unique.push(id);
        }
    }
    unique
}

fn element_view(elems: &[Obj], o: &Obj) -> ElementView {
    let kind = kind_of(o);
    let id = id_of(o).to_owned();
    let rect = Rect::of(o);
    let mut view = ElementView {
        id: id.clone(),
        kind: kind.to_owned(),
        x: rect.x,
        y: rect.y,
        width: rect.w,
        height: rect.h,
        text: None,
        stroke_color: str_of(o, "strokeColor")
            .unwrap_or(DEFAULT_STROKE)
            .to_owned(),
        background_color: str_of(o, "backgroundColor")
            .unwrap_or(DEFAULT_BACKGROUND)
            .to_owned(),
        container: None,
        start: None,
        end: None,
        points: None,
        arrows: Vec::new(),
    };
    match kind {
        "text" => {
            view.text = Some(text_content(o));
            view.container = str_of(o, "containerId").map(str::to_owned);
        }
        k if is_shape_kind(k) => {
            view.text = find_label(elems, &id).map(|i| text_content(&elems[i]));
            view.arrows = arrows_bound_to(elems, &id);
        }
        k if is_line_kind(k) => {
            view.start = binding_id(o, "startBinding");
            view.end = binding_id(o, "endBinding");
            view.points = Some(rel_points(o));
        }
        _ => {}
    }
    view
}

// --- ids and versions -------------------------------------------------------

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn splitmix64(mut z: u64) -> u64 {
    z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
    z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    z ^ (z >> 31)
}

/// Deterministic source of ids, seeds and nonces for one `apply` call.
struct Session<'a> {
    cx: &'a Context,
    base: u64,
    counter: u64,
    taken: HashSet<String>,
    /// Elements added by this call. They are written at version 1 even when
    /// a later operation in the same call binds to them.
    created: HashSet<String>,
}

impl<'a> Session<'a> {
    fn new(cx: &'a Context, elems: &[Obj]) -> Self {
        Self {
            cx,
            base: fnv1a(cx.seed.as_bytes()),
            counter: 0,
            taken: elems.iter().map(|o| id_of(o).to_owned()).collect(),
            created: HashSet::new(),
        }
    }

    fn draw(&mut self) -> u64 {
        self.counter += 1;
        splitmix64(self.base ^ splitmix64(self.counter))
    }

    fn nonce(&mut self) -> u32 {
        (self.draw() >> 32) as u32
    }

    /// A fresh 8-character id not used by any element, deleted ones included.
    fn new_id(&mut self) -> String {
        loop {
            let mut v = self.draw();
            let id: String = (0..8)
                .map(|_| {
                    let c = char::from(ID_ALPHABET[(v % 62) as usize]);
                    v /= 62;
                    c
                })
                .collect();
            if self.taken.insert(id.clone()) {
                return id;
            }
        }
    }

    /// Reserves an id the agent gave.
    fn claim(&mut self, id: &str) -> Result<(), AgentError> {
        if self.taken.insert(id.to_owned()) {
            Ok(())
        } else {
            Err(AgentError::DuplicateId(id.to_owned()))
        }
    }

    /// Marks an existing element as changed.
    fn touch(&mut self, o: &mut Obj) {
        if self.created.contains(id_of(o)) {
            return;
        }
        let version = fld(o, "version") + 1.0;
        put(o, "version", num(version));
        let nonce = self.nonce();
        put(o, "versionNonce", nonce);
        put(o, "updated", self.cx.now_ms);
    }
}

// --- element builders -------------------------------------------------------

#[derive(Clone, Copy)]
struct Style<'a> {
    stroke: &'a str,
    background: &'a str,
}

fn base_element(s: &mut Session, kind: &str, id: &str, r: Rect, style: Style) -> Obj {
    let roundness = match kind {
        "rectangle" => json!({"type": 3}),
        "diamond" | "arrow" | "line" => json!({"type": 2}),
        _ => Value::Null,
    };
    let seed = s.nonce();
    let version_nonce = s.nonce();
    s.created.insert(id.to_owned());
    let mut o = Obj::new();
    put(&mut o, "id", id);
    put(&mut o, "type", kind);
    set_rect(&mut o, r);
    put(&mut o, "angle", 0);
    put(&mut o, "strokeColor", style.stroke);
    put(&mut o, "backgroundColor", style.background);
    put(&mut o, "fillStyle", "solid");
    put(&mut o, "strokeWidth", 2);
    put(&mut o, "strokeStyle", "solid");
    put(&mut o, "roughness", 1);
    put(&mut o, "opacity", 100);
    put(&mut o, "groupIds", Value::Array(Vec::new()));
    put(&mut o, "frameId", Value::Null);
    put(&mut o, "roundness", roundness);
    put(&mut o, "seed", seed);
    put(&mut o, "version", 1);
    put(&mut o, "versionNonce", version_nonce);
    put(&mut o, "isDeleted", false);
    put(&mut o, "boundElements", Value::Null);
    put(&mut o, "updated", s.cx.now_ms);
    put(&mut o, "link", Value::Null);
    put(&mut o, "locked", false);
    o
}

fn text_element(
    s: &mut Session,
    id: &str,
    r: Rect,
    text: &str,
    font_size: f64,
    style: Style,
    container: Option<&str>,
) -> Obj {
    let mut o = base_element(s, "text", id, r, style);
    put(&mut o, "text", text);
    put(&mut o, "originalText", text);
    put(&mut o, "fontSize", num(font_size));
    put(&mut o, "fontFamily", 5);
    put(
        &mut o,
        "textAlign",
        if container.is_some() {
            "center"
        } else {
            "left"
        },
    );
    put(
        &mut o,
        "verticalAlign",
        if container.is_some() { "middle" } else { "top" },
    );
    put(
        &mut o,
        "containerId",
        container.map_or(Value::Null, Value::from),
    );
    put(&mut o, "autoResize", true);
    put(&mut o, "lineHeight", LINE_HEIGHT);
    o
}

/// The label of a shape, centered inside it.
fn label_element(
    s: &mut Session,
    id: &str,
    container_id: &str,
    container: Rect,
    text: &str,
    font_size: f64,
    stroke: &str,
) -> Obj {
    let (w, h) = text_size(text, font_size);
    let (x, y) = center_in(container, w, h);
    let style = Style {
        stroke,
        background: DEFAULT_BACKGROUND,
    };
    text_element(
        s,
        id,
        Rect { x, y, w, h },
        text,
        font_size,
        style,
        Some(container_id),
    )
}

fn arrow_element(
    s: &mut Session,
    kind: &str,
    id: &str,
    path: &[Point],
    start: Option<&str>,
    end: Option<&str>,
    style: Style,
) -> Obj {
    let (rect, points) = store_path(path);
    let mut o = base_element(s, kind, id, rect, style);
    put(&mut o, "points", points_value(&points));
    put(&mut o, "lastCommittedPoint", Value::Null);
    put(&mut o, "startBinding", binding_value(start));
    put(&mut o, "endBinding", binding_value(end));
    put(&mut o, "startArrowhead", Value::Null);
    if kind == "arrow" {
        put(&mut o, "endArrowhead", "arrow");
        put(&mut o, "elbowed", false);
    } else {
        put(&mut o, "endArrowhead", Value::Null);
    }
    o
}

// --- validation -------------------------------------------------------------

fn required(value: Option<f64>, name: &str) -> Result<f64, AgentError> {
    value.ok_or_else(|| AgentError::InvalidValue(format!("{name} is required.")))
}

fn validate_numbers(c: &ElementInput) -> Result<(), AgentError> {
    for value in [c.x, c.y, c.width, c.height, c.font_size]
        .into_iter()
        .flatten()
    {
        if !value.is_finite() {
            return Err(AgentError::InvalidValue(
                "Numbers must be finite.".to_owned(),
            ));
        }
    }
    for value in [c.width, c.height].into_iter().flatten() {
        if value < 0.0 {
            return Err(AgentError::InvalidValue(
                "width and height cannot be negative.".to_owned(),
            ));
        }
    }
    if c.font_size.is_some_and(|size| size <= 0.0) {
        return Err(AgentError::InvalidValue(
            "font_size must be positive.".to_owned(),
        ));
    }
    if c.points.as_ref().is_some_and(|points| {
        points
            .iter()
            .any(|p| !p[0].is_finite() || !p[1].is_finite())
    }) {
        return Err(AgentError::InvalidValue(
            "Points must be finite.".to_owned(),
        ));
    }
    for color in [c.stroke_color.as_deref(), c.background_color.as_deref()]
        .into_iter()
        .flatten()
    {
        if !valid_color(color) {
            return Err(AgentError::InvalidValue(format!(
                "{color:?} is not a color: use #rgb, #rrggbb, #rrggbbaa, transparent, a CSS color name, or rgb(), rgba(), hsl()."
            )));
        }
    }
    Ok(())
}

fn valid_color(value: &str) -> bool {
    if value == "transparent" {
        return true;
    }
    if let Some(hex) = value.strip_prefix('#') {
        return matches!(hex.len(), 3 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    let lower = value.to_ascii_lowercase();
    if CSS_COLOR_NAMES.split_whitespace().any(|name| name == lower) {
        return true;
    }
    for prefix in ["rgba(", "rgb(", "hsla(", "hsl("] {
        if let Some(inner) = lower
            .strip_prefix(prefix)
            .and_then(|rest| rest.strip_suffix(')'))
        {
            return inner.bytes().any(|b| b.is_ascii_digit())
                && inner.bytes().all(|b| {
                    b.is_ascii_alphanumeric()
                        || matches!(b, b' ' | b',' | b'.' | b'%' | b'+' | b'-' | b'/')
                });
        }
    }
    false
}

/// Fields that only arrows and lines take.
fn reject_path_fields(c: &ElementInput, what: &str) -> Result<(), AgentError> {
    if c.points.is_some() || c.start.is_some() || c.end.is_some() {
        return Err(AgentError::InvalidValue(format!(
            "points, start and end apply to arrows and lines, not {what}."
        )));
    }
    Ok(())
}

/// Shape, arrow and line point list for an add without both ends bound.
fn rough_path(input: &ElementInput) -> Result<Vec<Point>, AgentError> {
    let (x, y) = match (input.x, input.y) {
        (Some(x), Some(y)) => (x, y),
        _ => {
            return Err(AgentError::InvalidValue(
                "An arrow or line needs x and y, unless start and end are both set.".to_owned(),
            ));
        }
    };
    if let Some(points) = &input.points {
        if points.len() < 2 {
            return Err(AgentError::InvalidValue(
                "An arrow or line needs at least two points.".to_owned(),
            ));
        }
        return Ok(points.iter().map(|p| (x + p[0], y + p[1])).collect());
    }
    if input.width.is_none() && input.height.is_none() {
        return Err(AgentError::InvalidValue(
            "An arrow or line needs points, or width and height.".to_owned(),
        ));
    }
    Ok(vec![
        (x, y),
        (
            x + input.width.unwrap_or(0.0),
            y + input.height.unwrap_or(0.0),
        ),
    ])
}

/// The live shape an arrow binds to.
fn bind_target(elems: &[Obj], id: &str) -> Result<Rect, AgentError> {
    let target = elems
        .iter()
        .find(|o| id_of(o) == id && !is_deleted(o))
        .ok_or_else(|| AgentError::NotFound(id.to_owned()))?;
    if !is_bindable(kind_of(target)) {
        return Err(AgentError::InvalidValue(format!(
            "{id} is a {}; arrows can only attach to shapes, images, embeddables and iframes.",
            kind_of(target)
        )));
    }
    Ok(Rect::of(target))
}

/// The binding of an arrow end once an edit's `start` or `end` is applied:
/// None keeps the old one, "" detaches it, anything else binds to that id.
fn binding_change(change: Option<&str>, old: &Option<String>) -> Option<String> {
    match change {
        None => old.clone(),
        Some("") => None,
        Some(id) => Some(id.to_owned()),
    }
}

/// Geometry of a bound end. An unchanged binding reads its live target
/// (it may have been deleted); a new one must be valid.
fn resolve_binding(
    elems: &[Obj],
    new: Option<&str>,
    old: Option<&str>,
) -> Result<Option<Rect>, AgentError> {
    if new == old {
        return Ok(new.and_then(|id| live_rect(elems, id)));
    }
    new.map(|id| bind_target(elems, id)).transpose()
}

// --- bound-element bookkeeping ----------------------------------------------

/// Adds `arrow` to a shape's `boundElements`, once.
fn add_bound(elems: &mut [Obj], s: &mut Session, shape_id: &str, kind: &str, id: &str) {
    let Some(i) = index_of_live(elems, shape_id) else {
        return;
    };
    let o = &mut elems[i];
    let mut list = o
        .get("boundElements")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if list
        .iter()
        .any(|entry| entry.get("id").and_then(Value::as_str) == Some(id))
    {
        return;
    }
    list.push(json!({"type": kind, "id": id}));
    put(o, "boundElements", Value::Array(list));
    s.touch(o);
}

/// Removes the references to `removed` ids from one element's `boundElements`.
fn strip_bound(o: &mut Obj, s: &mut Session, removed: &[&str]) {
    let Some(list) = o.get("boundElements").and_then(Value::as_array) else {
        return;
    };
    let kept: Vec<Value> = list
        .iter()
        .filter(|entry| {
            !entry
                .get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| removed.contains(&id))
        })
        .cloned()
        .collect();
    if kept.len() == list.len() {
        return;
    }
    let value = if kept.is_empty() {
        Value::Null
    } else {
        Value::Array(kept)
    };
    put(o, "boundElements", value);
    s.touch(o);
}

fn unbind_arrow(elems: &mut [Obj], s: &mut Session, shape_id: &str, arrow_id: &str) {
    if let Some(i) = index_of_live(elems, shape_id) {
        strip_bound(&mut elems[i], s, &[arrow_id]);
    }
}

/// Re-derives an arrow's geometry from the shapes it is bound to.
fn refresh_arrow(elems: &mut [Obj], s: &mut Session, arrow_id: &str) {
    let Some(i) = index_of_live(elems, arrow_id) else {
        return;
    };
    let start = binding_id(&elems[i], "startBinding").and_then(|id| live_rect(elems, &id));
    let end = binding_id(&elems[i], "endBinding").and_then(|id| live_rect(elems, &id));
    if start.is_none() && end.is_none() {
        return;
    }
    let path = route(&path_of(&elems[i]), start, end);
    let o = &mut elems[i];
    set_path(o, &path);
    s.touch(o);
}

fn refresh_arrows(elems: &mut [Obj], s: &mut Session, shape_id: &str) {
    for arrow_id in arrows_bound_to(elems, shape_id) {
        refresh_arrow(elems, s, &arrow_id);
    }
}

fn mark_deleted(elems: &mut [Obj], s: &mut Session, i: usize) {
    let o = &mut elems[i];
    put(o, "isDeleted", true);
    s.touch(o);
}

/// Inserts a shape's new label right after the shape and binds it.
fn insert_after(elems: &mut Vec<Obj>, s: &mut Session, shape_id: &str, label: Obj) {
    let label_id = id_of(&label).to_owned();
    let at = index_of_live(elems, shape_id).map_or(elems.len(), |i| i + 1);
    elems.insert(at, label);
    add_bound(elems, s, shape_id, "text", &label_id);
}

/// Sets a label's text, size and position from its container's rectangle.
fn set_label(
    elems: &mut [Obj],
    s: &mut Session,
    li: usize,
    shape: Rect,
    text: &str,
    font_size: f64,
    stroke: &str,
) {
    let (w, h) = text_size(text, font_size);
    let (x, y) = center_in(shape, w, h);
    let o = &mut elems[li];
    set_rect(o, Rect { x, y, w, h });
    put(o, "text", text);
    put(o, "originalText", text);
    put(o, "fontSize", num(font_size));
    put(o, "strokeColor", stroke);
    s.touch(o);
}

// --- operations -------------------------------------------------------------

fn add(elems: &mut Vec<Obj>, s: &mut Session, input: &ElementInput) -> Result<(), AgentError> {
    let Some(shape) = input.shape else {
        return Err(AgentError::InvalidValue(
            "An add needs a type: rectangle, ellipse, diamond, text, arrow or line.".to_owned(),
        ));
    };
    validate_numbers(input)?;
    let id = match input.id.as_deref() {
        Some("") => {
            return Err(AgentError::InvalidValue(
                "An id cannot be empty.".to_owned(),
            ));
        }
        Some(id) => {
            s.claim(id)?;
            id.to_owned()
        }
        None => s.new_id(),
    };
    match shape {
        Shape::Rectangle | Shape::Ellipse | Shape::Diamond => {
            add_shape(elems, s, shape_name(shape), &id, input)
        }
        Shape::Text => add_text(elems, s, &id, input),
        Shape::Arrow | Shape::Line => add_arrow(elems, s, shape_name(shape), &id, input),
    }
}

fn add_shape(
    elems: &mut Vec<Obj>,
    s: &mut Session,
    kind: &str,
    id: &str,
    input: &ElementInput,
) -> Result<(), AgentError> {
    reject_path_fields(input, "a shape")?;
    let rect = Rect {
        x: required(input.x, "x")?,
        y: required(input.y, "y")?,
        w: input.width.unwrap_or(DEFAULT_SHAPE_WIDTH),
        h: input.height.unwrap_or(DEFAULT_SHAPE_HEIGHT),
    };
    let style = Style {
        stroke: input.stroke_color.as_deref().unwrap_or(DEFAULT_STROKE),
        background: input
            .background_color
            .as_deref()
            .unwrap_or(DEFAULT_BACKGROUND),
    };
    let mut shape = base_element(s, kind, id, rect, style);
    match input.text.as_deref().filter(|t| !t.is_empty()) {
        Some(text) => {
            let label_id = s.new_id();
            let label = label_element(
                s,
                &label_id,
                id,
                rect,
                text,
                input.font_size.unwrap_or(DEFAULT_FONT_SIZE),
                style.stroke,
            );
            put(
                &mut shape,
                "boundElements",
                json!([{"type": "text", "id": label_id}]),
            );
            elems.push(shape);
            elems.push(label);
        }
        None => elems.push(shape),
    }
    Ok(())
}

fn add_text(
    elems: &mut Vec<Obj>,
    s: &mut Session,
    id: &str,
    input: &ElementInput,
) -> Result<(), AgentError> {
    reject_path_fields(input, "a text element")?;
    let text = input
        .text
        .as_deref()
        .filter(|t| !t.is_empty())
        .ok_or_else(|| {
            AgentError::InvalidValue("A text element needs non-empty text.".to_owned())
        })?;
    let font_size = input.font_size.unwrap_or(DEFAULT_FONT_SIZE);
    let (estimate_w, estimate_h) = text_size(text, font_size);
    let rect = Rect {
        x: required(input.x, "x")?,
        y: required(input.y, "y")?,
        w: input.width.unwrap_or(estimate_w),
        h: input.height.unwrap_or(estimate_h),
    };
    let style = Style {
        stroke: input.stroke_color.as_deref().unwrap_or(DEFAULT_STROKE),
        background: input
            .background_color
            .as_deref()
            .unwrap_or(DEFAULT_BACKGROUND),
    };
    let element = text_element(s, id, rect, text, font_size, style, None);
    elems.push(element);
    Ok(())
}

fn add_arrow(
    elems: &mut Vec<Obj>,
    s: &mut Session,
    kind: &str,
    id: &str,
    input: &ElementInput,
) -> Result<(), AgentError> {
    if input.text.is_some() || input.font_size.is_some() {
        return Err(AgentError::InvalidValue(
            "Arrows and lines have no text or font size.".to_owned(),
        ));
    }
    let start_rect = input
        .start
        .as_deref()
        .map(|sid| bind_target(elems, sid))
        .transpose()?;
    let end_rect = input
        .end
        .as_deref()
        .map(|eid| bind_target(elems, eid))
        .transpose()?;
    let both_bound = start_rect.is_some() && end_rect.is_some();
    let rough = if both_bound {
        vec![(0.0, 0.0), (0.0, 0.0)]
    } else {
        rough_path(input)?
    };
    let path = route(&rough, start_rect, end_rect);
    let style = Style {
        stroke: input.stroke_color.as_deref().unwrap_or(DEFAULT_STROKE),
        background: input
            .background_color
            .as_deref()
            .unwrap_or(DEFAULT_BACKGROUND),
    };
    let arrow = arrow_element(
        s,
        kind,
        id,
        &path,
        input.start.as_deref(),
        input.end.as_deref(),
        style,
    );
    elems.push(arrow);
    if let Some(sid) = input.start.as_deref() {
        add_bound(elems, s, sid, "arrow", id);
    }
    if let Some(eid) = input.end.as_deref() {
        add_bound(elems, s, eid, "arrow", id);
    }
    Ok(())
}

fn update(
    elems: &mut Vec<Obj>,
    s: &mut Session,
    id: &str,
    c: &ElementInput,
) -> Result<(), AgentError> {
    let i = index_of_live(elems, id).ok_or_else(|| AgentError::NotFound(id.to_owned()))?;
    if c.id.as_deref().is_some_and(|given| given != id) {
        return Err(AgentError::InvalidValue(
            "An update cannot change an element's id.".to_owned(),
        ));
    }
    validate_numbers(c)?;
    let kind = kind_of(&elems[i]).to_owned();
    if c.shape.is_some_and(|shape| shape_name(shape) != kind) {
        return Err(AgentError::InvalidValue(format!(
            "An element's type cannot change; {id} is a {kind}."
        )));
    }
    match kind.as_str() {
        k if is_shape_kind(k) => update_shape(elems, s, i, c),
        "text" => update_text(elems, s, i, c),
        k if is_line_kind(k) => update_arrow(elems, s, i, c),
        _ => update_other(elems, s, i, c),
    }
}

fn update_shape(
    elems: &mut Vec<Obj>,
    s: &mut Session,
    i: usize,
    c: &ElementInput,
) -> Result<(), AgentError> {
    reject_path_fields(c, "a shape")?;
    let id = id_of(&elems[i]).to_owned();
    let before = Rect::of(&elems[i]);
    let after = Rect {
        x: c.x.unwrap_or(before.x),
        y: c.y.unwrap_or(before.y),
        w: c.width.unwrap_or(before.w),
        h: c.height.unwrap_or(before.h),
    };
    {
        let o = &mut elems[i];
        set_rect(o, after);
        set_colors(o, c);
        s.touch(o);
    }
    let stroke = str_of(&elems[i], "strokeColor")
        .unwrap_or(DEFAULT_STROKE)
        .to_owned();
    let label = find_label(elems, &id);
    match (c.text.as_deref(), label) {
        (Some(""), Some(li)) => {
            let label_id = id_of(&elems[li]).to_owned();
            mark_deleted(elems, s, li);
            let refs = [label_id.as_str()];
            for o in elems.iter_mut() {
                strip_bound(o, s, &refs);
            }
        }
        (Some(""), None) | (None, None) => {}
        (text, Some(li)) => {
            let text = match text {
                Some(t) => t.to_owned(),
                None => text_content(&elems[li]),
            };
            let font_size = c.font_size.unwrap_or_else(|| font_of(&elems[li]));
            set_label(elems, s, li, after, &text, font_size, &stroke);
        }
        (Some(text), None) => {
            let label_id = s.new_id();
            let font_size = c.font_size.unwrap_or(DEFAULT_FONT_SIZE);
            let label = label_element(s, &label_id, &id, after, text, font_size, &stroke);
            insert_after(elems, s, &id, label);
        }
    }
    if before != after {
        refresh_arrows(elems, s, &id);
    }
    Ok(())
}

fn update_text(
    elems: &mut [Obj],
    s: &mut Session,
    i: usize,
    c: &ElementInput,
) -> Result<(), AgentError> {
    reject_path_fields(c, "a text element")?;
    if c.text.as_deref() == Some("") {
        return Err(AgentError::InvalidValue(
            "A text element needs text; delete it to remove it.".to_owned(),
        ));
    }
    let container = str_of(&elems[i], "containerId").map(str::to_owned);
    if container.is_some() && (c.x.is_some() || c.y.is_some()) {
        return Err(AgentError::InvalidValue(
            "A label moves with its shape; change the shape's x and y instead.".to_owned(),
        ));
    }
    let before = Rect::of(&elems[i]);
    let text = match &c.text {
        Some(t) => t.clone(),
        None => text_content(&elems[i]),
    };
    let font_size = c.font_size.unwrap_or_else(|| font_of(&elems[i]));
    let (base_w, base_h) = if c.text.is_some() || c.font_size.is_some() {
        text_size(&text, font_size)
    } else {
        (before.w, before.h)
    };
    let w = c.width.unwrap_or(base_w);
    let h = c.height.unwrap_or(base_h);
    let (x, y) = match container.as_deref().and_then(|cid| live_rect(elems, cid)) {
        Some(shape) => center_in(shape, w, h),
        None => (c.x.unwrap_or(before.x), c.y.unwrap_or(before.y)),
    };
    let o = &mut elems[i];
    set_rect(o, Rect { x, y, w, h });
    put(o, "text", text.as_str());
    put(o, "originalText", text.as_str());
    put(o, "fontSize", num(font_size));
    set_colors(o, c);
    s.touch(o);
    Ok(())
}

fn update_arrow(
    elems: &mut [Obj],
    s: &mut Session,
    i: usize,
    c: &ElementInput,
) -> Result<(), AgentError> {
    if c.text.is_some() || c.font_size.is_some() {
        return Err(AgentError::InvalidValue(
            "Arrows and lines have no text or font size.".to_owned(),
        ));
    }
    if c.width.is_some() || c.height.is_some() {
        return Err(AgentError::InvalidValue(
            "Arrows and lines take points, or start and end; width and height apply only when adding one.".to_owned(),
        ));
    }
    if c.points.as_ref().is_some_and(|points| points.len() < 2) {
        return Err(AgentError::InvalidValue(
            "An arrow or line needs at least two points.".to_owned(),
        ));
    }
    let id = id_of(&elems[i]).to_owned();
    let old_start = binding_id(&elems[i], "startBinding");
    let old_end = binding_id(&elems[i], "endBinding");
    let new_start = binding_change(c.start.as_deref(), &old_start);
    let new_end = binding_change(c.end.as_deref(), &old_end);
    let start_rect = resolve_binding(elems, new_start.as_deref(), old_start.as_deref())?;
    let end_rect = resolve_binding(elems, new_end.as_deref(), old_end.as_deref())?;

    let mut path = path_of(&elems[i]);
    if let Some(points) = &c.points {
        let base = (c.x.unwrap_or(path[0].0), c.y.unwrap_or(path[0].1));
        path = points
            .iter()
            .map(|p| (base.0 + p[0], base.1 + p[1]))
            .collect();
    } else if c.x.is_some() || c.y.is_some() {
        let dx = c.x.map_or(0.0, |x| x - path[0].0);
        let dy = c.y.map_or(0.0, |y| y - path[0].1);
        path = path.iter().map(|p| (p.0 + dx, p.1 + dy)).collect();
    }

    for old in [old_start.as_deref(), old_end.as_deref()]
        .into_iter()
        .flatten()
    {
        if Some(old) != new_start.as_deref() && Some(old) != new_end.as_deref() {
            unbind_arrow(elems, s, old, &id);
        }
    }
    for new in [new_start.as_deref(), new_end.as_deref()]
        .into_iter()
        .flatten()
    {
        add_bound(elems, s, new, "arrow", &id);
    }

    let final_path = route(&path, start_rect, end_rect);
    let o = &mut elems[i];
    put(o, "startBinding", binding_value(new_start.as_deref()));
    put(o, "endBinding", binding_value(new_end.as_deref()));
    set_path(o, &final_path);
    set_colors(o, c);
    s.touch(o);
    Ok(())
}

fn update_other(
    elems: &mut [Obj],
    s: &mut Session,
    i: usize,
    c: &ElementInput,
) -> Result<(), AgentError> {
    reject_path_fields(c, "this element")?;
    if c.text.is_some() || c.font_size.is_some() {
        return Err(AgentError::InvalidValue(
            "Only shapes, text and arrows take text or font_size.".to_owned(),
        ));
    }
    let o = &mut elems[i];
    let before = Rect::of(o);
    set_rect(
        o,
        Rect {
            x: c.x.unwrap_or(before.x),
            y: c.y.unwrap_or(before.y),
            w: c.width.unwrap_or(before.w),
            h: c.height.unwrap_or(before.h),
        },
    );
    set_colors(o, c);
    s.touch(o);
    Ok(())
}

fn delete(elems: &mut [Obj], s: &mut Session, id: &str) -> Result<(), AgentError> {
    let i = index_of_live(elems, id).ok_or_else(|| AgentError::NotFound(id.to_owned()))?;
    let mut removed: Vec<String> = vec![id.to_owned()];
    if let Some(li) = find_label(elems, id) {
        removed.push(id_of(&elems[li]).to_owned());
        mark_deleted(elems, s, li);
    }
    mark_deleted(elems, s, i);
    // Arrows keep their geometry but lose the binding to a deleted shape.
    for o in elems.iter_mut() {
        if is_deleted(o) {
            continue;
        }
        for key in ["startBinding", "endBinding"] {
            if binding_id(o, key).is_some_and(|bound| removed.contains(&bound)) {
                put(o, key, Value::Null);
                s.touch(o);
            }
        }
    }
    let refs: Vec<&str> = removed.iter().map(String::as_str).collect();
    for o in elems.iter_mut() {
        strip_bound(o, s, &refs);
    }
    Ok(())
}
