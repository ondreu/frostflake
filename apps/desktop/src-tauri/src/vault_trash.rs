//! Moves a vault's folder to the trash of the computer, from the welcome
//! screen. Nothing here deletes: when the system cannot trash the folder, it
//! stays, and so does the vault in the list.

use std::path::{Path, PathBuf};

use crate::{AppConfig, CommandError, Session, failed, forget, sync_setup::SyncFiles};

/// Why the folder may not go, if so. `kept` are folders that must stay: the
/// home folder, the app's own ones and the other vaults.
fn refusal(folder: &Path, kept: &[PathBuf]) -> Option<&'static str> {
    if folder.parent().is_none() || kept.iter().any(|kept| kept.starts_with(folder)) {
        return Some(
            "This folder holds more than the vault: your home folder, another vault or the app's own files. Nothing was moved. Remove the vault from the list, and tidy the folder in your file manager.",
        );
    }
    None
}

fn canonical(path: &Path) -> Result<PathBuf, CommandError> {
    path.canonicalize().map_err(|_| {
        failed(
            "invalid_folder",
            "The vault's folder is not there any more. You can remove the vault from the list.",
        )
    })
}

#[cfg(target_os = "linux")]
fn trash(folder: &Path) -> Result<(), String> {
    use gtk::{gio, prelude::FileExt};
    gio::File::for_path(folder)
        .trash(gio::Cancellable::NONE)
        .map_err(|error| error.to_string())
}

#[cfg(not(target_os = "linux"))]
fn trash(_folder: &Path) -> Result<(), String> {
    Err("not offered on this system".into())
}

/// Whether the welcome screen offers it.
#[tauri::command]
pub fn can_trash_vault() -> bool {
    cfg!(target_os = "linux")
}

#[tauri::command]
pub async fn trash_vault(
    config: tauri::State<'_, AppConfig>,
    session: tauri::State<'_, Session>,
    folder: String,
) -> Result<(), CommandError> {
    let listed = PathBuf::from(&folder);
    let id = config
        .registry
        .id_of(&listed)
        .ok_or_else(|| failed("invalid_folder", "This vault is not in the app's list."))?;
    let real = canonical(&listed)?;
    if listed.is_symlink() {
        return Err(failed(
            "invalid_folder",
            "This vault is a link to another folder. Remove it from the list, and move the folder in your file manager.",
        ));
    }
    if session
        .get()
        .is_some_and(|open| open.path.canonicalize().is_ok_and(|open| open == real))
    {
        return Err(failed("vault_open", "Close the vault first."));
    }
    // A program that syncs it would take the missing files for deleted ones
    // and delete them on the other devices.
    if SyncFiles::for_vault(&config.dir, &id).in_use() {
        return Err(failed(
            "vault_open",
            "Another Frostflake window or program syncs this vault. Close it, then try again.",
        ));
    }
    let mut kept: Vec<PathBuf> = config
        .registry
        .list()
        .into_iter()
        .filter(|vault| vault.id != id)
        .filter_map(|vault| Path::new(&vault.location).canonicalize().ok())
        .collect();
    kept.extend(
        [Some(config.dir.clone()), Some(config.data.clone())]
            .into_iter()
            .chain([std::env::var_os("HOME").map(PathBuf::from)])
            .flatten()
            .filter_map(|path| path.canonicalize().ok()),
    );
    if let Some(reason) = refusal(&real, &kept) {
        return Err(failed("invalid_folder", reason));
    }
    trash(&real).map_err(|error| {
        log_line!("pkm-desktop: a vault could not be moved to the trash: {error}");
        failed(
            "delete_failed",
            "The system could not move the folder to the trash. Nothing was deleted.",
        )
    })?;
    forget(&config.registry, &config.data, &listed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_that_holds_more_than_the_vault_stays() {
        let kept = ["/home/me", "/home/me/Notes/Work", "/home/me/.config/app"].map(PathBuf::from);
        for folder in [
            "/",
            "/home",
            "/home/me",
            "/home/me/Notes",
            "/home/me/Notes/Work",
        ] {
            assert!(refusal(Path::new(folder), &kept).is_some(), "{folder}");
        }
        for folder in [
            "/home/me/Garden",
            "/home/me/Note",
            "/home/me/Notes/Work/Old",
        ] {
            assert!(refusal(Path::new(folder), &kept).is_none(), "{folder}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_folder_goes_to_the_trash_whole() {
        // In the home folder, which has a trash; the temporary folder has none.
        let Some(home) = std::env::var_os("HOME").map(PathBuf::from) else {
            return;
        };
        let name = format!("frostflake-trash-test-{}", std::process::id());
        let folder = home.join(&name);
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("Note.md"), "kept\n").unwrap();
        trash(&folder).unwrap();
        assert!(!folder.exists());
        let data = std::env::var_os("XDG_DATA_HOME")
            .map_or_else(|| home.join(".local/share"), PathBuf::from);
        let trashed = data.join("Trash/files").join(&name);
        assert_eq!(
            std::fs::read_to_string(trashed.join("Note.md")).unwrap(),
            "kept\n"
        );
        std::fs::remove_dir_all(&trashed).unwrap();
        let _ = std::fs::remove_file(data.join(format!("Trash/info/{name}.trashinfo")));
    }
}
