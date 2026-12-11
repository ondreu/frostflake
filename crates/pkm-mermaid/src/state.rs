//! State diagram line parsing. A line is typed only when it parses
//! cleanly and completely; anything else stays opaque.
//!
//! Supported forms (see `docs/mermaid-editor.md`): `stateDiagram` /
//! `stateDiagram-v2` headers; bare and `state`-keyword declarations;
//! `state "desc" as id`; `id: description`; transitions `A --> B` with
//! an optional `: label` and `[*]` start/end endpoints; composites
//! `state Id {` … `}` (nested) with an optional description line and an
//! optional per-composite `direction`; choice/fork/join pseudostates
//! (`state id <<choice>>` etc.); notes `note left/right of Id : text`
//! and the block form ending in `end note`; the `--` concurrency
//! separator; and top-level/composite `direction` lines. Styling lines
//! (`classDef`, `class`, `:::`) stay opaque.

use crate::flow::skip_ws;
use crate::model::{Item, Line};

/// A state identifier as read on one line.
#[derive(Clone, Debug)]
pub struct StateId {
    pub id: String,
    pub span: (usize, usize),
}

/// A state declaration occurrence.
#[derive(Clone, Debug)]
pub struct StateDecl {
    /// The state id (`[*]` never declares).
    pub id: String,
    /// Span of the id token.
    pub id_span: (usize, usize),
    /// The description when written on this line (`state "d" as id`).
    pub description: Option<String>,
    pub description_span: Option<(usize, usize)>,
    /// `<<choice>>` / `<<fork>>` / `<<join>>` marker text when present.
    pub pseudo: Option<String>,
    pub pseudo_span: Option<(usize, usize)>,
    /// Whether the line used the `state` keyword.
    pub has_keyword: bool,
    /// Whether this declaration opens a composite (`state Id {`).
    pub composite: bool,
    /// Span of the `{` when the line opens a composite.
    pub brace_span: Option<(usize, usize)>,
    /// Span of the whole decl text after indent (without trailing `;`).
    pub span: (usize, usize),
}

/// A transition occurrence.
#[derive(Clone, Debug)]
pub struct TransitionOcc {
    pub from: String,
    pub from_span: (usize, usize),
    pub to: String,
    pub to_span: (usize, usize),
    /// The label as read; `None` when the transition carries none.
    pub label: Option<String>,
    /// Span of the label text (after `:`, trimmed).
    pub label_span: Option<(usize, usize)>,
    /// Span of the colon separator, when present.
    pub colon_span: Option<usize>,
    /// Span of the whole `A --> B[: label]` text.
    pub span: (usize, usize),
}

/// A state note occurrence (`note left/right of Id …`).
#[derive(Clone, Debug)]
pub struct StateNoteOcc {
    pub position: String, // "right" | "left"
    pub state: String,
    pub state_span: (usize, usize),
    /// Inline note text; `None` for the block form.
    pub text: Option<String>,
    pub text_span: Option<(usize, usize)>,
    pub block: bool,
}

/// A typed state line.
#[derive(Clone, Debug)]
pub enum StateLine {
    Decl(StateDecl),
    /// `id: description` (the description may live on its own line).
    Description {
        id: String,
        id_span: (usize, usize),
        description: String,
        description_span: (usize, usize),
    },
    Transition(TransitionOcc),
    CompositeStart(StateDecl),
    CompositeEnd,
    Direction(String),
    Note(StateNoteOcc),
    NoteBody,
    NoteEnd,
    Concurrency,
    Opaque,
}

