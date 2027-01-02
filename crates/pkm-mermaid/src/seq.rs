//! Sequence line parsing.

use crate::flow::{find_quote_close, skip_ws};
use crate::model::{Item, Line};

/// A participant occurrence.
#[derive(Clone, Debug)]
pub struct ParticipantOcc {
    pub id: String,
    pub alias: Option<String>,
    pub kind: &'static str, // "participant" | "actor"
    /// Span of the alias text (empty range when there is none).
    pub alias_span: Option<(usize, usize)>,
    pub id_span: (usize, usize),
    pub id_quoted: bool,
    /// Whether the line used the `as` form at all.
    pub has_as: bool,
    /// Source line index, set by the working-document queries.
    pub line: Option<usize>,
}

/// A message occurrence.
#[derive(Clone, Debug)]
pub struct MessageOcc {
    pub from: String,
    pub to: String,
    pub arrow: String,
    pub arrow_span: (usize, usize),
    pub text: String,
    pub text_span: Option<(usize, usize)>,
    /// Span of the colon separator, when present.
    pub colon_span: Option<usize>,
    pub from_span: (usize, usize),
    pub to_span: (usize, usize),
    pub activate: bool,
    pub deactivate: bool,
}

/// A note occurrence.
#[derive(Clone, Debug)]
pub struct NoteOcc {
    pub position: String, // "right" | "left" | "over"
    pub participants: Vec<String>,
    pub text: String,
    pub text_span: Option<(usize, usize)>,
}

/// A block open (`loop …`, `alt …`, `par …`, …).
#[derive(Clone, Debug)]
pub struct BlockOcc {
    pub kind: String,
    pub label: String,
    pub label_span: Option<(usize, usize)>,
}

#[derive(Clone, Debug)]
pub enum SeqLine {
    Participant(ParticipantOcc),
    Message(MessageOcc),
    Note(NoteOcc),
    Activate(String),
    Deactivate(String),
    BlockOpen(BlockOcc),
    BlockElse(String),
    BlockEnd,
    BoxStart(String),
    BoxEnd,
    Autonumber,
    Create(ParticipantOcc),
    Destroy(String),
    Opaque,
}

const BLOCK_KINDS: &[&str] = &["loop", "alt", "opt", "par", "critical", "break", "rect"];

/// Parses every line of a sequence body.
pub fn parse_items(lines: &[Line], _body: &str) -> Vec<Item> {
    let mut items = Vec::with_capacity(lines.len());
    let mut seen_header = false;
    for (index, line) in lines.iter().enumerate() {
        let trimmed = line.text.trim();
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
        items.push(match parse_seq_line(&line.text) {
            SeqLine::Participant(_) => Item::Participant(index),
            SeqLine::Message(_) => Item::Message(index),
            SeqLine::Note(_) => Item::Note(index),
            SeqLine::Activate(_) => Item::Activate(index),
            SeqLine::Deactivate(_) => Item::Deactivate(index),
            SeqLine::BlockOpen(_) => Item::BlockOpen(index),
            SeqLine::BlockElse(_) => Item::BlockElse(index),
            SeqLine::BlockEnd => Item::BlockEnd,
            SeqLine::BoxStart(_) => Item::BoxStart(index),
            SeqLine::BoxEnd => Item::BoxEnd,
            SeqLine::Autonumber => Item::Autonumber,
            SeqLine::Create(_) => Item::Create(index),
            SeqLine::Destroy(_) => Item::Destroy(index),
            SeqLine::Opaque => Item::Opaque,
        });
    }
    items
}

