//! Similar-note pairs on a synthetic vault: near-duplicates score high, an
//! unrelated note pairs with nothing, a pair just under 0.30 is excluded,
//! the per-note and total bounds hold, and the order is deterministic
//! regardless of input order. No file is written: the core reads supplied
//! note texts only.

use pkm_retrieval::similar::{SimilarNote, SimilarOptions, similar_pairs, similar_pairs_json};

fn note(path: &str, title: &str, tokens: &[String]) -> SimilarNote {
    SimilarNote {
        path: path.into(),
        text: format!("# {title}\n\n{}\n", tokens.join(" ")),
    }
}

fn words(prefix: &str, count: usize) -> Vec<String> {
    (0..count).map(|i| format!("{prefix}{i:02}")).collect()
}

/// Five notes: a near-duplicate pair with identical text, one unrelated
/// note, and a pair sharing part of their vocabulary whose TF-IDF cosine
/// (the same IDF BM25 uses) is 0.2851, just under the 0.30 floor.
fn vault() -> Vec<SimilarNote> {
    let mut pair_d = words("s", 5);
    pair_d.extend(words("d", 6));
    let mut pair_e = words("s", 5);
    pair_e.extend(words("e", 6));
    vec![
        note("Dup A.md", "duphead", &words("b", 10)),
        note("Dup B.md", "duphead", &words("b", 10)),
        note("Other.md", "otherhead", &words("u", 10)),
        note("Pair D.md", "pairhead", &pair_d),
        note("Pair E.md", "pairhead", &pair_e),
    ]
}

#[test]
fn near_duplicates_pair_unrelated_and_just_under_do_not() {
    let pairs = similar_pairs(&vault(), &SimilarOptions::default());
    assert_eq!(pairs.len(), 1, "{pairs:?}");
    let pair = &pairs[0];
    assert_eq!((pair.a.as_str(), pair.b.as_str()), ("Dup A.md", "Dup B.md"));
    assert!(pair.score > 0.9, "{}", pair.score);
    assert!(pairs.iter().all(|p| p.a != p.b), "no self pairs");
    assert!(
        pairs.iter().all(|p| p.a < p.b),
        "each pair once, a before b"
    );
}

#[test]
fn per_note_and_total_bounds_hold() {
    // Four identical notes: every pair scores 1.0.
    let notes: Vec<SimilarNote> = (0..4)
        .map(|i| note(&format!("Copy {i}.md"), "copyhead", &words("c", 8)))
        .collect();
    let one_each = similar_pairs(
        &notes,
        &SimilarOptions {
            per_note: 1,
            max_pairs: 2000,
        },
    );
    // One neighbour each: the greedy order takes Copy 0-1, then Copy 2-3
    // (every pair touching Copy 0 or Copy 1 is then full).
    assert_eq!(
        one_each
            .iter()
            .map(|p| (p.a.as_str(), p.b.as_str()))
            .collect::<Vec<_>>(),
        [("Copy 0.md", "Copy 1.md"), ("Copy 2.md", "Copy 3.md")],
        "{one_each:?}"
    );
    let two_each = similar_pairs(
        &notes,
        &SimilarOptions {
            per_note: 2,
            max_pairs: 2000,
        },
    );
    // Greedy in score-then-path order: Copy 0-1, Copy 0-2, Copy 1-2, Copy 1-3
    // would give Copy 1 three neighbours, so it accepts Copy 0-1, Copy 0-2,
    // Copy 1-3 (Copy 2-3 then has Copy 3 at its limit through Copy 1).
    assert_eq!(two_each.len(), 3, "{two_each:?}");
    for seed in 0..4 {
        let degree = two_each
            .iter()
            .filter(|p| p.a == format!("Copy {seed}.md") || p.b == format!("Copy {seed}.md"))
            .count();
        assert!(degree <= 2, "Copy {seed} has {degree} neighbours");
    }
    let total = similar_pairs(
        &notes,
        &SimilarOptions {
            per_note: 5,
            max_pairs: 2,
        },
    );
    assert_eq!(total.len(), 2, "{total:?}");
    assert_eq!(
        total
            .iter()
            .map(|p| (p.a.as_str(), p.b.as_str()))
            .collect::<Vec<_>>(),
        [("Copy 0.md", "Copy 1.md"), ("Copy 0.md", "Copy 2.md")]
    );
}

#[test]
fn output_is_deterministic_and_input_order_independent() {
    let notes = vault();
    let first = similar_pairs(&notes, &SimilarOptions::default());
    let again = similar_pairs(&notes, &SimilarOptions::default());
    assert_eq!(first, again);
    let mut shuffled = notes.clone();
    shuffled.reverse();
    shuffled.rotate_left(2);
    assert_eq!(similar_pairs(&shuffled, &SimilarOptions::default()), first);
}

#[test]
fn empty_vault_returns_no_pairs() {
    assert!(similar_pairs(&[], &SimilarOptions::default()).is_empty());
    assert_eq!(similar_pairs_json(r#"{"notes":[]}"#).unwrap(), "[]");
    let json = similar_pairs_json(
        &serde_json::json!({"notes": vault().iter().map(|n| serde_json::json!({"path": n.path, "text": n.text})).collect::<Vec<_>>()})
            .to_string(),
    )
    .unwrap();
    let parsed: Vec<serde_json::Value> = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed.len(), 1, "{json}");
    assert_eq!(parsed[0]["a"], "Dup A.md");
    assert_eq!(parsed[0]["b"], "Dup B.md");
    assert!(
        similar_pairs_json("{}")
            .unwrap_err()
            .starts_with("The similar-pairs request is invalid")
    );
}
