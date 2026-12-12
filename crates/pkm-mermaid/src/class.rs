//! Class diagram line parsing. A line is typed only when it parses
//! cleanly and completely; anything else stays opaque.
//!
//! Supported forms (see `docs/mermaid-editor.md`): `classDiagram`
//! headers; `class Name`, `class Name["Label"]`, backtick names and
//! generics (`Name~T~`); brace blocks `class Name {` … `}` with one
//! member per line and `<<annotation>>` lines; colon members
//! `Name : member`; relationships with all arrow kinds, optional
//! `"cardinality"` on either side and `: label`; two-way relations;
//! lollipops `()--` (kept as a relationship of arrow `()--` / `--()`);
//! namespaces `namespace Name {` … `}` (nested, dotted names, optional
//! `["Label"]`); and `note` / `note for Class "text"` lines. Styling
//! and interaction lines (`classDef`, `class A B`, `style`, `click`,
//! `link`, `callback`) stay opaque.

use crate::flow::skip_ws;
use crate::model::{Item, Line};

/// The relation tokens, longest first. Multi-token spellings are kept
/// verbatim so a retype only swaps this token.
pub const RELATION_ARROWS: &[&str] = &[
    "<|--|>", "<|..|>", "--|>", "..|>", "<|--", "<|..", "-->", "..>", "<--", "<..", "*--", "--*",
    "o--", "--o", "--", "..", "()--", "--()",
];

/// A member as written on one line (brace-body line or the text after
/// the colon of a colon member).
#[derive(Clone, Debug)]
pub struct MemberOcc {
    /// The member text exactly as written (trimmed).
    pub text: String,
    /// Span of the trimmed member text within the line.
    pub span: (usize, usize),
    /// Visibility prefix (`+` `-` `#` `~`), when present.
    pub visibility: Option<char>,
    /// Attribute type when the member reads `Type name…` (attribute
    /// without parentheses) — the leading word before the name.
    pub member_type: Option<String>,
    /// The member name: for a method, `name(args)`; with the return
    /// type stripped. For an attribute, the last word.
    pub name: String,
    /// `attribute` or `method`.
    pub kind: &'static str,
    /// The return type after `)`, when present.
    pub return_type: Option<String>,
    /// Trailing classifier: `*` abstract or `$` static.
    pub classifier: Option<char>,
}

