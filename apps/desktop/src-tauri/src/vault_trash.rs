//! Removes a vault with its folder, from the welcome screen. On a computer
//! the folder goes to the system's trash, and nothing here deletes: when the
//! system cannot trash the folder, it stays, and so does the vault in the
//! list. A phone has no trash for folders, so there the vault, which lives in
//! the app's own storage, is deleted for good.

use std::path::{Path, PathBuf};

use crate::{AppConfig, CommandError, Session, failed, forget, sync_setup::SyncFiles};

/// Why the folder may not go, if so. `kept` are folders that must stay: the
/// home folder and the app's own ones. `vaults` are the other vaults: one of
/// them around this folder would sync the missing files as deleted ones.
pub(crate) fn refusal(folder: &Path, kept: &[PathBuf], vaults: &[PathBuf]) -> Option<&'static str> {
    if vaults.iter().any(|vault| folder.starts_with(vault)) {
        return Some(
            "This folder is a part of another vault, which would delete its notes on your other devices too. Nothing was moved. Remove the vault from the list instead.",
        );
    }
    if folder.parent().is_none()
        || kept
            .iter()
            .chain(vaults)
            .any(|kept| kept.starts_with(folder))
    {
        return Some(
            "This folder holds more than the vault: your home folder, another vault or the app's own files. Nothing was moved. Remove the vault from the list, and tidy the folder in your file manager.",
        );
    }
    None
}

/// The folders that must stay, and the vaults other than `id`.
pub(crate) fn around(config: &AppConfig, id: &str) -> (Vec<PathBuf>, Vec<PathBuf>) {
    let vaults = config
        .registry
        .list()
        .into_iter()
        .filter(|vault| vault.id != id)
        .filter_map(|vault| Path::new(&vault.location).canonicalize().ok())
        .collect();
    let kept = [
        Some(config.dir.clone()),
        Some(config.data.clone()),
        std::env::var_os("HOME").map(PathBuf::from),
        std::env::var_os("USERPROFILE").map(PathBuf::from),
    ]
    .into_iter()
    .flatten()
    .filter_map(|path| path.canonicalize().ok())
    .collect();
    (kept, vaults)
}

pub(crate) fn canonical(path: &Path) -> Result<PathBuf, CommandError> {
    path.canonicalize().map_err(|_| {
        failed(
            "invalid_folder",
            "The vault's folder is not there any more. You can remove the vault from the list.",
        )
    })
}

/// Takes the folder away: to the trash, or for good on a phone.
fn take_away(config: &AppConfig, folder: &Path) -> Result<(), CommandError> {
    #[cfg(not(mobile))]
    let (done, message) = {
        let _ = config;
        (
            crate::system_trash::trash(folder),
            "The system could not move the folder to the trash. Nothing was deleted.",
        )
    };
    #[cfg(mobile)]
    let vault = pkm_vault_fs::vault_id(folder);
    #[cfg(mobile)]
    let (done, message) = (
        pkm_vault_fs::remove_vault(&config.data, folder).map_err(|error| error.to_string()),
        "The vault could not be deleted. If it holds a link to another folder, nothing was deleted.",
    );
    done.map_err(|error| {
        log_line!("pkm-desktop: a vault could not be taken away: {error}");
        failed("delete_failed", message)
    })?;
    #[cfg(mobile)]
    crate::recordings::forget(&config.data, &vault);
    Ok(())
}

/// Whether the welcome screen offers the trash of the computer.
#[tauri::command]
pub fn can_trash_vault() -> bool {
    cfg!(not(mobile))
}

#[tauri::command]
pub async fn trash_vault(
    config: tauri::State<'_, AppConfig>,
    session: tauri::State<'_, Session>,
    folder: String,
) -> Result<(), CommandError> {
    let listed = PathBuf::from(&folder);
    let known = config.registry.id_of(&listed).and_then(|id| {
        let mut list = config.registry.list().into_iter();
        list.find(|vault| vault.id == id)
    });
    let known =
        known.ok_or_else(|| failed("invalid_folder", "This vault is not in the app's list."))?;
    // As the list spells it: once the folder is gone, no other spelling is found there.
    let (id, listed) = (known.id, PathBuf::from(known.location));
    // Its folder went another way, or a removal was cut short after it.
    #[cfg(mobile)]
    if !listed.exists() && !listed.is_symlink() {
        return forget(&config.registry, &config.data, &listed);
    }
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
    // The lock is held until the folder is gone and the vault is off the list;
    // what older versions hold is asked for too.
    let files = SyncFiles::for_vault(&config.dir, &id);
    let _way = crate::background_sync::take_way(&files)?;
    if files.in_use() {
        return Err(failed(
            "vault_open",
            "Another Frostflake window or program syncs this vault. Close it, then try again.",
        ));
    }
    let (kept, vaults) = around(&config, &id);
    if let Some(reason) = refusal(&real, &kept, &vaults) {
        return Err(failed("invalid_folder", reason));
    }
    // A window that still has the vault open must not start sync on a folder
    // that is gone.
    let before = files.active();
    files.choose(None)?;
    if let Err(error) = take_away(&config, &real) {
        // Not when it is gone in part: its missing files would be taken for
        // deleted ones.
        if real.exists() && files.choose(before).is_err() {
            log_line!("pkm-desktop: sync of a vault that stayed is off now");
        }
        return Err(error);
    }
    forget(&config.registry, &config.data, &listed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_that_holds_more_than_the_vault_stays() {
        let kept = ["/home/me", "/home/me/.config/app"].map(PathBuf::from);
        let vaults = ["/home/me/Notes/Work"].map(PathBuf::from);
        for folder in [
            "/",
            "/home",
            "/home/me",
            "/home/me/Notes",
            "/home/me/Notes/Work",
            "/home/me/Notes/Work/Old",
        ] {
            assert!(
                refusal(Path::new(folder), &kept, &vaults).is_some(),
                "{folder}"
            );
        }
        for folder in ["/home/me/Garden", "/home/me/Note", "/home/me/Notes/Works"] {
            assert!(
                refusal(Path::new(folder), &kept, &vaults).is_none(),
                "{folder}"
            );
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
        crate::system_trash::trash(&folder).unwrap();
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

    /// The recycle bin holds folders under names of its own, so this looks
    /// only at what must not happen: an error, or a folder that stays.
    #[cfg(any(windows, target_os = "macos"))]
    #[test]
    fn the_folder_goes_to_the_trash() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir
            .path()
            .canonicalize()
            .unwrap()
            .join(format!("frostflake-trash-test-{}", std::process::id()));
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("Note.md"), "kept\n").unwrap();
        let beside = dir.path().join("Beside.md");
        std::fs::write(&beside, "stays\n").unwrap();
        crate::system_trash::trash(&folder).unwrap();
        assert!(!folder.exists() && beside.exists());
        assert!(crate::system_trash::trash(&folder).is_err(), "it is gone");
    }
}
