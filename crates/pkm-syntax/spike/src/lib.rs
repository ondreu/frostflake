use pulldown_cmark::{Event, Options, Parser, TagEnd};
use std::ops::Range;

pub fn events(source: &str) -> impl Iterator<Item = (Event<'_>, Range<usize>)> {
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_GFM
        | Options::ENABLE_FOOTNOTES
        | Options::ENABLE_MATH
        | Options::ENABLE_WIKILINKS;
    Parser::new_ext(source, options).into_offset_iter()
}

const DEPTH_LIMIT: usize = 128;
const RECORD_LIMIT: usize = 1_000_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Kind {
    Open(TagEnd),
    Close,
    Text,
    Code,
    Math,
    Html,
    Footnote,
    Rule,
    Task,
    Whitespace,
    LineEnding,
    Punctuation,
    Trivia,
    Fallback,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Record {
    kind: Kind,
    start: u32,
    end: u32,
}

impl Record {
    fn new(kind: Kind, range: Range<usize>) -> Self {
        Self {
            kind,
            start: range.start as u32,
            end: range.end as u32,
        }
    }
}

fn gaps(records: &mut Vec<Record>, source: &str, from: usize, to: usize) {
    let bytes = source.as_bytes();
    let mut at = from;
    while at < to {
        let start = at;
        let kind = match bytes[at] {
            b'\r' | b'\n' => {
                if bytes[at] == b'\r' && at + 1 < to && bytes[at + 1] == b'\n' {
                    at += 1;
                }
                Kind::LineEnding
            }
            b' ' | b'\t' => {
                while at + 1 < to && matches!(bytes[at + 1], b' ' | b'\t') {
                    at += 1;
                }
                Kind::Whitespace
            }
            b'>' | b'|' | b'\x60' | b'~' | b'*' | b'_' | b'#' | b'\\' | b'-' | b'+' | b'=' => {
                Kind::Punctuation
            }
            _ => {
                while at + 1 < to && !source.is_char_boundary(at + 1) {
                    at += 1;
                }
                Kind::Trivia
            }
        };
        at += 1;
        records.push(Record::new(kind, start..at));
    }
}

// Project the offset stream as supplied. Gaps are lexical only: punctuation
// can be a table delimiter, escape, reference syntax, or literal content.
fn project(source: &str) -> Result<(Vec<Record>, bool), &'static str> {
    if source.len() > u32::MAX as usize {
        return Err("unrepresentable input");
    }
    let mut records = Vec::new();
    let mut parents: Vec<_> = std::iter::once(0..source.len()).collect();
    let mut cursor = 0;
    let mut skipped = 0;
    let mut limited = false;

    for (event, range) in events(source) {
        if records.len() >= RECORD_LIMIT {
            return Ok((vec![Record::new(Kind::Fallback, 0..source.len())], true));
        }
        if skipped > 0 {
            match event {
                Event::Start(_) => skipped += 1,
                Event::End(_) => skipped -= 1,
                _ => {}
            }
            continue;
        }
        if !source.is_char_boundary(range.start) || !source.is_char_boundary(range.end) {
            return Err("range is not on UTF-8 boundaries");
        }
        if matches!(event, Event::End(_)) {
            if parents.len() == 1 || parents.pop().as_ref() != Some(&range) {
                return Err("unmatched end event");
            }
            gaps(&mut records, source, cursor, range.end);
            cursor = range.end;
            records.push(Record::new(Kind::Close, range));
            continue;
        }
        let parent = parents.last().unwrap();
        if range.start < cursor || range.end > parent.end || range.start > range.end {
            return Err("overlapping or inverted range");
        }
        gaps(&mut records, source, cursor, range.start);
        cursor = range.start;
        let kind = match event {
            Event::Start(tag) => {
                if parents.len() <= DEPTH_LIMIT {
                    parents.push(range.clone());
                    records.push(Record::new(Kind::Open(tag.to_end()), range));
                    continue;
                }
                limited = true;
                skipped = 1;
                Kind::Fallback
            }
            Event::End(_) => unreachable!(),
            Event::Text(_) => Kind::Text,
            Event::Code(_) => Kind::Code,
            Event::InlineMath(_) | Event::DisplayMath(_) => Kind::Math,
            Event::Html(_) | Event::InlineHtml(_) => Kind::Html,
            Event::FootnoteReference(_) => Kind::Footnote,
            Event::SoftBreak | Event::HardBreak => {
                gaps(&mut records, source, range.start, range.end);
                cursor = range.end;
                continue;
            }
            Event::Rule => Kind::Rule,
            Event::TaskListMarker(_) => Kind::Task,
        };
        cursor = range.end;
        records.push(Record::new(kind, range));
    }
    if parents.len() != 1 {
        return Err("unclosed start event");
    }
    gaps(&mut records, source, cursor, source.len());
    if records.len() > RECORD_LIMIT {
        return Ok((vec![Record::new(Kind::Fallback, 0..source.len())], true));
    }
    Ok((records, limited))
}