/// A class declaration occurrence.
#[derive(Clone, Debug)]
pub struct ClassDecl {
    /// The class name without generics/labels.
    pub name: String,
    /// Span of the name token (quotes/backticks excluded for those forms).
    pub name_span: (usize, usize),
    /// How the name was written: bare, backtick, or bracket (quoted id).
    pub name_form: NameForm,
    /// Generic parameter text between the tildes, when present.
    pub generic: Option<String>,
    /// Span of the `~T~` generic suffix, when present.
    pub generic_span: Option<(usize, usize)>,
    /// Display label from `Name["Label"]`, when present.
    pub label: Option<String>,
    pub label_span: Option<(usize, usize)>,
    /// Span of the whole `class …`/`Name…` head text after the keyword.
    pub span: (usize, usize),
    /// Whether the line used the `class` keyword.
    pub has_keyword: bool,
    /// Whether the line opens a brace body (`class Name {`).
    pub opens_body: bool,
    /// Span of the `{` when the line opens a body.
    pub brace_span: Option<(usize, usize)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NameForm {
    Bare,
    Backtick,
    Quoted,
}

/// A relationship occurrence.
#[derive(Clone, Debug)]
pub struct RelationshipOcc {
    pub from: String,
    pub from_span: (usize, usize),
    pub to: String,
    pub to_span: (usize, usize),
    /// The arrow token as written.
    pub arrow: String,
    pub arrow_span: (usize, usize),
    /// Cardinality text (unquoted) beside the from-end, when present.
    pub left_cardinality: Option<String>,
    pub left_span: Option<(usize, usize)>,
    pub right_cardinality: Option<String>,
    pub right_span: Option<(usize, usize)>,
    pub label: Option<String>,
    pub label_span: Option<(usize, usize)>,
    pub colon_span: Option<usize>,
    /// Span of the whole `A … B[: label]` text.
    pub span: (usize, usize),
}

/// A typed class line.
#[derive(Clone, Debug)]
pub enum ClassLine {
    Decl(ClassDecl),
    /// A line opening a brace body (carries the declaration).
    BodyStart(ClassDecl),
    BodyEnd,
    Member(MemberOcc),
    ColonMember {
        class: String,
        class_span: (usize, usize),
        member: MemberOcc,
    },
    Annotation(String),
    Relationship(RelationshipOcc),
    NamespaceStart(NamespaceOcc),
    NamespaceEnd,
    Note(ClassNoteOcc),
    Opaque,
}

#[derive(Clone, Debug)]
pub struct NamespaceOcc {
    pub name: String,
    pub name_span: (usize, usize),
    pub label: Option<String>,
    pub label_span: Option<(usize, usize)>,
    pub span: (usize, usize),
    pub brace_span: (usize, usize),
}

#[derive(Clone, Debug)]
pub struct ClassNoteOcc {
    /// The class the note belongs to (`note for X`), when present.
    pub class: Option<String>,
    pub class_span: Option<(usize, usize)>,
    pub text: String,
    pub text_span: (usize, usize),
}

/// Parses every line of a class body. Members are typed only inside a
/// class brace body; a `<<x>>` line is an annotation there.
pub fn parse_items(lines: &[Line], _body: &str) -> Vec<Item> {
    let mut items = Vec::with_capacity(lines.len());
    let mut seen_header = false;
    let mut in_frontmatter = false;
    let mut brace_depth = 0usize;
    let mut ns_depth = 0usize;
    // A brace opened by `namespace` also counts for `}` lines; track the
    // kind of each open brace so `}` maps to the right item.
    let mut brace_kinds: Vec<bool> = Vec::new(); // true = namespace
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
        if trimmed == "}" {
            if brace_kinds.pop() == Some(true) {
                ns_depth = ns_depth.saturating_sub(1);
                items.push(Item::NamespaceEnd);
            } else {
                brace_depth = brace_depth.saturating_sub(1);
                // A class-body closing brace: the model tracks body
                // membership from the open line, so this stays opaque.
                items.push(Item::Opaque);
            }
            continue;
        }
        match parse_class_line(&line.text, brace_depth > 0) {
            ClassLine::Decl(decl) => {
                if decl.opens_body {
                    brace_kinds.push(false);
                    brace_depth += 1;
                    items.push(Item::ClassDecl(index));
                } else {
                    items.push(Item::ClassDecl(index));
                }
            }
            ClassLine::BodyStart(decl) => {
                let _ = decl;
                brace_kinds.push(false);
                brace_depth += 1;
                items.push(Item::ClassDecl(index));
            }
            ClassLine::NamespaceStart(_) => {
                brace_kinds.push(true);
                ns_depth += 1;
                items.push(Item::NamespaceStart(index));
            }
            ClassLine::NamespaceEnd => items.push(Item::NamespaceEnd),
            ClassLine::Member(_) => items.push(Item::Member(index)),
            ClassLine::Annotation(_) => items.push(Item::Annotation(index)),
            ClassLine::ColonMember { .. } => items.push(Item::Member(index)),
            ClassLine::Relationship(_) => items.push(Item::Relationship(index)),
            ClassLine::Note(_) => items.push(Item::ClassNote(index)),
            ClassLine::BodyEnd => items.push(Item::Opaque),
            ClassLine::Opaque => items.push(Item::Opaque),
        }
    }
    items
}

/// Parses one class line. `in_body` says whether the line sits inside a
/// class brace body (member/annotation forms are typed only there).
pub fn parse_class_line(text: &str, in_body: bool) -> ClassLine {
    let indent = text.len() - text.trim_start().len();
    let rest = &text[indent..];
    let trimmed = rest.trim_end();
    if trimmed == "}" {
        return ClassLine::BodyEnd;
    }
    if in_body {
        if let Some(member) = parse_member_at(text, indent) {
            // An annotation line `<<interface>>` inside a body.
            let body = text[indent..].trim_end().trim_end_matches(';').trim_end();
            if body.starts_with("<<") && body.ends_with(">>") && !body[2..].contains('(') {
                return ClassLine::Annotation(body.to_owned());
            }
            return ClassLine::Member(member);
        }
        return ClassLine::Opaque;
    }
    // Namespace.
    if let Some(after) = keyword_of(rest, "namespace") {
        if let Some(ns) = parse_namespace_head(text, indent + "namespace".len(), after) {
            return ClassLine::NamespaceStart(ns);
        }
        return ClassLine::Opaque;
    }
    // Note.
    if let Some(note) = parse_note_line(text, indent) {
        return ClassLine::Note(note);
    }
    // `class …` declaration.
    if let Some(after) = keyword_of(rest, "class") {
        let head = after.trim_start();
        if head.is_empty() {
            return ClassLine::Opaque;
        }
        // `class A B` styling is not a declaration: two bare words with
        // no body/label and a second word that is not a generic/label.
        match parse_class_head(text, indent + "class".len(), true) {
            Some(decl) => {
                if decl.opens_body {
                    return ClassLine::BodyStart(decl);
                }
                return ClassLine::Decl(decl);
            }
            None => return ClassLine::Opaque,
        }
    }
    // `Name : member` colon member (before relationship: a relationship
    // label colon comes after the arrow).
    if let Some((name, name_span, member)) = parse_colon_member(text, indent) {
        return ClassLine::ColonMember {
            class: name,
            class_span: name_span,
            member,
        };
    }
    // Relationship (also declares both endpoints).
    if let Some(rel) = parse_relationship(text, indent) {
        return ClassLine::Relationship(rel);
    }
    // Bare class name with an optional label/generic (no keyword).
    if let Some(decl) = parse_class_head(text, indent, false) {
        if decl.opens_body {
            return ClassLine::BodyStart(decl);
        }
        return ClassLine::Decl(decl);
    }
    ClassLine::Opaque
}

