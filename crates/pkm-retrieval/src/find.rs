//! The one search people use: Hearth's field, the quick switcher, the phone
//! and Deep search on every platform ask [`FindIndex::find`] and show the same
//! notes in the same order.
//!
//! It answers with notes, not passages: a note is found by its file name, its
//! headings, its text, its tags, its properties (`key:value`) and its folder.
//! Each hit carries the passage that matched, where it is in the note, and
//! which of its characters to mark. Agents keep the passage search with
//! citations of `pkm-vault-fs`.
//!
//! The index is an inverted one: a query touches only the notes that hold a
//! word of it, and a passage is looked for only in the notes of one page. It
//! lives in memory; the host feeds it the notes that changed.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::ops::Range;
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::metadata::{TagMatch, frontmatter, normalize_tag, tags_pass};
use crate::search::{SearchCriteria, SearchError};
use crate::similar::MIN_SIMILARITY;
use crate::{BM25_B, BM25_K1, STOPWORDS, fold, parse_note, stem};

/// Longest excerpt, in characters.
const EXCERPT_CHARS: usize = 220;
/// How much of a long line is kept before the first marked word.
const EXCERPT_LEAD: usize = 60;
/// Notes on one page unless the host asks for fewer.
pub const PAGE: usize = 20;
/// Pages are at most this long.
const MAX_PAGE: usize = 50;
/// How far a query may reach; what is beyond asks for a better query.
const MAX_QUERY_WORDS: usize = 16;

/// Below this cosine similarity a passage has nothing to do with a query, and
/// this far behind the nearest one neither. Measured with the pinned model on
/// the retrieval fixtures (`pkm-embed`'s `meaning_floor` example): together
/// they keep every answer (53 of 53) with 2.1 other notes a question. A spread
/// of 0.20 or a floor of 0.25 loses an answer.
const MEANING_FLOOR: f32 = 0.20;
const MEANING_SPREAD: f32 = 0.25;

const IN_NAME: f32 = 8.0;
const IN_HEADING: f32 = 3.0;
const IN_TAG: f32 = 4.0;
const IN_PROPERTY: f32 = 2.5;
const IN_FOLDER: f32 = 0.5;
const IN_TEXT: f32 = 1.0;

/// What a word that only begins like the typed one counts, next to the word itself.
const PREFIX_SHARE: f32 = 0.6;

/// One file of the vault as the host sees it. `source` is None for a file that
/// is no note (a table, a canvas, a base): only its name is found.
#[derive(Clone, Copy, Debug)]
pub struct FindFile<'a> {
    pub path: &'a str,
    pub source: Option<&'a str>,
    /// When the file was last written, in ms since 1970; stands in for a
    /// missing `updated` in date filters.
    pub modified: Option<i64>,
}

/// What a person asked. `criteria.mode` is the host's business: this index
/// knows words only.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct FindRequest {
    pub query: String,
    pub criteria: SearchCriteria,
    /// Files opened last, newest first: they come first among equal names.
    pub recent: Vec<String>,
    /// The device's offset from UTC, for the day a file was written on.
    pub offset_minutes: i64,
    pub cursor: Option<String>,
    pub limit: Option<usize>,
}

/// Why a note was found.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FoundBy {
    Words,
    Meaning,
}

/// Where in the note the shown passage is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Place {
    /// Only the file or folder name matched; there is no passage.
    Name,
    Heading,
    Property,
    Text,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NoteHit {
    pub path: String,
    pub title: String,
    pub by: FoundBy,
    pub place: Place,
    /// The matching line in reading form; empty for `Place::Name`.
    pub excerpt: String,
    /// Marked parts of `excerpt`, as UTF-16 ranges, in order.
    pub marks: Vec<(usize, usize)>,
    /// First byte of the matching line in the saved note.
    pub start_byte: usize,
    /// Headings above the passage, outermost first.
    pub headings: Vec<String>,
    /// Further lines of the note that match as well.
    pub more: usize,
    pub note_type: Option<String>,
    /// `updated`, else the day the file was written.
    pub updated: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FindPage {
    pub hits: Vec<NoteHit>,
    pub total: usize,
    pub next_cursor: Option<String>,
    /// No note holds every word; these hold some of them.
    pub partial: bool,
}

/// A value a filter can take, and how many notes have it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choice {
    pub name: String,
    pub notes: usize,
}

/// What the notes offer to filter by, most used first.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Choices {
    pub types: Vec<Choice>,
    pub tags: Vec<Choice>,
    pub folders: Vec<Choice>,
}

/// A passage of a note and the text a model is given for it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModelPassage {
    pub range: Range<usize>,
    pub chunk: String,
    /// One or two words: never shown as found by meaning, so a host that
    /// keeps vectors only for this search need not compute one.
    pub brief: bool,
}

/// A note like another one, and how much: `0.30..=1.00`.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SimilarHit {
    pub path: String,
    pub score: f64,
}

struct Doc {
    path: String,
    /// The file name without its ending, folded.
    name: String,
    title: String,
    folded_title: String,
    folded_path: String,
    source: Option<Arc<str>>,
    drawing: bool,
    note_type: Option<String>,
    tags: Vec<String>,
    properties: Vec<Property>,
    created: Option<String>,
    updated: Option<String>,
    modified: Option<i64>,
    terms: Vec<u32>,
    length: u32,
}

/// A property of a note. A vault has few keys, so all notes share them.
struct Property {
    /// As the note spells it, and folded.
    key: Arc<str>,
    folded: Arc<str>,
    /// As the note spells it, or as JSON when it is no text.
    value: Box<str>,
    /// The words of the value, when they are not simply `value`.
    text: Option<Box<str>>,
}

struct Posting {
    doc: u32,
    weight: f32,
}

/// A file read for [`FindIndex::put`]. Reading is the slow part and touches
/// nothing shared, so a host may do it on several threads.
pub struct ReadFile {
    /// Without its terms, which only the index knows.
    doc: Doc,
    weights: HashMap<String, f32>,
}

impl ReadFile {
    /// Keeps the caller's copy of the text it was read from, not another one.
    pub fn sharing(mut self, source: Arc<str>) -> Self {
        debug_assert_eq!(self.doc.source.as_deref(), Some(&*source));
        self.doc.source = Some(source);
        self
    }
}

