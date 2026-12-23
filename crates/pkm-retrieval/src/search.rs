//! What a search is asked, shared by the passage search of `pkm-vault-fs`
//! (agents, with citations) and the note search of [`crate::find`] (people).

use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Eq)]
pub enum SearchError {
    InvalidCursor,
    CursorExpired,
    InvalidCriteria,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SearchMode {
    #[default]
    Bm25,
    Hybrid,
}

impl SearchMode {
    pub fn validate(&self) -> Result<(), SearchError> {
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PropertyFilter {
    pub key: String,
    pub value: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SearchCriteria {
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub tag_match: crate::metadata::TagMatch,
    #[serde(default)]
    pub note_type: Option<String>,
    #[serde(default)]
    pub properties: Vec<PropertyFilter>,
    #[serde(default)]
    pub updated_from: Option<String>,
    #[serde(default)]
    pub updated_to: Option<String>,
    #[serde(default)]
    pub created_from: Option<String>,
    #[serde(default)]
    pub created_to: Option<String>,
    #[serde(default)]
    pub mode: SearchMode,
}

fn valid_criteria_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

impl SearchCriteria {
    pub fn validate(&self) -> Result<(), SearchError> {
        for (from, to) in [
            (&self.updated_from, &self.updated_to),
            (&self.created_from, &self.created_to),
        ] {
            for value in [from, to].into_iter().flatten() {
                if !valid_criteria_date(value) {
                    return Err(SearchError::InvalidCriteria);
                }
            }
            if let (Some(from), Some(to)) = (from, to)
                && from > to
            {
                return Err(SearchError::InvalidCriteria);
            }
        }
        self.mode.validate()
    }
}