fn keyword_of<'a>(rest: &'a str, word: &str) -> Option<&'a str> {
    let after = rest.strip_prefix(word)?;
    if after.is_empty() {
        return Some(after);
    }
    let first = after.chars().next().unwrap();
    if first.is_whitespace() || first == ';' || first == '`' || first == '"' {
        Some(after)
    } else {
        None
    }
}

fn content_end(text: &str) -> usize {
    let mut end = text.len();
    while end > 0 && (text.as_bytes()[end - 1] == b' ' || text.as_bytes()[end - 1] == b'\t') {
        end -= 1;
    }
    if end > 0 && text.as_bytes()[end - 1] == b';' {
        end -= 1;
        while end > 0 && (text.as_bytes()[end - 1] == b' ' || text.as_bytes()[end - 1] == b'\t') {
            end -= 1;
        }
    }
    end
}

/// Reads a class/namespace name at `at`: backtick-quoted, double-quoted,
/// or a bare run (letters/digits/underscore/dash/dot). Returns
/// (name, span-without-delimiters, end, form).
pub fn read_name(text: &str, at: usize) -> Option<(String, (usize, usize), usize, NameForm)> {
    let at = skip_ws(text, at);
    if at >= text.len() {
        return None;
    }
    if text[at..].starts_with('`') {
        let close = text[at + 1..].find('`')? + at + 1;
        return Some((
            text[at + 1..close].to_owned(),
            (at + 1, close),
            close + 1,
            NameForm::Backtick,
        ));
    }
    if text[at..].starts_with('"') {
        let close = crate::flow::find_quote_close(text, at)?;
        return Some((
            text[at + 1..close].to_owned(),
            (at + 1, close),
            close + 1,
            NameForm::Quoted,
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
    Some((text[at..end].to_owned(), (at, end), end, NameForm::Bare))
}

/// Parses a class head starting after the keyword (or at line start when
/// `from_keyword` is false): `Name`, `Name~T~`, `Name["Label"]`, each
/// optionally followed by ` {`.
fn parse_class_head(text: &str, at: usize, from_keyword: bool) -> Option<ClassDecl> {
    let start = skip_ws(text, at);
    let end = content_end(text);
    let (name, name_span, mut cursor, form) = read_name(text, start)?;
    let mut generic = None;
    let mut generic_span = None;
    let mut label = None;
    let mut label_span = None;
    cursor = skip_ws(text, cursor);
    // Generic suffix `~T~` right after the name (no space required).
    if cursor < end && text[cursor..].starts_with('~') && form == NameForm::Bare {
        // Find the closing tilde of the outermost generic: scan nesting.
        let mut depth = 0usize;
        let mut j = cursor;
        let bytes = text.as_bytes();
        while j < end {
            if bytes[j] == b'~' {
                depth ^= 1;
                j += 1;
                if depth == 0 {
                    break;
                }
                continue;
            }
            j += text[j..].chars().next().unwrap().len_utf8();
        }
        if depth == 0 && j > cursor + 1 {
            generic = Some(text[cursor + 1..j - 1].to_owned());
            generic_span = Some((cursor, j));
            cursor = skip_ws(text, j);
        }
    }
    // Bracket label `["Label"]`.
    if cursor < end && text[cursor..].starts_with('[') {
        let close = text[cursor..].find(']')? + cursor;
        let raw = &text[cursor + 1..close];
        let trimmed = raw.trim();
        if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
            let inner_start = cursor + 1 + raw.find('"')?;
            let inner = &trimmed[1..trimmed.len() - 1];
            label = Some(inner.to_owned());
            label_span = Some((inner_start + 1, inner_start + 1 + inner.len()));
        } else {
            label = Some(trimmed.to_owned());
            let ls = cursor + 1 + (raw.len() - raw.trim_start().len());
            label_span = Some((ls, ls + trimmed.len()));
        }
        cursor = skip_ws(text, close + 1);
    }
    let mut opens_body = false;
    let mut brace_span = None;
    if cursor < end && text[cursor..].starts_with('{') {
        opens_body = true;
        brace_span = Some((cursor, cursor + 1));
        cursor = skip_ws(text, cursor + 1);
    }
    if cursor != end {
        return None;
    }
    // A bare (no-keyword) head with nothing but the name is a declaration
    // only when it is the whole line — which the cursor check guarantees.
    Some(ClassDecl {
        name,
        name_span,
        name_form: form,
        generic,
        generic_span,
        label,
        label_span,
        span: (start, end),
        has_keyword: from_keyword,
        opens_body,
        brace_span,
    })
}

fn parse_namespace_head(text: &str, at: usize, _after: &str) -> Option<NamespaceOcc> {
    let start = skip_ws(text, at);
    let end = content_end(text);
    let (name, name_span, mut cursor, _) = read_name(text, start)?;
    let mut label = None;
    let mut label_span = None;
    cursor = skip_ws(text, cursor);
    if cursor < end && text[cursor..].starts_with('[') {
        let close = text[cursor..].find(']')? + cursor;
        let raw = &text[cursor + 1..close];
        let trimmed = raw.trim();
        if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
            let q = raw.find('"')?;
            let inner = &trimmed[1..trimmed.len() - 1];
            label = Some(inner.to_owned());
            label_span = Some((cursor + 1 + q + 1, cursor + 1 + q + 1 + inner.len()));
        } else {
            label = Some(trimmed.to_owned());
            let ls = cursor + 1 + (raw.len() - raw.trim_start().len());
            label_span = Some((ls, ls + trimmed.len()));
        }
        cursor = skip_ws(text, close + 1);
    }
    if cursor >= end || !text[cursor..].starts_with('{') {
        return None;
    }
    let brace = cursor;
    if skip_ws(text, cursor + 1) != end {
        return None;
    }
    Some(NamespaceOcc {
        name,
        name_span,
        label,
        label_span,
        span: (start, end),
        brace_span: (brace, brace + 1),
    })
}

fn parse_note_line(text: &str, indent: usize) -> Option<ClassNoteOcc> {
    let rest = &text[indent..];
    let after = keyword_of(rest, "note")?;
    let after_at = indent + "note".len();
    let probe = skip_ws(text, after_at);
    // `note for Class "text"`
    if text[probe..].starts_with("for") {
        let for_end = probe + 3;
        let next = text[for_end..].chars().next()?;
        if next.is_whitespace() {
            let (class, class_span, end, _) = read_name(text, for_end)?;
            let text_at = skip_ws(text, end);
            if !text[text_at..].starts_with('"') {
                return None;
            }
            let close = crate::flow::find_quote_close(text, text_at)?;
            if skip_ws(text, close + 1) != content_end(text) {
                return None;
            }
            return Some(ClassNoteOcc {
                class: Some(class),
                class_span: Some(class_span),
                text: text[text_at + 1..close].to_owned(),
                text_span: (text_at + 1, close),
            });
        }
    }
    // `note "text"`
    let text_at = skip_ws(text, after_at);
    let _ = after;
    if !text[text_at..].starts_with('"') {
        return None;
    }
    let close = crate::flow::find_quote_close(text, text_at)?;
    if skip_ws(text, close + 1) != content_end(text) {
        return None;
    }
    Some(ClassNoteOcc {
        class: None,
        class_span: None,
        text: text[text_at + 1..close].to_owned(),
        text_span: (text_at + 1, close),
    })
}

fn parse_colon_member(text: &str, indent: usize) -> Option<(String, (usize, usize), MemberOcc)> {
    let (name, name_span, mut cursor, _) = read_name(text, indent)?;
    cursor = skip_ws(text, cursor);
    if !text[cursor..].starts_with(':') {
        return None;
    }
    // `Name : member` — the member text runs to the end of the line.
    let member = parse_member_at(text, cursor + 1)?;
    if text[cursor..].starts_with("::") {
        return None;
    }
    Some((name, name_span, member))
}

/// Parses a member starting at `at` (which may point at leading spaces).
pub fn parse_member_at(text: &str, at: usize) -> Option<MemberOcc> {
    let start = skip_ws(text, at);
    let end = content_end(text);
    if start >= end {
        return None;
    }
    let raw = &text[start..end];
    let text_trimmed = raw.trim();
    // Visibility prefix.
    let mut visibility = None;
    let mut body_start = start;
    if let Some(ch) = raw.chars().next() {
        if matches!(ch, '+' | '-' | '#' | '~') {
            visibility = Some(ch);
            body_start += ch.len_utf8();
        }
    }
    let body_at = skip_ws(text, body_start);
    let body = &text[body_at..end];
    // Classifier at the very end (`*` or `$`), but not a generic `~`.
    let mut classifier = None;
    let mut body_end = end;
    if body_end > body_at {
        let last = text[body_at..body_end].chars().last().unwrap();
        if (last == '*' || last == '$')
            && !text[body_at..body_end]
                .trim_end_matches(['*', '$'])
                .is_empty()
        {
            // Only when the marker is not part of a generic (`List~T~`).
            let before = &text[body_at..body_end - last.len_utf8()];
            if !before.ends_with('~') {
                classifier = Some(last);
                body_end -= last.len_utf8();
            }
        }
    }
    let core = text[body_at..body_end].trim_end();
    // Method: has balanced parens; name is up to `(`, args inside, then
    // optional return type.
    let (kind, name, member_type, return_type) = if let Some(open) = core.find('(') {
        // Find the matching close counting nesting.
        let mut depth = 0i32;
        let mut close_at = None;
        for (i, ch) in core[open..].char_indices() {
            match ch {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        close_at = Some(open + i);
                        break;
                    }
                }
                _ => {}
            }
        }
        match close_at {
            Some(close) => {
                let sig = core[..=close].trim();
                // A space before `(` separates type and name:
                // `List~int~ getPoints()` — rarely; usually the type is
                // absent and the signature starts the body.
                let (mtype, mname) = split_type_name(sig);
                let rest = core[close + 1..].trim();
                let ret = if rest.is_empty() {
                    None
                } else {
                    Some(rest.to_owned())
                };
                ("method", mname, mtype, ret)
            }
            None => {
                let (mtype, mname) = split_type_name(core);
                ("attribute", mname, mtype, None)
            }
        }
    } else {
        let (mtype, mname) = split_type_name(core);
        ("attribute", mname, mtype, None)
    };
    Some(MemberOcc {
        text: text_trimmed.to_owned(),
        span: (start, end),
        visibility,
        member_type,
        name,
        kind,
        return_type,
        classifier,
    })
}

