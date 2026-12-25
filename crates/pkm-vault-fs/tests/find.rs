//! The search people use, over real files.

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use pkm_retrieval::PassageEmbedder;
use pkm_retrieval::find::{FindRequest, FoundBy, Place};
use pkm_vault_fs::{FolderScope, Vault, VaultError};

type Outcome = Result<(), Box<dyn std::error::Error>>;
const LONG: Duration = Duration::from_secs(60);

fn write(root: &Path, path: &str, text: &str) {
    let file = root.join(path);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, text).unwrap();
}

fn ask(query: &str) -> FindRequest {
    FindRequest {
        query: query.to_owned(),
        ..FindRequest::default()
    }
}

fn paths(vault: &Vault, query: &str) -> Vec<String> {
    vault.walk_again_for_tests();
    vault
        .find_notes(&ask(query), LONG)
        .unwrap()
        .page
        .hits
        .into_iter()
        .map(|hit| hit.path)
        .collect()
}

/// Two directions: water words and everything else.
#[derive(Default)]
struct Water(AtomicUsize);

impl Water {
    fn vector(text: &str) -> Vec<f32> {
        if ["pump", "soggy", "drain", "water"]
            .iter()
            .any(|word| text.to_lowercase().contains(word))
        {
            vec![1.0, 0.0]
        } else {
            vec![0.0, 1.0]
        }
    }
}

impl PassageEmbedder for Water {
    fn embed_document(&self, text: &str) -> Result<Vec<f32>, String> {
        self.0.fetch_add(1, Ordering::Relaxed);
        Ok(Self::vector(text))
    }
    fn embed_query(&self, text: &str) -> Result<Vec<f32>, String> {
        Ok(Self::vector(text))
    }
    fn version(&self) -> String {
        "water-1".into()
    }
    fn identity(&self) -> String {
        "water-1:2".into()
    }
}

#[test]
fn a_search_sees_every_change_of_the_files() -> Outcome {
    let dir = tempfile::tempdir()?;
    write(dir.path(), "Pump.md", "# Pump\n\nThe seal leaks.\n");
    write(dir.path(), "Tables/Valves.csv", "name,size\nball,3\n");
    write(dir.path(), "photo.png", "no note");
    write(dir.path(), ".trash/Old seal.md", "seal\n");
    let vault = Vault::open(dir.path())?;
    assert_eq!(paths(&vault, "seal"), ["Pump.md"]);
    assert_eq!(paths(&vault, "valves"), ["Tables/Valves.csv"]);
    assert!(paths(&vault, "photo").is_empty());

    write(dir.path(), "Pump.md", "# Pump\n\nThe gasket is new.\n");
    write(dir.path(), "Seal.md", "Order one.\n");
    assert_eq!(paths(&vault, "gasket"), ["Pump.md"]);
    assert_eq!(paths(&vault, "seal"), ["Seal.md"]);
    fs::rename(dir.path().join("Seal.md"), dir.path().join("Ring.md"))?;
    assert!(paths(&vault, "seal").is_empty());
    assert_eq!(paths(&vault, "order"), ["Ring.md"]);

    let hit = &vault.find_notes(&ask("gasket"), LONG)?.page.hits[0];
    let source = fs::read_to_string(dir.path().join("Pump.md"))?;
    assert!(source[hit.start_byte..].starts_with("The gasket"));
    assert_eq!(hit.marks, [(4, 10)]);
    Ok(())
}

