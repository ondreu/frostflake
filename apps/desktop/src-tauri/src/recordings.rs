//! Sound recorded in the app, on the disk of this device until it is in the
//! vault. The page (or, on Linux, `microphone.rs`) hands it over as it comes
//! in; each piece is synced, so a crash or a power cut costs the last seconds
//! only. It lies in the app's private data folder, outside every vault:
//!
//! ```text
//! recordings/<id>.ogg|m4a  the sound so far; locked while it is recorded
//! recordings/<id>.json     which vault and note it is for, and when it began
//! ```
//!
//! A recording leaves this folder only once the vault has it, or when the user
//! deletes it. What an app that ended left here is offered at the next start.

use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Mutex, MutexGuard, PoisonError},
};

use pkm_vault_fs::{AttachmentReceipt, VaultError, file_lock};
use serde::{Deserialize, Serialize};
use tauri::Manager;

#[cfg(target_os = "linux")]
use crate::microphone::Microphone;
use crate::{
    AppConfig, CommandError, Open, Session, command_task, decode_base64, durable_file, failed,
    require_writable,
};

const FOLDER: &str = "recordings";

#[derive(Debug, Deserialize, Serialize)]
struct Entry {
    vault: String,
    note: Option<String>,
    /// Milliseconds since 1970.
    started: f64,
    extension: String,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Left {
    id: String,
    started: f64,
    note: Option<String>,
}

/// One that this process records. The open file holds its lock.
struct Live {
    file: File,
    #[cfg(target_os = "linux")]
    microphone: Option<Microphone>,
}

#[derive(Default)]
pub struct Recordings {
    live: Mutex<HashMap<String, Live>>,
}

fn problem(error: io::Error) -> CommandError {
    match error.kind() {
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => failed(
            "recording_full",
            "The disk is full. What was recorded so far is kept. Free some space, then try again.",
        ),
        io::ErrorKind::NotFound => {
            failed("not_found", "This recording is no longer on this device.")
        }
        _ => failed("recording_failed", error.to_string()),
    }
}

/// An id is a file name: only what [`Recordings::begin`] makes is one.
fn checked(id: &str) -> Result<&str, CommandError> {
    let plain = id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit());
    plain
        .then_some(id)
        .ok_or_else(|| failed("not_found", "This recording is no longer on this device."))
}

fn read_entry(folder: &Path, id: &str) -> Result<(Entry, PathBuf), CommandError> {
    let text = fs::read(folder.join(format!("{}.json", checked(id)?))).map_err(problem)?;
    let entry: Entry =
        serde_json::from_slice(&text).map_err(|error| problem(io::Error::other(error)))?;
    let extension = if entry.extension == "m4a" {
        "m4a"
    } else {
        "ogg"
    };
    Ok((entry, folder.join(format!("{id}.{extension}"))))
}

fn remove(folder: &Path, id: &str) -> Result<(), CommandError> {
    let id = checked(id)?;
    // The entry goes last: sound without one would never be found again.
    for extension in ["ogg", "m4a", "json"] {
        match fs::remove_file(folder.join(format!("{id}.{extension}"))) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(problem(error)),
            _ => {}
        }
    }
    Ok(())
}

impl Recordings {
    fn live(&self) -> MutexGuard<'_, HashMap<String, Live>> {
        self.live.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn begin(&self, folder: &Path, entry: &Entry) -> Result<(String, PathBuf), CommandError> {
        if !matches!(entry.extension.as_str(), "ogg" | "m4a") {
            return Err(failed("recording_failed", "Unknown kind of sound."));
        }
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random).map_err(|error| problem(io::Error::other(error)))?;
        let id: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
        fs::create_dir_all(folder).map_err(problem)?;
        let path = folder.join(format!("{id}.{}", entry.extension));
        let mut options = OpenOptions::new();
        options.append(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let file = options.open(&path).map_err(problem)?;
        // Before the entry is there, so another window never takes it for left.
        let _ = file_lock::try_lock(&file);
        let text = serde_json::to_vec(entry).map_err(|error| problem(io::Error::other(error)))?;
        durable_file::write_file_durably(&folder.join(format!("{id}.json")), &text, Some(0o600))
            .map_err(|error| {
                let _ = fs::remove_file(&path);
                problem(error)
            })?;
        self.live().insert(
            id.clone(),
            Live {
                file,
                #[cfg(target_os = "linux")]
                microphone: None,
            },
        );
        Ok((id, path))
    }

