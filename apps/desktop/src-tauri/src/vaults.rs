//! The vaults this app knows, kept in app configuration outside every vault
//! (`vaults.json`): a stable ID, a name, where the vault is, whether the app
//! made it (provenance), and whether the app may write it (permission, kept
//! apart so a later "allow editing this folder" switch needs no migration).
//! A vault the app created is writable; a folder opened from elsewhere (an
//! Obsidian vault, say) is external and read-only. The same shape serves web
//! (an OPFS key as the location) and Android (a content URI) later.

use std::{
    fs, io,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};

pub const FILE: &str = "vaults.json";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VaultKind {
    /// Created by this app: writable.
    App,
    /// Opened from elsewhere: read-only.
    External,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KnownVault {
    /// Random, made when the vault is first known; never derived from where
    /// the vault is, so a moved vault or a web or Android vault keeps it.
    pub id: String,
    pub name: String,
    pub kind: VaultKind,
    pub writable: bool,
    /// Unix seconds.
    pub last_opened: u64,
    /// Where it is: a folder path on desktop.
    pub location: PathBuf,
}

/// `vaults.json` in the app's configuration folder.
pub struct Registry {
    dir: PathBuf,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs())
}

/// 16 random bytes in hex.
fn new_id() -> io::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|error| io::Error::other(error.to_string()))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// The folder's own name, as a vault name.
pub fn folder_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "Vault".into())
}

impl Registry {
    pub fn new(dir: PathBuf) -> Self {
        Self { dir }
    }

    /// Known vaults, the most recently opened first. A missing or damaged
    /// file reads as none: the vaults themselves are untouched.
    pub fn list(&self) -> Vec<KnownVault> {
        let mut vaults: Vec<KnownVault> = fs::read(self.dir.join(FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        vaults.sort_by_key(|vault| std::cmp::Reverse(vault.last_opened));
        vaults
    }

    /// Records that `path` was opened now, adding it when new (writable when
    /// the app made it). An existing entry keeps its ID, kind, and
    /// permission, so an app vault stays writable.
    pub fn remember(&self, path: &Path, name: &str, kind: VaultKind) -> io::Result<KnownVault> {
        // One folder is one vault whichever spelling of its path reaches it:
        // on Android /data/user/0/... and /data/data/... are the same folder.
        // Resolve links before comparing and before saving the location, so
        // an older entry is found instead of being added again.
        let path = canonical(path);
        let mut vaults = self.list();
        let entry = match vaults
            .iter_mut()
            .find(|vault| canonical(&vault.location) == path)
        {
            Some(known) => {
                known.last_opened = now();
                known.clone()
            }
            None => {
                let known = KnownVault {
                    id: new_id()?,
                    name: name.to_owned(),
                    kind,
                    writable: kind == VaultKind::App,
                    last_opened: now(),
                    location: path.clone(),
                };
                vaults.push(known.clone());
                known
            }
        };
        self.save(&vaults)?;
        Ok(entry)
    }

    /// Whether the vault at `path`, however it is spelled, may be edited;
    /// `None` when it is not in the list.
    pub fn writable(&self, path: &Path) -> Option<bool> {
        let path = canonical(path);
        self.list()
            .iter()
            .find(|vault| canonical(&vault.location) == path)
            .map(|vault| vault.writable)
    }

    /// Sets whether this app may edit the vault at `path`, and returns the
    /// updated entry: the user's "allow editing" confirmation for an
    /// external vault, or its revocation. Only the permission changes;
    /// the vault keeps its ID, kind, name, and place in the list order.
    /// An unknown path is an error, never a new entry.
    pub fn set_writable(&self, path: &Path, writable: bool) -> io::Result<KnownVault> {
        let path = canonical(path);
        let mut vaults = self.list();
        let entry = vaults
            .iter_mut()
            .find(|vault| canonical(&vault.location) == path)
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, "that vault is not in the list")
            })?;
        entry.writable = writable;
        let known = entry.clone();
        self.save(&vaults)?;
        Ok(known)
    }

    /// The vault with this ID is called `name` now and is at `location`.
    pub fn rename(&self, id: &str, name: &str, location: &Path) -> io::Result<()> {
        let mut vaults = self.list();
        let entry = vaults
            .iter_mut()
            .find(|vault| vault.id == id)
            .ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, "that vault is not in the list")
            })?;
        name.clone_into(&mut entry.name);
        entry.location = location.to_path_buf();
        self.save(&vaults)
    }

    /// The ID of the vault at `path`, however it is spelled.
    pub fn id_of(&self, path: &Path) -> Option<String> {
        let path = canonical(path);
        self.list()
            .into_iter()
            .find(|vault| canonical(&vault.location) == path)
            .map(|vault| vault.id)
    }

    /// Forgets `path` (the folder itself is not touched).
    pub fn forget(&self, path: &Path) -> io::Result<()> {
        let path = canonical(path);
        let vaults: Vec<KnownVault> = self
            .list()
            .into_iter()
            .filter(|v| canonical(&v.location) != path)
            .collect();
        self.save(&vaults)
    }

    fn save(&self, vaults: &[KnownVault]) -> io::Result<()> {
        let bytes = serde_json::to_vec_pretty(vaults).map_err(io::Error::other)?;
        // Written beside, synced, then renamed over: a crash leaves the old
        // list, and a failed save leaves no staged file behind.
        crate::durable_file::write_file_durably(&self.dir.join(FILE), &bytes, None)
    }
}

