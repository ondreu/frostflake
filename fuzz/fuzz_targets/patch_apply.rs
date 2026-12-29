//! The patch-apply path: arbitrary bytes as a note plus arbitrary
//! byte-range patches must either apply to a string whose bytes
//! outside the patches are exactly the source's, or be refused --
//! never panic, never corrupt bytes outside the edited ranges.
//!
//! Input layout: the first source byte splits the input. Everything
//! after it is the source text (invalid UTF-8 is refused, as every
//! host refuses it). The byte before the split encodes the patch
//! count and replacements; patches are derived deterministically
//! from the source length by fixed strides, so any input yields
//! some patch list -- valid, overlapping, unsorted, or out of range.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_core::transaction::{Patch, apply_patches};

fuzz_target!(|data: &[u8]| {
    let Some((&split, rest)) = data.split_first() else {
        return;
    };
    let Ok(source) = std::str::from_utf8(rest) else {
        return;
    };
    let count = (split % 4) as usize;
    let mut patches: Vec<Patch> = Vec::with_capacity(count);
    for index in 0..count {
        // Strides walk the source and deliberately overshoot it on
        // later patches, so out-of-range is exercised too.
        let start = index.wrapping_mul(7).wrapping_add(split as usize) % (source.len() + 3);
        let end = start.saturating_add(index + 1) % (source.len() + 3);
        let (start, end) = if start <= end {
            (start, end)
        } else {
            (end, start)
        };
        patches.push(Patch {
            start_byte: start,
            end_byte: end,
            replacement: "x".repeat(index % 3),
        });
    }
    match apply_patches(source, &patches) {
        Ok(out) => {
            // Applying the same patches to the output is the identity
            // check only when they still validate; the splice
            // invariant is stronger and always available to check:
            // the output is the source with each patch range replaced.
            let mut expected = String::with_capacity(source.len());
            let mut cursor = 0usize;
            for patch in &patches {
                expected.push_str(&source[cursor..patch.start_byte]);
                expected.push_str(&patch.replacement);
                cursor = patch.end_byte;
            }
            expected.push_str(&source[cursor..]);
            assert_eq!(out, expected, "splice invariant for {source:?} {patches:?}");
        }
        Err(_) => {
            // A refusal must be a refusal: recomposing the same input
            // refuses again (no partial state leaks between calls).
            assert!(apply_patches(source, &patches).is_err());
        }
    }
});
