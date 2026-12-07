use crate::{Candidate, Dialect, Snapshot, check_ranges};
use serde::Deserialize;
use std::{fs, io, ops::Range, path::Path};

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Case {
    pub id: String,
    pub origin: String,
    pub source: String,
    #[serde(default)]
    pub covers: Vec<String>,
    #[serde(default)]
    pub difference: Option<String>,
    #[serde(default)]
    pub expect: Vec<Expectation>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Expectation {
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub mode: Mode,
    #[serde(default)]
    pub within: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub occurrence: Option<usize>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Covers,
    Exact,
    Absent,
}

impl Expectation {
    pub fn anchors(&self, source: &str) -> Vec<Range<usize>> {
        source
            .match_indices(&self.text)
            .enumerate()
            .filter(|(index, _)| self.occurrence.is_none_or(|selected| *index == selected))
            .map(|(_, (start, text))| start..start + text.len())
            .collect()
    }
}

/// Loads the JSON files in a fixture or agreement directory in name order.
pub fn read_cases(directory: &Path) -> io::Result<Vec<Case>> {
    let mut files = fs::read_dir(directory)?
        .map(|entry| entry.map(|entry| entry.path()))
        .collect::<io::Result<Vec<_>>>()?;
    files.retain(|file| file.extension().is_some_and(|ext| ext == "json"));
    files.sort();
    let mut cases = Vec::new();
    for file in files {
        let json = fs::read_to_string(&file)?;
        let mut batch: Vec<Case> = serde_json::from_str(&json)
            .map_err(|error| io::Error::other(format!("{}: {error}", file.display())))?;
        cases.append(&mut batch);
    }
    Ok(cases)
}

fn inside(snapshot: &Snapshot, parent: Option<usize>, kind: Option<&str>) -> bool {
    let Some(kind) = kind else { return true };
    let mut parent = parent;
    while let Some(index) = parent {
        let node = &snapshot.nodes[index];
        if node.kind == kind {
            return true;
        }
        parent = node.parent;
    }
    false
}

pub fn check<C: Candidate>(candidate: &C, case: &Case) -> Result<(), String> {
    let tree = candidate.parse(&case.source, Dialect::Note);
    let snapshot = candidate.snapshot(&tree);
    check_ranges(&case.source, &snapshot).map_err(|error| format!("{}: {error}", case.id))?;
    for expected in &case.expect {
        let anchors = expected.anchors(&case.source);
        if expected.text.is_empty() || anchors.is_empty() {
            return Err(format!(
                "{}: missing fixture anchor {:?}",
                case.id, expected.text
            ));
        }
        for anchor in anchors {
            let matches = snapshot.nodes.iter().any(|node| {
                node.kind == expected.kind
                    && match expected.mode {
                        Mode::Exact => node.range == anchor,
                        Mode::Covers => {
                            node.range.start <= anchor.start && anchor.end <= node.range.end
                        }
                        Mode::Absent => {
                            node.range.start < anchor.end && anchor.start < node.range.end
                        }
                    }
                    && inside(&snapshot, node.parent, expected.within.as_deref())
                    && expected
                        .detail
                        .as_ref()
                        .is_none_or(|detail| node.detail.as_ref() == Some(detail))
            });
            if matches == matches!(expected.mode, Mode::Absent) {
                return Err(format!(
                    "{}: expected {:?} {} at {anchor:?} ({:?}, within {:?}, detail {:?})",
                    case.id,
                    expected.mode,
                    expected.kind,
                    expected.text,
                    expected.within,
                    expected.detail
                ));
            }
        }
    }
    Ok(())
}