fn split_type_name(core: &str) -> (Option<String>, String) {
    // `Type name` / `Type name : type` forms: last word is the name,
    // everything before (minus a trailing `:`) is the type. A single
    // word is just the name.
    let trimmed = core.trim();
    let mut words: Vec<&str> = trimmed.split_whitespace().collect();
    if words.len() <= 1 {
        return (None, trimmed.to_owned());
    }
    // `name : Type` (IdCard style) — name first, then the type.
    if words.len() >= 3 && words[1] == ":" {
        let ty = words[2..].join(" ");
        return (Some(ty), words[0].to_owned());
    }
    let name = words.pop().unwrap().to_owned();
    let ty = words.join(" ").trim_end_matches(':').trim().to_owned();
    let mtype = if ty.is_empty() { None } else { Some(ty) };
    (mtype, name)
}

fn parse_relationship(text: &str, indent: usize) -> Option<RelationshipOcc> {
    let end = content_end(text);
    let (from, from_span, mut cursor, _) = read_name(text, indent)?;
    // Optional left cardinality `"…"` before the arrow.
    let mut left_cardinality = None;
    let mut left_span = None;
    cursor = skip_ws(text, cursor);
    if cursor < end && text[cursor..].starts_with('"') {
        let close = crate::flow::find_quote_close(text, cursor)?;
        left_cardinality = Some(text[cursor + 1..close].to_owned());
        left_span = Some((cursor + 1, close));
        cursor = skip_ws(text, close + 1);
    }
    // Arrow.
    let arrow_at = cursor;
    let mut arrow: Option<&str> = None;
    for token in RELATION_ARROWS {
        if text[cursor..end].starts_with(token) {
            arrow = Some(token);
            break;
        }
    }
    let arrow = arrow?;
    cursor += arrow.len();
    // Optional right cardinality.
    cursor = skip_ws(text, cursor);
    let mut right_cardinality = None;
    let mut right_span = None;
    if cursor < end && text[cursor..].starts_with('"') {
        let close = crate::flow::find_quote_close(text, cursor)?;
        right_cardinality = Some(text[cursor + 1..close].to_owned());
        right_span = Some((cursor + 1, close));
        cursor = skip_ws(text, close + 1);
    }
    let (to, to_span, mut cursor2, _) = read_name(text, cursor)?;
    cursor = skip_ws(text, cursor2);
    let mut label = None;
    let mut label_span = None;
    let mut colon_span = None;
    if cursor < end {
        if !text[cursor..].starts_with(':') {
            return None;
        }
        colon_span = Some(cursor);
        let raw_start = cursor + 1;
        let raw = &text[raw_start..end];
        let trim_start = raw.len() - raw.trim_start().len();
        let trimmed = raw.trim();
        let span = (
            raw_start + trim_start,
            raw_start + trim_start + trimmed.len(),
        );
        label = Some(trimmed.to_owned());
        label_span = Some(span);
        cursor2 = end;
    } else {
        cursor2 = end;
    }
    let _ = cursor2;
    Some(RelationshipOcc {
        from,
        from_span,
        to,
        to_span,
        arrow: arrow.to_owned(),
        arrow_span: (arrow_at, arrow_at + arrow.len()),
        left_cardinality,
        left_span,
        right_cardinality,
        right_span,
        label,
        label_span,
        colon_span,
        span: (indent, end),
    })
}

