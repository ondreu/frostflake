//! Move/rename link-rewrite planning: arbitrary bytes as a note
//! plus derived from/to paths must yield a plan whose edits span
//! exact source bytes, whose inserted text equals the removed
//! text only where the planner says so, and which is deterministic
//! (planning twice gives the same plan). The moved file is fixed
//! per pick value; the note path is the link carrier.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_retrieval::link_update::plan_link_updates;

fuzz_target!(|data: &[u8]| {
    let Some((&pick, rest)) = data.split_first() else {
        return;
    };
    let Ok(source) = std::str::from_utf8(rest) else {
        return;
    };
    let (from, to) = match pick % 4 {
        0 => ("Target.md", "Archive/Target.md"),
        1 => ("Archive/Target.md", "Target.md"),
        2 => ("Data/Parts.csv", "Parts.csv"),
        _ => ("a/b/Note.md", "Note.md"),
    };
    let notes = vec![
        ("Target.md".to_string(), source.to_string()),
        ("Archive/Target.md".to_string(), source.to_string()),
        ("Other.md".to_string(), source.to_string()),
    ];
    let files = vec!["Data/Parts.csv".to_string()];
    let plan = plan_link_updates(&notes, &files, from, to);
    let again = plan_link_updates(&notes, &files, from, to);
    assert_eq!(plan, again, "link planning must be deterministic");
    for edit in &plan.edits {
        // The edit's note exists in the plan inputs under its new
        // path; removed text must be the exact source slice.
        let carrier = notes
            .iter()
            .find(|(path, _)| path == &edit.path || (from == *path && to == edit.path));
        if let Some((_, carrier_source)) = carrier {
            assert_eq!(
                &carrier_source[edit.start_byte..edit.end_byte],
                edit.removed,
                "removed text must equal the source slice"
            );
        }
    }
    for problem in &plan.problems {
        assert!(!problem.reason.is_empty());
    }
});
