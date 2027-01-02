//! Lossless selectors and state operations for HTML artifacts.
//!
//! Selectors are byte based so callers cannot accidentally update a nearby
//! fence after a note changed. Every returned patch is relative to the
//! complete note source, including for inline artifacts.

use crate::{
    Revision,
    artifact_state::{self, Record, StateError},
    transaction::Patch,
};
use serde::{Deserialize, Serialize};

/// Maximum stored source of one HTML artifact, including host-managed state.
pub const MAX_ARTIFACT_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Selection {
    File,
    Inline {
        #[serde(rename = "fenceStartByte")]
        fence_start_byte: usize,
    },
}

/// A state edit request shared by native and WebAssembly hosts.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum StateEdit {
    Append {
        record: Record,
    },
    Replace {
        #[serde(rename = "expectedStateRevision")]
        expected_state_revision: String,
        records: Vec<Record>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct InlineArtifact {
    pub fence_start_byte: usize,
    pub fence_end_byte: usize,
    pub body_start_byte: usize,
    pub body_end_byte: usize,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// HTML with the host-managed data section omitted.
    pub source: String,
    /// Byte length of the selected artifact as stored, including its state.
    pub byte_len: usize,
    pub trust_revision: String,
    pub state_revision: Option<String>,
    pub records: Vec<Record>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ArtifactError {
    NotFound,
    InvalidFence,
    InvalidHtml,
    State(StateError),
    InvalidLine,
    TooLarge,
}

impl std::fmt::Display for ArtifactError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::NotFound => "no artifact starts at this place in the file",
            Self::InvalidFence => "the artifact's code fence is not complete",
            Self::InvalidHtml => "the artifact is not a complete HTML document",
            Self::InvalidLine => "one line that is not empty, of at most 16 KiB, is needed",
            Self::TooLarge => "the artifact is larger than the limit",
            Self::State(StateError::InvalidSection) => "the artifact's state section is not valid",
            Self::State(StateError::InvalidRecord) => "the record is not valid",
            Self::State(StateError::DuplicateId) => "there is already a record with this id",
            Self::State(StateError::StateFull) => "the artifact's state is full",
            Self::State(StateError::StateConflict) => {
                "the record changed since it was read; read it again"
            }
        })
    }
}

impl ArtifactError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotFound => "artifact_not_found",
            Self::InvalidFence | Self::InvalidHtml => "invalid_artifact",
            Self::InvalidLine => "invalid_daily_line",
            Self::TooLarge => "too_large",
            Self::State(StateError::InvalidSection) => "invalid_state_section",
            Self::State(StateError::InvalidRecord) => "invalid_record",
            Self::State(StateError::DuplicateId) => "duplicate_record_id",
            Self::State(StateError::StateFull) => "state_full",
            Self::State(StateError::StateConflict) => "state_conflict",
        }
    }
}

/// Plan appending one non-empty line to a daily note. The insertion point is
/// EOF; all existing note bytes remain unchanged. The source's line ending is
/// preserved (LF unless the note uses CRLF).
pub fn plan_daily_append(source: &str, line: &str) -> Result<Patch, ArtifactError> {
    if line.trim().is_empty() || line.contains(['\n', '\r']) || line.len() > 16 * 1024 {
        return Err(ArtifactError::InvalidLine);
    }
    Ok(plan_append(source, line))
}

/// The same for text of any length, which the caller knows not to be empty:
/// its line endings become those of the note.
pub fn plan_append(source: &str, text: &str) -> Patch {
    let eol = if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let text = text.lines().collect::<Vec<_>>().join(eol);
    let first = text.lines().next().unwrap_or_default();
    let last = source.lines().next_back().unwrap_or_default();
    let ended = source.is_empty() || source.ends_with('\n');
    // Markdown joins a line to the paragraph or list item right above it, so
    // a line of its own needs an empty line there. An item after an item is
    // the same list.
    let apart = !last.trim().is_empty() && !(is_list_item(last) && is_list_item(first));
    let prefix = format!(
        "{}{}",
        if ended { "" } else { eol },
        if apart { eol } else { "" }
    );
    Patch {
        start_byte: source.len(),
        end_byte: source.len(),
        replacement: format!("{prefix}{text}{eol}"),
    }
}

/// Whether a line starts a bulleted or numbered list item.
fn is_list_item(line: &str) -> bool {
    let line = line.trim_start();
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    let rest = match digits {
        0 => line.strip_prefix(['-', '*', '+']),
        1..=9 => line[digits..].strip_prefix(['.', ')']),
        _ => None,
    };
    rest.is_some_and(|rest| rest.starts_with([' ', '\t']))
}

impl From<StateError> for ArtifactError {
    fn from(value: StateError) -> Self {
        Self::State(value)
    }
}

