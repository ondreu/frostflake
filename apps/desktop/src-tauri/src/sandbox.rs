//! Running as a Flatpak (docs/flatpak.md). The app sees no folder of the user
//! but `Documents/Frostflake` and those chosen in the system's file dialog.

#[cfg(not(target_os = "android"))]
use std::path::Path;
use std::path::PathBuf;

use pkm_vault_fs::sandbox::in_memory;
#[cfg(target_os = "linux")]
pub use pkm_vault_fs::sandbox::outside;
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

/// The program for the user's own agents that comes with the Flatpak, as the
/// computer outside the sandbox knows it (`pkm_agents::keeper`). `None`: this
/// is no Flatpak, or one without it.
#[cfg(not(target_os = "android"))]
pub fn helper() -> Option<String> {
    if !flatpak() || !Path::new("/app/bin/pkm-mcp").is_file() {
        return None;
    }
    helper_in(&std::fs::read_to_string("/.flatpak-info").ok()?)
}

#[cfg(not(target_os = "android"))]
fn helper_in(info: &str) -> Option<String> {
    let files = info
        .lines()
        .find_map(|line| line.strip_prefix("app-path="))?;
    pkm_agents::keeper::bundled(&Path::new(files).join("bin/pkm-mcp"))?
        .into_os_string()
        .into_string()
        .ok()
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;

    #[test]
    fn the_helper_is_named_by_a_path_that_stays_over_updates() {
        let info = "[Application]\nname=dev.frostflake.Frostflake\n\n[Instance]\napp-path=/var/home/me/.local/share/flatpak/app/dev.frostflake.Frostflake/x86_64/beta/6d9f/files\nbranch=beta\n";
        assert_eq!(
            helper_in(info).as_deref(),
            Some(
                "/var/home/me/.local/share/flatpak/app/dev.frostflake.Frostflake/current/active/files/bin/pkm-mcp"
            )
        );
        assert_eq!(helper_in("[Application]\n"), None);
    }
}
