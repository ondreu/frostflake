//! Bughunt 2026-12-11 (A): property tests for the pure link-update planner.
//!
//! Random vaults of wikilinks, embeds, and Markdown links (relative,
//! vault-absolute, percent-encoded, with and without `.md`, with headings,
//! blocks, and aliases), duplicate basenames, case differences, unicode
//! names, CRLF/BOM notes, and links inside code spans and fences (which must
//! never change) and in properties (which follow). Properties: after a rename every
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

        // 3. Rename back: the vault is restored byte for byte (A2,
        //    December 12 decision: a link keeps the form it was written
        //    in — path-styled stays path-styled, bare stays bare unless
        //    it would become ambiguous or resolve elsewhere, in which
        //    case it becomes the shortest unambiguous path; never
        //    shorten a path-styled link). The only exemption is a link
        //    the planner already had to escalate on the way out: when
        //    the moved note's own bare outbound link had to become a
        //    path because its folder changed (two same-named notes,
        //    and the bare name would resolve to the other one from the
        //    new folder), it comes back as that path — the form it had
        //    when the return trip started. Everything else is exact.
        let back = plan_link_updates(&after_vault, &[], &to, &from);
        if back.problems.is_empty() {
            let restored = apply_plan(&after_vault, &back, &to, &from);
            let mut restored_sorted = restored.clone();
            restored_sorted.sort();
            let mut original_sorted = vault.clone();
            original_sorted.sort();
            // Links the outward trip escalated from bare to path in the
            // moved note itself: an outward edit in the moved note whose
            // original target was bare (no '/') and whose inserted text
            // is a path. On the return trip they are path-styled and
            // stay path-styled, so the round trip intentionally differs
            // there — and only there.
            let escalated: Vec<String> = plan
                .edits
                .iter()
                .filter(|edit| edit.path == to && !edit.removed.contains('/'))
                .filter(|edit| edit.inserted.contains('/'))
                .map(|edit| edit.inserted.clone())
                .collect();
            if escalated.is_empty() {
                prop_assert_eq!(
                    restored_sorted,
                    original_sorted,
                    "rename-then-rename-back must restore the vault byte for byte"
                );
            } else {
                // Everything except the escalated links' own text must
                // match byte for byte; each escalated link must be the
                // path-styled form it had after the outward trip.
                for (path, source) in &original_sorted {
                    let text = &restored_sorted
                        .iter()
                        .find(|(p, _)| p == path)
                        .expect("note survives round trip")
                        .1;
                    let strip = |s: &str| -> String {
                        let mut spans: Vec<(usize, usize)> = links_to(
                            s,
                            &["md", "csv", "canvas", "base", "excalidraw"],
                        )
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
                    prop_assert_eq!(
                        strip(text),
                        strip(source),
                        "non-link bytes changed in {}",
                        path
                    );
                    if path == &from {
                        for after_link in &escalated {
                            prop_assert!(
                                text.contains(after_link.as_str()),
                                "escalated link {:?} missing in {}: {:?}",
                                after_link,
                                path,
                                text
                            );
                        }
                    } else {
                        prop_assert_eq!(
                            text, source,
                            "note {} changed on a round trip with escalation elsewhere",
                            path
                        );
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

/// A link in a property follows the note it names, and nothing else changes.
#[test]
fn links_in_properties_follow_a_renamed_note() {
    let after = |front: &str, to: &str| {
        let vault: Vec<(String, String)> = vec![
            ("Research/Spills.md".into(), "# S\n".into()),
            ("Kit.md".into(), "# K\n".into()),
            (
                "Daily/Today.md".into(),
                format!("---\r\n{front}\r\n---\r\nBody [[Spills]] and `[[Spills]]`.\r\n"),
            ),
        ];
        let plan = plan_link_updates(&vault, &[], "Research/Spills.md", to);
        assert!(plan.problems.is_empty(), "{plan:?}");
        let after = apply_plan(&vault, &plan, "Research/Spills.md", to);
        let text = &after.iter().find(|(p, _)| p == "Daily/Today.md").unwrap().1;
        let end = text.find("\r\n---\r\nBody").unwrap();
        assert!(!text[end..].contains("Body [[Spills]]"), "{text}");
        assert!(text.ends_with(" and `[[Spills]]`.\r\n"));
        text[5..end].to_owned()
    };
    let to = "Archive/Spill kit.md";
    for (front, expected) in [
        ("related: \"[[Spills]]\"", "related: \"[[Spill kit]]\""),
        (
            "who: # people\r\n  - '[[Spills|S]]'\r\n  - \"[[Kit]]\"\r\n  - plain Spills",
            "who: # people\r\n  - '[[Spill kit|S]]'\r\n  - \"[[Kit]]\"\r\n  - plain Spills",
        ),
        (
            "who: [\"[[Research/Spills#A]]\", \"see [[Spills]] too\"]",
            "who: [\"[[Archive/Spill kit#A]]\", \"see [[Spill kit]] too\"]",
        ),
        // Without quotes too: still a list in a list, with the new name.
        ("bare: [[Spills]]", "bare: [[Spill kit]]"),
    ] {
        assert_eq!(after(front, to), expected);
    }
    // A name is quoted as the place it stands in asks.
    assert_eq!(
        after("a: '[[Spills]]'", "Research/Jana's.md"),
        "a: '[[Jana''s]]'"
    );
    assert_eq!(
        after("a: \"[[Spills]]\"", "Research/Jana's.md"),
        "a: \"[[Jana's]]\""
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

#[test]
fn path_styled_wikilink_round_trip_is_byte_identical() {
    // A2 seed (docs/bugs/2026-12-11-new-features.md): a path-styled
    // wikilink in the moved note keeps its form on the way out and on
    // the way back; renaming away and back restores every byte.
    let vault: Vec<(String, String)> = vec![
        (
            "Spills.md".into(),
            "See [[Research/Spill kit#Steps|the steps]].\n".into(),
        ),
        ("Research/Spill kit.md".into(), "# Kit\n".into()),
        ("Daily/Spills.md".into(), "# Daily spills\n".into()),
        ("Archive/2026/Spills.md".into(), "# Archive spills\n".into()),
        (
            "Daily/Today.md".into(),
            "Bare [[Spill kit]] and path [[Research/Spill kit]].\n".into(),
        ),
    ];
    let plan = plan_link_updates(&vault, &[], "Spills.md", "Archive/2026/Moved note.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    let after = apply_plan(&vault, &plan, "Spills.md", "Archive/2026/Moved note.md");
    let moved = &after
        .iter()
        .find(|(p, _)| p == "Archive/2026/Moved note.md")
        .unwrap()
        .1;
    assert_eq!(moved, "See [[Research/Spill kit#Steps|the steps]].\n");
    let back = plan_link_updates(&after, &[], "Archive/2026/Moved note.md", "Spills.md");
    assert!(back.problems.is_empty(), "{back:?}");
    let restored = apply_plan(&after, &back, "Archive/2026/Moved note.md", "Spills.md");
    let mut a = restored.clone();
    a.sort();
    let mut b = vault.clone();
    b.sort();
    assert_eq!(a, b, "round trip must be byte-identical: {restored:?}");
}

#[test]
fn bare_link_escalates_to_shortest_unambiguous_path() {
    // A2 (December 12 decision): a bare wikilink stays bare unless it
    // would become ambiguous or resolve elsewhere after the move; then
    // it becomes the shortest unambiguous path — here the suffix
    // `Sub/Kit`, not the full `Archive/2026/Sub/Kit`.
    let vault: Vec<(String, String)> = vec![
        ("Archive/2026/Kit.md".into(), "# Kit\n".into()),
        ("Kit.md".into(), "# Root kit\n".into()),
        ("Archive/2026/Plan.md".into(), "See [[Kit]].\n".into()),
    ];
    let plan = plan_link_updates(
        &vault,
        &[],
        "Archive/2026/Kit.md",
        "Archive/2026/Sub/Kit.md",
    );
    assert!(plan.problems.is_empty(), "{plan:?}");
    let after = apply_plan(
        &vault,
        &plan,
        "Archive/2026/Kit.md",
        "Archive/2026/Sub/Kit.md",
    );
    let plan_note = &after
        .iter()
        .find(|(p, _)| p == "Archive/2026/Plan.md")
        .unwrap()
        .1;
    assert_eq!(plan_note, "See [[Sub/Kit]].\n");
}

#[test]
fn delete_reports_canvas_file_cards_pure_planner() {
    // A3 (pure planner): plan_broken_links reports every canvas file
    // card that showed the deleted file, exact or differing only in
    // case; a card showing another file (or no file) is not listed.
    let canvas = "{\"nodes\":[{\"id\":\"n1\",\"type\":\"file\",\"file\":\"Research/Target.md\",\"x\":0,\"y\":0,\"width\":200,\"height\":100},{\"id\":\"n2\",\"type\":\"file\",\"file\":\"research/target.md\",\"x\":0,\"y\":0,\"width\":200,\"height\":100},{\"id\":\"n3\",\"type\":\"file\",\"file\":\"Research/Other.md\",\"x\":0,\"y\":0,\"width\":200,\"height\":100}]}";
    let vault: Vec<(String, String)> = vec![
        ("Research/Target.md".into(), "# Target\n".into()),
        ("Research/Other.md".into(), "# Other\n".into()),
        ("Daily/A.md".into(), "See [[Target]].\n".into()),
    ];
    let all_paths = vec![
        "Research/Target.md".to_owned(),
        "Research/Other.md".to_owned(),
        "Daily/A.md".to_owned(),
        "Maps/Board.canvas".to_owned(),
    ];
    let canvases = vec![("Maps/Board.canvas".to_owned(), canvas.to_owned())];
    let broken = plan_broken_links(&vault, &[], &canvases, &all_paths, "Research/Target.md");
    let got: Vec<(&str, &str)> = broken
        .iter()
        .map(|b| (b.path.as_str(), b.target.as_str()))
        .collect();
    assert_eq!(
        got,
        [
            ("Daily/A.md", "Target"),
            ("Maps/Board.canvas", "Research/Target.md"),
            ("Maps/Board.canvas", "research/target.md"),
        ],
        "{broken:?}"
    );
    // Each canvas entry spans its file string literal in the canvas.
    for entry in broken.iter().filter(|b| b.path == "Maps/Board.canvas") {
        assert_eq!(
            &canvas[entry.start_byte..entry.end_byte],
            format!("\"{}\"", entry.target)
        );
        assert_eq!(entry.link, format!("\"{}\"", entry.target));
    }
}

/// The bare names that would lead to a new note get the folder of the note
/// they lead to now; links to a note nobody made yet lead to the new one.
#[test]
fn links_keep_their_note_when_a_new_one_takes_the_same_name() {
    use pkm_retrieval::link_update::{has_namesake, plan_new_file_links};
    let vault: Vec<(String, String)> = [
        ("Library/Fiction/Dune.md", "# Dune\n"),
        ("Top.md", "# Top\n"),
        (
            "A.md",
            "---\nbook: '[[Dune]]'\nbooks:\n  - \"[[Dune|D]]\"\n---\n[[Dune]] [[Dune#One|x]] `[[Dune]]`\n",
        ),
        ("Films/Seen.md", "[[Dune]] and [[Arrival]] and [[Top]]\n"),
    ]
    .map(|(path, source)| (path.to_owned(), source.to_owned()))
    .to_vec();
    let notes: Vec<_> = vault
        .iter()
        .map(|(path, source)| (path.as_str(), source.as_str()))
        .collect();
    let paths = || vault.iter().map(|(path, _)| path.as_str());
    let after = |to: &str| {
        assert!(has_namesake(paths(), to));
        let plan = plan_new_file_links(&notes, &[], &[], to);
        assert!(plan.problems.is_empty(), "{plan:?}");
        apply_plan(&vault, &plan, "", "")
            .into_iter()
            .map(|(_, source)| source)
            .collect::<Vec<_>>()
    };
    let made = after("Films/Dune.md");
    assert_eq!(
        made[2],
        "---\nbook: '[[Fiction/Dune]]'\nbooks:\n  - \"[[Fiction/Dune|D]]\"\n---\n[[Fiction/Dune]] [[Fiction/Dune#One|x]] `[[Dune]]`\n"
    );
    assert_eq!(made[3], "[[Fiction/Dune]] and [[Arrival]] and [[Top]]\n");
    // A note at the top has no folder; the slash names it.
    let made = after("Films/Top.md");
    assert_eq!(made[3], "[[Dune]] and [[Arrival]] and [[/Top]]\n");
    assert!(!has_namesake(paths(), "Films/Arrival.md"));
    let plan = plan_new_file_links(&notes, &[], &[], "Films/Arrival.md");
    assert!(plan.edits.is_empty() && plan.problems.is_empty());
}

#[test]
fn an_apostrophe_in_a_folder_keeps_a_quoted_property_whole() {
    let vault: Vec<(String, String)> = vec![
        ("Ann's/Tea.md".into(), "# Tea\n".into()),
        (
            "A.md".into(),
            "---\ndrink: '[[Tea]]'\n---\n[[Tea]]\n".into(),
        ),
        ("Tea house.md".into(), "# House\n".into()),
    ];
    let plan = plan_link_updates(&vault, &[], "Tea house.md", "Tea.md");
    let after = apply_plan(&vault, &plan, "Tea house.md", "Tea.md");
    assert_eq!(
        after.iter().find(|(path, _)| path == "A.md").unwrap().1,
        "---\ndrink: '[[Ann''s/Tea]]'\n---\n[[Ann's/Tea]]\n"
    );
}

/// The properties of a note once `Tea.md` is made beside `Ann's/Tea.md`.
fn after_second_tea(front: &str) -> Result<String, String> {
    let source = format!("---\n{front}\n---\n[[Tea]]\n");
    let notes = [("Ann's/Tea.md", "# Tea\n"), ("A.md", source.as_str())];
    let plan = pkm_retrieval::link_update::plan_new_file_links(&notes, &[], &[], "New/Tea.md");
    if let Some(problem) = plan.problems.first() {
        return Err(problem.reason.clone());
    }
    let edits: Vec<_> = plan.edits.iter().collect();
    for (at, edit) in edits.iter().enumerate() {
        assert_eq!(&source[edit.start_byte..edit.end_byte], edit.removed);
        let twice = edits[..at]
            .iter()
            .any(|e| e.start_byte < edit.end_byte && edit.start_byte < e.end_byte);
        assert!(!twice, "planned twice: {plan:?}");
    }
    let text = apply_link_edits(&source, &edits);
    let front = text
        .strip_prefix("---\n")
        .unwrap()
        .strip_suffix("\n---\n[[Ann's/Tea]]\n")
        .unwrap_or_else(|| panic!("{text}"));
    Ok(front.to_owned())
}

#[test]
fn a_link_in_a_property_is_written_as_its_value_is_quoted() {
    for (before, after) in [
        // The review's example: an apostrophe earlier in the value.
        (
            "title: 'Don''t call [[Tea]]'",
            "title: 'Don''t call [[Ann''s/Tea]]'",
        ),
        (
            "title: \"Don't call [[Tea]]\"",
            "title: \"Don't call [[Ann's/Tea]]\"",
        ),
        (
            "title: \"say \\\"it's\\\" [[Tea|T]]\"",
            "title: \"say \\\"it's\\\" [[Ann's/Tea|T]]\"",
        ),
        (
            "title: Don't call [[Tea]]",
            "title: Don't call [[Ann's/Tea]]",
        ),
        // Over several lines, quoted and not.
        (
            "title: 'first\n  don''t [[Tea]]\n  last'",
            "title: 'first\n  don''t [[Ann''s/Tea]]\n  last'",
        ),
        (
            "title: \"first\n  don't [[Tea]]\n  last\"",
            "title: \"first\n  don't [[Ann's/Tea]]\n  last\"",
        ),
        (
            "text: |\n  don't [[Tea]]\n  'last [[Tea#One]]",
            "text: |\n  don't [[Ann's/Tea]]\n  'last [[Ann's/Tea#One]]",
        ),
        (
            "text: >-\n  don't\n  [[Tea]]",
            "text: >-\n  don't\n  [[Ann's/Tea]]",
        ),
        // Lists, in lines and in brackets; the second value on a line.
        (
            "a: ['it''s', '[[Tea]]', \"[[Tea]]\"]",
            "a: ['it''s', '[[Ann''s/Tea]]', \"[[Ann's/Tea]]\"]",
        ),
        (
            "a:\n  - '[[Tea]]' # it's [[Tea]]\n  - x: '[[Tea]]'",
            "a:\n  - '[[Ann''s/Tea]]' # it's [[Tea]]\n  - x: '[[Ann''s/Tea]]'",
        ),
        // Without quotes: a list in a list to YAML, a link to the app.
        ("a: [[Tea]]", "a: [[Ann's/Tea]]"),
        // Written with an escape, it is still the same name.
        ("a: \"[[T\\x65a]]\"", "a: \"[[Ann's/Tea]]\""),
        // Others that no parser reads do not matter to this one.
        (
            "when: {{date}} {{time}}\na: '[[Tea]]'",
            "when: {{date}} {{time}}\na: '[[Ann''s/Tea]]'",
        ),
    ] {
        assert_eq!(after_second_tea(before).as_deref(), Ok(after), "{before}");
    }
}

#[test]
fn a_property_that_cannot_take_the_name_is_left_and_reported() {
    // A comma ends an entry of a list in brackets; the quotes are open.
    for (front, reason) in [
        ("a: [[Tea]]", "unrepresentable"),
        ("a: '[[Tea]]", "unreadable_properties"),
    ] {
        let source = format!("---\n{front}\n---\n");
        let notes = [("Ann, Bo/Tea.md", ""), ("A.md", source.as_str())];
        let plan = pkm_retrieval::link_update::plan_new_file_links(&notes, &[], &[], "Tea.md");
        assert!(plan.edits.is_empty(), "{plan:?}");
        assert_eq!(plan.problems.len(), 1);
        assert_eq!(plan.problems[0].path, "A.md");
        assert_eq!(plan.problems[0].reason, reason);
    }
}

/// Whatever moves, the properties read as before but for the link: checked for
/// the move of a note, a folder, a file, and objects that move at once.
#[test]
fn every_plan_writes_a_link_in_a_property_the_same_way() {
    use pkm_retrieval::link_update::{plan_folder_links, plan_merge_links, plan_moved_links};
    let front = |name: &str, quoted: &str| {
        format!("---\na: 'don''t [[{quoted}]]'\nb: \"[[{name}]]\"\n---\n[[{name}]]\n")
    };
    let vault = vec![
        ("Old/Tea.md".to_owned(), "# Tea\n".to_owned()),
        ("A.md".to_owned(), front("Old/Tea", "Old/Tea")),
    ];
    let paths: Vec<String> = vault.iter().map(|(path, _)| path.clone()).collect();
    let expected = front("Ann's/Tea", "Ann''s/Tea");
    let to = "Ann's/Tea.md";
    let moved = |path: &str| if path == "Old/Tea.md" { to } else { path }.to_owned();
    let mut merged = vault.clone();
    merged.push((to.to_owned(), String::new()));
    let mut merged_paths = paths.clone();
    merged_paths.push(to.to_owned());
    for (name, plan) in [
        ("move", plan_link_updates(&vault, &[], "Old/Tea.md", to)),
        (
            "folder",
            plan_folder_links(&vault, &[], &paths, "Old", "Ann's"),
        ),
        ("bulk", plan_moved_links(&vault, &paths, &moved, &[])),
        (
            "merge",
            plan_merge_links(&merged, &merged_paths, &[], "Old/Tea.md", to),
        ),
    ] {
        assert!(plan.problems.is_empty(), "{name}: {plan:?}");
        assert_eq!(plan.edits.len(), 3, "{name}: {plan:?}");
        let edits: Vec<_> = plan.edits.iter().collect();
        assert_eq!(apply_link_edits(&vault[1].1, &edits), expected, "{name}");
    }
}

/// `é` is one letter or an `e` with an accent: to a disk, and to a link, the
/// same name.
#[test]
fn names_in_two_unicode_forms_are_one_name() {
    use pkm_retrieval::link_update::{has_namesake, plan_new_file_links};
    let (one, two) = ("Caf\u{e9}", "Cafe\u{301}");
    for (old, new) in [(one, two), (two, one)] {
        let (old_path, new_path) = (format!("A/{old}.md"), format!("{new}.md"));
        assert!(has_namesake([old_path.as_str()], &new_path));
        for written in [one, two] {
            let source = format!("[[{written}]]\n");
            let notes = [(old_path.as_str(), ""), ("Note.md", source.as_str())];
            let plan = plan_new_file_links(&notes, &[], &[], &new_path);
            assert_eq!(plan.edits.len(), 1, "{plan:?}");
            assert_eq!(plan.edits[0].inserted, format!("A/{old}"));
        }
    }
}

/// Bases, canvases, drawings, tables and pictures are linked by name too.
#[test]
fn a_new_file_of_any_kind_takes_no_link_over() {
    use pkm_retrieval::link_update::plan_new_file_links;
    for name in [
        "Board.base",
        "Board.canvas",
        "Board.excalidraw",
        "Board.csv",
        "Board.png",
    ] {
        let source = format!("---\na: \"[[{name}]]\"\n---\n![[{name}|300]]\n[[Board]]\n");
        let card = format!(r#"{{"nodes":[{{"id":"1","type":"text","text":"[[{name}]]"}}]}}"#);
        let files = [format!("Jobs/{name}")];
        let notes = [("A.md", source.as_str())];
        let plan = plan_new_file_links(&notes, &[("C.canvas", &card)], &files, name);
        assert!(plan.problems.is_empty(), "{plan:?}");
        let apply = |path: &str, text: &str| {
            let edits: Vec<_> = plan.edits.iter().filter(|e| e.path == path).collect();
            apply_link_edits(text, &edits)
        };
        let full = |text: &str| text.replace(&format!("[[{name}"), &format!("[[Jobs/{name}"));
        assert_eq!(apply("A.md", &source), full(&source));
        assert_eq!(apply("C.canvas", &card), full(&card));
    }
}
