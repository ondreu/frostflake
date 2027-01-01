//! Gives a vault another name, and its folder too. The app keeps some things by
//! where a vault is; they go with it. Nothing inside the folder is touched, and
//! when the folder cannot be renamed, nothing has changed.

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

use crate::{
    AppConfig, CommandError, Session, backup_settings, close_open, drafts, failed,
    sync_setup::SyncFiles,
    vault_trash::{around, canonical, refusal},
    vaults::Registry,
};

/// The name as a folder can have it on every system the vault may be synced to.
fn plain(name: &str) -> Result<&str, CommandError> {
    let name = name.trim();
    let stem = name.split('.').next().unwrap_or_default().to_uppercase();
    let reserved = matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|last: char| last.is_ascii_digit()));
    if name.is_empty()
        || name.len() > 200
        || name.starts_with('.')
        || name.ends_with('.')
        || name.contains(|c: char| c.is_control() || "/\\:*?\"<>|".contains(c))
        || reserved
        || pkm_vault_fs::vault_name(name).is_err()
    {
        return Err(failed(
            "invalid_name",
            "A folder cannot have that name. Use one without / \\ : * ? \" < > | and without a dot at the start or the end.",
        ));
    }
    Ok(name)
}

/// Where the vault will be. Another thing of that name stays as it is.
fn place(real: &Path, name: &str) -> Result<PathBuf, CommandError> {
    let to = real
        .parent()
        .ok_or_else(|| failed("invalid_folder", "This folder cannot be renamed."))?
        .join(name);
    // The same folder where only the letter case differs.
    if to.symlink_metadata().is_ok() && to.canonicalize().ok().as_deref() != Some(real) {
        return Err(failed(
            "name_taken",
            "There is already a file or folder with that name beside this vault. Choose another name.",
        ));
    }
    Ok(to)
}

