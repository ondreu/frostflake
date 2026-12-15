//! Flowchart line parsing. A line is typed only when it parses cleanly
//! and completely; anything else stays opaque.

use crate::model::{Item, Line};

/// A node occurrence on a line: its id, label, shape, and the byte spans
/// (relative to the line text) edits may replace.
#[derive(Clone, Debug)]
pub struct NodeOcc {
    pub id: String,
    /// The label as read (quotes removed); `None` for a bare id.
    pub label: Option<String>,
    /// Canonical shape name (`rect` for `[..]`, …).
    pub shape: &'static str,
    /// The source form, so a relabel can keep the same brackets.
    pub form: NodeForm,
    /// Span of the whole node (`A[Label]`, or just `A`).
    pub span: (usize, usize),
    /// Span of the label inside its brackets, quotes excluded.
    pub label_span: Option<(usize, usize)>,
    /// Span of the id, quotes excluded for a quoted id.
    pub id_span: (usize, usize),
    /// How the id was written: bare or `"quoted"`.
    pub id_quoted: bool,
}

/// The bracket spellings a node can take.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NodeForm {
    Bare,
    Rect,
    Round,
    Stadium,
    Subroutine,
    Cylindrical,
    Circle,
    DoubleCircle,
    Rhombus,
    Hexagon,
    Parallelogram,
    ParallelogramAlt,
    Trapezoid,
    TrapezoidAlt,
    Flag,
    /// The `@{ shape: …, label: … }` form; the label span is the quoted
    /// text inside `label: "…"`.
    At,
}

impl NodeForm {
    pub fn shape(self) -> &'static str {
        match self {
            Self::Bare | Self::Rect => "rect",
            Self::Round => "round",
            Self::Stadium => "stadium",
            Self::Subroutine => "subroutine",
            Self::Cylindrical => "cylindrical",
            Self::Circle => "circle",
            Self::DoubleCircle => "double-circle",
            Self::Rhombus => "rhombus",
            Self::Hexagon => "hexagon",
            Self::Parallelogram => "parallelogram",
            Self::ParallelogramAlt => "parallelogram-alt",
            Self::Trapezoid => "trapezoid",
            Self::TrapezoidAlt => "trapezoid-alt",
            Self::Flag => "flag",
            Self::At => "rect",
        }
    }

    /// Opens/closes for a freshly written node of this form.
    fn brackets(self) -> (&'static str, &'static str) {
        match self {
            Self::Bare | Self::Rect => ("[", "]"),
            Self::Round => ("(", ")"),
            Self::Stadium => ("([", "])"),
            Self::Subroutine => ("[[", "]]"),
            Self::Cylindrical => ("[(", ")]"),
            Self::Circle => ("((", "))"),
            Self::DoubleCircle => ("(((", ")))"),
            Self::Rhombus => ("{", "}"),
            Self::Hexagon => ("{{", "}}"),
            Self::Parallelogram => ("[/", "/]"),
            Self::ParallelogramAlt => ("[\\", "\\]"),
            Self::Trapezoid => ("[/", "\\]"),
            Self::TrapezoidAlt => ("[\\", "/]"),
            Self::Flag => (">", "]"),
            Self::At => ("[", "]"),
        }
    }

    /// The `@{}` shape word for a canonical shape name.
    fn at_word(shape: &str) -> Option<&'static str> {
        Some(match shape {
            "rect" => "rect",
            "round" => "rounded",
            "stadium" => "stadium",
            "subroutine" => "subroutine",
            "cylindrical" | "cylinder" => "cylinder",
            "circle" => "circle",
            "double-circle" => "double-circle",
            "rhombus" | "diamond" => "diamond",
            "hexagon" => "hexagon",
            "parallelogram" => "parallelogram",
            "parallelogram-alt" => "parallelogram-alt",
            "trapezoid" => "trapezoid",
            "trapezoid-alt" => "trapezoid-alt",
            "flag" => "flag",
            "odd" => "odd",
            _ => return None,
        })
    }

    /// The canonical shape for an `@{ shape: … }` word (Mermaid's own
    /// names plus the spellings this crate accepts on write).
    pub fn from_at_word(word: &str) -> Option<&'static str> {
        Some(match word {
            "rect" | "square" => "rect",
            "rounded" | "round" => "round",
            "stadium" => "stadium",
            "subroutine" => "subroutine",
            "cylinder" | "cylindrical" => "cylindrical",
            "circle" => "circle",
            "double-circle" => "double-circle",
            "diamond" | "rhombus" => "rhombus",
            "hexagon" => "hexagon",
            "parallelogram" => "parallelogram",
            "parallelogram-alt" => "parallelogram-alt",
            "trapezoid" => "trapezoid",
            "trapezoid-alt" => "trapezoid-alt",
            "flag" => "flag",
            "odd" => "rect",
            _ => return None,
        })
    }

    /// The form that writes `shape` with brackets.
    pub fn from_shape(shape: &str) -> Option<Self> {
        Some(match shape {
            "rect" => Self::Rect,
            "round" => Self::Round,
            "stadium" => Self::Stadium,
            "subroutine" => Self::Subroutine,
            "cylindrical" | "cylinder" => Self::Cylindrical,
            "circle" => Self::Circle,
            "double-circle" => Self::DoubleCircle,
            "rhombus" | "diamond" => Self::Rhombus,
            "hexagon" => Self::Hexagon,
            "parallelogram" => Self::Parallelogram,
            "parallelogram-alt" => Self::ParallelogramAlt,
            "trapezoid" => Self::Trapezoid,
            "trapezoid-alt" => Self::TrapezoidAlt,
            "flag" => Self::Flag,
            _ => return None,
        })
    }

    pub fn is_supported(shape: &str) -> bool {
        Self::from_shape(shape).is_some() || shape == "odd"
    }
}

