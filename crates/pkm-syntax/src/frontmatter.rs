use std::ops::Range;

pub(super) struct Entry {
    pub range: Range<usize>,
    pub key: Range<usize>,
    pub value: Option<Range<usize>>,
    pub comments: Vec<Range<usize>>,
}

pub(super) fn range(source: &str) -> Option<Range<usize>> {
    let start = if source.starts_with('\u{feff}') { 3 } else { 0 };
    let mut lines = lines(source, start..source.len());
    let opener = lines.next()?;
    if source[opener].trim_end_matches([' ', '\t']) != "---" {
        return None;
    }
    let closer = lines.find(|line| {
        matches!(
            source[line.clone()].trim_end_matches([' ', '\t']),
            "---" | "..."
        )
    })?;
    Some(start..closer.end)
}

/// Validate the YAML stream without constructing values or deduplicating keys.
pub(super) fn malformed_body(source: &str, range: Range<usize>) -> Option<Range<usize>> {
    use yaml_rust2::parser::{Event, Parser};

    let mut body_lines = lines(source, range);
    body_lines.next()?;
    let first = body_lines.next()?;
    let last = body_lines.last()?;
    let body = first.start..last.start;
    if source[body.clone()].lines().all(|line| {
        let line = line.trim();
        line.is_empty() || line.starts_with('#')
    }) {
        return None;
    }

    let mut parser = Parser::new_from_str(&source[body.clone()]);
    if !matches!(parser.next_token(), Ok((Event::StreamStart, _)))
        || !matches!(parser.next_token(), Ok((Event::DocumentStart, _)))
        || !matches!(parser.next_token(), Ok((Event::MappingStart(..), _)))
    {
        return Some(body);
    }
    loop {
        match parser.next_token() {
            Ok((Event::DocumentEnd, _)) => {
                return (!matches!(parser.next_token(), Ok((Event::StreamEnd, _)))).then_some(body);
            }
            Err(_) | Ok((Event::StreamEnd, _)) => return Some(body),
            Ok(_) => {}
        }
    }
}

pub(super) fn entries(source: &str, range: Range<usize>) -> Vec<Entry> {
    let mut lines = lines(source, range).peekable();
    lines.next();
    let mut result = Vec::new();

    while let Some(line) = lines.next() {
        let text = &source[line.clone()];
        let Some(key_end) = key_separator(text) else {
            continue;
        };
        let key = line.start..line.start + text[..key_end].trim_end().len();
        let value_text = &text[key_end + 1..];
        let first_value_start = line.end - value_text.trim_start_matches([' ', '\t']).len();
        let mut state = ValueState::new(&source[first_value_start..line.end]);
        let first_comment = state
            .comment(&source[first_value_start..line.end], true)
            .map(|comment| first_value_start + comment);
        let mut content_end = first_comment.unwrap_or(line.end);
        content_end = line.start + source[line.start..content_end].trim_end().len();
        let mut value_start = (first_value_start < content_end).then_some(first_value_start);
        while let Some(next) = lines.peek() {
            let text = &source[next.clone()];
            if matches!(text.trim_end_matches([' ', '\t']), "---" | "...") {
                break;
            }
            if text.trim().is_empty() {
                lines.next();
                continue;
            }
            if !state.is_open() && !text.starts_with([' ', '\t', '-']) {
                break;
            }
            if !state.is_open() && text.starts_with('-') && !text.starts_with("- ") {
                break;
            }
            let next = lines.next().expect("peeked line");
            if text.trim_start().starts_with('#') && !state.is_open() {
                continue;
            }
            if state.is_open() {
                state.comment(text, false);
            }
            value_start.get_or_insert(next.start);
            content_end = next.end;
        }

        let value = value_start.map(|start| start..content_end);
        let mut comments = Vec::new();
        if let Some(comment) = first_comment
            && !value.as_ref().is_some_and(|range| range.contains(&comment))
        {
            comments.push(comment..line.end);
            content_end = content_end.max(line.end);
        }
        result.push(Entry {
            range: line.start..content_end,
            key,
            value,
            comments,
        });
    }

    result
}

pub(super) fn comment_range(line: &str) -> Option<Range<usize>> {
    let comment = line.trim_start_matches([' ', '\t']);
    comment
        .starts_with('#')
        .then_some(line.len() - comment.len()..line.len())
}

fn key_separator(line: &str) -> Option<usize> {
    let first = *line.as_bytes().first()?;
    if matches!(first, b' ' | b'\t' | b'#' | b':' | b'[' | b'{' | b'?') {
        return None;
    }
    let mut quote = Quote::start(Some(first));
    let bytes = line.as_bytes();
    let start = usize::from(quote.is_open());
    let mut cursor = start;
    while let Some(&byte) = bytes.get(cursor) {
        if quote.is_open() {
            cursor += quote.advance(byte, bytes.get(cursor + 1).copied());
            continue;
        }
        if byte == b':' && separator(bytes.get(cursor + 1).copied()) {
            return Some(cursor);
        }
        if byte == b'#' && cursor > 0 && separator(Some(bytes[cursor - 1])) {
            return None;
        }
        cursor += 1;
    }
    None
}

