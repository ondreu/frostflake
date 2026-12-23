//! The report is a note inside the destination. It is written from the
//! plan, so every skip and every change in the plan is named in the note.

use std::collections::{HashMap, HashSet};

use crate::{ImportPlan, RunResult, Skip, objects::ObjectsPlan};

/// "1 note", "2 notes".
pub fn counted(count: usize, what: &str) -> String {
    format!("{count} {what}{}", if count == 1 { "" } else { "s" })
}

fn list(items: &[Skip]) -> String {
    if items.is_empty() {
        return "None.\n".to_owned();
    }
    items
        .iter()
        .map(|item| format!("- `{}` — {}\n", item.path, item.reason))
        .collect()
}

/// The outcome of a run: what was written, and the report about it. Every
/// planned file not named in `failures` was written.
pub fn finish(plan: &ImportPlan, failures: Vec<Skip>) -> RunResult {
    let failed: HashSet<&str> = failures.iter().map(|skip| skip.path.as_str()).collect();
    let done: Vec<&crate::PlannedFile> = plan
        .files
        .iter()
        .filter(|file| !failed.contains(file.destination.as_str()))
        .collect();
    let notes = done.iter().filter(|file| file.kind == "note").count();
    let attachments = done.iter().filter(|file| file.kind == "attachment").count();
    let (report_text, changes_text) = match &plan.objects {
        Some(objects) => (
            render_objects(plan, objects, &failures, notes, attachments),
            Some(changes_table(plan, &failures)),
        ),
        None => {
            let mut written: Vec<String> =
                done.iter().map(|file| file.destination.clone()).collect();
            written.push(plan.report_path.clone());
            let skipped = [plan.skipped.as_slice(), &failures].concat();
            (render(plan, &skipped, notes, attachments, &written), None)
        }
    };
    let mut skipped = plan.skipped.clone();
    skipped.extend(failures);
    RunResult {
        destination: plan.destination.clone(),
        notes_written: notes + 1,
        attachments_written: attachments,
        skipped,
        report_path: plan.report_path.clone(),
        report_text,
        changes_text,
    }
}

/// One CSV cell. A text a spreadsheet would run as a formula is quoted off.
fn cell(text: &str) -> String {
    let text = if text.starts_with(['=', '+', '-', '@', '\t', '\r']) {
        format!("'{text}")
    } else {
        text.to_owned()
    };
    if text.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", text.replace('"', "\"\""))
    } else {
        text
    }
}

/// Every file of the import and what happened to it, as a table.
fn changes_table(plan: &ImportPlan, failures: &[Skip]) -> String {
    let failed: HashMap<&str, &str> = failures
        .iter()
        .map(|skip| (skip.path.as_str(), skip.reason.as_str()))
        .collect();
    let mut out = String::from("From,To,Type,Result,Changes\n");
    let mut row = |cells: [&str; 5]| {
        out.push_str(&cells.map(cell).join(","));
        out.push('\n');
    };
    for file in &plan.files {
        let result = match failed.get(file.destination.as_str()) {
            Some(reason) => reason,
            None if file.source.is_empty() => "Added",
            None if file.changed => "Changed",
            None => "Copied",
        };
        row([
            &file.source,
            &file.destination,
            file.object_type.as_deref().unwrap_or_default(),
            result,
            &file.changes.join("; "),
        ]);
    }
    for skip in &plan.skipped {
        row([&skip.path, "", "", "Left out", reason_text(&skip.reason)]);
    }
    out
}

fn reason_text(reason: &str) -> &str {
    match reason {
        "hidden_or_system" => "Hidden or system file",
        "symlink" => "A shortcut to another place",
        "too_deep" => "Too many folders deep",
        "too_large" => "Too large",
        "file_limit" => "Over the number of files one import takes",
        "size_limit" => "Over the size one import takes",
        "unreadable" => "It could not be read",
        "not_a_file" => "Not an ordinary file",
        other => other,
    }
}

fn notice_text(kind: &str) -> &'static str {
    match kind {
        "unreadable_properties" => {
            "The properties of these notes could not be changed safely. The notes are plain notes, exactly as they were."
        }
        "folder_queries" => {
            "These notes have Dataview queries that name a folder. Notes now live in one folder per type, so the queries need the new folder."
        }
        "folder_views" => {
            "These views filter by a folder and need the new folder. They are in Views."
        }
        "property_kept" => {
            "A property was not renamed in these notes, because the new name was already used there."
        }
        "not_text" => "These files are not readable as text. They were kept as attachments.",
        _ => "Some links in these files could not follow what they point at.",
    }
}

