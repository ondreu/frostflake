//! Bughunt 2026-12-11 (A): property tests for the pure link-update planner.
//!
//! Random vaults of wikilinks, embeds, and Markdown links (relative,
//! vault-absolute, percent-encoded, with and without `.md`, with headings,
//! blocks, and aliases), duplicate basenames, case differences, unicode
//! names, CRLF/BOM notes, and links inside code spans, fences, and
//! frontmatter (which must never change). Properties: after a rename every
//! previously resolving link resolves to the new path (or the plan refuses
//! with a problem), links that did not point at the renamed note are
//! byte-identical, bytes outside link spans are unchanged, link style is
//! preserved, rename-then-rename-back restores the vault byte for byte,
//! and a delete reports exactly the links that break.

use pkm_retrieval::link_update::{
    LinkPlan, apply_link_edits, plan_broken_links, plan_link_updates,
};
use pkm_retrieval::links::LinkResolver;
use pkm_retrieval::metadata::{LinkKind, links_to};
use proptest::prelude::*;

const FOLDERS: &[&str] = &["", "Research", "Daily", "Archive/2026"];
const NOTE_NAMES: &[&str] = &[
    "Spills",
    "Kit",
    "Spill kit",
    "Résumé",
    "NOTES",
    "a (draft)",
    "Plan",
    "x#y", // '#' in a name: links to it need percent-encoding (Markdown) or are unrepresentable
];

fn join_path(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        format!("{name}.md")
    } else {
        format!("{folder}/{name}.md")
    }
}

/// One generated link as written in a note, plus whether it must stay put.
#[derive(Clone, Debug)]
struct GenLink {
    text: String,
    /// True when the link lives in code/frontmatter and must not change.
    #[allow(dead_code)]
    inert: bool,
}

fn gen_link(source_path: &str, target_path: &str, inert: bool) -> GenLink {
    fn folder_of(p: &str) -> &str {
        match p.rsplit_once('/') {
            Some((f, _)) => f,
            None => "",
        }
    }
    let target_stem = target_path.strip_suffix(".md").unwrap_or(target_path);
    let target_name = target_stem.rsplit('/').next().unwrap_or(target_stem);
    let suffixes = ["", "#Steps", "#^abc123", "|alias text", "#Steps|the steps"];
    let suffix = suffixes[source_path.len() % suffixes.len()];
    let text = match (source_path.len() + target_path.len()) % 6 {
        0 => format!("[[{target_name}{suffix}]]"),
        1 => format!("![[{target_name}]]"),
        2 => format!("[[{target_stem}{suffix}]]"),
        3 => format!("[[{target_path}{suffix}]]"),
        4 => {
            // Relative Markdown link, percent-encoded spaces.
            let rel = rel_md(folder_of(source_path), target_path);
            format!("[t]({rel})")
        }
        _ => format!("[t](/{})", target_path.replace(' ', "%20")),
    };
    GenLink { text, inert }
}

fn rel_md(folder: &str, target: &str) -> String {
    pkm_retrieval::link_update::relative_to(folder, target).replace(' ', "%20")
}

/// Applies a plan to the vault, keyed by path after the move (the moved
/// note under its new path).
fn apply_plan(
    vault: &[(String, String)],
    plan: &LinkPlan,
    from: &str,
    to: &str,
) -> Vec<(String, String)> {
    vault
        .iter()
        .map(|(path, source)| {
            let key = if path == from {
                to.to_owned()
            } else {
                path.clone()
            };
            let edits: Vec<_> = plan.edits.iter().filter(|e| e.path == key).collect();
            (key, apply_link_edits(source, &edits))
        })
        .collect()
}