/// The notes of one vault, ready to be searched by words.
#[derive(Default)]
pub struct FindIndex {
    docs: Vec<Option<Doc>>,
    free: Vec<u32>,
    by_path: HashMap<String, u32>,
    vocabulary: BTreeMap<Box<str>, u32>,
    /// By document, so that one is found without going through them all.
    postings: Vec<Vec<Posting>>,
    total_length: u64,
    /// Property keys (folded) and how many notes have them.
    keys: HashMap<Arc<str>, usize>,
    /// Every spelling of a property key seen so far.
    spellings: HashSet<Arc<str>>,
}

/// The words of `text` with their byte ranges, folded: runs of letters and digits.
fn each_word(text: &str, mut visit: impl FnMut(Range<usize>, &str)) {
    let mut start = None;
    let mut buffer = String::new();
    let mut emit = |range: Range<usize>| {
        let word = &text[range.clone()];
        if word.is_ascii() {
            buffer.clear();
            buffer.push_str(word);
            buffer.make_ascii_lowercase();
            visit(range, &buffer);
        } else {
            let folded = fold(word);
            if !folded.is_empty() {
                visit(range, &folded);
            }
        }
    };
    for (at, character) in text.char_indices() {
        let inside = character.is_alphanumeric()
            || (start.is_some() && unicode_normalization::char::is_combining_mark(character));
        match (inside, start) {
            (true, None) => start = Some(at),
            (false, Some(from)) => {
                emit(from..at);
                start = None;
            }
            _ => {}
        }
    }
    if let Some(from) = start {
        emit(from..text.len());
    }
}

fn words_of(text: &str) -> Vec<String> {
    let mut words = Vec::new();
    each_word(text, |_, word| words.push(word.to_owned()));
    words
}

/// One or two words mean too little to be compared.
fn is_brief(text: &str) -> bool {
    words_of(text).len() < 3
}

/// The file name as people read it: without folders and without its ending.
fn label(path: &str) -> &str {
    let name = path.rsplit('/').next().unwrap_or(path);
    let lower = name.to_ascii_lowercase();
    [
        ".excalidraw.md",
        ".artifact.html",
        ".excalidraw",
        ".canvas",
        ".base",
        ".csv",
        ".md",
    ]
    .iter()
    .find(|ending| lower.ends_with(*ending))
    .map_or(name, |ending| &name[..name.len() - ending.len()])
}

/// The day a date or a time begins with, as `YYYY-MM-DD`.
fn day(value: &str) -> Option<&str> {
    let day = value.trim().get(..10)?;
    let rest = value.trim()[10..].chars().next();
    (day.bytes().enumerate().all(|(at, byte)| match at {
        4 | 7 => byte == b'-',
        _ => byte.is_ascii_digit(),
    }) && rest.is_none_or(|next| next == 'T' || next == ' '))
    .then_some(day)
}

/// The day of a moment in ms since 1970, `offset` minutes from UTC.
fn day_of(ms: i64, offset: i64) -> String {
    // Howard Hinnant's civil-from-days.
    let days = (ms + offset * 60_000).div_euclid(86_400_000) + 719_468;
    let era = days.div_euclid(146_097);
    let of_era = days.rem_euclid(146_097);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * of_year + 2) / 153;
    let date = of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 {
        shifted + 3
    } else {
        shifted - 9
    };
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{date:02}")
}

fn value_text(value: &serde_json::Value) -> String {
    match value {
        serde_json::Value::String(text) => text.trim().to_owned(),
        serde_json::Value::Null => String::new(),
        serde_json::Value::Array(items) => {
            items.iter().map(value_text).collect::<Vec<_>>().join(" ")
        }
        other => other.to_string(),
    }
}

/// An ATX heading's level and text.
fn heading(line: &str) -> Option<(usize, &str)> {
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return None;
    }
    let level = trimmed.bytes().take_while(|byte| *byte == b'#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let text = &trimmed[level..];
    if !(text.is_empty() || text.starts_with([' ', '\t'])) {
        return None;
    }
    Some((level, text.trim().trim_end_matches('#').trim_end()))
}

fn is_fence(line: &str) -> bool {
    let trimmed = line.trim_start();
    line.len() - trimmed.len() <= 3 && (trimmed.starts_with("```") || trimmed.starts_with("~~~"))
}

/// One line of a note that can be shown.
struct Line<'a> {
    start: usize,
    text: &'a str,
    place: Place,
}

/// Every line a search may show, in order: the frontmatter's as properties,
/// headings outside code, and text. A drawing shows its words, never its data.
fn each_line<'a>(path: &str, source: &'a str, drawing: bool, mut visit: impl FnMut(Line<'a>)) {
    if drawing {
        for passage in parse_note(path, source).passages {
            visit(Line {
                start: passage.start,
                text: &source[passage.start..passage.end],
                place: Place::Text,
            });
        }
        return;
    }
    let body = pkm_syntax::front::block(source).map_or(0, |block| block.end());
    let mut at = if source.starts_with('\u{feff}') { 3 } else { 0 };
    let mut fenced = false;
    for raw in source[at..].split_inclusive('\n') {
        let start = at;
        at += raw.len();
        let text = raw.trim_end_matches(['\n', '\r']);
        if text.trim().is_empty() {
            continue;
        }
        if start < body {
            if text.trim_end() != "---" {
                visit(Line {
                    start,
                    text,
                    place: Place::Property,
                });
            }
            continue;
        }
        if is_fence(text) {
            fenced = !fenced;
            continue;
        }
        let place = if !fenced && heading(text).is_some() {
            Place::Heading
        } else {
            Place::Text
        };
        visit(Line { start, text, place });
    }
}

/// One word of a query and how it matches the words of notes.
#[derive(Clone, Debug)]
struct Term {
    text: String,
    stem: String,
}

impl Term {
    fn new(text: String) -> Self {
        let stem = stem(&text);
        Self { text, stem }
    }

    /// 1 for the word itself or another form of it, less for a longer word
    /// that begins with it, 0 for any other.
    fn matches(&self, word: &str) -> f32 {
        if word == self.text {
            1.0
        } else if word.len() >= 3 && self.stem.len() >= 3 && stem(word) == self.stem {
            0.95
        } else if word.starts_with(&self.text) {
            PREFIX_SHARE
        } else {
            0.0
        }
    }