    /// Done means on the disk.
    fn add(&self, id: &str, piece: &[u8]) -> Result<(), CommandError> {
        let mut live = self.live();
        let Some(Live { file, .. }) = live.get_mut(id) else {
            return Err(failed(
                "not_found",
                "This recording is no longer on this device.",
            ));
        };
        file.write_all(piece)
            .and_then(|()| file.sync_data())
            .map_err(problem)
    }

    /// Ends what this process records of it, and its lock.
    fn end(&self, id: &str) {
        let ended = self.live().remove(id);
        #[cfg(target_os = "linux")]
        if let Some(microphone) = ended.as_ref().and_then(|live| live.microphone.as_ref()) {
            microphone.stop();
        }
        drop(ended);
    }

    fn keep(
        &self,
        folder: &Path,
        id: &str,
        vault: &str,
        bring: impl FnOnce(&mut File, u64, &str) -> Result<AttachmentReceipt, VaultError>,
    ) -> Result<AttachmentReceipt, CommandError> {
        let (entry, path) = read_entry(folder, id)?;
        if entry.vault != vault {
            return Err(failed("not_found", "This recording is for another vault."));
        }
        // Ended first: on Windows a file that is locked cannot be read.
        self.end(id);
        let empty = || failed("recording_empty", "Nothing was recorded.");
        let mut file = match File::open(&path) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Err(empty()),
            opened => opened.map_err(problem)?,
        };
        let size = file.metadata().map_err(problem)?.len();
        if size == 0 {
            return Err(empty());
        }
        let receipt = bring(&mut file, size, &entry.extension)?;
        drop(file);
        // It is in the vault. At worst it is offered once more.
        if remove(folder, id).is_err() {
            log_line!("pkm-desktop: a saved recording could not be removed from the app's folder");
        }
        Ok(receipt)
    }

    /// What is here for this vault and not being recorded, oldest first. What
    /// this process still records is ended: its page is gone.
    fn left(&self, folder: &Path, vault: &str) -> Result<Vec<Left>, CommandError> {
        let own: Vec<String> = self.live().keys().cloned().collect();
        own.iter().for_each(|id| self.end(id));
        let files = match fs::read_dir(folder) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            files => files.map_err(problem)?,
        };
        let mut left = Vec::new();
        for file in files.flatten() {
            let name = file.file_name();
            let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
                continue;
            };
            let Ok((entry, path)) = read_entry(folder, id) else {
                continue;
            };
            let busy = || {
                File::options()
                    .append(true)
                    .open(&path)
                    .is_ok_and(|file| file_lock::try_lock(&file).is_err())
            };
            if entry.vault == vault && !busy() {
                left.push(Left {
                    id: id.to_owned(),
                    started: entry.started,
                    note: entry.note,
                });
            }
        }
        left.sort_by(|a, b| a.started.total_cmp(&b.started));
        Ok(left)
    }
}

/// The vault's folder has another name: what was recorded for it and is not
/// saved yet is offered there.
pub fn follow(data: &Path, old_id: &str, new_id: &str) -> io::Result<()> {
    let folder = data.join(FOLDER);
    let files = match fs::read_dir(&folder) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        files => files?,
    };
    let mut followed = Ok(());
    for file in files.flatten() {
        let name = file.file_name();
        if let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json"))
            && let Ok((mut entry, _)) = read_entry(&folder, id)
            && entry.vault == old_id
        {
            new_id.clone_into(&mut entry.vault);
            let text = serde_json::to_vec(&entry)?;
            let written = durable_file::write_file_durably(&file.path(), &text, Some(0o600));
            followed = followed.and(written);
        }
    }
    followed
}

/// The vault is deleted for good, and what was recorded for it with it.
#[cfg(any(mobile, test))]
pub fn forget(data: &Path, vault: &str) {
    let folder = data.join(FOLDER);
    for file in fs::read_dir(&folder).into_iter().flatten().flatten() {
        let name = file.file_name();
        if let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json"))
            && read_entry(&folder, id).is_ok_and(|(entry, _)| entry.vault == vault)
        {
            let _ = remove(&folder, id);
        }
    }
}

fn place(app: &tauri::AppHandle) -> Result<(PathBuf, std::sync::Arc<Open>, String), CommandError> {
    let open = app.state::<Session>().current()?;
    require_writable(&open)?;
    let vault = pkm_vault_fs::vault_id(&open.path);
    Ok((app.state::<AppConfig>().data.join(FOLDER), open, vault))
}

