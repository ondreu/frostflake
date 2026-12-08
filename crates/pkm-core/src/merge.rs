//! Three-way text merge for sync: combines two edits of a common base
//! without changing bytes that neither side changed.
//!
//! The merge works on lines first. A region that both sides changed
//! differently is merged again on words (runs of whitespace and of other
//! characters), so two edits to different sentences of one paragraph still
//! merge, but only in prose: never inside code, tables, raw HTML, math,
//! link reference definitions, or frontmatter, and a word change that touches
//! Markdown syntax (links, wikilinks, URLs, emphasis, code spans) falls back
//! to a conflict. A task checkbox toggled on one side merges with a text edit
//! on the other.
//!
//! When both sides only inserted whole lines at the same place (two devices
//! appending a task to the same daily note), both insertions are kept,
//! `theirs` first, so every device that merges the same pair gets the same
//! bytes; when one insertion starts with the whole other one (a device that
//! saw fewer of the same appended lines, as after a server lost recent
//! versions), only the longer one is kept.
//!
//! Frontmatter merges per top-level key: different keys changed on each side
//! both apply, a key one side changed and the other removed keeps the change,
//! and set-valued keys (`tags`, `aliases`, `cssclasses`) changed on both
//! sides take both sides' additions and removals. The same scalar changed
//! differently is a conflict. Anything else that overlaps is a conflict, and
//! nothing is guessed. No rule looks at clocks: the result depends only on
//! the three texts and which side is `theirs`.

use pkm_syntax::front;
use similar::{Algorithm, DiffOp, capture_diff_slices};

/// The outcome of a three-way merge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Merge {
    /// Both changes combined.
    Clean(String),
    /// The changes overlap; keep both versions.
    Conflict,
}

/// Merges `ours` and `theirs`, two edits of `base`.
pub fn merge3(base: &str, ours: &str, theirs: &str) -> Merge {
    if ours == theirs || theirs == base {
        return Merge::Clean(ours.to_owned());
    }
    if ours == base {
        return Merge::Clean(theirs.to_owned());
    }
    let result = match (split_front(base), split_front(ours), split_front(theirs)) {
        (Some(b), Some(o), Some(t)) => merge_frontmatter(b.0, o.0, t.0)
            .and_then(|front| Some(front + &merge_lines(b.1, o.1, t.1, true)?)),
        _ => merge_lines(base, ours, theirs, true),
    };
    result.map_or(Merge::Conflict, Merge::Clean)
}

/// The line merge, with word merges in prose regions when `words` is set.
fn merge_lines(base: &str, ours: &str, theirs: &str, words: bool) -> Option<String> {
    if ours == theirs || theirs == base {
        return Some(ours.to_owned());
    }
    if ours == base {
        return Some(theirs.to_owned());
    }
    let (base_lines, our_lines, their_lines) = (lines(base), lines(ours), lines(theirs));
    let masks = (prose_mask(base), prose_mask(ours), prose_mask(theirs));
    let mut merged = String::with_capacity(ours.len().max(theirs.len()));
    for chunk in chunks(&base_lines, &our_lines, &their_lines) {
        match chunk {
            Chunk::Stable(text) | Chunk::Resolved { text, .. } => merged.push_str(&text),
            Chunk::Conflict {
                base,
                ours,
                theirs,
                at,
            } => {
                if base.is_empty() && ours.ends_with('\n') && theirs.ends_with('\n') {
                    // Both inserted whole lines here. Lines one side already
                    // has are not added twice; otherwise keep both.
                    if ours.starts_with(theirs.as_str()) {
                        merged.push_str(&ours);
                    } else if theirs.starts_with(ours.as_str()) {
                        merged.push_str(&theirs);
                    } else {
                        merged.push_str(&theirs);
                        merged.push_str(&ours);
                    }
                    continue;
                }
                let prose = |mask: &[bool], text: &str, from: usize| {
                    let count = lines(text).len();
                    // An empty region still needs prose around it.
                    let to = (from + count.max(1)).min(mask.len());
                    mask.get(from..to).is_some_and(|run| run.iter().all(|&p| p))
                        || (count == 0 && mask.is_empty())
                };
                let (bl, ol, tl) = (lines(&base), lines(&ours), lines(&theirs));
                if bl.len() == ol.len() && bl.len() == tl.len() && !bl.is_empty() {
                    // The same lines changed on each side, adjacent: merge
                    // line by line, and by words only within a prose line
                    // both sides changed.
                    for (index, ((b, o), t)) in bl.iter().zip(&ol).zip(&tl).enumerate() {
                        if o == b || o == t {
                            merged.push_str(t);
                        } else if t == b {
                            merged.push_str(o);
                        } else if words
                            && prose(&masks.0, b, at.0 + index)
                            && prose(&masks.1, o, at.1 + index)
                            && prose(&masks.2, t, at.2 + index)
                        {
                            merged.push_str(&merge_words(b, o, t)?);
                        } else {
                            return None;
                        }
                    }
                    continue;
                }
                if !words
                    || !prose(&masks.0, &base, at.0)
                    || !prose(&masks.1, &ours, at.1)
                    || !prose(&masks.2, &theirs, at.2)
                {
                    return None;
                }
                merged.push_str(&merge_words(&base, &ours, &theirs)?);
            }
        }
    }
    Some(merged)
}