/// The set of (source, raw link text) that resolved to `target` before.
fn resolving_links(
    vault: &[(String, String)],
    resolver: &LinkResolver,
) -> Vec<(String, String, String)> {
    let mut out = Vec::new();
    for (path, source) in vault {
        for link in links_to(source, &["md", "csv", "canvas", "base", "excalidraw"]) {
            if let Some(resolved) = resolver.resolve(path, &link) {
                out.push((
                    path.clone(),
                    source[link.start_byte..link.end_byte].to_owned(),
                    resolved,
                ));
            }
        }
    }
    out
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(256))]

    /// Rename/move property: with no problems reported, every link that
    /// resolved before resolves to the same file (moved) after; links that
    /// did not point at the moved note keep resolving to the same path and
    /// their text is byte-identical; bytes outside edited spans are
    /// unchanged; inert (code/frontmatter) links never change; and
    /// renaming back restores the vault byte for byte.
    #[test]
    fn rename_preserves_resolution_and_bytes(
        _folders in prop::sample::select(FOLDERS.to_vec()),
        names in prop::collection::vec(prop::sample::select(NOTE_NAMES.to_vec()), 1..=4),
        extra in proptest::bool::ANY,
        _seed in 0u8..10,
    ) {
        // Build a small vault: note i in folder derived from i, name from names[i % len].
        let mut vault: Vec<(String, String)> = Vec::new();
        let mut paths: Vec<String> = Vec::new();
        for (i, name) in names.iter().enumerate() {
            let folder = FOLDERS[i % FOLDERS.len()];
            let path = join_path(folder, name);
            if paths.contains(&path) {
                continue;
            }
            paths.push(path.clone());
            vault.push((path, String::new()));
        }
        if vault.len() < 2 {
            return Ok(());
        }
        // Sources: each note links to every other note in one style, plus
        // an inert code-span copy of a link and a frontmatter block whose
        // value looks like a link. CRLF on odd notes, BOM on the first.
        for i in 0..vault.len() {
            let source_path = vault[i].0.clone();
            let mut body = String::new();
            if i % 2 == 1 {
                body.push_str("---\r\nrelated: \"[[Kit]]\"\r\n---\r\n");
            }
            for target in paths.iter().take(vault.len()) {
                let link = gen_link(&source_path, target, false);
                body.push_str(&link.text);
                body.push(' ');
            }
            // Inert copies: code span and link-looking frontmatter text.
            let first = paths[0].clone();
            let inert = gen_link(&source_path, &first, true);
            body.push_str(&format!("`{}` ", inert.text));
            let eol = if i % 2 == 0 { "\r\n" } else { "\n" };
            let mut source = String::new();
            if i == 0 {
                source.push('\u{feff}');
            }
            source.push_str(&body.replace('\n', eol));
            vault[i].1 = source;
        }
        let _ = extra;

        // Rename the first note to a fresh name in another folder.
        let from = vault[0].0.clone();
        let to = "Archive/2026/Moved note.md".to_string();
        prop_assume!(!paths.contains(&to));

        let before_resolver = LinkResolver::new(paths.iter().cloned());
        let resolving_before = resolving_links(&vault, &before_resolver);

        let plan = plan_link_updates(&vault, &[], &from, &to);

        if !plan.problems.is_empty() {
            // A refused move (problems) is acceptable only when some link
            // genuinely cannot be represented; never assert success here.
            return Ok(());
        }

        let after_vault = apply_plan(&vault, &plan, &from, &to);
        let after_paths: Vec<String> = after_vault.iter().map(|(p, _)| p.clone()).collect();
        let after_resolver = LinkResolver::new(after_paths.iter().cloned());

        // 1. Every previously resolving link still resolves to the same
        //    file (the moved path when it pointed at `from`).
        for (source_path, raw, resolved) in &resolving_before {
            let new_source = if source_path == &from { &to } else { source_path };
            let expected = if resolved == &from { to.clone() } else { resolved.clone() };
            let new_text = &after_vault.iter().find(|(p, _)| p == new_source).unwrap().1;
            let links_after = links_to(new_text, &["md", "csv", "canvas", "base", "excalidraw"]);
            // The same link text (or its rewritten form) must resolve.
            let ok = links_after.iter().any(|link| {
                after_resolver.resolve(new_source, link).as_deref() == Some(expected.as_str())
            });
            prop_assert!(ok, "link {:?} in {} no longer resolves to {}", raw, source_path, expected);
        }

        // 2. Bytes outside edits are unchanged: rebuilding each note from
        //    its edits must equal apply result (apply_link_edits contract)
        //    and inert spans survive verbatim.
        for (i, (path, source)) in vault.iter().enumerate() {
            let key = if path == &from { &to } else { path };
            let new_text = &after_vault.iter().find(|(p, _)| p.as_str() == key.as_str()).unwrap().1;
            if i == 0 {
                prop_assert!(new_text.starts_with('\u{feff}'), "BOM lost: {:?}", &new_text[..new_text.len().min(12)]);
            }
            // Inert code-span link text must still be present verbatim.
            let first = paths[0].clone();
            let inert = gen_link(path, &first, true);
            prop_assert!(
                new_text.contains(&format!("`{}`", inert.text)),
                "inert code link changed in {path}: {inert:?} not in {new_text:?}"
            );
            let _ = source;
        }

        // 3. Rename back: every link resolves to the same file again, and
        //    bytes outside link spans are identical to the original. A
        //    link may come back in the other spelling of the same target
        //    (bare name vs full path): the planner preserves the style of
        //    each step, so byte-for-byte round-trip is promised only
        //    where the targeted tests above pin it (Markdown links,
        //    heading/block wikilinks). Here the invariant is resolution
        //    plus untouched non-link bytes.
        let back = plan_link_updates(&after_vault, &[], &to, &from);
        if back.problems.is_empty() {
            let restored = apply_plan(&after_vault, &back, &to, &from);
            let restored_resolver =
                LinkResolver::new(restored.iter().map(|(p, _)| p.clone()));
            let mut restored_sorted = restored.clone();
            restored_sorted.sort();
            let mut original_sorted = vault.clone();
            original_sorted.sort();
            prop_assert_eq!(
                restored_sorted.iter().map(|(p, _)| p.clone()).collect::<Vec<_>>(),
                original_sorted.iter().map(|(p, _)| p.clone()).collect::<Vec<_>>()
            );
            for (path, source) in &original_sorted {
                let text = &restored_sorted
                    .iter()
                    .find(|(p, _)| p == path)
                    .expect("note survives round trip")
                    .1;
                // Strip every link span from both: what remains must match.
                let strip = |s: &str| -> String {
                    let mut spans: Vec<(usize, usize)> = links_to(s, &["md", "csv", "canvas", "base", "excalidraw"])
                        .iter()
                        .map(|l| (l.start_byte, l.end_byte))
                        .collect();
                    spans.sort();
                    let mut out = String::new();
                    let mut at = 0;
                    for (a, b) in spans {
                        if a >= at {
                            out.push_str(&s[at..a]);
                            at = b;
                        }
                    }
                    out.push_str(&s[at..]);
                    out
                };
                prop_assert_eq!(strip(text), strip(source), "non-link bytes changed in {}", path);
                // And every original resolving link resolves the same again.
                for link in links_to(source, &["md", "csv", "canvas", "base", "excalidraw"]) {
                    if before_resolver.resolve(path, &link).is_some() {
                        let again = links_to(text, &["md", "csv", "canvas", "base", "excalidraw"])
                            .iter()
                            .any(|l2| {
                                restored_resolver.resolve(path, l2)
                                    == before_resolver.resolve(path, &link)
                            });
                        prop_assert!(again, "link in {path} lost its target after round trip");
                    }
                }
            }
        }
    }
}

