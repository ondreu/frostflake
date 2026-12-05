use std::io;

use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use crate::{Vault, VaultError, load_note};

#[derive(Debug, Deserialize, JsonSchema, Serialize)]
pub struct Citation {
    pub path: String,
    pub revision: String,
    pub start_byte: usize,
    pub end_byte: usize,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum CitationResult {
    Current { excerpt: String },
    Stale { current_revision: Option<String> },
    Invalid,
}

#[derive(Debug, Serialize)]
pub struct SearchHit {
    pub citation: Citation,
    pub excerpt: String,
    pub score: usize,
}

#[derive(Debug, Serialize)]
pub struct SearchPage {
    pub hits: Vec<SearchHit>,
    pub next_cursor: Option<String>,
}

pub(crate) fn fold(text: &str) -> String {
    text.nfkd()
        .filter(|character| !is_combining_mark(*character))
        .flat_map(char::to_lowercase)
        .collect()
}

impl Vault {
    /// Searches current UTF-8 Markdown source. Each page is a fresh read of the vault.
    pub fn search(
        &self,
        query: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<SearchPage, VaultError> {
        let query = fold(query);
        let mut terms: Vec<_> = query
            .split(|c: char| !c.is_alphanumeric())
            .filter(|s| !s.is_empty())
            .collect();
        terms.sort_unstable();
        terms.dedup();
        let limit = limit.clamp(1, 20);
        let mut hits = Vec::new();
        if !terms.is_empty() {
            visit_notes(&self.root, "", &mut |directory, name, path| {
                let note = match load_note(directory, name.as_ref()) {
                    Ok((note, _)) => note,
                    Err(VaultError::NotRegularFile) => return Ok(()),
                    Err(VaultError::Io(error))
                        if matches!(
                            error.kind(),
                            io::ErrorKind::NotFound | io::ErrorKind::InvalidData
                        ) =>
                    {
                        return Ok(());
                    }
                    Err(error) => return Err(error),
                };
                let revision = note.revision().to_string();
                let mut line_start = 0;
                for line in note.source().split_inclusive('\n') {
                    let content = line.trim_end_matches(['\r', '\n']);
                    if let Some((score, first)) = score_line(content, &terms) {
                        let excerpt_start = content[..first]
                            .char_indices()
                            .rev()
                            .nth(39)
                            .map_or(0, |(index, _)| index);
                        let excerpt_end = content[excerpt_start..]
                            .char_indices()
                            .nth(240)
                            .map_or(content.len(), |(index, _)| excerpt_start + index);
                        hits.push(SearchHit {
                            citation: Citation {
                                path: path.to_owned(),
                                revision: revision.clone(),
                                start_byte: line_start + excerpt_start,
                                end_byte: line_start + excerpt_end,
                            },
                            excerpt: content[excerpt_start..excerpt_end].to_owned(),
                            score,
                        });
                    }
                    line_start += line.len();
                }
                Ok(())
            })?;
        }
        hits.sort_unstable_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| a.citation.path.cmp(&b.citation.path))
                .then_with(|| a.citation.start_byte.cmp(&b.citation.start_byte))
        });
        let snapshot = serde_json::to_string(&(query, &hits)).map_err(io::Error::other)?;
        let revision = pkm_core::Note::from_source(snapshot).revision().to_string();
        let offset = match cursor {
            None => 0,
            Some(cursor) => {
                let (fingerprint, offset) =
                    cursor.split_once(':').ok_or(VaultError::InvalidCursor)?;
                if fingerprint != revision {
                    return Err(VaultError::CursorExpired);
                }
                offset.parse().map_err(|_| VaultError::InvalidCursor)?
            }
        };
        let mut page: Vec<_> = hits.into_iter().skip(offset).take(limit + 1).collect();
        let next_cursor = (page.len() > limit).then(|| format!("{revision}:{}", offset + limit));
        page.truncate(limit);
        Ok(SearchPage {
            hits: page,
            next_cursor,
        })
    }

    pub fn resolve_citation(&self, citation: &Citation) -> Result<CitationResult, VaultError> {
        let Ok(revision) = citation.revision.parse::<pkm_core::Revision>() else {
            return Ok(CitationResult::Invalid);
        };
        let note = match self.read_note(&citation.path) {
            Ok(note) => note,
            Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => {
                return Ok(CitationResult::Stale {
                    current_revision: None,
                });
            }
            Err(error) => return Err(error),
        };
        if note.revision() != revision {
            return Ok(CitationResult::Stale {
                current_revision: Some(note.revision().to_string()),
            });
        }
        let Some(excerpt) = note.source().get(citation.start_byte..citation.end_byte) else {
            return Ok(CitationResult::Invalid);
        };
        Ok(CitationResult::Current {
            excerpt: excerpt.to_owned(),
        })
    }
}

