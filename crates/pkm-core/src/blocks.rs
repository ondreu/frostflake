//! A note's edit units: the blocks the editor renders and edits one at a
//! time, each with its exact byte range. The units tile the note: every
//! byte belongs to exactly one unit, in order, so an edit inside one unit
//! never touches another's bytes. The split is conservative: what it does
//! not recognize is a paragraph or a raw unit, and the editor edits a
//! unit's own Markdown text, so a wrong guess changes only how a unit
//! looks, never which bytes an edit writes.
//!
//! Line endings stay with the line they end (LF or CRLF); a byte order mark
//! is a unit of its own; blank lines are units of their own, so a block's
//! range never includes the blank lines around it.

/// What a unit is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockKind {
    /// The UTF-8 byte order mark at the start of the file.
    Bom,
    /// YAML frontmatter between `---` lines at the start.
    Frontmatter,
    /// One or more blank lines.
    Blank,
    /// An ATX (`## Title`) or setext (underlined) heading.
    Heading,
    Paragraph,
    /// One list item (its first line and its continuation lines). Nested
    /// items are units of their own.
    ListItem,
    /// A paragraph that continues a list item after a blank line.
    ListParagraph,
    Quote,
    Table,
    /// A fenced code block (or its unterminated start, to the end).
    Fence,
    IndentedCode,
    /// Raw HTML or an HTML comment.
    Html,
    /// A thematic break (`---`, `***`, `___`).
    Rule,
    /// A link reference definition (`[id]: https://...`).
    Reference,
}

/// An item's checkbox: the byte inside the brackets and its state. Any status
/// mark (`[/]`, `[-]`, a vault's own `[?]`) makes a checkbox, as in Obsidian;
/// only `x` is checked.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TaskMark {
    /// The offset of the character between `[` and `]`.
    pub offset: usize,
    pub checked: bool,
    /// The character itself: always one byte, so a write replaces one byte.
    pub mark: char,
}

/// Whether a character between `[` and `]` is a status. A digit is not (`[1]`
/// is a citation), nor is what starts a link, a footnote or an escape.
pub fn is_status_mark(mark: u8) -> bool {
    mark == b' '
        || (mark.is_ascii_graphic()
            && !mark.is_ascii_digit()
            && !matches!(mark, b'[' | b']' | b'\\' | b'^' | b'_' | b'`' | b'"'))
}

/// One edit unit.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Block {
    pub kind: BlockKind,
    /// The unit's bytes, including its last line ending.
    pub start: usize,
    pub end: usize,
    /// The text the editor renders: after a heading's `#`s or a list item's
    /// marker and checkbox, up to the end of the first line for headings
    /// and to the end of the unit (without its last line ending) otherwise.
    pub content_start: usize,
    pub content_end: usize,
    /// A heading's level (1 to 6), or a list item's indent in columns.
    pub level: u8,
    /// Whether a list item is numbered.
    pub ordered: bool,
    pub task: Option<TaskMark>,
}

#[derive(Clone, Copy, Debug)]
struct Line {
    start: usize,
    /// The end of the text, before the line ending.
    text_end: usize,
    /// After the line ending.
    end: usize,
}

fn lines(source: &str, from: usize) -> Vec<Line> {
    let bytes = source.as_bytes();
    let mut lines = Vec::new();
    let mut start = from;
    while start < bytes.len() {
        let next = bytes[start..]
            .iter()
            .position(|&b| b == b'\n')
            .map(|at| start + at);
        let (text_end, end) = match next {
            Some(newline) if newline > start && bytes[newline - 1] == b'\r' => {
                (newline - 1, newline + 1)
            }
            Some(newline) => (newline, newline + 1),
            None => (bytes.len(), bytes.len()),
        };
        lines.push(Line {
            start,
            text_end,
            end,
        });
        start = end;
    }
    lines
}

