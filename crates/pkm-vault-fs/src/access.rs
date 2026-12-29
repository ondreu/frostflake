//! Per-client folder scopes. A scope is an allow-list of vault folders; a
//! client sees and changes only notes inside its scopes. Checks compare path
//! components after Unicode NFC normalization and before any file is opened,
//! so a refusal is the same whether or not the note exists.

use std::path::{Component, Path};

use unicode_normalization::UnicodeNormalization;

use crate::{Vault, VaultError};

/// A set of vault folders. The empty folder `""` stands for the whole vault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FolderScope {
    /// Normalized folders, each a list of components; an empty list is the root.
    folders: Vec<Vec<String>>,
}

/// The components of a vault path, NFC-normalized, or `None` when the path
/// is not one a client may name: it is hidden, holds a backslash or a colon
/// (Windows alternate streams and drives), or has a segment that is not
/// portable (a reserved device name, a trailing dot, and so on).
///
/// The hidden note with a file's properties is where the file is.
fn components(path: &str) -> Option<Vec<String>> {
    let owner = pkm_core::companion::companion_owner(path);
    let path = owner.as_deref().unwrap_or(path);
    if path.contains(['\\', ':']) {
        return None;
    }
    let mut parts = Vec::new();
    for component in Path::new(path).components() {
        match component {
            Component::Normal(part) => {
                let part = part.to_str()?;
                if part.starts_with('.') || pkm_core::portable::check_segment(part).is_err() {
                    return None;
                }
                parts.push(part.nfc().collect());
            }
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(parts)
}

fn starts_with(path: &[String], folder: &[String]) -> bool {
    path.len() >= folder.len() && path[..folder.len()] == *folder
}

impl FolderScope {
    /// Parses vault-relative folders such as `Projects/Alpha`. Rejects
    /// absolute paths, `..`, hidden folders, and folders that are not
    /// portable (see `pkm_core::portable`). The empty folder is the whole vault.
    pub fn new<S: AsRef<str>>(folders: &[S]) -> Result<Self, VaultError> {
        if folders.is_empty() {
            return Err(VaultError::InvalidScope);
        }
        let mut parsed = Vec::with_capacity(folders.len());
        for folder in folders {
            let folder = folder.as_ref().trim_end_matches('/');
            if folder.starts_with('/') {
                return Err(VaultError::InvalidScope);
            }
            if !folder.is_empty() && pkm_core::portable::check_relative_path(folder).is_err() {
                return Err(VaultError::InvalidScope);
            }
            parsed.push(components(folder).ok_or(VaultError::InvalidScope)?);
        }
        parsed.sort();
        parsed.dedup();
        Ok(Self { folders: parsed })
    }

    /// Whether a note or folder path lies inside one of the folders.
    pub fn contains(&self, path: &str) -> bool {
        components(path)
            .is_some_and(|path| self.folders.iter().any(|folder| starts_with(&path, folder)))
    }

    /// Whether a folder lies inside the scope or leads into it, so a walk
    /// must enter it.
    pub(crate) fn may_enter(&self, folder: &str) -> bool {
        components(folder).is_some_and(|path| {
            self.folders
                .iter()
                .any(|scope| starts_with(&path, scope) || starts_with(scope, &path))
        })
    }

    /// Whether every folder of `other` lies inside this scope.
    pub fn covers(&self, other: &FolderScope) -> bool {
        other
            .folders
            .iter()
            .all(|inner| self.folders.iter().any(|outer| starts_with(inner, outer)))
    }

    pub fn folders(&self) -> Vec<String> {
        self.folders.iter().map(|parts| parts.join("/")).collect()
    }
}

/// What a client may read and change. `None` means the whole vault.
#[derive(Clone, Debug, Default)]
pub(crate) struct Access {
    pub(crate) read: Option<FolderScope>,
    pub(crate) write: Option<FolderScope>,
}

impl Access {
    pub(crate) fn can_read(&self, path: &str) -> bool {
        self.read.as_ref().is_none_or(|scope| scope.contains(path))
    }

    pub(crate) fn can_write(&self, path: &str) -> bool {
        self.can_read(path) && self.write.as_ref().is_none_or(|scope| scope.contains(path))
    }

    pub(crate) fn may_enter(&self, folder: &str) -> bool {
        self.read
            .as_ref()
            .is_none_or(|scope| scope.may_enter(folder))
    }
}

impl Vault {
    /// Limits what this client may read and write. A write scope must lie
    /// inside the read scope. Call before serving any request.
    pub fn set_scopes(
        &mut self,
        read: Option<FolderScope>,
        write: Option<FolderScope>,
    ) -> Result<(), VaultError> {
        if let (Some(read), Some(write)) = (&read, &write)
            && !read.covers(write)
        {
            return Err(VaultError::InvalidScope);
        }
        let access = Access { read, write };
        if access.read != self.access.read {
            // Its bases and its paths are of other files now.
            self.base_rows = std::sync::Arc::default();
            self.known_tasks = std::sync::Arc::default();
            self.known_inbox = std::sync::Arc::default();
            self.path_list = std::sync::Arc::default();
        }
        self.access = access;
        Ok(())
    }

    pub fn read_scope(&self) -> Option<&FolderScope> {
        self.access.read.as_ref()
    }

    pub fn write_scope(&self) -> Option<&FolderScope> {
        self.access.write.as_ref()
    }

    /// Whether this client's read scope covers `path` (whole vault: true).
    pub fn can_read_path(&self, path: &str) -> bool {
        self.access.can_read(path)
    }

    /// Whether this client's write scope covers `path`.
    pub fn can_write_path(&self, path: &str) -> bool {
        self.access.can_write(path)
    }

    pub(crate) fn check_read(&self, path: &Path) -> Result<(), VaultError> {
        match path.to_str() {
            Some(path) if self.access.can_read(path) => Ok(()),
            Some(_) => Err(VaultError::OutOfScope),
            None => Err(VaultError::InvalidNotePath),
        }
    }

    pub(crate) fn check_write(&self, path: &Path) -> Result<(), VaultError> {
        match path.to_str() {
            Some(path) if self.access.can_write(path) => Ok(()),
            Some(_) => Err(VaultError::OutOfScope),
            None => Err(VaultError::InvalidNotePath),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scopes_match_whole_normalized_components() {
        let scope = FolderScope::new(&["Projects/Alpha", "Cafe\u{301}"]).unwrap();
        assert!(scope.contains("Projects/Alpha/Plan.md"));
        assert!(scope.contains("./Projects/Alpha/Plan.md"));
        assert!(!scope.contains("Projects/Alphabet/Plan.md"));
        assert!(!scope.contains("Projects/Plan.md"));
        assert!(!scope.contains("projects/alpha/Plan.md"));
        assert!(!scope.contains("Projects/Alpha/../Secret.md"));
        // NFC and NFD spellings of a folder are the same folder.
        assert!(scope.contains("Caf\u{e9}/Menu.md"));
        assert!(scope.may_enter("Projects"));
        assert!(scope.may_enter(""));
        assert!(!scope.may_enter("Private"));
        assert!(FolderScope::new(&[""]).unwrap().contains("Any/Note.md"));
        for bad in ["/abs", "../up", "a/../b", ".hidden"] {
            assert!(FolderScope::new(&[bad]).is_err(), "{bad}");
        }
        let empty: [&str; 0] = [];
        assert!(FolderScope::new(&empty).is_err());
        let wide = FolderScope::new(&["Projects"]).unwrap();
        assert!(wide.covers(&FolderScope::new(&["Projects/Alpha/Notes"]).unwrap()));
        assert!(!scope.covers(&wide));
    }

    #[test]
    fn scope_folders_must_be_portable() {
        for bad in [
            "CON",
            "Projects/aux",
            "a:b",
            "C:foo",
            "C:/foo",
            "//srv/share",
            "\\\\srv\\share",
            "x.",
            "x ",
            "a\\b",
        ] {
            assert!(
                matches!(FolderScope::new(&[bad]), Err(VaultError::InvalidScope)),
                "{bad} accepted"
            );
        }
    }

    #[test]
    fn unportable_paths_are_outside_every_scope() {
        let whole = FolderScope::new(&[""]).unwrap();
        for path in ["Projects/CON.md", "nul.md", "a.md:stream", "C:x.md"] {
            assert!(!whole.contains(path), "{path} contained");
        }
        assert!(whole.contains("Projects/Plan.md"));
        assert!(!whole.may_enter("Projects/CON"));
        assert!(whole.may_enter("Projects"));
    }
}