/// Parses every line of a state body. A header line is normalised to
/// `Item::Header` (it is the diagram header the model dir reads from).
pub fn parse_items(lines: &[Line], _body: &str) -> Vec<Item> {
    let mut items = Vec::with_capacity(lines.len());
    let mut seen_header = false;
    let mut in_note = false;
    let mut in_frontmatter = false;
    for (index, line) in lines.iter().enumerate() {
        let trimmed = line.text.trim();
        if !seen_header && trimmed == "---" {
            in_frontmatter = !in_frontmatter;
            items.push(Item::Frontmatter);
            continue;
        }
        if in_frontmatter {
            items.push(Item::Frontmatter);
            continue;
        }
        if trimmed.is_empty() {
            items.push(Item::Blank);
            continue;
        }
        if trimmed.starts_with("%%") {
            items.push(Item::Comment);
            continue;
        }
        if !seen_header {
            seen_header = true;
            items.push(Item::Header);
            continue;
        }
        if in_note {
            if trimmed == "end note" {
                in_note = false;
                items.push(Item::NoteEnd);
            } else {
                items.push(Item::NoteBody);
            }
            continue;
        }
        items.push(match parse_state_line(&line.text) {
            StateLine::Decl(_) => Item::StateDecl(index),
            StateLine::Description { .. } => Item::StateDesc(index),
            StateLine::Transition(_) => Item::Transition(index),
            StateLine::CompositeStart(_) => Item::CompositeStart(index),
            StateLine::CompositeEnd => Item::CompositeEnd,
            StateLine::Direction(_) => Item::Direction(index),
            StateLine::Note(occ) => {
                if occ.block {
                    in_note = true;
                }
                Item::StateNote(index)
            }
            StateLine::NoteBody => Item::NoteBody,
            StateLine::NoteEnd => Item::NoteEnd,
            StateLine::Concurrency => Item::Concurrency,
            StateLine::Opaque => Item::Opaque,
        });
    }
    items
}

/// Parses one state line (not blank/comment/header/note-body).
pub fn parse_state_line(text: &str) -> StateLine {
    let indent = text.len() - text.trim_start().len();
    let rest = &text[indent..];
    let trimmed = rest.trim_end();
    if trimmed == "--" {
        return StateLine::Concurrency;
    }
    if trimmed == "}" {
        return StateLine::CompositeEnd;
    }
    if let Some(after) = keyword_of(rest, "direction") {
        let word = after.trim().trim_end_matches(';').trim();
        if crate::flow::is_direction(word) {
            return StateLine::Direction(word.to_owned());
        }
        return StateLine::Opaque;
    }
    if let Some(after) = keyword_of(rest, "note") {
        return parse_note(text, indent + "note".len(), after).unwrap_or(StateLine::Opaque);
    }
    if let Some(decl) = parse_state_decl(text, indent) {
        if decl.composite {
            return StateLine::CompositeStart(decl);
        }
        return StateLine::Decl(decl);
    }
    if let Some((id, id_span, desc, desc_span)) = parse_description_line(text, indent) {
        return StateLine::Description {
            id,
            id_span,
            description: desc,
            description_span: desc_span,
        };
    }
    if let Some(occ) = parse_transition(text, indent) {
        return StateLine::Transition(occ);
    }
    StateLine::Opaque
}

fn keyword_of<'a>(rest: &'a str, word: &str) -> Option<&'a str> {
    let after = rest.strip_prefix(word)?;
    if after.is_empty() {
        return Some(after);
    }
    let first = after.chars().next().unwrap();
    if first.is_whitespace() || first == ';' {
        Some(after)
    } else {
        None
    }
}

/// Reads a state id at `at`: `[*]`, a quoted string, or a bare run of
/// id characters (`[`/`]`/`:`/space/`-` end a bare id, except `[*]`).
/// Returns (id, span, end).
pub fn read_state_id(text: &str, at: usize) -> Option<(String, (usize, usize), usize, bool)> {
    let at = skip_ws(text, at);
    if text[at..].starts_with("[*]") {
        return Some(("[*]".to_owned(), (at, at + 3), at + 3, false));
    }
    if text[at..].starts_with('"') {
        let close = crate::flow::find_quote_close(text, at)?;
        return Some((
            text[at + 1..close].to_owned(),
            (at + 1, close),
            close + 1,
            true,
        ));
    }
    let mut end = at;
    for ch in text[at..].chars() {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' || ch == '.' {
            end += ch.len_utf8();
        } else {
            break;
        }
    }
    if end == at {
        return None;
    }
    Some((text[at..end].to_owned(), (at, end), end, false))
}

