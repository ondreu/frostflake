//! One parse per note revision. Consumers parse a note once and reuse the
//! tree for every query; indexes key the cache by the note's revision so a
//! changed note is parsed again and an unchanged one is not.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

use crate::{Tree, parse, query};

/// A parsed note: the source text and its tree.
pub struct Parsed {
    source: String,
    tree: Tree,
}

impl Parsed {
    pub fn new(source: &str) -> Self {
        Self {
            source: source.to_owned(),
            tree: parse(source),
        }
    }

    pub(crate) fn from_parts(source: String, tree: Tree) -> Self {
        Self { source, tree }
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn tree(&self) -> &Tree {
        &self.tree
    }

    pub fn links(&self) -> Vec<query::LinkQuery> {
        query::links(&self.source, &self.tree)
    }

    pub fn tags(&self) -> Vec<query::TagQuery> {
        query::tags(&self.source, &self.tree)
    }

    pub fn tasks(&self) -> Vec<query::TaskQuery> {
        query::tasks(&self.source, &self.tree)
    }

    pub fn headings(&self) -> Vec<query::HeadingQuery> {
        query::headings(&self.source, &self.tree)
    }

    pub fn prose_ranges(&self) -> Vec<std::ops::Range<usize>> {
        query::prose_ranges(&self.source, &self.tree)
    }
}

thread_local! {
    /// The process-wide cache for callers that do not keep one: every query
    /// for the same revision in one thread reuses the parse.
    static SHARED: RefCell<SyntaxCache> = RefCell::new(SyntaxCache::default());
}

/// Runs `query` on the parsed note for `source`, reusing the thread's parse
/// when the revision has not changed.
pub fn with_parsed<R>(source: &str, query: impl FnOnce(&Parsed) -> R) -> R {
    let revision = revision(source);
    SHARED.with(|cache| {
        let parsed = cache.borrow_mut().get(revision, source);
        query(&parsed)
    })
}

/// A revision fingerprint for callers that have the note bytes but no
/// revision of their own: FNV-1a over the source, paired with its length so a
/// hash collision also has to collide on length.
pub fn revision(source: &str) -> u64 {
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in source.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash ^ (source.len() as u64).rotate_left(32)
}

/// A bounded cache of parsed notes keyed by revision. Clearing when full is
/// enough for an index build; a note revisited later in the same build is
/// parsed again rather than keeping unbounded trees in memory. It is full at
/// `capacity` notes or [`MAX_SOURCE_BYTES`], whichever comes first: while
/// someone types in a long note, every save is a new revision of all of it.
pub struct SyntaxCache {
    entries: HashMap<u64, Arc<Parsed>>,
    capacity: usize,
    source_bytes: usize,
}

/// The text the cached notes may have together. A tree takes about fifteen
/// times the memory of its text, so this is some 30 MB for each thread.
const MAX_SOURCE_BYTES: usize = 2 << 20;

impl SyntaxCache {
    pub fn new(capacity: usize) -> Self {
        Self {
            entries: HashMap::new(),
            capacity: capacity.max(1),
            source_bytes: 0,
        }
    }

    /// The parsed note for `revision`; parses `source` on a miss.
    pub fn get(&mut self, revision: u64, source: &str) -> Arc<Parsed> {
        if let Some(parsed) = self.entries.get(&revision) {
            return Arc::clone(parsed);
        }
        let parsed = Arc::new(Parsed::new(source));
        if self.entries.len() >= self.capacity
            || self.source_bytes + source.len() > MAX_SOURCE_BYTES
        {
            self.entries.clear();
            self.source_bytes = 0;
        }
        self.source_bytes += source.len();
        self.entries.insert(revision, Arc::clone(&parsed));
        parsed
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

impl Default for SyntaxCache {
    fn default() -> Self {
        Self::new(4096)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_parse_per_revision() {
        let mut cache = SyntaxCache::new(8);
        let first = cache.get(7, "# One\n");
        let second = cache.get(7, "# One\n");
        assert!(Arc::ptr_eq(&first, &second));
        let changed = cache.get(8, "# Two\n");
        assert!(!Arc::ptr_eq(&first, &changed));
        assert_eq!(changed.headings()[0].text, "Two");
        assert_eq!(cache.len(), 2);
    }

    #[test]
    fn a_full_cache_clears_instead_of_growing() {
        let mut cache = SyntaxCache::new(2);
        cache.get(1, "a\n");
        cache.get(2, "b\n");
        cache.get(3, "c\n");
        assert_eq!(cache.len(), 1);
    }

    #[test]
    fn many_revisions_of_a_long_note_do_not_pile_up() {
        let mut cache = SyntaxCache::default();
        let note = "Some words.\n\n".repeat(4000);
        for saved in 0..200 {
            let text = format!("{note}{saved}\n");
            cache.get(revision(&text), &text);
        }
        let held: usize = cache.entries.values().map(|note| note.source.len()).sum();
        assert!(held <= MAX_SOURCE_BYTES, "{held} bytes of text");
        assert_eq!(held, cache.source_bytes);
    }

    #[test]
    fn revision_changes_with_the_source() {
        assert_eq!(revision("same"), revision("same"));
        assert_ne!(revision("same"), revision("same\n"));
        assert_ne!(revision("a"), revision("b"));
    }

    #[test]
    fn parsed_queries_use_its_own_tree() {
        let parsed = Parsed::new("# Title\n\nA [[Note]] and #tag.\n\n- [x] Done\n");
        assert_eq!(parsed.links()[0].target, "Note");
        assert_eq!(parsed.tags()[0].name, "tag");
        assert_eq!(parsed.tasks()[0].state, 'x');
        assert_eq!(parsed.headings()[0].text, "Title");
        assert!(!parsed.prose_ranges().is_empty());
    }
}