/// Merges a prose region word by word; None when the changes overlap or a
/// change touches Markdown syntax.
fn merge_words(base: &str, ours: &str, theirs: &str) -> Option<String> {
    let mut merged = String::new();
    let tokens = (split_words(base), split_words(ours), split_words(theirs));
    for chunk in chunks(&tokens.0, &tokens.1, &tokens.2) {
        match chunk {
            Chunk::Stable(text) => merged.push_str(&text),
            Chunk::Resolved {
                text,
                base,
                identical,
            } => {
                if !identical && text != base && touches_syntax(&base, &text) {
                    return None;
                }
                merged.push_str(&text);
            }
            Chunk::Conflict { .. } => return None,
        }
    }
    Some(merged)
}

enum Chunk {
    Stable(String),
    /// One side's change, or the same change on both sides (`identical`).
    Resolved {
        text: String,
        base: String,
        identical: bool,
    },
    Conflict {
        base: String,
        ours: String,
        theirs: String,
        /// Where the region starts in base, ours, and theirs (token index).
        at: (usize, usize, usize),
    },
}

/// Splits after each line terminator, keeping it, so the pieces join back
/// to the exact input (CRLF, a BOM, and a missing final newline included).
fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// For each line, whether it is prose that may merge word by word. The tree
/// decides: a line is prose only when a `prose_ranges` span covers all of its
/// content, so code (fenced, indented, or inline), math, comments, raw HTML,
/// tables, link reference definitions, frontmatter, `Unknown`, and
/// depth-limited input are never prose. Byte ranges only.
fn prose_mask(text: &str) -> Vec<bool> {
    let (spans, blocked) = pkm_syntax::parsed::with_parsed(text, |parsed| {
        let tree = parsed.tree();
        let blocked = tree
            .nodes()
            .filter(|id| {
                matches!(
                    tree.kind(*id),
                    pkm_syntax::Kind::CodeSpan
                        | pkm_syntax::Kind::InlineMath
                        | pkm_syntax::Kind::HtmlInline
                        | pkm_syntax::Kind::Comment
                )
            })
            .map(|id| tree.range(id))
            .collect::<Vec<_>>();
        (parsed.prose_ranges(), blocked)
    });
    let mut mask = Vec::with_capacity(lines(text).len());
    let mut start = 0;
    for line in lines(text) {
        let content = line.trim_end_matches(['\r', '\n']);
        let content_end = start + content.len();
        let in_block = blocked
            .iter()
            .any(|range| range.start < content_end && range.end > start);
        mask.push(
            content_end > start
                && !in_block
                && spans
                    .iter()
                    .any(|span| span.start < content_end && span.end > start),
        );
        start += line.len();
    }
    mask
}

/// Whether a word-level change touches Markdown syntax, which only a whole
/// line change may alter. A task checkbox toggle is the one exception.
fn touches_syntax(base: &str, changed: &str) -> bool {
    let checkbox = |text: &str| matches!(text, "[ ]" | "[x]" | "[X]");
    if checkbox(base) && checkbox(changed) {
        return false;
    }
    [base, changed].iter().any(|text| {
        text.contains([
            '[', ']', '(', ')', '`', '*', '_', '<', '>', '$', '|', '\\', '#',
        ]) || text.contains("~~")
            || text.contains("==")
            || text.contains("://")
    })
}

/// Splits into alternating runs of whitespace and of other characters.
fn split_words(text: &str) -> Vec<&str> {
    let mut pieces = Vec::new();
    let mut start = 0;
    let mut previous = None;
    for (index, character) in text.char_indices() {
        let space = character.is_whitespace();
        if previous.is_some_and(|was| was != space) {
            pieces.push(&text[start..index]);
            start = index;
        }
        previous = Some(space);
    }
    if start < text.len() {
        pieces.push(&text[start..]);
    }
    pieces
}

/// For each base token, the matching token index in `other`.
fn matches(base: &[&str], other: &[&str]) -> Vec<Option<usize>> {
    let mut found = vec![None; base.len()];
    for op in capture_diff_slices(Algorithm::Myers, base, other) {
        if let DiffOp::Equal {
            old_index,
            new_index,
            len,
        } = op
        {
            for offset in 0..len {
                found[old_index + offset] = Some(new_index + offset);
            }
        }
    }
    found
}