fn read_quoted(text: &str, at: usize) -> Option<(String, (usize, usize), usize)> {
    let at = skip_ws(text, at);
    if !text[at..].starts_with('"') {
        return None;
    }
    let close = crate::flow::find_quote_close(text, at)?;
    Some((text[at + 1..close].to_owned(), (at + 1, close), close + 1))
}

/// The trailing `;` trimmed end of a line's content span.
fn content_end(text: &str) -> usize {
    let mut end = text.len();
    while end > 0 && (text.as_bytes()[end - 1] == b' ' || text.as_bytes()[end - 1] == b'\t') {
        end -= 1;
    }
    if end > 0 && text.as_bytes()[end - 1] == b';' {
        // `;` counts as a separator only when it is not inside a label;
        // decl/desc parsing checks the remainder after it is empty-ish.
        end -= 1;
        while end > 0 && (text.as_bytes()[end - 1] == b' ' || text.as_bytes()[end - 1] == b'\t') {
            end -= 1;
        }
    }
    end
}

fn parse_state_decl(text: &str, indent: usize) -> Option<StateDecl> {
    let rest = &text[indent..];
    let end = content_end(text);
    if let Some(after_kw) = keyword_of(rest, "state") {
        let kw_end = indent + "state".len();
        let _ = after_kw;
        // `state "desc" as id`
        let at = skip_ws(text, kw_end);
        if text[at..].starts_with('"') {
            let (desc, desc_span, after_desc) = read_quoted(text, at)?;
            let at2 = skip_ws(text, after_desc);
            if !text[at2..].starts_with("as") {
                return None;
            }
            let (id, id_span, id_end, _) = read_state_id(text, at2 + 2)?;
            if skip_ws(text, id_end) != end {
                return None;
            }
            return Some(StateDecl {
                id,
                id_span,
                description: Some(desc),
                description_span: Some(desc_span),
                pseudo: None,
                pseudo_span: None,
                has_keyword: true,
                composite: false,
                brace_span: None,
                span: (indent, end),
            });
        }
        // `state id [<<pseudo>>] [{]`
        let (id, id_span, mut cursor, _) = read_state_id(text, indent + "state".len())?;
        if id == "[*]" {
            return None;
        }
        let mut pseudo = None;
        let mut pseudo_span = None;
        cursor = skip_ws(text, cursor);
        if text[cursor..].starts_with("<<") {
            let close = text[cursor..].find(">>")? + cursor;
            let marker = &text[cursor..close + 2];
            if !matches!(
                marker,
                "<<choice>>" | "<<fork>>" | "<<join>>" | "<<concurrent>>"
            ) {
                // Unknown stereotype: still readable as a marker.
            }
            pseudo = Some(marker.to_owned());
            pseudo_span = Some((cursor, close + 2));
            cursor = skip_ws(text, close + 2);
        }
        let mut composite = false;
        let mut brace_span = None;
        if cursor < end && text[cursor..].starts_with('{') {
            composite = true;
            brace_span = Some((cursor, end));
            cursor = end;
        }
        if cursor != end {
            return None;
        }
        return Some(StateDecl {
            id,
            id_span,
            description: None,
            description_span: None,
            pseudo,
            pseudo_span,
            has_keyword: true,
            composite,
            brace_span,
            span: (indent, end),
        });
    }
    // Bare declaration: a single id and nothing else.
    let (id, id_span, id_end, _) = read_state_id(text, indent)?;
    if id == "[*]" {
        return None;
    }
    if skip_ws(text, id_end) != end {
        return None;
    }
    Some(StateDecl {
        id,
        id_span,
        description: None,
        description_span: None,
        pseudo: None,
        pseudo_span: None,
        has_keyword: false,
        composite: false,
        brace_span: None,
        span: (indent, end),
    })
}

type DescriptionParts = (String, (usize, usize), String, (usize, usize));

