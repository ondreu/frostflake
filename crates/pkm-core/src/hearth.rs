//! Shared Hearth home layout validation, path construction, and sync merge.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::merge::{self, ConflictInfo, ConflictKind, Merge};

pub const LAYOUT_PATH: &str = ".frostflake/home/layout.json";
const CARDS_PREFIX: &str = ".frostflake/home/cards/";
const MAX_GRID_COORDINATE: u32 = 10_000;
const MAX_PHONE_ORDER: u32 = 1_000_000;
pub const MAX_LAYOUT_BYTES: usize = 1024 * 1024;

const DEFAULT_CARD_SOURCES: &[(&str, &str)] = &[
    ("tasks", include_str!("hearth_templates/tasks.html")),
    ("notes", include_str!("hearth_templates/notes.html")),
    (
        "quick-capture",
        include_str!("hearth_templates/quick-capture.html"),
    ),
    (
        "daily-note",
        include_str!("hearth_templates/daily-note.html"),
    ),
];

/// Built-in artifact sources used by Hearth seeding and its template library.
pub fn default_card_sources() -> &'static [(&'static str, &'static str)] {
    DEFAULT_CARD_SOURCES
}

/// A Hearth layout. Unknown fields are retained at every modeled object level.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct HearthLayout {
    pub version: u8,
    pub cards: Vec<HearthCard>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

/// One artifact-backed Hearth card.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct HearthCard {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template: Option<String>,
    pub grid: HearthGrid,
    #[serde(rename = "phoneOrder")]
    pub phone_order: u32,
    /// Optional per-breakpoint epoch-millisecond clocks for geometry LWW.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "gridUpdatedAt"
    )]
    pub grid_updated_at: Option<Value>,
    /// Optional epoch-millisecond clock for phone order LWW.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "phoneUpdatedAt"
    )]
    pub phone_updated_at: Option<Value>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct HearthGrid {
    pub wide: HearthGridRect,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub medium: Option<HearthGridRect>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct HearthGridRect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
    #[serde(flatten)]
    pub extra: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LayoutError {
    TooLarge,
    InvalidJson,
    UnsupportedVersion(u8),
    UnsafeCardId(String),
    DuplicateCardId(String),
    InvalidGrid(String),
    InvalidPhoneOrder(String),
    SerializationFailed,
}

impl std::fmt::Display for LayoutError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge => f.write_str("Hearth layout exceeds the 1 MiB limit"),
            Self::InvalidJson => f.write_str("invalid Hearth layout JSON"),
            Self::UnsupportedVersion(version) => {
                write!(f, "unsupported Hearth layout version {version}")
            }
            Self::UnsafeCardId(id) => write!(f, "unsafe Hearth card id {id:?}"),
            Self::DuplicateCardId(id) => write!(f, "duplicate Hearth card id {id:?}"),
            Self::InvalidGrid(id) => write!(f, "invalid Hearth grid for card {id:?}"),
            Self::InvalidPhoneOrder(id) => write!(f, "invalid Hearth phone order for card {id:?}"),
            Self::SerializationFailed => f.write_str("could not serialize Hearth layout"),
        }
    }
}

impl std::error::Error for LayoutError {}

/// Constructs the only supported card path for an ID.
pub fn card_path(id: &str) -> Option<String> {
    safe_card_id(id).then(|| format!("{CARDS_PREFIX}{id}.html"))
}

/// Whether a path names one of Hearth's hidden artifact card files.
pub fn is_card_path(path: &str) -> bool {
    path.strip_prefix(CARDS_PREFIX)
        .and_then(|name| name.strip_suffix(".html"))
        .is_some_and(|id| card_path(id).as_deref() == Some(path))
}

