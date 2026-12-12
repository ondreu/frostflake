//! Shared representation of an HTML artifact's host-managed state section.

use std::{collections::HashSet, ops::Range};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{Revision, transaction::Patch};

const OPEN: &str = r#"<script type="application/json" data-frostflake-state="ndjson">"#;
const CLOSE: &str = "</script>";

pub const MAX_STATE_BYTES: usize = 256 * 1024;
pub const MAX_RECORD_BYTES: usize = 16 * 1024;

/// Metadata is assigned by the host. Value timestamps are canonical UTC strings
/// so their order matches their lexical order.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub struct Record {
    pub id: String,
    #[serde(flatten)]
    pub data: RecordData,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(untagged, deny_unknown_fields)]
pub enum RecordData {
    Value { ts: String, d: String, v: Value },
    Tombstone { del: String },
}

impl Record {
    fn valid(&self) -> bool {
        !self.id.is_empty()
            && match &self.data {
                RecordData::Value { ts, d, .. } => !ts.is_empty() && !d.is_empty(),
                RecordData::Tombstone { del } => !del.is_empty() && del != &self.id,
            }
    }

    fn from_line(line: &str) -> Option<Self> {
        if line.trim_end_matches(['\r', '\n']).len() > MAX_RECORD_BYTES {
            return None;
        }
        let record: Self = serde_json::from_str(line).ok()?;
        record.valid().then_some(record)
    }

    fn write_line(&self, out: &mut String, newline: &str) -> Result<(), StateError> {
        if !self.valid() {
            return Err(StateError::InvalidRecord);
        }
        let line = serde_json::to_string(self).map_err(|_| StateError::InvalidRecord)?;
        let line = line.replace('<', "\\u003c");
        if line.len() > MAX_RECORD_BYTES || out.len() + line.len() + newline.len() > MAX_STATE_BYTES
        {
            return Err(StateError::StateFull);
        }
        out.push_str(&line);
        out.push_str(newline);
        Ok(())
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum StateError {
    InvalidSection,
    InvalidRecord,
    DuplicateId,
    StateFull,
    StateConflict,
}

/// Byte ranges are relative to the HTML artifact source. A host writing an
/// inline artifact must translate them to the containing note and apply the
/// patch against the full file's revision.
pub struct Section<'a> {
    source: &'a str,
    body: Range<usize>,
    newline: &'static str,
}

impl<'a> Section<'a> {
    /// Finds the canonical, line-delimited state block. The marker must be
    /// unique. Refuse a noncanonical closing tag inside its body.
    pub fn parse(source: &'a str) -> Result<Option<Self>, StateError> {
        let mut offset = 0;
        let mut opening = None;
        let mut closing = None;
        for line in source.split_inclusive('\n') {
            let tag = if offset == 0 {
                line.trim_start_matches('\u{feff}').trim()
            } else {
                line.trim()
            };
            if tag == OPEN {
                if opening.is_some() {
                    return Err(StateError::InvalidSection);
                }
                let newline = if line.ends_with("\r\n") { "\r\n" } else { "\n" };
                opening = Some((offset + line.len(), newline));
            } else if tag == CLOSE && opening.is_some() && closing.is_none() {
                closing = Some(offset);
            }
            offset += line.len();
        }
        let Some((start, newline)) = opening else {
            return Ok(None);
        };
        let end = closing.ok_or(StateError::InvalidSection)?;
        let body = &source.as_bytes()[start..end];
        if body
            .windows(b"</script".len())
            .any(|bytes| bytes.eq_ignore_ascii_case(b"</script"))
        {
            return Err(StateError::InvalidSection);
        }
        Ok(Some(Self {
            source,
            body: start..end,
            newline,
        }))
    }

    fn body(&self) -> &'a str {
        &self.source[self.body.clone()]
    }

    /// The revision an artifact receives when it reads its state.
    pub fn revision(&self) -> Revision {
        Revision::of(self.body().as_bytes())
    }

    /// Use the same state-free source for rendering and computing trust. No
    /// state-body byte can affect what executes while being omitted from trust.
    pub fn content_without_state(&self) -> String {
        [
            &self.source[..self.body.start],
            &self.source[self.body.end..],
        ]
        .concat()
    }

    pub fn records(&self) -> Vec<Record> {
        let mut seen = HashSet::new();
        let mut records: Vec<_> = self
            .body()
            .lines()
            .filter_map(Record::from_line)
            .filter(|record| seen.insert(record.id.clone()))
            .collect();
        let deleted: HashSet<_> = records
            .iter()
            .filter_map(|record| match &record.data {
                RecordData::Tombstone { del } => Some(del.clone()),
                RecordData::Value { .. } => None,
            })
            .collect();
        records.retain(|record| {
            matches!(record.data, RecordData::Value { .. }) && !deleted.contains(&record.id)
        });
        records.sort_by(|left, right| {
            let (RecordData::Value { ts: left_ts, .. }, RecordData::Value { ts: right_ts, .. }) =
                (&left.data, &right.data)
            else {
                unreachable!("only value records are retained");
            };
            left_ts.cmp(right_ts).then_with(|| left.id.cmp(&right.id))
        });
        records
    }

    /// Append without touching existing lines, including unrecognized records.
    pub fn append(&self, record: &Record) -> Result<Patch, StateError> {
        if self
            .body()
            .lines()
            .filter_map(Record::from_line)
            .any(|existing| existing.id == record.id)
        {
            return Err(StateError::DuplicateId);
        }

        let mut replacement = String::new();
        record.write_line(&mut replacement, self.newline)?;
        if self.body.len() + replacement.len() > MAX_STATE_BYTES {
            return Err(StateError::StateFull);
        }
        Ok(Patch {
            start_byte: self.body.end,
            end_byte: self.body.end,
            replacement,
        })
    }

    /// Rewrite recognized records, retaining unrecognized lines verbatim.
    pub fn replace(&self, expected: Revision, records: &[Record]) -> Result<Patch, StateError> {
        if expected != self.revision() {
            return Err(StateError::StateConflict);
        }

        let mut replacement = String::new();
        for line in self.body().split_inclusive('\n') {
            if Record::from_line(line).is_none() {
                replacement.push_str(line);
            }
        }
        if replacement.len() > MAX_STATE_BYTES {
            return Err(StateError::StateFull);
        }

        let mut ids = HashSet::new();
        for record in records {
            if !ids.insert(&record.id) {
                return Err(StateError::DuplicateId);
            }
            record.write_line(&mut replacement, self.newline)?;
        }
        Ok(Patch {
            start_byte: self.body.start,
            end_byte: self.body.end,
            replacement,
        })
    }
}
