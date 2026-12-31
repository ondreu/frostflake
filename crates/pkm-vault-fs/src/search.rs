use std::collections::HashMap;
use std::io;
use std::sync::{Arc, Mutex};

use cap_fs_ext::DirExt;
use cap_std::fs::Dir;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

use pkm_retrieval::metadata::{TagMatch, tags_pass};
pub use pkm_retrieval::search::{PropertyFilter, SearchCriteria, SearchMode};
use pkm_retrieval::{
    Bm25, DENSE_SHARE, LEXICAL_VERSION, NoteMeta, Passage, PassageEmbedder, TermCounts,
    duplicate_key, fuse_zscore, parse_note,
};

use crate::vector_store::{Key, Vectors, key_of};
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
    pub score: f64,
    /// The note's first level-one heading, or its file name.
    pub title: String,
    /// Headings above the passage, outermost first.
    pub heading_path: Vec<String>,
    /// `updated` from the note's frontmatter. It dates the note, not the line.
    pub note_updated: Option<String>,
    /// The note has `status: archived` or lives under `Archive/`.
    pub note_archived: bool,
}

#[derive(Debug, Serialize)]
pub struct SearchPage {
    /// The ranking that ordered these hits. Cursors are valid only for it.
    pub ranking: String,
    pub hits: Vec<SearchHit>,
    pub next_cursor: Option<String>,
}

/// Whether hybrid search has vectors for a set of notes. Lexical search has no
/// index: every query reads the saved Markdown, so it always reflects writes.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DenseState {
    /// No embedding model; search ranks with BM25 alone.
    Unavailable,
    /// Every passage of the notes has a vector.
    Current,
    /// Some passages have no vector yet. The next hybrid search embeds them
    /// before ranking, so results still reflect the saved text, only slower.
    Pending,
}

/// What [`Vault::warm_index`] did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct WarmedIndex {
    pub passages: usize,
    /// Passages embedded by this call rather than loaded from the cache.
    pub embedded: usize,
}

#[derive(Debug, Serialize)]
pub struct IndexStatus {
    /// The ranking search uses when every passage can be embedded.
    pub ranking: String,
    pub dense: DenseState,
    /// Passages of the notes without a vector.
    pub pending_passages: usize,
}

/// Results beyond this rank are not returned; agents refine the query instead.
pub const MAX_RESULTS: usize = 50;
/// Longer passages are cited and shown up to this many bytes.
pub const MAX_EXCERPT_BYTES: usize = 480;

pub(crate) fn fold(text: &str) -> String {
    text.nfkd()
        .filter(|character| !is_combining_mark(*character))
        .flat_map(char::to_lowercase)
        .collect()
}

/// Dense retrieval state: the embedder and vectors of passages seen so far,
/// keyed by the SHA-256 of their chunk text. Derived data, never in the vault.
pub(crate) struct DenseIndex {
    pub(crate) embedder: Arc<dyn PassageEmbedder>,
    /// On the disk, outside the vault, once [`Vault::persist_vectors`] says
    /// where. Failures to write them never fail a search; they are counted.
    vectors: Mutex<Vectors>,
}

/// BM25 terms of chunks seen so far, keyed like vectors by chunk text hash,
/// and the per-note search candidates behind them. Both are derived data,
/// shared between views of a vault so each client ranks and parses once.
#[derive(Default)]
pub(crate) struct TermCache {
    terms: Mutex<HashMap<String, Arc<TermCounts>>>,
    candidates: CandidateCache,
}

/// One note's criteria-independent search data: its parsed passages with
/// chunk text and keys, its tags, and its source (for criteria checks that
/// read frontmatter again). Kept in [`CandidateCache`] under the file's
/// [`Stamp`](crate::sync_replica::Stamp), so a search over an unchanged
/// vault does not re-read and re-parse every note (December 12 perf work:
/// a repeat search on a 10,000-note vault fell from ~520 ms to the cost of
/// walking the tree and re-scoring).
struct CachedNote {
    /// The file as read; a note that changed while it was read is stored
    /// under `Stamp::NEVER` and re-read next time.
    stamp: crate::sync_replica::Stamp,
    /// (key, passage, chunk) per passage, in source order.
    passages: Vec<(String, Passage, String)>,
    revision: Arc<str>,
    meta: Arc<NoteMeta>,
    /// Normalized tags, for the per-query tag filter.
    tags: Arc<[String]>,
    /// The note source, for frontmatter criteria checks.
    source: Arc<str>,
}

