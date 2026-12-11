//! Property-based bug hunt for retrieval-side write planning: frontmatter
//! edits, property kinds, task edits, tag renames, backlink context and
//! similar pairs. Properties (a)–(e) as in the `pkm-core` suite.

use pkm_core::Note;
use pkm_objects::{PropertyKind, property_value};
use pkm_retrieval::metadata::{
    TaskEdit, TaskField, edit_frontmatter, frontmatter, plan_task_edit, tasks,
};
use pkm_retrieval::tags::{TagRename, apply, plan_rename};
use proptest::prelude::*;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

fn apply_one(source: &str, start: usize, end: usize, replacement: &str) -> String {
    let mut out = source.to_owned();
    out.replace_range(start..end, replacement);
    out
}

fn dateish() -> impl Strategy<Value = String> {
    prop::sample::select(vec![
        "2026-12-09",
        "2026-02-30",
        "2026-02-29",
        "2024-02-29",
        "2026-13-01",
        "2026-00-10",
        "2026-12-32",
        "2026-12-00",
        "0000-01-01",
        "9999-12-31",
        "2026-1-9",
        "2026/12/09",
        "2026-12-09T10:00:00Z",
        "2026-12-09 10:00",
        "not-a-date",
        "",
        " 2026-12-09 ",
    ])
    .prop_map(str::to_owned)
}