/// The line's indent in columns (a tab advances to the next multiple of
/// four) and the byte offset after it.
fn indent(text: &str) -> (usize, usize) {
    let mut columns = 0;
    for (at, byte) in text.bytes().enumerate() {
        match byte {
            b' ' => columns += 1,
            b'\t' => columns += 4 - columns % 4,
            _ => return (columns, at),
        }
    }
    (columns, text.len())
}

fn is_blank(text: &str) -> bool {
    text.bytes().all(|b| b == b' ' || b == b'\t')
}

/// `#`s and the content offset of an ATX heading.
fn atx(text: &str) -> Option<(u8, usize)> {
    let (columns, at) = indent(text);
    if columns > 3 {
        return None;
    }
    let rest = &text[at..];
    let hashes = rest.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&hashes) {
        return None;
    }
    let after = &rest[hashes..];
    if !(after.is_empty() || after.starts_with(' ') || after.starts_with('\t')) {
        return None;
    }
    let spaces = after
        .bytes()
        .take_while(|&b| b == b' ' || b == b'\t')
        .count();
    Some((hashes as u8, at + hashes + spaces))
}

/// The fence character and length of a fence line.
fn fence(text: &str) -> Option<(u8, usize)> {
    let (columns, at) = indent(text);
    if columns > 3 {
        return None;
    }
    let rest = &text.as_bytes()[at..];
    let mark = *rest.first()?;
    if mark != b'`' && mark != b'~' {
        return None;
    }
    let count = rest.iter().take_while(|&&b| b == mark).count();
    if count < 3 || (mark == b'`' && rest[count..].contains(&b'`')) {
        return None;
    }
    Some((mark, count))
}

fn closes_fence(text: &str, mark: u8, count: usize) -> bool {
    let (columns, at) = indent(text);
    let rest = &text[at..];
    let run = rest.bytes().take_while(|&b| b == mark).count();
    columns <= 3 && run >= count && is_blank(&rest[run..])
}

/// The fence that closes a block of code nobody closed; `None` for any other block.
pub fn unclosed_fence(source: &str, block: &Block) -> Option<String> {
    if block.kind != BlockKind::Fence {
        return None;
    }
    let text = &source[block.start..block.end];
    let lines = lines(text, 0);
    let line = |line: &Line| &text[line.start..line.text_end];
    let (mark, count) = fence(line(lines.first()?))?;
    let closed = lines.len() > 1 && closes_fence(line(lines.last()?), mark, count);
    (!closed).then(|| char::from(mark).to_string().repeat(count))
}

fn is_rule(text: &str) -> bool {
    let (columns, at) = indent(text);
    if columns > 3 {
        return false;
    }
    let rest = &text[at..];
    let Some(mark) = rest.bytes().find(|&b| b != b' ' && b != b'\t') else {
        return false;
    };
    matches!(mark, b'-' | b'*' | b'_')
        && rest.bytes().filter(|&b| b == mark).count() >= 3
        && rest.bytes().all(|b| b == mark || b == b' ' || b == b'\t')
}

/// The level of a setext underline (`===` is 1, `---` is 2).
fn setext(text: &str) -> Option<u8> {
    let (columns, at) = indent(text);
    let rest = text[at..].trim_end_matches([' ', '\t']);
    if columns > 3 || rest.is_empty() {
        return None;
    }
    if rest.bytes().all(|b| b == b'=') {
        Some(1)
    } else if rest.bytes().all(|b| b == b'-') {
        Some(2)
    } else {
        None
    }
}

fn is_quote(text: &str) -> bool {
    let (columns, at) = indent(text);
    columns <= 3 && text[at..].starts_with('>')
}

fn is_html(text: &str) -> bool {
    let (columns, at) = indent(text);
    let rest = &text.as_bytes()[at..];
    columns <= 3
        && rest.first() == Some(&b'<')
        && rest
            .get(1)
            .is_some_and(|&b| b.is_ascii_alphabetic() || b == b'/' || b == b'!' || b == b'?')
}

