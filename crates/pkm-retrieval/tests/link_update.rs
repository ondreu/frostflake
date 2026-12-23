//! The pure link-update planner, shared by desktop, web, and MCP hosts:
//! renaming or moving a note keeps every inbound link meaning the same
//! file, in the link's own style, with every byte outside the edited
//! target part unchanged.

use pkm_retrieval::link_update::{
    LinkPlan, plan_attachment_updates, plan_broken_links, plan_link_updates,
};

fn notes(items: &[(&str, &str)]) -> Vec<(String, String)> {
    items
        .iter()
        .map(|(path, source)| ((*path).to_owned(), (*source).to_owned()))
        .collect()
}

/// Applies a plan's edits to the note at `path` (the moved note is keyed by
/// its path after the move), last edit first, as every host does.
fn rewritten(vault: &[(String, String)], plan: &LinkPlan, path: &str, from: &str) -> String {
    let source = &vault.iter().find(|(p, _)| p == from).unwrap().1;
    let mut edits: Vec<_> = plan.edits.iter().filter(|edit| edit.path == path).collect();
    edits.sort_by_key(|edit| std::cmp::Reverse(edit.start_byte));
    let mut text = source.clone();
    for edit in edits {
        assert_eq!(&text[edit.start_byte..edit.end_byte], edit.removed);
        text.replace_range(edit.start_byte..edit.end_byte, &edit.inserted);
    }
    text
}

#[test]
fn rename_keeps_every_link_style() {
    let vault = notes(&[
        ("Research/Spills.md", "# Spills\n"),
        (
            "Daily/2026-12-06.md",
            "See [[Spills]], [[Spills#Steps|the steps]], ![[Spills]], [[Research/Spills.md]], [kit](../Research/Spills.md#Steps), [abs](/Research/Spills.md), `[[Spills]]`, [[Other]].\r\n",
        ),
    ]);
    let plan = plan_link_updates(&vault, &[], "Research/Spills.md", "Research/Spill kit.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    assert_eq!(
        rewritten(&vault, &plan, "Daily/2026-12-06.md", "Daily/2026-12-06.md"),
        "See [[Spill kit]], [[Spill kit#Steps|the steps]], ![[Spill kit]], [[Research/Spill kit.md]], [kit](../Research/Spill%20kit.md#Steps), [abs](/Research/Spill%20kit.md), `[[Spills]]`, [[Other]].\r\n"
    );
}

#[test]
fn markdown_links_keep_percent_encoding_and_crlf_bytes() {
    let vault = notes(&[
        ("Research/Spill kit.md", "# Kit\r\n"),
        (
            "Daily/Today.md",
            "First [kit](../Research/Spill%20kit.md) line.\r\n\
             Second [angle](<../Research/Spill kit.md>) line.\r\n\
             `[[Spill kit]]` in code stays.\r\n",
        ),
    ]);
    let plan = plan_link_updates(&vault, &[], "Research/Spill kit.md", "Archive/New kit.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    assert_eq!(
        rewritten(&vault, &plan, "Daily/Today.md", "Daily/Today.md"),
        "First [kit](../Archive/New%20kit.md) line.\r\n\
         Second [angle](<../Archive/New kit.md>) line.\r\n\
         `[[Spill kit]]` in code stays.\r\n"
    );
}

#[test]
fn moving_a_note_fixes_its_own_relative_links() {
    let vault = notes(&[
        ("Inbox/Plan.md", "Steps in [kit](Kit.md) and [[Kit]].\n"),
        ("Inbox/Kit.md", "# Inbox kit\n"),
        ("Projects/Kit.md", "# Project kit\n"),
        (
            "Projects/Index.md",
            "Read [[Plan]] and [<p>](<../Inbox/Plan.md>).\n",
        ),
    ]);
    let plan = plan_link_updates(&vault, &[], "Inbox/Plan.md", "Projects/Plan.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    assert_eq!(
        rewritten(&vault, &plan, "Projects/Plan.md", "Inbox/Plan.md"),
        "Steps in [kit](../Inbox/Kit.md) and [[Inbox/Kit]].\n"
    );
    assert_eq!(
        rewritten(&vault, &plan, "Projects/Index.md", "Projects/Index.md"),
        "Read [[Plan]] and [<p>](<Plan.md>).\n"
    );
}

#[test]
fn broken_links_are_the_inbound_links_that_resolved_to_the_deleted_note() {
    let vault = notes(&[
        (
            "Target.md",
            "# Target\n\nSelf link [[Target]] dies with the note.\n",
        ),
        (
            "A.md",
            "See [[Target]], [[Target#Head|alias]], [md](Target.md), `[[Target]]`.\n",
        ),
        ("B.md", "Other [[Missing]] and [[A]].\n"),
    ]);
    let broken = plan_broken_links(&vault, &[], &[], &[], "Target.md");
    assert_eq!(broken.len(), 3, "{broken:?}");
    assert!(broken.iter().all(|link| link.path == "A.md"), "{broken:?}");
    assert_eq!(
        broken
            .iter()
            .map(|link| link.target.as_str())
            .collect::<Vec<_>>(),
        ["Target", "Target", "Target.md"]
    );
    // Every reported range is the link as written in that note.
    let source = &vault[1].1;
    for link in &broken {
        assert_eq!(&source[link.start_byte..link.end_byte], link.link);
    }
    // Deleting a note nobody links to breaks nothing.
    assert!(plan_broken_links(&vault, &[], &[], &[], "B.md").is_empty());
}

