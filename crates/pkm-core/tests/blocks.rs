//! The editor's units: they tile the note exactly, on a golden corpus of
//! the constructs Iris listed and on random notes.

use pkm_core::blocks::{Block, BlockKind as K, blocks, toggle_task};

fn tiles(source: &str, units: &[Block]) {
    let mut at = 0;
    for unit in units {
        assert_eq!(
            unit.start, at,
            "gap or overlap before {unit:?} in {source:?}"
        );
        assert!(unit.end > unit.start, "empty unit {unit:?} in {source:?}");
        assert!(
            unit.start <= unit.content_start
                && unit.content_start <= unit.content_end
                && unit.content_end <= unit.end,
            "content outside the unit {unit:?} in {source:?}"
        );
        for offset in [unit.start, unit.end, unit.content_start, unit.content_end] {
            assert!(
                source.is_char_boundary(offset),
                "{offset} splits a character in {source:?}"
            );
        }
        at = unit.end;
    }
    assert_eq!(at, source.len(), "units end early in {source:?}");
}

/// Each unit's kind and bytes.
fn split(source: &str) -> Vec<(K, &str)> {
    let units = blocks(source);
    tiles(source, &units);
    units
        .iter()
        .map(|unit| (unit.kind, &source[unit.start..unit.end]))
        .collect()
}

fn content<'a>(source: &'a str, unit: &Block) -> &'a str {
    &source[unit.content_start..unit.content_end]
}

#[test]
fn a_note_splits_into_units_that_keep_every_byte() {
    let source = "\u{feff}---\r\ntitle: Plan\r\ntags: [a]\r\n---\r\n# Plan  \r\n\r\nFirst line\r\nsecond line  \r\n\r\n- [ ] Call the pump crew\r\n  continued\r\n- [x] Order filters\r\n    - nested item\r\n1. one\r\n2) two\r\n\r\n> quoted\r\n> more\r\n\r\n| a | b |\r\n|---|:-:|\r\n| 1 | 2 |\r\n\r\n```rust\r\nfn main() {}\r\n```\r\n\r\n<!-- a\r\ncomment -->\r\n<div>\r\nhtml\r\n</div>\r\n\r\n[ref]: https://example.com\r\n***\r\nSetext\r\n===\r\n\tTabbed code\r\nend without newline";
    let units = split(source);
    let kinds: Vec<K> = units.iter().map(|(kind, _)| *kind).collect();
    assert_eq!(
        kinds,
        [
            K::Bom,
            K::Frontmatter,
            K::Heading,
            K::Blank,
            K::Paragraph,
            K::Blank,
            K::ListItem,
            K::ListItem,
            K::ListItem,
            K::ListItem,
            K::ListItem,
            K::Blank,
            K::Quote,
            K::Blank,
            K::Table,
            K::Blank,
            K::Fence,
            K::Blank,
            K::Html,
            K::Html,
            K::Blank,
            K::Reference,
            K::Rule,
            K::Heading,
            K::IndentedCode,
            K::Paragraph,
        ]
    );
    assert_eq!(units[1].1, "---\r\ntitle: Plan\r\ntags: [a]\r\n---\r\n");
    assert_eq!(units[2].1, "# Plan  \r\n");
    assert_eq!(units[6].1, "- [ ] Call the pump crew\r\n  continued\r\n");
    assert_eq!(units[8].1, "    - nested item\r\n");
    // A tab is four columns: indented code after a heading.
    assert_eq!(units[24].1, "\tTabbed code\r\n");
    assert_eq!(units[25].1, "end without newline");

    let all = blocks(source);
    // Content: the heading's text keeps its trailing spaces; the task's
    // text starts after the checkbox; the frontmatter's is the YAML.
    assert_eq!(content(source, &all[2]), "Plan  ");
    assert_eq!(all[2].level, 1);
    assert_eq!(
        content(source, &all[6]),
        "Call the pump crew\r\n  continued"
    );
    assert_eq!(content(source, &all[1]), "title: Plan\r\ntags: [a]\r\n");
    assert_eq!(all[8].level, 4);
    assert!(all[9].ordered && all[10].ordered && !all[6].ordered);
    assert_eq!(all[23].level, 1);
    assert_eq!(content(source, &all[23]), "Setext");
}

#[test]
fn a_task_toggles_with_one_byte() {
    for (source, checked) in [
        ("- [ ] open\n", false),
        ("- [x] done\n", true),
        ("  * [X] done\n", true),
        ("1. [ ]\n", false),
    ] {
        let units = blocks(source);
        let task = units[0]
            .task
            .unwrap_or_else(|| panic!("no task in {source:?}"));
        assert_eq!(task.checked, checked, "{source:?}");
        assert_eq!(
            &source[task.offset - 1..task.offset + 2],
            &source[source.find('[').unwrap()..source.find(']').unwrap() + 1]
        );
        let (at, byte) = toggle_task(task);
        let mut toggled = source.to_owned();
        toggled.replace_range(at..at + 1, byte);
        let again = blocks(&toggled)[0].task.unwrap();
        assert_eq!(again.checked, !checked, "{toggled:?}");
        // Only that byte changed.
        assert_eq!(toggled.len(), source.len());
        let changed: Vec<usize> = (0..source.len())
            .filter(|&i| source.as_bytes()[i] != toggled.as_bytes()[i])
            .collect();
        assert_eq!(changed, [at]);
    }
    // Not tasks: no space after the box, or another character inside.
    for source in [
        "- [ ]x\n",
        "- [1] a citation\n",
        "- [^] a footnote's start\n",
        "- [é] two bytes\n",
        "- [link](x)\n",
        "[ ] not a list\n",
    ] {
        assert!(
            blocks(source).iter().all(|unit| unit.task.is_none()),
            "{source:?}"
        );
    }
}