/// The report of an object notebook: a note with the outcome, and a table
/// beside it with every file.
fn render_objects(
    plan: &ImportPlan,
    objects: &ObjectsPlan,
    failures: &[Skip],
    notes: usize,
    attachments: usize,
) -> String {
    const SHOWN: usize = 50;
    let listed = |out: &mut String, lines: Vec<String>| {
        let total = lines.len();
        for line in lines.into_iter().take(SHOWN) {
            out.push_str(&format!("- {line}\n"));
        }
        if total > SHOWN {
            out.push_str(&format!("- and {} more, in the table\n", total - SHOWN));
        }
    };
    let mut out = String::from("---\ntype: Note\n---\n# Import report\n\n");
    out.push_str(&format!(
        "Copied from `{}`. The original was only read; nothing in it changed.\n\n",
        plan.source
    ));
    out.push_str(&format!(
        "Imported: {} and {}. {} updated to follow the notes.\n\n",
        counted(notes, "note"),
        counted(attachments, "other file"),
        counted(objects.links_updated, "link")
    ));
    out.push_str(&format!(
        "Every file, where it went and what changed: [[{}]]\n\n",
        objects.changes_path
    ));
    out.push_str("## Types\n\n| Type | Notes | Properties |\n| --- | --- | --- |\n");
    for kind in objects.types.iter().filter(|kind| kind.notes > 0) {
        let properties: Vec<String> = kind
            .properties
            .iter()
            .filter_map(|map| {
                let to = map.to.as_ref()?;
                Some(if *to == map.from {
                    to.clone()
                } else {
                    format!("{to} (was {})", map.from.replace('|', "\\|"))
                })
            })
            .collect();
        out.push_str(&format!(
            "| {} | {} | {} |\n",
            kind.name,
            kind.notes,
            properties.join(", ")
        ));
    }
    out.push_str(&format!("| Plain notes | {} | |\n\n", objects.plain_notes));
    if !failures.is_empty() {
        out.push_str("## Files that could not be written\n\n");
        listed(
            &mut out,
            failures
                .iter()
                .map(|skip| format!("`{}`: {}", skip.path, skip.reason))
                .collect(),
        );
        out.push('\n');
    }
    if !objects.notices.is_empty() {
        out.push_str("## Worth a look\n\n");
        for notice in &objects.notices {
            out.push_str(&format!("{}\n\n", notice_text(&notice.kind)));
            listed(
                &mut out,
                notice
                    .paths
                    .iter()
                    .map(|path| format!("`{path}`"))
                    .collect(),
            );
            out.push('\n');
        }
    }
    out.push_str("## Left out\n\n");
    if plan.skipped.is_empty() {
        out.push_str("Nothing.\n");
    } else {
        listed(
            &mut out,
            plan.skipped
                .iter()
                .map(|skip| format!("`{}`: {}", skip.path, reason_text(&skip.reason)))
                .collect(),
        );
    }
    out.push_str("\n## Links that led nowhere before\n\n");
    if plan.broken_links.is_empty() {
        out.push_str("None.\n");
    } else {
        // Not as links: they would lead nowhere from here as well.
        listed(
            &mut out,
            plan.broken_links
                .iter()
                .map(|link| format!("`{link}`"))
                .collect(),
        );
    }
    out.push_str("\nTo undo the import, delete this notebook.\n");
    out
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
        let planned: HashMap<&str, &crate::PlannedFile> = plan
            .files
            .iter()
            .map(|file| (file.destination.as_str(), file))
            .collect();
        for path in written {
            match planned.get(path.as_str()) {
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
    out.push_str("\n## Links that need a look\n\n");
    if plan.link_problems.is_empty() {
        out.push_str("None.\n");
    } else {
        for line in &plan.link_problems {
            out.push_str(&format!("- `{line}`\n"));
        }
    }
    out.push_str("\n## Named limits\n\n");
    for limit in &plan.limits {
        out.push_str(&format!("- {limit}\n"));
    }
    out.push_str("\nUndo: delete the destination folder or vault; the source was never changed.\n");
    out
}
