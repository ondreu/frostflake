//! The changes between two lists, as `similar` finds them with Myers'
//! algorithm. Its own `capture_diff_slices` picks one of three algorithms when
//! it runs, so all three would be in every module the browser downloads.

use std::hash::Hash;

use similar::{
    DiffOp,
    algorithms::{Capture, Compact, Replace, myers},
};

/// The same as `capture_diff_slices(Algorithm::Myers, old, new)`.
pub(crate) fn changes<T: Eq + Hash + Ord>(old: &[T], new: &[T]) -> Vec<DiffOp> {
    let mut found = Compact::new(Replace::new(Capture::new()), old, new);
    let done = myers::diff(&mut found, old, 0..old.len(), new, 0..new.len());
    let Ok(()) = done;
    found.into_inner().into_inner().into_ops()
}

#[cfg(test)]
mod tests {
    use super::changes;
    use similar::{Algorithm, capture_diff_slices};

    #[test]
    fn it_finds_what_the_library_finds() {
        // Every pair of lists of up to five of three letters.
        let lists: Vec<Vec<u8>> = (0..=5u32)
            .flat_map(|length| {
                (0..3u32.pow(length)).map(move |number| {
                    (0..length)
                        .map(|at| b'a' + (number / 3u32.pow(at) % 3) as u8)
                        .collect()
                })
            })
            .collect();
        for old in &lists {
            for new in &lists {
                assert_eq!(
                    changes(old, new),
                    capture_diff_slices(Algorithm::Myers, old, new),
                    "{old:?} {new:?}"
                );
            }
        }
    }
}
