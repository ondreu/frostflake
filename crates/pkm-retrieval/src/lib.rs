//! Retrieval scoring shared by desktop, MCP, and later mobile and web.
//!
//! This crate has no I/O. It splits Markdown into passages, builds the text that
//! is indexed for each passage, scores passages with BM25, and fuses BM25 with
//! dense similarities by z-score. Storage, embedding inference, pagination, and
//! citations live in the callers, so every platform ranks with the same code.
//!
//! The behavior mirrors `scripts/evaluate_rag.py`, where the default was chosen:
//! passages are the non-blank lines outside the frontmatter that are not ATX
//! headings, indexed as `Title > Heading > Subheading: line`.

pub mod backlink_context;
pub mod bases;
mod bases_edit;
pub mod bulk;
pub mod file_backlinks;
pub mod find;
pub mod graph;
pub mod link_update;
pub mod links;
pub mod metadata;
mod property_links;
pub mod search;
pub mod similar;
pub mod tags;
pub mod task_api;
pub mod task_move;
pub mod task_objects;
pub mod vector_codec;

use std::collections::HashMap;
use std::sync::Arc;

use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

/// BM25 term-frequency saturation.
pub const BM25_K1: f64 = 1.2;
/// BM25 length normalization.
pub const BM25_B: f64 = 0.75;
/// Share of the dense z-score in the hybrid; BM25 gets the rest.
pub const DENSE_SHARE: f64 = 0.7;
/// Identifies the chunk template, the BM25 constants, and the tokenizer.
/// Change it whenever any of them changes so cursors and derived data expire.
pub const LEXICAL_VERSION: &str = "title-bm25-k1.2-b0.75-t1";

/// Note-level metadata used to rank and to explain results.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct NoteMeta {
    /// The first level-one heading, or the file name without its extension.
    pub title: String,
    /// `updated: YYYY-MM-DD` from the frontmatter, if present and well formed.
    pub updated: Option<String>,
    /// `status: archived` in the frontmatter, or a path under `Archive/`.
    pub archived: bool,
}

/// One indexed line. Byte offsets refer to the original source, including a BOM.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Passage {
    /// One-based line number in the source.
    pub line: usize,
    pub start: usize,
    pub end: usize,
    /// The line without its line ending.
    pub text: String,
    /// Headings above the line, outermost first, excluding the title heading.
    pub headings: Vec<String>,
}

/// A parsed note: metadata and passages in source order.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ParsedNote {
    pub meta: NoteMeta,
    pub passages: Vec<Passage>,
}

impl ParsedNote {
    /// The text indexed for a passage: `Title > Heading > ...: line`.
    /// Citations always use the passage's own byte range.
    pub fn chunk_text(&self, passage: &Passage) -> String {
        let mut text = self.meta.title.clone();
        for heading in &passage.headings {
            text.push_str(" > ");
            text.push_str(heading);
        }
        text.push_str(": ");
        text.push_str(&passage.text);
        text
    }
}

