//! Attachments: vault files that are not notes. The webview reads their bytes,
//! text, or PNG preview, and asks the app to open or reveal them. Every command
//! here reads; none writes, so external (read-only) vaults can use them.

use std::{path::PathBuf, sync::Arc};

use pkm_core::file_kind::FileKind;
use pkm_vault_fs::{Vault, VaultError};
use serde::Serialize;
use tauri_plugin_opener::OpenerExt;

use crate::{CommandError, Session, failed, vault_task, worker_failed};

/// The largest attachment read as bytes (`read_attachment`, `decode_image`).
const MAX_BYTES: u64 = 64 * 1024 * 1024;

/// The largest attachment read as text (`read_text`).
const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;

/// What `open_external` did.
#[derive(Serialize)]
#[serde(tag = "how", rename_all = "snake_case")]
pub enum OpenExternal {
    /// The file opened in the system's default application (desktop).
    #[cfg_attr(target_os = "android", allow(dead_code))]
    Opened,
    /// Android cannot start an app for a file from the webview; the caller
    /// passes `path` (under the app's files folder) and `mime` to the
    /// FrostflakeOpener bridge, which shares it through a FileProvider.
    #[cfg_attr(not(target_os = "android"), allow(dead_code))]
    Android { path: String, mime: String },
}

/// The file an attachment opens from: the vault checks the path, the read
/// scope, and that the file is regular and not reached through a link (see
/// `Vault::external_path`). Testable without a window.
pub(crate) fn resolve_external(vault: &Vault, path: &str) -> Result<PathBuf, VaultError> {
    vault.external_path(path)
}

/// The MIME type to hand the operating system for a file of this kind.
fn mime_of(kind: &FileKind) -> String {
    match kind {
        FileKind::Note => "text/markdown".to_owned(),
        FileKind::Base | FileKind::Text { .. } => "text/plain".to_owned(),
        FileKind::Sheet => "text/csv".to_owned(),
        FileKind::Canvas => "application/json".to_owned(),
        FileKind::Pdf => "application/pdf".to_owned(),
        FileKind::Image { mime } | FileKind::Media { mime } | FileKind::Other { mime } => {
            mime.clone()
        }
    }
}

fn image_error(error: pkm_image::ImageError) -> CommandError {
    failed(error.code(), error.to_string())
}

fn opener_error(error: tauri_plugin_opener::Error) -> CommandError {
    failed("open_failed", error.to_string())
}

/// The kind of an attachment, from its name and its first bytes.
#[tauri::command]
pub async fn file_kind(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<FileKind, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.file_kind(&path)).await
}

/// Size and modification time of a vault file, for the side panel's Info.
#[tauri::command]
pub async fn file_info(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<pkm_vault_fs::FileInfo, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.file_info(&path)).await
}

/// The most links `file_backlinks` returns.
const MAX_FILE_BACKLINKS: usize = 200;

/// The notes that link to or embed a vault file of any kind (an image, a
/// PDF, a text file), each with the block around the link; notes outside
/// the read scope are never searched.
#[tauri::command]
pub async fn file_backlinks(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<pkm_retrieval::file_backlinks::FileBacklinks, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || vault.file_backlinks(&path, MAX_FILE_BACKLINKS)).await
}

/// The exact bytes of an attachment, as a raw IPC response. Files over 64 MiB
/// fail with `too_large`.
#[tauri::command]
pub async fn read_attachment(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<tauri::ipc::Response, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let bytes = vault_task(move || vault.read_attachment(&path, MAX_BYTES)).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// The text of an attachment. Files over 2 MiB fail with `too_large`; bytes
/// that are not UTF-8 fail with `not_text`.
#[tauri::command]
pub async fn read_text(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<String, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    vault_task(move || {
        // `.frostflake/` config files are hidden, so the attachment reader
        // refuses them; Settings reads them through the core's config read.
        if pkm_core::paths::is_config_path(&path) {
            return vault.read_config(&path)?.ok_or_else(|| {
                VaultError::from(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "config file not found",
                ))
            });
        }
        vault.read_text(&path, MAX_TEXT_BYTES)
    })
    .await
}

/// A PNG of an image attachment, downscaled to at most `pkm_image::MAX_SIDE`
/// pixels on the long side. Decoding runs on a blocking thread. HEIC and AVIF
/// fail with `unsupported_image`.
#[tauri::command]
pub async fn decode_image(
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<tauri::ipc::Response, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let png = crate::busy::spawn_blocking(move || -> Result<Vec<u8>, CommandError> {
        let bytes = vault.read_attachment(&path, MAX_BYTES)?;
        pkm_image::to_png(&bytes, pkm_image::MAX_SIDE).map_err(image_error)
    })
    .await
    .map_err(|error| worker_failed("attachment_thumbnail", &error))??;
    Ok(tauri::ipc::Response::new(png))
}