    /// What every matching word begins with.
    fn scan_from(&self) -> &str {
        // "stories" and "story" share the stem "story" and the beginning "stor".
        let shared = self
            .text
            .char_indices()
            .zip(self.stem.chars())
            .take_while(|((_, a), b)| a == b)
            .map(|((at, a), _)| at + a.len_utf8())
            .last()
            .unwrap_or(0);
        let shared = &self.text[..shared];
        match shared.char_indices().next_back() {
            Some((last, _)) if shared.chars().count() > 3 => &shared[..last],
            _ if shared.is_empty() => &self.text,
            _ => shared,
        }
    }
}

/// A query in parts.
#[derive(Default)]
struct Asked {
    terms: Vec<Term>,
    tags: Vec<String>,
    /// Folded key and the words its value must hold; none means "has the key".
    properties: Vec<(String, Vec<String>)>,
    /// Words of tags and property values: marked, but not counted.
    shown: Vec<Term>,
}

/// The query at its spaces; quotes keep a value together: `status:"in progress"`.
fn parts(query: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut part = String::new();
    let mut quoted = false;
    for character in query.chars() {
        match character {
            '"' | '“' | '”' => quoted = !quoted,
            space if space.is_whitespace() && !quoted => {
                if !part.is_empty() {
                    parts.push(std::mem::take(&mut part));
                }
            }
            other => part.push(other),
        }
    }
    if !part.is_empty() {
        parts.push(part);
    }
    parts
}

