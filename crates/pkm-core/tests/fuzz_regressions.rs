//! Regression tests for fuzz-found crashes in the tasks query
//! parser (nightly fuzz, December 2026). Each test feeds the
//! crashing input (or a smaller equivalent) through the public
//! entry point; before the fix the parse overflowed the stack,
//! after the fix it refuses with a `QueryError`.

#[test]
fn deeply_nested_groups_refuse_instead_of_overflowing_the_stack() {
    // 1616 unclosed groups crashed the parser with a stack
    // overflow (fuzz artifact crash-27c6bce0...).
    let source = "(".repeat(1616);
    let result = pkm_core::tasks_query::parse(&source);
    assert!(result.is_err(), "deep nesting must refuse, got {result:?}");
}

#[test]
fn nested_not_groups_refuse_instead_of_overflowing_the_stack() {
    let source = "not ".repeat(512) + &"(".repeat(512);
    let result = pkm_core::tasks_query::parse(&source);
    assert!(result.is_err(), "deep nesting must refuse, got {result:?}");
}

#[test]
fn a_reasonable_group_still_parses() {
    let source = "(".repeat(16) + "done" + &")".repeat(16);
    let result = pkm_core::tasks_query::parse(&source);
    assert!(result.is_ok(), "16 groups must still parse, got {result:?}");
}
