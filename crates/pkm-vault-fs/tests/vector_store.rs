//! The persistent vector store: a restart reuses vectors of unchanged passages,
//! edits embed only changed passages, and the vault gains no files.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use pkm_retrieval::PassageEmbedder;
use pkm_vault_fs::Vault;

/// A deterministic embedder that counts document embeddings.
struct Counting {
    documents: AtomicUsize,
}

fn vector(text: &str) -> Vec<f32> {
    let mut values = [0.0f32; 8];
    for (index, byte) in text.bytes().enumerate() {
        values[(byte as usize + index) % 8] += 1.0;
    }
    let norm = values.iter().map(|value| value * value).sum::<f32>().sqrt();
    values.iter().map(|value| value / norm).collect()
}

impl PassageEmbedder for Counting {
    fn version(&self) -> String {
        "counting/test@1".into()
    }
    fn embed_query(&self, text: &str) -> Result<Vec<f32>, String> {
        Ok(vector(text))
    }
    fn embed_document(&self, text: &str) -> Result<Vec<f32>, String> {
        self.documents.fetch_add(1, Ordering::Relaxed);
        Ok(vector(text))
    }
}

fn snapshot(root: &Path) -> BTreeMap<String, Vec<u8>> {
    let mut files = BTreeMap::new();
    for entry in fs::read_dir(root).unwrap() {
        let entry = entry.unwrap();
        files.insert(
            entry.file_name().to_string_lossy().into_owned(),
            fs::read(entry.path()).unwrap(),
        );
    }
    files
}

fn open(vault: &Path, index: &Path) -> (Vault, Arc<Counting>, usize) {
    let embedder = Arc::new(Counting {
        documents: AtomicUsize::new(0),
    });
    let mut opened = Vault::open(vault).unwrap();
    opened.set_embedder(embedder.clone());
    let loaded = opened.persist_vectors(index).unwrap();
    (opened, embedder, loaded)
}

#[test]
fn restart_reuses_vectors_and_edits_embed_only_changed_passages() {
    let vault = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    fs::write(
        vault.path().join("pump.md"),
        "# Pump\n\nThe basement pump is noisy.\nTicket OPS-41 covers it.\n",
    )
    .unwrap();
    fs::write(
        vault.path().join("lab.md"),
        "# Lab\n\nSpills go to the yellow bin.\n",
    )
    .unwrap();
    let before = snapshot(vault.path());

    let (first, embedder, loaded) = open(vault.path(), index.path());
    assert_eq!(loaded, 0);
    let warmed = first.warm_index().unwrap();
    assert_eq!((warmed.passages, warmed.embedded), (3, 3));
    assert_eq!(embedder.documents.load(Ordering::Relaxed), 3);
    let ranking = first.search("noisy pump", None, 5).unwrap();
    drop(first);

    let (second, embedder, loaded) = open(vault.path(), index.path());
    assert_eq!(loaded, 3);
    let warmed = second.warm_index().unwrap();
    assert_eq!((warmed.passages, warmed.embedded), (3, 0));
    assert_eq!(
        embedder.documents.load(Ordering::Relaxed),
        0,
        "restart re-embedded"
    );
    let again = second.search("noisy pump", None, 5).unwrap();
    assert_eq!(again.ranking, ranking.ranking);
    assert_eq!(
        serde_json::to_string(&again.hits).unwrap(),
        serde_json::to_string(&ranking.hits).unwrap()
    );
    assert_eq!(
        snapshot(vault.path()),
        before,
        "the vault gained or changed files"
    );

    // An external edit changes one passage; only that passage is embedded.
    fs::write(
        vault.path().join("pump.md"),
        "# Pump\n\nThe basement pump is quiet now.\nTicket OPS-41 covers it.\n",
    )
    .unwrap();
    second.search("pump", None, 5).unwrap();
    assert_eq!(embedder.documents.load(Ordering::Relaxed), 1);
    assert_eq!(second.vector_store_errors(), 0);
    drop(second);

    // The stale vector is gone after compaction or kept as garbage; either way
    // a third open embeds nothing.
    let (third, embedder, _) = open(vault.path(), index.path());
    third.warm_index().unwrap();
    assert_eq!(embedder.documents.load(Ordering::Relaxed), 0);
}