#[tauri::command]
pub async fn recording_begin(
    app: tauri::AppHandle,
    note: Option<String>,
    started: f64,
    extension: String,
) -> Result<String, CommandError> {
    command_task(move || {
        let (folder, _, vault) = place(&app)?;
        let entry = Entry {
            vault,
            note,
            started,
            extension,
        };
        Ok(app.state::<Recordings>().begin(&folder, &entry)?.0)
    })
    .await
}

#[tauri::command]
pub async fn recording_add(
    app: tauri::AppHandle,
    id: String,
    bytes_base64: String,
) -> Result<(), CommandError> {
    command_task(move || {
        let piece = decode_base64(&bytes_base64)?;
        app.state::<Recordings>().add(&id, &piece)
    })
    .await
}

#[tauri::command]
pub async fn recording_keep(
    app: tauri::AppHandle,
    id: String,
    name: String,
    note_path: Option<String>,
    device_setting: Option<String>,
) -> Result<serde_json::Value, CommandError> {
    command_task(move || {
        let (folder, open, vault) = place(&app)?;
        let receipt =
            app.state::<Recordings>()
                .keep(&folder, &id, &vault, |file, size, extension| {
                    open.vault.import_attachment_from(
                        file,
                        size,
                        &format!("{name}.{extension}"),
                        None,
                        note_path.as_deref(),
                        device_setting.as_deref(),
                    )
                })?;
        open.wrote();
        Ok(serde_json::json!({"path": receipt.path, "embed": receipt.embed}))
    })
    .await
}

#[tauri::command]
pub async fn recording_drop(app: tauri::AppHandle, id: String) -> Result<(), CommandError> {
    command_task(move || {
        app.state::<Recordings>().end(&id);
        remove(&app.state::<AppConfig>().data.join(FOLDER), &id)
    })
    .await
}

#[tauri::command]
pub async fn recordings_left(app: tauri::AppHandle) -> Result<Vec<Left>, CommandError> {
    command_task(move || {
        let (folder, _, vault) = place(&app)?;
        app.state::<Recordings>().left(&folder, &vault)
    })
    .await
}

/// Starts the app's own recorder (Linux): it writes into the file itself.
#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn recording_record(
    app: tauri::AppHandle,
    note: Option<String>,
    started: f64,
) -> Result<String, CommandError> {
    command_task(move || {
        let (folder, _, vault) = place(&app)?;
        let entry = Entry {
            vault,
            note,
            started,
            extension: "ogg".into(),
        };
        let recordings = app.state::<Recordings>();
        let (id, path) = recordings.begin(&folder, &entry)?;
        match Microphone::start(&path) {
            Ok(microphone) => {
                if let Some(live) = recordings.live().get_mut(&id) {
                    live.microphone = Some(microphone);
                }
                Ok(id)
            }
            Err(code) => {
                recordings.end(&id);
                remove(&folder, &id)?;
                Err(failed(code, ""))
            }
        }
    })
    .await
}