/// One arrow between two node occurrences on an edge line.
#[derive(Clone, Debug)]
pub struct EdgeOcc {
    /// Index into the line's node occurrences for the left endpoint.
    pub from: usize,
    pub to: usize,
    /// The arrow token as written (`-->`, `-.->`, `~~~`, …).
    pub arrow: String,
    /// Span of the arrow token.
    pub arrow_span: (usize, usize),
    /// The label as read; `None` when the edge carries none.
    pub label: Option<String>,
    /// Span of the label text (inside `|…|` or after `:`), quotes off.
    pub label_span: Option<(usize, usize)>,
    /// How the label was written.
    pub label_form: LabelForm,
    /// Span of the whole edge segment (`A --> B`, label included) so a
    /// deletion or retype can replace it.
    pub segment_span: (usize, usize),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LabelForm {
    Pipe,
    Colon,
    None,
}

/// A typed flowchart line.
#[derive(Clone, Debug)]
pub enum FlowLine {
    Node(NodeOcc),
    Edge(Vec<NodeOcc>, Vec<EdgeOcc>),
    SubgraphStart(SubgraphOcc),
    SubgraphEnd,
    Direction(String),
    /// `classDef Name props`: the class name.
    ClassDef(String),
    /// `class A,B Name`: the assigned class names (text after the ids).
    ClassLine,
    StyleLine,
    LinkStyle,
    Click,
    Opaque,
}

#[derive(Clone, Debug)]
pub struct SubgraphOcc {
    pub id: String,
    pub label: Option<String>,
    /// Span of the whole `subgraph …` text after the keyword, for edits.
    pub span: (usize, usize),
    pub id_span: (usize, usize),
    pub label_span: Option<(usize, usize)>,
    pub has_brackets: bool,
}

/// Parses every line of a flowchart body.
pub fn parse_items(lines: &[Line], _body: &str) -> Vec<Item> {
    let mut in_frontmatter = false;
    let mut seen_header = false;
    let mut items = Vec::with_capacity(lines.len());
    for line in lines {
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
            // The header line (flowchart …, maybe with a direction).
            seen_header = true;
            items.push(Item::Header);
            continue;
        }
        items.push(match parse_flow_line(&line.text) {
            FlowLine::Node(_) => Item::FlowNode(0),
            FlowLine::Edge(..) => Item::FlowEdge(0),
            FlowLine::SubgraphStart(_) => Item::SubgraphStart(0),
            FlowLine::SubgraphEnd => Item::SubgraphEnd,
            FlowLine::Direction(_) => Item::Direction(0),
            FlowLine::ClassDef(_) => Item::ClassDef(0),
            FlowLine::ClassLine => Item::ClassLine,
            FlowLine::StyleLine => Item::StyleLine,
            FlowLine::LinkStyle => Item::LinkStyle,
            FlowLine::Click => Item::Click,
            FlowLine::Opaque => Item::Opaque,
        });
        let _ = &items;
    }
    // Second pass: fill line indices (kept simple and explicit).
    for (index, item) in items.iter_mut().enumerate() {
        match item {
            Item::FlowNode(at)
            | Item::FlowEdge(at)
            | Item::SubgraphStart(at)
            | Item::Direction(at)
            | Item::ClassDef(at) => *at = index,
            _ => {}
        }
    }
    items
}