fn is_reference(text: &str) -> bool {
    let (columns, at) = indent(text);
    let rest = &text[at..];
    if columns > 3 || !rest.starts_with('[') || rest.starts_with("[^") {
        return false;
    }
    match rest.find("]:") {
        Some(close) => {
            close > 1 && !rest[1..close].contains(['[', ']']) && !is_blank(&rest[close + 2..])
        }
        None => false,
    }
}

/// A list marker: indent columns, whether numbered, the content offset (and
/// the checkbox, when the item is a task).
struct Marker {
    columns: usize,
    ordered: bool,
    number_one: bool,
    content: usize,
    content_columns: usize,
    task: Option<TaskMark>,
}

fn list_marker(text: &str) -> Option<Marker> {
    let (columns, at) = indent(text);
    let rest = &text.as_bytes()[at..];
    let (ordered, width, number_one) = match rest.first()? {
        b'-' | b'*' | b'+' => (false, 1, false),
        b'0'..=b'9' => {
            let digits = rest.iter().take_while(|b| b.is_ascii_digit()).count();
            if digits > 9 || !matches!(rest.get(digits), Some(b'.') | Some(b')')) {
                return None;
            }
            (true, digits + 1, &rest[..digits] == b"1")
        }
        _ => return None,
    };
    let after = &rest[width..];
    if !(after.is_empty() || after[0] == b' ' || after[0] == b'\t') {
        return None;
    }
    let spaces = after.iter().take_while(|&&b| b == b' ').count();
    // Five or more spaces: the content is indented code; take one space.
    let spaces = if spaces > 4 || spaces == after.len() {
        spaces.min(1)
    } else {
        spaces
    };
    let content = at + width + spaces;
    let mut task = None;
    let mut content_at = content;
    let body = &text[content..];
    if body.len() >= 3 && body.as_bytes()[0] == b'[' && body.as_bytes()[2] == b']' {
        let mark = body.as_bytes()[1];
        let ends = body.len() == 3 || matches!(body.as_bytes()[3], b' ' | b'\t');
        if ends && is_status_mark(mark) {
            task = Some(TaskMark {
                offset: content + 1,
                checked: matches!(mark, b'x' | b'X'),
                mark: char::from(mark),
            });
            content_at = (content + 4).min(text.len());
        }
    }
    Some(Marker {
        columns,
        ordered,
        number_one,
        content: content_at,
        content_columns: columns + width + spaces,
        task,
    })
}

fn is_table_delimiter(text: &str) -> bool {
    let trimmed = text.trim_matches([' ', '\t']);
    let trimmed = trimmed.strip_prefix('|').unwrap_or(trimmed);
    let trimmed = trimmed.strip_suffix('|').unwrap_or(trimmed);
    if trimmed.is_empty() || !text.contains('|') && !text.contains('-') {
        return false;
    }
    let cells: Vec<&str> = trimmed.split('|').collect();
    (text.contains('|') || cells.len() > 1)
        && cells.iter().all(|cell| {
            let cell = cell.trim_matches([' ', '\t']);
            let cell = cell.strip_prefix(':').unwrap_or(cell);
            let cell = cell.strip_suffix(':').unwrap_or(cell);
            !cell.is_empty() && cell.bytes().all(|b| b == b'-')
        })
}

/// Whether a line starts a block that ends a paragraph or a lazy
/// continuation.
fn interrupts(text: &str) -> bool {
    atx(text).is_some()
        || fence(text).is_some()
        || is_quote(text)
        || is_rule(text)
        || is_html(text)
        || list_marker(text).is_some_and(|marker| {
            marker.columns <= 3
                && (!marker.ordered || marker.number_one)
                && !is_blank(&text[marker.content.min(text.len())..])
        })
}