/// How loud it is, or what ended it.
#[cfg(target_os = "linux")]
#[tauri::command]
pub fn recording_level(
    recordings: tauri::State<'_, Recordings>,
    id: String,
) -> Result<f32, CommandError> {
    match recordings
        .live()
        .get(&id)
        .and_then(|live| live.microphone.as_ref())
    {
        Some(microphone) => microphone.level().map_err(|code| match code {
            "recording_full" => problem(io::ErrorKind::StorageFull.into()),
            code => failed(code, ""),
        }),
        None => Err(failed("microphone_failed", "")),
    }
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub fn recording_pause(recordings: tauri::State<'_, Recordings>, id: String, paused: bool) {
    if let Some(microphone) = recordings
        .live()
        .get(&id)
        .and_then(|live| live.microphone.as_ref())
    {
        microphone.pause(paused);
    }
}

#[cfg(target_os = "linux")]
#[tauri::command]
pub async fn recording_stop(app: tauri::AppHandle, id: String) -> Result<(), CommandError> {
    command_task(move || {
        app.state::<Recordings>().end(&id);
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(vault: &str, started: f64) -> Entry {
        Entry {
            vault: vault.into(),
            note: Some("Notes/A.md".into()),
            started,
            extension: "ogg".into(),
        }
    }

    fn code(error: CommandError) -> &'static str {
        match error {
            CommandError::Failed { code, .. } => code,
            _ => "other",
        }
    }

    fn receipt(path: &str) -> AttachmentReceipt {
        AttachmentReceipt {
            path: path.into(),
            embed: format!("![[{path}]]"),
        }
    }

    #[test]
    fn what_a_crashed_app_recorded_is_found_and_kept_whole() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join(FOLDER);
        let crashed = Recordings::default();
        let (id, path) = crashed.begin(&folder, &entry("here", 5.0)).unwrap();
        crashed.add(&id, b"one").unwrap();
        crashed.add(&id, b"two").unwrap();
        // Another window of the app, while it is recorded.
        let next = Recordings::default();
        assert_eq!(next.left(&folder, "here").unwrap(), []);
        // The app is gone, and its locks with it.
        drop(crashed);
        assert_eq!(next.left(&folder, "elsewhere").unwrap(), []);
        let left = next.left(&folder, "here").unwrap();
        assert_eq!(left.len(), 1);
        assert_eq!(left[0].note.as_deref(), Some("Notes/A.md"));
        // The vault cannot take it now: it stays.
        let refused = next.keep(&folder, &id, "here", |_, _, _| {
            Err(VaultError::from(io::Error::from(
                io::ErrorKind::StorageFull,
            )))
        });
        assert!(refused.is_err());
        assert_eq!(fs::read(&path).unwrap(), b"onetwo");
        let mut bytes = Vec::new();
        next.keep(&folder, &id, "here", |file, size, extension| {
            assert_eq!((size, extension), (6, "ogg"));
            io::Read::read_to_end(file, &mut bytes).unwrap();
            Ok(receipt("Attachments/a.ogg"))
        })
        .unwrap();
        assert_eq!(bytes, b"onetwo");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    }

    #[test]
    fn another_vault_never_gets_it() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join(FOLDER);
        let recordings = Recordings::default();
        let (id, _) = recordings.begin(&folder, &entry("here", 1.0)).unwrap();
        recordings.add(&id, b"private").unwrap();
        let other = recordings.keep(&folder, &id, "other", |_, _, _| panic!("never asked"));
        assert_eq!(code(other.unwrap_err()), "not_found");
        recordings.end(&id);
        forget(root.path(), "other");
        assert_eq!(recordings.left(&folder, "here").unwrap().len(), 1);
        forget(root.path(), "here");
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 0);
    }

    #[test]
    fn it_is_offered_in_a_vault_that_was_renamed_since() {
        let root = tempfile::tempdir().unwrap();
        follow(root.path(), "old", "new").unwrap();
        let folder = root.path().join(FOLDER);
        let recordings = Recordings::default();
        let (id, _) = recordings.begin(&folder, &entry("old", 1.0)).unwrap();
        recordings.add(&id, b"said").unwrap();
        recordings.begin(&folder, &entry("other", 2.0)).unwrap();
        follow(root.path(), "old", "new").unwrap();
        let left = |vault| recordings.left(&folder, vault).unwrap();
        assert_eq!(left("old"), []);
        assert_eq!((left("new").len(), left("other").len()), (1, 1));
        assert_eq!(left("new")[0].id, id);
        assert_eq!(fs::read(folder.join(format!("{id}.ogg"))).unwrap(), b"said");
    }

    #[test]
    fn an_empty_one_is_said_to_be_empty_and_an_id_is_never_a_path() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join(FOLDER);
        let recordings = Recordings::default();
        let (id, _) = recordings.begin(&folder, &entry("here", 1.0)).unwrap();
        let kept = recordings.keep(&folder, &id, "here", |_, _, _| panic!("never asked"));
        assert_eq!(code(kept.unwrap_err()), "recording_empty");
        fs::write(root.path().join("secret.json"), "{}").unwrap();
        for wrong in ["../secret", "", "..", &"/".repeat(32)] {
            assert!(remove(&folder, wrong).is_err());
            assert!(read_entry(&folder, wrong).is_err());
        }
        assert!(root.path().join("secret.json").exists());
    }

    #[cfg(unix)]
    #[test]
    fn nobody_else_on_the_computer_can_read_it() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join(FOLDER);
        let recordings = Recordings::default();
        recordings.begin(&folder, &entry("here", 1.0)).unwrap();
        for file in fs::read_dir(&folder).unwrap() {
            let mode = file.unwrap().metadata().unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0);
        }
    }
}
