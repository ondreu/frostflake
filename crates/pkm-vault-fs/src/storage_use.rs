//! What a vault's folder takes on the disk, for Settings → Safety.

use std::{collections::BTreeMap, fs, path::Path};

use serde::Serialize;

/// Files counted together and their bytes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Share {
    pub files: u64,
    pub bytes: u64,
}

impl Share {
    fn add(&mut self, bytes: u64) {
        self.files += 1;
        self.bytes += bytes;
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct FolderUse {
    /// The user's files by their extension in lower case, without the dot;
    /// `excalidraw` also for `.excalidraw.md`.
    pub files: BTreeMap<String, Share>,
    /// `.trash` and what is kept beside it.
    pub trash: Share,
    /// Every other hidden file and folder.
    pub hidden: Share,
}

/// Sizes of everything under `root`. Links are not followed, and what cannot
/// be read is left out.
pub fn folder_use(root: &Path) -> FolderUse {
    let mut found = FolderUse::default();
    each_file(root, &mut |path, bytes| {
        let mut parts = path.split('/');
        if parts.clone().any(|part| part.starts_with('.')) {
            let first = parts.next().unwrap_or_default();
            if matches!(first, ".trash" | ".trash-meta") {
                found.trash.add(bytes);
            } else {
                found.hidden.add(bytes);
            }
            return;
        }
        let name = parts.next_back().unwrap_or_default().to_lowercase();
        let extension = if name.ends_with(".excalidraw.md") {
            "excalidraw"
        } else {
            name.rsplit_once('.').map_or("", |(_, extension)| extension)
        };
        match found.files.get_mut(extension) {
            Some(share) => share.add(bytes),
            None => found
                .files
                .entry(extension.to_owned())
                .or_default()
                .add(bytes),
        }
    });
    found
}

/// The bytes of all files under `folder`; none when it is not there.
pub fn folder_bytes(folder: &Path) -> u64 {
    let mut total = 0;
    each_file(folder, &mut |_, bytes| total += bytes);
    total
}

/// Calls `see` with the path below `root`, with `/`, and the size of each file.
fn each_file(root: &Path, see: &mut impl FnMut(&str, u64)) {
    let mut folders = vec![(root.to_path_buf(), String::new())];
    while let Some((folder, prefix)) = folders.pop() {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            // Neither of these follows a link.
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            let path = format!("{prefix}{}", entry.file_name().to_string_lossy());
            if kind.is_dir() {
                folders.push((entry.path(), path + "/"));
            } else if let Some(data) = entry.metadata().ok().filter(|_| kind.is_file()) {
                see(&path, data.len());
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_are_counted_by_kind_and_the_trash_apart() {
        let dir = tempfile::tempdir().unwrap();
        let put = |path: &str, bytes: usize| {
            let file = dir.path().join(path);
            fs::create_dir_all(file.parent().unwrap()).unwrap();
            fs::write(file, vec![0; bytes]).unwrap();
        };
        put("Plan.md", 3);
        put("Notes/Čaj.MD", 4);
        put("Notes/Sketch.excalidraw.md", 5);
        put("Files/a.PNG", 100);
        put("Files/LICENSE", 7);
        put(".trash/old.md", 11);
        put(".trash-meta/old.json", 2);
        put(".obsidian/app.json", 6);
        put("Notes/.hidden/a.md", 1);
        let found = folder_use(dir.path());
        let share = |files, bytes| Share { files, bytes };
        let expected = [
            ("", share(1, 7)),
            ("excalidraw", share(1, 5)),
            ("md", share(2, 7)),
            ("png", share(1, 100)),
        ];
        assert_eq!(
            found.files,
            expected
                .into_iter()
                .map(|(name, share)| (name.to_owned(), share))
                .collect()
        );
        assert_eq!(found.trash, share(2, 13));
        assert_eq!(found.hidden, share(2, 7));
        assert_eq!(folder_bytes(dir.path()), 139);
        assert_eq!(folder_bytes(&dir.path().join("none")), 0);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_out_of_the_vault_counts_for_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        fs::write(other.path().join("big.bin"), vec![0; 500]).unwrap();
        std::os::unix::fs::symlink(other.path(), dir.path().join("Linked")).unwrap();
        std::os::unix::fs::symlink(other.path().join("big.bin"), dir.path().join("b.bin")).unwrap();
        assert_eq!(folder_use(dir.path()), FolderUse::default());
    }
}