/// The path with every symlink resolved; a path that no longer exists stays
/// as given, so a stale entry still matches its own spelling.
fn canonical(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// Makes `folder` ready to be a new vault: created when missing, refused
/// when it holds anything (a new vault never takes over existing files).
pub fn prepare_new(folder: &Path) -> io::Result<()> {
    if folder.exists() {
        if fs::read_dir(folder)?.next().is_some() {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "this folder is not empty; choose an empty folder for a new vault, or open it instead",
            ));
        }
        return Ok(());
    }
    fs::create_dir_all(folder)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vaults_are_remembered_with_their_kind_and_order() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Registry::new(dir.path().join("config"));
        assert!(registry.list().is_empty());
        let notes = dir.path().join("Notes");
        let obsidian = dir.path().join("Obsidian");
        registry.remember(&notes, "Notes", VaultKind::App).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(1100));
        registry
            .remember(&obsidian, "Obsidian", VaultKind::External)
            .unwrap();
        let names: Vec<String> = registry.list().into_iter().map(|v| v.name).collect();
        assert_eq!(names, ["Obsidian", "Notes"]);
        let first = registry.list();
        assert_eq!(
            (first[0].kind, first[0].writable),
            (VaultKind::External, false)
        );
        assert_eq!((first[1].kind, first[1].writable), (VaultKind::App, true));
        assert_eq!(first[1].id.len(), 32);
        assert_ne!(first[0].id, first[1].id);
        // Opening again keeps the ID, kind, and permission: an app vault
        // never becomes external.
        let again = registry
            .remember(&notes, "Other", VaultKind::External)
            .unwrap();
        assert_eq!(
            (
                again.name.as_str(),
                again.kind,
                again.writable,
                again.id.as_str()
            ),
            ("Notes", VaultKind::App, true, first[1].id.as_str())
        );
        registry.forget(&obsidian).unwrap();
        assert_eq!(registry.list().len(), 1);
        // A damaged file reads as no vaults and is replaced on the next save.
        fs::write(dir.path().join("config").join(FILE), "{").unwrap();
        assert!(registry.list().is_empty());
    }

    #[test]
    fn editing_permission_is_per_vault_and_survives_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let external = dir.path().join("External");
        let app = dir.path().join("App");
        fs::create_dir_all(&external).unwrap();
        fs::create_dir_all(&app).unwrap();
        let config = dir.path().join("config");
        Registry::new(config.clone())
            .remember(&external, "External", VaultKind::External)
            .unwrap();
        Registry::new(config.clone())
            .remember(&app, "App", VaultKind::App)
            .unwrap();

        // Allowing editing flips only that vault, and a fresh registry over
        // the same folder (the next app start) reads it back.
        Registry::new(config.clone())
            .set_writable(&external, true)
            .unwrap();
        let reloaded = Registry::new(config.clone()).list();
        let by_name = |name: &str| reloaded.iter().find(|v| v.name == name).unwrap();
        assert!(by_name("External").writable);
        assert!(by_name("App").writable);

        // Reopening the vault keeps the permission; revoking works too and
        // leaves the other vault untouched.
        Registry::new(config.clone())
            .remember(&external, "External", VaultKind::External)
            .unwrap();
        Registry::new(config.clone())
            .set_writable(&external, false)
            .unwrap();
        let reloaded = Registry::new(config.clone()).list();
        let by_name = |name: &str| reloaded.iter().find(|v| v.name == name).unwrap();
        assert!(!by_name("External").writable);
        assert!(by_name("App").writable);

        // A path the registry does not know is refused, never added.
        assert!(
            Registry::new(config.clone())
                .set_writable(&dir.path().join("Unknown"), true)
                .is_err()
        );
    }

    #[cfg(unix)]
    #[test]
    fn one_folder_through_two_path_spellings_keeps_one_entry() {
        use std::os::unix::fs::symlink;

        // Android reaches the app's folder as /data/user/0/... and as
        // /data/data/..., one a symlink to the other. One folder must stay
        // one vault with one ID whichever spelling opens it.
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real/vaults/Verify");
        fs::create_dir_all(&real).unwrap();
        symlink(dir.path().join("real"), dir.path().join("linked")).unwrap();

        let registry = Registry::new(dir.path().join("config"));
        let created = registry
            .remember(
                &dir.path().join("real/vaults/Verify"),
                "Verify",
                VaultKind::App,
            )
            .unwrap();
        let opened = registry
            .remember(
                &dir.path().join("linked/vaults/Verify"),
                "Verify",
                VaultKind::App,
            )
            .unwrap();
        assert_eq!(created.id, opened.id);
        assert_eq!(registry.list().len(), 1);
        // Either spelling is a folder the person has already been asked about.
        for known in ["real/vaults/Verify", "linked/vaults/Verify"] {
            assert_eq!(registry.writable(&dir.path().join(known)), Some(true));
        }
        assert_eq!(registry.writable(&dir.path().join("real/vaults")), None);
    }

    #[test]
    fn a_failed_save_leaves_no_staged_file_behind() {
        let dir = tempfile::tempdir().unwrap();
        let config = dir.path().join("config");
        fs::create_dir_all(&config).unwrap();
        // The rename target is a folder, so the rename fails; the staged
        // bytes must not be left behind as a torn `.tmp` file.
        fs::create_dir(config.join(FILE)).unwrap();
        let registry = Registry::new(config.clone());
        assert!(registry.save(&[]).is_err());
        let leftovers: Vec<String> = fs::read_dir(&config)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".tmp"))
            .collect();
        assert!(
            leftovers.is_empty(),
            "staged files left behind: {leftovers:?}"
        );
    }

    #[test]
    fn a_new_vault_needs_an_empty_or_missing_folder() {
        let dir = tempfile::tempdir().unwrap();
        prepare_new(&dir.path().join("New/Vault")).unwrap();
        assert!(dir.path().join("New/Vault").is_dir());
        prepare_new(&dir.path().join("New/Vault")).unwrap();
        fs::write(dir.path().join("New/Vault/a.md"), "a").unwrap();
        let error = prepare_new(&dir.path().join("New/Vault")).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(folder_name(&dir.path().join("New/Vault")), "Vault");
    }
}
