//! Ordinary lexical search over notes supplied by a host, with the same
//! passage template, BM25 ranking, deduplication, excerpt and cursor as the
//! native `pkm-vault-fs` search. The web host passes saved notes in; desktop
//! and MCP read them from the vault.
//!
//! [`search_notes`] parses every note on each call. [`SearchIndex`] keeps the
//! parsed passages and their terms, so a host can update notes incrementally
//! and answer many queries. Both run the same [`rank`] function, so they return
//! the same pages for the same notes.

use std::collections::{BTreeMap, HashSet};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::{Bm25, LEXICAL_VERSION, NoteMeta, Passage, TermCounts, duplicate_key, parse_note};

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

    fn normalized(&self) -> (Option<String>, Vec<String>, Vec<PropertyFilter>) {
        let folder = self
            .folder
            .as_deref()
            .map(|v| v.trim_matches('/').to_owned())
            .filter(|v| !v.is_empty());
        let mut tags: Vec<String> = self
            .tags
            .iter()
            .map(|t| crate::metadata::normalize_tag(t))
            .filter(|t| !t.is_empty())
            .collect();
        tags.sort();
        tags.dedup();
        let properties: Vec<PropertyFilter> = self
            .properties
            .iter()
            .filter(|p| !p.key.trim().is_empty())
            .cloned()
            .collect();
        (folder, tags, properties)
    }
}

/// One passage with its BM25 terms, computed once when the note is parsed.
struct Chunk {
    passage: Passage,
    counts: Arc<TermCounts>,
}

/// A parsed note, ready to rank: its passages and their terms.
struct Entry {
    path: String,
    revision: String,
    meta: NoteMeta,
    chunks: Vec<Chunk>,
    note_type: Option<String>,
    created: Option<String>,
    updated: Option<String>,
    tags: Vec<String>,
    properties: Vec<(String, String)>,
}

fn json_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Bool(flag) => flag.to_string(),
        serde_json::Value::Number(number) => number.to_string(),
        serde_json::Value::Null => "null".to_owned(),
        other => other.to_string(),
    }
}

type CriteriaFieldTuple = (
    Option<String>,
    Option<String>,
    Option<String>,
    Vec<String>,
    Vec<(String, String)>,
);

fn criteria_fields(source: &str) -> CriteriaFieldTuple {
    let tags = crate::metadata::tags(source);
    let Some(fm) = crate::metadata::frontmatter(source) else {
        return (None, None, None, tags, Vec::new());
    };
    let Some(serde_json::Value::Object(object)) = fm.value else {
        return (None, None, None, tags, Vec::new());
    };
    let text = |key: &str| -> Option<String> {
        object.get(key).and_then(|value| match value {
            serde_json::Value::String(text) => Some(text.trim().to_owned()),
            serde_json::Value::Number(number) => Some(number.to_string()),
            serde_json::Value::Bool(flag) => Some(flag.to_string()),
            _ => None,
        })
    };
    let note_type = text("type").filter(|v| !v.is_empty());
    let created = text("created").filter(|v| valid_criteria_date(v));
    let updated = text("updated").filter(|v| valid_criteria_date(v));
    let properties: Vec<(String, String)> = object
        .iter()
        .map(|(k, v)| (k.clone(), json_text(v)))
        .collect();
    (note_type, created, updated, tags, properties)
}

