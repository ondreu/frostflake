//! Vault-relative paths that every platform can hold. A vault may sync to
//! Windows, which reserves device names, forbids some characters, treats `:`
//! as an alternate data stream, and resolves drive-relative and UNC paths
//! outside the vault. The rules here refuse all of that on every platform,
//! so a name accepted on Linux still opens on Windows and cannot escape it.

use std::fmt;

/// The longest name of one path segment, in UTF-16 code units (the limit of
/// NTFS and of the Windows API).
pub const MAX_SEGMENT_UTF16: usize = 255;

/// Why a vault-relative path is not portable.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PortablePathError {
    /// The path is empty.
    Empty,
    /// The path starts with `/` or `\`, or with a drive letter and a slash.
    Absolute,
    /// The path starts with a drive letter and no slash, such as `C:x`.
    DriveRelative,
    /// The path is a UNC or extended-length path, such as `//server/share`.
    Unc,
    /// A segment is `.` or `..`.
    ParentOrCurrent,
    /// A segment is empty, as in `a//b` or a trailing slash.
    EmptySegment,
    /// The path contains a backslash.
    Backslash,
    /// The path contains a control character (U+0000 to U+001F, or U+007F).
    Control,
    /// A segment contains one of `< > " | ? *`.
    ForbiddenCharacter(char),
    /// A segment contains `:`, which names an alternate data stream on Windows.
    AlternateStream,
    /// A segment is a reserved device name on Windows, such as `CON` or `nul.md`.
    ReservedName(String),
    /// A segment ends with a dot or a space.
    TrailingDotOrSpace,
    /// A segment is longer than [`MAX_SEGMENT_UTF16`] UTF-16 code units.
    TooLong,
}

impl fmt::Display for PortablePathError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => formatter.write_str("the path is empty"),
            Self::Absolute => {
                formatter.write_str("the path is absolute; vault paths are relative to the vault")
            }
            Self::DriveRelative => formatter.write_str(
                "the path starts with a drive letter; Windows reads it relative to that drive",
            ),
            Self::Unc => formatter.write_str(
                "the path is a UNC or extended-length path, which Windows resolves outside the vault",
            ),
            Self::ParentOrCurrent => {
                formatter.write_str("a segment is `.` or `..`; paths must not step out of the vault")
            }
            Self::EmptySegment => {
                formatter.write_str("the path has an empty segment (a double or trailing slash)")
            }
            Self::Backslash => {
                formatter.write_str("the path contains a backslash; use `/` as the separator")
            }
            Self::Control => {
                formatter.write_str("the path contains a control character, which Windows forbids")
            }
            Self::ForbiddenCharacter(character) => write!(
                formatter,
                "the character {character:?} is not allowed in names on Windows (< > \" | ? *)"
            ),
            Self::AlternateStream => formatter.write_str(
                "a segment contains `:`, which Windows reads as an alternate data stream",
            ),
            Self::ReservedName(name) => write!(
                formatter,
                "`{name}` is a reserved device name on Windows (CON, PRN, AUX, NUL, COM0–COM9, LPT0–LPT9)"
            ),
            Self::TrailingDotOrSpace => {
                formatter.write_str("a segment ends with a dot or a space, which Windows strips")
            }
            Self::TooLong => write!(
                formatter,
                "a segment is longer than {MAX_SEGMENT_UTF16} UTF-16 code units"
            ),
        }
    }
}

impl std::error::Error for PortablePathError {}

/// Whether a segment names a reserved Windows device: the part before the
/// first dot, without trailing spaces, compared ASCII-case-insensitively.
/// `COM` and `LPT` also match followed by a superscript digit (U+00B9,
/// U+00B2, U+00B3), which Windows treats as the digits 1 to 3.
pub fn is_reserved_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or_default();
    let stem = stem.trim_end_matches(' ').to_ascii_uppercase();
    if matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) {
        return true;
    }
    let chars: Vec<char> = stem.chars().collect();
    match chars.as_slice() {
        ['C', 'O', 'M', digit] | ['L', 'P', 'T', digit] => {
            digit.is_ascii_digit() || matches!(digit, '¹' | '²' | '³')
        }
        _ => false,
    }
}

