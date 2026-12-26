//! The most similar note pairs in a vault, for the graph's semantic edges:
//! a bounded list of pairs with a score in `0..1`, each pair once. No I/O:
//! the caller passes the notes it may read, exactly as for
//! [`crate::graph`], and nothing is written anywhere.
//!
//! Similarity is a TF-IDF cosine over one term vector per note. The terms
//! are the retrieval tokenizer's ([`crate::tokens`]) over the same indexed
//! text semantic search ranks (`Title > Heading: line` passages from
//! [`crate::parse_note`]), summed over a note's passages, weighted by the
//! IDF BM25 uses ([`crate::Bm25`]) so words every note shares weigh less.
//! That is the similarity available on every host without an embedding
//! index: the dense fusion in native search is a query-to-passage z-score
//! (unbounded, and it would embed the whole vault for one graph call),
//! while the web host has no index at all.
//!
//! Where a model reads the notes, [`NearNotes`] compares what they mean
//! instead: two texts that share no word can still say the same.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::{parse_note, tokens};

/// The lowest score returned. The graph maps `0.30..1.00` to opacity and
/// hides everything below; there is no user setting for it.
pub const MIN_SIMILARITY: f64 = 0.30;
/// Default neighbours per note.
pub const DEFAULT_PER_NOTE: usize = 5;
/// Default pairs in total.
pub const DEFAULT_MAX_PAIRS: usize = 2000;
/// The most neighbours per note any caller may ask for.
pub const MAX_PER_NOTE: usize = 50;
/// The most pairs any caller may ask for.
pub const MAX_PAIRS: usize = 10_000;

/// A note as the similar-pairs search reads it: its path and full source.
#[derive(Debug, Clone, Deserialize)]
pub struct SimilarNote {
    pub path: String,
    pub text: String,
}

/// One similar pair: `a` before `b` by path, `score` in `0.30..=1.00`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SimilarPair {
    pub a: String,
    pub b: String,
    pub score: f64,
}

/// What [`similar_pairs`] returns at most.
#[derive(Debug, Clone, Deserialize)]
pub struct SimilarOptions {
    /// Neighbours per note at most; clamped to `1..=MAX_PER_NOTE`.
    #[serde(default = "default_per_note")]
    pub per_note: usize,
    /// Pairs in total at most; clamped to `1..=MAX_PAIRS`.
    #[serde(default = "default_max_pairs")]
    pub max_pairs: usize,
}

fn default_per_note() -> usize {
    DEFAULT_PER_NOTE
}
fn default_max_pairs() -> usize {
    DEFAULT_MAX_PAIRS
}

impl Default for SimilarOptions {
    fn default() -> Self {
        Self {
            per_note: DEFAULT_PER_NOTE,
            max_pairs: DEFAULT_MAX_PAIRS,
        }
    }
}

impl SimilarOptions {
    /// The bounds any caller actually gets: at least one, at most the caps.
    fn bounded(&self) -> (usize, usize) {
        (
            self.per_note.clamp(1, MAX_PER_NOTE),
            self.max_pairs.clamp(1, MAX_PAIRS),
        )
    }
}

/// One note's term counts over its indexed passages.
fn note_counts(path: &str, text: &str) -> HashMap<String, usize> {
    let parsed = parse_note(path, text);
    let mut counts: HashMap<String, usize> = HashMap::new();
    for passage in &parsed.passages {
        for term in tokens(&parsed.chunk_text(passage)) {
            *counts.entry(term).or_default() += 1;
        }
    }
    counts
}

/// The dot product of two count vectors weighted by `idf` twice (once per
/// side); the norms come from [`weighted_norm`].
fn weighted_dot(
    left: &HashMap<String, usize>,
    right: &HashMap<String, usize>,
    idf: &HashMap<String, f64>,
) -> f64 {
    // Iterate the smaller side for the dot product.
    let (small, big) = if left.len() <= right.len() {
        (left, right)
    } else {
        (right, left)
    };
    let mut dot = 0.0;
    for (term, count) in small {
        if let Some(other) = big.get(term) {
            let weight = idf[term];
            dot += (*count as f64) * weight * (*other as f64) * weight;
        }
    }
    dot
}

