//! Editor transactions on random synthetic notes: applying the planned
//! patches must equal applying the steps to the visible text (CRLF as one
//! character), and every byte outside the patches must stay as it was.

use pkm_core::blocks::{BlockKind, blocks, unit_hash};
use pkm_core::transaction::{Patch, Step, apply_patches, plan_transaction};
use pkm_syntax::offset::utf16_at;
use proptest::prelude::*;

fn piece() -> impl Strategy<Value = &'static str> {
    prop::sample::select(vec![
        "# Heading 🌱\n\n",
        "A paragraph with **bold**, *emphasis* and `code`.\n\n",
        "A [[Wiki|label]] link and #tag/one here.\n\n",
        "- item one\n- [ ] task two\n  - nested three\n\n",
        "| Díl | Poznámka |\n| --- | :-: |\n| Čerpadlo | `x\\|y` |\n\n",
        "```rust\nfn main() {}\n```\n\n",
        "> quoted line\n> second **bold**\n\n",
        "Czech: Příliš žluťoučký kůň.\n\n",
        "Astral: 😀 𝄞 👩‍🚀.\n\n",
        "***\n\n",
        "Same.\n\n",
        "Same.\n\n",
        "<!-- hidden -->\n\n",
        "Last line without an ending",
    ])
}

fn text() -> impl Strategy<Value = String> {
    proptest::collection::vec(
        prop::sample::select(vec!["x", " ", "ř", "😀", "\n", "**", "#t", "Ab"]),
        0..5,
    )
    .prop_map(|parts| parts.concat())
}

/// The note as the editor shows it: CRLF is one line break.
fn visible(source: &str) -> String {
    source.replace("\r\n", "\n")
}

/// Byte offsets inside `range` an editor can put a cursor at: character
/// boundaries that do not split a CRLF.
fn cursor_bytes(source: &str, range: std::ops::Range<usize>) -> Vec<usize> {
    let bytes = source.as_bytes();
    (range.start..=range.end)
        .filter(|&at| {
            source.is_char_boundary(at)
                && !(at > 0 && bytes[at - 1] == b'\r' && bytes.get(at) == Some(&b'\n'))
        })
        .collect()
}

/// Replaces UTF-16 ranges of `text` (sorted, non-overlapping) from the end.
fn apply_visible(text: &str, mut edits: Vec<(usize, usize, usize, String)>) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    // From the end; at one start the longer range first, so an insertion
    // and a deletion at the same position both land as planned, and two
    // units' insertions at their shared boundary keep the units' order.
    edits.sort_by_key(|edit| std::cmp::Reverse((edit.0, edit.1, edit.2)));
    let mut out = units;
    for (start, end, _, replacement) in edits {
        out.splice(start..end, replacement.encode_utf16());
    }
    String::from_utf16(&out).expect("valid UTF-16")
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 1500, max_shrink_iters: 256, ..ProptestConfig::default() })]

    #[test]
    fn planned_patches_equal_the_visible_edit(
        pieces in proptest::collection::vec(piece(), 1..10),
        crlf in any::<bool>(),
        bom in any::<bool>(),
        picks in proptest::collection::vec((any::<prop::sample::Index>(), any::<prop::sample::Index>(), any::<prop::sample::Index>(), text()), 1..4),
    ) {
        let mut source = pieces.concat();
        if crlf {
            source = source.replace('\n', "\r\n");
        }
        if bom {
            source.insert(0, '\u{feff}');
        }
        let units: Vec<_> = blocks(&source)
            .into_iter()
            .filter(|unit| !matches!(unit.kind, BlockKind::Bom | BlockKind::Frontmatter))
            .collect();
        prop_assume!(!units.is_empty());
        // At most one step per unit, so the steps never overlap.
        let mut used = std::collections::BTreeSet::new();
        let mut steps = Vec::new();
        let mut expected = Vec::new();
        for (unit_pick, a, b, typed) in picks {
            let index = unit_pick.index(units.len());
            if !used.insert(index) {
                continue;
            }
            let unit = &units[index];
            let typed = if unit.kind == BlockKind::Table { typed.replace('\n', "") } else { typed };
            let cursors = cursor_bytes(&source, unit.start..unit.end);
            let (mut start, mut end) = (cursors[a.index(cursors.len())], cursors[b.index(cursors.len())]);
            if start > end {
                std::mem::swap(&mut start, &mut end);
            }
            let (start16, end16) = (utf16_at(&source, start).unwrap(), utf16_at(&source, end).unwrap());
            steps.push(Step { unit_hash: unit_hash(&source, unit), start_utf16: start16, end_utf16: end16, text: typed.clone() });
            expected.push((start16, end16, unit.start, typed));
        }
        let patches = plan_transaction(&source, &steps).expect("valid steps plan");
        // Sorted and non-overlapping.
        for pair in patches.windows(2) {
            prop_assert!(pair[0].end_byte <= pair[1].start_byte);
        }
        let edited = apply_patches(&source, &patches).expect("patches apply");
        prop_assert_eq!(visible(&edited), apply_visible(&visible(&source), expected));
        // Every byte outside the patches is the source's, in order.
        let mut cursor = 0;
        let mut out = 0;
        for Patch { start_byte, end_byte, replacement } in &patches {
            let kept = &source.as_bytes()[cursor..*start_byte];
            prop_assert_eq!(&edited.as_bytes()[out..out + kept.len()], kept);
            out += kept.len() + replacement.len();
            cursor = *end_byte;
        }
        prop_assert_eq!(&edited.as_bytes()[out..], &source.as_bytes()[cursor..]);
    }
}
