//! App-owned vaults: all write commands need a batch journal even when the
//! client is started without a state variable. This is how the mobile entry
//! point opens a vault — app data plus the registry's vault id, with nothing
//! set inside the vault — and the four UI write paths all go through it.

use std::{collections::BTreeMap, error::Error, fs, path::PathBuf};

use pkm_daily::DailySettings;
use pkm_vault_fs::{
    BatchItem, BatchOperation, BatchOutcome, BatchRequest, Vault, batch_state_dir, open_app_vault,
    vault_path,
};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

const ID: &str = "0123456789abcdef";

/// A synthetic vault in app storage, opened the way `switch_to` opens it on
/// Android: no `PKM_BATCH_STATE` in the environment.
fn app_open() -> Result<(tempfile::TempDir, PathBuf, Vault)> {
    let app = tempfile::tempdir()?;
    let root = vault_path(app.path(), "Notes")?;
    fs::create_dir_all(&root)?;
    let vault = open_app_vault(&root, app.path(), ID)?;
    Ok((app, root, vault))
}

fn create(vault: &Vault, id: &str, path: &str, source: &str) -> Result<()> {
    let request = BatchRequest {
        batch_id: id.to_owned(),
        items: vec![BatchItem {
            item_id: "item".to_owned(),
            path: path.to_owned(),
            operation: BatchOperation::Create {
                source: source.to_owned(),
                create_folders: true,
            },
        }],
        reason: Some("Created in the app".to_owned()),
        now: None,
        time_zone: None,
    };
    let result = vault.apply_batch(request)?;
    assert!(
        matches!(
            result.items.first().map(|item| &item.outcome),
            Some(BatchOutcome::Applied { .. })
        ),
        "{result:?}"
    );
    Ok(())
}

#[test]
fn an_app_opened_vault_creates_a_daily_note_without_an_environment_state() -> Result<()> {
    let (app, root, vault) = app_open()?;
    assert!(vault.can_batch());

    let receipt = vault.daily_note("2026-12-10", &DailySettings::default(), None, true)?;
    assert!(receipt.created);
    assert_eq!(receipt.path, "Daily/2026-12-10.md");
    assert!(root.join(&receipt.path).exists());

    // The journal is in the app's private data, one folder per vault id,
    // never inside the vault.
    let state = batch_state_dir(app.path(), ID)?;
    assert!(state.is_dir());
    assert!(!state.starts_with(&root));
    Ok(())
}

#[test]
fn an_app_opened_vault_creates_an_object_through_the_batch_path() -> Result<()> {
    let (app, root, vault) = app_open()?;
    fs::create_dir_all(root.join(".frostflake"))?;
    fs::write(
        root.join(".frostflake/types.json"),
        r#"{"version":1,"types":[{"name":"Person","folder":"People","template":"Templates/Person.md"}]}"#,
    )?;
    fs::create_dir_all(root.join("Templates"))?;
    fs::write(root.join("Templates/Person.md"), "# {{title}}\n")?;

    let created = vault.create_object(
        "app-object-1",
        "Person",
        "Ada",
        "2026-12-10T09:15:00+01:00",
        &BTreeMap::new(),
    )?;
    assert_eq!(created.path, "People/Ada.md");
    assert!(root.join(&created.path).exists());
    let _ = app;
    Ok(())
}

#[test]
fn an_app_opened_vault_creates_a_drawing_and_a_shared_note() -> Result<()> {
    let (_app, root, vault) = app_open()?;
    create(
        &vault,
        "app-drawing-1",
        "Drawings/Plan.excalidraw.md",
        "{\"type\":\"excalidraw\",\"version\":2,\"source\":\"https://excalidraw.com\",\"elements\":[],\"appState\":{},\"files\":{}}\n",
    )?;
    create(&vault, "app-share-1", "Shared 1.md", "Shared text\n")?;
    assert!(root.join("Drawings/Plan.excalidraw.md").exists());
    assert_eq!(
        fs::read_to_string(root.join("Shared 1.md"))?,
        "Shared text\n"
    );
    Ok(())
}