/// Writes a class/namespace name: backtick-quoted when it holds spaces
/// or special characters, bare otherwise.
pub fn write_name(name: &str) -> String {
    if !name.is_empty()
        && name
            .chars()
            .all(|ch| ch.is_alphanumeric() || ch == '_' || ch == '-' || ch == '.')
    {
        name.to_owned()
    } else {
        format!("`{}`", name.replace('`', "'"))
    }
}

// --------------------------------------------------------------- model

/// One member in the typed model, with its source line when it has one.
#[derive(Clone, Debug)]
pub struct MemberInfo {
    pub occ: MemberOcc,
    pub line: Option<usize>,
}

/// One class in the typed model.
#[derive(Clone, Debug)]
pub struct ClassInfo {
    pub name: String,
    pub annotation: Option<String>,
    pub generic: Option<String>,
    pub label: Option<String>,
    pub namespace: Option<String>,
    pub line: usize,
    /// Declaration lines (the `class` line and any later re-mentions).
    pub decl_lines: Vec<usize>,
    /// Brace-body span (start line of `class X {`, line after `}`).
    pub body: Option<(usize, usize)>,
    /// `<<annotation>>` lines inside the body.
    pub annotations: Vec<usize>,
    pub members: Vec<MemberInfo>,
}

/// One relationship in the typed model.
#[derive(Clone, Debug)]
pub struct RelationshipInfo {
    pub occ: RelationshipOcc,
    pub line: usize,
}

