//! Vaults in the app's own storage, for platforms without a folder picker
//! (Android today): `<app data>/vaults/<name>`. The app data folder is
//! private to the app, so opening and deleting a vault must stay inside it;
//! a bare name is resolved there, and an absolute path is accepted only
//! when it lies inside (a vault from an earlier layout, such as the spike's
//! `spike-vault`). Desktop keeps using the system folder picker.

use std::{
    fs, io,
    path::{Component, Path, PathBuf},
};

use serde::{Deserialize, Serialize};

use crate::{Vault, VaultError};

/// Where the app keeps the folder chosen for new vaults, outside every vault.
pub const VAULT_LOCATION_FILE: &str = "vault-location.json";

/// The app-level default for new vaults; `None` means use the documents folder.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub struct VaultLocation {
    pub default_folder: Option<String>,
}

/// The out-of-the-box location: a Frostflake folder in the user's documents.
pub fn default_folder(documents: &Path) -> PathBuf {
    documents.join("Frostflake")
}

/// Reads the saved location. Missing or damaged config means no override;
/// the vaults themselves are never inspected or changed here.
pub fn load_vault_location(config_dir: &Path) -> VaultLocation {
    fs::read(config_dir.join(VAULT_LOCATION_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// Saves a chosen location in the app's config. Relative paths and `..` are
/// refused so a mis-set preference can never point outside the user's folders.
pub fn save_vault_location(config_dir: &Path, folder: &str) -> io::Result<()> {
    validate_vault_folder(folder)?;
    fs::create_dir_all(config_dir)?;
    let json = serde_json::to_vec_pretty(&VaultLocation {
        default_folder: Some(folder.to_owned()),
    })
    .map_err(io::Error::other)?;
    fs::write(config_dir.join(VAULT_LOCATION_FILE), json)?;
    Ok(())
}

/// One absolute folder, with no `.`/`..` segments and no trailing separator.
pub fn validate_vault_folder(folder: &str) -> io::Result<()> {
    let path = Path::new(folder);
    if folder.trim().is_empty()
        || !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::CurDir | Component::ParentDir))
        || path.as_os_str().to_string_lossy().trim() != folder.trim()
    {
        return Err(invalid("choose an absolute folder without . or .."));
    }
    Ok(())
}

/// The folder that holds vaults created on this device.
pub fn vaults_root(app_data: &Path) -> PathBuf {
    app_data.join("vaults")
}

/// The batch journal directory of one vault: a subfolder per vault id in
/// the app's private data, never inside any vault. The caller-planned write
/// path needs an existing directory outside the vault, and two vaults must
/// never share a journal. Created here because opening canonicalizes it.
pub fn batch_state_dir(app_data: &Path, vault_id: &str) -> io::Result<PathBuf> {
    let dir = app_data.join("batch-state").join(vault_name(vault_id)?);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Opens a vault for an app that owns it, with its batch journal in the
/// app's private data. Both the desktop welcome screen and the mobile
/// entry point reach this through the same `switch_to`/`open_vault_at`
/// path, so every write command works without a state variable or a setting
/// inside the vault.
/// Where the search index of one vault is kept (`Vault::keep_index`): in the
/// app's private data, apart from what cannot be made again.
pub fn index_root(app_data: &Path, vault_id: &str) -> PathBuf {
    app_data.join("index").join(folder_of(vault_id))
}

/// The private snapshot directory of one vault, outside every vault root.
/// Desktop, MCP and Android derive it here from the same app-state root.
pub fn snapshot_root(app_data: &Path, vault_id: &str) -> PathBuf {
    app_data.join("snapshots").join(folder_of(vault_id))
}

/// A vault's id as the name of a folder.
fn folder_of(vault_id: &str) -> String {
    let safe: String = vault_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .collect();
    if safe.is_empty() {
        "vault".to_owned()
    } else {
        safe
    }
}

pub fn open_app_vault(root: &Path, app_data: &Path, vault_id: &str) -> Result<Vault, VaultError> {
    let mut vault = Vault::open_with_batch_state(root, batch_state_dir(app_data, vault_id)?)?;
    vault.set_snapshot_root(snapshot_root(app_data, vault_id))?;
    Ok(vault)
}

/// A vault name as one folder name: no separators, no `.`/`..`, not empty.
pub fn vault_name(name: &str) -> io::Result<&str> {
    let name = name.trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
    {
        return Err(invalid(
            "a vault name cannot be empty or contain a path separator",
        ));
    }
    // A folder called so is a removal to finish, and would be deleted at the next start.
    if name.starts_with(LEAVING) {
        return Err(invalid("a vault cannot have that name"));
    }
    Ok(name)
}

/// The folder for a vault created on this device.
pub fn vault_path(app_data: &Path, name: &str) -> io::Result<PathBuf> {
    Ok(vaults_root(app_data).join(vault_name(name)?))
}

/// Resolves a location chosen in the app: a bare name under `vaults/`, or an
/// absolute path inside the app data folder (an older layout, e.g. the
/// spike's `spike-vault`). `..` and paths outside the app data folder are
/// refused. The path need not exist yet.
pub fn vault_location(app_data: &Path, location: &str) -> io::Result<PathBuf> {
    if location.trim().is_empty() {
        return Err(invalid("choose a vault"));
    }
    let raw = Path::new(location);
    if raw
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(invalid("that path is outside the app's storage"));
    }
    let path = if raw.is_absolute() {
        raw.to_path_buf()
    } else {
        vault_path(app_data, location)?
    };
    let root = canonical(app_data);
    let resolved = canonical(&path);
    let vaults = canonical(&vaults_root(app_data));
    if resolved == root || resolved == vaults || !resolved.starts_with(&root) {
        return Err(invalid("that folder is outside the app's storage"));
    }
    Ok(resolved)
}

/// Whether `path` is in the storage an Android phone shares between its apps.
pub fn is_shared_storage(path: &Path) -> bool {
    path.starts_with("/storage") || path.starts_with("/sdcard") || path.starts_with("/mnt")
}

/// A folder of the phone the user chose as a notebook: in the shared storage or
/// on a card, but not all of it, and not the part Android keeps for each app.
pub fn shared_vault_location(location: &str) -> io::Result<PathBuf> {
    let path = Path::new(location);
    let plain = path
        .components()
        .all(|part| matches!(part, Component::RootDir | Component::Normal(_)));
    let inside = path
        .strip_prefix("/storage/emulated")
        .or_else(|_| path.strip_prefix("/storage"))
        .map_err(|_| invalid("that is no folder of this phone"))?;
    match inside.components().nth(1) {
        Some(first) if plain && first.as_os_str() != "Android" => Ok(path.to_path_buf()),
        _ => Err(invalid(
            "choose one folder for the notebook, not the whole storage",
        )),
    }
}

/// What a vault that is being deleted is called, so that it is never half a
/// vault under its own name.
const LEAVING: &str = ".deleting-";

/// Deletes a vault created on this device, for good. Only a direct child of
/// `vaults/` may be removed, so app configuration and unrelated folders
/// cannot be deleted by mistake. A vault with a symbolic link in it stays
/// whole: what the link leads to is not the vault's.
///
/// It loses its name first and at once: a vault that lost only some of its
/// files, because the power went, would look like one whose user deleted
/// them. What such a cut left is deleted by the next call of this or of
/// [`finish_removals`].
pub fn remove_vault(app_data: &Path, location: &Path) -> io::Result<()> {
    let root = canonical(&vaults_root(app_data));
    if fs::symlink_metadata(location)?.is_symlink() {
        return Err(invalid("that folder is a link to another one"));
    }
    let path = canonical(location);
    if path.parent() != Some(root.as_path()) {
        return Err(invalid("that folder is not a vault in the app's storage"));
    }
    refuse_links(&path)?;
    let leaving = (0..)
        .map(|count| root.join(format!("{LEAVING}{count}")))
        .find(|name| fs::symlink_metadata(name).is_err())
        .expect("numbers do not run out");
    fs::rename(&path, &leaving)?;
    finish_removals(app_data)
}

/// Deletes what is left of vaults whose removal was cut short.
pub fn finish_removals(app_data: &Path) -> io::Result<()> {
    let entries = match fs::read_dir(vaults_root(app_data)) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        entries => entries?,
    };
    for entry in entries {
        let entry = entry?;
        let leaving = entry
            .file_name()
            .to_str()
            .and_then(|name| name.strip_prefix(LEAVING))
            .is_some_and(|count| count.parse::<u64>().is_ok());
        if leaving && entry.file_type()?.is_dir() {
            refuse_links(&entry.path())?;
            // Goes into no link, also if one appeared since.
            fs::remove_dir_all(entry.path())?;
        }
    }
    Ok(())
}

