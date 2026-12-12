//! Tasks query parser + evaluator: arbitrary bytes as a query must
//! parse or refuse without panicking; an accepted query evaluated
//! over a fixed synthetic task set must be deterministic and its
//! result bounded by the task set.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_core::tasks_query::{QueryTask, evaluate, parse};

fn task(path: &str, text: &str) -> QueryTask {
    QueryTask {
        path: path.into(),
        line: 1,
        start_byte: 0,
        end_byte: 0,
        status: "open".into(),
        text: text.into(),
        due: Some("2026-12-01".into()),
        scheduled: None,
        start: None,
        created: None,
        completion: None,
        priority: Some("high".into()),
        repeat: None,
        tags: vec!["work".into()],
        heading: None,
    }
}

fuzz_target!(|data: &[u8]| {
    let Ok(source) = std::str::from_utf8(data) else {
        return;
    };
    let Ok(query) = parse(source) else {
        return;
    };
    let tasks = vec![
        task("A.md", "first task"),
        task("B.md", "second task"),
    ];
    let result = evaluate(&query, &tasks, "2026-12-12");
    let again = evaluate(&query, &tasks, "2026-12-12");
    assert_eq!(result.tasks.len(), again.tasks.len(), "evaluation must be deterministic");
    assert!(result.tasks.len() <= tasks.len(), "result exceeds the task set");
    if let Some(limit) = query.limit {
        assert!(result.tasks.len() <= limit, "limit not honoured");
    }
});
