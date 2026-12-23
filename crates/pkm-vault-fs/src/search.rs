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

use crate::vector_store::{Entries, Persisted, VectorStore};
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
    vectors: Mutex<HashMap<String, Arc<[f32]>>>,
    /// Optional persistent copy outside the vault. Failures to write it never
    /// fail a search; they are counted in `store_errors`.
    store: Mutex<StoreState>,
    store_errors: std::sync::atomic::AtomicUsize,
}

#[derive(Default)]
struct StoreState {
    store: Option<VectorStore>,
    /// Vectors not yet written because another process held the lock.
    unsaved: Entries,
}

/// Compact the vector file when it holds more than this many times the live
/// passages.
const COMPACT_FACTOR: usize = 2;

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

struct Candidate {
    /// SHA-256 of `chunk`, the key for cached terms and vectors.
    key: String,
    /// The note carries every tag the search requires.
    tagged: bool,
    /// The note passes every non-tag criterion (folder/type/property/dates).
    criteria_ok: bool,
    path: Arc<str>,
    revision: Arc<str>,
    meta: Arc<NoteMeta>,
    passage: Passage,
    chunk: String,
}

impl DenseIndex {
    /// The vectors of `passages` (key and text), in their order; embeds and
    /// stores those that are missing.
    pub(crate) fn vectors_of(
        &self,
        passages: &[(String, &str)],
    ) -> Result<Vec<Arc<[f32]>>, String> {
        let mut slots: Vec<Option<Arc<[f32]>>> = {
            let vectors = self
                .vectors
                .lock()
                .map_err(|_| "embedding cache poisoned")?;
            passages
                .iter()
                .map(|(key, _)| vectors.get(key).cloned())
                .collect()
        };
        let mut computed: HashMap<&str, Arc<[f32]>> = HashMap::new();
        for (slot, (key, chunk)) in slots.iter_mut().zip(passages) {
            if slot.is_none() {
                let vector = match computed.get(key.as_str()) {
                    Some(vector) => Arc::clone(vector),
                    None => {
                        let vector: Arc<[f32]> = self.embedder.embed_document(chunk)?.into();
                        computed.insert(key, Arc::clone(&vector));
                        vector
                    }
                };
                *slot = Some(vector);
            }
        }
        if !computed.is_empty() {
            let computed: Vec<(String, Arc<[f32]>)> = computed
                .into_iter()
                .map(|(key, vector)| (key.to_owned(), vector))
                .collect();
            self.vectors
                .lock()
                .map_err(|_| "embedding cache poisoned")?
                .extend(computed.iter().cloned());
            self.save(computed, None);
        }
        Ok(slots.into_iter().flatten().collect())
    }

    /// Forgets the vectors of every passage but `live`.
    pub(crate) fn keep_only(&self, live: &std::collections::HashSet<String>) {
        let Ok(mut vectors) = self.vectors.lock() else {
            return;
        };
        vectors.retain(|key, _| live.contains(key));
        let entries = vectors
            .iter()
            .map(|(key, vector)| (key.clone(), Arc::clone(vector)))
            .collect();
        drop(vectors);
        self.save(Vec::new(), Some(entries));
    }

    /// Appends `computed` to the file, and rewrites it once most of it is not
    /// in `live`.
    fn save(&self, computed: Vec<(String, Arc<[f32]>)>, live: Option<Vec<(String, Arc<[f32]>)>>) {
        let Ok(mut state) = self.store.lock() else {
            return;
        };
        let StoreState { store, unsaved } = &mut *state;
        let Some(store) = store.as_mut() else {
            return;
        };
        unsaved.extend(computed);
        let mut outcome = store.append(unsaved);
        if matches!(outcome, Ok(Persisted::Written)) {
            unsaved.clear();
            if let Some(live) = live
                && store.records() > COMPACT_FACTOR * live.len().max(1)
            {
                outcome = store.rewrite(&live);
            }
        }
        // A busy lock is not an error: the vectors stay in memory and a later
        // call writes them.
        if outcome.is_err() {
            self.store_errors
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        }
    }
}

