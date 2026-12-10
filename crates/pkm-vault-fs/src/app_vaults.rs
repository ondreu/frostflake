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

/// The folder that holds vaults created on this device.
pub fn vaults_root(app_data: &Path) -> PathBuf {
    app_data.join("vaults")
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

/// Deletes a vault created on this device. Only a direct child of
/// `vaults/` may be removed, so app configuration and unrelated folders
/// cannot be deleted by mistake.
pub fn remove_vault(app_data: &Path, location: &Path) -> io::Result<()> {
    let root = canonical(&vaults_root(app_data));
    let path = canonical(location);
    if path.parent() != Some(root.as_path()) {
        return Err(invalid("that folder is not a vault in the app's storage"));
    }
    fs::remove_dir_all(path)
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

    #[test]
    fn names_are_single_folder_names() {
        for name in ["Notes", "Můj vault", "a-b_1", "  Notes  "] {
            assert!(vault_name(name).is_ok(), "{name:?}");
        }
        for name in ["", "   ", ".", "..", "a/b", "a\\b", "a\0b"] {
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