/// Checks one path segment: a single name between two `/` separators (or at
/// the start or end of a path). A hidden name such as `.obsidian` is allowed;
/// callers decide about hidden files.
pub fn check_segment(segment: &str) -> Result<(), PortablePathError> {
    if segment.is_empty() {
        return Err(PortablePathError::EmptySegment);
    }
    if segment == "." || segment == ".." {
        return Err(PortablePathError::ParentOrCurrent);
    }
    if segment.contains('\\') {
        return Err(PortablePathError::Backslash);
    }
    if segment.chars().any(|c| c.is_control()) {
        return Err(PortablePathError::Control);
    }
    if segment.contains(':') {
        return Err(PortablePathError::AlternateStream);
    }
    if let Some(forbidden) = segment
        .chars()
        .find(|c| matches!(c, '<' | '>' | '"' | '|' | '?' | '*'))
    {
        return Err(PortablePathError::ForbiddenCharacter(forbidden));
    }
    if segment.ends_with('.') || segment.ends_with(' ') {
        return Err(PortablePathError::TrailingDotOrSpace);
    }
    if is_reserved_name(segment) {
        return Err(PortablePathError::ReservedName(segment.to_owned()));
    }
    if segment.encode_utf16().count() > MAX_SEGMENT_UTF16 {
        return Err(PortablePathError::TooLong);
    }
    Ok(())
}