#[test]
fn a_client_finds_only_what_it_may_read() -> Outcome {
    let dir = tempfile::tempdir()?;
    write(
        dir.path(),
        "Open/A.md",
        "---\ntype: Plan\n---\npump water now\n",
    );
    write(
        dir.path(),
        "Closed/B.md",
        "---\ntype: Secret\n---\npump water now\n",
    );
    let vault = Vault::open(dir.path())?;
    vault.set_embedder(Arc::new(Water::default()));
    let mut scoped = vault.view()?;
    scoped.set_scopes(Some(FolderScope::new(&["Open"])?), None)?;
    assert_eq!(paths(&vault, "pump").len(), 2);
    assert_eq!(paths(&scoped, "pump"), ["Open/A.md"]);
    assert_eq!(paths(&vault, "pump").len(), 2);
    let choices = scoped.search_choices(LONG)?;
    assert_eq!(choices.types.len(), 1);
    assert_eq!(choices.folders.len(), 1);
    scoped.meaning_step(LONG)?;
    let near = scoped.find_by_meaning(&ask("soggy"), false)?.unwrap();
    assert_eq!(near.hits.len(), 1);
    assert_eq!(near.hits[0].path, "Open/A.md");
    Ok(())
}

#[test]
fn notes_that_share_no_word_are_similar_once_the_model_has_read_them() -> Outcome {
    let dir = tempfile::tempdir()?;
    write(dir.path(), "Garden.md", "The lawn is soggy after rain.\n");
    write(dir.path(), "Pump.md", "A pump runs all day.\n");
    write(dir.path(), "Tax.md", "Paid in March this year.\n");
    let vault = Vault::open(dir.path())?;
    let pairs = || -> Result<Vec<String>, VaultError> {
        let found = vault.similar_pairs(&Default::default())?;
        Ok(found
            .iter()
            .map(|pair| format!("{} {}", pair.a, pair.b))
            .collect())
    };
    assert!(pairs()?.is_empty(), "their words are all different");
    vault.set_embedder(Arc::new(Water::default()));
    vault.meaning_step(LONG)?;
    assert_eq!(pairs()?, ["Garden.md Pump.md"]);
    // A note written later is read in the next step.
    write(dir.path(), "Drain.md", "Clear the drain.\n");
    vault.meaning_step(LONG)?;
    assert_eq!(pairs()?.len(), 3);
    fs::remove_file(dir.path().join("Pump.md"))?;
    vault.meaning_step(LONG)?;
    assert_eq!(pairs()?, ["Drain.md Garden.md"]);
    let mut scoped = vault.view()?;
    scoped.set_scopes(Some(FolderScope::new(&["Other"])?), None)?;
    assert!(scoped.similar_pairs(&Default::default())?.is_empty());
    vault.clear_embedder();
    assert!(pairs()?.is_empty());
    Ok(())
}

#[test]
fn an_unread_vault_answers_at_once_and_says_how_far_it_is() -> Outcome {
    let dir = tempfile::tempdir()?;
    for note in 0..50 {
        write(dir.path(), &format!("Note {note}.md"), "The word gasket.\n");
    }
    let vault = Vault::open(dir.path())?;
    let first = vault.find_notes(&ask("note"), Duration::ZERO)?;
    assert_eq!(first.page.total, 50, "names are known before the texts");
    assert_eq!(first.reading.map(|reading| reading.total), Some(50));
    let all = vault.find_notes(&ask("gasket"), LONG)?;
    assert_eq!((all.page.total, all.reading), (50, None));
    Ok(())
}

