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
//! save that is cut short runs again and finds what the first one wrote. A
//! file the vault refuses does not hold up the rest: the note says it is
//! missing, and the file stays here until the user tries again or discards it.

use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs,
    io::{self, BufRead},
    path::{Path, PathBuf},
    sync::{Mutex, PoisonError},
};

use pkm_vault_fs::{DailySettings, Vault, VaultError};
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
/// The largest shared file: it is on the phone twice until it is in the notebook.
/// `CaptureQueue.kt` has the same.
pub const MAX_FILE: u64 = 2 * 1024 * 1024 * 1024;
/// How much of a first line becomes the title: all of any title somebody types,
/// but not a whole shared article. The body keeps all of it.
const TITLE_CHARS: usize = 500;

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
    /// The vault whose name the screen showed; empty when there was none.
    vault: String,
    /// The user picked that vault, instead of taking the one opened last.
    chosen: bool,
    /// `daily`: into the note of the day it was written, instead of the Inbox.
    place: String,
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
    /// Files this vault does not take, to the words saying why.
    refused: BTreeMap<String, String>,
    /// The note, once it is written and only refused files are left here.
    note: Option<String>,
    /// Its title, which becomes its file name when it is finished.
    title: String,
    /// Files that note shows: only their removal can still be pending.
    placed: BTreeSet<String>,
    /// The user asked to try a refused file again.
    retry: bool,
    /// The daily note it is being added to, as it was before.
    adding: Option<Adding>,
}

/// Says after a save that was cut short whether the words are in the note.
#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Adding {
    path: String,
    revision: String,
    /// How often the note had these very words already.
    times: usize,
}

/// A file still on the phone although the note of its capture is saved.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Refused {
    /// The entry and the file in it, for [`retry_refused`] and [`discard_refused`].
    pub id: String,
    pub file: String,
    /// What the user called it.
    pub name: String,
    pub problem: String,
    pub note: String,
}

/// Device settings the page keeps, copied here for saves without the page.
#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CaptureSettings {
    pub attachment_folder: Option<String>,
    /// How the daily notes of each notebook are named and made, by its id.
    pub daily: BTreeMap<String, DailySettings>,
}