impl Entry {
    fn new(path: &str, source: &str, revision: &str) -> Self {
        let parsed = parse_note(path, source);
        let (note_type, created, updated, tags, properties) = criteria_fields(source);
        let counts: Vec<Arc<TermCounts>> = parsed
            .passages
            .iter()
            .map(|passage| Arc::new(TermCounts::new(&parsed.chunk_text(passage))))
            .collect();
        Self {
            path: path.to_owned(),
            revision: revision.to_owned(),
            note_type,
            created,
            updated,
            tags,
            properties,
            meta: parsed.meta,
            chunks: parsed
                .passages
                .into_iter()
                .zip(counts)
                .map(|(passage, counts)| Chunk { passage, counts })
                .collect(),
        }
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
    search_notes_criteria(notes, query, &SearchCriteria::default(), cursor, limit)
}

pub fn search_notes_criteria(
    notes: &[SearchNote<'_>],
    query: &str,
    criteria: &SearchCriteria,
    cursor: Option<&str>,
    limit: usize,
) -> Result<SearchPage, SearchError> {
    let entries: Vec<Entry> = notes
        .iter()
        .map(|note| Entry::new(note.path, note.source, note.revision))
        .collect();
    let entries: Vec<&Entry> = entries.iter().collect();
    rank_criteria(&entries, query, criteria, cursor, limit)
}

fn passes(
    entry: &Entry,
    folder: &Option<String>,
    tags: &[String],
    tag_match: crate::metadata::TagMatch,
    properties: &[PropertyFilter],
    criteria: &SearchCriteria,
) -> bool {
    if let Some(folder) = folder
        && !entry
            .path
            .strip_prefix(folder.as_str())
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    {
        return false;
    }
    if !tags.is_empty() && !crate::metadata::tags_pass(&entry.tags, tags, tag_match) {
        return false;
    }
    if let Some(wanted) = criteria.note_type.as_deref()
        && entry.note_type.as_deref() != Some(wanted)
    {
        return false;
    }
    for property in properties {
        let value = entry
            .properties
            .iter()
            .find(|(k, _)| k == &property.key)
            .map(|(_, v)| v.as_str());
        if value != Some(property.value.as_str()) {
            return false;
        }
    }
    if criteria.updated_from.is_some() || criteria.updated_to.is_some() {
        let Some(updated) = entry.updated.as_deref() else {
            return false;
        };
        if let Some(from) = criteria.updated_from.as_deref()
            && updated < from
        {
            return false;
        }
        if let Some(to) = criteria.updated_to.as_deref()
            && updated > to
        {
            return false;
        }
    }
    if criteria.created_from.is_some() || criteria.created_to.is_some() {
        let Some(created) = entry.created.as_deref() else {
            return false;
        };
        if let Some(from) = criteria.created_from.as_deref()
            && created < from
        {
            return false;
        }
        if let Some(to) = criteria.created_to.as_deref()
            && created > to
        {
            return false;
        }
    }
    true
}

/// A persistent lexical index keyed by note path. Parsing and term counting
/// happen once per [`SearchIndex::upsert`]; [`SearchIndex::search`] returns the
/// same page as [`search_notes`] over the notes currently in the index.
#[derive(Default)]
pub struct SearchIndex {
    notes: BTreeMap<String, Entry>,
}

impl SearchIndex {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds a note, or replaces the note at `path`.
    pub fn upsert(&mut self, path: &str, source: &str, revision: &str) {
        self.notes
            .insert(path.to_owned(), Entry::new(path, source, revision));
    }

    /// Drops the note at `path`, if any.
    pub fn remove(&mut self, path: &str) {
        self.notes.remove(path);
    }

    pub fn clear(&mut self) {
        self.notes.clear();
    }

    /// The number of indexed notes.
    pub fn len(&self) -> usize {
        self.notes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.notes.is_empty()
    }

    pub fn search(
        &self,
        query: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<SearchPage, SearchError> {
        self.search_criteria(query, &SearchCriteria::default(), cursor, limit)
    }

    pub fn search_criteria(
        &self,
        query: &str,
        criteria: &SearchCriteria,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<SearchPage, SearchError> {
        let entries: Vec<&Entry> = self.notes.values().collect();
        rank_criteria(&entries, query, criteria, cursor, limit)
    }
}

/// Ranks the passages of `entries`: BM25, deduplication, excerpts, and the
/// cursor page. The only ranking code; every search path calls it.
fn rank_criteria(
    entries: &[&Entry],
    query: &str,
    criteria: &SearchCriteria,
    cursor: Option<&str>,
    limit: usize,
) -> Result<SearchPage, SearchError> {
    criteria.validate()?;
    let limit = limit.clamp(1, 20);
    let (folder, tags, properties) = criteria.normalized();
    let scoped: Vec<&Entry> = if query.trim().is_empty() {
        Vec::new()
    } else {
        entries
            .iter()
            .copied()
            .filter(|entry| {
                passes(
                    entry,
                    &folder,
                    &tags,
                    criteria.tag_match,
                    &properties,
                    criteria,
                )
            })
            .collect()
    };
    let candidates: Vec<(&Entry, &Chunk)> = scoped
        .iter()
        .flat_map(|entry| entry.chunks.iter().map(move |chunk| (*entry, chunk)))
        .collect();
    let index = Bm25::from_counts(
        candidates
            .iter()
            .map(|(_, chunk)| Arc::clone(&chunk.counts)),
    );
    let keyword = index.scores(query);
    let mut scored: Vec<(f64, usize)> = keyword
        .iter()
        .enumerate()
        .filter(|(_, score)| **score > 0.0)
        .map(|(index, score)| (*score, index))
        .collect();
    let ids: Vec<String> = candidates
        .iter()
        .map(|(entry, chunk)| format!("{}:{}", entry.path, chunk.passage.line))
        .collect();
    scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| ids[a.1].cmp(&ids[b.1])));
    let mut seen = HashSet::new();
    let hits: Vec<SearchHit> = scored
        .into_iter()
        .filter(|(_, index)| seen.insert(duplicate_key(&candidates[*index].1.passage.text)))
        .take(MAX_RESULTS)
        .map(|(score, index)| {
            let (entry, chunk) = candidates[index];
            let text = &chunk.passage.text;
            let mut cut = text.len().min(MAX_EXCERPT_BYTES);
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            SearchHit {
                citation: Citation {
                    path: entry.path.clone(),
                    revision: entry.revision.clone(),
                    start_byte: chunk.passage.start,
                    end_byte: chunk.passage.start + cut,
                },
                excerpt: text[..cut].to_owned(),
                score: (score * 1e6).round() / 1e6,
                title: entry.meta.title.clone(),
                heading_path: chunk.passage.headings.clone(),
                note_updated: entry.meta.updated.clone(),
                note_archived: entry.meta.archived,
            }
        })
        .collect();

    let ranking = format!("bm25-{LEXICAL_VERSION}");
    let is_default = folder.is_none()
        && tags.is_empty()
        && properties.is_empty()
        && criteria.note_type.is_none()
        && criteria.updated_from.is_none()
        && criteria.updated_to.is_none()
        && criteria.created_from.is_none()
        && criteria.created_to.is_none()
        && criteria.mode == SearchMode::Bm25;
    let snapshot = if is_default {
        serde_json::to_string(&(
            &ranking,
            query,
            Option::<&str>::None,
            Vec::<String>::new(),
            &hits,
        ))
    } else {
        let effective_ranking = match criteria.mode {
            SearchMode::Bm25 => ranking.clone(),
            SearchMode::Hybrid => format!("hybrid-{LEXICAL_VERSION}"),
        };
        serde_json::to_string(&(
            &effective_ranking,
            query,
            &folder,
            &tags,
            criteria.tag_match,
            &properties,
            &criteria.note_type,
            &criteria.updated_from,
            &criteria.updated_to,
            &criteria.created_from,
            &criteria.created_to,
            criteria.mode,
            &hits,
        ))
    }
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

#[cfg(test)]
mod tests {
    use super::*;

    /// A small deterministic generator, so the tests need no extra crate.
    struct Lcg(u64);

    impl Lcg {
        fn next(&mut self, bound: usize) -> usize {
            self.0 = self
                .0
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            ((self.0 >> 33) as usize) % bound
        }

        fn shuffle<T>(&mut self, items: &mut [T]) {
            for index in (1..items.len()).rev() {
                items.swap(index, self.next(index + 1));
            }
        }
    }

    const WORDS: &[&str] = &[
        "pump",
        "freezer",
        "blue",
        "hatch",
        "Café",
        "résumé",
        "Straße",
        "logger",
        "box",
        "frz-0082-b",
        "OPS-41",
        "the",
        "and",
        "backup",
        "naïve",
        "東京",
        "noise",
        "pump",
    ];

    /// A note body: headings, frontmatter, blank lines, code fences, and
    /// repeated lines, so duplicates and headings both matter.
    fn body(rng: &mut Lcg) -> String {
        let mut text = String::new();
        if rng.next(3) == 0 {
            text.push_str("\u{feff}---\nupdated: 2026-12-0");
            text.push_str(&(1 + rng.next(9)).to_string());
            text.push_str("\nstatus: archived\n---\n");
        }
        if rng.next(4) == 0 {
            text.push_str("# Pump log\n");
        }
        for _ in 0..rng.next(9) {
            match rng.next(7) {
                0 => text.push_str("\n## Section\n"),
                1 => text.push_str("### Detail\n"),
                2 => text.push('\n'),
                3 => text.push_str("The pump is noisy.\n"),
                _ => {
                    for _ in 0..1 + rng.next(6) {
                        text.push_str(WORDS[rng.next(WORDS.len())]);
                        text.push(' ');
                    }
                    text.push('\n');
                }
            }
        }
        text
    }

    /// Paths for live notes; some under `Archive/` to exercise archived metadata.
    fn path(index: usize) -> String {
        if index % 5 == 4 {
            format!("Archive/Old {index}.md")
        } else {
            format!("Ops/Note {index}.md")
        }
    }

    const QUERIES: &[&str] = &[
        "pump",
        "blue hatch",
        "café",
        "frz-0082-b",
        "the",
        "noisy pump",
        "logger box backup",
        "東京",
        "absent words",
    ];

    /// The page as JSON, or the error's name, for comparing results.
    fn render(result: &Result<SearchPage, SearchError>) -> String {
        match result {
            Ok(page) => serde_json::to_string(page).unwrap(),
            Err(error) => format!("{error:?}"),
        }
    }

    /// An independent oracle: the search as it was before `SearchIndex`
    /// existed, kept verbatim. It builds BM25 from the chunk strings with
    /// `Bm25::new` and shares no ranking code with `rank`, so a regression in
    /// the shared code shows up as a difference from it.
    fn reference_search(
        notes: &[SearchNote<'_>],
        query: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<SearchPage, SearchError> {
        struct Candidate<'a> {
            path: &'a str,
            revision: &'a str,
            meta: NoteMeta,
            passage: Passage,
            chunk: String,
        }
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
        let ids: Vec<String> = candidates
            .iter()
            .map(|c| format!("{}:{}", c.path, c.passage.line))
            .collect();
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
                let (fingerprint, offset) =
                    cursor.split_once(':').ok_or(SearchError::InvalidCursor)?;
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

    /// Searches with the index, `search_notes` and the oracle, and asserts
    /// identical pages, following cursors.
    fn assert_same_pages(index: &SearchIndex, notes: &[(String, String, String)]) {
        let borrowed: Vec<SearchNote<'_>> = notes
            .iter()
            .map(|(path, source, revision)| SearchNote {
                path,
                source,
                revision,
            })
            .collect();
        for query in QUERIES {
            for limit in [1, 3, 20] {
                let mut cursor: Option<String> = None;
                loop {
                    let expected = reference_search(&borrowed, query, cursor.as_deref(), limit);
                    let via_notes = search_notes(&borrowed, query, cursor.as_deref(), limit);
                    let actual = index.search(query, cursor.as_deref(), limit);
                    assert_eq!(
                        render(&via_notes),
                        render(&expected),
                        "search_notes: query {query:?}, limit {limit}, cursor {cursor:?}"
                    );
                    assert_eq!(
                        render(&actual),
                        render(&expected),
                        "SearchIndex: query {query:?}, limit {limit}, cursor {cursor:?}"
                    );
                    match expected {
                        Ok(page) => match page.next_cursor {
                            Some(next) => cursor = Some(next),
                            None => break,
                        },
                        Err(_) => break,
                    }
                }
            }
        }
    }

    #[test]
    fn criteria_filter_folder_tags_type_property_dates_and_mode() {
        let base = SearchCriteria::default();
        assert_eq!(base.mode, SearchMode::Bm25);
        assert!(base.folder.is_none() && base.tags.is_empty() && base.properties.is_empty());
        assert!(base.validate().is_ok());

        let notes = [
            SearchNote {
                path: "Projects/Alpha.md",
                source: "---\ntype: Project\nstatus: active\nupdated: 2026-01-15\ncreated: 2025-12-01\ntags: [lab]\n---\n# Alpha\npump alpha #ops\n",
                revision: "r1",
            },
            SearchNote {
                path: "Projects/Beta.md",
                source: "---\ntype: Note\nstatus: archived\nupdated: 2026-06-01\ncreated: 2026-01-01\n---\n# Beta\npump beta\n",
                revision: "r2",
            },
            SearchNote {
                path: "Pro/Clash.md",
                source: "pump clash without frontmatter\n",
                revision: "r3",
            },
            SearchNote {
                path: "Projects/Gamma.md",
                source: "---\ntype: Project\nstatus: active\nupdated: 2024-05-05\n---\npump gamma #lab #ops\n",
                revision: "r4",
            },
        ];
        let paths = |c: &SearchCriteria| -> Vec<String> {
            let mut v: Vec<String> = search_notes_criteria(&notes, "pump", c, None, 20)
                .unwrap()
                .hits
                .iter()
                .map(|h| h.citation.path.clone())
                .collect();
            v.sort();
            v.dedup();
            v
        };
        assert_eq!(
            paths(&SearchCriteria::default()),
            [
                "Pro/Clash.md",
                "Projects/Alpha.md",
                "Projects/Beta.md",
                "Projects/Gamma.md"
            ]
        );
        // folder "Pro" is a path segment, not a prefix of "Projects"
        let c = SearchCriteria {
            folder: Some("Pro".into()),
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Pro/Clash.md"]);
        let c = SearchCriteria {
            folder: Some("Projects/".into()),
            ..Default::default()
        };
        assert_eq!(
            paths(&c),
            ["Projects/Alpha.md", "Projects/Beta.md", "Projects/Gamma.md"]
        );
        // tags: frontmatter + inline, descendants by default
        let c = SearchCriteria {
            tags: vec!["lab".into()],
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Alpha.md", "Projects/Gamma.md"]);
        let c = SearchCriteria {
            tags: vec!["#LAB".into()],
            tag_match: crate::metadata::TagMatch::Exact,
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Alpha.md", "Projects/Gamma.md"]);
        let c = SearchCriteria {
            tags: vec!["lab".into(), "ops".into()],
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Alpha.md", "Projects/Gamma.md"]);
        // type = frontmatter type, case-sensitive value, notes without frontmatter excluded
        let c = SearchCriteria {
            note_type: Some("Project".into()),
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Alpha.md", "Projects/Gamma.md"]);
        let c = SearchCriteria {
            note_type: Some("project".into()),
            ..Default::default()
        };
        assert!(paths(&c).is_empty());
        // properties key=value; missing property never matches
        let c = SearchCriteria {
            properties: vec![PropertyFilter {
                key: "status".into(),
                value: "active".into(),
            }],
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Alpha.md", "Projects/Gamma.md"]);
        let c = SearchCriteria {
            properties: vec![PropertyFilter {
                key: "status".into(),
                value: "archived".into(),
            }],
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Beta.md"]);
        // updated / created ranges are inclusive; a bound excludes notes missing that date
        let c = SearchCriteria {
            updated_from: Some("2026-01-01".into()),
            updated_to: Some("2026-01-31".into()),
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Alpha.md"]);
        let c = SearchCriteria {
            created_from: Some("2026-01-01".into()),
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Beta.md"]);
        let c = SearchCriteria {
            updated_from: Some("2026-06-01".into()),
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Beta.md"], "inclusive bound");
        // combined criteria
        let c = SearchCriteria {
            folder: Some("Projects".into()),
            note_type: Some("Project".into()),
            tags: vec!["lab".into()],
            updated_from: Some("2024-01-01".into()),
            updated_to: Some("2024-12-31".into()),
            mode: SearchMode::Hybrid,
            ..Default::default()
        };
        assert_eq!(paths(&c), ["Projects/Gamma.md"]);
        // invalid ranges and dates are refused before ranking
        let bad = SearchCriteria {
            updated_from: Some("2026-02-01".into()),
            updated_to: Some("2026-01-01".into()),
            ..Default::default()
        };
        assert!(bad.validate().is_err());
        assert!(matches!(
            search_notes_criteria(&notes, "pump", &bad, None, 20),
            Err(SearchError::InvalidCriteria)
        ));
        let bad2 = SearchCriteria {
            created_from: Some("not-a-date".into()),
            ..Default::default()
        };
        assert!(bad2.validate().is_err());
        assert!(matches!(
            search_notes_criteria(&notes, "pump", &bad2, None, 20),
            Err(SearchError::InvalidCriteria)
        ));
        // mode validation: hybrid is accepted by the pure path (falls back to bm25 without an embedder)
        assert_eq!(SearchMode::Hybrid.validate(), Ok(()));
        // cursor still works under filters and expires when criteria change
        let c = SearchCriteria {
            note_type: Some("Project".into()),
            ..Default::default()
        };
        let first = search_notes_criteria(&notes, "pump", &c, None, 1).unwrap();
        let cursor = first.next_cursor.clone().expect("second page");
        assert!(search_notes_criteria(&notes, "pump", &c, Some(&cursor), 20).is_ok());
        let other = SearchCriteria {
            note_type: Some("Note".into()),
            ..Default::default()
        };
        assert!(matches!(
            search_notes_criteria(&notes, "pump", &other, Some(&cursor), 20),
            Err(SearchError::CursorExpired)
        ));
        // index parity: SearchIndex::search_criteria matches stateless
        let mut index = SearchIndex::new();
        for n in &notes {
            index.upsert(n.path, n.source, n.revision);
        }
        let c = SearchCriteria {
            folder: Some("Projects".into()),
            tags: vec!["lab".into()],
            ..Default::default()
        };
        let a = search_notes_criteria(&notes, "pump", &c, None, 20).unwrap();
        let b = index.search_criteria("pump", &c, None, 20).unwrap();
        assert_eq!(
            serde_json::to_string(&a).unwrap(),
            serde_json::to_string(&b).unwrap()
        );
    }

    #[test]
    fn index_matches_search_notes_over_shuffled_upserts_and_removals() {
        let mut total_hits = 0;
        for seed in 0..12 {
            let mut rng = Lcg(seed + 1);
            let live = 6 + rng.next(10);
            let mut final_notes = Vec::new();
            let mut groups: Vec<Vec<Op>> = Vec::new();
            for index in 0..live {
                let path = path(index);
                let final_source = body(&mut rng);
                let revision = format!("rev-{seed}-{index}");
                let mut group = Vec::new();
                if rng.next(2) == 0 {
                    // An earlier version, replaced by the final text below.
                    group.push(Op::Upsert(path.clone(), body(&mut rng), "stale".to_owned()));
                }
                group.push(Op::Upsert(
                    path.clone(),
                    final_source.clone(),
                    revision.clone(),
                ));
                if rng.next(4) == 0 {
                    // Removed, then restored with the final text.
                    group.insert(
                        0,
                        Op::Upsert(path.clone(), body(&mut rng), "gone".to_owned()),
                    );
                    group.insert(1, Op::Remove(path.clone()));
                }
                groups.push(group);
                final_notes.push((path, final_source, revision));
            }
            for index in 0..3 {
                // Notes that end removed, and a removal for a path never added.
                let path = format!("Ops/Removed {index}.md");
                groups.push(vec![
                    Op::Upsert(path.clone(), body(&mut rng), "x".to_owned()),
                    Op::Remove(path),
                ]);
            }
            groups.push(vec![Op::Remove("Never/Added.md".to_owned())]);
            rng.shuffle(&mut groups);

            let mut index = SearchIndex::new();
            for op in groups.iter().flatten() {
                match op {
                    Op::Upsert(path, source, revision) => index.upsert(path, source, revision),
                    Op::Remove(path) => index.remove(path),
                }
            }
            assert_eq!(index.len(), final_notes.len(), "seed {seed}");
            assert_same_pages(&index, &final_notes);

            let borrowed: Vec<SearchNote<'_>> = final_notes
                .iter()
                .map(|(path, source, revision)| SearchNote {
                    path,
                    source,
                    revision,
                })
                .collect();
            total_hits += search_notes(&borrowed, "pump", None, 20)
                .map(|page| page.hits.len())
                .unwrap_or(0);
        }
        assert!(total_hits > 100, "the generated notes must produce hits");
    }

    #[derive(Clone)]
    enum Op {
        Upsert(String, String, String),
        Remove(String),
    }

    #[test]
    fn remove_drops_a_note_from_results() {
        let mut index = SearchIndex::new();
        index.upsert("Ops/a.md", "# A\npump in the basement\n", "ra");
        index.upsert("Ops/b.md", "# B\npump in the attic\n", "rb");
        assert_eq!(index.len(), 2);
        let before = index.search("pump", None, 20).unwrap();
        assert_eq!(before.hits.len(), 2);

        index.remove("Ops/a.md");
        index.remove("Ops/never.md");
        assert_eq!(index.len(), 1);
        let after = index.search("pump", None, 20).unwrap();
        assert_eq!(after.hits.len(), 1);
        assert_eq!(after.hits[0].citation.path, "Ops/b.md");

        index.clear();
        assert!(index.is_empty());
        assert!(index.search("pump", None, 20).unwrap().hits.is_empty());
    }

    #[test]
    fn upsert_replaces_the_text_at_the_same_path() {
        let mut index = SearchIndex::new();
        index.upsert("Ops/a.md", "# A\nold freezer\n", "r1");
        index.upsert("Ops/a.md", "# A\nnew pump\n", "r2");
        assert_eq!(index.len(), 1);
        assert!(index.search("freezer", None, 5).unwrap().hits.is_empty());
        let page = index.search("pump", None, 5).unwrap();
        assert_eq!(page.hits[0].citation.revision, "r2");
    }
}