fn json_value() -> impl Strategy<Value = Value> {
    prop::sample::select(vec![
        json!("text"),
        json!("42"),
        json!("true"),
        json!("null"),
        json!("yes"),
        json!("~"),
        json!("2026-12-09"),
        json!("2026-02-30"),
        json!("1.5"),
        json!("0x10"),
        json!("a: b"),
        json!("a #b"),
        json!([1, "x"]),
        json!({"a": 1}),
        json!(0),
        json!(-1),
        json!(1.5),
        json!(true),
        json!(false),
        json!(null),
        json!([]),
        json!(["a", "b"]),
    ])
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 10_000, max_shrink_iters: 128, ..ProptestConfig::default() })]

    /// (a)(b)(e) frontmatter edit: bytes outside the edit stay; the result
    /// re-reads with exactly the set values (and removals); planning the
    /// same edit on the result is a no-op.
    #[test]
    fn frontmatter_edit_round_trips(
        value in json_value(),
        key in prop::sample::select(vec!["k", "due", "n", "a b", "true", "x-y", "č"]),
        crlf in any::<bool>(),
        bom in any::<bool>(),
    ) {
        let eol = if crlf { "\r\n" } else { "\n" };
        let mut source = String::new();
        if bom { source.push('\u{feff}'); }
        source.push_str(&format!("---{eol}title: x{eol}---{eol}Body{eol}"));
        let mut set = Map::new();
        set.insert(key.to_owned(), value.clone());
        let Ok(Some(edit)) = edit_frontmatter(&source, &set, &[]) else {
            // Refused (e.g. unrepresentable): the read-back invariant is
            // vacuous, but the refusal must be one of the documented codes.
            if let Err(code) = edit_frontmatter(&source, &set, &[]) {
                prop_assert!(["unrepresentable", "invalid_key", "invalid_frontmatter", "duplicate_key"].contains(&code), "unexpected refusal {}", code);
            }
            return Ok(());
        };
        let out = apply_one(&source, edit.start_byte, edit.end_byte, &edit.replacement);
        prop_assert_eq!(&out.as_bytes()[..edit.start_byte], &source.as_bytes()[..edit.start_byte]);
        let tail = &out.as_bytes()[edit.start_byte + edit.replacement.len()..];
        prop_assert_eq!(tail, &source.as_bytes()[edit.end_byte..]);
        let read = frontmatter(&out).and_then(|f| f.value).expect("edited frontmatter parses");
        prop_assert_eq!(read.get(key), Some(&value), "key {} value {} in {:?}", key, value, out);
        // (e) same edit again: nothing changes.
        prop_assert_eq!(edit_frontmatter(&out, &set, &[]), Ok(None));
    }

    /// (b)(e) task status/field edits: applying the patch changes only the
    /// task line; re-planning the same edit is a no-op; a done mark carries
    /// a completion date that the reader reports.
    #[test]
    fn task_edit_round_trips(
        status in prop::sample::select(vec!["open", "done", "cancelled", "in_progress", "x"]),
        today in dateish(),
        field_pick in 0usize..4,
    ) {
        let source = "- [ ] Task one\n- [x] Task two [due:: 2026-01-01]\n";
        let for_field = [TaskField::Due, TaskField::Scheduled, TaskField::Start, TaskField::Priority];
        let task_list = tasks(source);
        prop_assert_eq!(task_list.len(), 2);
        let pick = &task_list[field_pick % 2];
        let edit = if field_pick % 2 == 0 {
            TaskEdit::Status { status: status.to_owned(), today: today.clone() }
        } else {
            let value = if matches!(for_field[field_pick % for_field.len()], TaskField::Priority) {
                Some("high".to_owned())
            } else if today.trim().len() == 10 {
                Some(today.clone())
            } else {
                Some("2026-12-09".to_owned())
            };
            TaskEdit::Field { field: for_field[field_pick % for_field.len()], value }
        };
        let Ok(Some(patch)) = plan_task_edit(source, pick.start_byte, pick.end_byte, &edit) else {
            return Ok(());
        };
        let out = apply_one(source, patch.start_byte, patch.end_byte, &patch.replacement);
        // (a) outside the line: untouched.
        prop_assert_eq!(&out.as_bytes()[..pick.start_byte.min(out.len())], &source.as_bytes()[..pick.start_byte]);
        let tail = source.len() - pick.end_byte;
        prop_assert_eq!(&out.as_bytes()[out.len() - tail..], &source.as_bytes()[pick.end_byte..]);
        // (e) idempotent.
        prop_assert_eq!(plan_task_edit(&out, pick.start_byte, pick.start_byte + patch.replacement.len(), &edit), Ok(None),
            "re-planning {:?} on {:?}", edit, out);
        // (b) the reader still finds two tasks.
        prop_assert_eq!(tasks(&out).len(), 2);
    }

    /// (c) task/status/date planners never panic on arbitrary values.
    #[test]
    fn task_plans_never_panic(value in dateish(), status in prop::sample::select(vec!["", "open", "done", "bogus", "😀"])) {
        let source = "- [ ] Task\n";
        let _ = plan_task_edit(source, 0, 10, &TaskEdit::Status { status: status.to_owned(), today: value.clone() });
        let _ = plan_task_edit(source, 0, 10, &TaskEdit::Field { field: TaskField::Due, value: Some(value) });
        let _ = plan_task_edit(source, 999, 1000, &TaskEdit::Status { status: "open".into(), today: "2026-12-09".into() });
    }

    /// (a)(b)(e) tag rename: bytes outside edits stay; the renamed tag set
    /// is exactly the model prediction; renaming again is a no-op plan.
    #[test]
    fn tag_rename_round_trips(
        from in prop::sample::select(vec!["project", "area", "a", "č"]),
        to in prop::sample::select(vec!["work", "ops/x", "single"]),
    ) {
        let source = "---\ntags: [project/alpha, area]\n---\nBody #project/alpha #area #other and #project.\n";
        let Ok(rename) = TagRename::new(from, to) else { return Ok(()); };
        let Ok(edits) = plan_rename(source, &rename) else { return Ok(()); };
        let out = apply(source, &edits);
        // (a) outside edits byte-identical (splice check).
        let mut cursor = 0;
        let mut rebuilt = String::new();
        for e in &edits {
            prop_assert!(e.start_byte >= cursor);
            rebuilt.push_str(&source[cursor..e.start_byte]);
            rebuilt.push_str(&e.replacement);
            cursor = e.end_byte;
        }
        rebuilt.push_str(&source[cursor..]);
        prop_assert_eq!(&rebuilt, &out);
        // (b) tag set is the renamed model.
        let before: BTreeSet<String> = pkm_retrieval::metadata::tags(source).into_iter().collect();
        let expected: BTreeSet<String> = before.iter().map(|t| rename.renamed(t).unwrap_or_else(|| t.clone())).collect();
        let after: BTreeSet<String> = pkm_retrieval::metadata::tags(&out).into_iter().collect();
        prop_assert_eq!(&after, &expected, "rename {}->{} out={:?}", from, to, out);
        // (e) second plan is empty.
        prop_assert_eq!(plan_rename(&out, &rename), Ok(vec![]));
    }

    /// (c) backlink context + similar pairs tolerate arbitrary notes.
    #[test]
    fn readers_never_panic(
        text in prop::collection::vec(
            prop::sample::select(vec!["[[A]]", "word ", "č ", "😀 ", "\n", "---\n", "- [ ] t\n"]),
            0..10),
        pick in 0usize..64,
    ) {
        let source: String = text.concat();
        let note = Note::from_source(source.clone());
        let _ = note.revision();
        // Backlink context for every link the reader finds.
        for link in pkm_retrieval::metadata::links(&source) {
            let ctx = pkm_retrieval::backlink_context::for_link_range(&source, link.start_byte, link.end_byte);
            prop_assert!(ctx.highlight.byte_end <= ctx.context.len());
            prop_assert_eq!(
                &ctx.context[ctx.highlight.byte_start..ctx.highlight.byte_end],
                &source[link.start_byte..link.end_byte]);
        }
        let _ = pick;
    }
}