/// Locate an HTML artifact fence by the exact byte offset of its opening
/// fence line. This intentionally rejects non-HTML artifact types.
pub fn locate_inline(
    source: &str,
    fence_start_byte: usize,
) -> Result<InlineArtifact, ArtifactError> {
    if !source.is_char_boundary(fence_start_byte) {
        return Err(ArtifactError::NotFound);
    }
    let raw_line = source[..fence_start_byte].rfind('\n').map_or(0, |i| i + 1);
    let line = if raw_line == 0 && source.starts_with('\u{feff}') {
        '\u{feff}'.len_utf8()
    } else {
        raw_line
    };
    let header = source[line..]
        .split_inclusive('\n')
        .next()
        .ok_or(ArtifactError::NotFound)?;
    let trimmed = header.trim_start_matches(' ');
    let indent = header.len() - trimmed.len();
    let marker_start = line + indent;
    let fence_block = crate::blocks::blocks(source)
        .into_iter()
        .find(|block| {
            block.kind == crate::blocks::BlockKind::Fence
                && (raw_line..=marker_start).contains(&block.start)
                && [raw_line, line, marker_start, block.content_start].contains(&fence_start_byte)
        })
        .ok_or(ArtifactError::NotFound)?;
    let mark = trimmed
        .as_bytes()
        .first()
        .copied()
        .ok_or(ArtifactError::InvalidFence)?;
    let count = trimmed.bytes().take_while(|&byte| byte == mark).count();
    let info = trimmed[count..].trim();
    let mut words = info.split_whitespace();
    let first = words.next().unwrap_or("");
    let valid_kind = words
        .next()
        .is_none_or(|value| value == "html" || value.contains('='));
    if indent > 3
        || !matches!(mark, b'`' | b'~')
        || count < 3
        || !valid_kind
        || !matches!(first, "artifact" | "artefact")
        || (mark == b'`' && info.contains('`'))
    {
        return Err(ArtifactError::InvalidFence);
    }

    let body_start = line + header.len();
    let body = source
        .get(body_start..fence_block.end)
        .ok_or(ArtifactError::InvalidFence)?;
    let mut offset = body_start;
    for raw in body.split_inclusive('\n') {
        let trimmed = raw.trim_start_matches(' ');
        let indent = raw.len() - trimmed.len();
        let run = trimmed.bytes().take_while(|&byte| byte == mark).count();
        if indent <= 3 && run >= count && trimmed[run..].trim().is_empty() {
            return Ok(InlineArtifact {
                fence_start_byte: line,
                fence_end_byte: offset + raw.len(),
                body_start_byte: body_start,
                body_end_byte: offset,
            });
        }
        offset += raw.len();
    }
    Err(ArtifactError::InvalidFence)
}

fn selected_range(
    source: &str,
    selection: &Selection,
) -> Result<std::ops::Range<usize>, ArtifactError> {
    match selection {
        Selection::File => Ok(0..source.len()),
        Selection::Inline { fence_start_byte } => {
            let fence = locate_inline(source, *fence_start_byte)?;
            Ok(fence.body_start_byte..fence.body_end_byte)
        }
    }
}

/// Read state and produce the stable trust input (source without state).
pub fn snapshot(source: &str, selection: &Selection) -> Result<Snapshot, ArtifactError> {
    let range = selected_range(source, selection)?;
    let html = &source[range];
    let byte_len = html.len();
    if byte_len > MAX_ARTIFACT_BYTES {
        return Err(ArtifactError::TooLarge);
    }
    let section = artifact_state::Section::parse(html)?;
    let (content, state_revision, records) = match section {
        Some(section) => (
            section.content_without_state(),
            Some(section.revision().to_string()),
            section.records(),
        ),
        None => (html.to_owned(), None, Vec::new()),
    };
    Ok(Snapshot {
        trust_revision: Revision::of(content.as_bytes()).to_string(),
        source: content,
        byte_len,
        state_revision,
        records,
    })
}

/// Validates the selected artifact's size and host-managed state section.
pub fn validate_source(source: &str, selection: &Selection) -> Result<usize, ArtifactError> {
    let range = selected_range(source, selection)?;
    let html = &source[range];
    if html.len() > MAX_ARTIFACT_BYTES {
        return Err(ArtifactError::TooLarge);
    }
    artifact_state::Section::parse(html)?;
    Ok(html.len())
}

/// Plan one appended state record. The patch offsets address `source`.
pub fn append_state(
    source: &str,
    selection: &Selection,
    record: &Record,
) -> Result<Patch, ArtifactError> {
    let range = selected_range(source, selection)?;
    let section = artifact_state::Section::parse(&source[range.clone()])?
        .ok_or(ArtifactError::InvalidHtml)?;
    let mut patch = section.append(record)?;
    patch.start_byte += range.start;
    patch.end_byte += range.start;
    validate_patch(source, selection, &patch)?;
    Ok(patch)
}

/// Plan a state replacement guarded by the state revision returned by
/// [`snapshot`]. The host must still CAS the full-file revision when applying.
pub fn replace_state(
    source: &str,
    selection: &Selection,
    expected: Revision,
    records: &[Record],
) -> Result<Patch, ArtifactError> {
    let range = selected_range(source, selection)?;
    let section = artifact_state::Section::parse(&source[range.clone()])?
        .ok_or(ArtifactError::InvalidHtml)?;
    let mut patch = section.replace(expected, records)?;
    patch.start_byte += range.start;
    patch.end_byte += range.start;
    validate_patch(source, selection, &patch)?;
    Ok(patch)
}

