use std::ops::Range;

use comrak::{Arena, Options, parse_document};

/// Recover definitions from bytes comrak removed while finalizing a paragraph.
/// Call only on gaps of block containers. Inline gaps also contain unparsed
/// markup, and opaque blocks must never produce reference definitions.
pub(super) fn scan(source: &str, gap: Range<usize>, options: &Options<'_>) -> Vec<Range<usize>> {
    let source = &source[gap.clone()];
    if !source.contains('[') {
        return Vec::new();
    }

    let mut definitions = Vec::new();
    let mut candidate = None;
    let mut fragment = String::new();
    let mut offset = gap.start;
    let mut lines = source.split_inclusive(['\r', '\n']).peekable();
    while let Some(line) = lines.next() {
        let start = offset;
        offset += line.len();
        if line.ends_with('\r') && lines.peek() == Some(&"\n") {
            lines.next();
            offset += 1;
        }
        let line = line.trim_end_matches(['\r', '\n']);
        let content = strip_layout(line);
        if content.starts_with('[') || content.is_empty() {
            confirm(&fragment, candidate.take(), options, &mut definitions);
            fragment.clear();
        }
        if content.starts_with('[') {
            candidate = Some(start + line.len() - content.len()..start + line.len());
        }
        if let Some(range) = &mut candidate {
            fragment.push_str(content);
            fragment.push('\n');
            range.end = start + line.len();
        }
    }
    confirm(&fragment, candidate, options, &mut definitions);
    definitions
}

fn strip_layout(mut line: &str) -> &str {
    loop {
        line = line.trim_start_matches([' ', '\t']);
        match line.strip_prefix('>') {
            Some(rest) => line = rest,
            None => return line,
        }
    }
}

fn confirm(
    fragment: &str,
    candidate: Option<Range<usize>>,
    options: &Options<'_>,
    definitions: &mut Vec<Range<usize>>,
) {
    if let Some(range) = candidate
        && fragment.contains("]:")
        && parse_document(&Arena::new(), fragment, options)
            .first_child()
            .is_none()
    {
        definitions.push(range);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovers_omitted_definitions_in_order_with_their_source_bytes() {
        let source = "> [map]: /public\r\n> [plan]:\r\n>   /next\r\n>\r\n";
        let ranges = scan(source, 0..source.len(), &Options::default());
        let definitions: Vec<_> = ranges.into_iter().map(|range| &source[range]).collect();
        assert_eq!(definitions, ["[map]: /public", "[plan]:\r\n>   /next"]);
    }

    #[test]
    fn does_not_invent_invalid_definitions() {
        let source = "[map]: /public unquoted-title\n";
        assert!(scan(source, 0..source.len(), &Options::default()).is_empty());
    }
}