/// Parses one sequence line.
pub fn parse_seq_line(text: &str) -> SeqLine {
    let indent = text.len() - text.trim_start().len();
    let rest = &text[indent..];
    let trimmed = rest.trim_end();
    if trimmed == "end" {
        return SeqLine::BlockEnd;
    }
    if trimmed.starts_with("autonumber") {
        return SeqLine::Autonumber;
    }
    if let Some(after) = keyword_of(rest, "participant") {
        return parse_participant_line(text, indent + "participant".len(), after, "participant")
            .map_or(SeqLine::Opaque, SeqLine::Participant);
    }
    if let Some(after) = keyword_of(rest, "actor") {
        return parse_participant_line(text, indent + "actor".len(), after, "actor")
            .map_or(SeqLine::Opaque, SeqLine::Participant);
    }
    if let Some(after) = keyword_of(rest, "create") {
        // `create participant A`, `create actor A`
        let after = after.trim_start();
        for kind in ["participant", "actor"] {
            if let Some(inner) = keyword_of(after, kind) {
                let at = text.len() - after.len() + kind.len();
                return parse_participant_line(text, at, inner, kind)
                    .map_or(SeqLine::Opaque, SeqLine::Create);
            }
        }
        return SeqLine::Opaque;
    }
    if let Some(after) = keyword_of(rest, "destroy") {
        let id = after.trim().trim_end_matches(';').trim();
        if !id.is_empty() && !id.contains(char::is_whitespace) {
            return SeqLine::Destroy(unquote(id).to_owned());
        }
        return SeqLine::Opaque;
    }
    if let Some(after) = keyword_of(rest, "activate") {
        let id = after.trim().trim_end_matches(';').trim();
        if !id.is_empty() && !id.contains(char::is_whitespace) {
            return SeqLine::Activate(unquote(id).to_owned());
        }
        return SeqLine::Opaque;
    }
    if let Some(after) = keyword_of(rest, "deactivate") {
        let id = after.trim().trim_end_matches(';').trim();
        if !id.is_empty() && !id.contains(char::is_whitespace) {
            return SeqLine::Deactivate(unquote(id).to_owned());
        }
        return SeqLine::Opaque;
    }
    if let Some(after) = keyword_of(rest, "box") {
        return SeqLine::BoxStart(after.trim().to_owned());
    }
    if let Some(after) = keyword_of(rest, "Note") {
        return parse_note_line(text, indent + "Note".len(), after).unwrap_or(SeqLine::Opaque);
    }
    for kind in BLOCK_KINDS {
        if let Some(after) = keyword_of(rest, kind) {
            let label = after.trim().trim_end_matches(';').trim();
            let label_span = if label.is_empty() {
                None
            } else {
                let start = text.find(label).unwrap_or(text.len());
                Some((start, start + label.len()))
            };
            return SeqLine::BlockOpen(BlockOcc {
                kind: (*kind).to_owned(),
                label: label.to_owned(),
                label_span,
            });
        }
    }
    if let Some(after) = keyword_of(rest, "else") {
        return SeqLine::BlockElse(after.trim().to_owned());
    }
    if let Some(after) = keyword_of(rest, "and") {
        return SeqLine::BlockElse(format!("and{}", after));
    }
    if let Some(after) = keyword_of(rest, "option") {
        return SeqLine::BlockElse(format!("option{}", after));
    }
    match parse_message_line(text) {
        Some(message) => SeqLine::Message(message),
        None => SeqLine::Opaque,
    }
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

fn unquote(id: &str) -> &str {
    if id.len() >= 2 && id.starts_with('"') && id.ends_with('"') {
        &id[1..id.len() - 1]
    } else {
        id
    }
}

/// An id at `at`: quoted (span excludes quotes) or a run of non-space,
/// non-arrow characters.
pub fn read_id(text: &str, at: usize) -> Option<(String, (usize, usize), bool, usize)> {
    let at = skip_ws(text, at);
    if at >= text.len() {
        return None;
    }
    if text[at..].starts_with('"') {
        let close = find_quote_close(text, at)?;
        return Some((
            text[at + 1..close].to_owned(),
            (at + 1, close),
            true,
            close + 1,
        ));
    }
    let mut end = at;
    for ch in text[at..].chars() {
        if ch.is_whitespace() || ch == ':' || ch == ';' {
            break;
        }
        if ch == '-' || ch == '+' {
            // Arrows and activation signs end the id here.
            if end > at {
                break;
            }
        }
        end += ch.len_utf8();
    }
    if end == at {
        return None;
    }
    Some((text[at..end].to_owned(), (at, end), false, end))
}

fn parse_participant_line(
    text: &str,
    at: usize,
    _after: &str,
    kind: &'static str,
) -> Option<ParticipantOcc> {
    let (id, id_span, id_quoted, end) = read_id(text, at)?;
    let rest = &text[end..];
    let rest_trimmed_start = skip_ws(text, end);
    if text[rest_trimmed_start..].starts_with("as")
        && text[rest_trimmed_start + 2..]
            .chars()
            .next()
            .is_some_and(|ch| ch == ' ' || ch == '\t')
    {
        let alias_at = skip_ws(text, rest_trimmed_start + 2);
        let alias = text[alias_at..].trim_end_matches(';').trim_end();
        if alias.is_empty() {
            return None;
        }
        return Some(ParticipantOcc {
            id,
            alias: Some(alias.to_owned()),
            kind,
            alias_span: Some((alias_at, alias_at + alias.len())),
            id_span,
            id_quoted,
            has_as: true,
            line: None,
        });
    }
    let _ = rest;
    Some(ParticipantOcc {
        id,
        alias: None,
        kind,
        alias_span: None,
        id_span,
        id_quoted,
        has_as: false,
        line: None,
    })
}

const SEQ_ARROWS: &[&str] = &[
    "-->>", "--+)", "--+", "--)", "--x", "-->", "->>", "->", "-+)", "-+", "-)", "-x",
];

fn parse_note_line(text: &str, at: usize, after: &str) -> Option<SeqLine> {
    let after_trimmed = after.trim_start();
    let (position, word_len) = if after_trimmed.starts_with("right") {
        ("right", 5usize)
    } else if after_trimmed.starts_with("left") {
        ("left", 4usize)
    } else if after_trimmed.starts_with("over") {
        ("over", 4usize)
    } else {
        return None;
    };
    // `of` follows right/left; `over` names participants directly.
    let mut cursor = at + (after.len() - after_trimmed.len()) + word_len;
    if position != "over" {
        cursor = skip_ws(text, cursor);
        if !text[cursor..].starts_with("of") {
            return None;
        }
        cursor += 2;
    }
    let (first, first_span, _, mut cursor) = read_id(text, cursor)?;
    let mut participants: Vec<String> = Vec::new();
    let mut last_span = first_span;
    if position == "over" && first.contains(',') {
        for part in first.split(',') {
            if !part.is_empty() {
                participants.push(part.to_owned());
            }
        }
    } else {
        participants.push(first);
        if position == "over" {
            cursor = skip_ws(text, cursor);
            if text[cursor..].starts_with(',') {
                let (second, second_span, _, end) = read_id(text, cursor + 1)?;
                participants.push(second);
                last_span = second_span;
                cursor = end;
            }
        }
    }
    let _ = last_span;
    cursor = skip_ws(text, cursor);
    if !text[cursor..].starts_with(':') {
        return None;
    }
    let text_at = cursor + 1;
    let raw = &text[text_at..];
    let trimmed_start = raw.len() - raw.trim_start().len();
    let trimmed = raw.trim_end();
    let take = trimmed.len().saturating_sub(trimmed_start);
    let span = (text_at + trimmed_start, text_at + trimmed_start + take);
    Some(SeqLine::Note(NoteOcc {
        position: position.to_owned(),
        participants,
        text: text[span.0..span.1].to_owned(),
        text_span: Some(span),
    }))
}
fn parse_message_line(text: &str) -> Option<MessageOcc> {
    let (from, from_span, _, mut cursor) = read_id(text, 0)?;
    // Optional activation markers on the sender side are the `+`/`-`
    // before the arrow, handled by the arrow table below.
    let mut activate = false;
    let mut deactivate = false;
    let arrow_start = cursor;
    let mut arrow = String::new();
    let mut arrow_end = cursor;
    for token in SEQ_ARROWS {
        if text[cursor..].starts_with(token) {
            arrow = (*token).to_owned();
            arrow_end = cursor + token.len();
            break;
        }
    }
    if arrow.is_empty() {
        // Forms like `A+->>B` / `A-->>-B`: sign before the arrow or
        // right after it.
        let sign_at = cursor;
        if text[sign_at..].starts_with('+') || text[sign_at..].starts_with('-') {
            let sign = text[sign_at..].chars().next().unwrap();
            for token in SEQ_ARROWS {
                if text[sign_at + 1..].starts_with(token) {
                    arrow = (*token).to_owned();
                    arrow_end = sign_at + 1 + token.len();
                    if sign == '+' {
                        activate = true;
                    } else {
                        deactivate = true;
                    }
                    break;
                }
            }
        }
    }
    let _ = arrow_start;
    if arrow.is_empty() {
        return None;
    }
    cursor = arrow_end;
    // A `+`/`-` right after the arrow (`A->>+B`).
    if text[cursor..].starts_with('+') {
        activate = true;
        cursor += 1;
    } else if text[cursor..].starts_with('-') {
        deactivate = true;
        cursor += 1;
    }
    let (to, to_span, _, end) = read_id(text, cursor)?;
    let at = skip_ws(text, end);
    let (msg_text, text_span, colon_span) = if text[at..].starts_with(':') {
        let raw = &text[at + 1..];
        let trimmed_start = raw.len() - raw.trim_start().len();
        let trimmed = raw.trim_end();
        let take = trimmed.len().saturating_sub(trimmed_start);
        let span = (at + 1 + trimmed_start, at + 1 + trimmed_start + take);
        (text[span.0..span.1].to_owned(), Some(span), Some(at))
    } else if at >= text.len() {
        (String::new(), None, None)
    } else {
        return None;
    };
    Some(MessageOcc {
        from,
        to,
        arrow,
        arrow_span: (arrow_start, arrow_end),
        text: msg_text,
        text_span,
        colon_span,
        from_span,
        to_span,
        activate,
        deactivate,
    })
}

/// Writes an id: quoted when it holds spaces or special characters.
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