fn parse_description_line(text: &str, at: usize) -> Option<DescriptionParts> {
    let (id, id_span, mut cursor, _) = read_state_id(text, at)?;
    if id == "[*]" {
        return None;
    }
    cursor = skip_ws(text, cursor);
    if !text[cursor..].starts_with(':') {
        return None;
    }
    // A transition also contains ':'; a description line is `id: text`
    // with no ` --> ` before the colon. The caller tries decl first and
    // transition parse requires an arrow, so reaching here with an
    // arrow in the text means it is a transition, not a description.
    if text[..cursor].contains("-->") {
        return None;
    }
    let raw_start = cursor + 1;
    let raw_end = content_end(text);
    if raw_end <= raw_start {
        return None;
    }
    let raw = &text[raw_start..raw_end];
    let trim_start = raw.len() - raw.trim_start().len();
    let desc = raw.trim();
    if desc.is_empty() {
        return None;
    }
    let span = (raw_start + trim_start, raw_start + trim_start + desc.len());
    Some((id, id_span, desc.to_owned(), span))
}

fn parse_transition(text: &str, indent: usize) -> Option<TransitionOcc> {
    let (from, from_span, mut cursor, _) = read_state_id(text, indent)?;
    cursor = skip_ws(text, cursor);
    // Optional `:::class` styling after an endpoint stays opaque: the
    // transition parses only with the plain arrow next.
    if !text[cursor..].starts_with("-->") {
        return None;
    }
    let arrow_end = cursor + 3;
    let (to, to_span, to_end, _) = read_state_id(text, arrow_end)?;
    let mut end_probe = to_end;
    // A `:::style` suffix makes the whole line opaque (we do not type it).
    let probe = skip_ws(text, end_probe);
    if text[probe..].starts_with(":::") {
        return None;
    }
    let _ = &mut end_probe;
    let end = content_end(text);
    let mut label = None;
    let mut label_span = None;
    let mut colon_span = None;
    let after_to = skip_ws(text, to_end);
    if after_to < end {
        if !text[after_to..].starts_with(':') {
            return None;
        }
        colon_span = Some(after_to);
        let raw_start = after_to + 1;
        let raw = &text[raw_start..end];
        let trim_start = raw.len() - raw.trim_start().len();
        let trimmed = raw.trim();
        let span = (
            raw_start + trim_start,
            raw_start + trim_start + trimmed.len(),
        );
        label = Some(trimmed.to_owned());
        label_span = Some(span);
    }
    Some(TransitionOcc {
        from,
        from_span,
        to,
        to_span,
        label,
        label_span,
        colon_span,
        span: (indent, end),
    })
}

fn parse_note(text: &str, at: usize, after: &str) -> Option<StateLine> {
    let after_trimmed = after.trim_start();
    let (position, word_len) = if after_trimmed.starts_with("right") {
        ("right", 5usize)
    } else if after_trimmed.starts_with("left") {
        ("left", 4usize)
    } else {
        return None;
    };
    let mut cursor = at + (after.len() - after_trimmed.len()) + word_len;
    cursor = skip_ws(text, cursor);
    if !text[cursor..].starts_with("of") {
        return None;
    }
    cursor += 2;
    let (state, state_span, end, _) = read_state_id(text, cursor)?;
    let end_all = content_end(text);
    // Inline form: `note right of Id : text`
    let probe = skip_ws(text, end);
    if probe < end_all && text[probe..].starts_with(':') {
        let raw_start = probe + 1;
        let raw = &text[raw_start..end_all];
        let trim_start = raw.len() - raw.trim_start().len();
        let trimmed = raw.trim();
        let span = (
            raw_start + trim_start,
            raw_start + trim_start + trimmed.len(),
        );
        return Some(StateLine::Note(StateNoteOcc {
            position: position.to_owned(),
            state,
            state_span,
            text: Some(trimmed.to_owned()),
            text_span: Some(span),
            block: false,
        }));
    }
    if probe != end_all {
        return None;
    }
    // Block form: the following lines are body until `end note`.
    Some(StateLine::Note(StateNoteOcc {
        position: position.to_owned(),
        state,
        state_span,
        text: None,
        text_span: None,
        block: true,
    }))
}

/// Writes a state id as a transition endpoint / declaration: quoted
/// when it cannot be bare.
pub fn write_id(id: &str) -> String {
    if id == "[*]" {
        return "[*]".to_owned();
    }
    if !id.is_empty()
        && id
            .chars()
            .all(|ch| ch.is_alphanumeric() || ch == '_' || ch == '-' || ch == '.')
    {
        id.to_owned()
    } else {
        format!("\"{}\"", id.replace('"', "&quot;"))
    }
}

