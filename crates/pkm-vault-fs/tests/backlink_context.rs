//! Vault backlinks carry their block context (item #11): the containing
//! block's plain text and the link's place in it, for every link form, and
//! never for links inside code or %%comments%%.

use std::fs;

use pkm_vault_fs::Vault;

#[test]
fn backlinks_carry_context_for_every_link_form() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("Target.md"), "# Target\n").unwrap();
    fs::write(root.path().join("Other.md"), "# Other\n").unwrap();
    fs::write(
        root.path().join("Source.md"),
        "See [[Target]] plain, [[Target|alias text]] and [[Target#Steps]] together. \\\n\
         A markdown [link](Target.md) here, an embed ![[Target]] there. \\\n\
         `code [[Target]]` and %% hidden [[Target]] %% stay out.\n\n\
         ```\n[[Target]]\n```\n\n\
         - [ ] Two [[Target]] links [[Target]] in one item.\n",
    )
    .unwrap();
    let vault = Vault::open(root.path()).unwrap();
    let back = vault.backlinks("Target.md", 50).unwrap();
    let texts: Vec<String> = back
        .iter()
        .map(|b| b.link_context.context.clone())
        .collect();
    // plain, alias, heading form, markdown, embed, and PASSAGE form in the same paragraph (one lazy continuation line makes five hits), plus two in one list item.
    assert_eq!(back.len(), 7, "{texts:?}");
    assert!(
        texts[0].contains("plain"),
        "first hit context: {:?}",
        texts[0]
    );
    assert_eq!(
        &texts[0]
            [back[0].link_context.highlight.byte_start..back[0].link_context.highlight.byte_end],
        "[[Target]]"
    );
    // The code span and the comment live in the same paragraph, so their
    // text is part of the paragraph context; what must not happen is a hit
    // whose own highlight is inside them.
    for hit in &back {
        let ctx = &hit.link_context;
        let shown = &ctx.context[ctx.highlight.byte_start..ctx.highlight.byte_end];
        assert_ne!(shown, "[[Target]] in code", "{shown:?}");
        assert!(
            !(ctx.context[..ctx.highlight.byte_start].ends_with("`code ")
                || ctx.context[..ctx.highlight.byte_start].ends_with("%% hidden ")),
            "hit inside code/comment: {shown:?} in {:?}",
            ctx.context
        );
    }
    let item_hits: Vec<_> = back
        .iter()
        .filter(|b| b.link_context.context.contains("Two [[Target]] links"))
        .collect();
    assert_eq!(item_hits.len(), 2, "one hit per link in the list item");
    assert_eq!(
        item_hits[0].link_context.block_start_byte,
        item_hits[1].link_context.block_start_byte
    );
}

#[test]
fn backlink_context_json_names() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("Target.md"), "# Target\n").unwrap();
    fs::write(root.path().join("Source.md"), "Příliš [[Cíl]] 👩 text.\n").unwrap();
    fs::write(root.path().join("Cíl.md"), "# Cíl\n").unwrap();
    let vault = Vault::open(root.path()).unwrap();
    let back = vault.backlinks("Cíl.md", 10).unwrap();
    assert_eq!(back.len(), 1, "{back:?}");
    let json = serde_json::to_string(&back[0]).unwrap();
    let value: serde_json::Value = serde_json::from_str(&json).unwrap();
    let ctx = &value["link_context"];
    assert_eq!(ctx["context"], "Příliš [[Cíl]] 👩 text.");
    let hl = &ctx["highlight"];
    assert_eq!(hl["byte_start"], 10);
    assert_eq!(hl["byte_end"], 18);
    assert_eq!(hl["utf16_start"], 7);
    assert_eq!(hl["utf16_end"], 14);
    assert_eq!(ctx["block_start_byte"], 0);
    assert_eq!(ctx["block_end_byte"], "Příliš [[Cíl]] 👩 text.".len());
}