/// The classic diff3 walk: stable runs where both sides keep the base,
/// and between them regions that one side, both alike, or both
/// differently changed.
fn chunks(base: &[&str], ours: &[&str], theirs: &[&str]) -> Vec<Chunk> {
    let (to_ours, to_theirs) = (matches(base, ours), matches(base, theirs));
    let mut result = Vec::new();
    let (mut b, mut o, mut t) = (0, 0, 0);
    loop {
        let mut stable = String::new();
        while b < base.len() && to_ours[b] == Some(o) && to_theirs[b] == Some(t) {
            stable.push_str(base[b]);
            b += 1;
            o += 1;
            t += 1;
        }
        if !stable.is_empty() {
            result.push(Chunk::Stable(stable));
        }
        if b == base.len() && o == ours.len() && t == theirs.len() {
            return result;
        }
        // The next base token that both sides kept ends the unstable region.
        let (next_b, next_o, next_t) = (b..base.len())
            .find_map(|index| Some((index, to_ours[index]?, to_theirs[index]?)))
            .unwrap_or((base.len(), ours.len(), theirs.len()));
        let region = |tokens: &[&str], from: usize, to: usize| tokens[from..to].concat();
        let base_text = region(base, b, next_b);
        let our_text = region(ours, o, next_o);
        let their_text = region(theirs, t, next_t);
        if our_text == base_text || our_text == their_text {
            let identical = our_text == their_text;
            result.push(Chunk::Resolved {
                text: their_text,
                base: base_text,
                identical,
            });
        } else if their_text == base_text {
            result.push(Chunk::Resolved {
                text: our_text,
                base: base_text,
                identical: false,
            });
        } else {
            result.push(Chunk::Conflict {
                base: base_text,
                ours: our_text,
                theirs: their_text,
                at: (b, o, t),
            });
        }
        (b, o, t) = (next_b, next_o, next_t);
    }
}

/// A frontmatter block as its opening line, its top-level entries (comments
/// before the first key under the key ""), and its closing line.
struct Front<'a> {
    open: &'a str,
    entries: Vec<(String, String)>,
    close: &'a str,
}

/// The frontmatter block and its body, split by `pkm_syntax::front`. A block
/// whose closing line has no newline is not split (the merge needs a line
/// ending to put the next line after).
fn split_front(text: &str) -> Option<(&str, &str)> {
    let block = front::block(text)?;
    text[block.close.clone()]
        .ends_with('\n')
        .then(|| text.split_at(block.end()))
}

fn parse_front(block: &str) -> Option<Front<'_>> {
    let found = front::block(block)?;
    let mut entries: Vec<(String, String)> = Vec::new();
    for entry in front::entries(block, found.body.clone()) {
        let text = block[entry.range.clone()].to_owned();
        let key = match entry.kind {
            front::EntryKind::Comment => {
                // A top-level comment is its own entry, named by its text.
                let mut key = block[entry.head.clone()].trim_end().to_owned();
                while entries.iter().any(|(k, _)| *k == key) {
                    key.push('#');
                }
                key
            }
            front::EntryKind::Key => {
                let key = block[entry.key?]
                    .trim()
                    .trim_matches(['"', '\''])
                    .to_owned();
                if key.is_empty() || entries.iter().any(|(k, _)| *k == key) {
                    return None;
                }
                key
            }
            front::EntryKind::Leading => String::new(),
        };
        entries.push((key, text));
    }
    Some(Front {
        open: &block[..found.body.start],
        entries,
        close: &block[found.close],
    })
}

/// Merges two frontmatter edits key by key; falls back to a line merge
/// (no word merges) when a block is not plain top-level keys.
fn merge_frontmatter(base: &str, ours: &str, theirs: &str) -> Option<String> {
    let parsed = (parse_front(base), parse_front(ours), parse_front(theirs));
    let (Some(b), Some(o), Some(t)) = parsed else {
        return merge_lines(base, ours, theirs, false);
    };
    if b.open != o.open || b.open != t.open || b.close != o.close || b.close != t.close {
        return merge_lines(base, ours, theirs, false);
    }
    let get = |front: &Front, key: &str| {
        front
            .entries
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, text)| text.clone())
    };
    let resolve = |key: &str| -> Option<Option<String>> {
        let (bv, ov, tv) = (get(&b, key), get(&o, key), get(&t, key));
        Some(if ov == tv || tv == bv {
            ov
        } else if ov == bv {
            tv
        } else {
            match (&bv, ov, tv) {
                // An edit beats a removal.
                (_, Some(edit), None) | (_, None, Some(edit)) => Some(edit),
                (_, Some(ov), Some(tv)) => Some(merge_entry(key, bv.as_deref(), &ov, &tv)?),
                (_, None, None) => None,
            }
        })
    };
    // Theirs' order; a key only ours has goes after the key it follows in
    // ours (so a kept edit returns to its place), or first; after any keys
    // theirs added there.
    let mut order: Vec<&str> = t.entries.iter().map(|(k, _)| k.as_str()).collect();
    for (index, (key, _)) in o.entries.iter().enumerate() {
        if order.contains(&key.as_str()) {
            continue;
        }
        let at = o.entries[..index]
            .iter()
            .rev()
            .find_map(|(before, _)| order.iter().position(|k| k == before))
            .map_or(0, |position| position + 1);
        let known = |k: &str| b.entries.iter().chain(&o.entries).any(|(x, _)| x == k);
        let mut at = at;
        while at < order.len() && !known(order[at]) {
            at += 1;
        }
        order.insert(at, key);
    }
    let mut out = String::from(t.open);
    for key in order {
        if let Some(text) = resolve(key)? {
            out.push_str(&text);
        }
    }
    out.push_str(t.close);
    Some(out)
}

