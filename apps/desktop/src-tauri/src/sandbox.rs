//! Running as a Flatpak (docs/flatpak.md). The app sees no folder of the user
//! but `Documents/Frostflake` and those chosen in the system's file dialog.

use std::path::PathBuf;

use pkm_vault_fs::sandbox::in_memory;
pub use pkm_vault_fs::sandbox::{REFUSED, flatpak, forgets};

/// The user's documents folder under its own name (`Dokumenty`), which is how
/// the sandbox lets it in.
pub fn documents(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    flatpak()
        .then(|| app.path().document_dir().ok())
        .flatten()
        .filter(|documents| !in_memory(&documents.join("Frostflake")))
}
