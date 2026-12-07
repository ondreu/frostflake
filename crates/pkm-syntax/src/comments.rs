use comrak::nodes::NodeValue;
use comrak::{Arena, Options, parse_document};

use crate::projection::Lines;

// Treat a multiline inline comment as a single logical inline token during
// the block pass. The rewritten input has exactly the same byte offsets.
pub(crate) fn repair(source: &str, options: &Options<'_>) -> Option<String> {
    let arena = Arena::new();
    let root = parse_document(&arena, source, options);
    let lines = Lines::new(source);
    let mut rewritten = None;
    let mut consumed = 0;
    for node in root.descendants() {
        let data = node.data();
        if !matches!(&data.value, NodeValue::Text(_)) {
            continue;
        }
        let Some(range) = lines.range(data.sourcepos) else {
            continue;
        };
        let Some(text) = source.get(range.clone()) else {
            continue;
        };
        for (start, _) in text.match_indices("%%") {
            let start = range.start + start;
            if start < consumed || start > 0 && source.as_bytes()[start - 1] == b'\\' {
                continue;
            }
            let rest = &source[start + 2..];
            let Some(close) = rest.find("%%") else {
                return rewritten
                    .map(|bytes| String::from_utf8(bytes).expect("ASCII comment mask"));
            };
            let body = &rest[..close];
            if body.contains(['\n', '\r']) {
                consumed = start + 2 + close + 2;
                let bytes = rewritten.get_or_insert_with(|| source.as_bytes().to_vec());
                bytes[start + 2..consumed - 2].fill(b' ');
            }
        }
    }
    rewritten.map(|bytes| String::from_utf8(bytes).expect("ASCII comment mask"))
}