const SET_KEYS: &[&str] = &["tags", "tag", "aliases", "alias", "cssclasses", "cssclass"];

/// One key both sides changed: a set-valued list takes both sides' changes;
/// anything else must merge on lines alone.
fn merge_entry(key: &str, base: Option<&str>, ours: &str, theirs: &str) -> Option<String> {
    if SET_KEYS.contains(&key.to_ascii_lowercase().as_str()) {
        let items = |text: &str| list_items(text);
        if let (Some(o), Some(t)) = (items(ours), items(theirs)) {
            let b = base.map_or(Some(Vec::new()), items)?;
            let removed =
                |item: &String| b.contains(item) && (!o.contains(item) || !t.contains(item));
            let mut merged: Vec<String> = t.iter().filter(|item| !removed(item)).cloned().collect();
            for item in &o {
                if !b.contains(item) && !merged.contains(item) {
                    merged.push(item.clone());
                }
            }
            return render_list(theirs, &merged);
        }
    }
    merge_lines(base.unwrap_or(""), ours, theirs, false)
}

/// The items of `key: [a, b]` or a block list, as written (quotes kept).
fn list_items(entry: &str) -> Option<Vec<String>> {
    let entry_lines = lines(entry);
    let (_, value) = entry_lines.first()?.split_once(':')?;
    let value = value.trim();
    if entry_lines.len() == 1 {
        let inner = value.strip_prefix('[')?.strip_suffix(']')?;
        // Items as written, quotes kept; commas inside quotes do not split.
        let mut items = Vec::new();
        let mut current = String::new();
        let mut quote: Option<char> = None;
        for c in inner.chars() {
            match (quote, c) {
                (None, '[' | ']' | '{' | '}') => return None,
                (None, '"' | '\'') => {
                    quote = Some(c);
                    current.push(c);
                }
                (Some(open), _) if c == open => {
                    quote = None;
                    current.push(c);
                }
                (None, ',') => items.push(std::mem::take(&mut current)),
                _ => current.push(c),
            }
        }
        if quote.is_some() {
            return None;
        }
        items.push(current);
        return Some(
            items
                .into_iter()
                .map(|item| item.trim().to_owned())
                .filter(|item| !item.is_empty())
                .collect(),
        );
    }
    if !value.is_empty() {
        return None;
    }
    entry_lines[1..]
        .iter()
        .map(|line| {
            let item = line.trim().strip_prefix("- ")?.trim();
            (!item.is_empty() && !item.starts_with(['[', '{', '#'])).then(|| item.to_owned())
        })
        .collect()
}