/// The weighted norm of one count vector under `idf`.
fn weighted_norm(counts: &HashMap<String, usize>, idf: &HashMap<String, f64>) -> f64 {
    counts
        .iter()
        .map(|(term, count)| {
            let weight = (*count as f64) * idf[term];
            weight * weight
        })
        .sum::<f64>()
        .sqrt()
}

fn round6(value: f64) -> f64 {
    (value * 1e6).round() / 1e6
}

/// The top similar pairs of `notes`: score at least [`MIN_SIMILARITY`], each
/// pair once (`a < b` by path, no self pairs), at most
/// `options.per_note` neighbours per note and `options.max_pairs` pairs in
/// total. Order is score descending, then paths ascending, so the result
/// does not depend on the input order. A repeated path keeps its first
/// note; a note with no indexed terms pairs with nothing.
pub fn similar_pairs(notes: &[SimilarNote], options: &SimilarOptions) -> Vec<SimilarPair> {
    let (per_note, max_pairs) = options.bounded();
    // Sort by path first (keeping the first note at each path), so the
    // answer never depends on the caller's order.
    let mut ordered: Vec<&SimilarNote> = Vec::with_capacity(notes.len());
    let mut seen: std::collections::HashSet<&str> = std::collections::HashSet::new();
    let mut by_path: Vec<&SimilarNote> = notes.iter().collect();
    by_path.sort_by(|a, b| a.path.cmp(&b.path));
    for note in by_path {
        if seen.insert(note.path.as_str()) {
            ordered.push(note);
        }
    }
    if ordered.len() < 2 {
        return Vec::new();
    }
    let vectors: Vec<HashMap<String, usize>> = ordered
        .iter()
        .map(|note| note_counts(&note.path, &note.text))
        .collect();
    // The IDF BM25 computes over these notes (same formula): a term in
    // every note carries almost no weight, a rare term carries the most.
    let count = ordered.len() as f64;
    let mut frequency: HashMap<&str, usize> = HashMap::new();
    for vector in &vectors {
        for term in vector.keys() {
            *frequency.entry(term.as_str()).or_default() += 1;
        }
    }
    let idf: HashMap<String, f64> = frequency
        .into_iter()
        .map(|(term, n)| {
            let n = n as f64;
            (term.to_owned(), (1.0 + (count - n + 0.5) / (n + 0.5)).ln())
        })
        .collect();

    // Every pair at or over the floor, best first. The exact bounds are
    // applied greedily in this order, so a pair dropped for a full
    // neighbourhood never blocks a weaker disjoint pair, and the result
    // stays deterministic.
    // Only pairs sharing a term can score above zero; an inverted index
    // lists them without comparing every pair of notes.
    let mut postings: HashMap<&str, Vec<usize>> = HashMap::new();
    for (index, vector) in vectors.iter().enumerate() {
        for term in vector.keys() {
            postings.entry(term.as_str()).or_default().push(index);
        }
    }
    let norms: Vec<f64> = vectors
        .iter()
        .map(|vector| weighted_norm(vector, &idf))
        .collect();
    let mut sharing: std::collections::HashSet<(usize, usize)> = std::collections::HashSet::new();
    // A term in very many notes is boilerplate for candidacy: in a large
    // vault its posting list alone would pair up most notes. Pairs are
    // generated from the rarer terms they share (their weighted dot is
    // dominated by those); small vaults keep every term.
    for notes_with_term in postings.values() {
        if ordered.len() > 512 && notes_with_term.len() > 256 {
            continue;
        }
        for (position, &i) in notes_with_term.iter().enumerate() {
            for &j in &notes_with_term[position + 1..] {
                sharing.insert((i, j));
            }
        }
    }
    let mut candidates: Vec<(f64, usize, usize)> = Vec::new();
    for (i, j) in sharing {
        let dot = weighted_dot(&vectors[i], &vectors[j], &idf);
        let score = if dot <= 0.0 || norms[i] <= 0.0 || norms[j] <= 0.0 {
            0.0
        } else {
            (dot / (norms[i] * norms[j])).min(1.0)
        };
        if score >= MIN_SIMILARITY {
            candidates.push((round6(score), i, j));
        }
    }
    candidates.sort_by(|a, b| {
        b.0.total_cmp(&a.0)
            .then_with(|| ordered[a.1].path.cmp(&ordered[b.1].path))
            .then_with(|| ordered[a.2].path.cmp(&ordered[b.2].path))
    });
    let found = candidates
        .into_iter()
        .map(|(score, i, j)| (score, ordered[i].path.as_str(), ordered[j].path.as_str()));
    choose(found, per_note, max_pairs)
}