#[test]
fn meaning_adds_notes_the_words_miss_and_never_embeds_in_a_search() -> Outcome {
    let dir = tempfile::tempdir()?;
    write(
        dir.path(),
        "Garden.md",
        "# Garden\n\nThe lawn is soggy after rain.\n",
    );
    write(dir.path(), "Pump.md", "# Pump\n\nThe pump runs all day.\n");
    write(dir.path(), "Tax.md", "# Tax\n\nPaid in March this year.\n");
    let vault = Vault::open(dir.path())?;
    assert!(vault.find_by_meaning(&ask("pump"), false)?.is_none());
    let model = Arc::new(Water::default());
    let shared: Arc<dyn PassageEmbedder> = Arc::<Water>::clone(&model);
    vault.set_embedder(shared);
    vault.find_notes(&ask("pump"), LONG)?;
    let early = vault.find_by_meaning(&ask("pump"), false)?.unwrap();
    assert!(early.hits.is_empty());
    assert_eq!((early.read.done, early.read.total), (0, 3));
    assert_eq!(model.0.load(Ordering::Relaxed), 0, "a search read notes");

    let step = vault.meaning_step(Duration::ZERO)?;
    assert_eq!((step.done, step.total), (1, 3), "one step is one note");
    vault.meaning_step(LONG)?;
    assert!(vault.meaning_ready());
    let found = vault.find_by_meaning(&ask("pump"), false)?.unwrap();
    assert_eq!(found.hits.len(), 1, "{:?}", found.hits);
    assert_eq!(found.hits[0].path, "Garden.md");
    assert_eq!(found.hits[0].by, FoundBy::Meaning);
    assert_eq!(found.hits[0].place, Place::Text);
    assert_eq!(found.hits[0].excerpt, "The lawn is soggy after rain.");
    let alone = vault.find_by_meaning(&ask("pump"), true)?.unwrap();
    assert_eq!(alone.hits.len(), 2);

    // An edit is read again, an unchanged passage is not.
    let before = model.0.load(Ordering::Relaxed);
    write(
        dir.path(),
        "Tax.md",
        "# Tax\n\nPaid in March this year.\n\nDrain the tank first.\n",
    );
    vault.walk_again_for_tests();
    vault.meaning_step(LONG)?;
    assert_eq!(model.0.load(Ordering::Relaxed), before + 1);
    let found = vault.find_by_meaning(&ask("pump"), false)?.unwrap();
    assert_eq!(found.hits.len(), 2);

    vault.clear_embedder();
    assert!(vault.find_by_meaning(&ask("pump"), false)?.is_none());
    assert_eq!(paths(&vault, "pump"), ["Pump.md"]);
    Ok(())
}

/// A whole vault of 10,000 notes: the first answer within a second.
#[test]
fn ten_thousand_notes_answer_within_a_second() -> Outcome {
    let dir = tempfile::tempdir()?;
    for folder in 0..100 {
        fs::create_dir(dir.path().join(format!("Folder {folder}")))?;
        for note in 0..100 {
            fs::write(
                dir.path()
                    .join(format!("Folder {folder}/Note {folder} {note}.md")),
                format!(
                    "---\ntype: Project\ntags: [area/{folder}]\n---\n# Note {note}\n\n\
                     The gasket of pump {note} was replaced in hall {folder}.\n"
                ),
            )?;
        }
    }
    let vault = Vault::open(dir.path())?;
    let started = Instant::now();
    let found = vault.find_notes(&ask("note 42 17"), Duration::from_millis(250))?;
    let took = started.elapsed();
    assert_eq!(found.page.hits[0].path, "Folder 42/Note 42 17.md");
    // Ten times the release time of a debug build on a busy runner.
    let bound = if cfg!(debug_assertions) { 10 } else { 1 };
    assert!(
        took < Duration::from_secs(bound),
        "first answer took {took:?}"
    );
    Ok(())
}

#[test]
fn similar_notes_follow_the_files() -> Outcome {
    let root = tempfile::tempdir()?;
    let bread = "# Bread\n\nKnead the rye dough, let it rise and bake the loaf.\n";
    write(root.path(), "Bread.md", bread);
    write(
        root.path(),
        "Rolls.md",
        "Knead the rye dough by hand, let it rise, then bake the loaf.\n",
    );
    for other in 0..20 {
        let text = format!("Station {other} has platform{other} and signal{other}.\n");
        write(root.path(), &format!("Trains/{other}.md"), &text);
    }
    let vault = Vault::open(root.path())?;
    let like = |path: &str| -> Result<Vec<String>, VaultError> {
        let hits = vault.similar_notes(path, 5)?;
        Ok(hits.into_iter().map(|hit| hit.path).collect())
    };
    assert_eq!(like("Bread.md")?, ["Rolls.md"]);
    write(root.path(), "Later.md", bread);
    fs::remove_file(root.path().join("Rolls.md"))?;
    assert_eq!(like("Bread.md")?, ["Later.md"]);
    Ok(())
}
