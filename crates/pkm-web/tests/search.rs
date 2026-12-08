//! The WASM search must return exactly what the native vault search returns
//! for the same saved notes: BM25 ranking, excerpts, duplicate suppression,
//! and cursors.

use std::fs;
use std::path::Path;

use serde_json::{Value, json};

const NOTES: &[(&str, &str)] = &[
    (
        "Daily/2026-12-05.md",
        "\u{feff}---\r\ntags: [daily, journal]\r\nupdated: 2026-12-05\r\n---\r\n\r\n# Thursday\r\n\r\nMet Zoë at the café 👋🏽 to plan the review.\r\n\r\n- [ ] Review the grid stability chapter.\r\n",
    ),
    (
        "Research/Café sources.md",
        "# Café sources\n\nGrid stability notes from the café survey.\n\nA duplicate line.\n",
    ),
    (
        "Research/Other.md",
        "# Other\n\nA duplicate line.\n\nZoë sent the report.\n",
    ),
];

fn write_vault(root: &Path) {
    for (path, source) in NOTES {
        let full = root.join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, source).unwrap();
    }
}

fn web_page(notes: &[(&str, &str)], query: &str, cursor: Option<&str>, limit: usize) -> Value {
    let request = json!({
        "notes": notes.iter().map(|(path, source)| json!({
            "path": path,
            "source": source,
            "revision": pkm_core::Note::from_source((*source).to_owned()).revision().to_string(),
        })).collect::<Vec<_>>(),
        "query": query,
        "cursor": cursor,
        "limit": limit,
    });
    let (code, output) = pkm_web::search(request.to_string().as_bytes());
    assert_eq!(code, 0, "search refused: {output}");
    serde_json::from_str(&output).unwrap()
}

#[test]
fn wasm_search_matches_native_pages_and_cursors() {
    let directory = tempfile::tempdir().unwrap();
    write_vault(directory.path());
    let vault = pkm_vault_fs::Vault::open(directory.path()).unwrap();
    for query in ["cafe", "Zoë", "grid stability", "duplicate line", "RÉSUMÉ"] {
        for limit in [1, 5] {
            let native = serde_json::to_value(vault.search(query, None, limit).unwrap()).unwrap();
            let web = web_page(NOTES, query, None, limit);
            assert_eq!(
                native, web,
                "first page differs for {query:?} (limit {limit})"
            );
            if let Some(cursor) = native["next_cursor"].as_str() {
                let native =
                    serde_json::to_value(vault.search(query, Some(cursor), limit).unwrap())
                        .unwrap();
                let web = web_page(NOTES, query, Some(cursor), limit);
                assert_eq!(
                    native, web,
                    "second page differs for {query:?} (limit {limit})"
                );
            }
        }
    }
}
