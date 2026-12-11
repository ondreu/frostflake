//! The document model: one item per source line, each with its exact
//! text including its line ending.

use std::ops::Range;

/// One byte patch against the fence body, the shape the rest of the
/// core uses (`start_byte`, `end_byte`, `replacement`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Patch {
    pub start_byte: usize,
    pub end_byte: usize,
    pub replacement: String,
}

/// Which diagram a fence body holds. `Other` covers every kind this
/// slice does not type (ER, gantt, …): its lines stay opaque and
/// round-trip unchanged.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DiagramKind {
    Flowchart,
    Sequence,
    State,
    Class,
    Other,
    Unknown,
}

impl DiagramKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Flowchart => "flowchart",
            Self::Sequence => "sequence",
            Self::State => "state",
            Self::Class => "class",
            Self::Other => "other",
            Self::Unknown => "unknown",
        }
    }
}

/// One source line: its byte range in the body (line ending included),
/// its text without the line ending, and which line ending it uses.
#[derive(Clone, Debug)]
pub struct Line {
    pub range: Range<usize>,
    pub text: String,
    pub ending: &'static str,
}

/// A parsed item: the line index it came from plus its typed payload.
#[derive(Clone, Debug)]
pub enum Item {
    Opaque,
    Comment,
    Blank,
    Frontmatter,
    Header,
    // Flowchart
    FlowNode(usize),
    FlowEdge(usize),
    SubgraphStart(usize),
    SubgraphEnd,
    Direction(usize),
    ClassDef(usize),
    ClassLine,
    StyleLine,
    LinkStyle,
    Click,
    // Sequence
    Participant(usize),
    Message(usize),
    Note(usize),
    Activate(usize),
    Deactivate(usize),
    BlockOpen(usize),
    BlockElse(usize),
    BlockEnd,
    BoxStart(usize),
    BoxEnd,
    Autonumber,
    Create(usize),
    Destroy(usize),
    // State
    StateDecl(usize),
    StateDesc(usize),
    Transition(usize),
    CompositeStart(usize),
    CompositeEnd,
    StateNote(usize),
    NoteBody,
    NoteEnd,
    Concurrency,
    // Class
    ClassDecl(usize),
    Member(usize),
    Annotation(usize),
    Relationship(usize),
    NamespaceStart(usize),
    NamespaceEnd,
    ClassNote(usize),
}

/// The diagram: the original body and its lines.
#[derive(Clone, Debug)]
pub struct Diagram {
    pub body: String,
    pub lines: Vec<Line>,
    pub kind: DiagramKind,
    pub items: Vec<Item>,
}

/// Splits `body` into lines keeping each line's ending (`\n`, `\r\n`,
/// or none for a final unterminated line; a lone `\r` stays in the text).
pub fn split_lines(body: &str) -> Vec<Line> {
    let mut lines = Vec::new();
    let mut start = 0usize;
    let bytes = body.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\n' {
            let ending = if i > start && bytes[i - 1] == b'\r' {
                "\r\n"
            } else {
                "\n"
            };
            let text_end = i + 1 - ending.len();
            lines.push(Line {
                range: start..i + 1,
                text: body[start..text_end].to_owned(),
                ending,
            });
            i += 1;
            start = i;
        } else {
            i += 1;
        }
    }
    if start < body.len() {
        lines.push(Line {
            range: start..body.len(),
            text: body[start..].to_owned(),
            ending: "",
        });
    }
    lines
}

/// The indentation (leading spaces/tabs) of a line's text.
pub fn indent_of(text: &str) -> &str {
    let mut end = 0;
    for ch in text.chars() {
        if ch == ' ' || ch == '\t' {
            end += ch.len_utf8();
        } else {
            break;
        }
    }
    &text[..end]
}

impl Diagram {
    pub fn parse(body: &str) -> Self {
        let lines = split_lines(body);
        let kind = detect_kind(&lines);
        let items = match kind {
            DiagramKind::Flowchart => crate::flow::parse_items(&lines, body),
            DiagramKind::Sequence => crate::seq::parse_items(&lines, body),
            DiagramKind::State => crate::state::parse_items(&lines, body),
            DiagramKind::Class => crate::class::parse_items(&lines, body),
            _ => lines.iter().map(|_| Item::Opaque).collect(),
        };
        Self {
            body: body.to_owned(),
            lines,
            kind,
            items,
        }
    }

    pub fn kind(&self) -> DiagramKind {
        self.kind
    }

    /// The unedited body, byte-identical to the input.
    pub fn print(&self) -> String {
        self.body.clone()
    }

    /// The body's dominant line ending (`\r\n` when the first ended line
    /// uses it, else `\n`).
    pub fn line_ending(&self) -> &'static str {
        self.lines
            .iter()
            .find(|line| !line.ending.is_empty())
            .map(|line| line.ending)
            .unwrap_or("\n")
    }

    /// Byte range of line `index`'s text without its ending, in body
    /// coordinates (for patches that rewrite a whole line).
    pub fn line_text_range(&self, index: usize) -> Range<usize> {
        let line = &self.lines[index];
        line.range.start..line.range.start + line.text.len()
    }
}

/// The diagram kind from its first meaningful line: a frontmatter block
/// may precede the header; comments and blanks are skipped.
fn detect_kind(lines: &[Line]) -> DiagramKind {
    let mut i = 0usize;
    while i < lines.len() {
        let trimmed = lines[i].text.trim();
        if trimmed == "---" {
            // Frontmatter: skip to its closing ---.
            i += 1;
            while i < lines.len() && lines[i].text.trim() != "---" {
                i += 1;
            }
            if i < lines.len() {
                i += 1;
            }
            continue;
        }
        if trimmed.is_empty() || trimmed.starts_with("%%") {
            i += 1;
            continue;
        }
        let first = trimmed.split_whitespace().next().unwrap_or("");
        let first = first.trim_end_matches(';');
        return match first {
            "flowchart" | "graph" => DiagramKind::Flowchart,
            "sequenceDiagram" => DiagramKind::Sequence,
            "stateDiagram" | "stateDiagram-v2" => DiagramKind::State,
            "classDiagram" => DiagramKind::Class,
            _ => {
                // flowchart/elk and friends carry the kind as the first word.
                if first.starts_with("flowchart/") || first.starts_with("graph/") {
                    DiagramKind::Flowchart
                } else if first.is_empty() {
                    DiagramKind::Unknown
                } else {
                    DiagramKind::Other
                }
            }
        };
    }
    DiagramKind::Unknown
}
