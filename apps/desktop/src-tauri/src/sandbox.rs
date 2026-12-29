//! Running as a Flatpak (docs/flatpak.md). The app sees no folder of the user
//! but `Documents/Frostflake` and those chosen in the system's file dialog.
//! Any other path can still be written to: it is then a folder in memory that
//! goes when the app is closed. No vault may end up there.

use std::path::{Path, PathBuf};

pub fn flatpak() -> bool {
    cfg!(target_os = "linux") && Path::new("/.flatpak-info").exists()
}

/// Whether what is written to `folder` would be gone when the app closes.
pub fn forgets(folder: &Path) -> bool {
    flatpak() && in_memory(folder)
}

/// What the person is told instead of losing what they put there.
pub const REFUSED: &str = "Frostflake may not write to that folder. Choose it with the folder button, or pick another one.";

/// The user's documents folder under its own name (`Dokumenty`), which is how
/// the sandbox lets it in.
pub fn documents(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    flatpak()
        .then(|| app.path().document_dir().ok())
        .flatten()
        .filter(|documents| !in_memory(&documents.join("Frostflake")))
}

/// Whether the file system that `folder` is on, or would be made on, is in memory.
#[cfg(target_os = "linux")]
fn in_memory(folder: &Path) -> bool {
    use std::{mem::MaybeUninit, os::unix::ffi::OsStrExt};

    let Some(there) = folder.ancestors().find(|folder| folder.exists()) else {
        return false;
    };
    let Ok(path) = std::ffi::CString::new(there.as_os_str().as_bytes()) else {
        return false;
    };
    let mut about = MaybeUninit::<libc::statfs>::uninit();
    // SAFETY: the path ends with a zero byte, and `about` is read only after
    // the call has filled it.
    unsafe {
        libc::statfs(path.as_ptr(), about.as_mut_ptr()) == 0
            && about.assume_init().f_type as i64 == libc::TMPFS_MAGIC as i64
    }
}

#[cfg(not(target_os = "linux"))]
fn in_memory(_: &Path) -> bool {
    false
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn a_folder_in_memory_is_known_before_it_is_made() {
        // Shared memory is one on every Linux; the source of this crate is not.
        assert!(in_memory(Path::new("/dev/shm")));
        assert!(in_memory(Path::new("/dev/shm/Documents/Frostflake/Notes")));
        assert!(!in_memory(Path::new(env!("CARGO_MANIFEST_DIR"))));
        assert!(!in_memory(
            &Path::new(env!("CARGO_MANIFEST_DIR")).join("no/such/folder")
        ));
    }

    #[test]
    fn outside_a_flatpak_every_folder_is_the_users() {
        if !flatpak() {
            assert!(!forgets(Path::new("/dev/shm/vault")));
        }
    }
}
