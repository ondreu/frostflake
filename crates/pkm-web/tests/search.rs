//! One search everywhere: the browser's index answers exactly what the desktop
//! and Android get from the vault's files, for words, filters, pages and
//! meaning.

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use pkm_retrieval::PassageEmbedder;
use pkm_retrieval::find::FindRequest;
use pkm_vault_fs::Vault;
use serde_json::{Value, json};

const LONG: Duration = Duration::from_secs(60);

const FILES: &[(&str, &str)] = &[
    (
        "Daily/2026-12-05.md",
        "\u{feff}---\r\ntags: [daily, journal]\r\nupdated: 2026-12-05\r\n---\r\n\r\n# Thursday\r\n\r\nMet Zoë at the café 👋🏽 to plan the review.\r\n\r\n- [ ] Review the grid stability chapter.\r\n",
    ),
    (
        "Projects/Alpha.md",
        "---\ntype: Project\nstatus: active\nupdated: 2026-01-15\ncreated: 2025-12-01\ntags: [lab]\n---\n# Alpha\n\nThe pump of alpha #ops leaks at the café.\n",
    ),
    (
        "Projects/Beta.md",
        "---\ntype: Note\nstatus: in progress\nupdated: 2026-06-01T08:00\ncreated: 2026-01-01\n---\n# Beta\n\n## Soggy ground\n\nThe lawn is soggy after rain.\n",
    ),
    ("Pro/Clash.md", "pump clash without frontmatter\n"),
    (
        "Projects/Gamma.md",
        "---\ntype: Project\nupdated: 2024-05-05\n---\npump gamma #lab #ops [[Alpha|the first]]\n",
    ),
    ("Projects/Pumps.csv", "name,size\nball,3\n"),
];

struct Water;

fn vector(text: &str) -> Vec<f32> {
    let wet = ["pump", "soggy", "water"]
        .iter()
        .any(|word| text.to_lowercase().contains(word));
    if wet { vec![0.8, 0.6] } else { vec![0.0, 1.0] }
}

impl PassageEmbedder for Water {
    fn embed_document(&self, text: &str) -> Result<Vec<f32>, String> {
        Ok(vector(text))
    }
    fn embed_query(&self, _: &str) -> Result<Vec<f32>, String> {
        Ok(vec![1.0, 0.0])
    }
    fn version(&self) -> String {
        "water".into()
    }
    fn identity(&self) -> String {
        "water".into()
    }
}

fn answer((code, output): (i32, String)) -> Value {
    assert_eq!(code, 0, "refused: {output}");
    serde_json::from_str(&output).unwrap()
}

#[test]
fn the_browser_and_the_vault_give_the_same_notes() {
    let directory = tempfile::tempdir().unwrap();
    let mut files = Vec::new();
    for (path, source) in FILES {
        let full = directory.path().join(path);
        fs::create_dir_all(full.parent().unwrap()).unwrap();
        fs::write(&full, source).unwrap();
        let modified = fs::metadata(&full)
            .unwrap()
            .modified()
            .unwrap()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64;
        files.push(json!({
            "path": path,
            "source": path.ends_with(".md").then_some(source),
            "modified": modified,
        }));
    }
    let vault = Vault::open(directory.path()).unwrap();
    vault.set_embedder(Arc::new(Water));
    vault.meaning_step(LONG).unwrap();
    answer(pkm_web::find_update(
        json!({ "files": files }).to_string().as_bytes(),
    ));

    let mut scored = Vec::new();
    for (path, _) in FILES {
        for passage in answer(pkm_web::find_passages(path.as_bytes()))
            .as_array()
            .unwrap()
        {
            let near = vector(passage["chunk"].as_str().unwrap())[0];
            scored.push(json!([path, passage["start"], passage["end"], near]));
        }
    }

    let queries = [
        "pump",
        "cafe",
        "Zoë",
        "grid stab",
        "status:active",
        "status:\"in progress\" lawn",
        "#lab",
        "type:project pump",
        "the first",
        "alpha",
        "projects",
        "pumpgarden",
        "",
    ];
    let filters = [
        json!({}),
        json!({ "folder": "Pro" }),
        json!({ "folder": "Projects", "note_type": "Project" }),
        json!({ "tags": ["lab"] }),
        json!({ "tags": ["lab"], "tag_match": "exact" }),
        json!({ "properties": [{ "key": "status", "value": "active" }] }),
        json!({ "updated_from": "2026-01-01", "updated_to": "2026-06-01" }),
        json!({ "created_from": "2026-01-01" }),
    ];
    let mut seen = 0;
    for query in queries {
        for criteria in &filters {
            for limit in [1, 20] {
                let mut cursor = Value::Null;
                loop {
                    let request = json!({
                        "query": query, "criteria": criteria, "limit": limit, "cursor": cursor,
                        "recent": ["Projects/Gamma.md"], "offset_minutes": 60,
                    });
                    let native: FindRequest = serde_json::from_value(request.clone()).unwrap();
                    let native =
                        serde_json::to_value(vault.find_notes(&native, LONG).unwrap().page)
                            .unwrap();
                    let web = answer(pkm_web::find(request.to_string().as_bytes()));
                    assert_eq!(native, web, "{query:?} under {criteria}");
                    seen += web["hits"].as_array().unwrap().len();
                    cursor = web["next_cursor"].clone();
                    if cursor.is_null() {
                        break;
                    }
                }
            }
            for alone in [false, true] {
                let request = json!({ "query": query, "criteria": criteria });
                let native: FindRequest = serde_json::from_value(request.clone()).unwrap();
                let native = vault.find_by_meaning(&native, alone).unwrap().unwrap().hits;
                let words = answer(pkm_web::find_words(query.as_bytes()));
                let web = if words == "" {
                    json!([])
                } else {
                    answer(pkm_web::find_meaning(
                        json!({ "request": request, "alone": alone, "scored": scored })
                            .to_string()
                            .as_bytes(),
                    ))
                };
                assert_eq!(
                    serde_json::to_value(native).unwrap(),
                    web,
                    "meaning of {query:?} under {criteria}, alone: {alone}"
                );
            }
        }
    }
    assert!(seen > 50, "only {seen} notes compared");
    assert_eq!(
        serde_json::to_value(vault.search_choices(LONG).unwrap()).unwrap(),
        answer(pkm_web::find_choices())
    );

    let (code, output) = pkm_web::find(br#"{"query":"pump","cursor":"x"}"#);
    assert_ne!(code, 0);
    assert!(output.contains("invalid_cursor"));
    let (code, _) = pkm_web::find_update(br#"{"files":[{"path":"X.md"}]}"#);
    assert_eq!(code, 0, "a missing text is a name only");
    answer(pkm_web::find_update(br#"{"gone":["X.md","Pro/Clash.md"]}"#));
    let left = answer(pkm_web::find(br#"{"query":"clash"}"#));
    assert_eq!(left["total"], 0);
}
