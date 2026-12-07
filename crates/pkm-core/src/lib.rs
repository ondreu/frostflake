pub mod blocks;
pub mod canvas;
pub mod compare;
pub mod merge;
pub mod paths;
pub mod sheet;
pub mod table;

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
    StaleRevision { actual: Revision },
    InvalidRange,
}

impl fmt::Display for EditError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StaleRevision { actual } => {
                write!(formatter, "current note revision is {actual}")
            }
            Self::InvalidRange => formatter.write_str("edit range is outside UTF-8 boundaries"),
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
}