/// Splits a note into its edit units. The units tile `source` exactly.
pub fn blocks(source: &str) -> Vec<Block> {
    let mut out = Vec::new();
    let bom = if source.starts_with('\u{feff}') { 3 } else { 0 };
    if bom > 0 {
        out.push(Block::raw(BlockKind::Bom, 0, 3, 0, 3));
    }
    let all = lines(source, bom);
    let text = |line: &Line| &source[line.start..line.text_end];
    let mut i = 0;
    // The content column of the last list item, while a blank line may
    // still be followed by a paragraph of that item.
    let mut list_content: Option<usize> = None;

    // Frontmatter: `---` on the first line, closed by `---` or `...`.
    if let Some(first) = all.first()
        && text(first).trim_end_matches([' ', '\t']) == "---"
        && let Some(close) = all
            .iter()
            .skip(1)
            .position(|line| matches!(text(line).trim_end_matches([' ', '\t']), "---" | "..."))
    {
        let last = &all[close + 1];
        out.push(Block::raw(
            BlockKind::Frontmatter,
            first.start,
            last.end,
            first.end,
            all[close + 1].start,
        ));
        i = close + 2;
    }

    while i < all.len() {
        let line = all[i];
        let line_text = text(&line);
        if is_blank(line_text) {
            let mut j = i;
            while j < all.len() && is_blank(text(&all[j])) {
                j += 1;
            }
            out.push(Block::raw(
                BlockKind::Blank,
                line.start,
                all[j - 1].end,
                line.start,
                line.start,
            ));
            i = j;
            continue;
        }
        let (columns, _) = indent(line_text);
        let after_blank = matches!(out.last(), Some(block) if block.kind == BlockKind::Blank);

        // A paragraph of the last list item, after a blank line.
        if let Some(content_columns) = list_content
            && after_blank
            && columns >= content_columns
            && list_marker(line_text).is_none()
        {
            let j = paragraph_end(source, &all, i);
            out.push(Block::text(
                BlockKind::ListParagraph,
                line.start,
                all[j - 1],
                source,
            ));
            i = j;
            continue;
        }
        if columns >= 4
            && list_marker(line_text)
                .is_none_or(|marker| marker.columns >= 4 && list_content.is_none())
            && (list_content.is_none() || after_blank)
        {
            // Indented code, to the next line indented less (blank
            // lines inside it stay with it when more code follows).
            let mut j = i + 1;
            let mut last = i;
            while j < all.len() {
                let next = text(&all[j]);
                if is_blank(next) {
                    j += 1;
                } else if indent(next).0 >= 4 {
                    last = j;
                    j += 1;
                } else {
                    break;
                }
            }
            out.push(Block::raw(
                BlockKind::IndentedCode,
                line.start,
                all[last].end,
                line.start,
                all[last].text_end,
            ));
            list_content = None;
            i = last + 1;
            continue;
        }

        if let Some((mark, count)) = fence(line_text) {
            let mut j = i + 1;
            while j < all.len() && !closes_fence(text(&all[j]), mark, count) {
                j += 1;
            }
            let last = j.min(all.len() - 1);
            out.push(Block::raw(
                BlockKind::Fence,
                line.start,
                all[last].end,
                line.start,
                all[last].text_end,
            ));
            list_content = None;
            i = last + 1;
            continue;
        }
        if let Some((level, content)) = atx(line_text) {
            out.push(Block {
                kind: BlockKind::Heading,
                start: line.start,
                end: line.end,
                content_start: line.start + content,
                content_end: line.text_end,
                level,
                ordered: false,
                task: None,
            });
            list_content = None;
            i += 1;
            continue;
        }
        if is_html(line_text) {
            let comment = line_text.trim_start().starts_with("<!--");
            let mut j = i;
            if comment {
                while j < all.len() && !text(&all[j]).contains("-->") {
                    j += 1;
                }
                j = j.min(all.len() - 1);
            } else {
                while j + 1 < all.len() && !is_blank(text(&all[j + 1])) {
                    j += 1;
                }
            }
            out.push(Block::raw(
                BlockKind::Html,
                line.start,
                all[j].end,
                line.start,
                all[j].text_end,
            ));
            list_content = None;
            i = j + 1;
            continue;
        }
        if is_rule(line_text) && list_marker(line_text).is_none_or(|_| is_rule(line_text)) {
            out.push(Block::raw(
                BlockKind::Rule,
                line.start,
                line.end,
                line.start,
                line.text_end,
            ));
            list_content = None;
            i += 1;
            continue;
        }
        if is_quote(line_text) {
            let mut j = i + 1;
            while j < all.len() {
                let next = text(&all[j]);
                if is_blank(next) || (!is_quote(next) && interrupts(next)) {
                    break;
                }
                j += 1;
            }
            out.push(Block::text(
                BlockKind::Quote,
                line.start,
                all[j - 1],
                source,
            ));
            list_content = None;
            i = j;
            continue;
        }
        if let Some(marker) = list_marker(line_text) {
            let heading = atx(&line_text[marker.content..]);
            // The item's own lines: indented continuation lines and lazy
            // lines, up to a blank line, a new item, or another block.
            let mut j = i + 1;
            while heading.is_none() && j < all.len() {
                let next = text(&all[j]);
                if is_blank(next) || list_marker(next).is_some() || interrupts(next) {
                    break;
                }
                j += 1;
            }
            let last = all[j - 1];
            let content_start = line.start + marker.content + heading.map_or(0, |(_, width)| width);
            out.push(Block {
                kind: BlockKind::ListItem,
                start: line.start,
                end: last.end,
                content_start,
                content_end: last.text_end.max(content_start),
                level: marker.columns.min(255) as u8,
                ordered: marker.ordered,
                task: marker.task.map(|task| TaskMark {
                    offset: line.start + task.offset,
                    ..task
                }),
            });
            list_content = Some(marker.content_columns);
            i = j;
            continue;
        }
        if is_reference(line_text) {
            out.push(Block::raw(
                BlockKind::Reference,
                line.start,
                line.end,
                line.start,
                line.text_end,
            ));
            list_content = None;
            i += 1;
            continue;
        }
        if line_text.contains('|') && i + 1 < all.len() && is_table_delimiter(text(&all[i + 1])) {
            let mut j = i + 2;
            while j < all.len() {
                let next = text(&all[j]);
                if is_blank(next) || !next.contains('|') || interrupts(next) {
                    break;
                }
                j += 1;
            }
            out.push(Block::raw(
                BlockKind::Table,
                line.start,
                all[j - 1].end,
                line.start,
                all[j - 1].text_end,
            ));
            list_content = None;
            i = j;
            continue;
        }

        // A paragraph, or a setext heading when an underline ends it.
        let mut j = i + 1;
        let mut underline = None;
        while j < all.len() {
            let next = text(&all[j]);
            if is_blank(next) {
                break;
            }
            if let Some(level) = setext(next) {
                underline = Some(level);
                break;
            }
            if interrupts(next) {
                break;
            }
            j += 1;
        }
        match underline {
            Some(level) => {
                out.push(Block {
                    kind: BlockKind::Heading,
                    start: line.start,
                    end: all[j].end,
                    content_start: line.start + indent(line_text).1,
                    content_end: all[j - 1].text_end,
                    level,
                    ordered: false,
                    task: None,
                });
                i = j + 1;
            }
            None => {
                out.push(Block::text(
                    BlockKind::Paragraph,
                    line.start,
                    all[j - 1],
                    source,
                ));
                i = j;
            }
        }
        list_content = None;
    }
    out
}