fn valid_date(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

/// Splits a note into passages. Never fails: anything it does not understand
/// is indexed as plain lines, so a malformed note stays searchable.
pub fn parse_note(path: &str, source: &str) -> ParsedNote {
    let bom = if source.starts_with('\u{feff}') { 3 } else { 0 };
    let body = &source[bom..];
    let mut lines = Vec::new();
    let mut offset = bom;
    for raw in body.split_inclusive('\n') {
        let content = raw.strip_suffix('\n').unwrap_or(raw);
        let content = content.strip_suffix('\r').unwrap_or(content);
        lines.push((offset, content));
        offset += raw.len();
    }

    let mut meta = NoteMeta {
        archived: path.starts_with("Archive/"),
        ..NoteMeta::default()
    };
    let mut first = 0;
    // An Obsidian Excalidraw drawing (`excalidraw-plugin` in the frontmatter):
    // its text elements are indexed, its scene data and the plugin's banner are not.
    let mut drawing = false;
    if let Some(front) = metadata::frontmatter(source) {
        let value = |key: &str| front.value.as_ref()?.get(key);
        let text = |key: &str| value(key).and_then(serde_json::Value::as_str);
        meta.updated = text("updated")
            .filter(|day| valid_date(day))
            .map(str::to_owned);
        meta.archived |= text("status") == Some("archived");
        drawing = value("excalidraw-plugin").is_some();
        first = lines.partition_point(|(start, _)| *start < front.end_byte);
    }

    let (headings, fences) = pkm_syntax::parsed::with_parsed(source, |parsed| {
        let fences = pkm_syntax::query::fence_lines(source, parsed.tree());
        (parsed.headings(), fences)
    });
    let name = path.rsplit('/').next().unwrap_or(path);
    meta.title = if drawing {
        // The plugin's `# Excalidraw Data` heading is not the drawing's title.
        let lower = name.to_lowercase();
        let cut = [".excalidraw.md", ".md"]
            .iter()
            .find(|suffix| lower.ends_with(*suffix))
            .map_or(0, |suffix| suffix.len());
        name[..name.len() - cut].to_owned()
    } else {
        headings
            .iter()
            .find(|heading| heading.level == 1)
            .map(|heading| heading.text.clone())
            .unwrap_or_else(|| {
                name.strip_suffix(".md")
                    .or_else(|| name.strip_suffix(".MD"))
                    .unwrap_or(name)
                    .to_owned()
            })
    };

    let mut stack: Vec<(usize, String)> = Vec::new();
    let mut passages = Vec::new();
    let mut next_heading = 0;
    // In a drawing: inside the `## Drawing` section, and whether its fenced block has opened.
    let mut scene: Option<bool> = None;
    for (index, (start, line)) in lines.iter().enumerate().skip(first) {
        if drawing {
            let trimmed = line.trim();
            let fence = trimmed.starts_with("```") || trimmed.starts_with("~~~");
            match scene {
                Some(opened) => {
                    if fence {
                        scene = if opened { None } else { Some(true) };
                    }
                    continue;
                }
                None if trimmed == "## Drawing" => {
                    scene = Some(false);
                    continue;
                }
                None if trimmed == "%%"
                    || (trimmed.starts_with("==")
                        && trimmed.to_lowercase().contains("switch to excalidraw view")) =>
                {
                    continue;
                }
                None => {}
            }
        }
        while next_heading < headings.len() && headings[next_heading].range.end <= *start {
            next_heading += 1;
        }
        if let Some(heading) = headings.get(next_heading)
            && !heading.quoted
            && heading.range.start < start + line.len().max(1)
        {
            if *start <= heading.range.start {
                stack.retain(|(depth, _)| *depth < heading.level as usize);
                if !(heading.level == 1 && heading.text == meta.title) {
                    stack.push((heading.level as usize, heading.text.clone()));
                }
            }
            continue;
        }
        if line.trim().is_empty() || fences.binary_search(start).is_ok() {
            continue;
        }
        passages.push(Passage {
            line: index + 1,
            start: *start,
            end: start + line.len(),
            text: (*line).to_owned(),
            headings: stack.iter().map(|(_, name)| name.clone()).collect(),
        });
    }
    ParsedNote { meta, passages }
}

/// What a template put into a note calls that note and its type: the heading
/// that opens it, or the file's name, and the `type` of its properties, empty
/// without one.
pub fn template_names(source: &str, path: &str) -> (String, String) {
    let heading = pkm_syntax::parsed::with_parsed(source, |parsed| {
        let tree = parsed.tree();
        pkm_syntax::query::opening_heading(source, tree)
            .map(|heading| pkm_syntax::query::words(source, tree, heading))
    });
    let title = heading
        .filter(|words| !words.is_empty())
        .unwrap_or_else(|| task_api::note_title(path).to_owned());
    let kind = metadata::frontmatter(source)
        .and_then(|front| front.value?.get("type")?.as_str().map(str::to_owned))
        .unwrap_or_default();
    (title, kind)
}

/// Case- and accent-folds text: lowercase, NFKD, combining marks removed.
pub fn fold(text: &str) -> String {
    let mut lowered = String::with_capacity(text.len());
    for character in text.chars() {
        // Python's casefold maps ß to "ss"; keep the same terms.
        if character == 'ß' || character == 'ẞ' {
            lowered.push_str("ss");
        } else {
            lowered.extend(character.to_lowercase());
        }
    }
    lowered
        .nfkd()
        .filter(|character| !is_combining_mark(*character))
        .collect()
}

const STOPWORDS: &[&str] = &[
    "a", "an", "and", "are", "as", "at", "be", "by", "can", "do", "does", "for", "from", "how",
    "i", "if", "in", "is", "it", "of", "on", "or", "should", "the", "to", "was", "what", "when",
    "where", "which", "who", "why", "with",
];

fn is_word(character: char) -> bool {
    character.is_alphanumeric() || character == '_'
}

/// A light English suffix stripper; enough to match common inflections.
pub fn stem(word: &str) -> String {
    let count = word.chars().count();
    let mut word = word.to_owned();
    if word.ends_with("ies") && count > 4 {
        word.truncate(word.len() - 3);
        word.push('y');
    } else if ["sses", "shes", "ches", "xes", "zes"]
        .iter()
        .any(|suffix| word.ends_with(suffix))
    {
        word.truncate(word.len() - 2);
    } else if word.ends_with('s') && !word.ends_with("ss") && count > 3 {
        word.truncate(word.len() - 1);
    }
    for suffix in ["ing", "ed"] {
        if word.ends_with(suffix) && word.chars().count() - suffix.len() >= 3 {
            word.truncate(word.len() - suffix.len());
            break;
        }
    }
    if word.ends_with('e') && word.chars().count() > 4 {
        word.truncate(word.len() - 1);
    }
    word
}

/// BM25 terms. Tokens are runs of word characters joined by `-` or `.`.
/// Tokens with digits stay whole so identifiers match exactly; others are
/// split, filtered for stop words, and stemmed.
pub fn tokens(text: &str) -> Vec<String> {
    let folded = fold(text);
    let characters: Vec<char> = folded.chars().collect();
    let mut terms = Vec::new();
    let mut index = 0;
    while index < characters.len() {
        if !is_word(characters[index]) {
            index += 1;
            continue;
        }
        let start = index;
        while index < characters.len() && is_word(characters[index]) {
            index += 1;
        }
        while index + 1 < characters.len()
            && matches!(characters[index], '-' | '.')
            && is_word(characters[index + 1])
        {
            index += 1;
            while index < characters.len() && is_word(characters[index]) {
                index += 1;
            }
        }
        let token: String = characters[start..index].iter().collect();
        if token.chars().any(char::is_numeric) {
            terms.push(token);
            continue;
        }
        for word in token.split(['-', '.']) {
            if !word.is_empty() && !STOPWORDS.contains(&word) {
                terms.push(stem(word));
            }
        }
    }
    terms
}

/// The BM25 terms of one document. Computing them is the expensive part of
/// indexing, so callers may cache them per document text and reuse them.
#[derive(Debug, Default)]
pub struct TermCounts {
    counts: HashMap<String, usize>,
    length: usize,
}

impl TermCounts {
    pub fn new(text: &str) -> Self {
        let terms = tokens(text);
        let length = terms.len();
        let mut counts: HashMap<String, usize> = HashMap::new();
        for term in terms {
            *counts.entry(term).or_default() += 1;
        }
        Self { counts, length }
    }
}

/// A BM25 index over a fixed list of documents.
pub struct Bm25 {
    documents: Vec<Arc<TermCounts>>,
    average: f64,
    idf: HashMap<String, f64>,
}

impl Bm25 {
    pub fn new<'a>(texts: impl IntoIterator<Item = &'a str>) -> Self {
        Self::from_counts(
            texts
                .into_iter()
                .map(|text| Arc::new(TermCounts::new(text))),
        )
    }

    /// Builds the index from precomputed terms, with the same scores as [`Bm25::new`].
    pub fn from_counts(documents: impl IntoIterator<Item = Arc<TermCounts>>) -> Self {
        let documents: Vec<Arc<TermCounts>> = documents.into_iter().collect();
        let mut frequency: HashMap<&str, usize> = HashMap::new();
        for document in &documents {
            for term in document.counts.keys() {
                *frequency.entry(term.as_str()).or_default() += 1;
            }
        }
        let count = documents.len() as f64;
        let average = if documents.is_empty() {
            0.0
        } else {
            documents
                .iter()
                .map(|document| document.length)
                .sum::<usize>() as f64
                / count
        };
        let idf = frequency
            .into_iter()
            .map(|(term, n)| {
                let n = n as f64;
                (term.to_owned(), (1.0 + (count - n + 0.5) / (n + 0.5)).ln())
            })
            .collect();
        Self {
            documents,
            average,
            idf,
        }
    }

    /// These documents are only the likely ones of `count` parts of a vault:
    /// how rare a word is goes by the whole, where `frequency` says how many
    /// have it.
    pub fn from_likely(
        documents: impl IntoIterator<Item = Arc<TermCounts>>,
        count: usize,
        frequency: &HashMap<String, usize>,
    ) -> Self {
        let mut index = Self::from_counts(documents);
        let mut here: HashMap<&str, usize> = HashMap::new();
        for document in &index.documents {
            for term in document.counts.keys() {
                *here.entry(term.as_str()).or_default() += 1;
            }
        }
        let count = count.max(index.documents.len()) as f64;
        for (term, idf) in &mut index.idf {
            let known = frequency.get(term).copied().unwrap_or(0);
            let n = known.max(here[term.as_str()]) as f64;
            *idf = (1.0 + (count - n + 0.5) / (n + 0.5)).ln();
        }
        index
    }

    pub fn len(&self) -> usize {
        self.documents.len()
    }

    pub fn is_empty(&self) -> bool {
        self.documents.is_empty()
    }

    /// Scores every document; documents without a query term score 0.
    pub fn scores(&self, query: &str) -> Vec<f64> {
        let mut terms = tokens(query);
        terms.sort_unstable();
        terms.dedup();
        self.documents
            .iter()
            .map(|document| {
                let norm =
                    BM25_K1 * (1.0 - BM25_B + BM25_B * document.length as f64 / self.average);
                terms
                    .iter()
                    .filter_map(|term| {
                        let tf = *document.counts.get(term)? as f64;
                        Some(self.idf[term] * tf * (BM25_K1 + 1.0) / (tf + norm))
                    })
                    .sum()
            })
            .collect()
    }
}