/// The direction word on a `direction …` line is validated by the
/// caller; this is the canonical list re-exported for the editor.
pub fn is_direction(word: &str) -> bool {
    crate::flow::is_direction(word)
}

// --------------------------------------------------------------- model

/// One state in the typed model.
#[derive(Clone, Debug)]
pub struct StateInfo {
    pub id: String,
    pub description: Option<String>,
    pub kind: String,
    pub composite: bool,
    pub parent: Option<String>,
    pub direction: Option<String>,
    pub direction_line: Option<usize>,
    pub line: usize,
    pub decl_lines: Vec<usize>,
    pub desc_lines: Vec<usize>,
    pub desc_spans: Vec<(usize, usize)>,
    pub quoted_line: Option<usize>,
    pub quoted_span: Option<(usize, usize)>,
    pub start_line: Option<usize>,
    pub end_line: Option<usize>,
}

/// One transition in the typed model.
#[derive(Clone, Debug)]
pub struct TransitionInfo {
    pub occ: TransitionOcc,
    pub line: usize,
}

/// One note in the typed model (block text already joined).
#[derive(Clone, Debug)]
pub struct NoteInfo {
    pub position: String,
    pub state: String,
    pub text: String,
    pub line: usize,
    pub block: bool,
    pub end_line: Option<usize>,
}

/// The whole typed state model.
#[derive(Clone, Debug)]
pub struct StateModel {
    pub direction: Option<String>,
    pub direction_line: Option<usize>,
    pub header_line: Option<usize>,
    pub states: Vec<StateInfo>,
    pub transitions: Vec<TransitionInfo>,
    pub notes: Vec<NoteInfo>,
}

fn pseudo_kind(pseudo: &Option<String>) -> &'static str {
    match pseudo.as_deref() {
        Some("<<choice>>") => "choice",
        Some("<<fork>>") => "fork",
        Some("<<join>>") => "join",
        _ => "state",
    }
}

