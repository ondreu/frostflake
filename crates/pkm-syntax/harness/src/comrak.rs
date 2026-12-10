use crate::{Candidate, Dialect, Node, Snapshot, check_ranges, fuzz_input};
use pkm_syntax::comrak::html::{ChildRendering, Context, format_node_default};
use pkm_syntax::comrak::nodes::NodeValue;
use pkm_syntax::{Kind, Tree, comrak, parse_with, parse_with_ast, parse_with_limits};
use std::{
    collections::HashMap,
    fmt::{self, Write},
};

pub struct ComrakCandidate;

pub struct Parsed {
    projection: Tree,
    spec_html: Option<String>,
}

fn syntax_dialect(dialect: Dialect) -> pkm_syntax::Dialect {
    match dialect {
        Dialect::Note => pkm_syntax::Dialect::Note,
        Dialect::CommonMark => pkm_syntax::Dialect::CommonMark,
        Dialect::Gfm => pkm_syntax::Dialect::Gfm,
    }
}

fn snapshot(tree: &Tree) -> Snapshot {
    let mut indices = HashMap::new();
    let mut nodes = Vec::new();
    for id in tree.nodes() {
        let parent = tree.parent(id).map(|parent| indices[&parent.0]);
        let node = Node {
            kind: format!("{:?}", tree.kind(id)),
            range: tree.range(id),
            parent,
            detail: tree.detail(id).map(str::to_owned),
        };
        indices.insert(id.0, nodes.len());
        nodes.push(node);
    }
    Snapshot {
        leaves: tree.tokens().map(|id| tree.range(id)).collect(),
        nodes,
    }
}

impl Candidate for ComrakCandidate {
    type Tree = Parsed;

    fn parse(&self, source: &str, dialect: Dialect) -> Parsed {
        Parsed {
            projection: parse_with(source, syntax_dialect(dialect)),
            spec_html: None,
        }
    }

    fn parse_for_html(&self, source: &str, dialect: Dialect) -> Parsed {
        // Format the same upstream AST that feeds the projection. The runner
        // separately checks the projected byte ranges, including every token.
        let (projection, html) =
            parse_with_ast(source, syntax_dialect(dialect), |root, options| {
                let mut html = String::new();
                if dialect == Dialect::Gfm {
                    for node in root.descendants() {
                        match &mut node.data_mut().value {
                            NodeValue::HtmlInline(literal) => *literal = filter_raw_html(literal),
                            NodeValue::HtmlBlock(block) => {
                                block.literal = filter_raw_html(&block.literal);
                            }
                            _ => {}
                        }
                    }
                    comrak::html::format_document_with_formatter(
                        root,
                        options,
                        &mut html,
                        &comrak::options::Plugins::default(),
                        format_gfm_node,
                        (),
                    )
                    .expect("formatting into String");
                } else {
                    comrak::format_html(root, options, &mut html).expect("formatting into String");
                }
                html
            });
        Parsed {
            projection,
            spec_html: Some(html),
        }
    }

    fn snapshot(&self, tree: &Parsed) -> Snapshot {
        snapshot(&tree.projection)
    }

    fn render_html(&self, _: &str, tree: &Parsed, _: Dialect) -> String {
        tree.spec_html.clone().expect("use parse_for_html")
    }
}

// Serialize generated task checkboxes exactly as the pinned GFM HTML.
// The task marker and checked state still come from the upstream AST.
fn format_gfm_node(
    context: &mut Context<()>,
    node: comrak::nodes::Node<'_>,
    entering: bool,
) -> Result<ChildRendering, fmt::Error> {
    let data = node.data();
    let NodeValue::TaskItem(task) = &data.value else {
        return format_node_default(context, node, entering);
    };
    let in_list = node
        .parent()
        .is_some_and(|parent| matches!(parent.data().value, NodeValue::List(_)));
    if entering {
        if in_list {
            context.cr()?;
            context.write_str("<li>")?;
        }
        context.write_str("<input ")?;
        if task.symbol.is_some() {
            context.write_str("checked=\"\" ")?;
        }
        context.write_str("disabled=\"\" type=\"checkbox\"> ")?;
    } else if in_list {
        context.write_str("</li>")?;
        context.lf()?;
    }
    Ok(ChildRendering::HTML)
}

