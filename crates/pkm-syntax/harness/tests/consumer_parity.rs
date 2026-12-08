//! Compares the phase B consumer queries with the extractors the clients use
//! today (pkm-retrieval's metadata pass and pkm-core's editor blocks) over the
//! harness corpus, and prints every difference category with examples. The
//! test fails only when the tree misses something the old extractor found;
//! the remaining differences are the recorded categories in
//! docs/syntax-tree.md, phase B item 1.

use std::collections::BTreeMap;
use std::path::PathBuf;

use pkm_syntax::{Kind, parse, query};
use pkm_syntax_harness::fixtures::read_cases;

#[derive(Default)]
struct Report {
    cases: usize,
    old_links: usize,
    new_links: usize,
    link_missing: Vec<String>,
    link_old_only: Vec<String>,
    link_target: Vec<String>,
    link_alias: Vec<String>,
    link_kind: Vec<String>,
    link_extra_external: Vec<String>,
    link_extra_non_note: Vec<String>,
    old_tags: usize,
    new_tags: usize,
    tag_missing: Vec<String>,
    tag_frontmatter: usize,
    tag_other: Vec<String>,
    tag_extra: Vec<String>,
    old_tasks: usize,
    new_tasks: usize,
    task_missing: Vec<String>,
    task_state: Vec<String>,
    task_extra: Vec<String>,
    old_headings: usize,
    new_headings: usize,
    heading_old_only: Vec<String>,
    heading_old_bug: Vec<String>,
    heading_new_only: Vec<String>,
    heading_level: Vec<String>,
    heading_text: Vec<String>,
}

fn line_of(source: &str, offset: usize) -> usize {
    source.as_bytes()[..offset].iter().filter(|byte| **byte == b'\n').count()
}

fn normalize_target(raw: &str) -> &str {
    raw.strip_prefix('<')
        .and_then(|target| target.strip_suffix('>'))
        .unwrap_or(raw)
}

fn note_extension(target: &str) -> bool {
    std::path::Path::new(target)
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
}

