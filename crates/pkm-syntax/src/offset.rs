//! Mapping between UTF-16 editor positions in the visible text and UTF-8
//! byte offsets in the raw source. CRLF is one visible character; a BOM is
//! one character; an offset inside a surrogate pair, a UTF-8 sequence, or a
//! CRLF pair is refused.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OffsetError {
    /// The offset splits a surrogate pair, a UTF-8 sequence, or a CRLF pair.
    InvalidOffset,
    /// The offset is past the end of the text.
    OutOfBounds,
}

impl OffsetError {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvalidOffset => "invalid_offset",
            Self::OutOfBounds => "out_of_bounds",
        }
    }
}

/// The byte offset of the UTF-16 offset `utf16` in the visible text.
pub fn byte_at(source: &str, utf16: usize) -> Result<usize, OffsetError> {
    // A byte loop, not a char decode: the editor calls this per keystroke
    // on notes of hundreds of kilobytes. A UTF-8 lead byte gives the
    // character's length; four-byte characters are two UTF-16 units.
    let bytes = source.as_bytes();
    let mut units = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        if units == utf16 {
            return Ok(index);
        }
        let byte = bytes[index];
        let (length, width) = match byte {
            b'\r' if bytes.get(index + 1) == Some(&b'\n') => (2, 1),
            0x00..=0x7f => (1, 1),
            0xc0..=0xdf => (2, 1),
            0xe0..=0xef => (3, 1),
            _ => (4, 2),
        };
        if utf16 < units + width {
            return Err(OffsetError::InvalidOffset);
        }
        units += width;
        index += length;
    }
    if units == utf16 {
        Ok(bytes.len())
    } else {
        Err(OffsetError::OutOfBounds)
    }
}

/// The UTF-16 offset in the visible text of the byte offset `byte`.
pub fn utf16_at(source: &str, byte: usize) -> Result<usize, OffsetError> {
    if byte > source.len() {
        return Err(OffsetError::OutOfBounds);
    }
    if !source.is_char_boundary(byte) {
        return Err(OffsetError::InvalidOffset);
    }
    let bytes = source.as_bytes();
    let mut units = 0usize;
    let mut index = 0usize;
    while index < byte {
        if bytes[index] == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
            if byte == index + 1 {
                return Err(OffsetError::InvalidOffset);
            }
            units += 1;
            index += 2;
            continue;
        }
        let character = source[index..]
            .chars()
            .next()
            .ok_or(OffsetError::InvalidOffset)?;
        units += character.len_utf16();
        index += character.len_utf8();
    }
    if index == byte {
        Ok(units)
    } else {
        Err(OffsetError::InvalidOffset)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    /// Every UTF-16 offset that is not inside a surrogate pair.
    fn valid_offsets(source: &str) -> Vec<usize> {
        let bytes = source.as_bytes();
        let mut offsets = vec![0];
        let mut units = 0;
        let mut index = 0;
        while index < bytes.len() {
            let width = if bytes[index] == b'\r' && bytes.get(index + 1) == Some(&b'\n') {
                index += 2;
                1
            } else {
                let character = source[index..].chars().next().unwrap();
                index += character.len_utf8();
                if character.len_utf16() == 2 {
                    // The middle of a pair is not a valid editor offset.
                    units += 2;
                    offsets.push(units);
                    continue;
                }
                1
            };
            units += width;
            offsets.push(units);
        }
        offsets
    }

    fn piece() -> impl Strategy<Value = &'static str> {
        prop::sample::select(vec![
            "a",
            "Z",
            "ř",
            "ě",
            " ",
            "\n",
            "\r\n",
            "👩",
            "🧑‍🚀",
            "\u{feff}",
            "é",
        ])
    }

    proptest! {
        #![proptest_config(ProptestConfig { cases: 256, ..ProptestConfig::default() })]

        #[test]
        fn utf16_and_byte_offsets_round_trip(pieces in proptest::collection::vec(piece(), 0..24)) {
            let source: String = pieces.concat();
            for offset in valid_offsets(&source) {
                let byte = byte_at(&source, offset).unwrap();
                prop_assert_eq!(utf16_at(&source, byte).unwrap(), offset, "{:?}", source);
            }
        }
    }

    #[test]
    fn surrogate_pairs_are_one_unit_and_refuse_the_middle() {
        let source = "a👩b";
        assert_eq!(byte_at(source, 1), Ok(1));
        assert_eq!(byte_at(source, 3), Ok(5));
        assert_eq!(utf16_at(source, 5), Ok(3));
        assert_eq!(byte_at(source, 2), Err(OffsetError::InvalidOffset));
        assert_eq!(utf16_at(source, 2), Err(OffsetError::InvalidOffset));
        assert_eq!(utf16_at(source, 3), Err(OffsetError::InvalidOffset));
    }

    #[test]
    fn crlf_is_one_visible_character_and_bom_is_one() {
        let source = "\u{feff}a\r\nb";
        assert_eq!(byte_at(source, 0), Ok(0));
        assert_eq!(byte_at(source, 1), Ok(3));
        assert_eq!(byte_at(source, 2), Ok(4));
        assert_eq!(byte_at(source, 3), Ok(6));
        assert_eq!(utf16_at(source, 5), Err(OffsetError::InvalidOffset));
        assert_eq!(utf16_at(source, 6), Ok(3));
        assert_eq!(byte_at(source, 5), Err(OffsetError::OutOfBounds));
        assert_eq!(utf16_at(source, 8), Err(OffsetError::OutOfBounds));
    }

    #[test]
    fn czech_text_round_trips() {
        let source = "Příliš žluťoučký kůň\r\núpěl ďábelské ódy.";
        for offset in valid_offsets(source) {
            let byte = byte_at(source, offset).unwrap();
            assert_eq!(utf16_at(source, byte), Ok(offset));
        }
    }
}