/// A namespace in the typed model.
#[derive(Clone, Debug)]
pub struct NamespaceInfo {
    pub name: String,
    pub label: Option<String>,
    pub line: usize,
    pub parent: Option<String>,
    pub start_line: usize,
    pub end_line: Option<usize>,
}

/// One class note in the typed model.
#[derive(Clone, Debug)]
pub struct ClassNoteInfo {
    pub class: Option<String>,
    pub text: String,
    pub line: usize,
}

/// The whole typed class model.
#[derive(Clone, Debug)]
pub struct ClassModel {
    pub header_line: Option<usize>,
    pub classes: Vec<ClassInfo>,
    pub relationships: Vec<RelationshipInfo>,
    pub namespaces: Vec<NamespaceInfo>,
    pub notes: Vec<ClassNoteInfo>,
    /// Nested namespace path of each class name, as written.
    pub class_namespace: std::collections::HashMap<String, Option<String>>,
}

fn dot_parents(name: &str) -> Vec<String> {
    let mut parts: Vec<&str> = name.split('.').collect();
    parts.pop();
    let mut out = Vec::new();
    let mut cur = String::new();
    for part in parts {
        if !cur.is_empty() {
            cur.push('.');
        }
        cur.push_str(part);
        out.push(cur.clone());
    }
    out
}

