//! The report is a note inside the destination. It is written from the
//! plan, so every skip and every change in the plan is named in the note.

use crate::{ImportPlan, Skip};

fn list(items: &[Skip]) -> String {
    if items.is_empty() {
        return "None.\n".to_owned();
    }
    items
        .iter()
        .map(|item| format!("- `{}` — {}\n", item.path, item.reason))
        .collect()
}

/// Render the honest report. No timestamps: the same source and destination
/// always produce the same report bytes.
pub fn render(
    plan: &ImportPlan,
    skipped: &[Skip],
    notes: usize,
    attachments: usize,
    written: &[String],
) -> String {
    let mut out = String::new();
    out.push_str("# Import report\n\n");
    out.push_str(&format!("Source: `{}\n`\n", plan.source));
    out.push_str(&format!("Destination: `{}\n`\n", plan.destination));
    out.push_str(&format!(
        "Source detected: `{}`\n\n",
        serde_json::to_string(&plan.kind).unwrap_or_default()
    ));
    out.push_str("## Counts\n\n");
    out.push_str("| Item | Planned | Written |\n| --- | --- | --- |\n");
    out.push_str(&format!("| Notes | {} | {} |\n", plan.counts.notes, notes));
    out.push_str(&format!(
        "| Attachments | {} | {} |\n",
        plan.counts.attachments, attachments
    ));
    out.push_str(&format!("| Folders | {} | — |\n", plan.counts.folders));
    out.push_str(&format!(
        "| Notes with frontmatter | {} | — |\n",
        plan.counts.frontmatter
    ));
    out.push_str(&format!(
        "| Links that resolve | {} | — |\n",
        plan.counts.links_resolved
    ));
    out.push_str(&format!(
        "| Links that break | {} | — |\n",
        plan.counts.links_broken
    ));
    out.push_str(&format!(
        "| Files skipped | {} | {} |\n\n",
        plan.counts.skipped,
        skipped.len()
    ));
    out.push_str("## Files written\n\n");
    if written.is_empty() {
        out.push_str("None.\n");
    } else {
        for path in written {
            let planned = plan.files.iter().find(|file| &file.destination == path);
            match planned {
                Some(file) if file.changed => out.push_str(&format!(
                    "- `{}` (from `{}`): {}\n",
                    path,
                    file.source,
                    file.changes.join("; ")
                )),
                Some(file) => out.push_str(&format!(
                    "- `{}` (from `{}`): byte-exact\n",
                    path, file.source
                )),
                None => out.push_str(&format!("- `{path}`\n")),
            }
        }
    }
    out.push_str("\n## Files skipped, and why\n\n");
    out.push_str(&list(skipped));
    out.push_str("\n## Changes made to files\n\n");
    let changed: Vec<_> = plan.files.iter().filter(|file| file.changed).collect();
    if changed.is_empty() {
        out.push_str("None — every file was copied byte for byte.\n");
    } else {
        for file in changed {
            out.push_str(&format!(
                "- `{}` (from `{}`): {}\n",
                file.destination,
                file.source,
                file.changes.join("; ")
            ));
        }
    }
    out.push_str("\n## Links that will not resolve\n\n");
    if plan.broken_links.is_empty() {
        out.push_str("None.\n");
    } else {
        for link in &plan.broken_links {
            out.push_str(&format!("- `[[{link}]]`\n"));
        }
    }
    out.push_str("\n## Named limits\n\n");
    for limit in &plan.limits {
        out.push_str(&format!("- {limit}\n"));
    }
    out.push_str("\nUndo: delete the destination folder or vault; the source was never changed.\n");
    out
}
