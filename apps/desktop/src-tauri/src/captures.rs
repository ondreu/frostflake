//! The phone's capture queue. The Android capture screen writes what the user
//! types, photographs or shares into `<app data>/files/captures/<id>/` as it
//! happens, before any vault is involved, so closing the app at any moment
//! loses nothing. This module moves each finished entry into the Inbox of the
//! vault opened last, through the same write path as every other capture. It
//! runs inside the app and, on Android, from the capture screen while the app
//! itself is closed.
//!
//! One entry:
//!
//! ```text
//! captures/<id>/capture.json   text, created, ready (replaced atomically)
//! captures/<id>/files/<name>   finished photos and shared files
//! captures/<id>/camera/<name>  a photo the camera app is writing
//! captures/<id>/incoming/<name> a shared file still being copied
//! captures/<id>/state.json     where a save in progress got to (ours)
//! ```
//!
//! An entry leaves the queue only after its note is durably in the vault. A
//! save that is cut short runs again and finds what the first one wrote.

use std::{
    collections::{BTreeMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use pkm_vault_fs::Vault;
use serde::{Deserialize, Serialize};

use crate::vaults::{KnownVault, Registry};

/// Under `files/`, the part of its storage an Android app can lend to a camera.
const FOLDER: &str = "files/captures";
const ENTRY: &str = "capture.json";
const STATE: &str = "state.json";
const FILES: &str = "files";
const CAMERA: &str = "camera";
const INCOMING: &str = "incoming";
/// A saved entry gets this prefix in one rename, then is removed.
const DONE: &str = ".done-";
/// The device settings a save needs while the app's page is not running.
const SETTINGS: &str = "capture-settings.json";
/// The import cap every other attachment path uses.
pub const MAX_FILE: u64 = 64 * 1024 * 1024;
/// How much of a long first line becomes the title; the body keeps all of it.
const TITLE_CHARS: usize = 80;

/// One save at a time in this process: the app and the capture screen share it.
static SAVING: Mutex<()> = Mutex::new(());
/// What was saved since the page last asked.
static UNSEEN: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// Entries on screen right now. A process that dies takes the list with it,
/// which is what makes an abandoned entry recognizable.
static LIVE: Mutex<Option<HashSet<String>>> = Mutex::new(None);

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Entry {
    text: String,
    /// RFC 3339 with an offset; also what makes a repeated save the same save.
    created: String,
    /// The user is done with it.
    ready: bool,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct State {
    /// The vault a first attempt went to; a retry goes to the same one.
    vault: String,
    /// File name in `files/` to the embed its import returned.
    embeds: BTreeMap<String, String>,
    /// The file being imported when the state was written.
    importing: Option<String>,
}

/// Device settings the page keeps, copied here for saves without the page.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CaptureSettings {
    pub attachment_folder: Option<String>,
}

/// What one pass over the queue did.
#[derive(Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Collected {
    /// The notes written, oldest capture first.
    pub saved: Vec<String>,
    /// Entries still on the phone because they could not be saved.
    pub waiting: usize,
    /// Entries left alone because the user is still writing or photographing.
    pub on_screen: usize,
    /// Why the first of them waits.
    pub problem: Option<String>,
}

pub fn root(data: &Path) -> PathBuf {
    data.join(FOLDER)
}

/// An entry's folder name: made by us, never a path.
fn valid_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Marks an entry as on screen (or no longer), so a pass leaves it alone.
pub fn set_live(id: &str, live: bool) {
    let mut guard = LIVE.lock().unwrap_or_else(PoisonError::into_inner);
    let ids = guard.get_or_insert_default();
    if live {
        ids.insert(id.to_owned());
    } else {
        ids.remove(id);
    }
}

fn is_live(id: &str) -> bool {
    LIVE.lock()
        .unwrap_or_else(PoisonError::into_inner)
        .as_ref()
        .is_some_and(|ids| ids.contains(id))
}

pub fn read_settings(data: &Path) -> CaptureSettings {
    read_json(&data.join(SETTINGS)).unwrap_or_default()
}

pub fn write_settings(data: &Path, settings: &CaptureSettings) -> io::Result<()> {
    if read_settings(data) == *settings {
        return Ok(());
    }
    write_json(&data.join(SETTINGS), settings)
}

fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn write_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let bytes = serde_json::to_vec(value).map_err(io::Error::other)?;
    crate::durable_file::write_file_durably(path, &bytes, None)
}

/// The files of an entry: the finished ones, then a photo whose camera never
/// came back to the screen (it is on the phone, so it is kept).
fn files(entry: &Path) -> io::Result<Vec<PathBuf>> {
    let mut files = files_in(&entry.join(FILES))?;
    files.extend(files_in(&entry.join(CAMERA))?);
    Ok(files)
}

