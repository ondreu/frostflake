use pkm_core::merge::{Merge, conflict_info, merge3};

#[test]
fn inline_edits_keep_both_sides_byte_for_byte() {
    let cases = [
        (
            "added emphasis",
            "Mark the pump before leaving.\n",
            "Mark the *pump* before leaving.\n",
            "Mark the pump before noon.\n",
            "Mark the *pump* before noon.\n",
        ),
        (
            "wikilink target",
            "See [[Pump|the pump]] again today.\n",
            "See [[Valve|the pump]] again today.\n",
            "See [[Pump|the pump]] again tomorrow.\n",
            "See [[Valve|the pump]] again tomorrow.\n",
        ),
        (
            "wikilink alias",
            "See [[Pump|the pump]] again today.\n",
            "See [[Pump|pump notes]] again today.\n",
            "See [[Pump|the pump]] again tomorrow.\n",
            "See [[Pump|pump notes]] again tomorrow.\n",
        ),
        (
            "tag",
            "File this under #pump again today.\n",
            "File this under #valve again today.\n",
            "File this under #pump again tomorrow.\n",
            "File this under #valve again tomorrow.\n",
        ),
        (
            "footnote reference",
            "See the note[^a] again today.\n\n[^a]: First.\n[^b]: Second.\n",
            "See the note[^b] again today.\n\n[^a]: First.\n[^b]: Second.\n",
            "See the note[^a] again tomorrow.\n\n[^a]: First.\n[^b]: Second.\n",
            "See the note[^b] again tomorrow.\n\n[^a]: First.\n[^b]: Second.\n",
        ),
        (
            "same checkbox toggle and disjoint words",
            "- [ ] Please read [the docs](/a) before today.\n",
            "- [x] Please review [the docs](/a) before today.\n",
            "- [x] Please read [the docs](/a) before tomorrow.\n",
            "- [x] Please review [the docs](/a) before tomorrow.\n",
        ),
        (
            "inside code and plain word",
            "Run `pump check status` again today.\n",
            "Run `pump verify status` again today.\n",
            "Run `pump check status` again tomorrow.\n",
            "Run `pump verify status` again tomorrow.\n",
        ),
        (
            "CRLF",
            "See [the docs](/a) again today.\r\n",
            "See [the docs](/b) again today.\r\n",
            "See [the docs](/a) again tomorrow.\r\n",
            "See [the docs](/b) again tomorrow.\r\n",
        ),
        (
            "Czech diacritics",
            "Čti [[Příručka|staré poznámky]] ještě dnes.\n",
            "Čti [[Příručka|nové poznámky]] ještě dnes.\n",
            "Čti [[Příručka|staré poznámky]] ještě zítra.\n",
            "Čti [[Příručka|nové poznámky]] ještě zítra.\n",
        ),
        (
            "inline math and plain word",
            "Use $x + y$ again today.\n",
            "Use $x + z$ again today.\n",
            "Use $x + y$ again tomorrow.\n",
            "Use $x + z$ again tomorrow.\n",
        ),
        (
            "inline HTML and plain word",
            "Use <span title=\"old value\"> again today.\n",
            "Use <span title=\"new value\"> again today.\n",
            "Use <span title=\"old value\"> again tomorrow.\n",
            "Use <span title=\"new value\"> again tomorrow.\n",
        ),
        (
            "inline comment and plain word",
            "Use %%old value%% again today.\n",
            "Use %%new value%% again today.\n",
            "Use %%old value%% again tomorrow.\n",
            "Use %%new value%% again tomorrow.\n",
        ),
    ];
    for (name, base, ours, theirs, expected) in cases {
        for (ours, theirs) in [(ours, theirs), (theirs, ours)] {
            assert_eq!(
                merge3(base, ours, theirs),
                Merge::Clean(expected.into()),
                "{name}"
            );
        }
    }
}

#[test]
fn inline_edits_with_unsafe_structure_still_prompt() {
    let cases = [
        (
            "same link text and target",
            "See [the long docs](/a) afterwards.\n",
            "See [the new docs](/a) afterwards.\n",
            "See [the long docs](/b) afterwards.\n",
        ),
        (
            "wrap across edited word",
            "See the long docs again today.\n",
            "See [the long docs](/a) again today.\n",
            "See the new docs again today.\n",
        ),
        (
            "delete closing bracket",
            "See [the old docs](/a) again today.\n",
            "See [the old docs(/a) again today.\n",
            "See [the old docs](/a) again tomorrow.\n",
        ),
        (
            "both sides edit one code span",
            "Run `pump check and print status` now.\n",
            "Run `pump verify and print status` now.\n",
            "Run `pump check and show status` now.\n",
        ),
        (
            "combined edits would create emphasis",
            "The old pump and valve today.\n",
            "The *old pump and valve today.\n",
            "The old pump and valve* today.\n",
        ),
    ];
    for (name, base, ours, theirs) in cases {
        for (ours, theirs) in [(ours, theirs), (theirs, ours)] {
            assert_eq!(merge3(base, ours, theirs), Merge::Conflict, "{name}");
            let info = conflict_info(base, ours, theirs).unwrap();
            assert!(!info.ranges.is_empty(), "{name}");
            assert_eq!(info.ours, ours, "{name}");
            assert_eq!(info.theirs, theirs, "{name}");
        }
    }
}
