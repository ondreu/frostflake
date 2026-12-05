use std::{
    io,
    path::{Component, Path, PathBuf},
};

use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use pkm_core::{Note, Revision};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use crate::{Vault, VaultError};

#[derive(Deserialize, JsonSchema)]
pub struct SearchQuery {
    /// Literal fulltext phrase, matched without regard to case.
    pub query: String,
    /// Optional vault-relative directory to search recursively.
    pub folder: Option<String>,
    /// Page size, from 1 to 25. Defaults to 10.
    pub limit: Option<usize>,
    /// Use the previous response's next_cursor with the same query and folder.
    pub cursor: Option<String>,
}

#[derive(Serialize)]
pub struct SearchPage {
    pub hits: Vec<SearchHit>,
    pub next_cursor: Option<String>,
}

#[derive(Serialize)]
pub struct SearchHit {
    pub excerpt: String,
    pub score: usize,
    pub citation: Citation,
}

#[derive(Deserialize, Serialize, JsonSchema)]
pub struct Citation {
    pub path: String,
    pub revision: String,
    pub line: usize,
    pub start_byte: usize,
    pub end_byte: usize,
    pub quote_sha256: String,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ResolvedCitation {
    Current { excerpt: String },
    Stale { current_revision: Option<String> },
}

impl Vault {
    /// Searches living Markdown snapshots without creating a cache inside the vault.
    pub fn search(&self, request: SearchQuery) -> Result<SearchPage, VaultError> {
        let query = fold(request.query.trim());
        let limit = request.limit.unwrap_or(10);
        if query.is_empty()
            || query.len() > 256
            || query.contains(['\n', '\r'])
            || !(1..=25).contains(&limit)
        {
            return Err(VaultError::InvalidRequest(
                "invalid search phrase or page size",
            ));
        }
        let folder = Path::new(request.folder.as_deref().unwrap_or_default());
        let mut directory = self.root.try_clone()?;
        for component in folder.components() {
            let Component::Normal(name) = component else {
                return Err(VaultError::InvalidNotePath);
            };
            if hidden(name) {
                return Err(VaultError::InvalidNotePath);
            }
            directory = directory.open_dir_nofollow(name)?;
        }
        let mut hits = Vec::new();
        for path in markdown_paths(&directory, folder)? {
            let Some(name) = portable_path(&path) else {
                continue;
            };
            let note = match self.read_note(&path) {
                Ok(note) => note,
                Err(VaultError::NotRegularFile) => continue,
                Err(VaultError::Io(error))
                    if matches!(
                        error.kind(),
                        io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                    ) =>
                {
                    continue;
                }
                Err(error) => return Err(error),
            };
            let revision = note.revision().to_string();
            for (index, (offset, line)) in lines(note.source()).enumerate() {
                let folded = fold(line);
                let Some(first) = folded.find(&query) else {
                    continue;
                };
                let score = folded.matches(&query).count();
                let mut folded_offset = 0;
                let match_index = line
                    .char_indices()
                    .find(|&(_, character)| {
                        folded_offset +=
                            character.to_lowercase().map(char::len_utf8).sum::<usize>();
                        folded_offset > first
                    })
                    .map_or(0, |(position, _)| position);
                let start = line[..match_index]
                    .char_indices()
                    .rev()
                    .nth(50)
                    .map_or(0, |(position, _)| position);
                let end = line[match_index..]
                    .char_indices()
                    .nth(280)
                    .map_or(line.len(), |(position, _)| match_index + position);
                let excerpt = line[start..end].to_owned();
                let quote_sha256 = quote_revision(&excerpt).to_string();
                hits.push(SearchHit {
                    excerpt,
                    score,
                    citation: Citation {
                        path: name.clone(),
                        revision: revision.clone(),
                        line: index + 1,
                        start_byte: offset + start,
                        end_byte: offset + end,
                        quote_sha256,
                    },
                });
            }
        }
        hits.sort_by(|left, right| {
            right
                .score
                .cmp(&left.score)
                .then_with(|| left.citation.path.cmp(&right.citation.path))
                .then_with(|| left.citation.line.cmp(&right.citation.line))
        });
        let fingerprint = json_revision(&(query, folder, &hits))?;
        let offset = match request.cursor {
            None => 0,
            Some(cursor) => {
                let (revision, position) = cursor
                    .split_once('.')
                    .ok_or(VaultError::InvalidRequest("invalid search cursor"))?;
                if revision.parse::<Revision>().ok() != Some(fingerprint) {
                    return Err(VaultError::InvalidRequest(
                        "search results changed, restart from the first page",
                    ));
                }
                position
                    .parse::<usize>()
                    .ok()
                    .filter(|position| *position < hits.len())
                    .ok_or(VaultError::InvalidRequest("invalid search cursor"))?
            }
        };
        let end = offset.saturating_add(limit);
        let next_cursor = (end < hits.len()).then(|| format!("{fingerprint}.{end}"));
        Ok(SearchPage {
            hits: hits.into_iter().skip(offset).take(limit).collect(),
            next_cursor,
        })
    }

