//! Backlink context (ui-review #11, section D): every backlink hit carries
//! the surrounding block's plain text, trimmed around the link, with the
//! link's place in it in UTF-16 units (JS hosts) and byte offsets, plus the
//! block's byte range in the source note.

use pkm_retrieval::backlink_context;

#[test]
fn paragraph_link_gets_its_sentence_with_highlight() {
    let source = "Useful connections in [[Knowledge systems]] emerge through practice.\n";
    let at = source.find("[[Knowledge").unwrap();
    let c = backlink_context::for_link_range(source, at, at + "[[Knowledge systems]]".len());
    assert_eq!(
        c.context,
        "Useful connections in [[Knowledge systems]] emerge through practice."
    );
    assert_eq!((c.highlight.utf16_start, c.highlight.utf16_end), (22, 43));
    assert_eq!((c.highlight.byte_start, c.highlight.byte_end), (22, 43));
    assert_eq!(
        (c.block_start_byte, c.block_end_byte),
        (0, source.len() - 1)
    );
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        "[[Knowledge systems]]"
    );
}

#[test]
fn alias_heading_and_markdown_forms_highlight_the_whole_link() {
    let source = "See [[Research/Spills#Steps|the steps]] now.\n";
    let at = source.find("[[").unwrap();
    let link = "[[Research/Spills#Steps|the steps]]";
    let c = backlink_context::for_link_range(source, at, at + link.len());
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        link
    );
    assert_eq!(c.context, source.trim_end_matches('\n'));

    let source = "Read the [kit](../Procedures/Kit.md) today.\n";
    let at = source.find("[kit]").unwrap();
    let link = "[kit](../Procedures/Kit.md)";
    let c = backlink_context::for_link_range(source, at, at + link.len());
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        link
    );
}

#[test]
fn embed_is_a_backlink_hit_with_context() {
    let source = "Before ![[diagram.png]] after.\n";
    let at = source.find("![[").unwrap();
    let c = backlink_context::for_link_range(source, at, at + "![[diagram.png]]".len());
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        "![[diagram.png]]"
    );
}

#[test]
fn crlf_and_bom_offsets_stay_in_source_bytes() {
    let source = "\u{feff}# Title\r\n\r\nSee [[Target note]] here.\r\n";
    let at = source.find("[[Target").unwrap();
    let c = backlink_context::for_link_range(source, at, at + "[[Target note]]".len());
    assert_eq!(c.context, "See [[Target note]] here.");
    assert_eq!(
        &source[c.block_start_byte..c.block_end_byte],
        "See [[Target note]] here."
    );
    assert_eq!(c.block_start_byte, source.find("See ").unwrap());
}

#[test]
fn long_paragraph_trims_around_the_link_with_ellipses() {
    let head = "a".repeat(400);
    let tail = "b".repeat(400);
    let source = format!("{head} [[Target]] {tail}\n");
    let at = source.find("[[Target]]").unwrap();
    let c = backlink_context::for_link_range(&source, at, at + "[[Target]]".len());
    assert!(c.context.starts_with('…'), "{:?}", &c.context[..20]);
    assert!(c.context.ends_with('…'), "tail cut off");
    assert!(
        c.context.chars().count() <= 283,
        "trimmed to ~280 chars plus markers: {}",
        c.context.chars().count()
    );
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        "[[Target]]"
    );
    assert_eq!(
        (c.block_start_byte, c.block_end_byte),
        (0, source.len() - 1)
    );
}

#[test]
fn czech_diacritics_and_emoji_offsets_agree_in_both_units() {
    let source = "Příliš žluťoučký [[Cíl]] 👩úpěl ďábelské ódy.\n";
    let at = source.find("[[Cíl]]").unwrap();
    let c = backlink_context::for_link_range(source, at, at + "[[Cíl]]".len());
    assert_eq!(c.context, source.trim_end_matches('\n'));
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        "[[Cíl]]"
    );
    let units: Vec<u16> = c.context.encode_utf16().collect();
    let highlighted =
        String::from_utf16_lossy(&units[c.highlight.utf16_start..c.highlight.utf16_end]).to_owned();
    assert_eq!(highlighted, "[[Cíl]]");
    assert_ne!(c.highlight.byte_start, c.highlight.utf16_start);
    assert!(c.highlight.byte_start > c.highlight.utf16_start);
}

#[test]
fn two_links_in_one_list_item_give_one_hit_each() {
    let source = "- [ ] Read [[Alpha]] and [[Beta]] today.\n";
    for target in ["[[Alpha]]", "[[Beta]]"] {
        let at = source.find(target).unwrap();
        let c = backlink_context::for_link_range(source, at, at + target.len());
        assert_eq!(c.context, "Read [[Alpha]] and [[Beta]] today.", "{target}");
        assert_eq!(
            &c.context[c.highlight.byte_start..c.highlight.byte_end],
            target
        );
    }
}

