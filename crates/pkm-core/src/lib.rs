use std::{fmt, ops::Range};

use sha2::{Digest, Sha256};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Revision([u8; 32]);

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
        let revision = Revision(Sha256::digest(source.as_bytes()).into());
        Self { source, revision }
    }

    pub fn source(&self) -> &str {
        &self.source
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