/// Parses one flowchart line (already known not to be blank/comment/header).
pub fn parse_flow_line(text: &str) -> FlowLine {
    let indent = text.len() - text.trim_start().len();
    let rest = &text[indent..];
    let rest_trimmed_end = rest.trim_end();
    // Keyword lines first.
    if let Some(after) = keyword(rest, "subgraph") {
        if let Some(occ) = parse_subgraph_start(text, indent + "subgraph".len(), after) {
            return FlowLine::SubgraphStart(occ);
        }
        return FlowLine::Opaque;
    }
    if rest_trimmed_end == "end" {
        return FlowLine::SubgraphEnd;
    }
    if let Some(after) = keyword(rest, "direction") {
        let word = after.trim().trim_end_matches(';').trim();
        if is_direction(word) {
            return FlowLine::Direction(word.to_owned());
        }
        return FlowLine::Opaque;
    }
    for name in ["classDef", "class", "style", "linkStyle", "click"] {
        if let Some(after) = keyword(rest, name) {
            let head = after.trim_start();
            if head.is_empty() {
                return FlowLine::Opaque;
            }
            return match name {
                "classDef" => {
                    let class = head.split_whitespace().next().unwrap_or("").to_owned();
                    if class.is_empty() {
                        FlowLine::Opaque
                    } else {
                        FlowLine::ClassDef(class)
                    }
                }
                "class" => FlowLine::ClassLine,
                "style" => FlowLine::StyleLine,
                "linkStyle" => FlowLine::LinkStyle,
                _ => FlowLine::Click,
            };
        }
    }
    // An edge line has at least one arrow token; a node line has none.
    match parse_edge_line(text) {
        Some((nodes, edges)) if !edges.is_empty() => FlowLine::Edge(nodes, edges),
        _ => match parse_node_at(text, indent) {
            Some((node, end)) if text[end..].trim().is_empty() || text[end..].trim() == ";" => {
                FlowLine::Node(node)
            }
            _ => FlowLine::Opaque,
        },
    }
}

/// The text after `word` when `rest` starts with that keyword on a word
/// boundary (so `classy` is not `class`).
pub fn keyword<'a>(rest: &'a str, word: &str) -> Option<&'a str> {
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

pub fn is_direction(word: &str) -> bool {
    matches!(word, "TB" | "TD" | "BT" | "RL" | "LR")
}

/// The direction on a `flowchart TD` header line, if it reads cleanly.
pub fn header_direction(text: &str) -> Option<String> {
    let trimmed = text.trim().trim_end_matches(';').trim();
    let mut words = trimmed.split_whitespace();
    let head = words.next()?;
    if head != "flowchart"
        && head != "graph"
        && !head.starts_with("flowchart/")
        && !head.starts_with("graph/")
    {
        return None;
    }
    let direction = words.next()?;
    if is_direction(direction) {
        Some(direction.to_owned())
    } else {
        None
    }
}

fn parse_subgraph_start(text: &str, at: usize, _after: &str) -> Option<SubgraphOcc> {
    let rest = &text[at..];
    let trimmed_start = rest.len() - rest.trim_start().len();
    let start = at + trimmed_start;
    let body = &text[start..];
    if body.trim().is_empty() {
        return None;
    }
    // `SG["Label"]` / `SG[Label]` / bare `SG` / quoted id form.
    let (node, _end) = parse_node_at(text, start)?;
    Some(SubgraphOcc {
        id: node.id.clone(),
        label: node.label.clone(),
        span: (start, node.span.1),
        id_span: node.id_span,
        label_span: node.label_span,
        has_brackets: node.form != NodeForm::Bare,
    })
}