#[test]
fn any_status_mark_is_a_checkbox_and_only_x_is_checked() {
    for (source, mark) in [
        ("- [/] in progress\n", '/'),
        ("  * [-] cancelled\r\n", '-'),
        ("1. [?] a question\n", '?'),
        ("- [h]\n", 'h'),
    ] {
        let unit = blocks(source)[0].clone();
        let task = unit
            .task
            .unwrap_or_else(|| panic!("no checkbox in {source:?}"));
        assert_eq!((task.mark, task.checked), (mark, false), "{source:?}");
        assert!(
            !content(source, &unit).contains('['),
            "{source:?}: the box is not its text"
        );
        let (at, byte) = toggle_task(task);
        let mut toggled = source.to_owned();
        toggled.replace_range(at..at + 1, byte);
        assert!(blocks(&toggled)[0].task.unwrap().checked, "{toggled:?}");
    }
}

#[test]
fn lists_keep_loose_items_lazy_lines_and_item_paragraphs_apart() {
    let source =
        "- one\nlazy line\n\n- two\n\n  second paragraph of two\n\n      code in two\n- three\n";
    let units = split(source);
    assert_eq!(
        units,
        [
            (K::ListItem, "- one\nlazy line\n"),
            (K::Blank, "\n"),
            (K::ListItem, "- two\n"),
            (K::Blank, "\n"),
            (K::ListParagraph, "  second paragraph of two\n"),
            (K::Blank, "\n"),
            (K::ListParagraph, "      code in two\n"),
            (K::ListItem, "- three\n"),
        ]
    );
}

#[test]
fn edge_cases_stay_conservative() {
    // Frontmatter without a closing line is not frontmatter.
    assert_eq!(
        split("---\ntitle: x\n"),
        [(K::Rule, "---\n"), (K::Paragraph, "title: x\n")]
    );
    // An unterminated fence runs to the end.
    assert_eq!(
        split("```\ncode\n\nmore"),
        [(K::Fence, "```\ncode\n\nmore")]
    );
    // `---` under a paragraph is a setext heading, not a rule.
    assert_eq!(split("Title\n---\n"), [(K::Heading, "Title\n---\n")]);
    // Indented code after a blank line; `#tag` is not a heading.
    assert_eq!(
        split("text\n\n    code\n#tag\n"),
        [
            (K::Paragraph, "text\n"),
            (K::Blank, "\n"),
            (K::IndentedCode, "    code\n"),
            (K::Paragraph, "#tag\n"),
        ]
    );
    // Only blank lines, only a BOM, and the empty note.
    assert_eq!(split(" \n\t\n"), [(K::Blank, " \n\t\n")]);
    assert_eq!(split("\u{feff}"), [(K::Bom, "\u{feff}")]);
    assert_eq!(split(""), []);
    // A lone carriage return is text; Unicode content stays whole.
    assert_eq!(split("a\rb\nZoë 👩‍👩‍👧\n"), [(K::Paragraph, "a\rb\nZoë 👩‍👩‍👧\n")]);
    // A table needs a delimiter row.
    assert_eq!(split("a | b\nc | d\n"), [(K::Paragraph, "a | b\nc | d\n")]);
    // A heading interrupts a paragraph; an ordered item only from 1.
    assert_eq!(
        split("text\n# H\n"),
        [(K::Paragraph, "text\n"), (K::Heading, "# H\n")]
    );
    assert_eq!(
        split("text\n2. not a list\n"),
        [(K::Paragraph, "text\n2. not a list\n")]
    );
}

/// A small deterministic generator, so a failure names its seed.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
}

#[test]
fn random_notes_always_tile() {
    const PIECES: &[&str] = &[
        "\n",
        "\r\n",
        " ",
        "\t",
        "#",
        "## ",
        "-",
        "- ",
        "* ",
        "+ ",
        "1. ",
        "2) ",
        "[ ] ",
        "[x] ",
        ">",
        "> ",
        "```",
        "~~~",
        "---",
        "===",
        "***",
        "|",
        "|---|",
        "<div>",
        "<!--",
        "-->",
        "[a]: x",
        "text",
        "Zoë",
        "👩‍👩‍👧",
        "    ",
        "\u{feff}",
        "\r",
        "e\u{301}",
    ];
    let seeds: u64 = std::env::var("PKM_BLOCK_SEEDS")
        .ok()
        .and_then(|n| n.parse().ok())
        .unwrap_or(3000);
    for seed in 1..=seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut source = String::new();
        for _ in 0..rng.next() % 60 {
            source.push_str(PIECES[(rng.next() % PIECES.len() as u64) as usize]);
        }
        let units = blocks(&source);
        tiles(&source, &units);
        for unit in &units {
            if let Some(task) = unit.task {
                assert!(
                    matches!(source.as_bytes()[task.offset], b' ' | b'x' | b'X'),
                    "seed {seed}: {source:?}"
                );
            }
        }
    }
}