/// Per-note search candidates seen so far, by vault path. Derived data,
/// never in the vault; shared between views of a vault like the term cache.
#[derive(Default)]
pub(crate) struct CandidateCache(Mutex<HashMap<String, Arc<CachedNote>>>);

/// One passage of a note.
struct Candidate {
    note: Arc<CachedNote>,
    /// Which of the note's passages.
    at: usize,
    /// The note carries every tag the search requires.
    tagged: bool,
    /// The note passes every non-tag criterion (folder/type/property/dates).
    criteria_ok: bool,
    path: Arc<str>,
}

impl DenseIndex {
    fn vectors(&self) -> std::sync::MutexGuard<'_, Vectors> {
        self.vectors
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// The slots of the vectors of `chunks`, in their order; embeds those that
    /// are missing.
    pub(crate) fn slots_of(&self, chunks: &[&str]) -> Result<Vec<u32>, String> {
        let keys: Vec<Key> = chunks.iter().map(|chunk| key_of(chunk)).collect();
        let known: Vec<Option<u32>> = {
            let vectors = self.vectors();
            keys.iter().map(|key| vectors.slot(key)).collect()
        };
        let mut computed: HashMap<Key, u32> = HashMap::new();
        let mut slots = Vec::with_capacity(chunks.len());
        for ((known, key), chunk) in known.into_iter().zip(&keys).zip(chunks) {
            slots.push(match known.or_else(|| computed.get(key).copied()) {
                Some(slot) => slot,
                None => {
                    // The model works outside the lock.
                    let vector = self.embedder.embed_document(chunk)?;
                    let slot = self.vectors().add(key, &vector)?;
                    computed.insert(*key, slot);
                    slot
                }
            });
        }
        Ok(slots)
    }

    /// How many of `chunks` have no vector yet, each counted once per place.
    fn missing(&self, chunks: &[&str]) -> usize {
        let vectors = self.vectors();
        let missing = |chunk: &&&str| vectors.slot(&key_of(chunk)).is_none();
        chunks.iter().filter(missing).count()
    }

    pub(crate) fn reading(&self) -> crate::vector_store::Reading {
        self.vectors().reading()
    }

    /// Forgets the vectors in every slot but `live`.
    pub(crate) fn keep_only(&self, live: impl IntoIterator<Item = u32>) {
        self.vectors().keep_only(live);
    }

    /// Writes what is not in the file yet.
    pub(crate) fn write(&self) {
        self.vectors().write();
    }
}

impl Candidate {
    fn id(&self) -> String {
        format!("{}:{}", self.path, self.passage().line)
    }

    fn passage(&self) -> &Passage {
        &self.note.passages[self.at].1
    }

    fn chunk(&self) -> &str {
        &self.note.passages[self.at].2
    }

    /// SHA-256 of the chunk, the key for cached terms.
    fn key(&self) -> &str {
        &self.note.passages[self.at].0
    }
}

impl CachedNote {
    fn read(path: &str, note: &pkm_core::Note, stamp: crate::sync_replica::Stamp) -> Self {
        let parsed = parse_note(path, note.source());
        let passages = parsed
            .passages
            .iter()
            .map(|passage| {
                let chunk = parsed.chunk_text(passage);
                let key = pkm_core::Revision::of(chunk.as_bytes()).to_string();
                (key, passage.clone(), chunk)
            })
            .collect();
        Self {
            stamp,
            passages,
            revision: note.revision().to_string().into(),
            meta: Arc::new(parsed.meta.clone()),
            tags: pkm_retrieval::metadata::tags(note.source()).into(),
            source: Arc::<str>::from(note.source()),
        }
    }
}

/// What a question is answered from in a large vault.
pub(crate) struct Likely {
    pub(crate) paths: Vec<String>,
    /// How many notes there are, and with each word.
    pub(crate) notes: usize,
    pub(crate) frequency: HashMap<String, usize>,
}

/// Notes that are read for one question in a large vault.
pub(crate) const LIKELY: usize = 2_000;