    pub fn resolve_citation(&self, citation: Citation) -> Result<ResolvedCitation, VaultError> {
        let expected = citation
            .revision
            .parse::<Revision>()
            .map_err(|_| VaultError::InvalidRequest("invalid citation revision"))?;
        let note = match self.read_note(&citation.path) {
            Ok(note) => note,
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(ResolvedCitation::Stale {
                    current_revision: None,
                });
            }
            Err(error) => return Err(error),
        };
        if expected != note.revision() {
            return Ok(ResolvedCitation::Stale {
                current_revision: Some(note.revision().to_string()),
            });
        }
        let excerpt = citation
            .line
            .checked_sub(1)
            .and_then(|index| lines(note.source()).nth(index))
            .and_then(|(offset, line)| {
                let start = citation.start_byte.checked_sub(offset)?;
                let end = citation.end_byte.checked_sub(offset)?;
                line.get(start..end)
            })
            .ok_or(VaultError::InvalidRequest("invalid citation range"))?;
        if citation.quote_sha256.parse::<Revision>().ok() != Some(quote_revision(excerpt)) {
            return Err(VaultError::InvalidRequest(
                "citation quote hash does not match",
            ));
        }
        Ok(ResolvedCitation::Current {
            excerpt: excerpt.to_owned(),
        })
    }
}

fn fold(text: &str) -> String {
    text.chars().flat_map(char::to_lowercase).collect()
}

fn quote_revision(excerpt: &str) -> Revision {
    Note::from_source(excerpt.to_owned()).revision()
}

fn lines(source: &str) -> impl Iterator<Item = (usize, &str)> {
    let mut offset = 0;
    source.split_inclusive('\n').map(move |line| {
        let start = offset;
        offset += line.len();
        (start, line.trim_end_matches(['\r', '\n']))
    })
}

fn hidden(name: &std::ffi::OsStr) -> bool {
    name.as_encoded_bytes().starts_with(b".")
}

pub(crate) fn markdown_paths(directory: &Dir, prefix: &Path) -> io::Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    let mut folders = vec![(directory.try_clone()?, prefix.to_owned())];
    while let Some((directory, prefix)) = folders.pop() {
        for entry in directory.entries()? {
            let entry = entry?;
            let name = entry.file_name();
            if hidden(&name) {
                continue;
            }
            let kind = entry.file_type()?;
            let path = prefix.join(&name);
            if kind.is_dir() {
                match directory.open_dir_nofollow(&name) {
                    Ok(child) => folders.push((child, path)),
                    Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                    Err(error) => return Err(error),
                }
            } else if kind.is_file()
                && path
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
            {
                paths.push(path);
            }
        }
    }
    Ok(paths)
}

pub(crate) fn portable_path(path: &Path) -> Option<String> {
    let parts: Option<Vec<_>> = path.iter().map(|name| name.to_str()).collect();
    Some(parts?.join("/"))
}

pub(crate) fn json_revision(value: &impl Serialize) -> Result<Revision, VaultError> {
    let serialized = serde_json::to_string(value).map_err(io::Error::other)?;
    Ok(Note::from_source(serialized).revision())
}