/// Parses and validates a version 1 Hearth layout, retaining unknown fields.
pub fn validate_layout(source: &str) -> Result<HearthLayout, LayoutError> {
    if source.len() > MAX_LAYOUT_BYTES {
        return Err(LayoutError::TooLarge);
    }
    let layout: HearthLayout =
        serde_json::from_str(source).map_err(|_| LayoutError::InvalidJson)?;
    if layout.version != 1 {
        return Err(LayoutError::UnsupportedVersion(layout.version));
    }
    let mut ids = BTreeSet::new();
    for card in &layout.cards {
        if !safe_card_id(&card.id) {
            return Err(LayoutError::UnsafeCardId(card.id.clone()));
        }
        if !ids.insert(card.id.as_str()) {
            return Err(LayoutError::DuplicateCardId(card.id.clone()));
        }
        if card.phone_order > MAX_PHONE_ORDER {
            return Err(LayoutError::InvalidPhoneOrder(card.id.clone()));
        }
        if !valid_rect(&card.grid.wide, 12)
            || card
                .grid
                .medium
                .as_ref()
                .is_some_and(|rect| !valid_rect(rect, 8))
        {
            return Err(LayoutError::InvalidGrid(card.id.clone()));
        }
    }
    Ok(layout)
}

/// Serializes a validated layout with stable pretty JSON and one trailing newline.
pub fn serialize_layout(layout: &HearthLayout) -> Result<String, LayoutError> {
    let mut source =
        serde_json::to_string_pretty(layout).map_err(|_| LayoutError::SerializationFailed)?;
    source.push('\n');
    validate_layout(&source)?;
    Ok(source)
}

/// Initial Hearth arrangement for a new Frostflake vault. Hosts decide when
/// it is appropriate to write this value; existing vaults are never seeded
/// implicitly by the core.
pub fn default_layout() -> HearthLayout {
    let cards = [
        ("tasks", "Tasks", "tasks", 0, 0),
        ("notes", "Notes", "notes", 6, 0),
        ("quick-capture", "Quick capture", "quick-capture", 0, 4),
        ("daily-note", "Daily note", "daily-note", 6, 4),
    ]
    .into_iter()
    .enumerate()
    .map(|(index, (id, title, template, x, y))| HearthCard {
        id: id.to_owned(),
        title: title.to_owned(),
        template: Some(template.to_owned()),
        grid: HearthGrid {
            wide: HearthGridRect {
                x,
                y,
                w: 6,
                h: 4,
                extra: BTreeMap::new(),
            },
            medium: Some(HearthGridRect {
                x: (index as u32 % 2) * 4,
                y: (index as u32 / 2) * 4,
                w: 4,
                h: 4,
                extra: BTreeMap::new(),
            }),
            extra: BTreeMap::new(),
        },
        phone_order: index as u32,
        grid_updated_at: None,
        phone_updated_at: None,
        extra: BTreeMap::from([(
            "artifact".to_owned(),
            Value::String(format!("cards/{id}.html")),
        )]),
    })
    .collect();
    HearthLayout {
        version: 1,
        cards,
        extra: BTreeMap::from([(
            "columns".to_owned(),
            serde_json::json!({"wide": 12, "medium": 8, "phone": 1}),
        )]),
    }
}

fn safe_card_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn valid_rect(rect: &HearthGridRect, columns: u32) -> bool {
    rect.w > 0
        && rect.h > 0
        && rect.x <= MAX_GRID_COORDINATE
        && rect.y <= MAX_GRID_COORDINATE
        && rect.w <= MAX_GRID_COORDINATE
        && rect.h <= MAX_GRID_COORDINATE
        && rect
            .x
            .checked_add(rect.w)
            .is_some_and(|right| right <= columns)
        && rect
            .y
            .checked_add(rect.h)
            .is_some_and(|bottom| bottom <= MAX_GRID_COORDINATE)
}

/// Dispatches the layout's conservative card-aware merge only for its exact path.
/// Other text files continue through the ordinary Markdown/HTML merge rules.
pub fn merge3_for_path(path: &str, base: &str, ours: &str, theirs: &str) -> Merge {
    if path == LAYOUT_PATH {
        merge_layout3(base, ours, theirs)
    } else {
        merge::merge3(base, ours, theirs)
    }
}

/// Path-aware conflict description paired with [`merge3_for_path`]. Layout
/// overlap is structural, but both JSON versions remain ordinary text data.
pub fn conflict_info_for_path(
    path: &str,
    base: &str,
    ours: &str,
    theirs: &str,
) -> Option<ConflictInfo> {
    if path != LAYOUT_PATH {
        return merge::conflict_info(base, ours, theirs);
    }
    if matches!(merge_layout3(base, ours, theirs), Merge::Clean(_)) {
        return None;
    }
    Some(ConflictInfo {
        kind: ConflictKind::Structure,
        ranges: Vec::new(),
        base: Some(base.to_owned()),
        ours: ours.to_owned(),
        theirs: theirs.to_owned(),
    })
}