// FNV-1a over the probe's record kinds and little-endian offsets. The explicit
// kind encoding is independent of Rust's enum representation and target.
fn digest(records: &[Record]) -> u64 {
    let mut hash = 0xcbf29ce484222325_u64;
    for record in records {
        let kind = match record.kind {
            Kind::Open(end) => match end {
                TagEnd::Paragraph => 0,
                TagEnd::Heading(_) => 1,
                TagEnd::BlockQuote(_) => 2,
                TagEnd::CodeBlock => 3,
                TagEnd::HtmlBlock => 4,
                TagEnd::List(_) => 5,
                TagEnd::Item => 6,
                TagEnd::FootnoteDefinition => 7,
                TagEnd::DefinitionList => 8,
                TagEnd::DefinitionListTitle => 9,
                TagEnd::DefinitionListDefinition => 10,
                TagEnd::Table => 11,
                TagEnd::TableHead => 12,
                TagEnd::TableRow => 13,
                TagEnd::TableCell => 14,
                TagEnd::Emphasis => 15,
                TagEnd::Strong => 16,
                TagEnd::Strikethrough => 17,
                TagEnd::Superscript => 18,
                TagEnd::Subscript => 19,
                TagEnd::Link => 20,
                TagEnd::Image => 21,
                TagEnd::MetadataBlock(_) => 22,
            },
            Kind::Close => 23,
            Kind::Text => 24,
            Kind::Code => 25,
            Kind::Math => 26,
            Kind::Html => 27,
            Kind::Footnote => 28,
            Kind::Rule => 29,
            Kind::Task => 30,
            Kind::Whitespace => 31,
            Kind::LineEnding => 32,
            Kind::Punctuation => 33,
            Kind::Trivia => 34,
            Kind::Fallback => 35,
        };
        for byte in [kind]
            .into_iter()
            .chain(record.start.to_le_bytes())
            .chain(record.end.to_le_bytes())
        {
            hash = (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3);
        }
    }
    hash
}

pub fn fingerprint(source: &str) -> Result<(u64, usize, bool), &'static str> {
    let (records, limited) = project(source)?;
    Ok((digest(&records), records.len(), limited))
}

#[cfg(target_arch = "wasm32")]
mod wasm {
    #[unsafe(no_mangle)]
    pub extern "C" fn spike_alloc(len: usize) -> *mut u8 {
        Box::into_raw(vec![0u8; len].into_boxed_slice()).cast()
    }