/// Where a paragraph that starts at line `i` ends (exclusive).
fn paragraph_end(source: &str, all: &[Line], i: usize) -> usize {
    let mut j = i + 1;
    while j < all.len() {
        let next = &source[all[j].start..all[j].text_end];
        if is_blank(next) || interrupts(next) || list_marker(next).is_some() {
            break;
        }
        j += 1;
    }
    j
}

impl Block {
    fn raw(
        kind: BlockKind,
        start: usize,
        end: usize,
        content_start: usize,
        content_end: usize,
    ) -> Self {
        Self {
            kind,
            start,
            end,
            content_start,
            content_end: content_end.max(content_start),
            level: 0,
            ordered: false,
            task: None,
        }
    }

    /// A unit whose content is its text from the first non-space byte.
    fn text(kind: BlockKind, start: usize, last: Line, source: &str) -> Self {
        let first_line_end = source[start..]
            .find(['\r', '\n'])
            .map_or(source.len(), |at| start + at);
        let leading = indent(&source[start..first_line_end]).1;
        Self::raw(kind, start, last.end, start + leading, last.text_end)
    }
}

/// The one-byte edit that toggles a task: the offset and the new byte.
pub fn toggle_task(task: TaskMark) -> (usize, &'static str) {
    (task.offset, if task.checked { " " } else { "x" })
}