#[test]
fn a_moved_note_keeps_its_relative_wiki_embeds() {
    // A vault that keeps attachments beside the note (Obsidian `./`): the
    // note embeds a neighbour with a relative wikilink. Moving the note to
    // another folder must rewrite that embed to the new relative path, or
    // the embed silently stops resolving. Markdown-form targets were
    // already repaired; wiki embeds were skipped.
    let source = "# N\n\n![[img.png]] and [doc](doc.pdf) and ![[img.png|200]]\n";
    let exists = |path: &str| matches!(path, "Research/img.png" | "Research/doc.pdf");
    let edits = plan_attachment_updates(source, "Research/N.md", "Projects/N.md", &exists);
    let applied: String = {
        let mut out = source.to_owned();
        for edit in edits.iter().rev() {
            assert_eq!(&out[edit.start_byte..edit.end_byte], edit.removed);
            out.replace_range(edit.start_byte..edit.end_byte, &edit.inserted);
        }
        out
    };
    assert_eq!(
        applied,
        "# N\n\n![[../Research/img.png]] and [doc](../Research/doc.pdf) and ![[../Research/img.png|200]]\n"
    );
    // A bare-name embed that resolves beside the note is repaired the same
    // way; a vault-absolute embed and a note link are left untouched.
    let source = "![[/Attachments/a.png]] [[Other]] ![[pic.png]]\n";
    let exists = |path: &str| path == "Research/pic.png";
    let edits = plan_attachment_updates(source, "Research/N.md", "Deep/N.md", &exists);
    assert_eq!(edits.len(), 1, "{edits:?}");
    assert_eq!(edits[0].inserted, "../Research/pic.png");
}

/// In a table the `|` before an alias or a size is written `\|`. The
/// backslash belongs to the table, not to the name of the file.
#[test]
fn links_with_an_escaped_pipe_in_a_table_follow_a_rename() {
    let vault = notes(&[
        ("Pump.md", "# Pump\n"),
        (
            "Parts.md",
            "| Part | Photo |\n| --- | --- |\n| [[Pump\\|the pump]] | ![[Pump\\|200]] |\n| [[Pump#Use\\|use]] | [[Pump]] |\n",
        ),
    ]);
    let targets: Vec<String> = pkm_retrieval::metadata::links(&vault[1].1)
        .into_iter()
        .map(|link| link.target)
        .collect();
    assert_eq!(targets, ["Pump"; 4]);
    let plan = plan_link_updates(&vault, &[], "Pump.md", "Motor.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    assert_eq!(
        rewritten(&vault, &plan, "Parts.md", "Parts.md"),
        "| Part | Photo |\n| --- | --- |\n| [[Motor\\|the pump]] | ![[Motor\\|200]] |\n| [[Motor#Use\\|use]] | [[Motor]] |\n"
    );
}

#[test]
fn a_markdown_link_title_survives_a_rename() {
    let vault = notes(&[
        (
            "A.md",
            "See [kit](Research/Kit.md \"The kit\") and [old](<Research/Kit.md> 'Old').\n",
        ),
        ("Research/Kit.md", "# Kit\n"),
    ]);
    let plan = plan_link_updates(&vault, &[], "Research/Kit.md", "Archive/Kit.md");
    assert!(plan.problems.is_empty(), "{plan:?}");
    assert_eq!(
        rewritten(&vault, &plan, "A.md", "A.md"),
        "See [kit](Archive/Kit.md \"The kit\") and [old](<Archive/Kit.md> 'Old').\n"
    );
}

#[test]
fn a_file_name_means_the_attachment_before_its_file_note_on_a_rename() {
    let vault = notes(&[
        ("A.md", "See [[photo.png]] and [[photo.png.md]].\n"),
        (
            "Files/photo.png.md",
            "---\ntype: File\nfile: \"[[Attachments/photo.png]]\"\n---\n",
        ),
    ]);
    let files = ["Attachments/photo.png".to_owned()];
    let plan = plan_link_updates(
        &vault,
        &files,
        "Attachments/photo.png",
        "Attachments/photo 1.png",
    );
    assert!(plan.problems.is_empty(), "{plan:?}");
    assert_eq!(
        rewritten(&vault, &plan, "A.md", "A.md"),
        "See [[photo 1.png]] and [[photo.png.md]].\n"
    );
}