/// Parses a node starting at byte `at` (leading space already skipped).
/// Returns the occurrence and the byte just past it.
pub fn parse_node_at(text: &str, at: usize) -> Option<(NodeOcc, usize)> {
    let bytes = text.as_bytes();
    let mut i = at;
    let (id, id_span, id_quoted);
    if i < bytes.len() && bytes[i] == b'"' {
        let close = find_quote_close(text, i)?;
        id_quoted = true;
        id_span = (i + 1, close);
        id = text[i + 1..close].to_owned();
        i = close + 1;
    } else {
        let start = i;
        while i < bytes.len() {
            let ch = text[i..].chars().next()?;
            if ch.is_alphanumeric() || ch == '_' || ch == '-' {
                i += ch.len_utf8();
            } else {
                break;
            }
        }
        if i == start {
            return None;
        }
        id_quoted = false;
        id_span = (start, i);
        id = text[start..i].to_owned();
    }
    // `@{ shape: ..., label: "..." }`
    let save = i;
    let mut j = i;
    while j < bytes.len() && (bytes[j] == b' ' || bytes[j] == b'\t') {
        j += 1;
    }
    if text[j..].starts_with("@{") {
        if let Some((node, end)) = parse_at_form(text, at, id, id_span, id_quoted, j) {
            return Some((node, end));
        }
        return None;
    }
    i = save;
    // Bracket forms, longest first.
    let forms: &[(&str, &str, NodeForm)] = &[
        ("(((", ")))", NodeForm::DoubleCircle),
        ("[[", "]]", NodeForm::Subroutine),
        ("[(", ")]", NodeForm::Cylindrical),
        ("[/", "/]", NodeForm::Parallelogram),
        ("[\\", "\\]", NodeForm::ParallelogramAlt),
        ("{{", "}}", NodeForm::Hexagon),
        ("((", "))", NodeForm::Circle),
        ("([", "])", NodeForm::Stadium),
        ("[", "]", NodeForm::Rect),
        ("(", ")", NodeForm::Round),
        ("{", "}", NodeForm::Rhombus),
        (">", "]", NodeForm::Flag),
    ];
    // Trapezoids share prefixes with parallelograms: [/…\] and [\…/].
    for (open, close, form) in forms {
        if let Some(rest) = text[i..].strip_prefix(open) {
            // Trapezoid closings cross-match the parallelogram opens.
            let close_variants: &[&str] = match form {
                NodeForm::Parallelogram => &["/]", "\\]"],
                NodeForm::ParallelogramAlt => &["\\]", "/]"],
                _ => &[close],
            };
            for close in close_variants {
                if let Some(pos) = find_close(rest, close, open) {
                    let label_start = i + open.len();
                    let label_end = label_start + pos;
                    let raw = &text[label_start..label_end];
                    let (label, label_span) = read_label(raw, label_start);
                    let actual_form = match (*open, *close) {
                        ("[/", "\\]") => NodeForm::Trapezoid,
                        ("[\\", "/]") => NodeForm::TrapezoidAlt,
                        _ => *form,
                    };
                    return Some((
                        NodeOcc {
                            id,
                            label: Some(label),
                            shape: actual_form.shape(),
                            form: actual_form,
                            span: (at, label_end + close.len()),
                            label_span: Some(label_span),
                            id_span,
                            id_quoted,
                        },
                        label_end + close.len(),
                    ));
                }
            }
            // A bracket opened but never closed: not a node we can hold.
            if matches!(form, NodeForm::Rect | NodeForm::Round | NodeForm::Rhombus) {
                return None;
            }
        }
    }
    Some((
        NodeOcc {
            id,
            label: None,
            shape: "rect",
            form: NodeForm::Bare,
            span: (at, i),
            label_span: None,
            id_span,
            id_quoted,
        },
        i,
    ))
}

/// The label text and its span: quotes are stripped when the whole raw
/// label is one quoted string.
fn read_label(raw: &str, base: usize) -> (String, (usize, usize)) {
    let trimmed_start = raw.len() - raw.trim_start().len();
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        let inner_start = base + trimmed_start + 1;
        let inner = &trimmed[1..trimmed.len() - 1];
        (inner.to_owned(), (inner_start, inner_start + inner.len()))
    } else {
        (
            trimmed.to_owned(),
            (base + trimmed_start, base + trimmed_start + trimmed.len()),
        )
    }
}