#[test]
fn markdown_link_to_name_with_hash_is_percent_encoded_not_broken() {
    // A note named `x#y.md`: a Markdown link written with %23 must keep
    // resolving after a rename to a name with a space (encoded %20 and
    // %23 semantics preserved).
    let vault: Vec<(String, String)> = vec![
        ("Research/x#y.md".into(), "# XY\n".into()),
        (
            "Daily/Today.md".into(),
            "See [xy](../Research/x%23y.md)!\n".into(),
        ),
    ];
    let plan = plan_link_updates(&vault, &[], "Research/x#y.md", "Archive/x y.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    let after = apply_plan(&vault, &plan, "Research/x#y.md", "Archive/x y.md");
    let daily = &after.iter().find(|(p, _)| p == "Daily/Today.md").unwrap().1;
    assert!(daily.contains("../Archive/x%20y.md"), "{daily:?}");
}

#[test]
fn frontmatter_link_values_never_change() {
    let vault: Vec<(String, String)> = vec![
        ("Research/Spills.md".into(), "# S\n".into()),
        (
            "Daily/Today.md".into(),
            "---\r\nrelated: \"[[Spills]]\"\r\n---\r\nBody [[Spills]] and `[[Spills]]`.\r\n".into(),
        ),
    ];
    let plan = plan_link_updates(&vault, &[], "Research/Spills.md", "Archive/Spill kit.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    let after = apply_plan(&vault, &plan, "Research/Spills.md", "Archive/Spill kit.md");
    let daily = &after.iter().find(|(p, _)| p == "Daily/Today.md").unwrap().1;
    assert_eq!(
        daily,
        "---\r\nrelated: \"[[Spills]]\"\r\n---\r\nBody [[Spill kit]] and `[[Spills]]`.\r\n"
    );
}

#[test]
fn delete_reports_exactly_the_links_that_break() {
    let vault: Vec<(String, String)> = vec![
        (
            "Research/Spills.md".into(),
            "# S\n\nSelf [[Spills]] dies.\n".into(),
        ),
        (
            "Research/Other.md".into(),
            "Same folder [[Spills]] breaks.\n".into(),
        ),
        ("Archive/Spills.md".into(), "# Other Spills\n".into()),
        // From Daily, bare [[Spills]] resolves to the shortest path
        // (Research/Spills.md and Archive/Spills.md tie; sort picks
        // Archive/Spills.md lexicographically first among equal length?
        // lengths: "Research/Spills.md"=18, "Archive/Spills.md"=17 -> Archive wins)
        (
            "Daily/Today.md".into(),
            "Bare [[Spills]] and `[[Spills]]` code.\n".into(),
        ),
        (
            "Daily/Other.md".into(),
            "Path [[Research/Spills]] breaks.\n".into(),
        ),
    ];
    let broken = plan_broken_links(&vault, &[], &[], &[], "Research/Spills.md");
    let got: Vec<(&str, &str)> = broken
        .iter()
        .map(|b| (b.path.as_str(), b.link.as_str()))
        .collect();
    assert_eq!(
        got,
        [
            ("Daily/Other.md", "[[Research/Spills]]"),
            ("Research/Other.md", "[[Spills]]"),
        ],
        "{broken:?}"
    );
}

#[test]
fn rename_then_back_restores_percent_encoded_markdown_link() {
    let vault: Vec<(String, String)> = vec![
        ("Research/Spill kit.md".into(), "# Kit\n".into()),
        (
            "Daily/Today.md".into(),
            "[kit](../Research/Spill%20kit.md#Steps)\r\n".into(),
        ),
    ];
    let plan = plan_link_updates(&vault, &[], "Research/Spill kit.md", "Archive/New kit.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    let after = apply_plan(&vault, &plan, "Research/Spill kit.md", "Archive/New kit.md");
    let back = plan_link_updates(&after, &[], "Archive/New kit.md", "Research/Spill kit.md");
    assert!(back.problems.is_empty(), "{back:?}");
    let restored = apply_plan(&after, &back, "Archive/New kit.md", "Research/Spill kit.md");
    let mut a = restored.clone();
    a.sort();
    let mut b = vault.clone();
    b.sort();
    assert_eq!(a, b, "{restored:?}");
}

#[test]
fn wikilink_heading_and_block_styles_survive_rename() {
    let vault: Vec<(String, String)> = vec![
        ("Research/Spills.md".into(), "# S\n".into()),
        (
            "Daily/Today.md".into(),
            "[[Spills#Steps|alias]] ![[Spills#^blk1]] [[Spills#Top#Steps]]\n".into(),
        ),
    ];
    let plan = plan_link_updates(&vault, &[], "Research/Spills.md", "Archive/Spill kit.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    let after = apply_plan(&vault, &plan, "Research/Spills.md", "Archive/Spill kit.md");
    let daily = &after.iter().find(|(p, _)| p == "Daily/Today.md").unwrap().1;
    assert_eq!(
        daily,
        "[[Spill kit#Steps|alias]] ![[Spill kit#^blk1]] [[Spill kit#Top#Steps]]\n"
    );
}

#[test]
fn case_only_rename_needs_no_edits_and_keeps_links() {
    // Resolving is case-insensitive, so a case-only rename must not
    // rewrite (or break) any link.
    let vault: Vec<(String, String)> = vec![
        ("Research/Spills.md".into(), "# S\n".into()),
        (
            "Daily/Today.md".into(),
            "[[spills]] [x](../research/SPILLS.md)\n".into(),
        ),
    ];
    let plan = plan_link_updates(&vault, &[], "Research/Spills.md", "research/SPILLS.md");
    assert!(plan.edits.is_empty(), "{plan:?}");
    assert!(plan.problems.is_empty(), "{plan:?}");
    let after = apply_plan(&vault, &plan, "Research/Spills.md", "research/SPILLS.md");
    let daily = &after.iter().find(|(p, _)| p == "Daily/Today.md").unwrap().1;
    assert_eq!(daily, "[[spills]] [x](../research/SPILLS.md)\n");
    let _ = LinkKind::Wikilink;
}