/// The pairs that fit the bounds, from candidates in order, best first.
fn choose<'a>(
    candidates: impl IntoIterator<Item = (f64, &'a str, &'a str)>,
    per_note: usize,
    max_pairs: usize,
) -> Vec<SimilarPair> {
    let mut neighbours: HashMap<&str, usize> = HashMap::new();
    let mut pairs: Vec<SimilarPair> = Vec::new();
    for (score, a, b) in candidates {
        if pairs.len() >= max_pairs {
            break;
        }
        let of = |path| neighbours.get(path).copied().unwrap_or(0);
        if of(a) >= per_note || of(b) >= per_note {
            continue;
        }
        *neighbours.entry(a).or_default() += 1;
        *neighbours.entry(b).or_default() += 1;
        pairs.push(SimilarPair {
            a: a.to_owned(),
            b: b.to_owned(),
            score,
        });
    }
    pairs
}

/// How many of its nearest notes each note keeps.
const KEPT: usize = 32;

struct NearNote {
    /// The direction of all its passages together, of length one.
    vector: Vec<f32>,
    /// The nearest other notes with their cosine, best first.
    near: Vec<(f32, String)>,
}

/// Which notes mean much the same, from the vectors a model gave for their
/// passages. A note is compared with the others when it is read, so the
/// answer is there when it is asked for and a changed note costs one pass.
#[derive(Default)]
pub struct NearNotes {
    notes: HashMap<String, NearNote>,
}

/// Puts `path` in its place among the nearest, if it is near enough.
fn keep(near: &mut Vec<(f32, String)>, score: f32, path: &str) {
    if near.len() == KEPT && near.last().is_some_and(|(last, _)| score <= *last) {
        return;
    }
    let at = near.partition_point(|(other, _)| *other >= score);
    near.insert(at, (score, path.to_owned()));
    near.truncate(KEPT);
}