/// The non-empty files of one folder, in name order (the screen numbers them).
fn files_in(folder: &Path) -> io::Result<Vec<PathBuf>> {
    let folder = match fs::read_dir(folder) {
        Ok(folder) => folder,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut files = Vec::new();
    for item in folder {
        let item = item?;
        if item.file_type()?.is_file() && item.metadata()?.len() > 0 {
            files.push(item.path());
        }
    }
    files.sort();
    Ok(files)
}

/// The name a file takes in the vault: without the `01 ` the screen adds to
/// keep the order.
fn plain_name(file: &Path) -> String {
    let name = file
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    match name.split_once(' ') {
        Some((number, rest))
            if !rest.is_empty()
                && !number.is_empty()
                && number.bytes().all(|byte| byte.is_ascii_digit()) =>
        {
            rest.to_owned()
        }
        _ => name,
    }
}

/// The note's title: the first line with words, cut at a word when it is
/// long. Text a file name cannot be made of (only emoji, say) and captures
/// without text are named by what they hold and when they were made, because
/// a capture is never refused for its wording.
fn title(text: &str, files: &[PathBuf], created: &str) -> String {
    for line in text.lines() {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut short: String = line.chars().take(TITLE_CHARS).collect();
        if short.len() < line.len()
            && let Some((words, _)) = short.rsplit_once(' ')
        {
            short = words.to_owned();
        }
        if names_a_file(&short) {
            return short;
        }
    }
    let when = created
        .get(..16)
        .unwrap_or_default()
        .replace('T', " ")
        .replace(':', ".");
    if let Some(stem) = files.first().map(|file| plain_name(file)) {
        let stem = stem
            .rsplit_once('.')
            .map_or(stem.as_str(), |(stem, _)| stem);
        if names_a_file(stem) {
            return stem.to_owned();
        }
    }
    format!("Capture {when}").trim().to_owned()
}

fn names_a_file(title: &str) -> bool {
    pkm_inbox::capture_file_name(title)
        .chars()
        .any(char::is_alphanumeric)
}

/// Saves every finished or abandoned entry. An entry on screen stays, unless
/// the user is done with it. One entry that cannot be saved does not hold up
/// the others.
pub fn collect(config: &Path, data: &Path) -> Collected {
    let _one = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
    let mut result = Collected::default();
    let Ok(folder) = fs::read_dir(root(data)) else {
        return result;
    };
    let mut entries = Vec::new();
    for item in folder.flatten() {
        let path = item.path();
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with(DONE) {
            // Its note is in the vault; only the removal was cut short.
            let _ = fs::remove_dir_all(&path);
            continue;
        }
        if !valid_id(&name) {
            continue;
        }
        let entry = match read_entry(&path) {
            Ok(entry) => entry,
            Err(error) => {
                // Unreadable is not empty: it stays on the phone.
                result.waiting += 1;
                result.problem.get_or_insert(error);
                continue;
            }
        };
        if !entry.ready && is_live(&name) {
            result.on_screen += 1;
            continue;
        }
        if !entry.ready && camera_is_open(&path, &entry) {
            result.on_screen += 1;
            continue;
        }
        entries.push((path, entry));
    }
    entries.sort_by(|a, b| a.1.created.cmp(&b.1.created).then_with(|| a.0.cmp(&b.0)));
    let settings = read_settings(data);
    let mut open: Option<(String, Vault)> = None;
    for (path, entry) in entries {
        match save(&path, &entry, config, data, &settings, &mut open) {
            Ok(Some(note)) => {
                UNSEEN
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(note.clone());
                result.saved.push(note);
            }
            Ok(None) => {}
            Err(problem) => {
                result.waiting += 1;
                result.problem.get_or_insert(problem);
            }
        }
    }
    result
}

/// A camera app holds the entry although our own process died under it: its
/// photo is still empty, or was written this very moment. An empty one is given
/// up after ten minutes when words wait with it, else after a day: until then
/// the camera may still be open, and it needs the file.
fn camera_is_open(path: &Path, entry: &Entry) -> bool {
    let Ok(folder) = fs::read_dir(path.join(CAMERA)) else {
        return false;
    };
    let patience = if entry.text.trim().is_empty() {
        24 * 60 * 60
    } else {
        10 * 60
    };
    folder.flatten().any(|item| {
        let Ok(file) = item.metadata() else {
            return false;
        };
        let age = file.modified().ok().and_then(|at| at.elapsed().ok());
        age.is_some_and(|age| age.as_secs() < if file.len() == 0 { patience } else { 5 })
    })
}

/// The entry as the screen last wrote it. Without `capture.json` the entry was
/// cut short before its first word; it can still hold a file.
fn read_entry(path: &Path) -> Result<Entry, String> {
    match fs::read(path.join(ENTRY)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|error| format!("damaged: a capture on this phone cannot be read: {error}")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Entry::default()),
        Err(error) => Err(error.to_string()),
    }
}