#[test]
fn link_in_a_table_row_keeps_the_row_as_context() {
    let source = "| Name | Note |\n|---|---|\n| Pump | See [[Valve]] here |\n";
    let at = source.find("[[Valve]]").unwrap();
    let c = backlink_context::for_link_range(source, at, at + "[[Valve]]".len());
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        "[[Valve]]"
    );
    assert_eq!(c.context, "Pump · See [[Valve]] here");
    let row = &source[c.block_start_byte..c.block_end_byte];
    assert!(
        row.starts_with("| Name") || row.starts_with("| Pump"),
        "block range is the table unit: {row:?}"
    );
}

#[test]
fn a_table_link_with_an_alias_reads_as_it_does_outside_the_table() {
    let source =
        "\u{feff}| Kdo |  | Co |\r\n|---|---|---|\r\n| Žofie |  | a [[Ventil\\|ten]] `x\\|y` |\r\n";
    let at = source.find("[[Ventil").unwrap();
    let link = "[[Ventil\\|ten]]";
    let c = backlink_context::for_link_range(source, at, at + link.len());
    assert_eq!(c.context, "Žofie · a [[Ventil|ten]] `x|y`");
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        "[[Ventil|ten]]"
    );
}

#[test]
fn heading_link_context_is_the_heading_text() {
    let source = "# About [[Target]] things\n\nBody.\n";
    let at = source.find("[[Target]]").unwrap();
    let c = backlink_context::for_link_range(source, at, at + "[[Target]]".len());
    assert_eq!(
        &c.context[c.highlight.byte_start..c.highlight.byte_end],
        "[[Target]]"
    );
    assert!(c.context.contains("About"), "{}", c.context);
}

#[test]
fn links_in_code_and_comments_are_not_backlinks() {
    let source =
        "Real [[Target]] link. `code [[Target]]` %% hidden [[Target]] %%\n\n```\n[[Target]]\n```\n";
    let links = pkm_retrieval::metadata::links(source);
    let targets: Vec<&str> = links.iter().map(|l| l.target.as_str()).collect();
    assert_eq!(targets, ["Target"]);
}

/// One split of the note serves all its links: the block of each is the one a
/// search through every block finds.
#[test]
fn every_link_of_a_note_gets_its_own_block() {
    let note = "\u{feff}---\na: \"[[Zero]]\"\n---\n# [[One]]\r\n\r\ntext [[Two]]\nand [[Three|t]] ^id\n\n- [ ] [[Four]]\n  - [[Five]]\n\n  [[Six]]\n\n> [[Seven]]\n> ![[Eight]]\n\n| [[Nine]] | b |\n|---|---|\n| [[Ten]] | [x](Eleven.md) |\n[[Twelve]]";
    let blocks = pkm_core::blocks::blocks(note);
    let contexts = backlink_context::Contexts::new(note);
    let links = pkm_retrieval::metadata::links(note);
    assert!(links.len() >= 12, "{}", links.len());
    for link in links {
        let found = contexts.link(link.start_byte, link.end_byte);
        let block = blocks
            .iter()
            .find(|b| b.content_start <= link.start_byte && link.end_byte <= b.content_end)
            .or_else(|| {
                blocks
                    .iter()
                    .find(|b| b.start <= link.start_byte && link.end_byte <= b.end)
            })
            .unwrap();
        assert_eq!(
            (found.block_start_byte, found.block_end_byte),
            (block.start, block.content_end)
        );
        assert_eq!(
            &found.context[found.highlight.byte_start..found.highlight.byte_end],
            &note[link.start_byte..link.end_byte]
        );
    }
}

/// Splitting the note again for every link took minutes here.
#[test]
fn a_note_of_very_many_links_has_its_graph_in_seconds() {
    let text: String = (0..20_000)
        .map(|n| format!("Paragraph {n} and [[Link {n}]].\n\n"))
        .collect();
    let notes = [pkm_retrieval::graph::GraphNote {
        path: "Long.md".into(),
        text,
    }];
    let options = pkm_retrieval::graph::GraphOptions {
        center: Some("Long.md".into()),
        ..Default::default()
    };
    let start = std::time::Instant::now();
    let graph = pkm_retrieval::graph::build(&notes, &options);
    assert_eq!(graph.total, 20_001);
    assert!(start.elapsed().as_secs() < 20, "{:?}", start.elapsed());
}