/// The folder gets its name and the list says so, or both stay as they were.
pub(crate) fn rename(
    registry: &Registry,
    id: &str,
    real: &Path,
    to: &Path,
    name: &str,
) -> io::Result<()> {
    if real != to {
        // Windows refuses while the last readers let go of their files.
        let mut tries = 0;
        while let Err(error) = fs::rename(real, to) {
            tries += 1;
            if !cfg!(windows) || tries == 20 {
                return Err(error);
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    registry.rename(id, name, to).inspect_err(|_| {
        if real != to && fs::rename(to, real).is_err() {
            log_line!("pkm-desktop: a renamed vault is not in the list under its new folder");
        }
    })
}

/// Renames the vault in `folder` and returns where it is now. When it is open,
/// it is closed first; the page opens it again.
#[tauri::command]
pub async fn rename_vault(
    config: tauri::State<'_, AppConfig>,
    session: tauri::State<'_, Session>,
    folder: String,
    name: String,
) -> Result<String, CommandError> {
    let listed = PathBuf::from(&folder);
    let name = plain(&name)?;
    let id = config
        .registry
        .id_of(&listed)
        .ok_or_else(|| failed("invalid_folder", "This vault is not in the app's list."))?;
    let real = canonical(&listed)?;
    if listed.is_symlink() {
        return Err(failed(
            "invalid_folder",
            "This vault is a link to another folder. Rename that folder in your file manager.",
        ));
    }
    if config
        .registry
        .list()
        .iter()
        .any(|vault| vault.id != id && vault.name == name)
    {
        return Err(failed(
            "name_taken",
            "Another vault has that name. Choose another one.",
        ));
    }
    let to = place(&real, name)?;
    if real != to {
        let (kept, vaults) = around(&config, &id);
        if refusal(&real, &kept, &vaults).is_some() {
            return Err(failed(
                "invalid_folder",
                "This folder is a part of another vault, or it holds one, your home folder or the app's own files. It cannot be renamed here.",
            ));
        }
    }
    if session
        .get()
        .is_some_and(|open| open.path.canonicalize().is_ok_and(|open| open == real))
    {
        close_open(&session).await?;
    }
    // Held until it is done: a program that syncs the vault would take the
    // missing folder for deleted files.
    let files = SyncFiles::for_vault(&config.dir, &id);
    let _way = crate::background_sync::take_way(&files)?;
    if files.in_use() {
        return Err(failed(
            "vault_open",
            "Another Frostflake window or program syncs this vault. Close it, then try again.",
        ));
    }
    let before = pkm_vault_fs::vault_id(&real);
    rename(&config.registry, &id, &real, &to, name).map_err(|error| {
        log_line!("pkm-desktop: a vault could not be renamed: {error}");
        failed(
            "rename_failed",
            "The system did not let the folder be renamed, so nothing has changed. A program may be using it.",
        )
    })?;
    let after = pkm_vault_fs::vault_id(&to);
    // The vault is renamed by now; what cannot follow is only said in the log.
    let moved = [
        ("drafts", drafts::follow(&config.data, &before, &after)),
        (
            "backup settings",
            backup_settings::follow(&config.dir, &before, &after),
        ),
        (
            "recordings",
            crate::recordings::follow(&config.data, &before, &after),
        ),
        ("agents", agents(&real, &to)),
    ];
    for (what, moved) in moved {
        if let Err(error) = moved {
            log_line!("pkm-desktop: {what} did not follow a renamed vault: {error}");
        }
    }
    Ok(to.display().to_string())
}

#[cfg(target_os = "android")]
fn agents(_: &Path, _: &Path) -> io::Result<()> {
    Ok(())
}

/// The agents, and what the MCP server keeps for this vault.
#[cfg(not(target_os = "android"))]
fn agents(old: &Path, new: &Path) -> io::Result<()> {
    let id = |path: &Path| pkm_vault_fs::vault_id(path);
    if let (Some(from), Some(to)) = (
        pkm_vault_fs::default_profile_path(old),
        pkm_vault_fs::default_profile_path(new),
    ) && from != to
        && from.is_file()
        && !to.exists()
    {
        fs::rename(from, to)?;
    }
    let Some(data) = pkm_mcp::data_dir() else {
        return Ok(());
    };
    let changes = data.join("mcp").join("batch-state");
    let (from, to) = (changes.join(id(old)), changes.join(id(new)));
    if from != to && from.is_dir() && !to.exists() {
        fs::rename(from, to)?;
    }
    pkm_agents::Registry::follow(&data, old, new)
        .map_err(|error| io::Error::other(error.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{backup_settings::BackupSettings, vaults::VaultKind};

    #[test]
    fn a_name_no_folder_can_have_is_refused() {
        for name in [
            "", " ", ".", "..", ".hidden", "a/b", "a\\b", "a:b", "end.", "CON", "com1.txt", "a\nb",
        ] {
            assert!(plain(name).is_err(), "{name:?}");
        }
        for name in ["Zápisky", " My notes ", "Comet", "v1.2"] {
            assert_eq!(plain(name).ok(), Some(name.trim()));
        }
    }

    #[test]
    fn the_folder_and_the_list_get_the_name_together() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let config = root.join("config");
        let registry = Registry::new(config.clone());
        let old = root.join("Notes");
        fs::create_dir(&old).unwrap();
        fs::write(old.join("A.md"), "a\n").unwrap();
        fs::create_dir(root.join("Taken")).unwrap();
        let known = registry.remember(&old, "Notes", VaultKind::App).unwrap();

        assert!(place(&old, "Taken").is_err());
        let to = place(&old, "Garden").ok().unwrap();
        rename(&registry, &known.id, &old, &to, "Garden").unwrap();
        assert_eq!(fs::read_to_string(to.join("A.md")).unwrap(), "a\n");
        assert!(!old.exists());
        let now = registry.list().remove(0);
        assert_eq!(
            (&now.id, now.name.as_str(), &now.location, now.writable),
            (&known.id, "Garden", &to, true)
        );

        // The list cannot be saved: the folder has its old name again.
        let other = place(&to, "Meadow").ok().unwrap();
        assert!(rename(&registry, "nobody", &to, &other, "Meadow").is_err());
        assert!(to.join("A.md").is_file() && !other.exists());
    }

    #[test]
    fn drafts_and_backups_are_found_under_the_new_folder() {
        let dir = tempfile::tempdir().unwrap();
        let drafts = dir.path().join("drafts");
        fs::create_dir_all(drafts.join("old")).unwrap();
        fs::write(drafts.join("old/x.json"), "{}").unwrap();
        fs::create_dir_all(drafts.join("new")).unwrap();
        fs::write(drafts.join("new/y.json"), "{}").unwrap();
        drafts::follow(dir.path(), "old", "new").unwrap();
        assert!(drafts.join("new/x.json").is_file() && !drafts.join("new/y.json").exists());
        assert!(
            drafts.join("new.old1/y.json").is_file(),
            "what another vault left there is kept"
        );

        let settings = BackupSettings {
            enabled: true,
            folder: "/backups".into(),
            keep: 3,
            ..BackupSettings::default()
        };
        backup_settings::save(dir.path(), "old", &settings).unwrap();
        backup_settings::follow(dir.path(), "old", "new").unwrap();
        backup_settings::follow(dir.path(), "new", "newer").unwrap();
        let found = backup_settings::load(dir.path(), "newer");
        assert!(found.enabled && found.keep == 3);
        assert_eq!(
            found.mark("newer"),
            "old",
            "the older backups are still its own"
        );
        assert!(!backup_settings::load(dir.path(), "old").enabled);
    }
}