impl Candidate {
    fn id(&self) -> String {
        format!("{}:{}", self.path, self.passage.line)
    }
}

impl Vault {
    /// Enables hybrid search with a local embedding model. Without it, search
    /// ranks with BM25 alone. Every view of the vault uses it at once, so an
    /// app can load the model after the vault opened.
    pub fn set_embedder(&self, embedder: Arc<dyn PassageEmbedder>) {
        self.replace_dense(Some(Arc::new(DenseIndex {
            embedder,
            vectors: Mutex::new(HashMap::new()),
            store: Mutex::new(StoreState::default()),
            store_errors: std::sync::atomic::AtomicUsize::new(0),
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
        let (store, entries) =
            VectorStore::open(dir, &dense.embedder.version(), &dense.embedder.identity())?;
        let loaded = entries.len();
        dense
            .vectors
            .lock()
            .map_err(|_| io::Error::other("embedding cache poisoned"))?
            .extend(entries);
        *dense
            .store
            .lock()
            .map_err(|_| io::Error::other("vector store poisoned"))? = StoreState {
            store: Some(store),
            unsaved: Vec::new(),
        };
        Ok(loaded)
    }

    /// Writes to the persistent vector store that failed since opening.
    pub fn vector_store_errors(&self) -> usize {
        self.dense().map_or(0, |dense| {
            dense
                .store_errors
                .load(std::sync::atomic::Ordering::Relaxed)
        })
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
                        let parsed = parse_note(path, note.source());
                        let passages: Vec<(String, Passage, String)> = parsed
                            .passages
                            .iter()
                            .map(|passage| {
                                let chunk = parsed.chunk_text(passage);
                                let key = pkm_core::Note::from_source(chunk.clone())
                                    .revision()
                                    .to_string();
                                (key, passage.clone(), chunk)
                            })
                            .collect();
                        // A note that changed while it was read is re-read
                        // next time, never served stale.
                        let after = crate::sync_replica::Stamp::of_file(&file)?;
                        let kept = if after == stamp {
                            stamp
                        } else {
                            crate::sync_replica::Stamp::NEVER
                        };
                        let entry = Arc::new(CachedNote {
                            stamp: kept,
                            passages,
                            revision: note.revision().to_string().into(),
                            meta: Arc::new(parsed.meta.clone()),
                            tags: pkm_retrieval::metadata::tags(note.source()).into(),
                            source: Arc::<str>::from(note.source()),
                        });
                        cache.insert(path.to_owned(), Arc::clone(&entry));
                        entry
                    }
                };
                visited.push(path.to_owned());
                let tagged = required.is_empty() || tags_pass(&entry.tags, &required, tag_match);
                let criteria_ok =
                    note_passes_criteria(path, &entry.source, &folder, &properties, criteria);
                let path: Arc<str> = path.into();
                for (key, passage, chunk) in &entry.passages {
                    candidates.push(Candidate {
                        key: key.clone(),
                        tagged,
                        criteria_ok,
                        path: Arc::clone(&path),
                        revision: Arc::clone(&entry.revision),
                        meta: Arc::clone(&entry.meta),
                        passage: passage.clone(),
                        chunk: chunk.clone(),
                    });
                }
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

    /// Embeds every passage not yet cached. Returns vectors in candidate order,
    /// or the embedding error. With `prune`, forgets passages no longer present.
    fn passage_vectors(
        dense: &DenseIndex,
        candidates: &[&Candidate],
        prune: bool,
    ) -> Result<Vec<Arc<[f32]>>, String> {
        let passages: Vec<(String, &str)> = candidates
            .iter()
            .map(|candidate| (candidate.key.clone(), candidate.chunk.as_str()))
            .collect();
        let vectors = dense.vectors_of(&passages)?;
        if prune {
            dense.keep_only(&passages.into_iter().map(|(key, _)| key).collect());
        }
        Ok(vectors)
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
            let parsed = parse_note(path, note.source());
            let shared: Arc<str> = (*path).into();
            let revision: Arc<str> = note.revision().to_string().into();
            let meta = Arc::new(parsed.meta.clone());
            for passage in &parsed.passages {
                let chunk = parsed.chunk_text(passage);
                candidates.push(Candidate {
                    key: pkm_core::Note::from_source(chunk.clone())
                        .revision()
                        .to_string(),
                    tagged: true,
                    criteria_ok: true,
                    path: Arc::clone(&shared),
                    revision: Arc::clone(&revision),
                    meta: Arc::clone(&meta),
                    chunk,
                    passage: passage.clone(),
                });
            }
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
        let vectors = dense
            .vectors
            .lock()
            .map_err(|_| io::Error::other("embedding cache poisoned"))?;
        let pending = candidates
            .iter()
            .filter(|candidate| !vectors.contains_key(&candidate.key))
            .count();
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
        Self::passage_vectors(&dense, &all, false).map_err(io::Error::other)?;
        Ok(before)
    }

    /// Builds BM25 over the candidates from cached terms, tokenizing only new
    /// chunks, and forgets terms of chunks no longer in the vault.
    fn bm25(&self, candidates: &[Candidate]) -> Result<Bm25, VaultError> {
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
                        .entry(candidate.key.clone())
                        .or_insert_with(|| Arc::new(TermCounts::new(&candidate.chunk))),
                )
            })
            .collect();
        if cache.len() > 2 * candidates.len().max(1) {
            let live: std::collections::HashSet<&str> = candidates
                .iter()
                .map(|candidate| candidate.key.as_str())
                .collect();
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
        let candidates = self.candidates()?;
        let all: Vec<&Candidate> = candidates.iter().collect();
        let embedded = {
            let vectors = dense
                .vectors
                .lock()
                .map_err(|_| io::Error::other("embedding cache poisoned"))?;
            let missing: std::collections::HashSet<&str> = all
                .iter()
                .map(|candidate| candidate.key.as_str())
                .filter(|key| !vectors.contains_key(*key))
                .collect();
            missing.len()
        };
        // A scoped client sees part of the vault and must not prune the
        // vectors other clients share.
        Self::passage_vectors(&dense, &all, self.access.read.is_none())
            .map_err(io::Error::other)?;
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
        let (folder, tags, _properties) = normalized_parts(criteria);
        let tag_match = criteria.tag_match;
        let candidates = if query.trim().is_empty() {
            Vec::new()
        } else {
            self.criteria_candidates(criteria)?
        };
        let index = self.bm25(&candidates)?;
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
        if criteria.mode == SearchMode::Hybrid
            && let Some(dense) = self.dense()
            && !scope.is_empty()
        {
            let in_scope: Vec<&Candidate> = scope.iter().map(|&index| &candidates[index]).collect();
            let dense_scores = dense.embedder.embed_query(query).and_then(|vector| {
                let whole_vault = folder.is_none() && tags.is_empty() && self.access.read.is_none();
                let vectors = Self::passage_vectors(&dense, &in_scope, whole_vault)?;
                Ok(vectors
                    .iter()
                    .map(|passage| vector.iter().zip(passage.iter()).map(|(a, b)| a * b).sum())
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
                        path: candidate.path.to_string(),
                        revision: candidate.revision.to_string(),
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
    for entry in directory.entries()? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| !name.starts_with('.')) else {
            continue;
        };
        let kind = entry.file_type()?;
        let path = format!("{prefix}{name}");
        if kind.is_dir() {
            if !access.may_enter(&path) {
                continue;
            }
            let child = directory.open_dir_nofollow(name)?;
            visit_files(&child, &format!("{path}/"), access, notes_only, visit)?;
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
