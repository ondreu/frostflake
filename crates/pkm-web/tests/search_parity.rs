//! T4 parity: one fixture vault; each filter alone and combined returns the
//! same path set on the Vault (desktop command and MCP both call
//! `Vault::search_criteria`), the WASM `search`, and the WASM persistent
//! index search; and a cursor under filters pages stably and expires when
//! the criteria change.

use std::fs;
use std::path::Path;

use pkm_retrieval::search::{PropertyFilter, SearchCriteria, SearchMode};
use serde_json::{Value, json};

const NOTES: &[(&str, &str)] = &[
    (
        "Projects/Alpha.md",
        "---\ntype: Project\nstatus: active\nupdated: 2026-01-15\ncreated: 2025-12-01\ntags: [lab]\n---\n# Alpha\npump alpha #ops uniquealpha\n",
    ),
    (
        "Projects/Beta.md",
        "---\ntype: Note\nstatus: archived\nupdated: 2026-06-01\ncreated: 2026-01-01\n---\n# Beta\npump beta uniqubeta\n",
    ),
    (
        "Pro/Clash.md",
        "pump clash without frontmatter uniquclash\n",
    ),
    (
        "Projects/Gamma.md",
        "---\ntype: Project\nstatus: active\nupdated: 2024-05-05\n---\npump gamma #lab #ops uniqugamma\n",
    ),
];

fn write_vault(root: &Path) {
    for (path, source) in NOTES {
        let full = root.join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(full, source).unwrap();
    }
}

fn revision(source: &str) -> String {
    pkm_core::Note::from_source(source.to_owned())
        .revision()
        .to_string()
}

fn web_search_paths(
    criteria: &SearchCriteria,
    cursor: Option<&str>,
    limit: usize,
) -> (Vec<String>, Option<String>) {
    let request = json!({
        "notes": NOTES.iter().map(|(path, source)| json!({
            "path": path, "source": source, "revision": revision(source),
        })).collect::<Vec<_>>(),
        "query": "pump",
        "criteria": serde_json::to_value(criteria).unwrap(),
        "cursor": cursor,
        "limit": limit,
    });
    let (code, output) = pkm_web::search(request.to_string().as_bytes());
    assert_eq!(code, 0, "web search refused: {output}");
    let page: Value = serde_json::from_str(&output).unwrap();
    let paths = page["hits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| hit["citation"]["path"].as_str().unwrap().to_owned())
        .collect();
    (paths, page["next_cursor"].as_str().map(str::to_owned))
}

fn web_index_paths(criteria: &SearchCriteria) -> Vec<String> {
    pkm_web::index_clear();
    let notes = NOTES
        .iter()
        .map(|(path, source)| json!({"path": path, "source": source, "revision": revision(source)}))
        .collect::<Vec<_>>();
    let (code, output) = pkm_web::index_upsert(json!(notes).to_string().as_bytes());
    assert_eq!(code, 0, "index upsert refused: {output}");
    let request = json!({
        "query": "pump",
        "criteria": serde_json::to_value(criteria).unwrap(),
        "limit": 20,
    });
    let (code, output) = pkm_web::index_search(request.to_string().as_bytes());
    assert_eq!(code, 0, "index search refused: {output}");
    let page: Value = serde_json::from_str(&output).unwrap();
    page["hits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| hit["citation"]["path"].as_str().unwrap().to_owned())
        .collect()
}

fn sorted(mut paths: Vec<String>) -> Vec<String> {
    paths.sort();
    paths.dedup();
    paths
}

#[test]
fn t4_filters_give_the_same_path_set_on_vault_web_and_index() {
    let directory = tempfile::tempdir().unwrap();
    write_vault(directory.path());
    let vault = pkm_vault_fs::Vault::open(directory.path()).unwrap();
    let vault_paths = |criteria: &SearchCriteria| -> Vec<String> {
        sorted(
            vault
                .search_criteria("pump", criteria, None, 20)
                .unwrap()
                .hits
                .iter()
                .map(|hit| hit.citation.path.clone())
                .collect(),
        )
    };

    let cases: Vec<(&str, SearchCriteria)> = vec![
        ("none", SearchCriteria::default()),
        (
            "folder",
            SearchCriteria {
                folder: Some("Pro".into()),
                ..Default::default()
            },
        ),
        (
            "tags",
            SearchCriteria {
                tags: vec!["lab".into()],
                ..Default::default()
            },
        ),
        (
            "type",
            SearchCriteria {
                note_type: Some("Project".into()),
                ..Default::default()
            },
        ),
        (
            "property",
            SearchCriteria {
                properties: vec![PropertyFilter {
                    key: "status".into(),
                    value: "archived".into(),
                }],
                ..Default::default()
            },
        ),
        (
            "updated range",
            SearchCriteria {
                updated_from: Some("2026-01-01".into()),
                updated_to: Some("2026-01-31".into()),
                ..Default::default()
            },
        ),
        (
            "created from",
            SearchCriteria {
                created_from: Some("2026-01-01".into()),
                ..Default::default()
            },
        ),
        (
            "mode hybrid",
            SearchCriteria {
                mode: SearchMode::Hybrid,
                ..Default::default()
            },
        ),
        (
            "combined",
            SearchCriteria {
                folder: Some("Projects".into()),
                note_type: Some("Project".into()),
                properties: vec![PropertyFilter {
                    key: "status".into(),
                    value: "active".into(),
                }],
                ..Default::default()
            },
        ),
    ];

    for (name, criteria) in &cases {
        let expected = vault_paths(criteria);
        assert_eq!(
            sorted(web_search_paths(criteria, None, 20).0),
            expected,
            "WASM search differs for filter {name}"
        );
        assert_eq!(
            sorted(web_index_paths(criteria)),
            expected,
            "WASM index search differs for filter {name}"
        );
    }
}

#[test]
fn t4_cursor_stays_stable_under_filters_and_expires_on_criteria_change() {
    let criteria = SearchCriteria {
        note_type: Some("Project".into()),
        ..Default::default()
    };
    let (first, cursor) = web_search_paths(&criteria, None, 1);
    let cursor = cursor.expect("two Project notes must page");
    let (second, _) = web_search_paths(&criteria, Some(&cursor), 1);
    assert_eq!(
        sorted([first, second].concat()),
        ["Projects/Alpha.md", "Projects/Gamma.md"]
    );

    // The same cursor under different criteria is refused, not silently
    // reused for a different result set.
    let other = SearchCriteria {
        note_type: Some("Note".into()),
        ..Default::default()
    };
    let request = json!({
        "notes": NOTES.iter().map(|(path, source)| json!({
            "path": path, "source": source, "revision": revision(source),
        })).collect::<Vec<_>>(),
        "query": "pump",
        "criteria": serde_json::to_value(&other).unwrap(),
        "cursor": cursor,
        "limit": 1,
    });
    let (code, output) = pkm_web::search(request.to_string().as_bytes());
    assert_ne!(code, 0, "foreign cursor accepted: {output}");
    assert!(output.contains("cursor_expired"), "{output}");
}