    /// # Safety
    /// The pointer and length must come from spike_alloc and remain live.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn spike_fingerprint(ptr: *const u8, len: usize) -> u64 {
        let bytes = unsafe { std::slice::from_raw_parts(ptr, len) };
        let source = std::str::from_utf8(bytes).unwrap();
        super::fingerprint(source).unwrap().0
    }

    /// # Safety
    /// The pointer and length must come from spike_alloc. Free each allocation once.
    #[unsafe(no_mangle)]
    pub unsafe extern "C" fn spike_free(ptr: *mut u8, len: usize) {
        drop(unsafe { Box::from_raw(std::ptr::slice_from_raw_parts_mut(ptr, len)) });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use pulldown_cmark::{LinkType, Tag};

    #[test]
    fn corpus_offsets_tile_source() {
        let corpus = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("corpus");
        for entry in corpus.read_dir().unwrap() {
            let path = entry.unwrap().path();
            let source = std::fs::read_to_string(&path).unwrap();
            let (records, limited) = project(&source).unwrap();
            assert!(!limited, "{}", path.display());
            let mut cursor = 0;
            let mut recovered = String::new();
            for record in records {
                if matches!(record.kind, Kind::Open(_) | Kind::Close) {
                    continue;
                }
                let range = record.start as usize..record.end as usize;
                assert_eq!(cursor, range.start, "{}", path.display());
                recovered.push_str(&source[range.clone()]);
                cursor = range.end;
            }
            assert_eq!(recovered, source, "{}", path.display());
        }
    }

    #[test]
    fn block_delimiters_do_not_hide_reference_definitions() {
        for (source, destination) in [
            (include_str!("../corpus/comment-reference.md"), "/hidden"),
            (include_str!("../corpus/math-block.md"), "/math"),
        ] {
            assert!(events(source).any(|(event, range)| {
                matches!(event, Event::Start(Tag::Heading { .. })) && range.start == 3
            }));
            assert!(events(source).any(|(event, range)| {
                matches!(event, Event::Start(Tag::Link { link_type: LinkType::Reference, dest_url, .. })
                    if dest_url.as_ref() == destination)
                    && range == (42..58)
            }));
        }
        // Once the opaque block is removed, pulldown's interpretation of the
        // source outside it changes. Dropping events inside the block cannot
        // undo the reference resolution.
        assert!(
            !events("[Visible][route]\n")
                .any(|(event, _)| { matches!(event, Event::Start(Tag::Link { .. })) })
        );
    }

    #[test]
    fn comment_closer_and_visible_heading_are_both_code_content() {
        let source = include_str!("../corpus/comment-fence.md");
        let trace: Vec<_> = events(source).collect();
        assert!(trace.iter().any(|(event, range)| {
            matches!(event, Event::Text(_))
                && range == &(11..33)
                && &source[range.clone()] == "%%\n\n# Visible heading\n"
        }));
        assert!(
            !trace
                .iter()
                .any(|(event, _)| matches!(event, Event::Start(Tag::Heading { .. })))
        );
        assert!(
            events("# Visible heading\n")
                .any(|(event, _)| { matches!(event, Event::Start(Tag::Heading { .. })) })
        );
    }

    #[test]
    fn lossless_ranges_include_normalized_and_omitted_bytes() {
        let source = include_str!("../corpus/inline.md");
        let trace: Vec<_> = events(source).collect();
        assert!(trace.iter().any(|(event, range)| {
            matches!(event, Event::Text(text) if text.as_ref() == "&") && range == &(147..152)
        }));
        assert!(trace.iter().all(|(event, range)| {
            matches!(event, Event::Start(_) | Event::End(_)) || !range.contains(&161)
        }));
        let table = include_str!("../corpus/table-html.md");
        let trace: Vec<_> = events(table).collect();
        assert!(trace.iter().any(|(event, range)| {
            matches!(event, Event::Code(code) if code.as_ref() == "x|y") && range == &(45..51)
        }));
        assert!(trace.iter().any(|(event, range)| {
            matches!(event, Event::Start(Tag::TableCell)) && range == &(71..71)
        }));
    }

    #[test]
    fn inline_probe_uses_only_unclaimed_text() {
        let source = include_str!("../corpus/precedence.md");
        let mut opaque_depth = 0;
        let mut candidates = Vec::new();
        for (event, range) in events(source) {
            match event {
                Event::Start(
                    Tag::CodeBlock(_) | Tag::HtmlBlock | Tag::Link { .. } | Tag::Image { .. },
                ) => {
                    opaque_depth += 1;
                }
                Event::End(
                    TagEnd::CodeBlock | TagEnd::HtmlBlock | TagEnd::Link | TagEnd::Image,
                ) => {
                    opaque_depth -= 1;
                }
                Event::Text(_) if opaque_depth == 0 => candidates.push(&source[range]),
                _ => {}
            }
        }
        let comments: Vec<_> = candidates
            .iter()
            .filter(|text| text.contains("%%"))
            .collect();
        assert_eq!(comments, [&" and %% a comment %%."]);
        assert!(candidates.iter().any(|text| text.contains("#topic")));
    }

    #[test]
    fn depth_and_record_limits_fall_back() {
        let source = format!("{}Text\n", "> ".repeat(256));
        let (records, limited) = project(&source).unwrap();
        assert!(limited);
        assert!(
            records
                .iter()
                .any(|record| record.kind == Kind::Fallback && record.start > 0)
        );
        let source = "\n".repeat(RECORD_LIMIT + 1);
        let (records, limited) = project(&source).unwrap();
        assert!(limited);
        assert_eq!(records, [Record::new(Kind::Fallback, 0..source.len())]);
    }
}