/// [`collect`], reported to the page together with what the capture screen
/// saved while the page was not looking.
pub fn collect_for_page(config: &Path, data: &Path) -> Collected {
    let mut result = collect(config, data);
    result.saved = std::mem::take(&mut *UNSEEN.lock().unwrap_or_else(PoisonError::into_inner));
    result
}

/// Imports the photo taken for an open note. The entry stays, naming the
/// embed: until [`release_photo`] it is an Inbox capture in waiting.
pub fn import_photo(
    vault: &Vault,
    vault_id: &str,
    data: &Path,
    id: &str,
    note: Option<&str>,
) -> Result<String, String> {
    let _one = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
    let entry = entry_path(data, id).map_err(|error| error.to_string())?;
    let files = files(&entry).map_err(|error| error.to_string())?;
    let mut state: State = read_json(&entry.join(STATE)).unwrap_or_default();
    if state.vault != vault_id {
        state = State {
            vault: vault_id.to_owned(),
            ..State::default()
        };
    }
    let settings = read_settings(data);
    let mut embeds = Vec::new();
    for file in &files {
        embeds.push(import(vault, &entry, file, &mut state, &settings, note)?);
    }
    if embeds.is_empty() {
        return Err("There is no photo.".into());
    }
    Ok(embeds.join("\n\n"))
}

pub fn release_photo(data: &Path, id: &str) -> io::Result<()> {
    let _one = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
    remove(&entry_path(data, id)?)?;
    set_live(id, false);
    Ok(())
}

fn entry_path(data: &Path, id: &str) -> io::Result<PathBuf> {
    if !valid_id(id) {
        return Err(io::Error::other("That is not a capture."));
    }
    Ok(root(data).join(id))
}

/// The vault for an entry: the one its first attempt used while it is still
/// known, else the writable vault opened last.
fn target(registry: &Registry, wanted: &str) -> Option<KnownVault> {
    let mut writable = registry
        .list()
        .into_iter()
        .filter(|vault| vault.writable && vault.location.is_dir())
        .collect::<Vec<_>>();
    let at = writable
        .iter()
        .position(|vault| vault.id == wanted)
        .unwrap_or(0);
    (at < writable.len()).then(|| writable.swap_remove(at))
}

/// Saves one entry and removes it; `None` when it held nothing.
fn save(
    path: &Path,
    entry: &Entry,
    config: &Path,
    data: &Path,
    settings: &CaptureSettings,
    open: &mut Option<(String, Vault)>,
) -> Result<Option<String>, String> {
    let files = files(path).map_err(|error| error.to_string())?;
    let cut_short: Vec<String> = files_in(&path.join(INCOMING))
        .map_err(|error| error.to_string())?
        .iter()
        .map(|file| {
            format!(
                "{} was not received completely. Share it again.",
                plain_name(file)
            )
        })
        .collect();
    if entry.text.trim().is_empty() && files.is_empty() && cut_short.is_empty() {
        remove(path).map_err(|error| error.to_string())?;
        return Ok(None);
    }
    let mut state: State = read_json(&path.join(STATE)).unwrap_or_default();
    let known = target(&Registry::new(config.to_path_buf()), &state.vault)
        .ok_or("no_vault: Open a notebook to save this to its Inbox.")?;
    if state.vault != known.id {
        // The files imported so far are in a vault that is gone.
        state = State {
            vault: known.id.clone(),
            ..State::default()
        };
        write_json(&path.join(STATE), &state).map_err(|error| error.to_string())?;
    }
    if open.as_ref().is_none_or(|(id, _)| *id != known.id) {
        let (vault, _) = crate::open_vault_at(&known.location, true, None, Some(data), &known.id)
            .map_err(|error| error.to_string())?;
        *open = Some((known.id.clone(), vault));
    }
    let vault = &open.as_ref().expect("the vault was just opened").1;
    for file in &files {
        import(vault, path, file, &mut state, settings, None)?;
    }
    let embeds = files
        .iter()
        .filter_map(|file| state.embeds.get(&key(file)))
        .cloned();
    let text = entry.text.trim_end();
    let body = std::iter::once(text.to_owned())
        .filter(|text| !text.trim().is_empty())
        .chain(embeds)
        .chain(cut_short)
        .collect::<Vec<_>>()
        .join("\n\n");
    let title = title(&entry.text, &files, &entry.created);
    let write = |now: Option<&str>| vault.capture_note("Inbox", &title, &body, "mobile", now, &[]);
    let receipt = match write(Some(&entry.created)) {
        // A clock Rust cannot read must not keep the capture out.
        Err(error) if error.code() == "invalid_now" => write(None),
        other => other,
    }
    .map_err(|error| error.to_string())?;
    remove(path).map_err(|error| error.to_string())?;
    Ok(Some(receipt.path))
}

