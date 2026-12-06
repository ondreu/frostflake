//! Three-way text merge for sync: combines two edits of a common base
//! without changing bytes that neither side changed.
//!
//! The merge works on lines first. A region that both sides changed
//! differently is merged again on words (runs of whitespace and of other
//! characters), so two edits to different sentences of one paragraph still
//! merge. When both sides only inserted whole lines at the same place (two
//! devices appending a task to the same daily note), both insertions are
//! kept, `theirs` first, so every device that merges the same pair gets the
//! same bytes; when one insertion starts with the whole other one (a device
//! that saw fewer of the same appended lines, as after a server lost recent
//! versions), only the longer one is kept. Anything else that overlaps is a
//! conflict, and nothing is guessed.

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
    let (base_lines, our_lines, their_lines) = (lines(base), lines(ours), lines(theirs));
    let mut merged = String::with_capacity(ours.len().max(theirs.len()));
    for chunk in chunks(&base_lines, &our_lines, &their_lines) {
        match chunk {
            Chunk::Stable(text) | Chunk::Resolved(text) => merged.push_str(&text),
            Chunk::Conflict { base, ours, theirs } => {
                if base.is_empty() && ours.ends_with('\n') && theirs.ends_with('\n') {
                    // Both inserted whole lines here. Lines one side already
                    // has are not added twice; otherwise keep both.
                    if ours.starts_with(theirs.as_str()) {
                        merged.push_str(&ours);
                        continue;
                    }
                    if theirs.starts_with(ours.as_str()) {
                        merged.push_str(&theirs);
                        continue;
                    }
                    merged.push_str(&theirs);
                    merged.push_str(&ours);
                    continue;
                }
                let words = (split_words(&base), split_words(&ours), split_words(&theirs));
                for chunk in chunks(&words.0, &words.1, &words.2) {
                    match chunk {
                        Chunk::Stable(text) | Chunk::Resolved(text) => merged.push_str(&text),
                        Chunk::Conflict { .. } => return Merge::Conflict,
                    }
                }
            }
        }
    }
    Merge::Clean(merged)
}

enum Chunk {
    Stable(String),
    Resolved(String),
    Conflict {
        base: String,
        ours: String,
        theirs: String,
    },
}

/// Splits after each line terminator, keeping it, so the pieces join back
/// to the exact input (CRLF, a BOM, and a missing final newline included).
fn lines(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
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
            result.push(Chunk::Resolved(their_text));
        } else if their_text == base_text {
            result.push(Chunk::Resolved(our_text));
        } else {
            result.push(Chunk::Conflict {
                base: base_text,
                ours: our_text,
                theirs: their_text,
            });
        }
        (b, o, t) = (next_b, next_o, next_t);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