fn separator(byte: Option<u8>) -> bool {
    matches!(byte, None | Some(b' ' | b'\t'))
}

#[derive(Default)]
enum Quote {
    #[default]
    None,
    Single,
    Double,
}

impl Quote {
    fn start(byte: Option<u8>) -> Self {
        match byte {
            Some(b'\'') => Self::Single,
            Some(b'"') => Self::Double,
            _ => Self::None,
        }
    }

    fn is_open(&self) -> bool {
        !matches!(self, Self::None)
    }

    fn advance(&mut self, byte: u8, next: Option<u8>) -> usize {
        match (&self, byte, next) {
            (Self::Single, b'\'', Some(b'\'')) | (Self::Double, b'\\', Some(_)) => 2,
            (Self::Single, b'\'', _) | (Self::Double, b'"', _) => {
                *self = Self::None;
                1
            }
            _ => 1,
        }
    }
}

struct ValueState {
    quote: Quote,
    flow_depth: usize,
}

impl ValueState {
    fn new(line: &str) -> Self {
        Self {
            quote: Quote::start(line.as_bytes().first().copied()),
            flow_depth: 0,
        }
    }

    fn is_open(&self) -> bool {
        self.quote.is_open() || self.flow_depth > 0
    }

    fn comment(&mut self, line: &str, first_line: bool) -> Option<usize> {
        let bytes = line.as_bytes();
        let flow = self.flow_depth > 0 || line.starts_with(['[', '{']);
        let mut cursor = usize::from(first_line && self.quote.is_open());
        while let Some(&byte) = bytes.get(cursor) {
            if self.quote.is_open() {
                cursor += self.quote.advance(byte, bytes.get(cursor + 1).copied());
                continue;
            }
            if byte == b'#' && (cursor == 0 || separator(Some(bytes[cursor - 1]))) {
                return Some(cursor);
            }
            if flow {
                match byte {
                    b'[' | b'{' => self.flow_depth += 1,
                    b']' | b'}' => self.flow_depth = self.flow_depth.saturating_sub(1),
                    b'\'' | b'"'
                        if self.flow_depth > 0
                            && bytes[..cursor]
                                .iter()
                                .rev()
                                .find(|byte| !matches!(byte, b' ' | b'\t'))
                                .is_none_or(|byte| matches!(byte, b'[' | b'{' | b',' | b':')) =>
                    {
                        self.quote = Quote::start(Some(byte));
                    }
                    _ => {}
                }
            }
            cursor += 1;
        }
        None
    }
}

fn lines(source: &str, range: Range<usize>) -> impl Iterator<Item = Range<usize>> + '_ {
    let mut start = range.start;
    std::iter::from_fn(move || {
        if start >= range.end {
            return None;
        }
        let line = &source[start..range.end];
        let end = start + line.find(['\r', '\n']).unwrap_or(line.len());
        let next = end
            + match &source.as_bytes()[end..range.end] {
                [b'\r', b'\n', ..] => 2,
                [b'\r' | b'\n', ..] => 1,
                _ => 0,
            };
        let line = start..end;
        start = next;
        Some(line)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_yaml_comments_disjoint_from_ranges_for_opaque_values() {
        let source = "\u{feff}---\rlabels: # keep\r- draft\r- ready\r...\rBody";
        let frontmatter = range(source).unwrap();
        assert_eq!(
            &source[frontmatter.clone()],
            "---\rlabels: # keep\r- draft\r- ready\r..."
        );
        let entries = entries(source, frontmatter);
        let entry = &entries[0];
        assert_eq!(&source[entry.key.clone()], "labels");
        assert_eq!(&source[entry.value.clone().unwrap()], "- draft\r- ready");
        assert_eq!(&source[entry.comments[0].clone()], "# keep");
        assert_eq!(comment_range(" # standalone"), Some(1..13));
    }

    #[test]
    fn respects_quoted_colons_and_comment_markers() {
        let source = "---\n'a:b': ['draft #1', Ada's Plan] # keep\nstatus: ready\n---";
        let entries = entries(source, range(source).unwrap());
        assert_eq!(entries.len(), 2);
        let entry = &entries[0];
        assert_eq!(&source[entry.key.clone()], "'a:b'");
        assert_eq!(
            &source[entry.value.clone().unwrap()],
            "['draft #1', Ada's Plan]"
        );
        assert_eq!(&source[entry.comments[0].clone()], "# keep");
    }
}