/// Finds `close` in `haystack` at bracket depth zero relative to the
/// opening token, skipping quoted stretches.
fn find_close(haystack: &str, close: &str, open: &str) -> Option<usize> {
    let bytes = haystack.as_bytes();
    let mut i = 0usize;
    let mut depth = 0i32;
    while i < bytes.len() {
        if bytes[i] == b'"' {
            i = find_quote_close(haystack, i)? + 1;
            continue;
        }
        if haystack[i..].starts_with(open) && open.len() > close.len() {
            depth += 1;
            i += open.len();
            continue;
        }
        if haystack[i..].starts_with(close) {
            if depth == 0 {
                return Some(i);
            }
            depth -= 1;
            i += close.len();
            continue;
        }
        i += haystack[i..].chars().next().unwrap().len_utf8();
    }
    None
}

/// The index just past the quote that opens at `open_at` (the closing
/// quote's byte index). `#quot;` inside does not close.
pub fn find_quote_close(text: &str, open_at: usize) -> Option<usize> {
    let mut i = open_at + 1;
    let bytes = text.as_bytes();
    while i < bytes.len() {
        match bytes[i] {
            b'"' => return Some(i),
            b'#' => {
                // Entity: #123; #x1F; #name; — skip to the semicolon.
                if let Some(semi) = text[i..].find(';') {
                    let entity = &text[i + 1..i + semi];
                    if !entity.is_empty()
                        && entity.len() <= 10
                        && entity.chars().all(|c| c.is_ascii_alphanumeric())
                    {
                        i += semi + 1;
                        continue;
                    }
                }
                i += 1;
            }
            _ => i += text[i..].chars().next().unwrap().len_utf8(),
        }
    }
    None
}

fn parse_at_form(
    text: &str,
    at: usize,
    id: String,
    id_span: (usize, usize),
    id_quoted: bool,
    brace_at: usize,
) -> Option<(NodeOcc, usize)> {
    let close = text[brace_at..].find('}')? + brace_at;
    let inside = &text[brace_at + 2..close];
    let mut shape_word = "rect".to_owned();
    let mut label: Option<String> = None;
    let mut label_span: Option<(usize, usize)> = None;
    for part in split_at_parts(inside) {
        let (key, value) = part.split_once(':')?;
        let (value_span, value_text) = read_label_in_at(text, brace_at + 2, inside, part, value);
        match key.trim() {
            "shape" => shape_word = value_text,
            "label" => {
                label = Some(value_text);
                label_span = Some(value_span);
            }
            _ => {}
        }
    }
    let shape = NodeForm::from_at_word(&shape_word)?;
    Some((
        NodeOcc {
            id,
            label,
            shape,
            form: NodeForm::At,
            span: (at, close + 1),
            label_span,
            id_span,
            id_quoted,
        },
        close + 1,
    ))
}

fn split_at_parts(inside: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut start = 0usize;
    let mut quoted = false;
    for (index, ch) in inside.char_indices() {
        match ch {
            '"' => quoted = !quoted,
            ',' if !quoted => {
                parts.push(&inside[start..index]);
                start = index + 1;
            }
            _ => {}
        }
    }
    parts.push(&inside[start..]);
    parts
}

fn read_label_in_at(
    _text: &str,
    base: usize,
    inside: &str,
    part: &str,
    value: &str,
) -> ((usize, usize), String) {
    let part_at = inside.find(part).unwrap_or(0);
    let value_at = part.find(value).unwrap_or(0);
    let value_start = base + part_at + value_at;
    let trimmed_start = value.len() - value.trim_start().len();
    let trimmed = value.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        let start = value_start + trimmed_start + 1;
        (
            (start, start + trimmed.len() - 2),
            trimmed[1..trimmed.len() - 1].to_owned(),
        )
    } else {
        (
            (
                value_start + trimmed_start,
                value_start + trimmed_start + trimmed.len(),
            ),
            trimmed.to_owned(),
        )
    }
}

/// Arrow tokens, longest first so `===>` wins over `==>`.
const ARROWS: &[&str] = &[
    "---", "-->", "===>", "===", "==>", "-.->", "-.-", "--x", "--o", "x--x", "o--o", "<-->", "<--",
    "--", "~~~", "->", "=>", "-x", "-o", "x-", "o-", "<->",
];