fn zscores(values: impl Iterator<Item = f64> + Clone) -> impl Iterator<Item = f64> {
    let count = values.clone().count().max(1) as f64;
    let center = values.clone().sum::<f64>() / count;
    let spread = (values
        .clone()
        .map(|value| (value - center).powi(2))
        .sum::<f64>()
        / count)
        .sqrt();
    values.map(move |value| {
        if spread > 0.0 {
            (value - center) / spread
        } else {
            0.0
        }
    })
}

/// Fuses BM25 scores and cosine similarities of the same in-scope passages by
/// z-score with population standard deviation. Passages without a query term
/// count as BM25 0, as in the evaluation.
pub fn fuse_zscore(keyword: &[f64], dense: &[f32], dense_share: f64) -> Vec<f64> {
    assert_eq!(
        keyword.len(),
        dense.len(),
        "rankings must cover the same passages"
    );
    zscores(keyword.iter().copied())
        .zip(zscores(dense.iter().map(|value| f64::from(*value))))
        .map(|(lexical, semantic)| (1.0 - dense_share) * lexical + dense_share * semantic)
        .collect()
}

/// The duplicate key of a passage: case-folded text with collapsed whitespace.
/// Rankings keep only the best passage of each key.
pub fn duplicate_key(text: &str) -> String {
    text.to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Embeds queries and passages for dense retrieval. Implementations hold a
/// pinned model; `version` names it so vectors from different models never mix.
pub trait PassageEmbedder: Send + Sync {
    /// A short name for rankings and cursors.
    fn version(&self) -> String;
    /// Everything that determines the vectors, such as the full model
    /// revision, file hashes, and pooling. Persisted vectors are reused only
    /// for an equal identity.
    fn identity(&self) -> String {
        self.version()
    }
    /// The cosine below which two notes have nothing to do with each other.
    fn unrelated(&self) -> f32 {
        0.3
    }
    fn embed_query(&self, text: &str) -> Result<Vec<f32>, String>;
    fn embed_document(&self, text: &str) -> Result<Vec<f32>, String>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headings_inside_comments_and_math_are_not_headings() {
        let source =
            "# Real\r\n\r\n%%\r\n# Hidden\r\n%%\r\n\r\n$$\r\n# Formula\r\n$$\r\n\r\nBody.\r\n";
        let note = parse_note("x.md", source);
        assert_eq!(note.meta.title, "Real");
        for passage in &note.passages {
            assert!(
                passage
                    .headings
                    .iter()
                    .all(|heading| heading != "Hidden" && heading != "Formula"),
                "{:?}",
                passage.headings
            );
        }
    }

    #[test]
    fn passages_skip_frontmatter_and_headings_and_keep_byte_offsets() {
        let source = "\u{feff}---\r\nupdated: 2026-12-01\r\nstatus: archived\r\n---\r\n# Pump log\r\n\r\n## Basement\r\nThe pump is noisy.\r\n### Fix\r\nTicket OPS-41 covers it.\r\n```\r\n# not a heading\r\n```\r\n";
        let note = parse_note("Ops/Pump.md", source);
        assert_eq!(note.meta.title, "Pump log");
        assert_eq!(note.meta.updated.as_deref(), Some("2026-12-01"));
        assert!(note.meta.archived);
        let texts: Vec<_> = note.passages.iter().map(|p| p.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "The pump is noisy.",
                "Ticket OPS-41 covers it.",
                "# not a heading"
            ]
        );
        for passage in &note.passages {
            assert_eq!(&source[passage.start..passage.end], passage.text);
        }
        assert_eq!(
            note.chunk_text(&note.passages[1]),
            "Pump log > Basement > Fix: Ticket OPS-41 covers it."
        );
        assert_eq!(
            note.chunk_text(&note.passages[2]),
            "Pump log > Basement > Fix: # not a heading"
        );
    }

    #[test]
    fn a_drawing_indexes_its_text_elements_but_not_its_scene_data() {
        for (path, source, texts) in [
            (
                "Drawings/Pump.excalidraw.md",
                include_str!("../../pkm-excalidraw/tests/fixtures/Pump.excalidraw.md"),
                &["Pump ^label"][..],
            ),
            (
                "Compressed.excalidraw.md",
                include_str!("../../pkm-excalidraw/tests/fixtures/Compressed.excalidraw.md"),
                &[][..],
            ),
            (
                "Plain.excalidraw.md",
                include_str!("../../pkm-excalidraw/tests/fixtures/Plain.excalidraw.md"),
                &[][..],
            ),
            (
                "Commented.excalidraw.md",
                include_str!("../../pkm-excalidraw/tests/fixtures/Commented.excalidraw.md"),
                &[][..],
            ),
        ] {
            let note = parse_note(path, source);
            let name = path.rsplit('/').next().unwrap();
            assert_eq!(
                note.meta.title,
                name.strip_suffix(".excalidraw.md").unwrap(),
                "{path}"
            );
            for passage in &note.passages {
                assert_eq!(&source[passage.start..passage.end], passage.text);
                let lower = passage.text.to_lowercase();
                assert!(
                    passage.text.len() < 200
                        && !lower.contains("switch to excalidraw view")
                        && !lower.contains("\"elements\"")
                        && passage.text != "%%"
                        && !passage.text.trim_start().starts_with('"'),
                    "{path}: scene data or banner indexed: {:?}",
                    passage.text
                );
            }
            if !texts.is_empty() {
                let found: Vec<_> = note.passages.iter().map(|p| p.text.as_str()).collect();
                assert_eq!(found, texts, "{path}");
            }
        }
        // An ordinary note keeps its code blocks and comments searchable.
        let note = parse_note(
            "Notes/Plan.md",
            "# Plan\n\n%%\nhidden\n%%\n## Drawing\n```\ncode\n```\n",
        );
        let texts: Vec<_> = note.passages.iter().map(|p| p.text.as_str()).collect();
        assert_eq!(texts, ["%%", "hidden", "%%", "code"]);
    }

    #[test]
    fn title_falls_back_to_the_file_name_and_bad_frontmatter_stays_text() {
        let note = parse_note(
            "Archive/Old idea.md",
            "---\nupdated: soon\nNo closing line\n",
        );
        assert_eq!(note.meta.title, "Old idea");
        assert_eq!(note.meta.updated, None);
        assert!(note.meta.archived);
        assert_eq!(note.passages.len(), 3);
    }

    #[test]
    fn tokens_fold_accents_keep_identifiers_and_stem() {
        assert_eq!(tokens("Café résumés"), ["cafe", "resum"]);
        assert_eq!(tokens("FRZ-0082-B freezers"), ["frz-0082-b", "freezer"]);
        assert_eq!(
            tokens("What is the turn-down of heating?"),
            ["turn", "down", "heat"]
        );
        assert_eq!(tokens("Straße"), ["strass"]);
    }

    #[test]
    fn bm25_prefers_the_shorter_matching_passage_and_zscore_mixes_both() {
        let index = Bm25::new([
            "blue hatch",
            "the blue hatch on the old logger box",
            "unrelated",
        ]);
        let scores = index.scores("blue hatch");
        assert!(scores[0] > scores[1] && scores[1] > 0.0 && scores[2] == 0.0);
        let fused = fuse_zscore(&scores, &[0.1, 0.9, 0.2], DENSE_SHARE);
        assert!(fused[1] > fused[0]);
        assert_eq!(
            fuse_zscore(&[0.0, 0.0], &[0.5, 0.5], DENSE_SHARE),
            [0.0, 0.0]
        );
    }
}
