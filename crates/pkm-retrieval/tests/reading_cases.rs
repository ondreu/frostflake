//! What a note says, in one list of cases that every reader must agree with:
//! here the core's syntax tree, its edit units, its metadata and what search,
//! the graph and moving links take from them. The app's readers run over the
//! same file (`apps/web/tests/real-core/reading-cases.test.ts`).

use pkm_core::blocks::{self, BlockKind};
use pkm_retrieval::metadata;
use pkm_syntax::Parsed;
use pkm_syntax::query::{LinkKind, line_words, words};
use serde_json::{Value, json};

fn cases() -> Vec<Value> {
    serde_json::from_str(include_str!("fixtures/reading-cases.json")).unwrap()
}

/// Runs `read` over every case and compares it with what the case says of `part`.
fn agree(part: &str, none: Value, read: impl Fn(&str) -> Value) {
    let mut wrong = Vec::new();
    for case in cases() {
        let source = case["source"].as_str().unwrap();
        let wanted = case["expect"].get(part).unwrap_or(&none);
        let found = read(source);
        if &found != wanted {
            wrong.push(format!(
                "{}: {part}\n  wanted {wanted}\n  found  {found}",
                case["name"]
            ));
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn the_tree_finds_the_links() {
    agree("links", json!([]), |source| {
        let found = Parsed::new(source).links().into_iter().map(|link| {
            let kind = match link.kind {
                LinkKind::Wiki => "wiki",
                LinkKind::Embed => "embed",
                LinkKind::Markdown => "link",
                LinkKind::Image => "image",
            };
            let mut one = json!({ "kind": kind, "target": link.target });
            if let Some(alias) = link.alias {
                one["alias"] = alias.into();
            }
            if let Some(subpath) = link.subpath {
                one["subpath"] = subpath.into();
            }
            one
        });
        found.collect()
    });
}

#[test]
fn the_tree_finds_the_tags() {
    agree("tags", json!([]), |source| {
        let found = Parsed::new(source).tags().into_iter();
        found.map(|tag| Value::from(tag.name)).collect()
    });
}

#[test]
fn the_tree_and_the_units_find_the_same_headings() {
    agree("headings", json!([]), |source| {
        let found = Parsed::new(source).headings().into_iter();
        found
            .filter(|heading| !heading.quoted)
            .map(|heading| json!({ "level": heading.level, "text": line_words(&heading.text) }))
            .collect()
    });
    agree("headings", json!([]), |source| {
        let tree = pkm_syntax::parse(source);
        let units = blocks::blocks(source).into_iter().filter_map(|unit| {
            let level = match unit.kind {
                BlockKind::Heading => unit.level,
                _ => blocks::list_heading(source, &unit)?,
            };
            let text = words(source, &tree, unit.content_start..unit.content_end);
            Some(json!({ "level": level, "text": text }))
        });
        units.collect()
    });
}

#[test]
fn the_tree_and_the_units_find_the_same_code() {
    let fence = |raw: &str| {
        let raw = raw.replace("\r\n", "\n");
        let raw = raw.trim_end();
        let (first, rest) = raw.split_once('\n').unwrap_or((raw, ""));
        let mark = &first[..first.len() - first.trim_start_matches(['`', '~']).len()];
        let code = match rest.rsplit_once('\n') {
            Some((code, last)) if last.trim().starts_with(mark) => code,
            _ => rest,
        };
        json!({ "info": first[mark.len()..].trim(), "code": code })
    };
    agree("fences", json!([]), |source| {
        let units = blocks::blocks(source).into_iter();
        units
            .filter(|unit| unit.kind == BlockKind::Fence)
            .map(|unit| fence(&source[unit.start..unit.end]))
            .collect()
    });
    agree("fences", json!([]), |source| {
        let tree = pkm_syntax::parse(source);
        let is_fence = |id: &pkm_syntax::NodeId| match tree.kind(*id) {
            pkm_syntax::Kind::Fence => true,
            // One that is never closed.
            pkm_syntax::Kind::Unknown => source[tree.range(*id)].starts_with(['`', '~']),
            _ => false,
        };
        // Code in a quote is the quote's in the units.
        tree.children(tree.root())
            .filter(is_fence)
            .map(|id| fence(&source[tree.range(id)]))
            .collect()
    });
}

#[test]
fn csv_tables_are_those_the_units_have() {
    for case in cases() {
        let source = case["source"].as_str().unwrap();
        let wanted: Vec<usize> = blocks::blocks(source)
            .into_iter()
            .filter(|unit| unit.kind == BlockKind::Fence)
            .filter(|unit| {
                let info = source[unit.start..].lines().next().unwrap_or_default();
                matches!(info.trim_start_matches(['`', '~', ' ']), "csv" | "tsv")
            })
            .map(|unit| unit.start)
            .collect();
        let found: Vec<usize> = pkm_core::csv_block::blocks(source)
            .into_iter()
            .map(|block| block.range.start)
            .collect();
        assert_eq!(found, wanted, "{}", case["name"]);
    }
}

#[test]
fn the_cells_of_tables_are_read() {
    agree("tables", json!([]), |source| {
        let tree = pkm_syntax::parse(source);
        let reader = pkm_syntax::unit::UnitReader::new(source, &tree);
        let tables = blocks::blocks(source).into_iter();
        tables
            .filter(|unit| unit.kind == BlockKind::Table)
            .map(|unit| {
                let rows = reader.data(unit.content_start..unit.content_end).cells;
                let cell =
                    |cell: pkm_syntax::unit::Cell| words(source, &tree, cell.start..cell.end);
                let rows = rows.into_iter();
                rows.map(|row| row.into_iter().map(cell).collect::<Vec<_>>())
                    .collect::<Vec<_>>()
            })
            .map(Value::from_iter)
            .collect()
    });
}

/// A link that moves changes only the name of the file in it.
#[test]
fn the_target_of_every_link_is_found_where_it_is_written() {
    for case in cases() {
        let source = case["source"].as_str().unwrap();
        for link in Parsed::new(source).links() {
            let raw = &source[link.range.clone()];
            let (range, _) = pkm_syntax::query::target_range(raw).unwrap();
            assert_eq!(&raw[range], link.target, "{}: {raw}", case["name"]);
        }
    }
}

#[test]
fn the_properties_are_read() {
    agree("properties", Value::Null, |source| {
        metadata::frontmatter(source)
            .and_then(|front| front.value)
            .unwrap_or(Value::Null)
    });
}

#[test]
fn the_tasks_are_read() {
    agree("tasks", json!([]), |source| {
        let found = Parsed::new(source).tasks().into_iter();
        let tasks = metadata::tasks(source);
        found
            .zip(tasks)
            .map(|(mark, task)| json!({ "mark": mark.state.to_string(), "text": line_words(&task.text) }))
            .collect()
    });
}