impl BlockKind {
    /// The kind's name in JSON.
    pub fn name(self) -> &'static str {
        match self {
            Self::Bom => "bom",
            Self::Frontmatter => "frontmatter",
            Self::Blank => "blank",
            Self::Heading => "heading",
            Self::Paragraph => "paragraph",
            Self::ListItem => "list_item",
            Self::ListParagraph => "list_paragraph",
            Self::Quote => "quote",
            Self::Table => "table",
            Self::Fence => "fence",
            Self::IndentedCode => "indented_code",
            Self::Html => "html",
            Self::Rule => "rule",
            Self::Reference => "reference",
        }
    }
}

/// A unit's bytes as 16 hex digits of their SHA-256: how an editor finds
/// its unit again after the note changed elsewhere.
pub fn unit_hash(source: &str, block: &Block) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(&source.as_bytes()[block.start..block.end]);
    digest[..8]
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The level of the heading a list item is (`- ## Title`).
pub fn list_heading(source: &str, block: &Block) -> Option<u8> {
    if block.kind != BlockKind::ListItem {
        return None;
    }
    let lead = source[block.start..block.content_start].trim_end();
    let level = lead.len() - lead.trim_end_matches('#').len();
    (level > 0).then_some(level as u8)
}

/// The units as JSON, the same for every client (native and WASM):
/// `[{"kind", "start", "end", "content_start", "content_end", "level",
/// "ordered", "task": {"offset", "checked", "mark"} | null, "hash"}]`, offsets in
/// UTF-8 bytes.
pub fn blocks_json(source: &str) -> String {
    blocks_json_with(source, &pkm_syntax::parse(source))
}

/// The same JSON for an already parsed tree, so a reparsed tree can be
/// compared with a fresh parse byte for byte.
pub fn blocks_json_with(source: &str, tree: &pkm_syntax::Tree) -> String {
    let mut out = String::from("[");
    let units = pkm_syntax::unit::UnitReader::new(source, tree);
    for (index, block) in blocks(source).iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        let task = match block.task {
            Some(task) => format!(
                "{{\"offset\":{},\"checked\":{},\"mark\":\"{}\"}}",
                task.offset, task.checked, task.mark
            ),
            None => "null".into(),
        };
        let extra = list_heading(source, block)
            .map_or_else(String::new, |level| format!(",\"listHeading\":{level}"));
        let data = units.data(block.content_start..block.content_end);
        let inline = serde_json::to_string(&data.inline).unwrap_or_else(|_| "[]".into());
        let cells = serde_json::to_string(&data.cells).unwrap_or_else(|_| "[]".into());
        let aligns = serde_json::to_string(&data.aligns).unwrap_or_else(|_| "[]".into());
        out.push_str(&format!(
            "{{\"kind\":\"{}\",\"start\":{},\"end\":{},\"content_start\":{},\"content_end\":{},\"level\":{},\"ordered\":{},\"task\":{},\"hash\":\"{}\",\"inline\":{},\"cells\":{},\"aligns\":{}{extra}}}",
            block.kind.name(),
            block.start,
            block.end,
            block.content_start,
            block.content_end,
            block.level,
            block.ordered,
            task,
            unit_hash(source, block),
            inline,
            cells,
            aligns,
        ));
    }
    out.push(']');
    out
}