impl NearNotes {
    /// Takes the vectors of a note's passages; `floor` is the cosine below
    /// which two notes have nothing to do with each other.
    pub fn set<'a>(
        &mut self,
        path: &str,
        passages: impl IntoIterator<Item = &'a [f32]>,
        floor: f32,
    ) {
        self.remove(path);
        let mut vector: Vec<f32> = Vec::new();
        for passage in passages {
            if vector.is_empty() {
                vector = passage.to_vec();
            } else {
                vector.iter_mut().zip(passage).for_each(|(a, b)| *a += b);
            }
        }
        let norm = vector.iter().map(|value| value * value).sum::<f32>().sqrt();
        if norm <= f32::EPSILON {
            return;
        }
        vector.iter_mut().for_each(|value| *value /= norm);
        let mut near = Vec::new();
        for (other, note) in &mut self.notes {
            let score = dot(&vector, &note.vector);
            if score >= floor {
                keep(&mut near, score, other);
                keep(&mut note.near, score, path);
            }
        }
        self.notes
            .insert(path.to_owned(), NearNote { vector, near });
    }

    pub fn remove(&mut self, path: &str) {
        if self.notes.remove(path).is_none() {
            return;
        }
        for note in self.notes.values_mut() {
            note.near.retain(|(_, other)| other != path);
        }
    }

    pub fn clear(&mut self) {
        self.notes.clear();
    }

    /// The most similar pairs of the notes `can_read` allows, within the same
    /// bounds and order as [`similar_pairs`]. `floor` becomes the lowest score.
    pub fn pairs(
        &self,
        options: &SimilarOptions,
        floor: f32,
        can_read: impl Fn(&str) -> bool,
    ) -> Vec<SimilarPair> {
        let (per_note, max_pairs) = options.bounded();
        let mut found: HashMap<(&str, &str), f64> = HashMap::new();
        for (path, note) in &self.notes {
            if !can_read(path) {
                continue;
            }
            for (score, other) in &note.near {
                if can_read(other) {
                    let pair = if path < other {
                        (path.as_str(), other.as_str())
                    } else {
                        (other.as_str(), path.as_str())
                    };
                    found.insert(pair, shown(*score, floor));
                }
            }
        }
        let mut candidates: Vec<(f64, &str, &str)> = found
            .into_iter()
            .map(|((a, b), score)| (score, a, b))
            .collect();
        candidates.sort_by(|a, b| {
            b.0.total_cmp(&a.0)
                .then_with(|| (a.1, a.2).cmp(&(b.1, b.2)))
        });
        choose(candidates, per_note, max_pairs)
    }
}

/// The score a caller sees. Models differ in how close unrelated texts are, the graph does not know
/// that: `floor..=1` becomes [`MIN_SIMILARITY`]`..=1`.
pub fn shown(score: f32, floor: f32) -> f64 {
    let part = f64::from((score - floor) / (1.0 - floor).max(f32::EPSILON)).clamp(0.0, 1.0);
    round6(MIN_SIMILARITY + part * (1.0 - MIN_SIMILARITY))
}

/// Eight sums side by side, which the compiler turns into vector code.
fn dot(a: &[f32], b: &[f32]) -> f32 {
    let mut sums = [0.0_f32; 8];
    let (left, left_rest) = a.as_chunks::<8>();
    let (right, right_rest) = b.as_chunks::<8>();
    let rest: f32 = left_rest.iter().zip(right_rest).map(|(a, b)| a * b).sum();
    for (a, b) in left.iter().zip(right) {
        for at in 0..8 {
            sums[at] += a[at] * b[at];
        }
    }
    sums.iter().sum::<f32>() + rest
}

/// The request [`similar_pairs_json`] reads.
#[derive(Debug, Deserialize)]
pub struct SimilarRequest {
    pub notes: Vec<SimilarNote>,
    #[serde(default)]
    pub options: SimilarOptions,
}