fn percent_decoded(target: &str) -> String {
    let bytes = target.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%'
            && index + 2 < bytes.len()
            && let Ok(byte) = u8::from_str_radix(&target[index + 1..index + 3], 16)
        {
            out.push(byte);
            index += 3;
            continue;
        }
        out.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn old_state(state: &str) -> &str {
    match state {
        "open" => " ",
        "done" => "x",
        "cancelled" => "-",
        "in_progress" => "/",
        other => other,
    }
}

/// True when an old-extractor offset sits inside a construct the tree keeps
/// out of prose (a comment, math, frontmatter, or code), where the old
/// line-based splitter can invent headings the document does not have.
fn inside_excluded(tree: &pkm_syntax::Tree, offset: usize) -> bool {
    tree.nodes().any(|id| {
        matches!(
            tree.kind(id),
            Kind::Comment
                | Kind::MathBlock
                | Kind::InlineMath
                | Kind::Frontmatter
                | Kind::Fence
                | Kind::IndentedCode
                | Kind::CodeSpan
                | Kind::Unknown
        ) && tree.range(id).contains(&offset)
    })
}

fn compare(report: &mut Report, case: &str, source: &str) {
    report.cases += 1;
    let tree = parse(source);

    // Links.
    let old_links = pkm_retrieval::metadata::links(source);
    let new_links = query::links(source, &tree);
    report.old_links += old_links.len();
    report.new_links += new_links.len();
    let mut old_by_start: BTreeMap<usize, &pkm_retrieval::metadata::Link> =
        old_links.iter().map(|link| (link.start_byte, link)).collect();
    for link in &new_links {
        let raw = &source[link.range.clone()];
        let image = raw.starts_with("![") && !raw.starts_with("![[");
        let start = link.range.start + usize::from(image);
        if let Some(old) = old_by_start.remove(&start) {
            let target = normalize_target(&link.target);
            if percent_decoded(target) != old.target && old.target != target {
                report
                    .link_target
                    .push(format!("[{case}] {} vs {}: {raw:?}", old.target, link.target));
            }
            if old.alias != link.alias {
                report
                    .link_alias
                    .push(format!("[{case}] {:?} vs {:?}: {raw:?}", old.alias, link.alias));
            }
            if old.kind != pkm_retrieval::metadata::LinkKind::Markdown
                && !matches!(
                    link.kind,
                    query::LinkKind::Wiki | query::LinkKind::Embed
                )
            {
                report.link_kind.push(format!("[{case}] {raw}"));
            }
        } else if matches!(link.kind, query::LinkKind::Image) || raw.starts_with("![") {
            // Old extractor sees an image as a Markdown link starting at `[`.
            // It is still a link to the same target, so not a miss.
        } else if link.target.contains("://")
            || link.target.starts_with("mailto:")
            || link.target.starts_with('#')
        {
            report.link_extra_external.push(format!("[{case}] {raw}"));
        } else if !note_extension(normalize_target(&link.target)) {
            report.link_extra_non_note.push(format!("[{case}] {raw}"));
        } else {
            report.link_missing.push(format!("[{case}] new {raw}"));
        }
    }
    for (start, old) in old_by_start {
        report.link_old_only.push(format!("[{case}] old {} at {start}", old.target));
    }

    // Tags.
    let old_tags = pkm_retrieval::metadata::tags(source);
    let new_tags: Vec<_> = query::tags(source, &tree)
        .into_iter()
        .map(|tag| tag.name.to_lowercase())
        .collect();
    report.old_tags += old_tags.len();
    report.new_tags += new_tags.len();
    let frontmatter_raw = pkm_retrieval::metadata::frontmatter(source)
        .map(|block| block.raw.to_lowercase());
    for tag in &old_tags {
        if !new_tags.contains(tag) {
            let in_frontmatter = frontmatter_raw
                .as_deref()
                .is_some_and(|raw| raw.contains(tag));
            if in_frontmatter {
                report.tag_frontmatter += 1;
            } else {
                report.tag_other.push(format!("[{case}] {tag}"));
            }
            report.tag_missing.push(format!("[{case}] {tag}"));
        }
    }
    for tag in &new_tags {
        if !old_tags.contains(tag) {
            report.tag_extra.push(format!("[{case}] {tag}"));
        }
    }

    // Tasks.
    let old_tasks = pkm_retrieval::metadata::tasks(source);
    let new_tasks = query::tasks(source, &tree);
    report.old_tasks += old_tasks.len();
    report.new_tasks += new_tasks.len();
    let mut new_by_line: BTreeMap<usize, Vec<&query::TaskQuery>> = BTreeMap::new();
    for task in &new_tasks {
        new_by_line
            .entry(line_of(source, task.range.start))
            .or_default()
            .push(task);
    }
    for task in &old_tasks {
        let line = task.line - 1;
        let Some(found) = new_by_line.get_mut(&line).and_then(|list| list.pop()) else {
            report.task_missing.push(format!("[{case}] line {} {:?}", task.line, task.text));
            continue;
        };
        if old_state(&task.state) != found.state.to_ascii_lowercase().to_string() {
            report
                .task_state
                .push(format!("[{case}] {} vs {} at line {}", task.state, found.state, task.line));
        }
    }
    for (line, tasks) in new_by_line {
        for task in tasks {
            report.task_extra.push(format!("[{case}] line {} {:?}", line + 1, task.state));
        }
    }

    // Headings.
    let old_headings: Vec<_> = pkm_core::blocks::blocks(source)
        .into_iter()
        .filter(|block| block.kind == pkm_core::blocks::BlockKind::Heading)
        .collect();
    let new_headings = query::headings(source, &tree);
    report.old_headings += old_headings.len();
    report.new_headings += new_headings.len();
    let mut new_by_start: BTreeMap<usize, &query::HeadingQuery> =
        new_headings.iter().map(|heading| (heading.range.start, heading)).collect();
    for old in &old_headings {
        let Some(found) = new_by_start.remove(&old.start) else {
            let line = format!("[{case}] old heading at {} {:?}", old.start, &source[old.start..old.content_end]);
            if inside_excluded(&tree, old.start) {
                report.heading_old_bug.push(line);
            } else {
                report.heading_old_only.push(line);
            }
            continue;
        };
        if old.level != found.level {
            report
                .heading_level
                .push(format!("[{case}] {} vs {} at {}", old.level, found.level, old.start));
        }
        let old_text = source[old.content_start..old.content_end].trim_end();
        if old_text != found.text {
            report
                .heading_text
                .push(format!("[{case}] {old_text:?} vs {:?}", found.text));
        }
    }
    for (start, heading) in new_by_start {
        report
            .heading_new_only
            .push(format!("[{case}] new heading at {start} {:?}", heading.text));
    }
}

#[test]
fn queries_cover_everything_the_old_extractors_find() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let mut cases = read_cases(&root.join("fixtures")).expect("fixtures");
    let fixture_count = cases.len();
    let agreement = read_cases(&root.join("agreement")).expect("agreement");
    cases.extend(agreement);

    let mut report = Report::default();
    for case in &cases {
        compare(&mut report, &case.id, &case.source);
    }

    println!(
        "cases {} (fixtures {fixture_count}, agreement {})",
        report.cases,
        report.cases - fixture_count
    );
    println!(
        "links old {} new {} | old-only {} new-only {} target {} alias {} kind {} extra external {} non-note {}",
        report.old_links,
        report.new_links,
        report.link_old_only.len(),
        report.link_missing.len(),
        report.link_target.len(),
        report.link_alias.len(),
        report.link_kind.len(),
        report.link_extra_external.len(),
        report.link_extra_non_note.len()
    );
    println!(
        "tags old {} new {} | missing {} (frontmatter {}, other {}) extra {}",
        report.old_tags,
        report.new_tags,
        report.tag_missing.len(),
        report.tag_frontmatter,
        report.tag_other.len(),
        report.tag_extra.len()
    );
    println!(
        "tasks old {} new {} | missing {} state {} extra {}",
        report.old_tasks,
        report.new_tasks,
        report.task_missing.len(),
        report.task_state.len(),
        report.task_extra.len()
    );
    println!(
        "headings old {} new {} | old-only {} old-bug {} new-only {} level {} text {}",
        report.old_headings,
        report.new_headings,
        report.heading_old_only.len(),
        report.heading_old_bug.len(),
        report.heading_new_only.len(),
        report.heading_level.len(),
        report.heading_text.len()
    );
    for (label, examples) in [
        ("link old only", &report.link_old_only),
        ("link new only", &report.link_missing),
        ("link target", &report.link_target),
        ("link alias", &report.link_alias),
        ("link kind", &report.link_kind),
        ("link extra external", &report.link_extra_external),
        ("link extra non-note", &report.link_extra_non_note),
        ("tag missing", &report.tag_missing),
        ("tag other", &report.tag_other),
        ("tag extra", &report.tag_extra),
        ("task missing", &report.task_missing),
        ("task state", &report.task_state),
        ("task extra", &report.task_extra),
        ("heading old only", &report.heading_old_only),
        ("heading old bug", &report.heading_old_bug),
        ("heading new only", &report.heading_new_only),
        ("heading level", &report.heading_level),
        ("heading text", &report.heading_text),
    ] {
        for example in examples.iter().take(4) {
            println!("  {label}: {example}");
        }
    }

    assert!(
        report.link_old_only.is_empty(),
        "the tree missed {} links the old extractor found",
        report.link_old_only.len()
    );
    assert!(
        report.task_missing.is_empty(),
        "the tree missed {} task markers the old extractor found",
        report.task_missing.len()
    );
    assert!(
        report.heading_old_only.is_empty(),
        "the tree missed {} headings the old extractor found",
        report.heading_old_only.len()
    );
}