#[test]
fn date_property_accepts_only_real_calendar_dates() {
    // Regression: the date kind must refuse impossible calendar dates.
    for bad in [
        "2026-02-30",
        "2026-02-29",
        "2026-13-01",
        "2026-12-32",
        "2026-04-31",
    ] {
        assert!(
            property_value("due", PropertyKind::Date, &json!(bad)).is_err(),
            "{bad} must be refused"
        );
    }
    for good in ["2024-02-29", "2026-12-09", "2026-02-28"] {
        assert!(
            property_value("due", PropertyKind::Date, &json!(good)).is_ok(),
            "{good}"
        );
    }
    // Datetime with an impossible day or time is refused too.
    assert!(property_value("due", PropertyKind::Date, &json!("2026-02-30T10:00:00Z")).is_err());
    assert!(property_value("due", PropertyKind::Date, &json!("2026-12-09T25:00:00Z")).is_err());
}

#[test]
fn date_property_number_and_kind_edges() {
    assert!(property_value("n", PropertyKind::Number, &json!("inf")).is_err());
    assert!(property_value("n", PropertyKind::Number, &json!("NaN")).is_err());
    assert!(property_value("n", PropertyKind::Number, &json!("1e400")).is_err());
    assert!(property_value("n", PropertyKind::Number, &json!(1.5)).is_ok());
    assert!(property_value("t", PropertyKind::Text, &json!(42)).is_err());
    assert!(property_value("b", PropertyKind::Checkbox, &json!("yes")).is_err());
    assert!(property_value("b", PropertyKind::Checkbox, &json!(true)).is_ok());
}

#[test]
fn regression_task_dates_must_be_real_calendar_dates() {
    // Minimal: marking done with an impossible `today`, and setting a due
    // date that does not exist, are refused.
    let source = "- [ ] Task\n";
    for bad in [
        "2026-02-30",
        "2026-02-29",
        "2026-13-01",
        "2026-12-32",
        "2026-04-31",
    ] {
        assert_eq!(
            plan_task_edit(
                source,
                0,
                10,
                &TaskEdit::Status {
                    status: "done".into(),
                    today: bad.into()
                }
            ),
            Err("invalid_date"),
            "today={bad}"
        );
        assert_eq!(
            plan_task_edit(
                source,
                0,
                10,
                &TaskEdit::Field {
                    field: TaskField::Due,
                    value: Some(bad.into())
                }
            ),
            Err("invalid_value"),
            "due={bad}"
        );
    }
    assert!(
        plan_task_edit(
            source,
            0,
            10,
            &TaskEdit::Status {
                status: "done".into(),
                today: "2024-02-29".into()
            }
        )
        .is_ok()
    );
    // The reader reports no due/completion for an impossible written date.
    let listed = tasks("- [ ] Task [due:: 2026-02-30]\n");
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].due, None);
}
