// One seek at a time. Tauri buffers each protocol response, so even an
// open-ended request must have a bounded body.
const CHUNK: u64 = 2 * 1024 * 1024;

pub fn select(header: Option<&str>, size: u64) -> Option<std::ops::Range<u64>> {
    let range = parse(header.unwrap_or("bytes=0-"), size)?;
    Some(range.start..range.end.min(range.start.saturating_add(CHUNK)))
}

/// The bytes a `Range` header asks for, as far as the file has them.
pub fn parse(header: &str, size: u64) -> Option<std::ops::Range<u64>> {
    let (first, last) = header.strip_prefix("bytes=")?.split_once('-')?;
    let (start, end) = if first.is_empty() {
        (size.saturating_sub(last.parse().ok()?), size)
    } else {
        let start = first.parse::<u64>().ok()?;
        let end = if last.is_empty() {
            size
        } else {
            last.parse::<u64>().ok()?.saturating_add(1).min(size)
        };
        (start, end)
    };
    (start < end).then_some(start..end)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bounded_and_seekable() {
        let size = 80 * 1024 * 1024;
        assert_eq!(select(None, size), Some(0..CHUNK));
        assert_eq!(select(Some("bytes=0-1"), size), Some(0..2));
        assert_eq!(
            select(Some("bytes=70000000-"), size),
            Some(70000000..70000000 + CHUNK)
        );
        assert_eq!(select(Some("bytes=-32"), size), Some(size - 32..size));
        assert_eq!(select(Some("bytes=3-99"), 8), Some(3..8));
        for bad in ["bytes=8-", "bytes=-0", "bytes=4-2", "bytes=0-1,4-5", "bad"] {
            assert!(select(Some(bad), 8).is_none());
        }
    }
}