impl Vault {
    /// Enables hybrid search with a local embedding model. Without it, search
    /// ranks with BM25 alone. Every view of the vault uses it at once, so an
    /// app can load the model after the vault opened.
    pub fn set_embedder(&self, embedder: Arc<dyn PassageEmbedder>) {
        self.replace_dense(Some(Arc::new(DenseIndex {
            vectors: Mutex::new(Vectors::new(embedder.identity())),
            embedder,
        })));
    }

    /// Back to search by words: forgets the model and the vectors in memory.
    pub fn clear_embedder(&self) {
        self.replace_dense(None);
    }

    fn replace_dense(&self, dense: Option<Arc<DenseIndex>>) {
        *self
            .dense
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = dense;
        self.finder.forget_vectors();
    }

    pub fn has_embedder(&self) -> bool {
        self.dense().is_some()
    }

    pub(crate) fn dense(&self) -> Option<Arc<DenseIndex>> {
        self.dense
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    /// Keeps passage vectors in `dir`, outside the vault, so a restart does
    /// not embed unchanged passages again (see [`default_index_dir`]). Call
    /// after [`Vault::set_embedder`]. Returns the number of vectors loaded.
    pub fn persist_vectors(&self, dir: &std::path::Path) -> io::Result<usize> {
        let Some(dense) = self.dense() else {
            return Ok(0);
        };
        let model = &dense.embedder;
        let vectors = Vectors::open(dir, &model.version(), model.identity())?;
        let loaded = vectors.len();
        *dense.vectors() = vectors;
        Ok(loaded)
    }

    /// Writes to the persistent vector store that failed since opening.
    pub fn vector_store_errors(&self) -> usize {
        self.dense().map_or(0, |dense| dense.vectors().errors)
    }

    /// The ranking that `search` uses when every passage can be embedded.
    pub fn ranking(&self) -> String {
        match &self.dense() {
            None => format!("bm25-{LEXICAL_VERSION}"),
            Some(dense) => format!(
                "hybrid-{}-z{DENSE_SHARE}-{LEXICAL_VERSION}",
                dense.embedder.version()
            ),
        }
    }

    fn candidates(&self) -> Result<Vec<Candidate>, VaultError> {
        self.tagged_candidates(&[], TagMatch::Descendants)
    }

    /// All passages; with `required` tags (normalized), `tagged` marks the
    /// passages of notes that match every one of them under `tag_match`.
    fn tagged_candidates(
        &self,
        required: &[String],
        tag_match: TagMatch,
    ) -> Result<Vec<Candidate>, VaultError> {
        self.criteria_candidates(&SearchCriteria {
            tags: required.to_vec(),
            tag_match,
            ..SearchCriteria::default()
        })
    }

    fn criteria_candidates(&self, criteria: &SearchCriteria) -> Result<Vec<Candidate>, VaultError> {
        let (folder, required, properties) = normalized_parts(criteria);
        let tag_match = criteria.tag_match;
        let mut candidates = Vec::new();
        let mut cache = self
            .terms
            .candidates
            .0
            .lock()
            .map_err(|_| io::Error::other("candidate cache poisoned"))?;
        let mut visited: Vec<String> = Vec::new();
        visit_notes(
            &self.root,
            "",
            &self.access,
            &mut |directory, name, path| {
                let stamp = crate::sync_replica::Stamp::read(directory, name)?;
                let cached = cache
                    .get(path)
                    .filter(|entry| entry.stamp == stamp)
                    .map(Arc::clone);
                let entry = match cached {
                    Some(entry) => entry,
                    None => {
                        let (note, file) = match load_note(directory, name.as_ref()) {
                            Ok(loaded) => loaded,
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
                        // A note that changed while it was read is re-read
                        // next time, never served stale.
                        let after = crate::sync_replica::Stamp::of_file(&file)?;
                        let kept = if after == stamp {
                            stamp
                        } else {
                            crate::sync_replica::Stamp::NEVER
                        };
                        let entry = Arc::new(CachedNote::read(path, &note, kept));
                        cache.insert(path.to_owned(), Arc::clone(&entry));
                        entry
                    }
                };
                visited.push(path.to_owned());
                let tagged = required.is_empty() || tags_pass(&entry.tags, &required, tag_match);
                let criteria_ok =
                    note_passes_criteria(path, &entry.source, &folder, &properties, criteria);
                let path: Arc<str> = path.into();
                candidates.extend((0..entry.passages.len()).map(|at| Candidate {
                    note: Arc::clone(&entry),
                    at,
                    tagged,
                    criteria_ok,
                    path: Arc::clone(&path),
                }));
                Ok(())
            },
        )?;
        if cache.len() > 2 * visited.len() + 1024 {
            // Forget notes that are gone, like the tag cache does. A narrower
            // client also evicts entries a wider one reads again later.
            let live: std::collections::HashSet<&str> =
                visited.iter().map(String::as_str).collect();
            cache.retain(|path, _| live.contains(path.as_str()));
        }
        drop(cache);
        Ok(candidates)
    }

    /// Embeds every passage not yet cached. Returns slots in candidate order,
    /// or the embedding error. With `prune`, forgets passages no longer present.
    fn passage_slots(
        dense: &DenseIndex,
        passages: &[&Candidate],
        prune: bool,
    ) -> Result<Vec<u32>, String> {
        let chunks: Vec<&str> = passages.iter().map(|passage| passage.chunk()).collect();
        let slots = dense.slots_of(&chunks)?;
        if prune {
            dense.keep_only(slots.iter().copied());
        } else {
            dense.write();
        }
        Ok(slots)
    }

    /// Candidates from the given vault-relative notes; missing notes are skipped.
    fn note_candidates(&self, paths: &[&str]) -> Result<Vec<Candidate>, VaultError> {
        let mut candidates = Vec::new();
        for path in paths {
            // Only notes are searched; sheets are not indexed.
            if !std::path::Path::new(path)
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
            {
                continue;
            }
            let note = match self.read_note(path) {
                Ok(note) => note,
                Err(VaultError::Io(error)) if error.kind() == io::ErrorKind::NotFound => continue,
                Err(VaultError::NotRegularFile) => continue,
                Err(error) => return Err(error),
            };
            let stamp = crate::sync_replica::Stamp::NEVER;
            let note = Arc::new(CachedNote::read(path, &note, stamp));
            let path: Arc<str> = (*path).into();
            candidates.extend((0..note.passages.len()).map(|at| Candidate {
                note: Arc::clone(&note),
                at,
                tagged: true,
                criteria_ok: true,
                path: Arc::clone(&path),
            }));
        }
        Ok(candidates)
    }

    /// Reports whether hybrid search has vectors for every passage of `paths`,
    /// for example right after a write.
    pub fn index_status(&self, paths: &[&str]) -> Result<IndexStatus, VaultError> {
        let Some(dense) = self.dense() else {
            return Ok(IndexStatus {
                ranking: self.ranking(),
                dense: DenseState::Unavailable,
                pending_passages: 0,
            });
        };
        let candidates = self.note_candidates(paths)?;
        let chunks: Vec<&str> = candidates.iter().map(Candidate::chunk).collect();
        let pending = dense.missing(&chunks);
        Ok(IndexStatus {
            ranking: self.ranking(),
            dense: if pending == 0 {
                DenseState::Current
            } else {
                DenseState::Pending
            },
            pending_passages: pending,
        })
    }

    /// Embeds passages of `paths` that have no vector yet. Returns how many.
    pub fn embed_notes(&self, paths: &[&str]) -> Result<usize, VaultError> {
        let Some(dense) = self.dense() else {
            return Ok(0);
        };
        let candidates = self.note_candidates(paths)?;
        let before = self.index_status(paths)?.pending_passages;
        let all: Vec<&Candidate> = candidates.iter().collect();
        Self::passage_slots(&dense, &all, false).map_err(io::Error::other)?;
        Ok(before)
    }

    /// Builds BM25 over the candidates from cached terms, tokenizing only new
    /// chunks, and forgets terms of chunks no longer in the vault.
    /// `likely`: how many notes there are, and with each word, when these are
    /// only some of them.
    fn bm25(
        &self,
        candidates: &[Candidate],
        likely: Option<(usize, HashMap<String, usize>)>,
    ) -> Result<Bm25, VaultError> {
        if let Some((count, frequency)) = likely {
            let counts = candidates
                .iter()
                .map(|candidate| Arc::new(TermCounts::new(candidate.chunk())));
            return Ok(Bm25::from_likely(counts, count, &frequency));
        }
        let mut cache = self
            .terms
            .terms
            .lock()
            .map_err(|_| io::Error::other("term cache poisoned"))?;
        let documents: Vec<Arc<TermCounts>> = candidates
            .iter()
            .map(|candidate| {
                Arc::clone(
                    cache
                        .entry(candidate.key().to_owned())
                        .or_insert_with(|| Arc::new(TermCounts::new(candidate.chunk()))),
                )
            })
            .collect();
        if cache.len() > 2 * candidates.len().max(1) {
            let live: std::collections::HashSet<&str> =
                candidates.iter().map(Candidate::key).collect();
            cache.retain(|key, _| live.contains(key.as_str()));
        }
        Ok(Bm25::from_counts(documents))
    }

    /// Embeds every passage in the vault so the first search does not wait.
    /// Returns how many passages the vault has and how many were embedded
    /// now (the others came from the cache), or the embedding error.
    pub fn warm_index(&self) -> Result<WarmedIndex, VaultError> {
        let Some(dense) = self.dense() else {
            return Ok(WarmedIndex::default());
        };
        if self.is_large()? {
            // One note after the other, as the app does: not all at once.
            while {
                let read = self.meaning_step(std::time::Duration::from_secs(1))?;
                read.done < read.total
            } {}
            return Ok(WarmedIndex {
                passages: dense.vectors().len(),
                embedded: 0,
            });
        }
        let candidates = self.candidates()?;
        let all: Vec<&Candidate> = candidates.iter().collect();
        let embedded = {
            let vectors = dense.vectors();
            let missing: std::collections::HashSet<&str> = all
                .iter()
                .filter(|candidate| vectors.slot(&key_of(candidate.chunk())).is_none())
                .map(|candidate| candidate.key())
                .collect();
            missing.len()
        };
        // A scoped client sees part of the vault and must not prune the
        // vectors other clients share.
        Self::passage_slots(&dense, &all, self.access.read.is_none()).map_err(io::Error::other)?;
        Ok(WarmedIndex {
            passages: all.len(),
            embedded,
        })
    }

    /// Searches current UTF-8 Markdown source. Each page is a fresh read of the vault.
    pub fn search(
        &self,
        query: &str,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<SearchPage, VaultError> {
        self.search_in(query, None, cursor, limit)
    }

    /// Searches notes under `folder` (a vault-relative folder path without a
    /// trailing slash), or the whole vault. BM25 statistics always cover the
    /// whole vault; the folder limits which passages are ranked.
    pub fn search_in(
        &self,
        query: &str,
        folder: Option<&str>,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<SearchPage, VaultError> {
        self.search_filtered(query, folder, &[], TagMatch::Descendants, cursor, limit)
    }

    /// Like [`Vault::search_in`], ranking only notes that match every tag in
    /// `tags` under `tag_match` (tags compared after
    /// [`pkm_retrieval::metadata::normalize_tag`]). With
    /// [`TagMatch::Descendants`] a filter also matches tags below it. The
    /// filter applies before ranking and pagination.
    pub fn search_filtered(
        &self,
        query: &str,
        folder: Option<&str>,
        tags: &[&str],
        tag_match: TagMatch,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<SearchPage, VaultError> {
        let criteria = SearchCriteria {
            folder: folder.map(str::to_owned),
            tags: tags.iter().map(|t| (*t).to_owned()).collect(),
            tag_match,
            mode: if self.dense().is_some() {
                SearchMode::Hybrid
            } else {
                SearchMode::Bm25
            },
            ..SearchCriteria::default()
        };
        self.search_criteria(query, &criteria, cursor, limit)
    }

    pub fn search_criteria(
        &self,
        query: &str,
        criteria: &SearchCriteria,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<SearchPage, VaultError> {
        criteria
            .validate()
            .map_err(|_| VaultError::InvalidSearchCriteria)?;
        let limit = limit.clamp(1, 20);
        let (folder, tags, properties) = normalized_parts(criteria);
        let tag_match = criteria.tag_match;
        let mut mode = criteria.mode;
        let (candidates, likely) = if query.trim().is_empty() {
            (Vec::new(), None)
        } else if self.is_large()? {
            // What the model has not read is not read for one question.
            if !self.meaning_ready() {
                mode = SearchMode::Bm25;
            }
            let likely = self.likely_notes(query, criteria, mode)?;
            let paths: Vec<&str> = likely.paths.iter().map(String::as_str).collect();
            let known = (likely.notes, likely.frequency);
            let mut candidates = self.note_candidates(&paths)?;
            for one in &mut candidates {
                one.tagged = tags.is_empty() || tags_pass(&one.note.tags, &tags, tag_match);
                let source = &one.note.source;
                one.criteria_ok =
                    note_passes_criteria(&one.path, source, &folder, &properties, criteria);
            }
            (candidates, Some(known))
        } else {
            (self.criteria_candidates(criteria)?, None)
        };
        let in_part = likely.is_some();
        let index = self.bm25(&candidates, likely)?;
        let keyword = index.scores(query);
        let scope: Vec<usize> = (0..candidates.len())
            .filter(|&index| {
                candidates[index].tagged
                    && candidates[index].criteria_ok
                    && folder.as_deref().is_none_or(|folder| {
                        candidates[index]
                            .path
                            .strip_prefix(folder)
                            .is_some_and(|rest| rest.starts_with('/'))
                    })
            })
            .collect();

        let mut ranking = format!("bm25-{LEXICAL_VERSION}");
        let mut scored: Vec<(f64, usize)> = scope
            .iter()
            .filter(|&&index| keyword[index] > 0.0)
            .map(|&index| (keyword[index], index))
            .collect();
        if mode == SearchMode::Hybrid
            && let Some(dense) = self.dense()
            && !scope.is_empty()
        {
            let in_scope: Vec<&Candidate> = scope.iter().map(|&index| &candidates[index]).collect();
            let dense_scores = dense.embedder.embed_query(query).and_then(|vector| {
                let whole_vault =
                    !in_part && folder.is_none() && tags.is_empty() && self.access.read.is_none();
                let slots = Self::passage_slots(&dense, &in_scope, whole_vault)?;
                let scores = dense
                    .reading()
                    .scores(&vector)
                    .map_err(|error| error.to_string())?;
                Ok(slots
                    .iter()
                    .map(|slot| scores.get(*slot).unwrap_or(0.0))
                    .collect::<Vec<f32>>())
            });
            // A failed embedding degrades to BM25; the ranking tag says so.
            if let Ok(dense_scores) = dense_scores {
                let lexical: Vec<f64> = scope.iter().map(|&index| keyword[index]).collect();
                scored = fuse_zscore(&lexical, &dense_scores, DENSE_SHARE)
                    .into_iter()
                    .zip(scope.iter().copied())
                    .collect();
                ranking = self.ranking();
            }
        }
        let ids: Vec<String> = candidates.iter().map(Candidate::id).collect();
        scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| ids[a.1].cmp(&ids[b.1])));
        let mut seen = std::collections::HashSet::new();
        let hits: Vec<SearchHit> = scored
            .into_iter()
            .filter(|(_, index)| seen.insert(duplicate_key(&candidates[*index].passage().text)))
            .take(MAX_RESULTS)
            .map(|(score, index)| {
                let candidate = &candidates[index];
                let text = &candidate.passage().text;
                let mut cut = text.len().min(MAX_EXCERPT_BYTES);
                while !text.is_char_boundary(cut) {
                    cut -= 1;
                }
                SearchHit {
                    citation: Citation {
                        path: candidate.path.to_string(),
                        revision: candidate.note.revision.to_string(),
                        start_byte: candidate.passage().start,
                        end_byte: candidate.passage().start + cut,
                    },
                    excerpt: text[..cut].to_owned(),
                    score: (score * 1e6).round() / 1e6,
                    title: candidate.note.meta.title.clone(),
                    heading_path: candidate.passage().headings.clone(),
                    note_updated: candidate.note.meta.updated.clone(),
                    note_archived: candidate.note.meta.archived,
                }
            })
            .collect();

        let is_default = folder.is_none()
            && tags.is_empty()
            && criteria.note_type.is_none()
            && criteria.properties.is_empty()
            && criteria.updated_from.is_none()
            && criteria.updated_to.is_none()
            && criteria.created_from.is_none()
            && criteria.created_to.is_none()
            && criteria.mode == SearchMode::Bm25;
        let snapshot = if is_default {
            if tags.is_empty() {
                serde_json::to_string(&(&ranking, query, folder.as_deref(), &tags, &hits))
            } else {
                serde_json::to_string(&(
                    &ranking,
                    query,
                    folder.as_deref(),
                    &tags,
                    tag_match,
                    &hits,
                ))
            }
        } else {
            let effective_ranking = match criteria.mode {
                SearchMode::Bm25 => ranking.clone(),
                SearchMode::Hybrid => {
                    if self.dense().is_some() {
                        ranking.clone()
                    } else {
                        format!("hybrid-{LEXICAL_VERSION}")
                    }
                }
            };
            serde_json::to_string(&(
                &effective_ranking,
                query,
                &folder,
                &tags,
                tag_match,
                &criteria.properties,
                &criteria.note_type,
                &criteria.updated_from,
                &criteria.updated_to,
                &criteria.created_from,
                &criteria.created_to,
                criteria.mode,
                &hits,
            ))
        }
        .map_err(io::Error::other)?;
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
            ranking,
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

fn json_text_value(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.clone(),
        serde_json::Value::Bool(flag) => flag.to_string(),
        serde_json::Value::Number(number) => number.to_string(),
        serde_json::Value::Null => "null".to_owned(),
        other => other.to_string(),
    }
}

fn valid_date_text(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

fn normalized_parts(
    criteria: &SearchCriteria,
) -> (Option<String>, Vec<String>, Vec<PropertyFilter>) {
    let folder = criteria
        .folder
        .as_deref()
        .map(|v| v.trim_matches('/').to_owned())
        .filter(|v| !v.is_empty());
    let mut tags: Vec<String> = criteria
        .tags
        .iter()
        .map(|t| pkm_retrieval::metadata::normalize_tag(t))
        .filter(|t| !t.is_empty())
        .collect();
    tags.sort();
    tags.dedup();
    let properties: Vec<PropertyFilter> = criteria
        .properties
        .iter()
        .filter(|p| !p.key.trim().is_empty())
        .cloned()
        .collect();
    (folder, tags, properties)
}

fn note_passes_criteria(
    path: &str,
    source: &str,
    folder: &Option<String>,
    properties: &[PropertyFilter],
    criteria: &SearchCriteria,
) -> bool {
    if let Some(folder) = folder
        && !path
            .strip_prefix(folder.as_str())
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    {
        return false;
    }
    if criteria.note_type.is_none()
        && properties.is_empty()
        && criteria.updated_from.is_none()
        && criteria.updated_to.is_none()
        && criteria.created_from.is_none()
        && criteria.created_to.is_none()
    {
        return true;
    }
    let Some(fm) = pkm_retrieval::metadata::frontmatter(source) else {
        return false;
    };
    let Some(serde_json::Value::Object(object)) = fm.value else {
        return false;
    };
    if let Some(wanted) = criteria.note_type.as_deref() {
        let value = object.get("type").and_then(|v| match v {
            serde_json::Value::String(t) => Some(t.trim()),
            _ => None,
        });
        if value != Some(wanted) {
            return false;
        }
    }
    for property in properties {
        let value = object.get(&property.key).map(json_text_value);
        if value.as_deref() != Some(property.value.as_str()) {
            return false;
        }
    }
    let date_of = |key: &str| -> Option<String> {
        object.get(key).and_then(|v| match v {
            serde_json::Value::String(t) => {
                Some(t.trim().to_owned()).filter(|t| valid_date_text(t))
            }
            _ => None,
        })
    };
    if criteria.updated_from.is_some() || criteria.updated_to.is_some() {
        let Some(updated) = date_of("updated") else {
            return false;
        };
        if let Some(from) = criteria.updated_from.as_deref()
            && updated.as_str() < from
        {
            return false;
        }
        if let Some(to) = criteria.updated_to.as_deref()
            && updated.as_str() > to
        {
            return false;
        }
    }
    if criteria.created_from.is_some() || criteria.created_to.is_some() {
        let Some(created) = date_of("created") else {
            return false;
        };
        if let Some(from) = criteria.created_from.as_deref()
            && created.as_str() < from
        {
            return false;
        }
        if let Some(to) = criteria.created_to.as_deref()
            && created.as_str() > to
        {
            return false;
        }
    }
    true
}

/// Visits the Markdown notes under `directory` that `access` may read,
/// skipping hidden entries, symbolic links, and folders outside the scope.
pub(crate) fn visit_notes(
    directory: &Dir,
    prefix: &str,
    access: &crate::access::Access,
    visit: &mut impl FnMut(&Dir, &str, &str) -> Result<(), VaultError>,
) -> Result<(), VaultError> {
    visit_files(directory, prefix, access, true, visit)
}

/// Visits every regular file this client may read, outside hidden folders;
/// only `.md` files when `notes_only`.
pub(crate) fn visit_files(
    directory: &Dir,
    prefix: &str,
    access: &crate::access::Access,
    notes_only: bool,
    visit: &mut impl FnMut(&Dir, &str, &str) -> Result<(), VaultError>,
) -> Result<(), VaultError> {
    visit_shown(directory, prefix, access, notes_only, false, visit)
}

/// The same, with the hidden notes that hold the properties of canvases,
/// drawings and tables: for what follows links, never for what lists files.
pub(crate) fn visit_files_and_companions(
    directory: &Dir,
    access: &crate::access::Access,
    visit: &mut impl FnMut(&Dir, &str, &str) -> Result<(), VaultError>,
) -> Result<(), VaultError> {
    visit_shown(directory, "", access, false, true, visit)
}

/// Deleted or renamed after its folder was read. It is no longer there, and
/// the rest of the vault still is: one such file must not fail every link.
pub(crate) fn is_gone(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::NotFound
}

fn visit_shown(
    directory: &Dir,
    prefix: &str,
    access: &crate::access::Access,
    notes_only: bool,
    companions: bool,
    visit: &mut impl FnMut(&Dir, &str, &str) -> Result<(), VaultError>,
) -> Result<(), VaultError> {
    let entries = match directory.entries() {
        // Only the vault itself has to be there.
        Err(error) if is_gone(&error) && !prefix.is_empty() => return Ok(()),
        entries => entries?,
    };
    for entry in entries {
        let entry = match entry {
            Err(error) if is_gone(&error) && !prefix.is_empty() => return Ok(()),
            entry => entry?,
        };
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| {
            !name.starts_with('.')
                || companions && pkm_core::companion::companion_owner(name).is_some()
        }) else {
            continue;
        };
        let kind = match entry.file_type() {
            Err(error) if is_gone(&error) => continue,
            kind => kind?,
        };
        if kind.is_dir() && name.starts_with('.') {
            continue;
        }
        let path = format!("{prefix}{name}");
        if kind.is_dir() {
            if !access.may_enter(&path) {
                continue;
            }
            let child = match directory.open_dir_nofollow(name) {
                Err(error) if is_gone(&error) => continue,
                child => child?,
            };
            let prefix = format!("{path}/");
            visit_shown(&child, &prefix, access, notes_only, companions, visit)?;
        } else if kind.is_file()
            && (!notes_only
                || std::path::Path::new(name)
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("md")))
            && access.can_read(&path)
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
    fn a_folder_deleted_meanwhile_does_not_hide_the_others() {
        let vault = tempfile::tempdir().unwrap();
        for folder in ["A", "B", "C"] {
            fs::create_dir(vault.path().join(folder)).unwrap();
            fs::write(vault.path().join(folder).join("n.md"), "").unwrap();
        }
        let root = Dir::open_ambient_dir(vault.path(), cap_std::ambient_authority()).unwrap();
        let mut found = Vec::new();
        visit_files(
            &root,
            "",
            &crate::access::Access::default(),
            false,
            &mut |_, _, path| {
                // The folder's names were read before this.
                for folder in ["A", "B", "C"] {
                    if !path.starts_with(folder) {
                        fs::remove_dir_all(vault.path().join(folder)).unwrap();
                    }
                }
                found.push(path.to_owned());
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(found.len(), 1, "{found:?}");
    }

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