/// Checks a `/`-separated vault-relative path: relative, with no drive,
/// UNC, or absolute prefix, and every segment passing [`check_segment`].
pub fn check_relative_path(path: &str) -> Result<(), PortablePathError> {
    if path.is_empty() {
        return Err(PortablePathError::Empty);
    }
    if path.starts_with("//")
        || path.starts_with("\\\\")
        || path.starts_with("/\\")
        || path.starts_with("\\/")
    {
        return Err(PortablePathError::Unc);
    }
    if path.starts_with('/') || path.starts_with('\\') {
        return Err(PortablePathError::Absolute);
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return match bytes.get(2) {
            Some(b'/' | b'\\') => Err(PortablePathError::Absolute),
            _ => Err(PortablePathError::DriveRelative),
        };
    }
    path.split('/').try_for_each(check_segment)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn segment_error(segment: &str) -> PortablePathError {
        check_segment(segment).expect_err(segment)
    }

    fn path_error(path: &str) -> PortablePathError {
        check_relative_path(path).expect_err(path)
    }

    #[test]
    fn reserved_names_match_windows_devices_only() {
        for name in [
            "CON",
            "con.md",
            "Nul.tar.gz",
            "COM1",
            "lpt9.txt",
            "CON .md",
            "AUX.",
            "com¹.md",
            "conin$.md",
            "PRN",
            "COM0",
            "LPT²",
            "lpt³.md",
            "LPT9",
        ] {
            assert!(is_reserved_name(name), "{name}");
        }
        for name in [
            "CONSOLE.md",
            "com10.md",
            "nul_.md",
            "aux-notes.md",
            "LPT.md",
            "COM.md",
            "xcon.md",
            ".con",
            "COM⁴.md",
            "",
        ] {
            assert!(!is_reserved_name(name), "{name}");
        }
    }

    #[test]
    fn segments_report_each_rule_in_order() {
        assert_eq!(segment_error(""), PortablePathError::EmptySegment);
        assert_eq!(segment_error("."), PortablePathError::ParentOrCurrent);
        assert_eq!(segment_error(".."), PortablePathError::ParentOrCurrent);
        assert_eq!(segment_error("a\\b"), PortablePathError::Backslash);
        assert_eq!(segment_error("a\u{0}b"), PortablePathError::Control);
        assert_eq!(segment_error("a\u{1f}"), PortablePathError::Control);
        assert_eq!(segment_error("a\u{7f}"), PortablePathError::Control);
        assert_eq!(
            segment_error("note.md:stream"),
            PortablePathError::AlternateStream
        );
        assert_eq!(segment_error("a:b"), PortablePathError::AlternateStream);
        for c in ['<', '>', '"', '|', '?', '*'] {
            assert_eq!(
                segment_error(&format!("a{c}b")),
                PortablePathError::ForbiddenCharacter(c)
            );
        }
        assert_eq!(
            segment_error("note."),
            PortablePathError::TrailingDotOrSpace
        );
        assert_eq!(
            segment_error("note "),
            PortablePathError::TrailingDotOrSpace
        );
        assert_eq!(
            segment_error("CON"),
            PortablePathError::ReservedName("CON".into())
        );
        assert_eq!(
            segment_error("nul.md"),
            PortablePathError::ReservedName("nul.md".into())
        );
        assert_eq!(segment_error(&"a".repeat(256)), PortablePathError::TooLong);
        // A forbidden character wins over a trailing dot, and a reserved
        // name is reported before a length problem.
        assert_eq!(
            segment_error("a?."),
            PortablePathError::ForbiddenCharacter('?')
        );
    }

    #[test]
    fn accepted_segments() {
        for segment in [
            "Notes",
            "Plan.md",
            "Café",
            "a b",
            "日本",
            "😀.md",
            ".obsidian",
            "CONSOLE.md",
            "com10.md",
            "nul_.md",
            "xcon.md",
        ] {
            assert_eq!(check_segment(segment), Ok(()), "{segment}");
        }
    }

    #[test]
    fn segment_length_counts_utf16_units() {
        let at_limit = "a".repeat(MAX_SEGMENT_UTF16);
        assert_eq!(check_segment(&at_limit), Ok(()));
        let over = "a".repeat(MAX_SEGMENT_UTF16 + 1);
        assert_eq!(check_segment(&over), Err(PortablePathError::TooLong));
        // Each emoji is two UTF-16 code units: 127 emoji make 254, plus one
        // more unit makes 255 (accepted); 128 emoji make 256 (refused).
        let emoji = "😀".repeat(127) + "a";
        assert_eq!(emoji.encode_utf16().count(), 255);
        assert_eq!(check_segment(&emoji), Ok(()));
        let too_many = "😀".repeat(128);
        assert_eq!(too_many.encode_utf16().count(), 256);
        assert_eq!(check_segment(&too_many), Err(PortablePathError::TooLong));
    }

    #[test]
    fn relative_paths_are_accepted() {
        for path in [
            "Notes/Plan.md",
            "Notes",
            "Café/Résumé.md",
            "a b/c.md",
            "日本/ノート.md",
            ".obsidian/app.json",
        ] {
            assert_eq!(check_relative_path(path), Ok(()), "{path}");
        }
    }

    #[test]
    fn prefixes_that_leave_the_vault_are_refused() {
        assert_eq!(path_error(""), PortablePathError::Empty);
        for path in ["/x", "\\x", "C:/x", "C:\\x", "c:\\x"] {
            assert_eq!(path_error(path), PortablePathError::Absolute, "{path}");
        }
        for path in ["C:x", "c:", "Z:x.md"] {
            assert_eq!(path_error(path), PortablePathError::DriveRelative, "{path}");
        }
        for path in [
            "//server/share",
            "\\\\server\\share",
            "\\\\?\\C:\\x",
            "//?/x",
            "/\\server",
            "\\/server",
        ] {
            assert_eq!(path_error(path), PortablePathError::Unc, "{path}");
        }
    }

    #[test]
    fn path_segments_are_checked_in_turn() {
        assert_eq!(path_error("."), PortablePathError::ParentOrCurrent);
        assert_eq!(path_error("a/../b"), PortablePathError::ParentOrCurrent);
        assert_eq!(path_error("a//b"), PortablePathError::EmptySegment);
        assert_eq!(path_error("a/"), PortablePathError::EmptySegment);
        assert_eq!(path_error("a\\b"), PortablePathError::Backslash);
        assert_eq!(path_error("a/b\u{0}"), PortablePathError::Control);
        assert_eq!(path_error("a/b:c"), PortablePathError::AlternateStream);
        assert_eq!(
            path_error("Attachments/nul.txt"),
            PortablePathError::ReservedName("nul.txt".into())
        );
        assert_eq!(
            path_error("Attachments/a b.pdf:Zone.Identifier"),
            PortablePathError::AlternateStream
        );
    }

    #[test]
    fn every_error_has_an_english_message() {
        let cases = [
            PortablePathError::Empty,
            PortablePathError::Absolute,
            PortablePathError::DriveRelative,
            PortablePathError::Unc,
            PortablePathError::ParentOrCurrent,
            PortablePathError::EmptySegment,
            PortablePathError::Backslash,
            PortablePathError::Control,
            PortablePathError::ForbiddenCharacter('?'),
            PortablePathError::AlternateStream,
            PortablePathError::ReservedName("nul.md".into()),
            PortablePathError::TrailingDotOrSpace,
            PortablePathError::TooLong,
        ];
        for error in &cases {
            assert!(!error.to_string().is_empty(), "{error:?}");
        }
        let reserved = PortablePathError::ReservedName("nul.md".into()).to_string();
        assert!(reserved.starts_with("`nul.md` is a reserved device name on Windows"));
    }
}