struct ArrowHit {
    start: usize,
    end: usize,
    token: String,
}

fn match_arrow_at(text: &str, at: usize) -> Option<ArrowHit> {
    let rest = &text[at..];
    for token in ARROWS {
        if let Some(stripped) = rest.strip_prefix(token) {
            // `A --> B` and `A-->B` both read; a letter right after would
            // make it part of an id (`---x` is not an arrow).
            let next = stripped.chars().next();
            if let Some(ch) = next {
                if ch == '>' || ch == '=' {
                    continue;
                }
            }
            return Some(ArrowHit {
                start: at,
                end: at + token.len(),
                token: (*token).to_owned(),
            });
        }
    }
    // Dotted with a label: `-. text .-`
    if rest.starts_with("-.") {
        if let Some(end) = rest[2..].find(".-") {
            let token = rest[..end + 4].to_owned();
            return Some(ArrowHit {
                start: at,
                end: at + token.len(),
                token,
            });
        }
    }
    None
}

/// Parses a full edge line: `A --> B --> C` with optional labels.
/// Returns `None` when anything on the line does not parse.
pub fn parse_edge_line(text: &str) -> Option<(Vec<NodeOcc>, Vec<EdgeOcc>)> {
    let mut nodes: Vec<NodeOcc> = Vec::new();
    let mut edges: Vec<EdgeOcc> = Vec::new();
    let mut i = skip_ws(text, 0);
    let (node, end) = parse_node_at(text, i)?;
    nodes.push(node);
    i = end;
    loop {
        i = skip_ws(text, i);
        if i >= text.len() || text[i..].trim() == ";" {
            break;
        }
        let mut hit = match_arrow_at(text, i)?;
        let arrow_start = hit.start;
        let mut hit_token = hit.token.clone();
        let mut hit_end = hit.end;
        let mut cursor = hit.end;
        let (label, label_span, label_form) = read_edge_label(text, cursor);
        if label_span.is_some() {
            cursor = label_span.unwrap().1;
            // A pipe label closes with `|`; step past it.
            if label_form == LabelForm::Pipe && text[cursor..].starts_with('|') {
                cursor += 1;
            }
            // A loose (colon) label is followed by its own arrow token:
            // skip that arrow, it is not a second edge.
            if label_form == LabelForm::Colon {
                let at = skip_ws(text, cursor);
                if let Some(second) = match_arrow_at(text, at) {
                    // The second token is the arrow; the first `--` plus
                    // the label text is the loose spelling. Report the
                    // second token so retype/relabel stay consistent.
                    hit_token = second.token.clone();
                    hit_end = second.end;
                    hit.start = second.start;
                    cursor = second.end;
                }
            }
        }
        cursor = skip_ws(text, cursor);
        let (to_node, to_end) = parse_node_at(text, cursor)?;
        let segment_start = nodes.last().unwrap().span.0;
        nodes.push(to_node);
        edges.push(EdgeOcc {
            from: nodes.len() - 2,
            to: nodes.len() - 1,
            arrow: hit_token.clone(),
            arrow_span: (hit.start, hit_end),
            label,
            label_span,
            label_form,
            segment_span: (segment_start, to_end),
        });
        i = to_end;
    }
    if edges.is_empty() {
        return None;
    }
    Some((nodes, edges))
}

