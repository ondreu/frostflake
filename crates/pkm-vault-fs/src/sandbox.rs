//! Folders that a sandboxed app only seems to have (docs/flatpak.md). A
//! Flatpak sees no folder of the user but those it was given. Any other path
//! can still be written to: it is then a folder in memory that goes when the
//! app is closed. No notes may end up there, whoever asks: the app or an AI
//! client that runs it.

use std::path::Path;

/// What the person is told instead of losing what they put there.
pub const REFUSED: &str = "Frostflake may not write to that folder. Choose it with the folder button, or pick another one.";

pub fn flatpak() -> bool {
    cfg!(target_os = "linux") && Path::new("/.flatpak-info").exists()
}

/// Whether what is written to `folder` would be gone when the app closes.
pub fn forgets(folder: &Path) -> bool {
    flatpak() && in_memory(folder)
}

/// Whether the file system that `folder` is on, or would be made on, is in memory.
#[cfg(target_os = "linux")]
#[allow(clippy::unnecessary_cast)] // narrower on 32-bit computers
pub fn in_memory(folder: &Path) -> bool {
    const TMPFS: i64 = 0x0102_1994;
    folder
        .ancestors()
        .find(|folder| folder.exists())
        .and_then(|there| rustix::fs::statfs(there).ok())
        .is_some_and(|about| about.f_type as i64 == TMPFS)
}

#[cfg(not(target_os = "linux"))]
pub fn in_memory(_: &Path) -> bool {
    false
}

/// A folder from the system's dialog as the computer knows it; the sandbox
/// has it by a name of its own.
#[cfg(target_os = "linux")]
pub fn outside(folder: &Path) -> Option<std::path::PathBuf> {
    use std::os::unix::ffi::OsStringExt;
    let mut place = vec![0; 4096];
    let length =
        rustix::fs::getxattr(folder, "user.document-portal.host-path", &mut place[..]).ok()?;
    place.truncate(length);
    while place.last() == Some(&0) {
        place.pop();
    }
    let place = std::path::PathBuf::from(std::ffi::OsString::from_vec(place));
    place.is_absolute().then_some(place)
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
    fn an_ordinary_folder_has_no_other_name() {
        assert_eq!(outside(Path::new(env!("CARGO_MANIFEST_DIR"))), None);
        assert_eq!(outside(Path::new("/no/such/folder")), None);
    }

    #[test]
    fn outside_a_flatpak_every_folder_is_the_users() {
        if !flatpak() {
            assert!(!forgets(Path::new("/dev/shm/vault")));
        }
    }
}