impl FindIndex {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.by_path.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_path.is_empty()
    }

    pub fn clear(&mut self) {
        *self = Self::default();
    }

    /// The saved text a note was indexed with.
    pub fn source(&self, path: &str) -> Option<&str> {
        self.docs[*self.by_path.get(path)? as usize]
            .as_ref()?
            .source
            .as_deref()
    }

    /// Gives up the index's own copy of a text for the caller's, if they are the same.
    pub fn share(&mut self, path: &str, source: &Arc<str>) {
        if let Some(doc) = self
            .by_path
            .get(path)
            .and_then(|at| self.docs[*at as usize].as_mut())
            && doc.source.as_deref() == Some(&**source)
        {
            doc.source = Some(Arc::clone(source));
        }
    }

    pub fn remove(&mut self, path: &str) {
        let Some(id) = self.by_path.remove(path) else {
            return;
        };
        let Some(doc) = self.docs[id as usize].take() else {
            return;
        };
        for term in &doc.terms {
            self.leave(*term, id);
        }
        self.forget(&doc);
        self.free.push(id);
        // Words nobody uses any more go once they are the larger part.
        if self.vocabulary.len() > 4096 && self.free.len() > self.by_path.len() {
            self.vocabulary
                .retain(|_, term| !self.postings[*term as usize].is_empty());
        }
    }

    /// Takes back what `doc` added to the counts.
    fn forget(&mut self, doc: &Doc) {
        for Property { folded, .. } in &doc.properties {
            if let Some(count) = self.keys.get_mut(folded) {
                *count -= 1;
                if *count == 0 {
                    self.keys.remove(folded);
                }
            }
        }
        self.total_length -= u64::from(doc.length);
    }

    /// Says that the word `term` is not in `doc` any more.
    fn leave(&mut self, term: u32, doc: u32) {
        let postings = &mut self.postings[term as usize];
        if let Ok(at) = postings.binary_search_by_key(&doc, |posting| posting.doc) {
            postings.remove(at);
        }
    }

    /// Adds a file, or replaces the one at its path.
    pub fn upsert(&mut self, file: FindFile<'_>) {
        self.put(Self::read(file));
    }

    /// Reads a file for [`FindIndex::put`].
    pub fn read(file: FindFile<'_>) -> ReadFile {
        let name = label(file.path);
        let mut weights: HashMap<String, f32> = HashMap::new();
        let mut length = 0u32;
        let mut add = |text: &str, weight: f32| {
            each_word(text, |_, word| {
                match weights.get_mut(word) {
                    Some(sum) => *sum += weight,
                    None => {
                        weights.insert(word.to_owned(), weight);
                    }
                }
                length += 1;
            });
        };
        add(name, IN_NAME);
        if let Some((folder, _)) = file.path.rsplit_once('/') {
            add(folder, IN_FOLDER);
        }
        let mut doc = Doc {
            path: file.path.to_owned(),
            name: fold(name),
            title: name.to_owned(),
            folded_title: String::new(),
            folded_path: fold(file.path),
            source: file.source.map(Into::into),
            drawing: false,
            note_type: None,
            tags: Vec::new(),
            properties: Vec::new(),
            created: None,
            updated: None,
            modified: file.modified,
            terms: Vec::new(),
            length: 0,
        };
        if let Some(source) = file.source {
            let mut drawing = file.path.to_ascii_lowercase().ends_with(".excalidraw.md");
            if let Some(serde_json::Value::Object(object)) =
                frontmatter(source).and_then(|found| found.value)
            {
                drawing |= object.contains_key("excalidraw-plugin");
                for (key, value) in &object {
                    let text = value_text(value);
                    match key.as_str() {
                        "type" => doc.note_type = Some(text.clone()).filter(|v| !v.is_empty()),
                        "created" => doc.created = day(&text).map(str::to_owned),
                        "updated" => doc.updated = day(&text).map(str::to_owned),
                        _ => {}
                    }
                    add(
                        &text,
                        if key == "tags" || key == "tag" {
                            0.0
                        } else {
                            IN_PROPERTY
                        },
                    );
                    let value = match value {
                        serde_json::Value::String(text) => text.clone(),
                        other => other.to_string(),
                    };
                    doc.properties.push(Property {
                        key: key.as_str().into(),
                        folded: fold(key).into(),
                        text: (text != value).then(|| text.into()),
                        value: value.into(),
                    });
                }
            }
            doc.drawing = drawing;
            doc.tags = if source.contains('#') {
                crate::metadata::tags(source)
            } else {
                crate::metadata::frontmatter_tags(source)
                    .into_iter()
                    .filter(|tag| !tag.is_empty())
                    .collect()
            };
            for tag in &doc.tags {
                add(tag, IN_TAG);
            }
            let mut title = None;
            each_line(file.path, source, drawing, |line| match line.place {
                Place::Heading => {
                    let (level, text) = heading(line.text).unwrap_or((6, line.text));
                    if level == 1 && title.is_none() && !text.is_empty() {
                        title = Some(text.to_owned());
                    }
                    add(text, IN_HEADING);
                }
                Place::Text => add(line.text, IN_TEXT),
                Place::Property | Place::Name => {}
            });
            if let Some(title) = title {
                doc.title = reading_form(&title);
                // Mostly the file's name, which is looked at as well.
                doc.folded_title = Some(fold(&doc.title))
                    .filter(|title| *title != doc.name)
                    .unwrap_or_default();
            }
        }
        doc.length = length;
        ReadFile { doc, weights }
    }

    /// Adds a read file, or replaces the one at its path. A note is usually
    /// replaced by itself with a few words more or less, and at the start by
    /// its text after its name: the words that stay are left where they are.
    /// Taking them out of the long lists of common words first made the
    /// first reading of a vault take time by the square of its size.
    pub fn put(&mut self, file: ReadFile) {
        let ReadFile { mut doc, weights } = file;
        for property in &mut doc.properties {
            for key in [&mut property.key, &mut property.folded] {
                match self.spellings.get(key) {
                    Some(known) => *key = Arc::clone(known),
                    None => {
                        self.spellings.insert(Arc::clone(key));
                    }
                }
            }
            *self.keys.entry(Arc::clone(&property.folded)).or_default() += 1;
        }
        self.total_length += u64::from(doc.length);
        let (id, before) = match self.by_path.get(&doc.path) {
            Some(&id) => {
                let old = self.docs[id as usize].take();
                if let Some(old) = &old {
                    self.forget(old);
                }
                let mut before = old.map_or_else(Vec::new, |old| old.terms);
                before.sort_unstable();
                (id, before)
            }
            None => {
                let id = match self.free.pop() {
                    Some(id) => id,
                    None => {
                        self.docs.push(None);
                        (self.docs.len() - 1) as u32
                    }
                };
                self.by_path.insert(doc.path.clone(), id);
                (id, Vec::new())
            }
        };
        doc.terms.reserve_exact(weights.len());
        for (word, weight) in weights {
            if weight <= 0.0 {
                continue;
            }
            let term = match self.vocabulary.get(word.as_str()) {
                Some(term) => *term,
                None => {
                    self.postings.push(Vec::new());
                    let term = (self.postings.len() - 1) as u32;
                    self.vocabulary.insert(word.into(), term);
                    term
                }
            };
            let postings = &mut self.postings[term as usize];
            if postings.last().is_none_or(|last| last.doc < id) {
                postings.push(Posting { doc: id, weight });
            } else {
                match postings.binary_search_by_key(&id, |posting| posting.doc) {
                    Ok(at) => postings[at].weight = weight,
                    Err(at) => postings.insert(at, Posting { doc: id, weight }),
                }
            }
            doc.terms.push(term);
        }
        if !before.is_empty() {
            let mut now = doc.terms.clone();
            now.sort_unstable();
            for term in before {
                if now.binary_search(&term).is_err() {
                    self.leave(term, id);
                }
            }
        }
        self.docs[id as usize] = Some(doc);
    }

    /// What was asked, with `key:value` read as a property only when a note
    /// has that key: a time or an address stays words.
    fn asked(&self, query: &str) -> Asked {
        let mut asked = Asked::default();
        let mut words: Vec<String> = Vec::new();
        for part in parts(query).into_iter().take(MAX_QUERY_WORDS) {
            if let Some(tag) = part.strip_prefix('#') {
                let tag = normalize_tag(tag);
                if !tag.is_empty() {
                    asked
                        .shown
                        .extend(words_of(&tag).into_iter().map(Term::new));
                    asked.tags.push(tag);
                }
                continue;
            }
            if let Some((key, value)) = part.split_once(':')
                && !value.starts_with("//")
            {
                let key = fold(key.trim());
                if key == "tag" || key == "tags" {
                    let tag = normalize_tag(value);
                    asked
                        .shown
                        .extend(words_of(&tag).into_iter().map(Term::new));
                    if !tag.is_empty() {
                        asked.tags.push(tag);
                    }
                    continue;
                }
                if self.keys.contains_key(key.as_str()) {
                    let value = words_of(value);
                    asked
                        .shown
                        .extend(words_of(&key).into_iter().map(Term::new));
                    asked.shown.extend(value.iter().cloned().map(Term::new));
                    asked.properties.push((key, value));
                    continue;
                }
            }
            words.extend(words_of(&part));
        }
        let mut seen = HashSet::new();
        words.retain(|word| seen.insert(word.clone()));
        if words.iter().any(|word| !STOPWORDS.contains(&word.as_str())) {
            words.retain(|word| !STOPWORDS.contains(&word.as_str()));
        }
        words.truncate(MAX_QUERY_WORDS);
        asked.terms = words.into_iter().map(Term::new).collect();
        asked
    }

    /// Whether anything but words narrows this request.
    fn narrows(criteria: &SearchCriteria, asked: &Asked) -> bool {
        !asked.tags.is_empty()
            || !asked.properties.is_empty()
            || criteria
                .folder
                .as_deref()
                .is_some_and(|folder| !folder.trim_matches('/').is_empty())
            || criteria
                .tags
                .iter()
                .any(|tag| !normalize_tag(tag).is_empty())
            || criteria
                .note_type
                .as_deref()
                .is_some_and(|kind| !kind.is_empty())
            || !criteria.properties.is_empty()
            || [
                &criteria.updated_from,
                &criteria.updated_to,
                &criteria.created_from,
                &criteria.created_to,
            ]
            .iter()
            .any(|date| date.is_some())
    }

    fn passes(doc: &Doc, criteria: &SearchCriteria, asked: &Asked, offset: i64) -> bool {
        if let Some(folder) = criteria
            .folder
            .as_deref()
            .map(|folder| folder.trim_matches('/'))
            && !folder.is_empty()
            && !doc
                .path
                .strip_prefix(folder)
                .is_some_and(|rest| rest.starts_with('/'))
        {
            return false;
        }
        let wanted: Vec<String> = criteria
            .tags
            .iter()
            .map(|tag| normalize_tag(tag))
            .filter(|tag| !tag.is_empty())
            .collect();
        if !wanted.is_empty() && !tags_pass(&doc.tags, &wanted, criteria.tag_match) {
            return false;
        }
        // A tag being typed matches from its beginning: `#res` finds `#research`.
        if !asked.tags.iter().all(|typed| {
            tags_pass(
                &doc.tags,
                std::slice::from_ref(typed),
                TagMatch::Descendants,
            ) || doc.tags.iter().any(|tag| tag.starts_with(typed.as_str()))
        }) {
            return false;
        }
        if let Some(kind) = criteria
            .note_type
            .as_deref()
            .filter(|kind| !kind.is_empty())
            && doc.note_type.as_deref() != Some(kind)
        {
            return false;
        }
        for property in criteria
            .properties
            .iter()
            .filter(|p| !p.key.trim().is_empty())
        {
            if !doc
                .properties
                .iter()
                .any(|own| *own.key == *property.key && *own.value == *property.value)
            {
                return false;
            }
        }
        for (key, value) in &asked.properties {
            let holds = doc
                .properties
                .iter()
                .filter(|own| *own.folded == **key)
                .any(|own| {
                    let have = words_of(own.text.as_deref().unwrap_or(&own.value));
                    value.iter().all(|word| {
                        have.iter()
                            .any(|word_of| word_of.starts_with(word.as_str()))
                    })
                });
            if !holds {
                return false;
            }
        }
        let within = |date: Option<&str>, from: &Option<String>, to: &Option<String>| {
            if from.is_none() && to.is_none() {
                return true;
            }
            date.is_some_and(|date| {
                from.as_deref().is_none_or(|from| date >= from)
                    && to.as_deref().is_none_or(|to| date <= to)
            })
        };
        let updated = || Self::updated(doc, offset);
        ((criteria.updated_from.is_none() && criteria.updated_to.is_none())
            || within(
                updated().as_deref(),
                &criteria.updated_from,
                &criteria.updated_to,
            ))
            && within(
                doc.created.as_deref(),
                &criteria.created_from,
                &criteria.created_to,
            )
    }

    fn updated(doc: &Doc, offset: i64) -> Option<String> {
        doc.updated
            .clone()
            .or_else(|| doc.modified.map(|ms| day_of(ms, offset)))
    }

    /// The query without its filters: what a model is asked about.
    pub fn plain_words(&self, query: &str) -> String {
        parts(query)
            .into_iter()
            .filter(|part| {
                let key = part.split_once(':').map(|(key, _)| fold(key.trim()));
                !part.starts_with('#')
                    && !key.is_some_and(|key| {
                        key == "tag" || key == "tags" || self.keys.contains_key(key.as_str())
                    })
            })
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// One page of the notes that match, best first.
    pub fn find(
        &self,
        request: &FindRequest,
        readable: impl Fn(&str) -> bool,
    ) -> Result<FindPage, SearchError> {
        request.criteria.validate()?;
        let offset: usize = match request.cursor.as_deref() {
            None => 0,
            Some(cursor) => cursor.parse().map_err(|_| SearchError::InvalidCursor)?,
        };
        let limit = request.limit.unwrap_or(PAGE).clamp(1, MAX_PAGE);
        let (order, asked, partial) = self.order(request, readable);
        let total = order.len();
        let hits = order
            .into_iter()
            .skip(offset)
            .take(limit)
            .filter_map(|id| self.docs[id as usize].as_ref())
            .map(|doc| self.hit(doc, &asked, request.offset_minutes))
            .collect();
        Ok(FindPage {
            hits,
            total,
            next_cursor: (offset + limit < total).then(|| (offset + limit).to_string()),
            partial,
        })
    }

    /// Every matching note, best first, and whether they hold only some of the words.
    fn order(
        &self,
        request: &FindRequest,
        readable: impl Fn(&str) -> bool,
    ) -> (Vec<u32>, Asked, bool) {
        let asked = self.asked(&request.query);
        let narrows = Self::narrows(&request.criteria, &asked);
        let allowed: Vec<bool> = self
            .docs
            .iter()
            .map(|doc| {
                doc.as_ref().is_some_and(|doc| {
                    readable(&doc.path)
                        && (!narrows
                            || Self::passes(doc, &request.criteria, &asked, request.offset_minutes))
                })
            })
            .collect();
        let doc = |id: u32| self.docs[id as usize].as_ref().expect("an allowed note");
        let by_path = |a: u32, b: u32| doc(a).path.cmp(&doc(b).path);

        if asked.terms.is_empty() {
            // Only filters: everything they leave, changed last first.
            let mut order: Vec<u32> = if narrows {
                (0..self.docs.len() as u32)
                    .filter(|id| allowed[*id as usize])
                    .collect()
            } else {
                Vec::new()
            };
            order.sort_by_cached_key(|id| {
                (
                    std::cmp::Reverse(Self::updated(doc(*id), request.offset_minutes)),
                    doc(*id).path.clone(),
                )
            });
            return (order, asked, false);
        }

        let count = self.by_path.len() as f32;
        let average = (self.total_length as f32 / count.max(1.0)).max(1.0);
        let mut scores = vec![0f32; self.docs.len()];
        let mut held = vec![0u8; self.docs.len()];
        let mut found = vec![0f32; self.docs.len()];
        for term in &asked.terms {
            let mut touched: Vec<u32> = Vec::new();
            let mut add = |id: u32, weight: f32| {
                if allowed[id as usize] && weight > 0.0 {
                    if found[id as usize] == 0.0 {
                        touched.push(id);
                    }
                    found[id as usize] += weight;
                }
            };
            let from = term.scan_from();
            for (word, at) in self
                .vocabulary
                .range::<str, _>((std::ops::Bound::Included(from), std::ops::Bound::Unbounded))
                .take_while(|(word, _)| word.starts_with(from))
            {
                let quality = term.matches(word);
                if quality > 0.0 {
                    for posting in &self.postings[*at as usize] {
                        add(posting.doc, posting.weight * quality);
                    }
                }
            }
            // A name also matches inside a word: "phone" finds "Smartphones".
            if term.text.chars().count() >= 2 {
                for (id, doc) in self.docs.iter().enumerate() {
                    if let Some(doc) = doc
                        && doc.name.contains(&term.text)
                    {
                        add(id as u32, IN_NAME * PREFIX_SHARE);
                    }
                }
            }
            let notes = touched.len() as f32;
            let idf = (1.0 + (count - notes + 0.5) / (notes + 0.5)).ln();
            for id in touched {
                let tf = std::mem::take(&mut found[id as usize]);
                let norm = BM25_K1 as f32
                    * (1.0 - BM25_B as f32 + BM25_B as f32 * doc(id).length as f32 / average);
                scores[id as usize] += idf * tf * (BM25_K1 as f32 + 1.0) / (tf + norm);
                held[id as usize] += 1;
            }
        }
        let all = asked.terms.len() as u8;
        let mut order: Vec<u32> = (0..self.docs.len() as u32)
            .filter(|id| held[*id as usize] == all)
            .collect();
        let partial = order.is_empty() && held.iter().any(|count| *count > 0);
        if partial {
            let best = scores.iter().copied().fold(0.0, f32::max);
            order = (0..self.docs.len() as u32)
                .filter(|id| held[*id as usize] > 0 && scores[*id as usize] >= best * 0.4)
                .collect();
        } else if order.is_empty() {
            // Nothing holds a word: letters of a path in order, "prjgla" for "Projects/Glacier".
            let letters: String = asked.terms.iter().map(|term| term.text.as_str()).collect();
            if letters.chars().count() >= 3 {
                order = (0..self.docs.len() as u32)
                    .filter(|id| allowed[*id as usize] && in_order(&letters, &doc(*id).folded_path))
                    .collect();
                order.sort_by(|a, b| {
                    doc(*a)
                        .path
                        .len()
                        .cmp(&doc(*b).path.len())
                        .then_with(|| by_path(*a, *b))
                });
                order.truncate(PAGE);
            }
            return (order, asked, false);
        }
        let wanted = fold(request.query.trim());
        let recent: HashMap<&str, usize> = request
            .recent
            .iter()
            .enumerate()
            .map(|(at, path)| (path.as_str(), at))
            .collect();
        // Notes named like the query come first, as people expect of a name typed.
        let tier = |id: u32| -> u8 {
            let doc = doc(id);
            let named = |name: &str| asked.terms.iter().all(|term| name.contains(&term.text));
            if doc.name == wanted || doc.folded_title == wanted || doc.folded_path == wanted {
                0
            } else if partial {
                3
            } else if named(&doc.name) && doc.name.starts_with(&asked.terms[0].text) {
                1
            } else if named(&doc.name) || named(&doc.folded_title) {
                2
            } else {
                3
            }
        };
        let mut ranked: Vec<(u8, usize, f32, u32)> = order
            .into_iter()
            .map(|id| {
                let tier = tier(id);
                let seen = if tier < 3 {
                    *recent.get(doc(id).path.as_str()).unwrap_or(&usize::MAX)
                } else {
                    usize::MAX
                };
                (tier, seen, scores[id as usize], id)
            })
            .collect();
        ranked.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then(a.1.cmp(&b.1))
                .then(b.2.total_cmp(&a.2))
                .then_with(|| by_path(a.3, b.3))
        });
        (
            ranked.into_iter().map(|entry| entry.3).collect(),
            asked,
            partial,
        )
    }

    fn hit(&self, doc: &Doc, asked: &Asked, offset: i64) -> NoteHit {
        let mut hit = NoteHit {
            path: doc.path.clone(),
            title: doc.title.clone(),
            by: FoundBy::Words,
            place: Place::Name,
            excerpt: String::new(),
            marks: Vec::new(),
            start_byte: 0,
            headings: Vec::new(),
            more: 0,
            note_type: doc.note_type.clone(),
            updated: Self::updated(doc, offset),
        };
        let Some(source) = doc.source.as_deref() else {
            return hit;
        };
        let count = self.by_path.len() as f32;
        // The name is shown already: the passage should say what it does not.
        let name = words_of(&doc.name);
        // A rare word says more about which line was meant than a common one.
        let weights: Vec<f32> = asked
            .terms
            .iter()
            .map(|term| {
                let notes = self
                    .vocabulary
                    .get(term.text.as_str())
                    .map_or(0, |at| self.postings[*at as usize].len())
                    as f32;
                let weight = (1.0 + (count + 0.5) / (notes + 0.5)).ln();
                if name.iter().any(|word| term.matches(word) > 0.0) {
                    weight * 0.5
                } else {
                    weight
                }
            })
            .collect();
        let mut best: Option<(f32, usize, Line<'_>)> = None;
        let mut lines: Vec<usize> = Vec::new();
        each_line(&doc.path, source, doc.drawing, |line| {
            let mut quality = vec![0f32; asked.terms.len()];
            let mut shown = 0f32;
            each_word(line.text, |_, word| {
                for (at, term) in asked.terms.iter().enumerate() {
                    quality[at] = quality[at].max(term.matches(word));
                }
                if asked.shown.iter().any(|term| term.matches(word) > 0.0) {
                    shown += 0.01;
                }
            });
            let held = quality.iter().filter(|quality| **quality > 0.0).count();
            let mut score: f32 = quality.iter().zip(&weights).map(|(q, w)| q * w).sum();
            if line.place == Place::Property {
                // Text says more than a property, unless a property was asked for.
                score *= 0.8;
                if !asked.properties.is_empty() {
                    shown *= 2.0;
                }
            }
            if line.place == Place::Heading && words_of(line.text) == name {
                score *= 0.5;
            }
            score += shown.min(0.2);
            if score <= 0.0 {
                return;
            }
            lines.push(held);
            if best.as_ref().is_none_or(|(so_far, _, _)| score > *so_far) {
                best = Some((score, held, line));
            }
        });
        let Some((_, held, line)) = best else {
            return hit;
        };
        hit.more = lines
            .iter()
            .filter(|count| **count >= held)
            .count()
            .saturating_sub(1);
        hit.place = line.place;
        hit.start_byte = line.start;
        hit.headings = headings_above(source, line.start, doc.drawing);
        let marked: Vec<&Term> = asked.terms.iter().chain(&asked.shown).collect();
        (hit.excerpt, hit.marks) = excerpt(line.text, line.place, &marked);
        hit
    }

    /// The notes a model finds near the query, best first: each by its nearest
    /// passage, without those `request` filters out, those that are not near
    /// enough to mean anything, and, unless `alone`, those its words find too.
    /// `scored` are passages of the saved text with their cosine similarity.
    pub fn by_meaning<'a>(
        &self,
        request: &FindRequest,
        scored: impl IntoIterator<Item = (&'a str, Range<usize>, f32)>,
        alone: bool,
        readable: impl Fn(&str) -> bool,
    ) -> Result<Vec<NoteHit>, SearchError> {
        request.criteria.validate()?;
        let asked = self.asked(&request.query);
        let mut nearest: HashMap<u32, (f32, Range<usize>)> = HashMap::new();
        for (path, passage, score) in scored {
            if score < MEANING_FLOOR {
                continue;
            }
            let Some(id) = self.by_path.get(path) else {
                continue;
            };
            let brief = self.docs[*id as usize]
                .as_ref()
                .and_then(|doc| doc.source.as_deref()?.get(passage.clone()))
                .is_none_or(is_brief);
            if brief {
                continue;
            }
            let best = nearest.entry(*id).or_insert((f32::MIN, 0..0));
            if score > best.0 {
                *best = (score, passage);
            }
        }
        // What is far behind the nearest note is there by chance.
        let floor = nearest
            .iter()
            .filter(|(id, _)| {
                self.docs[**id as usize].as_ref().is_some_and(|doc| {
                    readable(&doc.path)
                        && Self::passes(doc, &request.criteria, &asked, request.offset_minutes)
                })
            })
            .map(|(_, (score, _))| *score - MEANING_SPREAD)
            .fold(MEANING_FLOOR, f32::max);
        if !alone {
            let (order, _, partial) = self.order(request, &readable);
            if !partial {
                for id in order {
                    nearest.remove(&id);
                }
            }
        }
        let mut found: Vec<(f32, &Doc, Range<usize>)> = nearest
            .into_iter()
            .filter_map(|(id, (score, passage))| {
                Some((score, self.docs[id as usize].as_ref()?, passage))
            })
            .filter(|(_, doc, _)| {
                readable(&doc.path)
                    && Self::passes(doc, &request.criteria, &asked, request.offset_minutes)
            })
            .collect();
        found.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.path.cmp(&b.1.path)));
        let marked: Vec<&Term> = asked.terms.iter().chain(&asked.shown).collect();
        Ok(found
            .into_iter()
            .take_while(|(score, _, _)| *score >= floor)
            .take(PAGE)
            .filter_map(|(_, doc, passage)| {
                let source = doc.source.as_deref()?;
                let (excerpt, marks) = excerpt(source.get(passage.clone())?, Place::Text, &marked);
                Some(NoteHit {
                    path: doc.path.clone(),
                    title: doc.title.clone(),
                    by: FoundBy::Meaning,
                    place: Place::Text,
                    excerpt,
                    marks,
                    start_byte: passage.start,
                    headings: headings_above(source, passage.start, doc.drawing),
                    more: 0,
                    note_type: doc.note_type.clone(),
                    updated: Self::updated(doc, request.offset_minutes),
                })
            })
            .collect())
    }

    /// The passages of a note as a model reads them.
    pub fn passages(&self, path: &str) -> Vec<ModelPassage> {
        let Some(source) = self.source(path) else {
            return Vec::new();
        };
        let parsed = parse_note(path, source);
        parsed
            .passages
            .iter()
            .map(|passage| ModelPassage {
                range: passage.start..passage.end,
                chunk: parsed.chunk_text(passage),
                brief: is_brief(&passage.text),
            })
            .collect()
    }

    /// The notes whose words are most like those of `path`, best first: the
    /// cosine of their words, each weighted by how rare it is, at least
    /// [`MIN_SIMILARITY`]. One look over the index, whatever the vault's size.
    pub fn similar_to(
        &self,
        path: &str,
        limit: usize,
        readable: impl Fn(&str) -> bool,
    ) -> Vec<SimilarHit> {
        let Some(own) = self.by_path.get(path).copied().filter(|_| readable(path)) else {
            return Vec::new();
        };
        let is_note = |doc: u32| {
            self.docs[doc as usize]
                .as_ref()
                .filter(|doc| doc.source.is_some())
        };
        if is_note(own).is_none() {
            return Vec::new();
        }
        let count = self.docs.iter().flatten().count() as f64;
        // A name finds a note, but says less about what is in it: here it
        // counts as one more word, so that a copy under another name is alike.
        let mut named: Vec<(u32, u32)> = Vec::new();
        for (doc, name) in self.docs.iter().enumerate() {
            let Some(name) = name.as_ref().map(|doc| doc.name.as_str()) else {
                continue;
            };
            each_word(name, |_, word| {
                if let Some(term) = self.vocabulary.get(word) {
                    named.push((*term, doc as u32));
                }
            });
        }
        named.sort_unstable();
        let mut named = named.into_iter().peekable();
        let mut less = vec![0.0f32; self.docs.len()];
        let mut shared = vec![0.0f64; self.docs.len()];
        let mut lengths = vec![0.0f64; self.docs.len()];
        for (term, postings) in self.postings.iter().enumerate() {
            let mut touched: Vec<u32> = Vec::new();
            while let Some((_, doc)) = named.next_if(|(named, _)| *named as usize == term) {
                less[doc as usize] += IN_NAME - IN_TEXT;
                touched.push(doc);
            }
            let share = |posting: &Posting, rare: f64| {
                f64::from(posting.weight - less[posting.doc as usize]) * rare
            };
            let n = postings.len() as f64;
            let rare = (1.0 + (count - n + 0.5) / (n + 0.5)).ln();
            let mine = postings
                .iter()
                .find(|posting| posting.doc == own)
                .map(|posting| share(posting, rare));
            for posting in postings {
                let weight = share(posting, rare);
                lengths[posting.doc as usize] += weight * weight;
                if let Some(mine) = mine {
                    shared[posting.doc as usize] += weight * mine;
                }
            }
            for doc in touched {
                less[doc as usize] = 0.0;
            }
        }
        let mut hits: Vec<(f64, &str)> = shared
            .iter()
            .enumerate()
            .filter(|(doc, shared)| *doc != own as usize && **shared > 0.0)
            .filter_map(|(doc, shared)| {
                let score = shared / (lengths[doc] * lengths[own as usize]).sqrt();
                (score >= MIN_SIMILARITY).then_some(())?;
                let path = is_note(doc as u32)?.path.as_str();
                readable(path).then_some((score.min(1.0), path))
            })
            .collect();
        hits.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(b.1)));
        hits.truncate(limit);
        hits.into_iter()
            .map(|(score, path)| SimilarHit {
                path: path.to_owned(),
                score,
            })
            .collect()
    }

    /// The paths of the notes in the index.
    pub fn notes(&self) -> impl Iterator<Item = &str> {
        self.docs
            .iter()
            .flatten()
            .filter(|doc| doc.source.is_some())
            .map(|doc| doc.path.as_str())
    }

    /// The types, tags and folders there are, for the filters.
    pub fn choices(&self, readable: impl Fn(&str) -> bool) -> Choices {
        let mut types: HashMap<&str, usize> = HashMap::new();
        let mut tags: HashMap<&str, usize> = HashMap::new();
        let mut folders: HashMap<&str, usize> = HashMap::new();
        for doc in self.docs.iter().flatten().filter(|doc| readable(&doc.path)) {
            if let Some(kind) = doc.note_type.as_deref() {
                *types.entry(kind).or_default() += 1;
            }
            for tag in &doc.tags {
                *tags.entry(tag).or_default() += 1;
            }
            let mut folder = doc.path.as_str();
            while let Some((above, _)) = folder.rsplit_once('/') {
                *folders.entry(above).or_default() += 1;
                folder = above;
            }
        }
        let list = |found: HashMap<&str, usize>, by_name: bool| {
            let mut list: Vec<Choice> = found
                .into_iter()
                .map(|(name, notes)| Choice {
                    name: name.to_owned(),
                    notes,
                })
                .collect();
            list.sort_by(|a, b| {
                let most = if by_name {
                    std::cmp::Ordering::Equal
                } else {
                    b.notes.cmp(&a.notes)
                };
                most.then_with(|| a.name.cmp(&b.name))
            });
            list
        };
        Choices {
            types: list(types, false),
            tags: list(tags, false),
            folders: list(folders, true),
        }
    }
}