#[test]
fn a_damaged_store_only_costs_re_embedding() {
    let vault = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    fs::write(vault.path().join("a.md"), "# A\n\nOne line.\nTwo lines.\n").unwrap();
    let (first, _, _) = open(vault.path(), index.path());
    first.warm_index().unwrap();
    drop(first);
    for entry in fs::read_dir(index.path()).unwrap() {
        fs::write(entry.unwrap().path(), b"garbage").unwrap();
    }
    let (second, embedder, loaded) = open(vault.path(), index.path());
    assert_eq!(loaded, 0);
    second.warm_index().unwrap();
    assert_eq!(embedder.documents.load(Ordering::Relaxed), 2);
    drop(second);
    let (_, _, loaded) = open(vault.path(), index.path());
    assert_eq!(loaded, 2);
}

#[test]
fn index_status_reports_pending_passages_until_they_are_embedded() {
    use pkm_vault_fs::DenseState;
    let vault = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    fs::write(vault.path().join("a.md"), "# A\n\nOne line.\nTwo lines.\n").unwrap();
    let lexical = Vault::open(vault.path()).unwrap();
    let status = lexical.index_status(&["a.md"]).unwrap();
    assert_eq!(status.dense, DenseState::Unavailable);
    assert!(status.ranking.starts_with("bm25-"));

    let (hybrid, embedder, _) = open(vault.path(), index.path());
    let status = hybrid.index_status(&["a.md", "missing.md"]).unwrap();
    assert_eq!(
        (status.dense, status.pending_passages),
        (DenseState::Pending, 2)
    );
    assert_eq!(hybrid.embed_notes(&["a.md"]).unwrap(), 2);
    let status = hybrid.index_status(&["a.md"]).unwrap();
    assert_eq!(
        (status.dense, status.pending_passages),
        (DenseState::Current, 0)
    );
    fs::write(
        vault.path().join("a.md"),
        "# A\n\nOne line.\nTwo changed lines.\n",
    )
    .unwrap();
    assert_eq!(hybrid.index_status(&["a.md"]).unwrap().pending_passages, 1);
    assert_eq!(embedder.documents.load(Ordering::Relaxed), 2);
}

#[test]
fn a_drawing_embeds_only_its_text_and_search_still_finds_other_notes() {
    // The scene data of an Obsidian Excalidraw drawing (a compressed-json
    // block of base64 lines) is not passage text: embedding it made the
    // desktop's first hybrid search wait for dozens of 512-token passages.
    let vault = tempfile::tempdir().unwrap();
    let index = tempfile::tempdir().unwrap();
    fs::write(
        vault.path().join("Pump.excalidraw.md"),
        include_str!("../../pkm-excalidraw/tests/fixtures/Pump.excalidraw.md"),
    )
    .unwrap();
    fs::write(
        vault.path().join("Old survey.md"),
        "# Old survey\n\nWe ran survey interviews with five teams.\n",
    )
    .unwrap();
    let (opened, embedder, _) = open(vault.path(), index.path());
    let warmed = opened.warm_index().unwrap();
    // One passage per note: the drawing's text element and the survey line.
    assert_eq!((warmed.passages, warmed.embedded), (2, 2));
    assert_eq!(embedder.documents.load(Ordering::Relaxed), 2);

    // The toy vectors make the fused order arbitrary; each note is found.
    let page = opened.search("survey interviews", None, 5).unwrap();
    assert!(
        page.hits
            .iter()
            .any(|hit| hit.citation.path == "Old survey.md")
    );
    let page = opened.search("pump", None, 5).unwrap();
    let drawing = page
        .hits
        .iter()
        .find(|hit| hit.citation.path == "Pump.excalidraw.md")
        .unwrap();
    assert_eq!(
        (drawing.title.as_str(), drawing.excerpt.as_str()),
        ("Pump", "Pump ^label")
    );
    // Searching embedded nothing new.
    assert_eq!(embedder.documents.load(Ordering::Relaxed), 2);
}