/// Builds the typed model from a parsed diagram.
pub fn build_model(diagram: &crate::model::Diagram) -> StateModel {
    let mut model = StateModel {
        direction: None,
        direction_line: None,
        header_line: None,
        states: Vec::new(),
        transitions: Vec::new(),
        notes: Vec::new(),
    };
    let mut stack: Vec<String> = Vec::new();
    let index_of = |model: &StateModel, id: &str| model.states.iter().position(|s| s.id == id);
    let register =
        |model: &mut StateModel, id: &str, line: usize, parent: &Option<String>| -> usize {
            if let Some(at) = index_of(model, id) {
                return at;
            }
            model.states.push(StateInfo {
                id: id.to_owned(),
                description: None,
                kind: "state".to_owned(),
                composite: false,
                parent: parent.clone(),
                direction: None,
                direction_line: None,
                line,
                decl_lines: Vec::new(),
                desc_lines: Vec::new(),
                desc_spans: Vec::new(),
                quoted_line: None,
                quoted_span: None,
                start_line: None,
                end_line: None,
            });
            model.states.len() - 1
        };
    let mut note_at: Option<usize> = None;
    let mut note_lines: Vec<String> = Vec::new();
    for (index, item) in diagram.items.iter().enumerate() {
        match item {
            Item::Header => model.header_line = Some(index),
            Item::Direction(_) => {
                if let StateLine::Direction(word) = parse_state_line(&diagram.lines[index].text) {
                    match stack.last().cloned() {
                        None => {
                            model.direction = Some(word);
                            model.direction_line = Some(index);
                        }
                        Some(top) => {
                            let at = register(&mut model, &top, index, &None);
                            model.states[at].direction = Some(word);
                            model.states[at].direction_line = Some(index);
                        }
                    }
                }
            }
            Item::CompositeStart(_) => {
                if let StateLine::CompositeStart(decl) =
                    parse_state_line(&diagram.lines[index].text)
                {
                    let parent = stack.last().cloned();
                    let at = register(&mut model, &decl.id, index, &parent);
                    let st = &mut model.states[at];
                    st.composite = true;
                    st.kind = pseudo_kind(&decl.pseudo).to_owned();
                    st.start_line = Some(index);
                    st.decl_lines.push(index);
                    stack.push(decl.id.clone());
                }
            }
            Item::CompositeEnd => {
                if let Some(id) = stack.pop() {
                    if let Some(at) = index_of(&model, &id) {
                        model.states[at].end_line = Some(index + 1);
                    }
                }
            }
            Item::StateDecl(_) => {
                if let StateLine::Decl(decl) = parse_state_line(&diagram.lines[index].text) {
                    let parent = stack.last().cloned();
                    let at = register(&mut model, &decl.id, index, &parent);
                    let st = &mut model.states[at];
                    if decl.description.is_some() {
                        st.description = decl.description.clone();
                        st.quoted_line = Some(index);
                        st.quoted_span = decl.description_span;
                    }
                    let kind = pseudo_kind(&decl.pseudo);
                    if kind != "state" {
                        st.kind = kind.to_owned();
                    }
                    if !st.decl_lines.contains(&index) {
                        st.decl_lines.push(index);
                    }
                }
            }
            Item::StateDesc(_) => {
                if let StateLine::Description {
                    id,
                    description,
                    description_span,
                    ..
                } = parse_state_line(&diagram.lines[index].text)
                {
                    let parent = stack.last().cloned();
                    let at = register(&mut model, &id, index, &parent);
                    let st = &mut model.states[at];
                    st.description = Some(description);
                    st.desc_lines.push(index);
                    st.desc_spans.push(description_span);
                }
            }
            Item::Transition(_) => {
                if let StateLine::Transition(occ) = parse_state_line(&diagram.lines[index].text) {
                    let parent = stack.last().cloned();
                    if occ.from != "[*]" {
                        register(&mut model, &occ.from, index, &parent);
                    }
                    if occ.to != "[*]" {
                        register(&mut model, &occ.to, index, &parent);
                    }
                    model.transitions.push(TransitionInfo { occ, line: index });
                }
            }
            Item::StateNote(_) => {
                if let StateLine::Note(occ) = parse_state_line(&diagram.lines[index].text) {
                    model.notes.push(NoteInfo {
                        position: occ.position.clone(),
                        state: occ.state.clone(),
                        text: occ.text.clone().unwrap_or_default(),
                        line: index,
                        block: occ.block,
                        end_line: None,
                    });
                    if occ.block {
                        note_at = Some(model.notes.len() - 1);
                        note_lines = Vec::new();
                    }
                }
            }
            Item::NoteBody => {
                if note_at.is_some() {
                    note_lines.push(diagram.lines[index].text.trim().to_owned());
                }
            }
            Item::NoteEnd => {
                if let Some(at) = note_at.take() {
                    model.notes[at].text = note_lines.join("\n");
                    model.notes[at].end_line = Some(index + 1);
                }
                let _ = &mut note_lines;
            }
            _ => {}
        }
    }
    model
}

/// The model as JSON (the `state` kind of `docs/mermaid-editor.md`).
pub fn model_value(model: &StateModel) -> serde_json::Value {
    use serde_json::json;
    let states: Vec<serde_json::Value> = model
        .states
        .iter()
        .map(|s| {
            json!({
                "id": s.id,
                "description": s.description,
                "kind": s.kind,
                "composite": s.composite,
                "parent": s.parent,
                "direction": s.direction,
                "line": s.line,
            })
        })
        .collect();
    let transitions: Vec<serde_json::Value> = model
        .transitions
        .iter()
        .enumerate()
        .map(|(index, t)| {
            json!({
                "from": t.occ.from,
                "to": t.occ.to,
                "label": t.occ.label,
                "line": t.line,
                "index": index,
            })
        })
        .collect();
    let notes: Vec<serde_json::Value> = model
        .notes
        .iter()
        .enumerate()
        .map(|(index, n)| {
            json!({
                "position": n.position,
                "state": n.state,
                "text": n.text,
                "line": n.line,
                "index": index,
            })
        })
        .collect();
    json!({
        "kind": "state",
        "direction": model.direction,
        "header_line": model.header_line,
        "states": states,
        "transitions": transitions,
        "notes": notes,
    })
}