/// Merges Hearth layout entries by card ID, then merges object fields recursively.
/// A one-sided remove wins over an unchanged card; if the other side edited it,
/// the edited card survives so a concurrent move/edit remains recoverable.
/// Swapping the two sides changes nothing.
pub fn merge_layout3(base: &str, ours: &str, theirs: &str) -> Merge {
    let (theirs, ours) = merge::in_order(ours, theirs);
    let (Ok(base_layout), Ok(ours_layout), Ok(theirs_layout)) = (
        validate_layout(base),
        validate_layout(ours),
        validate_layout(theirs),
    ) else {
        return Merge::Conflict;
    };
    if ours == theirs || theirs == base {
        return Merge::Clean(ours.to_owned());
    }
    if ours == base {
        return Merge::Clean(theirs.to_owned());
    }
    let (Ok(base_value), Ok(ours_value), Ok(theirs_value)) = (
        serde_json::to_value(base_layout),
        serde_json::to_value(ours_layout),
        serde_json::to_value(theirs_layout),
    ) else {
        return Merge::Conflict;
    };
    let (Some(base_object), Some(ours_object), Some(theirs_object)) = (
        base_value.as_object(),
        ours_value.as_object(),
        theirs_value.as_object(),
    ) else {
        return Merge::Conflict;
    };
    let (Some(base_cards), Some(ours_cards), Some(theirs_cards)) = (
        cards_by_id(base_object.get("cards")),
        cards_by_id(ours_object.get("cards")),
        cards_by_id(theirs_object.get("cards")),
    ) else {
        return Merge::Conflict;
    };

    let mut base_rest = base_object.clone();
    let mut ours_rest = ours_object.clone();
    let mut theirs_rest = theirs_object.clone();
    base_rest.remove("cards");
    ours_rest.remove("cards");
    theirs_rest.remove("cards");
    let Some(Some(mut merged)) = merge_values(
        Some(&Value::Object(base_rest)),
        Some(&Value::Object(ours_rest)),
        Some(&Value::Object(theirs_rest)),
    ) else {
        return Merge::Conflict;
    };
    let Some(root) = merged.as_object_mut() else {
        return Merge::Conflict;
    };

    let ids: BTreeSet<_> = base_cards
        .keys()
        .chain(ours_cards.keys())
        .chain(theirs_cards.keys())
        .cloned()
        .collect();
    let mut cards = Vec::new();
    for id in ids {
        let b = base_cards.get(&id);
        let o = ours_cards.get(&id);
        let t = theirs_cards.get(&id);
        let selected = match (b, o, t) {
            (None, Some(o), Some(t)) if o == t => Some(o.clone()),
            (None, Some(_), Some(_)) => return Merge::Conflict,
            (None, Some(o), None) => Some(o.clone()),
            (None, None, Some(t)) => Some(t.clone()),
            (Some(_), None, None) => None,
            (Some(b), None, Some(t)) if t == b => None,
            (Some(_), None, Some(t)) => Some(t.clone()),
            (Some(b), Some(o), None) if o == b => None,
            (Some(_), Some(o), None) => Some(o.clone()),
            (Some(b), Some(o), Some(t)) => match merge_card(b, o, t) {
                Some(card) => Some(card),
                None => return Merge::Conflict,
            },
            (None, None, None) => None,
        };
        if let Some(card) = selected {
            cards.push(card);
        }
    }
    cards.sort_by(|left, right| {
        let order = |value: &Value| {
            value
                .get("phoneOrder")
                .and_then(Value::as_u64)
                .unwrap_or(u64::MAX)
        };
        order(left).cmp(&order(right)).then_with(|| {
            left.get("id")
                .and_then(Value::as_str)
                .cmp(&right.get("id").and_then(Value::as_str))
        })
    });
    root.insert("cards".to_owned(), Value::Array(cards));
    match serde_json::to_string_pretty(&merged) {
        Ok(mut text) => {
            text.push('\n');
            if validate_layout(&text).is_ok() {
                Merge::Clean(text)
            } else {
                Merge::Conflict
            }
        }
        Err(_) => Merge::Conflict,
    }
}

