//! Regression tests for fuzz-found parser crashes (nightly fuzz,
//! December 2026). Each test feeds the exact crashing input through
//! the public parse entry point; before the fix the parse panicked
//! inside the vendored comrak (`finalize(...).unwrap()` on `None`),
//! after the fix it returns a tree.
#![cfg(feature = "test-support")]

#[test]
fn markdown_roundtrip_crash_input_parses() {
    let source = "- > Quote -~text\u{a}>KKKKKKKKKKKKKKKKKKKKK\u{a}\u{9}\u{9}\u{9}\u{9}\u{9}\u{9}\u{9}\u{9}nce\u{a}  > ```\u{a}\u{a}> 1. List i\u{c}n a quote.\u{a}>    ~~~text \u{a}>   list [ ] PlKKKKKKKKKKkKKKKKKKKKKKKKK\u{2}\u{0}\u{0}\u{0}\u{0}\u{0}\u{0}\u{0}K$$KKKKKKKKK)KKKKKKKKK\u{d}\u{a}KKKKKKKKKKKKKK;KKKKKK\u{1}\u{0}\u{0}\u{0}\u{0}\u{0}\u{0}\u{15}K%KKKKKKKKKKKKKKKKKKKKKKKK\u{1f}$\u{a})id.ng\u{a}\u{a}st.\u{a}  >- >te iidd'c: \u{4}\u{0}\u{0}\u{0}\u{0}\u{0}\u{0}\u{0}\u{0}%\u{a}\u{a}[Vi~ible&]o[sute]l a list.\u{a}  >\u{a}\u{d}\u{a}uote il a list.\u{1a}\u{0}\u{0}\u{0}\u{a}  >\u{a}  $$\u{a})id.ngKKKKKKKKkKKKKKKKKKKKKKKK$$KKKK\u{a}\u{a}st.KK%%KKKK    l\u{a}  >";
    let tree = pkm_syntax::parse(source);
    assert_eq!(tree.range(tree.root()), 0..source.len());
}

#[test]
fn move_planner_crash_input_parses() {
    let source = "SeESeE\u{1}\u{0} \u{d}*See$%\u{0}0\u{0} \u{0}\u{0}\u{0}\u{0}\u{d}#\u{d}*\u{d}#\u{a} \u{d}\u{0}\u{0}\u{0}E\u{1}\u{0} \u{d}*\u{d}#\u{d}*\u{d} \u{0}\u{0}\u{0}\u{0}$$\u{1a} gp]m\u{d}\u{a}$$\u{a}$$ $$$#\u{a}\u{1}\u{0} \u{d}*\u{d}#\u{d}*\u{d}#\u{a} \u{d}\u{0}\u{0}\u{0}E\u{1}\u{0} \u{d}*\u{d}#\u{d}*\u{d}#\u{a}";
    let tree = pkm_syntax::parse(source);
    assert_eq!(tree.range(tree.root()), 0..source.len());
}