fn preview_free(json: &str) -> serde_json::Value {
    let mut value: serde_json::Value = serde_json::from_str(json).unwrap();
    for unit in value.as_array_mut().unwrap() {
        if let Some(map) = unit.as_object_mut() {
            map.remove("inline");
            map.remove("cells");
            map.remove("aligns");
        }
    }
    value
}

#[test]
fn the_json_form_names_every_unit_with_its_hash() {
    let source = "# Plan\r\n\r\n- [x] done\r\n";
    let json = pkm_core::blocks::blocks_json(source);
    let expected = format!(
        "[{{\"kind\":\"heading\",\"start\":0,\"end\":8,\"content_start\":2,\"content_end\":6,\"level\":1,\"ordered\":false,\"task\":null,\"hash\":\"{}\"}},\
{{\"kind\":\"blank\",\"start\":8,\"end\":10,\"content_start\":8,\"content_end\":8,\"level\":0,\"ordered\":false,\"task\":null,\"hash\":\"{}\"}},\
{{\"kind\":\"list_item\",\"start\":10,\"end\":22,\"content_start\":16,\"content_end\":20,\"level\":0,\"ordered\":false,\"task\":{{\"offset\":13,\"checked\":true,\"mark\":\"x\"}},\"hash\":\"{}\"}}]",
        hash("# Plan\r\n"),
        hash("\r\n"),
        hash("- [x] done\r\n"),
    );
    assert_eq!(preview_free(&json), preview_free(&expected));
}

fn hash(bytes: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes.as_bytes())[..8]
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// The golden corpus's units, which `scripts/web_core_abi.mjs` also checks
/// against the WASM build: native and web give the same bytes. Set
/// `PKM_BLESS=1` to rewrite the expected file after a deliberate change.
#[test]
fn the_golden_corpus_matches_its_json() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/golden");
    let source = std::fs::read_to_string(dir.join("blocks.md")).unwrap();
    let json = pkm_core::blocks::blocks_json(&source);
    if std::env::var_os("PKM_BLESS").is_some() {
        std::fs::write(dir.join("blocks.json"), &json).unwrap();
    }
    let expected = std::fs::read_to_string(dir.join("blocks.json")).unwrap();
    assert_eq!(preview_free(&json), preview_free(&expected));
}

/// Each unit is read from its own nodes: walking the whole tree for every
/// unit took minutes here.
#[test]
fn a_very_long_note_is_read_in_seconds() {
    let mut note = String::new();
    for n in 0..20_000 {
        note.push_str(&format!(
            "Paragraph {n} with **bold** and [[Link {n}]].\n\n"
        ));
    }
    note.push_str("| a | b |\n|:--|--:|\n| [[x]] | y |\n");
    let start = std::time::Instant::now();
    let json = pkm_core::blocks::blocks_json(&note);
    assert!(json.contains("Paragraph 19999") && json.ends_with(r#""aligns":["left","right"]}]"#));
    assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
}

#[test]
fn tasks_and_blocks_agree_on_every_status() {
    use pkm_syntax::{Kind, parse};
    let mut marks: Vec<String> = (0x20..0x7f_u8).map(|b| char::from(b).to_string()).collect();
    marks.extend(["é", "あ", "”", "\u{a0}"].map(str::to_owned));
    for mark in marks {
        for source in [
            format!("- [{mark}] words\n"),
            format!("1. [{mark}] words\n"),
            format!("- [{mark}](x) words\n"),
            format!("- \\[{mark}\\] words\n"),
            format!("- `[{mark}] words`\n"),
        ] {
            let block = blocks(&source)[0].task.is_some();
            let tree = parse(&source);
            let task = tree.nodes().any(|id| tree.kind(id) == Kind::TaskMarker);
            assert_eq!(task, block, "{source:?}");
        }
    }
}

#[test]
fn list_headings_have_a_separate_depth_and_editable_range() {
    let source = "- ### Café\r\n  2) [x] ## Next\n  continuation\n";
    let items = blocks(source);
    tiles(source, &items);
    assert_eq!(items[0].kind, K::ListItem);
    assert_eq!(
        &source[items[0].content_start..items[0].content_end],
        "Café"
    );
    assert_eq!(items[1].level, 2);
    assert!(items[1].ordered && items[1].task.unwrap().checked);
    assert_eq!(
        &source[items[1].content_start..items[1].content_end],
        "Next"
    );
}
