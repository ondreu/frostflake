use sha2::{Digest, Sha256};
use unicode_casefold::UnicodeCaseFold;
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

use crate::{
    Note, Revision,
    commands::{Citation, SearchHit, SearchPage, SearchRequest},
};

const MAX_QUERY_CHARS: usize = 120;
const CONTEXT_CHARS: usize = 48;

pub fn fold(source: &str) -> String {
    source.nfc().case_fold().nfc().collect()
}

#[derive(Debug)]
pub enum SearchError {
    InvalidQuery,
    InvalidLimit,
    CursorExpired,
}

impl SearchError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidQuery => "invalid_query",
            Self::InvalidLimit => "invalid_limit",
            Self::CursorExpired => "cursor_expired",
        }
    }
}

pub struct Query {
    text: String,
    folder: Option<String>,
    limit: usize,
    cursor: Option<String>,
}

impl TryFrom<SearchRequest> for Query {
    type Error = SearchError;

    fn try_from(request: SearchRequest) -> Result<Self, Self::Error> {
        let text = request.query.trim();
        if text.is_empty() || text.chars().count() > MAX_QUERY_CHARS || text.contains(['\n', '\r'])
        {
            return Err(SearchError::InvalidQuery);
        }
        let limit = request.limit.unwrap_or(10);
        if !(1..=20).contains(&limit) {
            return Err(SearchError::InvalidLimit);
        }
        Ok(Self {
            text: fold(text),
            folder: request.folder,
            limit,
            cursor: request.cursor,
        })
    }
}

impl Query {
    pub fn folder(&self) -> Option<&str> {
        self.folder.as_deref()
    }

    pub fn search(&self, mut notes: Vec<(String, Note)>) -> Result<SearchPage, SearchError> {
        notes.sort_unstable_by(|a, b| a.0.cmp(&b.0));
        let snapshot = self.snapshot_id(&notes);
        let offset = match &self.cursor {
            None => 0,
            Some(cursor) => {
                let (fingerprint, offset) =
                    cursor.split_once(':').ok_or(SearchError::CursorExpired)?;
                if fingerprint != snapshot {
                    return Err(SearchError::CursorExpired);
                }
                offset.parse().map_err(|_| SearchError::CursorExpired)?
            }
        };

        let mut hits = Vec::new();
        for (path, note) in &notes {
            let mut line_start = 0;
            for line in note.source().split_inclusive('\n') {
                let content = line.trim_end_matches(['\r', '\n']);
                if let Some((first_start, first_end, score)) = find_matches(content, &self.text) {
                    let before = content[..first_start]
                        .char_indices()
                        .rev()
                        .take(CONTEXT_CHARS)
                        .last()
                        .map_or(first_start, |(index, _)| index);
                    let after = content[first_end..]
                        .char_indices()
                        .nth(CONTEXT_CHARS)
                        .map_or(content.len(), |(index, _)| first_end + index);
                    let snippet = &content[before..after];
                    hits.push(SearchHit {
                        path: path.clone(),
                        score,
                        snippet: snippet.to_owned(),
                        citation: Citation {
                            path: path.clone(),
                            revision: note.revision().to_string(),
                            start_byte: line_start + before,
                            end_byte: line_start + after,
                            quote_sha256: Revision::from_bytes(snippet.as_bytes()).to_string(),
                        },
                    });
                }
                line_start += line.len();
            }
        }
        hits.sort_unstable_by(|a, b| {
            b.score
                .cmp(&a.score)
                .then_with(|| a.path.cmp(&b.path))
                .then_with(|| a.citation.start_byte.cmp(&b.citation.start_byte))
        });
        if offset > hits.len() {
            return Err(SearchError::CursorExpired);
        }
        let end = offset.saturating_add(self.limit);
        let next_cursor = (end < hits.len()).then(|| format!("{snapshot}:{end}"));
        let hits = hits.into_iter().skip(offset).take(self.limit).collect();
        Ok(SearchPage { hits, next_cursor })
    }

    fn snapshot_id(&self, notes: &[(String, Note)]) -> String {
        let mut hash = Sha256::new();
        let mut field = |value: &str| {
            hash.update((value.len() as u64).to_le_bytes());
            hash.update(value.as_bytes());
        };
        field(&self.text);
        field(self.folder.as_deref().unwrap_or(""));
        for (path, note) in notes {
            field(path);
            field(&note.revision().to_string());
        }
        format!("{:x}", hash.finalize())
    }
}

fn find_matches(content: &str, query: &str) -> Option<(usize, usize, usize)> {
    let folded = fold(content);
    let mut matches = folded.match_indices(query);
    let (start, _) = matches.next()?;
    let end = start + query.len();
    let mut folded_byte = 0;
    let mut source_start = None;
    for (offset, cluster) in content.grapheme_indices(true) {
        folded_byte += fold(cluster).len();
        if folded_byte > start && source_start.is_none() {
            source_start = Some(offset);
        }
        if folded_byte >= end {
            return Some((source_start?, offset + cluster.len(), 1 + matches.count()));
        }
    }
    None
}