fn key(file: &Path) -> String {
    file.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Imports one file once: the state names it before the import and keeps the
/// embed after it, so a repeated save neither imports it twice nor drops it.
fn import(
    vault: &Vault,
    entry: &Path,
    file: &Path,
    state: &mut State,
    settings: &CaptureSettings,
    note: Option<&str>,
) -> Result<String, String> {
    let key = key(file);
    if let Some(embed) = state.embeds.get(&key) {
        return Ok(embed.clone());
    }
    let size = fs::metadata(file).map_err(|error| error.to_string())?.len();
    if size > MAX_FILE {
        return Err(format!("too_large: {} is over 64 MB.", plain_name(file)));
    }
    let bytes = fs::read(file).map_err(|error| error.to_string())?;
    let name = plain_name(file);
    let earlier = (state.importing.as_deref() == Some(&key))
        .then(|| imported_before(vault, &name, &bytes))
        .flatten();
    let embed = match earlier {
        Some(path) => format!("![[{path}]]"),
        None => {
            state.importing = Some(key.clone());
            write_json(&entry.join(STATE), state).map_err(|error| error.to_string())?;
            vault
                .import_attachment_with_setting(
                    &bytes,
                    &name,
                    None,
                    note,
                    MAX_FILE,
                    settings.attachment_folder.as_deref(),
                )
                .map_err(|error| error.to_string())?
                .embed
        }
    };
    state.importing = None;
    state.embeds.insert(key, embed.clone());
    write_json(&entry.join(STATE), state).map_err(|error| error.to_string())?;
    Ok(embed)
}

/// The file an interrupted import left in the vault: same bytes under the
/// name it was asked for, or a numbered one.
fn imported_before(vault: &Vault, name: &str, bytes: &[u8]) -> Option<String> {
    let (stem, extension) = name.rsplit_once('.').unwrap_or((name, ""));
    vault
        .list_files()
        .ok()?
        .into_iter()
        .filter(|path| {
            let file = path.rsplit('/').next().unwrap_or(path);
            file.starts_with(stem) && file.ends_with(extension)
        })
        .find(|path| {
            vault
                .read_attachment(path, MAX_FILE)
                .is_ok_and(|found| found.as_slice() == bytes)
        })
}

/// Takes a saved entry out of the queue. The rename is what counts: after it
/// no part of the entry can be read as a capture again.
fn remove(path: &Path) -> io::Result<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let done = path.with_file_name(format!("{DONE}{name}"));
    fs::rename(path, &done)?;
    let _ = fs::remove_dir_all(done);
    Ok(())
}

/// What the Android capture screen calls. It loads this library itself, so it
/// works while the app's own page has never started.
#[cfg(target_os = "android")]
mod android {
    use std::{
        panic::{AssertUnwindSafe, catch_unwind},
        path::PathBuf,
    };

    use jni::{
        JNIEnv,
        objects::{JClass, JString},
        sys::{jboolean, jstring},
    };

    fn text(env: &mut JNIEnv<'_>, value: &JString<'_>) -> String {
        env.get_string(value).map(Into::into).unwrap_or_default()
    }

    /// Saves what waits; answers `Collected` as JSON, or null when it failed.
    /// The app's configuration and data share one folder on Android.
    #[unsafe(no_mangle)]
    extern "system" fn Java_cz_frostflake_desktop_FrostflakeCore_collect(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        // A panic must not cross into Java; the entry is still in the queue.
        catch_unwind(AssertUnwindSafe(|| super::collect(&data, &data)))
            .ok()
            .and_then(|result| serde_json::to_string(&result).ok())
            .and_then(|json| env.new_string(json).ok())
            .map_or(std::ptr::null_mut(), |json| json.into_raw())
    }

    #[unsafe(no_mangle)]
    extern "system" fn Java_cz_frostflake_desktop_FrostflakeCore_live(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        id: JString<'_>,
        live: jboolean,
    ) {
        super::set_live(&text(&mut env, &id), live != 0);
    }
}

#[cfg(test)]
#[path = "captures_tests.rs"]
mod tests;