// Comrak 1.3.0 has no tagfilter renderer option. Apply the pinned GFM rule
// to raw HTML literals only. Projection has already consumed the AST.
fn filter_raw_html(literal: &str) -> String {
    const TAGS: [&str; 9] = [
        "title",
        "textarea",
        "style",
        "xmp",
        "iframe",
        "noembed",
        "noframes",
        "script",
        "plaintext",
    ];
    let mut result = String::with_capacity(literal.len());
    let mut cursor = 0;
    for (offset, _) in literal.match_indices('<') {
        let tail = &literal.as_bytes()[offset + 1..];
        let tag = tail.strip_prefix(b"/").unwrap_or(tail);
        if TAGS.iter().any(|name| {
            let (prefix, rest) = tag.split_at_checked(name.len()).unwrap_or_default();
            prefix.eq_ignore_ascii_case(name.as_bytes())
                && (rest
                    .first()
                    .is_some_and(|byte| byte.is_ascii_whitespace() || *byte == b'>')
                    || rest.starts_with(b"/>"))
        }) {
            result.push_str(&literal[cursor..offset]);
            result.push_str("&lt;");
            cursor = offset + 1;
        }
    }
    result.push_str(&literal[cursor..]);
    result
}

/// Use small, varied limits so fuzz mutations exercise both cap paths without
/// needing to generate a document with hundreds of levels or a million nodes.
pub fn fuzz_projection(bytes: &[u8]) {
    fuzz_input(&ComrakCandidate, bytes);
    let Ok(source) = std::str::from_utf8(bytes) else {
        return;
    };
    let Some((&first, rest)) = bytes.split_first() else {
        return;
    };
    let max_depth = usize::from(first % 8) + 1;
    let max_nodes = usize::from(rest.last().copied().unwrap_or(first) % 32) + 2;
    let tree = parse_with_limits(source, pkm_syntax::Dialect::Note, max_depth, max_nodes);
    assert_limits(source, &tree, max_depth, max_nodes);
    // The range export must either fit its budget or refuse; a truncated
    // JSON document is never a result.
    match tree.to_json(0..source.len(), 4096) {
        Ok(json) => {
            assert!(json.len() <= 4096, "JSON export exceeded its byte budget");
            assert!(
                json.starts_with(r#"{"version":1,"nodes":["#),
                "unexpected JSON prefix"
            );
            assert!(json.ends_with("]}"), "truncated JSON export");
        }
        Err(_) => {}
    }
}

pub fn assert_limits(source: &str, tree: &Tree, max_depth: usize, max_nodes: usize) {
    check_ranges(source, &snapshot(tree)).expect("limited tree must tile the source");
    let mut count = 0;
    let mut pending = vec![(tree.root(), 0)];
    while let Some((id, depth)) = pending.pop() {
        let range = tree.range(id);
        let children: Vec<_> = tree.children(id).collect();
        assert!(depth <= max_depth + 1, "depth cap exceeded at {range:?}");
        if depth > max_depth {
            assert!(
                children.is_empty(),
                "depth fallback at {range:?} has children"
            );
            assert!(
                matches!(tree.kind(id), Kind::Unknown | Kind::Text),
                "depth {depth} (cap {max_depth}) has {:?} at {range:?}",
                tree.kind(id)
            );
        }
        let mut cursor = range.start;
        for &child in &children {
            let span = tree.range(child);
            assert_eq!(tree.parent(child), Some(id));
            assert_eq!(span.start, cursor, "child ranges must tile their parent");
            assert!(span.end <= range.end);
            cursor = span.end;
        }
        if !children.is_empty() {
            assert_eq!(cursor, range.end, "children must cover their parent");
        }
        pending.extend(children.into_iter().rev().map(|child| (child, depth + 1)));
        count += 1;
    }
    assert!(
        count <= max_nodes,
        "node cap exceeded ({count} > {max_nodes})"
    );
}
