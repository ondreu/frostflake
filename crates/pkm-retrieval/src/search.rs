//! Ordinary lexical search over notes supplied by a host, with the same
//! passage template, BM25 ranking, deduplication, excerpt and cursor as the
//! native `pkm-vault-fs` search. The web host passes saved notes in; desktop
//! and MCP read them from the vault.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::{Bm25, LEXICAL_VERSION, NoteMeta, Passage, duplicate_key, parse_note};

/// Results beyond this rank are not returned, as in the native search.
pub const MAX_RESULTS: usize = 50;
/// Excerpt limit in UTF-8 bytes, as in the native search.
pub const MAX_EXCERPT_BYTES: usize = 480;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Citation {
    pub path: String,
    pub revision: String,
    pub start_byte: usize,
    pub end_byte: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SearchHit {
    pub citation: Citation,
    pub excerpt: String,
    pub score: f64,
    pub title: String,
    pub heading_path: Vec<String>,
    pub note_updated: Option<String>,
    pub note_archived: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct SearchPage {
    pub ranking: String,
    pub hits: Vec<SearchHit>,
    pub next_cursor: Option<String>,
}

/// One saved note as the host sees it. `source` is UTF-8 with any BOM kept,
/// exactly as the revision was made from.
#[derive(Clone, Copy, Debug)]
pub struct SearchNote<'a> {
    pub path: &'a str,
    pub source: &'a str,
    pub revision: &'a str,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SearchError {
    InvalidCursor,
    CursorExpired,
}

struct Candidate<'a> {
    path: &'a str,
    revision: &'a str,
    meta: NoteMeta,
    passage: Passage,
    chunk: String,
}

impl Candidate<'_> {
    fn id(&self) -> String {
        format!("{}:{}", self.path, self.passage.line)
    }
}

/// Searches `notes` with BM25, returning the same fields and order as the
/// desktop/MCP search for the same sources. The cursor is tied to the result
/// fingerprint, so a changed vault expires it.
pub fn search_notes(
    notes: &[SearchNote<'_>],
    query: &str,
    cursor: Option<&str>,
    limit: usize,
) -> Result<SearchPage, SearchError> {
    let limit = limit.clamp(1, 20);
    let mut candidates = Vec::new();
    for note in notes {
        let parsed = parse_note(note.path, note.source);
        for passage in &parsed.passages {
            let chunk = parsed.chunk_text(passage);
            candidates.push(Candidate {
                path: note.path,
                revision: note.revision,
                meta: parsed.meta.clone(),
                passage: passage.clone(),
                chunk,
            });
        }
    }
    let index = Bm25::new(candidates.iter().map(|candidate| candidate.chunk.as_str()));
    let keyword = index.scores(query);
    let mut scored: Vec<(f64, usize)> = keyword
        .iter()
        .enumerate()
        .filter(|(_, score)| **score > 0.0)
        .map(|(index, score)| (*score, index))
        .collect();
    let ids: Vec<String> = candidates.iter().map(Candidate::id).collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| ids[a.1].cmp(&ids[b.1])));
    let mut seen = HashSet::new();
    let hits: Vec<SearchHit> = scored
        .into_iter()
        .filter(|(_, index)| seen.insert(duplicate_key(&candidates[*index].passage.text)))
        .take(MAX_RESULTS)
        .map(|(score, index)| {
            let candidate = &candidates[index];
            let text = &candidate.passage.text;
            let mut cut = text.len().min(MAX_EXCERPT_BYTES);
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            SearchHit {
                citation: Citation {
                    path: candidate.path.to_owned(),
                    revision: candidate.revision.to_owned(),
                    start_byte: candidate.passage.start,
                    end_byte: candidate.passage.start + cut,
                },
                excerpt: text[..cut].to_owned(),
                score: (score * 1e6).round() / 1e6,
                title: candidate.meta.title.clone(),
                heading_path: candidate.passage.headings.clone(),
                note_updated: candidate.meta.updated.clone(),
                note_archived: candidate.meta.archived,
            }
        })
        .collect();

    let ranking = format!("bm25-{LEXICAL_VERSION}");
    let snapshot = serde_json::to_string(&(
        &ranking,
        query,
        Option::<&str>::None,
        Vec::<String>::new(),
        &hits,
    ))
    .map_err(|_| SearchError::InvalidCursor)?;
    let revision = pkm_core::Note::from_source(snapshot).revision().to_string();
    let offset = match cursor {
        None => 0,
        Some(cursor) => {
            let (fingerprint, offset) = cursor.split_once(':').ok_or(SearchError::InvalidCursor)?;
            if fingerprint != revision {
                return Err(SearchError::CursorExpired);
            }
            offset.parse().map_err(|_| SearchError::InvalidCursor)?
        }
    };
    let mut page: Vec<_> = hits.into_iter().skip(offset).take(limit + 1).collect();
    let next_cursor = (page.len() > limit).then(|| format!("{revision}:{}", offset + limit));
    page.truncate(limit);
    Ok(SearchPage {
        ranking,
        hits: page,
        next_cursor,
    })
}