impl CaptureSettings {
    /// `None` until the app has had this notebook open.
    pub fn daily_of(&self, vault: &str) -> Option<DailySettings> {
        self.daily.get(vault).cloned()
    }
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
    /// Files no vault took so far; the user decides about them.
    pub refused: Vec<Refused>,
    /// One was meant for a daily note that cannot be made, and went to the Inbox.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub no_day: bool,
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

/// Takes an entry back on screen, after any save in progress. False when that
/// or an earlier one has already moved it into the vault: writing to it now
/// would make a second note.
#[cfg(any(target_os = "android", test))]
pub fn claim(data: &Path, id: &str) -> bool {
    let _one = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
    let waits = entry_path(data, id).is_ok_and(|entry| {
        let state: State = read_json(&entry.join(STATE)).unwrap_or_default();
        entry.join(ENTRY).is_file() && state.note.is_none()
    });
    if waits {
        set_live(id, true);
    }
    waits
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

/// What the page says of its settings: `daily` is of the vault it has open.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PageSettings {
    pub attachment_folder: Option<String>,
    pub daily: Option<DailySettings>,
}

pub fn keep_settings(data: &Path, vault: Option<String>, page: PageSettings) -> io::Result<()> {
    let before = read_settings(data);
    let mut settings = before.clone();
    settings.attachment_folder = page.attachment_folder;
    if let (Some(vault), Some(daily)) = (vault, page.daily) {
        settings.daily.insert(vault, daily);
    }
    if settings == before {
        return Ok(());
    }
    write_json(&data.join(SETTINGS), &settings)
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
    for photo in files_in(&entry.join(CAMERA))? {
        // Still empty: the camera never wrote a photo.
        if fs::metadata(&photo)?.len() > 0 {
            files.push(photo);
        }
    }
    Ok(files)
}

/// The files of one folder, in name order (the screen numbers them). Empty
/// ones count: a finished file may be empty, and an unfinished one that is
/// was cut short before its first byte.
fn files_in(folder: &Path) -> io::Result<Vec<PathBuf>> {
    let folder = match fs::read_dir(folder) {
        Ok(folder) => folder,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut files = Vec::new();
    for item in folder {
        let item = item?;
        if item.file_type()?.is_file() {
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

/// The name a file is imported under. Another app may name it as no vault can
/// (`CON.txt`, `a:b.pdf`): then it gets the nearest portable name, so its
/// name is never what keeps it out.
fn portable_name(name: &str) -> String {
    let fits = |name: &str| pkm_core::attachments::check_attachment_name(name).is_ok();
    if fits(name) {
        return name.to_owned();
    }
    let (stem, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) => (
            stem,
            pkm_inbox::title_file_name(extension).unwrap_or_default(),
        ),
        None => (name, String::new()),
    };
    let stem = pkm_inbox::title_file_name(stem);
    let stem = stem.as_deref().unwrap_or("Shared file");
    [
        format!("{stem}.{extension}"),
        format!("_{stem}.{extension}"),
        stem.to_owned(),
        format!("_{stem}"),
    ]
    .into_iter()
    .find(|name| fits(name))
    .unwrap_or_else(|| "Shared file".into())
}

/// The note's title: the first line with words as it was typed, cut at a word
/// when it is very long. Text without words (only emoji, say) and captures
/// without text are named by what they hold and when they were made, because
/// a capture is never refused for its wording.
fn title(text: &str, files: &[PathBuf], created: &str) -> String {
    for line in text.lines() {
        let line = line.trim();
        let mut short: String = line.chars().take(TITLE_CHARS).collect();
        if short.len() < line.len()
            && let Some((words, _)) = short.rsplit_once(' ')
        {
            short = words.to_owned();
        }
        if has_words(&short) {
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
        if has_words(stem) {
            return stem.to_owned();
        }
    }
    format!("Capture {when}").trim().to_owned()
}

fn has_words(title: &str) -> bool {
    pkm_inbox::title_file_name(title).is_some()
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
        let state: State = read_json(&path.join(STATE)).unwrap_or_default();
        if state.note.is_some() && !state.retry {
            // Saved, except for what was refused: nothing to do until the user says so.
            match tidy(&path, &state) {
                Ok(refused) => result.refused.extend(refused),
                Err(error) => {
                    result.waiting += 1;
                    result.problem.get_or_insert(error.to_string());
                }
            }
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
        match save(
            &path,
            &entry,
            config,
            data,
            &settings,
            &mut open,
            &mut result.no_day,
        ) {
            Ok((note, refused)) => {
                if let Some(note) = note {
                    UNSEEN
                        .lock()
                        .unwrap_or_else(PoisonError::into_inner)
                        .push(note.clone());
                    result.saved.push(note);
                }
                result.refused.extend(refused);
            }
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
        embeds.push(
            import(vault, &entry, file, &mut state, &settings, note).map_err(|error| {
                let (Problem::Refused(words) | Problem::Later(words)) = error;
                format!("The photo is not in this note: {words} It is kept for the Inbox.")
            })?,
        );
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

/// The vault for an entry: its own while the app knows it, also when that is
/// away or read-only for now, because a capture does not change notebooks
/// behind the user's back. Only one without a vault, or whose vault was taken
/// off the list, goes to the writable vault opened last.
fn target(registry: &Registry, wanted: &str) -> Result<KnownVault, String> {
    let vaults = registry.list();
    if let Some(own) = vaults.iter().find(|vault| vault.id == wanted) {
        if !own.location.is_dir() {
            return Err(format!(
                "vault_away: “{}” cannot be reached right now.",
                own.name
            ));
        }
        if !own.writable {
            return Err(format!(
                "vault_read_only: “{}” is read-only right now.",
                own.name
            ));
        }
        return Ok(own.clone());
    }
    vaults
        .into_iter()
        .find(|vault| vault.writable && vault.location.is_dir())
        .ok_or_else(|| "no_vault: Open a notebook to save this to its Inbox.".into())
}

/// Saves one entry: the note written, if any, and the files left behind
/// because the vault refused them. Without such files the entry is gone.
fn save(
    path: &Path,
    entry: &Entry,
    config: &Path,
    data: &Path,
    settings: &CaptureSettings,
    open: &mut Option<(String, Vault)>,
    no_day: &mut bool,
) -> Result<(Option<String>, Vec<Refused>), String> {
    let mut state: State = read_json(&path.join(STATE)).unwrap_or_default();
    // Trying refused files again: the text and the rest are in this note.
    let earlier = state.note.clone();
    let files: Vec<PathBuf> = files(path)
        .map_err(|error| error.to_string())?
        .into_iter()
        .filter(|file| !state.placed.contains(&key(file)))
        .collect();
    let (text, cut_short) = match &earlier {
        // The link is written once the notebook is open.
        Some(_) => (String::new(), Vec::new()),
        None => (
            entry.text.trim_end().to_owned(),
            files_in(&path.join(INCOMING))
                .map_err(|error| error.to_string())?
                .iter()
                .map(|file| {
                    format!(
                        "{} was not received completely. Share it again.",
                        plain_name(file)
                    )
                })
                .collect(),
        ),
    };
    if earlier.is_none() && text.trim().is_empty() && files.is_empty() && cut_short.is_empty() {
        remove(path).map_err(|error| error.to_string())?;
        return Ok((None, Vec::new()));
    }
    let registry = Registry::new(config.to_path_buf());
    // A choice made after a first attempt was cut short counts, not where that
    // one went. Once the note is written, its files belong with it.
    let choice = entry.chosen
        && state.note.is_none()
        && registry.list().iter().any(|vault| vault.id == entry.vault);
    let wanted = if state.vault.is_empty() || choice {
        &entry.vault
    } else {
        &state.vault
    };
    let known = target(&registry, wanted)?;
    if state.vault != known.id {
        // What was imported so far is in a vault that is gone, and this one
        // may take what that one refused.
        state = State {
            vault: known.id.clone(),
            note: state.note,
            title: state.title,
            placed: state.placed,
            retry: state.retry,
            ..State::default()
        };
        write_state(path, &state)?;
    }
    if open.as_ref().is_none_or(|(id, _)| *id != known.id) {
        let (vault, _) = crate::open_vault_at(&known.location, true, None, Some(data), &known.id)
            .map_err(|error| error.to_string())?;
        *open = Some((known.id.clone(), vault));
    }
    let vault = &open.as_ref().expect("the vault was just opened").1;
    let mut embeds = Vec::new();
    let mut missing = Vec::new();
    for file in &files {
        if !state.refused.contains_key(&key(file)) {
            match import(vault, path, file, &mut state, settings, None) {
                Ok(embed) => {
                    embeds.push(embed);
                    continue;
                }
                Err(Problem::Later(words)) => return Err(words),
                Err(Problem::Refused(words)) => {
                    // Before the note: a repeated save must write the same one.
                    state.importing = None;
                    state.refused.insert(key(file), words);
                    write_state(path, &state)?;
                }
            }
        }
        missing.push(format!(
            "{} is not in this notebook: {} It is still on the phone. Open Quick capture to try again or discard it.",
            plain_name(file),
            state.refused[&key(file)]
        ));
    }
    if earlier.is_some() {
        missing.clear();
        if embeds.is_empty() {
            state.retry = false;
            write_state(path, &state)?;
            let refused = tidy(path, &state).map_err(|error| error.to_string())?;
            return Ok((None, refused));
        }
    }
    let named: Vec<PathBuf> = files
        .iter()
        .filter(|file| earlier.is_none() || state.embeds.contains_key(&key(file)))
        .cloned()
        .collect();
    let title = title(
        if earlier.is_some() { "" } else { &entry.text },
        &named,
        &entry.created,
    );
    let text = match &earlier {
        Some(note) => {
            let name = link_name(vault, note, &state.title, &entry.created);
            format!("Belongs to [[{name}]]")
        }
        None => text,
    };
    let body = std::iter::once(text)
        .filter(|text| !text.trim().is_empty())
        .chain(embeds)
        .chain(missing)
        .chain(cut_short)
        .collect::<Vec<_>>()
        .join("\n\n");
    let daily = entry.place == "daily" && earlier.is_none();
    let added = if daily {
        let settings = settings
            .daily_of(&known.id)
            .unwrap_or_else(|| vault.daily_settings());
        let added = add_to_day(vault, path, &entry.created, &settings, &mut state, &body)?;
        *no_day |= added.is_none();
        added
    } else {
        None
    };
    let note = match added {
        Some(note) => note,
        None => {
            let write =
                |now: Option<&str>| vault.capture_note(None, &title, &body, "mobile", now, &[]);
            match write(Some(&entry.created)) {
                // A clock Rust cannot read must not keep the capture out.
                Err(error) if error.code() == "invalid_now" => write(None),
                other => other,
            }
            .map_err(|error| error.to_string())?
            .path
        }
    };
    if state.refused.is_empty() {
        remove(path).map_err(|error| error.to_string())?;
        return Ok((Some(note), Vec::new()));
    }
    state
        .placed
        .extend(std::mem::take(&mut state.embeds).into_keys());
    if earlier.is_none() {
        state.note = Some(note.clone());
        state.title = title;
    }
    state.retry = false;
    write_state(path, &state)?;
    let refused = tidy(path, &state).map_err(|error| error.to_string())?;
    Ok((Some(note), refused))
}

/// Adds the words at the end of the note of the day they were written on, as a
/// paragraph of their own, and makes that note when there is none. `None` when
/// this notebook cannot have one, by its settings; then the Inbox takes them.
fn add_to_day(
    vault: &Vault,
    entry: &Path,
    created: &str,
    settings: &DailySettings,
    state: &mut State,
    body: &str,
) -> Result<Option<String>, String> {
    let Some(day) = created
        .get(..10)
        .and_then(|day| pkm_core::task_dates::parse_natural_date(day, day))
    else {
        return Ok(None);
    };
    // Something else may be writing the same note: sync, or the app itself.
    for _ in 0..8 {
        let path = match vault.daily_note_unasked(&day, settings, Some(created)) {
            Ok(Some(note)) => note.path,
            Ok(None) => return Ok(None),
            Err(VaultError::Daily(_) | VaultError::Rule(_)) => return Ok(None),
            Err(error) => return Err(error.to_string()),
        };
        let note = vault.read_note(&path).map_err(|error| error.to_string())?;
        let revision = note.revision().to_string();
        let times = times_in(note.source(), body);
        if let Some(before) = &state.adding
            && before.path == path
            && before.revision != revision
            && times > before.times
        {
            // The save that was cut short did write them.
            return Ok(Some(path));
        }
        state.adding = Some(Adding {
            path: path.clone(),
            revision,
            times,
        });
        write_state(entry, state)?;
        let patch = pkm_core::artifact::plan_append(note.source(), body);
        match vault.edit_note_patches(&path, note.revision(), &[patch], None) {
            Ok(_) => return Ok(Some(path)),
            Err(error) if error.code() == "conflict" => {}
            Err(error) => return Err(error.to_string()),
        }
    }
    Err("Today’s note is being changed. This will be tried again.".into())
}

/// How often these lines are in the note, as whole lines.
fn times_in(source: &str, body: &str) -> usize {
    let wanted: Vec<&str> = body.lines().collect();
    let lines: Vec<&str> = source.lines().collect();
    lines
        .windows(wanted.len().max(1))
        .filter(|lines| *lines == wanted)
        .count()
}

fn write_state(entry: &Path, state: &State) -> Result<(), String> {
    write_json(&entry.join(STATE), state).map_err(|error| error.to_string())
}

/// How the saved note is linked: by its name, which still finds it after it is
/// filed. Finishing it names it after its title, so when the name it was saved
/// under is gone, the note this capture made under its title is meant.
fn link_name(vault: &Vault, note: &str, title: &str, created: &str) -> String {
    let name = |path: &str| {
        let name = path.rsplit('/').next().unwrap_or(path);
        name.strip_suffix(".md").unwrap_or(name).to_owned()
    };
    let saved = name(note);
    let Some(wanted) = pkm_inbox::title_file_name(title) else {
        return saved;
    };
    let names: Vec<(String, String)> = vault
        .list_files()
        .unwrap_or_default()
        .into_iter()
        .filter(|path| path.ends_with(".md"))
        .map(|path| (name(&path), path))
        .collect();
    if names.iter().any(|(name, _)| *name == saved) {
        return saved;
    }
    let numbered = |name: &str| {
        name.strip_prefix(&wanted).is_some_and(|rest| {
            rest.is_empty()
                || rest.strip_prefix(' ').is_some_and(|number| {
                    !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit())
                })
        })
    };
    names
        .into_iter()
        .filter(|(name, _)| numbered(name))
        .find(|(_, path)| {
            vault.read_note(path).is_ok_and(|note| {
                pkm_rules::NoteFacts::new(path, note.source()).text("created") == created
            })
        })
        .map_or(saved, |(name, _)| name)
}

/// Removes what the note shows from a saved entry and lists what is left: the
/// refused files. Without any the entry goes too.
fn tidy(path: &Path, state: &State) -> io::Result<Vec<Refused>> {
    let mut left = Vec::new();
    for file in files(path)? {
        let key = key(&file);
        if state.placed.contains(&key) {
            fs::remove_file(&file)?;
            continue;
        }
        left.push(Refused {
            id: self::key(path),
            name: plain_name(&file),
            problem: state.refused.get(&key).cloned().unwrap_or_default(),
            note: state.note.clone().unwrap_or_default(),
            file: key,
        });
    }
    if left.is_empty() {
        remove(path)?;
    }
    Ok(left)
}

/// Tries one refused file again, in the vault its note is in.
#[cfg(any(target_os = "android", test))]
pub fn retry_refused(config: &Path, data: &Path, id: &str, file: &str) -> Collected {
    {
        let _one = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
        let again = entry_path(data, id).and_then(|entry| {
            let Some(mut state) = read_json::<State>(&entry.join(STATE)) else {
                return Ok(());
            };
            if state.note.is_some() && state.refused.remove(file).is_some() {
                state.retry = true;
                write_json(&entry.join(STATE), &state)?;
            }
            Ok(())
        });
        if let Err(error) = again {
            log_line!("pkm-desktop: a refused file was not tried again: {error}");
        }
    }
    collect(config, data)
}

/// Throws one refused file away, because the user said so.
#[cfg(any(target_os = "android", test))]
pub fn discard_refused(data: &Path, id: &str, file: &str) -> io::Result<()> {
    let _one = SAVING.lock().unwrap_or_else(PoisonError::into_inner);
    let entry = entry_path(data, id)?;
    let Some(mut state) = read_json::<State>(&entry.join(STATE)) else {
        return Ok(());
    };
    if state.note.is_none() || state.refused.remove(file).is_none() {
        return Err(io::Error::other("That file was not refused."));
    }
    if let Some(found) = files(&entry)?.into_iter().find(|found| key(found) == file) {
        fs::remove_file(found)?;
    }
    write_json(&entry.join(STATE), &state)?;
    if !state.retry {
        tidy(&entry, &state)?;
    }
    Ok(())
}

fn key(file: &Path) -> String {
    file.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Why a file was not imported.
enum Problem {
    /// This file: trying it again by itself would end the same way.
    Refused(String),
    /// The vault or the phone at this moment: the whole entry waits.
    Later(String),
}

impl From<pkm_vault_fs::VaultError> for Problem {
    fn from(error: pkm_vault_fs::VaultError) -> Self {
        match error.code() {
            "storage_full" | "sync_failed" | "vault_busy" | "exists" | "read_only"
            | "damaged_state" | "recovery_required" => Self::Later(error.to_string()),
            "too_large" => Self::Refused(TOO_LARGE.into()),
            code => Self::Refused(format!("the notebook did not take it ({code}).")),
        }
    }
}

const TOO_LARGE: &str = "it is over 2 GB.";

/// Imports one file once: the state names it before the import and keeps the
/// embed after it, so a repeated save neither imports it twice nor drops it.
fn import(
    vault: &Vault,
    entry: &Path,
    file: &Path,
    state: &mut State,
    settings: &CaptureSettings,
    note: Option<&str>,
) -> Result<String, Problem> {
    let unreadable = |_| Problem::Refused("the phone could not read it.".into());
    let key = key(file);
    if let Some(embed) = state.embeds.get(&key) {
        return Ok(embed.clone());
    }
    // Copied piece by piece: a phone may not have the memory for a whole video.
    let mut source = fs::File::open(file).map_err(unreadable)?;
    let size = source.metadata().map_err(unreadable)?.len();
    if size > MAX_FILE {
        return Err(Problem::Refused(TOO_LARGE.into()));
    }
    let name = portable_name(&plain_name(file));
    let earlier = (state.importing.as_deref() == Some(&key))
        .then(|| imported_before(vault, &name, file))
        .flatten();
    let embed = match earlier {
        Some(path) => format!("![[{path}]]"),
        None => {
            state.importing = Some(key.clone());
            write_state(entry, state).map_err(Problem::Later)?;
            vault
                .import_attachment_from(
                    &mut source,
                    size,
                    &name,
                    None,
                    note,
                    settings.attachment_folder.as_deref(),
                )?
                .embed
        }
    };
    state.importing = None;
    state.embeds.insert(key, embed.clone());
    write_state(entry, state).map_err(Problem::Later)?;
    Ok(embed)
}

/// The file an interrupted import left in the vault: same bytes under the
/// name it was asked for, or a numbered one.
fn imported_before(vault: &Vault, name: &str, brought: &Path) -> Option<String> {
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
                .external_path(path)
                .is_ok_and(|found| same_bytes(&found, brought).unwrap_or(false))
        })
}

fn same_bytes(one: &Path, other: &Path) -> io::Result<bool> {
    let (one, other) = (fs::File::open(one)?, fs::File::open(other)?);
    if one.metadata()?.len() != other.metadata()?.len() {
        return Ok(false);
    }
    let (mut one, mut other) = (io::BufReader::new(one), io::BufReader::new(other));
    loop {
        let (left, right) = (one.fill_buf()?, other.fill_buf()?);
        let length = left.len().min(right.len());
        if length == 0 {
            return Ok(left.len() == right.len());
        }
        if left[..length] != right[..length] {
            return Ok(false);
        }
        one.consume(length);
        other.consume(length);
    }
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
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_collect(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        answer(&mut env, || {
            let collected = super::collect(&data, &data);
            crate::background_sync::wrote_without_app(&data);
            collected
        })
    }

    /// [`super::claim`].
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_claim(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        id: JString<'_>,
    ) -> jboolean {
        let data = PathBuf::from(text(&mut env, &data));
        super::claim(&data, &text(&mut env, &id)).into()
    }

    /// [`super::retry_refused`], answered like `collect`.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_retry(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        id: JString<'_>,
        file: JString<'_>,
    ) -> jstring {
        let data = PathBuf::from(text(&mut env, &data));
        let (id, file) = (text(&mut env, &id), text(&mut env, &file));
        answer(&mut env, || {
            let collected = super::retry_refused(&data, &data, &id, &file);
            crate::background_sync::wrote_without_app(&data);
            collected
        })
    }

    /// [`super::discard_refused`]; false when the file is still there.
    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_drop(
        mut env: JNIEnv<'_>,
        _class: JClass<'_>,
        data: JString<'_>,
        id: JString<'_>,
        file: JString<'_>,
    ) -> jboolean {
        let data = PathBuf::from(text(&mut env, &data));
        let (id, file) = (text(&mut env, &id), text(&mut env, &file));
        catch_unwind(AssertUnwindSafe(|| {
            super::discard_refused(&data, &id, &file)
        }))
        .is_ok_and(|result| result.is_ok())
        .into()
    }

    fn answer(env: &mut JNIEnv<'_>, work: impl FnOnce() -> super::Collected) -> jstring {
        // A panic must not cross into Java; the entry is still in the queue.
        catch_unwind(AssertUnwindSafe(work))
            .ok()
            .and_then(|result| serde_json::to_string(&result).ok())
            .and_then(|json| env.new_string(json).ok())
            .map_or(std::ptr::null_mut(), |json| json.into_raw())
    }

    #[unsafe(no_mangle)]
    extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_live(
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