fn score_line(content: &str, terms: &[&str]) -> Option<(usize, usize)> {
    let mut matched = vec![false; terms.len()];
    let mut score = 0;
    let mut start = 0;
    let mut first = None;
    for end in content
        .char_indices()
        .filter_map(|(index, c)| (!c.is_alphanumeric() && !is_combining_mark(c)).then_some(index))
        .chain(std::iter::once(content.len()))
    {
        if let Ok(index) = terms.binary_search(&fold(&content[start..end]).as_str()) {
            if !matched[index] {
                first.get_or_insert(start);
                matched[index] = true;
            }
            score += 1;
        }
        start = (end + 1..=content.len())
            .find(|position| content.is_char_boundary(*position))
            .unwrap_or(content.len());
    }
    matched
        .iter()
        .all(|hit| *hit)
        .then(|| (score, first.unwrap_or(0)))
}

pub(crate) fn visit_notes(
    directory: &Dir,
    prefix: &str,
    visit: &mut impl FnMut(&Dir, &str, &str) -> Result<(), VaultError>,
) -> Result<(), VaultError> {
    for entry in directory.entries()? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| !name.starts_with('.')) else {
            continue;
        };
        let kind = entry.file_type()?;
        let path = format!("{prefix}{name}");
        if kind.is_dir() {
            let child = directory.open_dir_nofollow(name)?;
            visit_notes(&child, &format!("{path}/"), visit)?;
        } else if kind.is_file()
            && std::path::Path::new(name)
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        {
            visit(directory, name, &path)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn utf8_citations_and_cursors_survive_only_their_original_results()
    -> Result<(), Box<dyn std::error::Error>> {
        let fixture = tempfile::tempdir()?;
        let first = fixture.path().join("A.md");
        let second = fixture.path().join("B.md");
        let source = "\u{feff}---\r\nstate: test\r\n---\r\nRésumé 🧪 [[review]]\r\n";
        fs::write(&first, source)?;
        fs::write(&second, "Another résumé review.\n")?;
        fs::create_dir(fixture.path().join(".obsidian"))?;
        fs::write(fixture.path().join(".obsidian/hidden.md"), source)?;
        let vault = Vault::open(fixture.path())?;
        let page = vault.search("RÉSUMÉ review", None, 1)?;
        let hit = &page.hits[0];
        let citation = &hit.citation;
        assert_eq!(citation.path, "A.md");
        assert_eq!(hit.excerpt, "Résumé 🧪 [[review]]");
        assert_eq!(&source[citation.start_byte..citation.end_byte], hit.excerpt);
        assert!(
            matches!(vault.resolve_citation(citation)?, CitationResult::Current { excerpt } if excerpt == hit.excerpt)
        );
        let next = vault.search("RÉSUMÉ review", page.next_cursor.as_deref(), 1)?;
        assert_eq!(next.hits[0].citation.path, "B.md");
        assert!(next.next_cursor.is_none());
        assert_eq!(fs::read_to_string(&first)?, source);
        assert_eq!(fixture.path().read_dir()?.count(), 3);

        fs::write(first, "Updated résumé review.")?;
        assert!(matches!(
            vault.search("RÉSUMÉ review", page.next_cursor.as_deref(), 1),
            Err(VaultError::CursorExpired)
        ));
        assert!(matches!(
            vault.resolve_citation(citation)?,
            CitationResult::Stale { .. }
        ));
        Ok(())
    }
}