fn in_order(letters: &str, text: &str) -> bool {
    let mut rest = text.chars();
    letters
        .chars()
        .all(|letter| rest.any(|other| other == letter))
}

/// The headings a line stands under, outermost first, without the note's title.
fn headings_above(source: &str, at: usize, drawing: bool) -> Vec<String> {
    let mut stack: Vec<(usize, String)> = Vec::new();
    if drawing {
        return Vec::new();
    }
    let mut titled = false;
    each_line("", source, false, |line| {
        if line.start < at
            && line.place == Place::Heading
            && let Some((level, text)) = heading(line.text)
        {
            stack.retain(|(depth, _)| *depth < level);
            if level == 1 && !titled {
                titled = true;
            } else {
                stack.push((level, reading_form(text)));
            }
        }
    });
    stack.into_iter().map(|(_, text)| text).collect()
}

/// A line without the marks of Markdown, as it is read in the note.
fn reading_form(line: &str) -> String {
    let mut text = line.trim();
    loop {
        let before = text;
        for mark in ["> ", "- ", "* ", "+ ", "[ ] ", "[x] ", "[X] "] {
            text = text.strip_prefix(mark).unwrap_or(text).trim_start();
        }
        if text == ">" {
            text = "";
        }
        if text == before {
            break;
        }
    }
    if let Some((_, rest)) = heading(text) {
        text = rest;
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(next) = rest.chars().next() {
        if let Some(inner) = rest.strip_prefix("![[").or_else(|| rest.strip_prefix("[["))
            && let Some(end) = inner.find("]]")
        {
            let link = &inner[..end];
            out.push_str(link.split_once('|').map_or(link, |(_, alias)| alias));
            rest = &inner[end + 2..];
            continue;
        }
        if next == '['
            && let Some(middle) = rest.find("](")
            && !rest[1..middle].contains(['[', ']'])
            && let Some(end) = rest[middle..].find(')')
        {
            out.push_str(&rest[1..middle]);
            rest = &rest[middle + end + 1..];
            continue;
        }
        if let Some(after) = ["**", "__", "==", "~~", "`"]
            .iter()
            .find_map(|mark| rest.strip_prefix(mark))
        {
            rest = after;
            continue;
        }
        out.push(next);
        rest = &rest[next.len_utf8()..];
    }
    if text.starts_with('|') {
        out = out
            .split('|')
            .map(str::trim)
            .filter(|cell| !cell.is_empty())
            .collect::<Vec<_>>()
            .join(" · ");
    }
    out.trim().to_owned()
}

fn marks_in(text: &str, terms: &[&Term]) -> Vec<Range<usize>> {
    let mut marks: Vec<Range<usize>> = Vec::new();
    each_word(text, |range, word| {
        if terms.iter().any(|term| term.matches(word) > 0.0) {
            marks.push(range);
        }
    });
    marks
}

/// A line as shown: in reading form, cut around its first marked word when it
/// is long, with the marks as UTF-16 ranges for the browser.
fn excerpt(line: &str, place: Place, terms: &[&Term]) -> (String, Vec<(usize, usize)>) {
    let mut text = if place == Place::Property {
        line.trim().to_owned()
    } else {
        reading_form(line)
    };
    let mut marks = marks_in(&text, terms);
    if marks.is_empty() && !marks_in(line, terms).is_empty() {
        // What matched is hidden in reading form, such as a link's target.
        text = line.trim().to_owned();
        marks = marks_in(&text, terms);
    }
    if text.chars().count() > EXCERPT_CHARS {
        let first = marks.first().map_or(0, |mark| mark.start);
        let mut from = text[..first]
            .char_indices()
            .rev()
            .nth(EXCERPT_LEAD)
            .map_or(0, |(at, _)| at);
        if from > 0 {
            // Start at a word.
            from += text[from..first].find(' ').map_or(0, |space| space + 1);
        }
        let to = text[from..]
            .char_indices()
            .nth(EXCERPT_CHARS)
            .map_or(text.len(), |(at, _)| from + at);
        let mut cut = String::new();
        if from > 0 {
            cut.push('…');
        }
        cut.push_str(text[from..to].trim_end());
        if to < text.len() {
            cut.push('…');
        }
        text = cut;
        marks = marks_in(&text, terms);
    }
    let units = |to: usize| text[..to].encode_utf16().count();
    let marks = marks
        .iter()
        .map(|mark| (units(mark.start), units(mark.end)))
        .collect();
    (text, marks)
}
