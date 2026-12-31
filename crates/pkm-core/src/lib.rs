pub mod agent_rules;
pub mod ai_files;
pub mod artifact;
pub mod artifact_state;
pub mod at_rest;
pub mod attachments;
pub mod blocks;
pub mod blocks_edit;
pub mod canvas;
mod changes;
pub mod comments;
pub mod companion;
pub mod compare;
pub mod conventions;
pub mod csv_block;
pub mod file_kind;
pub mod hearth;
pub mod merge;
pub mod paths;
pub mod pinned;
pub mod portable;
pub mod request;
pub mod sheet;
pub mod sheet_exchange;
pub mod table;
pub mod task_dates;
pub mod task_script;
pub mod tasks;
pub mod tasks_query;
pub mod transaction;
pub mod trash;
pub mod versions;

pub use file_kind::{FileKind, SNIFF_LEN, classify, classify_name, is_binary_content};

use std::{fmt, ops::Range, str::FromStr};

use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Revision([u8; 32]);

#[derive(Debug, Eq, PartialEq)]
pub struct InvalidRevision;

impl fmt::Display for InvalidRevision {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("revision must contain 64 hexadecimal digits")
    }
}

impl std::error::Error for InvalidRevision {}

impl FromStr for Revision {
    type Err = InvalidRevision;

    fn from_str(source: &str) -> Result<Self, Self::Err> {
        if source.len() != 64 || !source.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(InvalidRevision);
        }
        let mut bytes = [0; 32];
        for (index, byte) in bytes.iter_mut().enumerate() {
            let start = 2 * index;
            *byte =
                u8::from_str_radix(&source[start..start + 2], 16).map_err(|_| InvalidRevision)?;
        }
        Ok(Self(bytes))
    }
}

impl Revision {
    /// The revision of any bytes: their SHA-256, as for a note's source.
    pub fn of(bytes: &[u8]) -> Self {
        Revision(Sha256::digest(bytes).into())
    }

    pub fn to_bytes(self) -> [u8; 32] {
        self.0
    }
}

impl fmt::Display for Revision {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        for byte in self.0 {
            write!(formatter, "{byte:02x}")?;
        }
        Ok(())
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum EditError {
    StaleRevision {
        actual: Revision,
    },
    InvalidRange,
    /// A patch list is not sorted, or two patches overlap.
    OverlappingPatches,
}

impl fmt::Display for EditError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StaleRevision { actual } => {
                write!(formatter, "current note revision is {actual}")
            }
            Self::InvalidRange => formatter.write_str("edit range is outside UTF-8 boundaries"),
            Self::OverlappingPatches => {
                formatter.write_str("patches must be sorted and must not overlap")
            }
        }
    }
}

impl std::error::Error for EditError {}

/// A UTF-8 Markdown snapshot whose revision covers the original bytes.
#[derive(Debug, Eq, PartialEq)]
pub struct Note {
    source: String,
    revision: Revision,
}

impl Note {
    pub fn from_source(source: String) -> Self {
        let revision = Revision::of(source.as_bytes());
        Self { source, revision }
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn into_source(self) -> String {
        self.source
    }

    pub fn revision(&self) -> Revision {
        self.revision
    }

    /// Replaces a byte range of this snapshot, preserving all other bytes.
    pub fn apply_edit(
        &self,
        expected_revision: Revision,
        range: Range<usize>,
        replacement: &str,
    ) -> Result<Self, EditError> {
        if expected_revision != self.revision {
            return Err(EditError::StaleRevision {
                actual: self.revision,
            });
        }
        if self.source.get(range.clone()).is_none() {
            return Err(EditError::InvalidRange);
        }

        let mut source = self.source.clone();
        source.replace_range(range, replacement);
        Ok(Self::from_source(source))
    }

    /// Applies sorted, non-overlapping patches at once after validating the
    /// revision: all of them or none. Bytes outside the patches are kept.
    pub fn apply_patches(
        &self,
        expected_revision: Revision,
        patches: &[transaction::Patch],
    ) -> Result<Self, EditError> {
        match self.compose_patches(expected_revision, patches)? {
            Some((range, replacement)) => self.apply_edit(expected_revision, range, &replacement),
            None => Ok(Self::from_source(self.source.clone())),
        }
    }

    /// The single edit equal to `patches` (see [`transaction::compose`])
    /// after validating the revision; `None` when the list is empty.
    pub fn compose_patches(
        &self,
        expected_revision: Revision,
        patches: &[transaction::Patch],
    ) -> Result<Option<(Range<usize>, String)>, EditError> {
        if expected_revision != self.revision {
            return Err(EditError::StaleRevision {
                actual: self.revision,
            });
        }
        transaction::compose(&self.source, patches).map_err(|error| match error {
            transaction::PatchError::InvalidRange => EditError::InvalidRange,
            transaction::PatchError::Overlap => EditError::OverlappingPatches,
        })
    }
}

/// The JSON shape shared by WASM and the desktop: a request is
/// `{"utf16": n}` or `{"byte": n}`, the answer `{"offset": n}` or
/// `{"error": "invalid_offset" | "out_of_bounds"}`.
pub fn offset_json(source: &str, request: &str) -> String {
    let request: serde_json::Value = match serde_json::from_str(request) {
        Ok(value) => value,
        Err(_) => return "{\"error\":\"invalid_request\"}".to_owned(),
    };
    let result = if let Some(utf16) = request.get("utf16").and_then(serde_json::Value::as_u64) {
        pkm_syntax::offset::byte_at(source, utf16 as usize)
    } else if let Some(byte) = request.get("byte").and_then(serde_json::Value::as_u64) {
        pkm_syntax::offset::utf16_at(source, byte as usize)
    } else {
        return "{\"error\":\"invalid_request\"}".to_owned();
    };
    match result {
        Ok(offset) => format!("{{\"offset\":{offset}}}"),
        Err(error) => format!("{{\"error\":\"{}\"}}", error.as_str()),
    }
}