/// Opens an attachment with the system's default application (desktop), or
/// returns `{"how":"android","path":…,"mime":…}` for the Android bridge.
#[tauri::command]
pub async fn open_external(
    app: tauri::AppHandle,
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<OpenExternal, CommandError> {
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    if cfg!(target_os = "android") {
        let (file, mime) = vault_task(move || {
            let file = resolve_external(&vault, &path)?;
            let mime = mime_of(&vault.file_kind(&path)?);
            Ok((file, mime))
        })
        .await?;
        return Ok(OpenExternal::Android {
            path: file.to_string_lossy().into_owned(),
            mime,
        });
    }
    let file = vault_task(move || resolve_external(&vault, &path)).await?;
    crate::outside::open(&app, &file.to_string_lossy())
        .map_err(|error| failed("open_failed", error))?;
    Ok(OpenExternal::Opened)
}

/// Shows an attachment selected in its folder in the system file manager.
/// Not available on Android: `unsupported`.
#[tauri::command]
pub async fn reveal_in_folder(
    app: tauri::AppHandle,
    session: tauri::State<'_, Session>,
    path: String,
) -> Result<(), CommandError> {
    if cfg!(target_os = "android") {
        return Err(failed(
            "unsupported",
            "Showing a file in its folder is not available on Android.",
        ));
    }
    let session = session.current()?;
    let vault = Arc::clone(&session.vault);
    let file = vault_task(move || {
        resolve_external(&vault, &path).or_else(|error| {
            // A folder of the vault is shown too; anything else keeps its refusal.
            vault.external_folder(&path).map_err(|_| error)
        })
    })
    .await?;
    // The sandbox of a Flatpak does not reach the file manager: the portal asks it.
    #[cfg(target_os = "linux")]
    if std::path::Path::new("/.flatpak-info").exists() {
        return tauri::async_runtime::spawn_blocking(move || reveal_through_portal(&file))
            .await
            .map_err(|error| worker_failed("reveal_in_folder", &error))?
            .map_err(|error| failed("open_failed", error.to_string()));
    }
    app.opener().reveal_item_in_dir(&file).map_err(opener_error)
}

/// `OpenDirectory` of the portal opens the folder a file or a folder lies in.
#[cfg(target_os = "linux")]
fn reveal_through_portal(
    file: &std::path::Path,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use std::collections::HashMap;
    use zbus::zvariant::{Fd, OwnedObjectPath, Value};

    let opened = std::fs::File::open(file)?;
    zbus::blocking::Connection::session()?
        .call_method(
            Some("org.freedesktop.portal.Desktop"),
            "/org/freedesktop/portal/desktop",
            Some("org.freedesktop.portal.OpenURI"),
            "OpenDirectory",
            &("", Fd::from(&opened), HashMap::<&str, Value>::new()),
        )?
        .body()
        .deserialize::<OwnedObjectPath>()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    /// A vault with `Attachments/a.pdf`, and a file outside it.
    fn fixture() -> (tempfile::TempDir, tempfile::TempDir) {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join("Attachments")).unwrap();
        fs::write(root.path().join("Attachments/a.pdf"), b"%PDF-1.7\n").unwrap();
        fs::write(outside.path().join("outside.txt"), "outside").unwrap();
        (root, outside)
    }

    #[test]
    fn resolution_accepts_a_file_inside_and_refuses_escapes() {
        let (root, outside) = fixture();
        let vault = Vault::open(root.path()).unwrap();

        let inside = resolve_external(&vault, "Attachments/a.pdf").unwrap();
        assert!(inside.starts_with(fs::canonicalize(root.path()).unwrap()));
        assert!(resolve_external(&vault, "../outside.txt").is_err());
        let absolute = outside.path().join("outside.txt");
        assert!(resolve_external(&vault, &absolute.to_string_lossy()).is_err());
        assert!(resolve_external(&vault, "Attachments/../../outside.txt").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn resolution_refuses_a_link_to_outside_the_vault() {
        use std::os::unix::fs::symlink;

        let (root, outside) = fixture();
        symlink(
            outside.path().join("outside.txt"),
            root.path().join("Attachments/link.txt"),
        )
        .unwrap();
        let vault = Vault::open(root.path()).unwrap();
        assert!(resolve_external(&vault, "Attachments/link.txt").is_err());
        assert!(resolve_external(&vault, "Attachments/a.pdf").is_ok());
    }

    #[test]
    fn an_embedded_attachment_resolves_among_visible_files() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir_all(root.path().join("Notes")).unwrap();
        fs::create_dir_all(root.path().join("Pics")).unwrap();
        fs::create_dir_all(root.path().join(".hidden")).unwrap();
        fs::write(root.path().join("Notes/Plan.md"), "# Plan\n").unwrap();
        fs::write(root.path().join("Pics/photo.png"), [0x89, b'P', b'N', b'G']).unwrap();
        fs::write(root.path().join(".hidden/secret.png"), "hidden").unwrap();
        let vault = Vault::open(root.path()).unwrap();
        let files = vault.list_files().unwrap();
        assert_eq!(files, ["Notes/Plan.md", "Pics/photo.png"]);

        let resolve = |target: &str| {
            pkm_retrieval::links::resolve_wikilink(files.clone(), "Notes/Plan.md", target)
                .map(|target| target.path)
        };
        assert_eq!(resolve("photo.png").as_deref(), Some("Pics/photo.png"));
        assert_eq!(resolve("Pics/photo.png").as_deref(), Some("Pics/photo.png"));
        assert_eq!(resolve("missing.png"), None);
        assert_eq!(resolve("secret.png"), None);
    }

    #[test]
    fn mime_follows_the_kind() {
        assert_eq!(mime_of(&FileKind::Pdf), "application/pdf");
        assert_eq!(
            mime_of(&FileKind::Image {
                mime: "image/png".to_owned(),
            }),
            "image/png"
        );
        assert_eq!(mime_of(&FileKind::Note), "text/markdown");
    }
}