/// The similar pairs of a JSON request (for WebAssembly and the desktop):
/// `{"notes": [{"path", "text"}], "options"?}` in, a JSON array of
/// [`SimilarPair`] out (empty vault: `[]`). Errors are in words.
pub fn similar_pairs_json(request: &str) -> Result<String, String> {
    let request: SimilarRequest = serde_json::from_str(request)
        .map_err(|error| format!("The similar-pairs request is invalid: {error}"))?;
    serde_json::to_string(&similar_pairs(&request.notes, &request.options))
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair(a: &str, b: &str, score: f64) -> SimilarPair {
        SimilarPair {
            a: a.into(),
            b: b.into(),
            score,
        }
    }

    #[test]
    fn an_empty_vector_has_no_self_similarity() {
        let idf = HashMap::new();
        let empty: HashMap<String, usize> = HashMap::new();
        assert_eq!(weighted_dot(&empty, &empty, &idf), 0.0);
        assert_eq!(weighted_norm(&empty, &idf), 0.0);
    }

    #[test]
    fn notes_near_in_meaning_pair_up_and_follow_every_change() {
        let mut near = NearNotes::default();
        let all = |near: &NearNotes| {
            near.pairs(&SimilarOptions::default(), 0.5, |_| true)
                .into_iter()
                .map(|pair| format!("{}-{} {:.2}", pair.a, pair.b, pair.score))
                .collect::<Vec<_>>()
        };
        near.set("Tide", [&[1.0, 0.0][..], &[0.8, 0.6]], 0.5);
        near.set("Moon", [&[1.0, 0.0][..]], 0.5);
        near.set("Tax", [&[0.0, 1.0][..]], 0.5);
        near.set("Empty", [], 0.5);
        assert_eq!(all(&near), ["Moon-Tide 0.93"]);
        near.set("Moon", [&[0.0, 1.0][..]], 0.5);
        assert_eq!(all(&near), ["Moon-Tax 1.00"]);
        let shut = near.pairs(&SimilarOptions::default(), 0.5, |path| path != "Tax");
        assert!(shut.is_empty(), "a client learns only of notes it may read");
        near.remove("Tax");
        assert!(all(&near).is_empty());
    }

    #[test]
    fn bounds_are_clamped() {
        assert_eq!(
            SimilarOptions {
                per_note: 0,
                max_pairs: 0
            }
            .bounded(),
            (1, 1)
        );
        assert_eq!(
            SimilarOptions {
                per_note: usize::MAX,
                max_pairs: usize::MAX
            }
            .bounded(),
            (MAX_PER_NOTE, MAX_PAIRS)
        );
        assert_eq!(pair("A.md", "B.md", 1.0).score, 1.0);
    }

    #[test]
    #[ignore = "timing measurement, run explicitly"]
    fn ten_thousand_notes_in_meaning() {
        let mut near = NearNotes::default();
        let vector = |seed: usize| -> Vec<f32> {
            (0..384)
                .map(|at| (((seed / 10 * 7919 + at * 104_729 + seed) % 997) as f32 - 498.0) / 498.0)
                .collect()
        };
        let start = std::time::Instant::now();
        for note in 0..10_000 {
            near.set(&format!("Note {note}.md"), [vector(note).as_slice()], 0.45);
        }
        eprintln!("10000 notes compared in {:?}", start.elapsed());
        let start = std::time::Instant::now();
        near.set("Note 5.md", [vector(7).as_slice()], 0.45);
        eprintln!("one change in {:?}", start.elapsed());
        let start = std::time::Instant::now();
        let pairs = near.pairs(&SimilarOptions::default(), 0.45, |_| true);
        eprintln!("{} pairs in {:?}", pairs.len(), start.elapsed());
    }

    /// 1,000-note synthetic vault timing; run with `--ignored`.
    #[test]
    #[ignore = "timing measurement, run explicitly"]
    fn similar_pairs_on_a_1000_note_vault() {
        let mut notes = Vec::with_capacity(1000);
        for i in 0..1000usize {
            // Each note shares a small topic vocabulary with its neighbours
            // plus its own words, so real candidate pairs exist.
            let topic = i / 10;
            let mut words: Vec<String> = (0..20).map(|k| format!("t{topic:03}w{k:02}")).collect();
            words.extend((0..10).map(|k| format!("n{i:04}w{k:02}")));
            notes.push(SimilarNote {
                path: format!("Notes/Note {i:04}.md"),
                text: format!("# Heading {i}\n\n{}\n", words.join(" ")),
            });
        }
        let start = std::time::Instant::now();
        let pairs = similar_pairs(&notes, &SimilarOptions::default());
        eprintln!(
            "1000 notes -> {} pairs in {:?}",
            pairs.len(),
            start.elapsed()
        );
        assert!(!pairs.is_empty());
        assert!(pairs.iter().all(|p| p.score >= MIN_SIMILARITY));
    }
}