fn merge_card(base: &Value, ours: &Value, theirs: &Value) -> Option<Value> {
    let (base_object, ours_object, theirs_object) =
        (base.as_object()?, ours.as_object()?, theirs.as_object()?);
    let grid = merge_grid(
        base_object.get("grid")?,
        ours_object.get("grid")?,
        theirs_object.get("grid")?,
        ours_object.get("gridUpdatedAt"),
        theirs_object.get("gridUpdatedAt"),
    )?;
    let phone_order = merge_geometry_field(
        base_object.get("phoneOrder"),
        ours_object.get("phoneOrder"),
        theirs_object.get("phoneOrder"),
        ours_object.get("phoneUpdatedAt").and_then(Value::as_u64),
        theirs_object.get("phoneUpdatedAt").and_then(Value::as_u64),
    )?;
    let grid_clock = merge_clock_value(
        base_object.get("gridUpdatedAt"),
        ours_object.get("gridUpdatedAt"),
        theirs_object.get("gridUpdatedAt"),
    )?;
    let phone_clock = merge_clock_value(
        base_object.get("phoneUpdatedAt"),
        ours_object.get("phoneUpdatedAt"),
        theirs_object.get("phoneUpdatedAt"),
    )?;

    let mut base_copy = base_object.clone();
    let mut ours_copy = ours_object.clone();
    let mut theirs_copy = theirs_object.clone();
    for object in [&mut base_copy, &mut ours_copy, &mut theirs_copy] {
        object.insert("grid".to_owned(), grid.clone());
        object.insert("phoneOrder".to_owned(), phone_order.clone());
        set_optional(object, "gridUpdatedAt", grid_clock.clone());
        set_optional(object, "phoneUpdatedAt", phone_clock.clone());
    }
    merge_values(
        Some(&Value::Object(base_copy)),
        Some(&Value::Object(ours_copy)),
        Some(&Value::Object(theirs_copy)),
    )?
}

fn merge_grid(
    base: &Value,
    ours: &Value,
    theirs: &Value,
    ours_clock: Option<&Value>,
    theirs_clock: Option<&Value>,
) -> Option<Value> {
    let (base_object, ours_object, theirs_object) =
        (base.as_object()?, ours.as_object()?, theirs.as_object()?);
    let mut base_rest = base_object.clone();
    let mut ours_rest = ours_object.clone();
    let mut theirs_rest = theirs_object.clone();
    for key in ["wide", "medium"] {
        base_rest.remove(key);
        ours_rest.remove(key);
        theirs_rest.remove(key);
    }
    let Some(Some(Value::Object(mut result))) = merge_values(
        Some(&Value::Object(base_rest)),
        Some(&Value::Object(ours_rest)),
        Some(&Value::Object(theirs_rest)),
    ) else {
        return None;
    };
    for key in ["wide", "medium"] {
        let b = base_object.get(key);
        let o = ours_object.get(key);
        let t = theirs_object.get(key);
        let selected = merge_rect(
            b,
            o,
            t,
            clock_at(ours_clock, key),
            clock_at(theirs_clock, key),
        )?;
        if let Some(selected) = selected {
            result.insert(key.to_owned(), selected);
        }
    }
    Some(Value::Object(result))
}

fn merge_rect(
    base: Option<&Value>,
    ours: Option<&Value>,
    theirs: Option<&Value>,
    ours_clock: Option<u64>,
    theirs_clock: Option<u64>,
) -> Option<Option<Value>> {
    if let Some(merged) = merge_values(base, ours, theirs) {
        return Some(merged);
    }
    let (Some(ours_value), Some(theirs_value)) = (ours, theirs) else {
        return None;
    };
    let (Some(ours_object), Some(theirs_object)) =
        (ours_value.as_object(), theirs_value.as_object())
    else {
        return None;
    };
    let empty_base = Map::new();
    let base_object = match base {
        Some(value) => value.as_object()?,
        None => &empty_base,
    };
    let mut base_rest = base_object.clone();
    let mut ours_rest = ours_object.clone();
    let mut theirs_rest = theirs_object.clone();
    for key in ["x", "y", "w", "h"] {
        base_rest.remove(key);
        ours_rest.remove(key);
        theirs_rest.remove(key);
    }
    let Some(Some(Value::Object(mut result))) = merge_values(
        Some(&Value::Object(base_rest)),
        Some(&Value::Object(ours_rest)),
        Some(&Value::Object(theirs_rest)),
    ) else {
        return None;
    };
    for key in ["x", "y", "w", "h"] {
        let value = merge_geometry_field(
            base_object.get(key),
            ours_object.get(key),
            theirs_object.get(key),
            ours_clock,
            theirs_clock,
        )?;
        result.insert(key.to_owned(), value);
    }
    Some(Some(Value::Object(result)))
}