fn refuse_links(folder: &Path) -> io::Result<()> {
    for entry in fs::read_dir(folder)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        if kind.is_symlink() {
            return Err(invalid(
                "a symbolic link in the vault leads out of it, so nothing was deleted",
            ));
        }
        if kind.is_dir() {
            refuse_links(&entry.path())?;
        }
    }
    Ok(())
}

fn canonical(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn a_notebook_in_shared_storage_is_one_folder_of_the_users() {
        for good in [
            "/storage/emulated/0/Documents/Notes",
            "/storage/emulated/0/Notes",
            "/storage/1A2B-3C4D/Notes",
        ] {
            assert_eq!(shared_vault_location(good).unwrap(), Path::new(good));
            assert!(is_shared_storage(Path::new(good)));
        }
        for bad in [
            "/storage/emulated/0",
            "/storage/1A2B-3C4D/",
            "/storage",
            "/storage/emulated/0/Android/data/x",
            "/storage/emulated/0/Notes/../../x",
            "/data/data/x",
            "Notes",
            "",
        ] {
            assert!(shared_vault_location(bad).is_err(), "{bad}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_vault_with_a_link_in_it_stays_whole_and_so_does_what_it_leads_to() {
        use std::os::unix::fs::symlink;
        let app = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("mine.md"), "mine").unwrap();
        let vault = vaults_root(app.path()).join("Garden");
        fs::create_dir_all(vault.join("deep")).unwrap();
        fs::write(vault.join("Note.md"), "note").unwrap();
        symlink(outside.path(), vault.join("deep/out")).unwrap();
        assert!(remove_vault(app.path(), &vault).is_err());
        assert!(vault.join("Note.md").exists());
        assert!(outside.path().join("mine.md").exists());
        // A vault that is a link itself, to another vault or out of the app.
        fs::remove_file(vault.join("deep/out")).unwrap();
        for target in [vault.as_path(), outside.path()] {
            let link = vaults_root(app.path()).join("Link");
            symlink(target, &link).unwrap();
            assert!(remove_vault(app.path(), &link).is_err());
            fs::remove_file(link).unwrap();
        }
        assert!(vault.join("Note.md").exists());
        remove_vault(app.path(), &vault).unwrap();
        assert!(!vault.exists());
        assert!(outside.path().join("mine.md").exists());
    }

    /// The app was ended in the middle: the vault is gone under its name,
    /// and what is left goes at the next start.
    #[test]
    fn a_removal_that_was_cut_short_is_finished_later() {
        let app = tempfile::tempdir().unwrap();
        let root = vaults_root(app.path());
        for folder in [
            ".deleting-0/notes",
            "Garden",
            ".deleting-mine",
            ".deleting-1",
        ] {
            fs::create_dir_all(root.join(folder)).unwrap();
            fs::write(root.join(folder).join("Note.md"), "note").unwrap();
        }
        finish_removals(app.path()).unwrap();
        assert!(!root.join(".deleting-0").exists() && !root.join(".deleting-1").exists());
        assert!(root.join("Garden/Note.md").exists());
        assert!(root.join(".deleting-mine/Note.md").exists());
        remove_vault(app.path(), &root.join("Garden")).unwrap();
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        finish_removals(&app.path().join("none")).unwrap();
    }

    #[test]
    fn new_vaults_default_to_a_folder_in_documents() {
        assert_eq!(
            default_folder(Path::new("/home/ondreu/Documents")),
            Path::new("/home/ondreu/Documents/Frostflake")
        );
        assert_eq!(
            load_vault_location(Path::new("/no/such/config")),
            VaultLocation::default()
        );
    }

    #[test]
    fn the_chosen_default_folder_round_trips_without_touching_vaults() {
        let config = tempfile::tempdir().unwrap();
        let vaults = tempfile::tempdir().unwrap();
        fs::write(vaults.path().join("note.md"), "keep me").unwrap();
        save_vault_location(config.path(), vaults.path().to_str().unwrap()).unwrap();
        assert_eq!(
            load_vault_location(config.path()).default_folder.as_deref(),
            Some(vaults.path().to_str().unwrap())
        );
        assert_eq!(
            fs::read_to_string(vaults.path().join("note.md")).unwrap(),
            "keep me"
        );
        fs::write(config.path().join(VAULT_LOCATION_FILE), "{broken").unwrap();
        assert_eq!(load_vault_location(config.path()), VaultLocation::default());
    }

    #[test]
    fn an_unsafe_default_folder_is_refused() {
        let config = tempfile::tempdir().unwrap();
        for folder in ["", "Notes", "../outside", "/home/../etc", "relative/../x"] {
            assert!(
                save_vault_location(config.path(), folder).is_err(),
                "{folder:?}"
            );
        }
        assert!(!config.path().join(VAULT_LOCATION_FILE).exists());
    }

    #[test]
    fn batch_state_is_outside_every_vault_and_separate_per_id() {
        let app = tempfile::tempdir().unwrap();
        let vault = vault_path(app.path(), "Notes").unwrap();
        fs::create_dir_all(&vault).unwrap();
        let first = super::batch_state_dir(app.path(), "id-one").unwrap();
        let second = super::batch_state_dir(app.path(), "id-two").unwrap();
        assert!(first.is_dir());
        assert!(second.is_dir());
        assert_ne!(first, second);
        assert!(!first.starts_with(&vault));
        assert!(!second.starts_with(&vault));
        assert!(first.starts_with(app.path()));
        assert!(super::batch_state_dir(app.path(), "../escape").is_err());
    }

    #[test]
    fn names_are_single_folder_names() {
        for name in ["Notes", "Můj vault", "a-b_1", "  Notes  "] {
            assert!(vault_name(name).is_ok(), "{name:?}");
        }
        for name in ["", "   ", ".", "..", "a/b", "a\\b", "a\0b", ".deleting-0"] {
            assert!(vault_name(name).is_err(), "{name:?}");
        }
    }

    #[test]
    fn a_bare_name_resolves_under_vaults() {
        let app = tempfile::tempdir().unwrap();
        assert_eq!(
            vault_path(app.path(), "Notes").unwrap(),
            app.path().join("vaults/Notes")
        );
        assert_eq!(vaults_root(app.path()), app.path().join("vaults"));
    }

    #[test]
    fn locations_stay_inside_the_app_data_folder() {
        let app = tempfile::tempdir().unwrap();
        let notes = app.path().join("vaults/Notes");
        fs::create_dir_all(&notes).unwrap();
        let resolved = fs::canonicalize(&notes).unwrap();
        assert_eq!(vault_location(app.path(), "Notes").unwrap(), resolved);
        assert_eq!(
            vault_location(app.path(), notes.to_str().unwrap()).unwrap(),
            resolved
        );
        // An older layout directly under the app data folder still opens
        // when its absolute path is in the registry.
        let legacy = app.path().join("spike-vault");
        fs::create_dir_all(&legacy).unwrap();
        assert_eq!(
            vault_location(app.path(), legacy.to_str().unwrap()).unwrap(),
            fs::canonicalize(&legacy).unwrap()
        );
        // Escapes and the app data folder itself are refused.
        assert!(vault_location(app.path(), "../outside").is_err());
        assert!(vault_location(app.path(), app.path().to_str().unwrap()).is_err());
        assert!(vault_location(app.path(), app.path().join("vaults").to_str().unwrap()).is_err());
        assert!(vault_location(app.path(), "/etc").is_err());
        assert!(vault_location(app.path(), "a/b").is_err());
    }

    #[test]
    fn removal_is_confined_to_vaults_under_the_app_data_folder() {
        let app = tempfile::tempdir().unwrap();
        let vault = app.path().join("vaults/Notes");
        fs::create_dir_all(vault.join("Inbox")).unwrap();
        fs::write(vault.join("Inbox/a.md"), "a").unwrap();
        remove_vault(app.path(), &vault).unwrap();
        assert!(!vault.exists());
        // A folder directly in app data is not a vault this app created.
        let legacy = app.path().join("spike-vault");
        fs::create_dir_all(&legacy).unwrap();
        assert!(remove_vault(app.path(), &legacy).is_err());
        // Neither is the app data folder or a nested folder.
        assert!(remove_vault(app.path(), app.path()).is_err());
        let nested = app.path().join("vaults/Notes/Inbox");
        fs::create_dir_all(&nested).unwrap();
        assert!(remove_vault(app.path(), &nested).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_app_data_folder_is_refused() {
        let app = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir_all(app.path().join("vaults")).unwrap();
        std::os::unix::fs::symlink(outside.path(), app.path().join("vaults/Link")).unwrap();
        assert!(vault_location(app.path(), "Link").is_err());
    }
}