/// Writes `items` in the shape of `template` (flow or block list).
fn render_list(template: &str, items: &[String]) -> Option<String> {
    let template_lines = lines(template);
    let first = template_lines.first()?;
    let eol = if first.ends_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    if template_lines.len() == 1 {
        let open = first.find('[')?;
        let close = first.rfind(']')?;
        return Some(format!(
            "{}{}{}",
            &first[..=open],
            items.join(", "),
            &first[close..]
        ));
    }
    let sample = template_lines.get(1)?;
    let prefix = &sample[..sample.find("- ")? + 2];
    let mut out = (*first).to_owned();
    for item in items {
        out.push_str(prefix);
        out.push_str(item);
        out.push_str(eol);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The line scanner the merge used before frontmatter splitting moved to
    /// `pkm_syntax::front`, kept as the reference for the agreement test.
    mod legacy {
        use super::super::{Front, lines};

        pub fn split_front(text: &str) -> Option<(&str, &str)> {
            let mut offset = 0;
            for (index, line) in text.split_inclusive('\n').enumerate() {
                let bare = line
                    .trim_start_matches('\u{feff}')
                    .trim_end_matches(['\r', '\n']);
                offset += line.len();
                if index == 0 {
                    if bare != "---" || !line.ends_with('\n') {
                        return None;
                    }
                } else if (bare == "---" || bare == "...") && line.ends_with('\n') {
                    return Some(text.split_at(offset));
                }
            }
            None
        }

        pub fn parse_front(block: &str) -> Option<Front<'_>> {
            let all = lines(block);
            let (open, close) = (*all.first()?, *all.last()?);
            let mut entries: Vec<(String, String)> = Vec::new();
            for line in &all[1..all.len() - 1] {
                if line.starts_with('#') {
                    // A top-level comment is its own entry, named by its text.
                    let mut key = line.trim_end().to_owned();
                    while entries.iter().any(|(k, _)| *k == key) {
                        key.push('#');
                    }
                    entries.push((key, (*line).to_owned()));
                    continue;
                }
                let starts_key = !line.starts_with([' ', '\t', '-', '\r', '\n']);
                if starts_key {
                    let (key, _) = line.split_once(':')?;
                    let key = key.trim().trim_matches(['"', '\'']).to_owned();
                    if key.is_empty() || entries.iter().any(|(k, _)| *k == key) {
                        return None;
                    }
                    entries.push((key, (*line).to_owned()));
                } else if let Some(last) = entries.last_mut() {
                    last.1.push_str(line);
                } else {
                    entries.push((String::new(), (*line).to_owned()));
                }
            }
            Some(Front {
                open,
                entries,
                close,
            })
        }
    }

    fn clean(base: &str, ours: &str, theirs: &str) -> String {
        match merge3(base, ours, theirs) {
            Merge::Clean(text) => text,
            Merge::Conflict => panic!("unexpected conflict for {ours:?} and {theirs:?}"),
        }
    }

    const BASE: &str =
        "\u{feff}# Daily\r\n\r\nPlan the pump check. Call Ana.\r\n\r\n- [ ] Order filters\r\n";

    #[test]
    fn keeps_one_sided_and_identical_changes() {
        let ours = BASE.replace("pump", "valve");
        assert_eq!(clean(BASE, &ours, BASE), ours);
        assert_eq!(clean(BASE, BASE, &ours), ours);
        assert_eq!(clean(BASE, &ours, &ours), ours);
    }

    #[test]
    fn merges_different_lines_and_sentences_and_preserves_bytes() {
        let ours = BASE.replace("# Daily", "# Daily log");
        let theirs = BASE.replace("Order filters", "Order filters and seals");
        assert_eq!(
            clean(BASE, &ours, &theirs),
            BASE.replace("# Daily", "# Daily log")
                .replace("Order filters", "Order filters and seals")
        );
        // Two sentences of one paragraph line.
        let ours = BASE.replace("pump", "valve");
        let theirs = BASE.replace("Ana", "Ana Novák");
        assert_eq!(
            clean(BASE, &ours, &theirs),
            BASE.replace("pump", "valve").replace("Ana", "Ana Novák")
        );
    }

    #[test]
    fn keeps_both_line_insertions_at_one_place_theirs_first() {
        let ours = format!("{BASE}- [ ] Check the valve\r\n");
        let theirs = format!("{BASE}- [ ] Call the supplier\r\n");
        assert_eq!(
            clean(BASE, &ours, &theirs),
            format!("{BASE}- [ ] Call the supplier\r\n- [ ] Check the valve\r\n")
        );
    }

    #[test]
    fn an_insertion_that_extends_the_other_is_kept_once() {
        let fewer = format!("{BASE}- [ ] Task 6\r\n- [ ] Task 7\r\n");
        let more = format!("{fewer}- [ ] Task 8\r\n");
        assert_eq!(clean(BASE, &more, &fewer), more);
        assert_eq!(clean(BASE, &fewer, &more), more);
    }

    #[test]
    fn overlapping_edits_conflict() {
        let ours = BASE.replace("pump", "valve");
        let theirs = BASE.replace("pump", "filter");
        assert_eq!(merge3(BASE, &ours, &theirs), Merge::Conflict);
        // An edit against a deletion of the same words.
        let theirs = BASE.replace(" the pump check.", "");
        assert_eq!(merge3(BASE, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn handles_empty_texts_and_missing_final_newline() {
        assert_eq!(clean("", "a\n", ""), "a\n");
        assert_eq!(clean("a", "a\nb", "c\na"), "c\na\nb");
        assert_eq!(merge3("", "a", "b"), Merge::Conflict);
        let base = "one\ntwo";
        assert_eq!(clean(base, "one!\ntwo", "one\ntwo?"), "one!\ntwo?");
    }

    #[test]
    fn decomposed_accents_stay_intact() {
        let base = "Cafe\u{301} notes\nRe\u{301}sume\u{301}\n";
        let ours = base.replace("notes", "plans");
        let theirs = base.replace("Re\u{301}sume\u{301}", "Re\u{301}sume\u{301} draft");
        assert_eq!(
            clean(base, &ours, &theirs),
            "Cafe\u{301} plans\nRe\u{301}sume\u{301} draft\n"
        );
    }

    /// Seeded random notes: edits to different lines always merge to both
    /// edits, and the merge does not depend on which side is `ours`.
    #[test]
    fn random_edits_on_different_lines_merge_to_both() {
        const WORDS: &[&str] = &[
            "pump", "valve", "Ana", "ré", "e\u{301}", "🙂", "check", "[[Link]]",
        ];
        let mut state: u64 = 0x5eed;
        let mut next = |limit: usize| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as usize % limit
        };
        for _ in 0..500 {
            let count = 2 + next(6);
            let mut lines: Vec<String> = (0..count)
                .map(|_| {
                    let words: Vec<&str> =
                        (0..1 + next(5)).map(|_| WORDS[next(WORDS.len())]).collect();
                    format!(
                        "{}{}",
                        words.join(" "),
                        if next(2) == 0 { "\n" } else { "\r\n" }
                    )
                })
                .collect();
            if next(3) == 0 {
                let last = lines.last_mut().unwrap();
                last.truncate(last.trim_end().len());
            }
            let base = lines.concat();
            let first = next(count);
            let second = (first + 1 + next(count - 1)) % count;
            let edit = |lines: &[String], index: usize, word: &str| {
                let mut changed = lines.to_vec();
                let line = &changed[index];
                let end = line.trim_end_matches(['\r', '\n']).len();
                changed[index] = format!("{} {word}{}", &line[..end], &line[end..]);
                changed
            };
            let ours = edit(&lines, first, "ours");
            let theirs = edit(&lines, second, "theirs");
            let both = edit(&ours, second, "theirs").concat();
            let (ours, theirs) = (ours.concat(), theirs.concat());
            assert_eq!(clean(&base, &ours, &theirs), both, "{base:?}");
            assert_eq!(clean(&base, &theirs, &ours), both, "{base:?}");
        }
    }

    /// The shared `pkm_syntax::front` splitting gives the merge the same
    /// blocks, entries, and keys as its former line scanner, on generated
    /// frontmatter with comments, blank lines, quoted and duplicate keys,
    /// nested values, block scalars, CRLF, a BOM, and unterminated fences.
    #[test]
    fn shared_splitting_agrees_with_the_former_scanner() {
        const LINES: &[&str] = &[
            "title: Pump",
            "tags: [a, b]",
            "tags:",
            "  - a",
            "  - b",
            "- stray",
            "'quoted key': 1",
            "\"a:b\": 2",
            "url:http://x",
            "a:b: c",
            "plain words",
            "# comment",
            "#",
            "  # indented comment",
            "",
            "   ",
            "\t",
            "nested:",
            "  inner: 1",
            "  list:",
            "    - x",
            "summary: |",
            "  text: here",
            "folded: >-",
            "  more",
            "title: Again",
            "---x",
            "a --- b",
            ": empty",
            "key:",
            "\"\": 3",
        ];
        let mut state: u64 = 0xf40717;
        let mut next = |limit: usize| {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            (state >> 33) as usize % limit
        };
        let (mut blocks, mut parsed, mut refused) = (0, 0, 0);
        for _ in 0..4000 {
            let eol = if next(3) == 0 { "\r\n" } else { "\n" };
            let mut text = String::new();
            if next(8) == 0 {
                text.push('\u{feff}');
            }
            text.push_str("---");
            text.push_str(eol);
            for _ in 0..next(9) {
                text.push_str(LINES[next(LINES.len())]);
                text.push_str(eol);
            }
            match next(10) {
                0 => {}
                1 => text.push_str("---"),
                2 => text.push_str("..."),
                3 => text.push_str("--- \n"),
                4 => text.push_str(&format!("...{eol}")),
                _ => text.push_str(&format!("---{eol}")),
            }
            text.push_str("Body\n");

            let old = legacy::split_front(&text);
            let new = split_front(&text);
            assert_eq!(old, new, "{text:?}");
            let Some((block, _)) = old else {
                refused += 1;
                continue;
            };
            blocks += 1;
            let (old, new) = (legacy::parse_front(block), parse_front(block));
            assert_eq!(old.is_some(), new.is_some(), "{block:?}");
            if let (Some(old), Some(new)) = (old, new) {
                parsed += 1;
                assert_eq!(old.open, new.open, "{block:?}");
                assert_eq!(old.close, new.close, "{block:?}");
                assert_eq!(old.entries, new.entries, "{block:?}");
            }
        }
        // The corpus reaches every outcome, so the comparison is not vacuous.
        assert!(
            blocks > 1500 && parsed > 300 && refused > 300,
            "{blocks} {parsed} {refused}"
        );
    }

    #[test]
    fn a_checkbox_toggle_merges_with_a_text_edit_on_the_same_line() {
        let ours = BASE.replace("- [ ] Order", "- [x] Order");
        let theirs = BASE.replace("Order filters", "Order filters and seals");
        let both = BASE.replace("- [ ] Order filters", "- [x] Order filters and seals");
        assert_eq!(clean(BASE, &ours, &theirs), both);
        assert_eq!(clean(BASE, &theirs, &ours), both);
        // Both toggling differently, or both changing the text, is a conflict.
        let other = BASE.replace("Order filters", "Order seals");
        assert_eq!(merge3(BASE, &theirs, &other), Merge::Conflict);
    }

    #[test]
    fn no_word_merges_outside_prose() {
        let cases = [
            // Fenced code: two edits on one line.
            (
                "```\nlet x = 1; let y = 2;\n```\n",
                "x = 1",
                "x = 3",
                "y = 2",
                "y = 4",
            ),
            // Indented code.
            (
                "Text\n\n    let x = 1; let y = 2;\n",
                "x = 1",
                "x = 3",
                "y = 2",
                "y = 4",
            ),
            // A table row.
            (
                "| a | b |\n| - | - |\n| one | two |\n",
                "one",
                "uno",
                "two",
                "dos",
            ),
            // Raw HTML.
            (
                "<div class=\"note\">one two</div>\n",
                "one",
                "uno",
                "two",
                "dos",
            ),
            // Math.
            ("$$ a + b $$\n", "a +", "c +", "+ b", "+ d"),
            // A link reference definition.
            (
                "[ref]: https://example.com/a title\n",
                "/a",
                "/b",
                "title",
                "name",
            ),
        ];
        for (base, find_a, with_a, find_b, with_b) in cases {
            let ours = base.replace(find_a, with_a);
            let theirs = base.replace(find_b, with_b);
            assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict, "{base:?}");
        }
        // Frontmatter values never merge by words.
        let base = "---\ntitle: Pump check plan\n---\nBody\n";
        let ours = base.replace("Pump", "Valve");
        let theirs = base.replace("plan", "notes");
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn a_word_change_touching_markdown_syntax_is_a_conflict() {
        let base = "See [the docs](https://example.com/a) and [[Ana]] today.\n";
        // A link target against a nearby word.
        let ours = base.replace("example.com/a", "example.com/b");
        let theirs = base.replace("today", "tomorrow");
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
        // A wikilink target.
        let ours = base.replace("[[Ana]]", "[[Bea]]");
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
        // Emphasis added around a word.
        let ours = base.replace("See", "*See*");
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
        // Plain words elsewhere on the line still merge.
        let ours = base.replace("See", "Read");
        assert_eq!(
            clean(base, &ours, &theirs),
            "Read [the docs](https://example.com/a) and [[Ana]] today."
                .replace("today", "tomorrow")
                + "\n"
        );
    }

    const FRONT: &str = "\u{feff}---\r\ntitle: Pump check\r\nstatus: draft\r\n# a comment\r\ntags: [work, pump]\r\naliases:\r\n  - Pump\r\n---\r\nBody\r\n";

    #[test]
    fn frontmatter_merges_by_key() {
        // Adjacent keys changed on each side.
        let ours = FRONT.replace("Pump check", "Pump check plan");
        let theirs = FRONT.replace("draft", "done");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT
                .replace("Pump check", "Pump check plan")
                .replace("draft", "done")
        );
        // A change beats a removal, either way round.
        let removed = FRONT.replace("status: draft\r\n", "");
        assert_eq!(clean(FRONT, &theirs, &removed), theirs);
        assert_eq!(clean(FRONT, &removed, &theirs), theirs);
        // New keys on both sides are both kept, theirs first.
        let ours = FRONT.replace("---\r\nBody", "owner: Ana\r\n---\r\nBody");
        let theirs = FRONT.replace("---\r\nBody", "due: 2026-12-09\r\n---\r\nBody");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT.replace(
                "---\r\nBody",
                "due: 2026-12-09\r\nowner: Ana\r\n---\r\nBody"
            )
        );
        // The same scalar changed differently is a conflict.
        let ours = FRONT.replace("draft", "done");
        let theirs = FRONT.replace("draft", "dropped");
        assert_eq!(merge3(FRONT, &ours, &theirs), Merge::Conflict);
        // Frontmatter and body edits merge together.
        let theirs = FRONT.replace("Body", "Body text");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT.replace("draft", "done").replace("Body", "Body text")
        );
    }

    #[test]
    fn set_valued_keys_take_both_sides_changes() {
        // Flow lists: one side adds, the other adds and removes.
        let ours = FRONT.replace("[work, pump]", "[work, pump, valve]");
        let theirs = FRONT.replace("[work, pump]", "[pump, review]");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT.replace("[work, pump]", "[pump, review, valve]")
        );
        assert_eq!(
            clean(FRONT, &theirs, &ours),
            FRONT.replace("[work, pump]", "[pump, valve, review]")
        );
        // Block lists keep their indent and line endings.
        let ours = FRONT.replace("  - Pump\r\n", "  - Pump\r\n  - Pumps\r\n");
        let theirs = FRONT.replace("  - Pump\r\n", "  - Pump check\r\n");
        assert_eq!(
            clean(FRONT, &ours, &theirs),
            FRONT.replace("  - Pump\r\n", "  - Pump check\r\n  - Pumps\r\n")
        );
        // Other lists are not sets.
        let base = "---\nsteps: [a, b]\n---\n";
        let ours = base.replace("[a, b]", "[a, b, c]");
        let theirs = base.replace("[a, b]", "[a, b, d]");
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    /// Iris's adversarial cases (December 7): silent merges inside math and
    /// quoted code, and needless conflicts on separate lines.
    #[test]
    fn math_quoted_fences_and_inline_code_never_merge_by_words() {
        let cases = [
            ("$$\na + b\n$$\n", "a +", "c +", "+ b", "+ d"),
            (
                "> ```\n> let x = 1; let y = 2;\n> ```\n",
                "x = 1",
                "x = 3",
                "y = 2",
                "y = 4",
            ),
            ("Use $ x + y $ and baz.\n", "x +", "z +", "+ y", "+ w"),
            (
                "Run `cargo test one two` now.\n",
                "one",
                "uno",
                "two",
                "dos",
            ),
        ];
        for (base, find_a, with_a, find_b, with_b) in cases {
            let ours = base.replace(find_a, with_a);
            let theirs = base.replace(find_b, with_b);
            assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict, "{base:?}");
        }
    }

    #[test]
    fn separate_adjacent_lines_merge_in_any_block() {
        let cases = [
            // Block scalar lines in frontmatter.
            (
                "---\ndescription: |\n  alpha\n  beta\n---\n",
                "  alpha\n",
                "  alpha ours\n",
                "  beta\n",
                "  beta theirs\n",
            ),
            // A setext heading's text and underline.
            ("Title\n=====\nBody\n", "Title", "Heading", "=====", "-----"),
            // A list item and its four-space continuation.
            (
                "- item\n    continuation\n- next\n",
                "- item\n",
                "- item ours\n",
                "continuation",
                "continuation theirs",
            ),
            // Two table rows.
            (
                "| a | b |\n| - | - |\n| one | two |\n| three | four |\n",
                "one",
                "uno",
                "four",
                "cuatro",
            ),
            // Two lines of fenced code.
            (
                "```\ncode one\ncode two\n```\n",
                "code one",
                "code one ours",
                "code two",
                "code two theirs",
            ),
        ];
        for (base, find_a, with_a, find_b, with_b) in cases {
            let ours = base.replacen(find_a, with_a, 1);
            let theirs = base.replacen(find_b, with_b, 1);
            let both = ours.replacen(find_b, with_b, 1);
            assert_eq!(clean(base, &ours, &theirs), both, "{base:?}");
            assert_eq!(clean(base, &theirs, &ours), both, "{base:?}");
        }
    }

    #[test]
    fn quoted_tags_take_both_sides_additions() {
        let base = "---\ntags: [\"a\", \"b, c\"]\n---\nBody\n";
        let ours = base.replace("\"b, c\"]", "\"b, c\", \"d\"]");
        let theirs = base.replace("\"b, c\"]", "\"b, c\", 'e']");
        assert_eq!(
            clean(base, &ours, &theirs),
            base.replace("\"b, c\"]", "\"b, c\", 'e', \"d\"]")
        );
    }

    #[test]
    fn a_fence_inside_a_list_is_not_prose() {
        let base = "- ```\n  alpha beta gamma\n  ```\n";
        let ours = base.replace("alpha", "ALPHA");
        let theirs = base.replace("gamma", "GAMMA");
        // The old line mask missed the fence after a list marker and merged
        // both words inside code; the tree keeps the block opaque.
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn a_multiline_html_comment_is_not_prose() {
        let base = "Before\n<!--\nalpha beta gamma\n-->\nAfter\n";
        let ours = base.replace("alpha", "ALPHA");
        let theirs = base.replace("gamma", "GAMMA");
        // The old mask only looked at the first `<` line and merged words
        // inside the comment.
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn inline_code_in_a_prose_line_is_not_prose() {
        let base = "Run the `pump check` now.\n";
        let ours = base.replace("Run", "Start");
        let theirs = base.replace("now", "today");
        // A line with a code span never merges by words, as before.
        assert_eq!(merge3(base, &ours, &theirs), Merge::Conflict);
    }

    #[test]
    fn both_sides_editing_one_paragraph_merge_word_by_word() {
        let base = "The pump is noisy and the valve sticks.\n";
        let ours = base.replace("noisy", "loud");
        let theirs = base.replace("sticks", "seizes");
        assert_eq!(
            clean(base, &ours, &theirs),
            "The pump is loud and the valve seizes.\n"
        );
    }

    /// Two disjoint word edits on one prose line merge to both, and fenced
    /// code and a comment keep their bytes, on generated notes.
    #[test]
    fn merged_edits_preserve_bytes_outside_the_edits() {
        let mut seed = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        for case in 0..200 {
            let word = format!("w{}", next() % 1000);
            let tail = format!("t{}", next() % 1000);
            let base = format!(
                "# Note {case}\n\nThe {word} sits here at {tail}.\n\n```\n{word} stays\n```\n\n<!-- {word} hidden -->\n\nEnd.\n"
            );
            let ours = base.replacen(&word, &format!("{word}O"), 1);
            let theirs = base.replacen(&tail, &format!("{tail}T"), 1);
            let expected = base.replacen(&word, &format!("{word}O"), 1).replacen(
                &tail,
                &format!("{tail}T"),
                1,
            );
            assert_eq!(clean(&base, &ours, &theirs), expected, "{base:?}");
            assert!(expected.contains(&format!("```\n{word} stays\n```")));
            assert!(expected.contains(&format!("<!-- {word} hidden -->")));
        }
    }
}