fn merge_geometry_field(
    base: Option<&Value>,
    ours: Option<&Value>,
    theirs: Option<&Value>,
    ours_clock: Option<u64>,
    theirs_clock: Option<u64>,
) -> Option<Value> {
    if let Some(Some(value)) = merge_values(base, ours, theirs) {
        return Some(value);
    }
    let (Some(ours_clock), Some(theirs_clock)) = (ours_clock, theirs_clock) else {
        return None;
    };
    if ours_clock == theirs_clock {
        return None;
    }
    if ours_clock > theirs_clock {
        ours.cloned()
    } else {
        theirs.cloned()
    }
}

fn merge_clock_value(
    base: Option<&Value>,
    ours: Option<&Value>,
    theirs: Option<&Value>,
) -> Option<Option<Value>> {
    if let Some(merged) = merge_values(base, ours, theirs) {
        return Some(merged);
    }
    if let (Some(ours_object), Some(theirs_object)) = (
        ours.and_then(Value::as_object),
        theirs.and_then(Value::as_object),
    ) {
        let empty_base = Map::new();
        let base_object = match base {
            Some(value) => value.as_object()?,
            None => &empty_base,
        };
        let keys: BTreeSet<_> = base_object
            .keys()
            .chain(ours_object.keys())
            .chain(theirs_object.keys())
            .cloned()
            .collect();
        let mut merged = Map::new();
        for key in keys {
            if let Some(value) = merge_clock_value(
                base_object.get(&key),
                ours_object.get(&key),
                theirs_object.get(&key),
            )? {
                merged.insert(key, value);
            }
        }
        return Some(Some(Value::Object(merged)));
    }
    let (Some(ours_clock), Some(theirs_clock)) =
        (ours.and_then(Value::as_u64), theirs.and_then(Value::as_u64))
    else {
        return None;
    };
    Some(Some(Value::from(ours_clock.max(theirs_clock))))
}

fn clock_at(value: Option<&Value>, key: &str) -> Option<u64> {
    value?.get(key)?.as_u64()
}

fn set_optional(object: &mut Map<String, Value>, key: &str, value: Option<Value>) {
    if let Some(value) = value {
        object.insert(key.to_owned(), value);
    } else {
        object.remove(key);
    }
}

fn cards_by_id(value: Option<&Value>) -> Option<BTreeMap<String, Value>> {
    let cards = value?.as_array()?;
    let mut result = BTreeMap::new();
    for card in cards {
        let id = card.get("id")?.as_str()?.to_owned();
        if result.insert(id, card.clone()).is_some() {
            return None;
        }
    }
    Some(result)
}

/// `None` is conflict; `Some(None)` means the merged property is absent.
fn merge_values(
    base: Option<&Value>,
    ours: Option<&Value>,
    theirs: Option<&Value>,
) -> Option<Option<Value>> {
    if ours == theirs {
        return Some(ours.cloned());
    }
    if ours == base {
        return Some(theirs.cloned());
    }
    if theirs == base {
        return Some(ours.cloned());
    }
    let (Some(ours_value), Some(theirs_value)) = (ours, theirs) else {
        return None;
    };
    let (Some(ours_object), Some(theirs_object)) =
        (ours_value.as_object(), theirs_value.as_object())
    else {
        return None;
    };
    let empty_base = Map::new();
    let base_object = match base {
        Some(value) => value.as_object()?,
        None => &empty_base,
    };
    let keys: BTreeSet<_> = base_object
        .keys()
        .chain(ours_object.keys())
        .chain(theirs_object.keys())
        .cloned()
        .collect();
    let mut result = Map::new();
    for key in keys {
        if let Some(value) = merge_values(
            base_object.get(&key),
            ours_object.get(&key),
            theirs_object.get(&key),
        )? {
            result.insert(key, value);
        }
    }
    Some(Some(Value::Object(result)))
}