/// Builds the typed model from a parsed diagram.
pub fn build_model(diagram: &crate::model::Diagram) -> ClassModel {
    let mut model = ClassModel {
        header_line: None,
        classes: Vec::new(),
        relationships: Vec::new(),
        namespaces: Vec::new(),
        notes: Vec::new(),
        class_namespace: std::collections::HashMap::new(),
    };
    let mut ns_stack: Vec<String> = Vec::new();
    let mut body_stack: Vec<String> = Vec::new();
    let index_of =
        |name: &str, model: &ClassModel| model.classes.iter().position(|c| c.name == name);
    let ensure_namespace =
        |model: &mut ClassModel, name: &str, parent: &Option<String>, line: usize| {
            if !model.namespaces.iter().any(|n| n.name == name) {
                model.namespaces.push(NamespaceInfo {
                    name: name.to_owned(),
                    label: None,
                    line,
                    parent: parent.clone(),
                    start_line: line,
                    end_line: None,
                });
            }
        };
    let register = |model: &mut ClassModel,
                    name: &str,
                    namespace: &Option<String>,
                    line: usize,
                    decl: &ClassDecl|
     -> usize {
        if let Some(at) = model.classes.iter().position(|c| c.name == name) {
            if !model.classes[at].decl_lines.contains(&line) {
                model.classes[at].decl_lines.push(line);
            }
            return at;
        }
        model.classes.push(ClassInfo {
            name: name.to_owned(),
            annotation: None,
            generic: decl.generic.clone(),
            label: decl.label.clone(),
            namespace: namespace.clone(),
            line,
            decl_lines: vec![line],
            body: None,
            annotations: Vec::new(),
            members: Vec::new(),
        });
        model.classes.len() - 1
    };
    for (index, item) in diagram.items.iter().enumerate() {
        match item {
            Item::Header => model.header_line = Some(index),
            Item::NamespaceStart(_) => {
                if let ClassLine::NamespaceStart(occ) =
                    parse_class_line(&diagram.lines[index].text, false)
                {
                    let parent = ns_stack.last().cloned();
                    for anc in dot_parents(&occ.name) {
                        let anc_parent = {
                            let parts: Vec<&str> = anc.split('.').collect();
                            if parts.len() > 1 {
                                Some(parts[..parts.len() - 1].join("."))
                            } else {
                                None
                            }
                        };
                        ensure_namespace(&mut model, &anc, &anc_parent, index);
                    }
                    if let Some(existing) = model.namespaces.iter_mut().find(|n| n.name == occ.name)
                    {
                        existing.label = occ.label.clone();
                        existing.start_line = index;
                    } else {
                        model.namespaces.push(NamespaceInfo {
                            name: occ.name.clone(),
                            label: occ.label.clone(),
                            line: index,
                            parent: parent.clone(),
                            start_line: index,
                            end_line: None,
                        });
                    }
                    ns_stack.push(occ.name.clone());
                }
            }
            Item::NamespaceEnd => {
                if let Some(name) = ns_stack.pop() {
                    if let Some(ns) = model.namespaces.iter_mut().find(|n| n.name == name) {
                        if ns.end_line.is_none() {
                            ns.end_line = Some(index + 1);
                        }
                    }
                }
            }
            Item::ClassDecl(_) => {
                if let ClassLine::Decl(decl) | ClassLine::BodyStart(decl) =
                    parse_class_line(&diagram.lines[index].text, false)
                {
                    let namespace = ns_stack.last().cloned();
                    let at = register(&mut model, &decl.name, &namespace, index, &decl);
                    model.class_namespace.insert(decl.name.clone(), namespace);
                    if decl.opens_body {
                        model.classes[at].body = Some((index, index + 1));
                        body_stack.push(decl.name.clone());
                    }
                    if model.classes[at].generic.is_none() {
                        model.classes[at].generic = decl.generic.clone();
                    }
                    if model.classes[at].label.is_none() {
                        model.classes[at].label = decl.label.clone();
                    }
                }
            }
            Item::Annotation(_) => {
                if !body_stack.is_empty() {
                    if let ClassLine::Annotation(text) =
                        parse_class_line(&diagram.lines[index].text, true)
                    {
                        let top = body_stack.last().cloned().unwrap();
                        if let Some(at) = model.classes.iter().position(|c| c.name == top) {
                            model.classes[at].annotation = Some(text);
                            model.classes[at].annotations.push(index);
                        }
                    }
                }
            }
            Item::Member(_) => {
                let parsed = if !body_stack.is_empty() {
                    match parse_class_line(&diagram.lines[index].text, true) {
                        ClassLine::Member(occ) => Some((body_stack.last().cloned().unwrap(), occ)),
                        ClassLine::ColonMember { class, member, .. } => Some((class, member)),
                        _ => None,
                    }
                } else {
                    match parse_class_line(&diagram.lines[index].text, false) {
                        ClassLine::ColonMember { class, member, .. } => Some((class, member)),
                        _ => None,
                    }
                };
                if let Some((class, occ)) = parsed {
                    if index_of(&class, &model).is_none() {
                        let namespace = ns_stack.last().cloned();
                        let dummy = ClassDecl {
                            name: class.clone(),
                            name_span: (0, 0),
                            name_form: NameForm::Bare,
                            generic: None,
                            generic_span: None,
                            label: None,
                            label_span: None,
                            span: (0, 0),
                            has_keyword: false,
                            opens_body: false,
                            brace_span: None,
                        };
                        register(&mut model, &class, &namespace, index, &dummy);
                    }
                    if let Some(at) = model.classes.iter().position(|c| c.name == class) {
                        model.classes[at].members.push(MemberInfo {
                            occ,
                            line: Some(index),
                        });
                    }
                }
            }
            Item::Relationship(_) => {
                if let ClassLine::Relationship(occ) =
                    parse_class_line(&diagram.lines[index].text, false)
                {
                    let namespace = ns_stack.last().cloned();
                    for endpoint in [&occ.from, &occ.to] {
                        if model.classes.iter().all(|c| &c.name != endpoint) {
                            let dummy = ClassDecl {
                                name: endpoint.clone(),
                                name_span: (0, 0),
                                name_form: NameForm::Bare,
                                generic: None,
                                generic_span: None,
                                label: None,
                                label_span: None,
                                span: (0, 0),
                                has_keyword: false,
                                opens_body: false,
                                brace_span: None,
                            };
                            register(&mut model, endpoint, &namespace, index, &dummy);
                        }
                    }
                    model
                        .relationships
                        .push(RelationshipInfo { occ, line: index });
                }
            }
            Item::ClassNote(_) => {
                if let ClassLine::Note(occ) = parse_class_line(&diagram.lines[index].text, false) {
                    model.notes.push(ClassNoteInfo {
                        class: occ.class.clone(),
                        text: occ.text.clone(),
                        line: index,
                    });
                }
            }
            _ => {
                // A lone `}` closing a class body pops the body stack:
                // detect it from the raw line when the item is opaque.
                if diagram.lines[index].text.trim() == "}" && !body_stack.is_empty() {
                    let top = body_stack.pop().unwrap();
                    if let Some(at) = model.classes.iter().position(|c| c.name == top) {
                        if let Some((start, _)) = model.classes[at].body {
                            model.classes[at].body = Some((start, index + 1));
                        }
                    }
                }
            }
        }
    }
    model
}