fn read_edge_label(text: &str, at: usize) -> (Option<String>, Option<(usize, usize)>, LabelForm) {
    let mut i = skip_ws(text, at);
    if text[i..].starts_with('|') {
        // `|label|` — the closing pipe at depth zero (no nesting needed).
        let close = text[i + 1..].find('|').map(|at| at + i + 1);
        if let Some(close) = close {
            let raw = &text[i + 1..close];
            let (label, span) = read_label(raw, i + 1);
            return (Some(label), Some(span), LabelForm::Pipe);
        }
        return (None, None, LabelForm::None);
    }
    // `-->|label|` has the pipe right after the arrow; handled above
    // because `at` is the arrow end already.
    // Loose bare label: `-- some text -->`: words (with at least one
    // space) up to an arrow that is followed by a node.
    {
        let mut scan = i;
        let mut arrow_at: Option<usize> = None;
        while scan < text.len() {
            if scan > i {
                if let Some(hit) = match_arrow_at(text, scan) {
                    let after = skip_ws(text, hit.end);
                    if parse_node_at(text, after).is_some() {
                        arrow_at = Some(scan);
                        break;
                    }
                }
            }
            scan += text[scan..].chars().next().unwrap().len_utf8();
        }
        if let Some(scan) = arrow_at {
            let raw = &text[i..scan];
            let trimmed = raw.trim();
            let single_node =
                parse_node_at(text, i).is_some_and(|(_, end)| skip_ws(text, end) >= scan);
            if trimmed.contains(char::is_whitespace) && !single_node {
                let start = i + (raw.len() - raw.trim_start().len());
                let end = start + trimmed.len();
                return (
                    Some(trimmed.to_owned()),
                    Some((start, end)),
                    LabelForm::Colon,
                );
            }
        }
    }
    if text[i..].starts_with(':') {
        // `: label` (loose text) up to the next node/arrow: read to the
        // end of the segment by scanning for the last `-->`-family token.
        let label_start = i + 1;
        let rest = &text[label_start..];
        // Label runs until whitespace followed by an id and then an arrow,
        // or to the end of the line. For `-- label -->` the label is the
        // text before the arrow token.
        let mut label_end = text.len();
        let mut scan = 0usize;
        while scan < rest.len() {
            if let Some(hit) = match_arrow_at(text, label_start + scan) {
                let after = skip_ws(text, hit.end);
                if parse_node_at(text, after).is_some() {
                    label_end = label_start + scan;
                    break;
                }
            }
            scan += rest[scan..].chars().next().unwrap().len_utf8();
        }
        let raw = &text[label_start..label_end];
        let trimmed_start = raw.len() - raw.trim_start().len();
        let trimmed_end = raw.len() - raw.trim_end().len();
        let span = (
            label_start + trimmed_start,
            label_start + raw.len() - trimmed_end,
        );
        let label = text[span.0..span.1].trim().to_owned();
        let _ = i;
        return (Some(label), Some(span), LabelForm::Colon);
    }
    let _ = &mut i;
    (None, None, LabelForm::None)
}

pub fn skip_ws(text: &str, mut at: usize) -> usize {
    while at < text.len() && matches!(text.as_bytes()[at], b' ' | b'\t') {
        at += 1;
    }
    at
}

/// Writes a node with `form` brackets (or `@{}` for the At form).
pub fn render_node(id: &str, label: &str, form: NodeForm, shape: &str) -> String {
    let id_text = write_id(id);
    if form == NodeForm::At {
        let word = NodeForm::at_word(shape).unwrap_or("rect");
        let label_text = write_label(label, '"');
        return format!("{id_text}@{{ shape: {word}, label: {label_text} }}");
    }
    let (open, close) = form.brackets();
    // A label that cannot live in these brackets (it contains the closer
    // or a quote) is quoted; when no quoting helps, rect brackets with a
    // quoted label still hold it for Mermaid.
    let _ = close;
    format!("{id_text}{open}{}{close}", write_label(label, '"'))
}

/// An id as written: quoted when it holds characters a bare id cannot.
pub fn write_id(id: &str) -> String {
    if !id.is_empty()
        && id
            .chars()
            .all(|ch| ch.is_alphanumeric() || ch == '_' || ch == '-')
    {
        id.to_owned()
    } else {
        format!("\"{}\"", id.replace('"', "&quot;"))
    }
}

/// A label inside brackets: quoted when it holds a bracket, quote,
/// semicolon or leading/trailing space; `#quot;` for an inner quote.
pub fn write_label(label: &str, _quote: char) -> String {
    let needs = label.contains(['[', ']', '{', '}', '(', ')', ';', '"'])
        || label.starts_with(' ')
        || label.ends_with(' ');
    if needs {
        format!("\"{}\"", label.replace('"', "#quot;"))
    } else {
        label.to_owned()
    }
}

/// The canonical shape name for a `shape` operation value.
pub fn canonical_shape(shape: &str) -> Option<&'static str> {
    match shape {
        "odd" => Some("rect"),
        _ => NodeForm::from_shape(shape).map(|form| form.shape()),
    }
}
