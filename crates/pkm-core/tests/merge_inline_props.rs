use pkm_core::merge::{Merge, merge3};
use pkm_syntax::{Kind, parse};
use proptest::prelude::*;

fn inline_nodes(source: &str) -> Vec<(Kind, &str)> {
    let tree = parse(source);
    tree.nodes()
        .filter_map(|id| {
            let kind = tree.kind(id);
            matches!(
                kind,
                Kind::Link
                    | Kind::LinkTail
                    | Kind::Wikilink
                    | Kind::Emphasis
                    | Kind::Strong
                    | Kind::CodeSpan
                    | Kind::Tag
            )
            .then(|| (kind, &source[tree.range(id)]))
        })
        .collect()
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(128))]

    #[test]
    fn inline_merge_preserves_generated_edits_and_parsed_nodes(
        kind in 0..5,
        a in "[a-z]{2,8}",
        b in "[a-z]{2,8}",
        crlf in any::<bool>(),
    ) {
        let span = |word: &str| match kind {
            0 => format!("[**{word}** note](/target)"),
            1 => format!("[[Target|{word} note]]"),
            2 => format!("*{word} note*"),
            3 => format!("`{word} note`"),
            _ => format!("#{word}"),
        };
        let eol = if crlf { "\r\n" } else { "\n" };
        let render = |inline: &str, plain: &str| format!("Read {} before {plain}.{eol}", span(inline));
        let base = render("original", "today");
        let ours = render(&a, "today");
        let theirs = render("original", &b);
        let expected = render(&a, &b);
        let forward = merge3(&base, &ours, &theirs);
        prop_assert_eq!(&forward, &Merge::Clean(expected.clone()));
        prop_assert_eq!(merge3(&base, &theirs, &ours), forward);
        let ours_nodes = inline_nodes(&ours);
        let theirs_nodes = inline_nodes(&theirs);
        for node in inline_nodes(&expected) {
            prop_assert!(ours_nodes.contains(&node) || theirs_nodes.contains(&node));
        }
        prop_assert_eq!(merge3(&base, &ours, &ours), Merge::Clean(ours.clone()));
        prop_assert_eq!(merge3(&base, &base, &theirs), Merge::Clean(theirs.clone()));
    }
}
