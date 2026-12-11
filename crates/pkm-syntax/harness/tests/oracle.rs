use pkm_syntax::{Dialect, Kind, parse_with};
use pulldown_cmark::{Event, Options, Parser, Tag};

#[derive(Debug, Eq, PartialEq)]
struct Observation {
    kind: Kind,
    block_depth: usize,
    destination: Option<String>,
}

fn block_kind(kind: Kind) -> bool {
    matches!(
        kind,
        Kind::Paragraph
            | Kind::Heading
            | Kind::Quote
            | Kind::List
            | Kind::ListItem
            | Kind::Fence
            | Kind::IndentedCode
            | Kind::HtmlBlock
            | Kind::ThematicBreak
    )
}

fn projection(source: &str) -> Vec<Observation> {
    let tree = parse_with(source, Dialect::CommonMark);
    tree.nodes()
        .filter_map(|id| {
            let kind = tree.kind(id);
            (block_kind(kind) || matches!(kind, Kind::Link | Kind::Image)).then(|| {
                let mut ancestor = tree.parent(id);
                let mut block_depth = 0;
                while let Some(parent) = ancestor {
                    block_depth += usize::from(block_kind(tree.kind(parent)));
                    ancestor = tree.parent(parent);
                }
                Observation {
                    kind,
                    block_depth,
                    destination: matches!(kind, Kind::Link | Kind::Image)
                        .then(|| tree.detail(id).unwrap().to_owned()),
                }
            })
        })
        .collect()
}

fn oracle(source: &str) -> Vec<Observation> {
    let mut observations = Vec::new();
    let mut parents = Vec::new();
    let mut block_depth = 0;
    for event in Parser::new_ext(source, Options::empty()) {
        let (kind, destination) = match event {
            Event::Rule => (Some(Kind::ThematicBreak), None),
            Event::Start(ref tag) => match tag {
                Tag::Paragraph => (Some(Kind::Paragraph), None),
                Tag::Heading { .. } => (Some(Kind::Heading), None),
                Tag::BlockQuote(_) => (Some(Kind::Quote), None),
                Tag::List(_) => (Some(Kind::List), None),
                Tag::Item => (Some(Kind::ListItem), None),
                Tag::CodeBlock(code) if code.is_fenced() => (Some(Kind::Fence), None),
                Tag::CodeBlock(_) => (Some(Kind::IndentedCode), None),
                Tag::HtmlBlock => (Some(Kind::HtmlBlock), None),
                Tag::Link { dest_url, .. } => (Some(Kind::Link), Some(dest_url.to_string())),
                Tag::Image { dest_url, .. } => (Some(Kind::Image), Some(dest_url.to_string())),
                _ => (None, None),
            },
            Event::End(_) => {
                block_depth -= usize::from(parents.pop().expect("paired event"));
                continue;
            }
            _ => continue,
        };
        if let Some(kind) = kind {
            observations.push(Observation {
                kind,
                block_depth,
                destination,
            });
        }
        if matches!(event, Event::Start(_)) {
            let is_block = kind.is_some_and(block_kind);
            parents.push(is_block);
            block_depth += usize::from(is_block);
        }
    }
    observations
}

#[test]
fn generated_plain_commonmark_agrees_with_pulldown() {
    // Keep this subset free of extensions and parser-specific error recovery.
    // Use loose lists so both APIs expose paragraph boundaries under items.
    const PIECES: [&str; 10] = [
        "Before **bold** and [a note](/journal).",
        "# Heading with [reference][route]",
        "Setext heading\n===",
        "> Quoted **prose**.\n>\n> A second paragraph.",
        "- Item with [reference][route].\n\n- Another item.",
        "1. First item.\n\n2. Second with ![image](/drawing.png).",
        "```text\nMarkdown inside code.\n```",
        "    Indented code with [literal](/path).",
        "<div>Literal HTML.</div>",
        "***",
    ];
    let mut count = 0;
    for (number, first) in PIECES.iter().enumerate() {
        for (next, second) in PIECES.iter().enumerate() {
            let third = PIECES[(number * 3 + next * 7) % PIECES.len()];
            let source = format!("{first}\n\n{second}\n\n{third}\n\n[route]: /travel\n");
            for newline in ["\n", "\r\n"] {
                let source = source.replace('\n', newline);
                assert_eq!(projection(&source), oracle(&source), "source: {source:?}");
                count += 1;
            }
        }
    }
    println!("{count} plain CommonMark differential cases");
}