/// Ensures a planned state patch remains inside its selected artifact and
/// does not grow the stored source past the artifact size cap.
pub fn validate_patch(
    source: &str,
    selection: &Selection,
    patch: &Patch,
) -> Result<(), ArtifactError> {
    let range = selected_range(source, selection)?;
    if patch.start_byte < range.start
        || patch.end_byte > range.end
        || patch.start_byte > patch.end_byte
    {
        return Err(ArtifactError::InvalidHtml);
    }
    let result_len = range.len() - (patch.end_byte - patch.start_byte) + patch.replacement.len();
    if result_len > MAX_ARTIFACT_BYTES {
        return Err(ArtifactError::TooLarge);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_fence_selection_and_patch_are_absolute() {
        let source = "before\n```artifact html\n<script type=\"application/json\" data-frostflake-state=\"ndjson\">\n</script>\n```\nafter\n";
        let start = source.find("```artifact").unwrap();
        let selection = Selection::Inline {
            fence_start_byte: start,
        };
        let snap = snapshot(source, &selection).unwrap();
        assert!(snap.state_revision.is_some());
        let record = Record {
            id: "a".into(),
            data: artifact_state::RecordData::Value {
                ts: "2026-01-01T00:00:00Z".into(),
                d: "device".into(),
                v: serde_json::json!(1),
            },
        };
        let patch = append_state(source, &selection, &record).unwrap();
        assert!(patch.start_byte > start);
        let mut edited = source.to_owned();
        edited.replace_range(patch.start_byte..patch.end_byte, &patch.replacement);
        assert!(edited.starts_with("before\n"));
        assert!(edited.ends_with("after\n"));
        assert!(locate_inline(source, source.find("```\nafter").unwrap()).is_err());
    }

    #[test]
    fn every_daily_append_is_a_line_of_its_own() {
        let add = |source: &str, line: &str| {
            let patch = plan_daily_append(source, line).unwrap();
            assert_eq!(
                (patch.start_byte, patch.end_byte),
                (source.len(), source.len())
            );
            format!("{source}{}", patch.replacement)
        };
        assert_eq!(add("", "one"), "one\n");
        assert_eq!(
            add(&add("Slept well.", "one"), "two"),
            "Slept well.\n\none\n\ntwo\n"
        );
        // Text after a list item would become part of the item.
        assert_eq!(add("- [ ] task\n", "one"), "- [ ] task\n\none\n");
        assert_eq!(add("- a\n", "- b"), "- a\n- b\n");
        assert_eq!(add("1. a\n", "2. b"), "1. a\n2. b\n");
        assert_eq!(add("# Day\n\n", "one"), "# Day\n\none\n");
        assert_eq!(add("a\r\n", "one"), "a\r\n\r\none\r\n");
    }

    #[test]
    fn several_lines_take_the_line_endings_of_the_note() {
        let add = |source: &str, text: &str| plan_append(source, text).replacement;
        assert_eq!(add("a\r\n", "one\n\ntwo"), "\r\none\r\n\r\ntwo\r\n");
        assert_eq!(add("- a\n", "- b\n  more"), "- b\n  more\n");
        assert_eq!(add("", "one\r\ntwo"), "one\ntwo\n");
    }

    #[test]
    fn daily_append_preserves_crlf_and_rejects_multiline_input() {
        let patch = plan_daily_append("first\r\n", "- [ ] second").unwrap();
        assert_eq!(patch.start_byte, 7);
        assert_eq!(patch.replacement, "\r\n- [ ] second\r\n");
        assert_eq!(
            plan_daily_append("first", "bad\nline"),
            Err(ArtifactError::InvalidLine)
        );
    }

    #[test]
    fn fence_locator_ignores_fences_inside_quote_and_indented_code() {
        let source = "> ```artifact html\n> <b>quoted</b>\n> ```\n\n    ```artifact html\n    <b>indented</b>\n    ```\n";
        assert_eq!(
            locate_inline(source, source.find("```artifact").unwrap()),
            Err(ArtifactError::NotFound)
        );
        let indented = source.find("    ```artifact").unwrap() + 4;
        assert_eq!(
            locate_inline(source, indented),
            Err(ArtifactError::NotFound)
        );
    }

    #[test]
    fn fence_locator_keeps_bom_and_indented_byte_offsets_exact() {
        let source = "\u{feff}  ~~~artifact html\r\n<div>ok</div>\r\n  ~~~\r\n";
        let fence = locate_inline(source, 3).unwrap();
        assert_eq!(
            &source[fence.body_start_byte..fence.body_end_byte],
            "<div>ok</div>\r\n"
        );
    }

    #[test]
    fn legacy_bare_artifact_fence_allows_attributes() {
        let source = "```artifact title=\"Legacy\"\nplain html\n```\n";
        assert!(locate_inline(source, 0).is_ok());
    }
}