/// The model as JSON (the `class` kind of `docs/mermaid-editor.md`).
pub fn model_value(model: &ClassModel) -> serde_json::Value {
    use serde_json::json;
    let classes: Vec<serde_json::Value> = model
        .classes
        .iter()
        .map(|c| {
            let members: Vec<serde_json::Value> = c
                .members
                .iter()
                .map(|m| {
                    json!({
                        "text": m.occ.text,
                        "visibility": m.occ.visibility.map(|ch| ch.to_string()),
                        "type": m.occ.member_type,
                        "name": m.occ.name,
                        "kind": m.occ.kind,
                        "return_type": m.occ.return_type,
                        "classifier": m.occ.classifier.map(|ch| ch.to_string()),
                        "line": m.line,
                    })
                })
                .collect();
            json!({
                "name": c.name,
                "annotation": c.annotation,
                "generic": c.generic,
                "label": c.label,
                "namespace": c.namespace,
                "line": c.line,
                "members": members,
            })
        })
        .collect();
    let relationships: Vec<serde_json::Value> = model
        .relationships
        .iter()
        .enumerate()
        .map(|(index, r)| {
            json!({
                "from": r.occ.from,
                "to": r.occ.to,
                "arrow": r.occ.arrow,
                "left_cardinality": r.occ.left_cardinality,
                "right_cardinality": r.occ.right_cardinality,
                "label": r.occ.label,
                "line": r.line,
                "index": index,
            })
        })
        .collect();
    let namespaces: Vec<serde_json::Value> = model
        .namespaces
        .iter()
        .map(|n| {
            json!({
                "name": n.name,
                "label": n.label,
                "line": n.line,
                "parent": n.parent,
            })
        })
        .collect();
    let notes: Vec<serde_json::Value> = model
        .notes
        .iter()
        .enumerate()
        .map(|(index, n)| {
            json!({
                "class": n.class,
                "text": n.text,
                "line": n.line,
                "index": index,
            })
        })
        .collect();
    json!({
        "kind": "class",
        "header_line": model.header_line,
        "classes": classes,
        "relationships": relationships,
        "namespaces": namespaces,
        "notes": notes,
    })
}
