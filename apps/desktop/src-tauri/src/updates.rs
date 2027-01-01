//! New versions of the app (docs/updates.md). The Tauri updater looks for
//! one, downloads it and checks its signature; this module says when, keeps
//! the download until the person restarts, and puts it in place so that a
//! step that fails leaves the installed app as it was.
//!
//! Nothing here restarts by itself: only `update_restart` does, on a click.

use std::{
    fs::{self, OpenOptions},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Error, Update, UpdaterExt};

use crate::{busy, durable_file::write_file_durably};

#[cfg(target_os = "linux")]
#[path = "updates_flatpak.rs"]
mod flatpak;

/// The version this build was made as. Only release builds have one; a build
/// of one's own must not replace itself with somebody else's.
const VERSION: Option<&str> = option_env!("FROSTFLAKE_VERSION");
/// The channel a fresh install follows.
const CHANNEL: Option<&str> = option_env!("FROSTFLAKE_CHANNEL");
/// The public half of the signing key: the file is empty until the owner has
/// made one. Tests build with a key of their own.
const KEY: &str = match option_env!("FROSTFLAKE_UPDATE_PUBKEY") {
    Some(key) => key,
    None => include_str!("../updates.pub"),
};
/// Where the channels are. Set when the app is built, never when it runs.
const RELEASES: &str = match option_env!("FROSTFLAKE_UPDATE_BASE") {
    Some(base) => base,
    None => "https://github.com/ondreu/frostflake/releases/download",
};

/// The first look waits until the start is long over; then one every few hours.
const FIRST_LOOK: Duration = Duration::from_secs(match option_env!("FROSTFLAKE_UPDATE_FIRST") {
    Some(_) => 2,
    None => 30,
});
const LOOK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// A connection that says nothing for this long is broken.
const SILENCE: Duration = Duration::from_secs(60);
/// What a restart gives the work in progress, before it asks the person to try later.
const PATIENCE: Duration = Duration::from_secs(20);
const QUIET: Duration = Duration::from_millis(400);

/// How this copy of the app gets a new version.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
// Each platform makes only some of them.
#[allow(dead_code)]
enum Way {
    /// It replaces itself.
    Itself,
    /// It downloads the new version and the system installs it.
    System,
    Deb,
    /// Flatpak replaces it, when the app or the system asks.
    Flatpak,
    /// From a store, or built without the installer.
    Store,
    /// A release build made without a signing key.
    ByHand,
    /// Somebody's own build.
    Own,
}

impl Way {
    /// Whether the app looks for new versions.
    fn looks(self) -> bool {
        matches!(self, Self::Itself | Self::System | Self::Flatpak)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Channel {
    #[default]
    Nightly,
    Beta,
    /// Finished versions; there is none yet.
    Stable,
}

impl Channel {
    fn built_for(name: Option<&str>) -> Self {
        match name {
            Some("beta") => Self::Beta,
            Some("stable") => Self::Stable,
            _ => Self::Nightly,
        }
    }

    /// The release whose files the channel follows; it is replaced each time.
    fn manifest(self) -> String {
        let release = match self {
            Self::Nightly => "nightly",
            Self::Beta => "beta",
            Self::Stable => "stable",
        };
        format!("{RELEASES}/{release}/latest.json")
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Idle,
    Looking,
    Downloading,
    Restarting,
}

/// What went wrong; the page has the words.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
// Each platform meets only some of them.
#[allow(dead_code)]
enum Trouble {
    Unreachable,
    /// The channel has no version for this computer.
    Nothing,
    Interrupted,
    /// The download is not what was signed.
    Signature,
    DiskFull,
    /// The app's folder cannot be written to.
    NoAccess,
    /// Files are still being written.
    Busy,
    /// A device is being added, or this one is joining.
    Pairing,
    /// Another window, or an AI client, runs from the same file.
    OtherWindow,
    /// Flatpak could not update the app, or was not allowed to.
    Flatpak,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Version {
    version: String,
    notes: String,
}

/// What is kept between starts, in the app's configuration folder.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    channel: Option<Channel>,
    manual: bool,
    /// What the versions seen last say of themselves.
    seen: Vec<Version>,
}

impl Saved {
    fn note(&mut self, version: &str, notes: Option<&str>) {
        let notes = notes.unwrap_or_default().trim().to_owned();
        self.seen.retain(|one| one.version != version);
        self.seen.push(Version {
            version: version.to_owned(),
            notes,
        });
        // The one that runs and the one that waits, with one to spare.
        let extra = self.seen.len().saturating_sub(3);
        self.seen.drain(..extra);
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct View {
    way: Way,
    version: String,
    channel: Channel,
    automatic: bool,
    phase: Phase,
    /// Downloaded, checked and waiting for a restart.
    ready: Option<Version>,
    /// The version being downloaded, and how much of it is here.
    coming: Option<String>,
    percent: Option<u8>,
    /// The last look found nothing newer. `Some(version)`: what the channel has.
    newest: Option<String>,
    trouble: Option<Trouble>,
    /// What changed in the version that runs.
    changes: Option<String>,
}

struct State {
    saved: Saved,
    phase: Phase,
    ready: Option<Version>,
    coming: Option<(String, Option<u8>)>,
    newest: Option<String>,
    trouble: Option<Trouble>,
}

pub struct Updates {
    way: Way,
    version: String,
    settings: PathBuf,
    /// Holds the one download that waits. It may be deleted at any time.
    folder: PathBuf,
    state: Mutex<State>,
}

impl Updates {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn channel(&self) -> Channel {
        // A Flatpak follows the branch it was installed from.
        if self.way == Way::Flatpak {
            return Channel::built_for(CHANNEL);
        }
        self.state()
            .saved
            .channel
            .unwrap_or(Channel::built_for(CHANNEL))
    }

    fn package(&self) -> PathBuf {
        self.folder.join("update.apk")
    }

    fn manifest(&self) -> PathBuf {
        self.folder.join("update.json")
    }

    fn view(&self) -> View {
        let channel = self.channel();
        let state = self.state();
        View {
            way: self.way,
            version: self.version.clone(),
            channel,
            automatic: !state.saved.manual,
            phase: state.phase,
            ready: state.ready.clone(),
            coming: state.coming.as_ref().map(|(version, _)| version.clone()),
            percent: state.coming.as_ref().and_then(|(_, percent)| *percent),
            newest: state.newest.clone(),
            trouble: state.trouble,
            changes: state
                .saved
                .seen
                .iter()
                .find(|one| one.version == self.version && !one.notes.is_empty())
                .map(|one| one.notes.clone()),
        }
    }

    /// Changes the state, saves what is kept, and tells the page.
    fn change(&self, app: &AppHandle, change: impl FnOnce(&mut State)) {
        {
            let mut state = self.state();
            let before = state.saved.clone();
            change(&mut state);
            if state.saved != before
                && let Ok(text) = serde_json::to_vec_pretty(&state.saved)
                && write_file_durably(&self.settings, &text, None).is_err()
            {
                log_line!("updates: the choice could not be saved");
            }
        }
        let _ = app.emit("pkm-update", self.view());
    }

    fn forget_download(&self) {
        // The manifest first: without it a package is never looked at.
        let _ = fs::remove_file(self.manifest());
        let _ = fs::remove_file(self.package());
    }
}

fn way(app: &AppHandle) -> Way {
    if VERSION.is_none() {
        return Way::Own;
    }
    #[cfg(target_os = "linux")]
    if Path::new("/.flatpak-info").exists() {
        return Way::Flatpak;
    }
    #[cfg(target_os = "android")]
    if !android::present() {
        return Way::Store;
    }
    #[cfg(target_os = "linux")]
    {
        use tauri::utils::{config::BundleType, platform::bundle_type};
        match bundle_type() {
            Some(BundleType::Deb) => return Way::Deb,
            Some(BundleType::AppImage) if app_image(app).is_some() => {}
            _ => return Way::Own,
        }
    }
    let _ = app;
    if KEY.trim().is_empty() {
        Way::ByHand
    } else if cfg!(target_os = "android") {
        Way::System
    } else {
        Way::Itself
    }
}

/// The AppImage this process runs from. A program started from a terminal
/// inside another AppImage inherits that one's variables, so the running file
/// has to be in the folder they name.
#[cfg(target_os = "linux")]
fn app_image(app: &AppHandle) -> Option<PathBuf> {
    let env = app.env();
    let folder = PathBuf::from(env.appdir.as_ref()?).canonicalize().ok()?;
    let running = std::env::current_exe().ok()?.canonicalize().ok()?;
    running
        .starts_with(folder)
        .then(|| PathBuf::from(env.appimage.as_ref()?).canonicalize().ok())?
}

fn trouble_of(error: &Error, downloading: bool) -> Trouble {
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::SignedVersionMismatch { .. }
        | Error::MissingSignedVersion => Trouble::Signature,
        Error::ReleaseNotFound | Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            Trouble::Nothing
        }
        Error::Reqwest(_) | Error::Network(_) if downloading => Trouble::Interrupted,
        Error::Reqwest(_) | Error::Network(_) | Error::Serialization(_) => Trouble::Unreachable,
        Error::Io(error) => trouble_with(error),
        _ => Trouble::Failed,
    }
}

fn trouble_with(error: &io::Error) -> Trouble {
    match error.kind() {
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => Trouble::DiskFull,
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem => Trouble::NoAccess,
        _ => Trouble::Failed,
    }
}

/// The temporary name of a new version beside the installed one.
fn beside(installed: &Path) -> Option<PathBuf> {
    let name = installed.file_name()?.to_string_lossy();
    Some(installed.with_file_name(format!(".{name}.update")))
}

/// Whether the folder of the installed app takes a new file. Asked before a
/// download of a hundred megabytes that could not be used.
fn can_replace(installed: &Path) -> io::Result<()> {
    let probe = beside(installed).ok_or(io::ErrorKind::InvalidInput)?;
    // What a crash left there. A link goes itself, never what it leads to.
    let _ = fs::remove_file(&probe);
    // Only a file made here, now: writing to one that is there would empty
    // whatever a link by this name leads to.
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)?;
    fs::remove_file(probe)
}

/// Puts `bytes` in place of `installed`: written whole beside it, then renamed
/// over it. Whatever stops this, one of the two versions is there whole. (The
/// updater's own way moves the app away first and writes it in place.)
fn replace(installed: &Path, bytes: &[u8]) -> io::Result<()> {
    let new = beside(installed).ok_or(io::ErrorKind::InvalidInput)?;
    let done = (|| {
        let _ = fs::remove_file(&new);
        let mut file = OpenOptions::new().write(true).create_new(true).open(&new)?;
        file.write_all(bytes)?;
        file.set_permissions(fs::metadata(installed)?.permissions())?;
        file.sync_all()?;
        drop(file);
        fs::rename(&new, installed)
    })();
    if done.is_err() {
        let _ = fs::remove_file(&new);
        return done;
    }
    // The new version is there; only a power cut could still bring the old one back.
    #[cfg(unix)]
    if let Some(folder) = installed.parent() {
        let _ = fs::File::open(folder).and_then(|folder| folder.sync_all());
    }
    done
}

fn percent(done: u64, whole: Option<u64>) -> Option<u8> {
    let whole = whole.filter(|whole| *whole > 0)?;
    Some((done.min(whole) * 100 / whole) as u8)
}

/// The updater for the chosen channel. `found` gets what the channel has,
/// also when that is not newer.
fn updater(
    app: &AppHandle,
    channel: Channel,
    found: Arc<Mutex<Option<Version>>>,
) -> Result<tauri_plugin_updater::Updater, Error> {
    let builder = app
        .updater_builder()
        .pubkey(KEY.trim())
        .endpoints(vec![channel.manifest().parse()?])?
        .configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(20))
                .read_timeout(SILENCE)
        })
        // Newer only: never the same version again, never an older one.
        .version_comparator(move |current, release| {
            *found.lock().unwrap_or_else(PoisonError::into_inner) = Some(Version {
                version: release.version.to_string(),
                notes: release.notes.clone().unwrap_or_default(),
            });
            release.version > current
        });
    #[cfg(target_os = "android")]
    let builder = builder.target(format!("android-{}", std::env::consts::ARCH));
    // A release announces no Flatpak: the version is that of its AppImage.
    #[cfg(target_os = "linux")]
    let builder = if app.state::<Updates>().way == Way::Flatpak {
        builder.target(format!("linux-{}-appimage", std::env::consts::ARCH))
    } else {
        builder
    };
    #[cfg(windows)]
    let builder = {
        let app = app.clone();
        builder.on_before_exit(move || last_words(&app))
    };
    builder.build()
}

/// What the app does when it ends; an update on Windows ends it without the usual way.
#[cfg(not(target_os = "android"))]
fn last_words(app: &AppHandle) {
    crate::ai::stop(app);
    if let Some(open) = app.state::<crate::Session>().get() {
        open.vault.save_index();
    }
}

/// How the name of this computer's package ends (scripts/updates_manifest.mjs).
const PACKAGE: &str = if cfg!(target_os = "android") {
    ".apk"
} else if cfg!(windows) {
    "-setup.exe"
} else {
    ".AppImage"
};

/// Whether the signature names a package for this kind of computer. The
/// manifest is not signed: it could announce another package of the same
/// version, which is just as genuine and would not start here. Only to be asked
/// after the updater has checked the signature, which covers the name.
fn for_this_computer(signature: &str) -> Result<(), Trouble> {
    use base64::Engine as _;
    let text = base64::engine::general_purpose::STANDARD
        .decode(signature.trim())
        .ok()
        .and_then(|text| String::from_utf8(text).ok())
        .ok_or(Trouble::Signature)?;
    let name = text
        .lines()
        .nth(2)
        .and_then(|line| line.strip_prefix("trusted comment: "))
        .and_then(|comment| {
            comment
                .split('\t')
                .find_map(|field| field.strip_prefix("file:"))
        });
    match name {
        Some(name) if name.ends_with(&format!("-{}{PACKAGE}", std::env::consts::ARCH)) => Ok(()),
        _ => {
            log_line!("updates: the download is signed for another kind of computer");
            Err(Trouble::Signature)
        }
    }
}

#[cfg(not(target_os = "android"))]
async fn ask(updater: &tauri_plugin_updater::Updater, _: Channel) -> Result<Option<Update>, Error> {
    updater.check().await
}

#[cfg(not(target_os = "android"))]
async fn fetch(update: &Update, mut told: impl FnMut(Option<u8>)) -> Result<Vec<u8>, Error> {
    let mut done = 0;
    update
        .download(
            |piece, whole| {
                done += piece as u64;
                told(percent(done, whole));
            },
            || {},
        )
        .await
}

/// The updater's own requests need a certificate store that has to be set up
/// from Java on Android, so there the app's own client fetches both files. The
/// updater still reads the manifest and checks the signature.
#[cfg(target_os = "android")]
async fn ask(
    updater: &tauri_plugin_updater::Updater,
    channel: Channel,
) -> Result<Option<Update>, Error> {
    let manifest =
        tauri::async_runtime::spawn_blocking(move || plain::manifest(&channel.manifest()))
            .await??;
    updater.restore_update(manifest)
}

#[cfg(target_os = "android")]
async fn fetch(
    update: &Update,
    told: impl FnMut(Option<u8>) + Send + 'static,
) -> Result<Vec<u8>, Error> {
    let address = update.download_url.to_string();
    let bytes =
        tauri::async_runtime::spawn_blocking(move || plain::package(&address, told)).await??;
    update.verify(&bytes)?;
    Ok(bytes)
}

#[cfg(any(target_os = "android", test))]
mod plain {
    use super::{Error, SILENCE, percent};
    use std::{io::Read, time::Duration};

    /// Larger than any version of the app.
    const MOST: u64 = 600 << 20;

    fn get(address: &str) -> Result<ureq::Body, ureq::Error> {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .timeout_connect(Some(Duration::from_secs(20)))
            .timeout_recv_response(Some(SILENCE))
            // For the whole file: a slow phone network, not a dead one.
            .timeout_recv_body(Some(Duration::from_secs(60 * 60)))
            .build()
            .into();
        Ok(agent.get(address).call()?.into_body())
    }

    pub fn manifest(address: &str) -> Result<serde_json::Value, Error> {
        let mut body = match get(address) {
            Ok(body) => body,
            Err(ureq::Error::StatusCode(404)) => return Err(Error::ReleaseNotFound),
            Err(error) => return Err(Error::Network(error.to_string())),
        };
        let text = body
            .read_to_string()
            .map_err(|error| Error::Network(error.to_string()))?;
        Ok(serde_json::from_str(&text)?)
    }

    pub fn package(address: &str, mut told: impl FnMut(Option<u8>)) -> Result<Vec<u8>, Error> {
        let body = get(address).map_err(|error| Error::Network(error.to_string()))?;
        let whole = body.content_length();
        let mut reader = body.into_with_config().limit(MOST).reader();
        let mut bytes = Vec::new();
        let mut piece = vec![0; 256 << 10];
        loop {
            let read = reader
                .read(&mut piece)
                .map_err(|error| Error::Network(error.to_string()))?;
            if read == 0 {
                break;
            }
            bytes.extend_from_slice(&piece[..read]);
            told(percent(bytes.len() as u64, whole));
        }
        Ok(bytes)
    }
}

/// The version downloaded before, if it is whole and newer than this one.
fn kept(updater: &tauri_plugin_updater::Updater, updates: &Updates) -> Option<(Update, Vec<u8>)> {
    let manifest = fs::read(updates.manifest()).ok()?;
    let update = serde_json::from_slice(&manifest)
        .ok()
        .and_then(|manifest| updater.restore_update(manifest).ok().flatten());
    let bytes = update.and_then(|update| {
        let bytes = fs::read(updates.package()).ok()?;
        update.verify(&bytes).ok()?;
        for_this_computer(&update.signature).ok()?;
        Some((update, bytes))
    });
    if bytes.is_none() {
        updates.forget_download();
    }
    bytes
}

fn version_of(update: &Update) -> Version {
    Version {
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
    }
}

/// Finds what a start before this one downloaded.
async fn find_kept(app: &AppHandle) {
    let work = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let updates = work.state::<Updates>();
        let ready = updater(&work, updates.channel(), Arc::default())
            .ok()
            .and_then(|updater| kept(&updater, &updates))
            .map(|(update, _)| version_of(&update));
        if ready.is_some() {
            updates.change(&work, |state| state.ready = ready);
        }
    })
    .await;
}

/// Looks for a newer version and downloads it. One at a time.
async fn look(app: &AppHandle, asked: bool) {
    let updates = app.state::<Updates>();
    if !updates.way.looks() {
        return;
    }
    {
        let mut state = updates.state();
        if state.phase != Phase::Idle {
            return;
        }
        state.phase = Phase::Looking;
    }
    updates.change(app, |state| state.newest = None);
    let outcome = search(app, &updates).await;
    updates.change(app, |state| {
        state.phase = Phase::Idle;
        state.coming = None;
        match outcome {
            Ok(newest) => {
                state.newest = newest;
                state.trouble = None;
            }
            // Being offline is no news, unless somebody asked.
            Err(Trouble::Unreachable | Trouble::Nothing) if !asked => {}
            Err(trouble) => state.trouble = Some(trouble),
        }
    });
}

/// `Some(version)`: nothing newer, the channel has this one.
async fn search(app: &AppHandle, updates: &Updates) -> Result<Option<String>, Trouble> {
    let channel = updates.channel();
    let found = Arc::default();
    let updater = updater(app, channel, Arc::clone(&found)).map_err(|error| {
        log_line!("updates: {error}");
        Trouble::Failed
    })?;
    let answer = ask(&updater, channel).await;
    if let Some(found) = found.lock().unwrap_or_else(PoisonError::into_inner).take() {
        updates.change(app, |state| {
            state.saved.note(&found.version, Some(&found.notes));
            state.newest = Some(found.version);
        });
    }
    let update = match answer {
        Ok(Some(update)) => update,
        Ok(None) => return Ok(updates.state().newest.clone()),
        Err(error) => {
            log_line!("updates: could not look: {error}");
            return Err(trouble_of(&error, false));
        }
    };
    let next = version_of(&update);
    #[cfg(target_os = "linux")]
    if updates.way == Way::Flatpak {
        return through_flatpak(app, updates, next).await;
    }
    if updates.state().ready.as_ref() == Some(&next) && updates.package().exists() {
        return Ok(None);
    }
    #[cfg(target_os = "linux")]
    can_replace(&app_image(app).ok_or(Trouble::Failed)?).map_err(|error| {
        log_line!("updates: the app's folder cannot be written to: {error}");
        trouble_with(&error)
    })?;
    updates.change(app, |state| {
        state.phase = Phase::Downloading;
        state.coming = Some((next.version.clone(), None));
    });
    let mut last = None;
    let (telling, version) = (app.clone(), next.version.clone());
    let bytes = fetch(&update, move |percent| {
        if percent != last {
            last = percent;
            let coming = Some((version.clone(), percent));
            telling
                .state::<Updates>()
                .change(&telling, |state| state.coming = coming);
        }
    })
    .await
    .map_err(|error| {
        log_line!("updates: the download was not kept: {error}");
        trouble_of(&error, true)
    })?;
    for_this_computer(&update.signature)?;
    let (package, manifest) = (updates.package(), updates.manifest());
    let raw = update.raw_json.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let _ = fs::remove_file(&manifest);
        write_file_durably(&package, &bytes, None)?;
        write_file_durably(&manifest, raw.as_bytes(), None)
    })
    .await
    .map_err(|_| Trouble::Failed)?
    .map_err(|error| {
        log_line!("updates: the download could not be stored: {error}");
        updates.change(app, |state| state.ready = None);
        updates.forget_download();
        trouble_with(&error)
    })?;
    // Another channel was chosen meanwhile: this one is not wanted any more.
    if updates.channel() != channel {
        updates.forget_download();
        return Ok(None);
    }
    updates.change(app, |state| state.ready = Some(next));
    Ok(None)
}

/// Lets Flatpak install the version that the channel announces.
#[cfg(target_os = "linux")]
async fn through_flatpak(
    app: &AppHandle,
    updates: &Updates,
    next: Version,
) -> Result<Option<String>, Trouble> {
    if updates.state().ready.as_ref() == Some(&next) {
        return Ok(None);
    }
    updates.change(app, |state| {
        state.phase = Phase::Downloading;
        state.coming = Some((next.version.clone(), None));
    });
    let (telling, version) = (app.clone(), next.version.clone());
    let there = tauri::async_runtime::spawn_blocking(move || {
        flatpak::update(|percent| {
            let coming = Some((version.clone(), percent));
            telling
                .state::<Updates>()
                .change(&telling, |state| state.coming = coming);
        })
    })
    .await
    .map_err(|_| Trouble::Failed)??;
    if !there {
        // The repository is written a little after the release.
        return Err(Trouble::Nothing);
    }
    updates.change(app, |state| state.ready = Some(next));
    Ok(None)
}

/// Sync and the agents of the open vault, stopped for an update that then did
/// not happen, go on.
fn resume(app: &AppHandle) {
    if let Some(open) = app.state::<crate::Session>().get() {
        open.reopen();
        crate::sync_setup::autostart(&open);
        crate::ai::start(&open);
    }
}

fn stop_sync(app: &AppHandle) {
    if let Some(open) = app.state::<crate::Session>().get() {
        open.stop_sync();
    }
}

fn not_while_pairing(app: &AppHandle) -> Result<(), Trouble> {
    if crate::pairing::going_on(&app.state::<crate::Session>()) {
        return Err(Trouble::Pairing);
    }
    Ok(())
}

/// Puts the new version in place and starts it. Returns only when that failed,
/// or on a phone, where the system's installer takes over.
fn restart(app: &AppHandle) -> Result<(), Trouble> {
    let updates = app.state::<Updates>();
    #[cfg(target_os = "linux")]
    if updates.way == Way::Flatpak {
        return restart_flatpak(app);
    }
    let updater = updater(app, updates.channel(), Arc::default()).map_err(|_| Trouble::Failed)?;
    let Some((update, bytes)) = kept(&updater, &updates) else {
        updates.change(app, |state| state.ready = None);
        return Err(Trouble::Interrupted);
    };
    not_while_pairing(app)?;
    #[cfg(windows)]
    if windows_app::runs_twice() {
        return Err(Trouble::OtherWindow);
    }
    if !busy::wait(QUIET, PATIENCE) {
        return Err(Trouble::Busy);
    }
    // Once more: the wait may have been long, and stopping sync ends a pairing.
    not_while_pairing(app)?;
    // While sync still runs: when this fails, nothing was stopped for it.
    #[cfg(target_os = "linux")]
    let installed = app_image(app).ok_or(Trouble::Failed)?;
    #[cfg(target_os = "linux")]
    replace(&installed, &bytes).map_err(|error| {
        log_line!("updates: the new version could not be put in place: {error}");
        trouble_with(&error)
    })?;
    // Waits for a round in progress, and lets go of what the new process needs.
    stop_sync(app);
    let ended = if busy::wait(QUIET, PATIENCE) {
        #[cfg(target_os = "linux")]
        let ended = {
            let _ = (&update, &bytes);
            on_main_thread(app, move |app| start_again(app, &installed))
        };
        #[cfg(target_os = "android")]
        let ended = {
            let _ = (&update, &bytes);
            android::install(&updates.package())
        };
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        let ended = on_main_thread(app, move |_| {
            // Ends this process when the installer has started.
            update.install(&bytes).map_err(|error| {
                log_line!("updates: the installer did not start: {error}");
                trouble_of(&error, false)
            })
        });
        ended
    } else {
        Err(Trouble::Busy)
    };
    if ended.is_err() {
        resume(app);
    }
    ended
}

/// The new version is installed already; this one saves, ends and starts it.
#[cfg(target_os = "linux")]
fn restart_flatpak(app: &AppHandle) -> Result<(), Trouble> {
    not_while_pairing(app)?;
    if !busy::wait(QUIET, PATIENCE) {
        return Err(Trouble::Busy);
    }
    not_while_pairing(app)?;
    stop_sync(app);
    let ended = if busy::wait(QUIET, PATIENCE) {
        on_main_thread(app, |app| {
            last_words(app);
            flatpak::start_again()?;
            app.cleanup_before_exit();
            std::process::exit(0)
        })
    } else {
        Err(Trouble::Busy)
    };
    if ended.is_err() {
        resume(app);
    }
    ended
}

/// Commands that write from the window's own thread cannot be half way there.
#[cfg(not(target_os = "android"))]
fn on_main_thread(
    app: &AppHandle,
    work: impl FnOnce(&AppHandle) -> Result<(), Trouble> + Send + 'static,
) -> Result<(), Trouble> {
    let (send, done) = std::sync::mpsc::channel();
    let own = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(if busy::idle() {
            work(&own)
        } else {
            Err(Trouble::Busy)
        });
    })
    .map_err(|_| Trouble::Failed)?;
    done.recv().map_err(|_| Trouble::Failed)?
}

/// Starts the file that was just replaced and ends this process.
#[cfg(target_os = "linux")]
fn start_again(app: &AppHandle, installed: &Path) -> Result<(), Trouble> {
    last_words(app);
    crate::outside::system_command(installed)
        .args(std::env::args_os().skip(1))
        .spawn()
        .map_err(|error| {
            log_line!("updates: the new version did not start: {error}");
            Trouble::Failed
        })?;
    app.cleanup_before_exit();
    std::process::exit(0);
}

#[cfg(windows)]
mod windows_app {
    use windows::Win32::{
        Foundation::CloseHandle,
        System::Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
            TH32CS_SNAPPROCESS,
        },
    };

    /// Whether another process runs from a file of the same name: a second
    /// window, or the MCP server of an AI client. The installer would end it
    /// in the middle of its work.
    pub fn runs_twice() -> bool {
        let Some(own) = std::env::current_exe()
            .ok()
            .and_then(|path| Some(path.file_name()?.to_string_lossy().to_lowercase()))
        else {
            return false;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut found = false;
        // SAFETY: the entry says its own size, and the handle is closed once.
        unsafe {
            let Ok(list) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
                return false;
            };
            let mut more = Process32FirstW(list, &mut entry).is_ok();
            while more && !found {
                let end = entry.szExeFile.iter().position(|unit| *unit == 0);
                let name = String::from_utf16_lossy(&entry.szExeFile[..end.unwrap_or(260)]);
                found = entry.th32ProcessID != std::process::id() && name.to_lowercase() == own;
                more = Process32NextW(list, &mut entry).is_ok();
            }
            let _ = CloseHandle(list);
        }
        found
    }
}

/// `UpdateInstaller.kt`, which scripts/android_updates.sh adds to the project.
/// A build for a store leaves that script out: then there is no such class and
/// no permission to install, and the app does not look for versions.
#[cfg(target_os = "android")]
mod android {
    use super::Trouble;
    use crate::secret_store::{
        SecretError,
        android::{load_class, with_env},
    };
    use jni::objects::{JClass, JString, JValue};
    use std::path::Path;

    const CLASS: &str = "dev.frostflake.Frostflake.UpdateInstaller";

    pub fn present() -> bool {
        with_env(|env, context| load_class(env, context, CLASS)).is_ok()
    }

    pub fn install(package: &Path) -> Result<(), Trouble> {
        let answer = with_env(|env, context| {
            let class = load_class(env, context, CLASS)?;
            let class = env
                .new_local_ref(class.as_obj())
                .map_err(|_| SecretError::Unavailable)?;
            let path = env
                .new_string(package.to_string_lossy())
                .map_err(|_| SecretError::Unavailable)?;
            let answer = env
                .call_static_method(
                    JClass::from(class),
                    "install",
                    "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
                    &[JValue::Object(context), JValue::Object(&path)],
                )
                .and_then(|answer| answer.l())
                .map_err(|_| SecretError::Unavailable)?;
            let answer: String = env
                .get_string(&JString::from(answer))
                .map_err(|_| SecretError::Unavailable)?
                .into();
            Ok(answer)
        });
        match answer.as_deref() {
            Ok("ok") => Ok(()),
            Ok("signature") => Err(Trouble::Signature),
            other => {
                log_line!("updates: the system's installer did not open: {other:?}");
                Err(Trouble::Failed)
            }
        }
    }
}

/// Called once from the app's setup: it returns at once and works later.
pub fn start(app: &AppHandle, config: &Path) {
    let settings = config.join("updates.json");
    let saved: Saved = fs::read(&settings)
        .ok()
        .and_then(|text| serde_json::from_slice(&text).ok())
        .unwrap_or_default();
    let folder = app
        .path()
        .app_cache_dir()
        .unwrap_or_else(|_| config.to_owned())
        .join("updates");
    let way = way(app);
    app.manage(Updates {
        way,
        version: app.package_info().version.to_string(),
        settings,
        folder,
        state: Mutex::new(State {
            saved,
            phase: Phase::Idle,
            ready: None,
            coming: None,
            newest: None,
            trouble: None,
        }),
    });
    if !way.looks() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_LOOK);
        tauri::async_runtime::block_on(find_kept(&app));
        loop {
            if !app.state::<Updates>().state().saved.manual {
                tauri::async_runtime::block_on(look(&app, false));
            }
            std::thread::sleep(LOOK_EVERY);
        }
    });
}

#[tauri::command]
pub fn update_state(updates: tauri::State<'_, Updates>) -> View {
    updates.view()
}

/// Looks now, on a person's word. The answers come as `pkm-update` events.
#[tauri::command]
pub async fn update_look(app: AppHandle) {
    app.state::<Updates>()
        .change(&app, |state| state.trouble = None);
    look(&app, true).await;
}

#[tauri::command]
pub async fn update_choose(app: AppHandle, channel: Option<Channel>, automatic: Option<bool>) {
    let updates = app.state::<Updates>();
    if let Some(channel) = channel
        && channel != updates.channel()
    {
        updates.change(&app, |state| {
            state.saved.channel = Some(channel);
            // What waits is the other channel's.
            state.ready = None;
            state.newest = None;
            state.trouble = None;
        });
        updates.forget_download();
        look(&app, true).await;
    }
    if let Some(automatic) = automatic {
        updates.change(&app, |state| state.saved.manual = !automatic);
    }
}

/// Restarts as the new version. The page has saved what was typed before it
/// asks. Comes back when it did not work, with the reason in the state.
#[tauri::command]
pub async fn update_restart(app: AppHandle) -> bool {
    let updates = app.state::<Updates>();
    {
        let mut state = updates.state();
        if state.phase != Phase::Idle || state.ready.is_none() {
            return false;
        }
        state.phase = Phase::Restarting;
    }
    updates.change(&app, |state| state.trouble = None);
    let work = app.clone();
    let done = tauri::async_runtime::spawn_blocking(move || restart(&work))
        .await
        .unwrap_or(Err(Trouble::Failed));
    updates.change(&app, |state| {
        state.phase = Phase::Idle;
        state.trouble = done.err();
    });
    done.is_ok()
}

/// Back from the system's installer without a new version: sync goes on.
#[tauri::command]
pub async fn update_resume(app: AppHandle) {
    let _ = busy::spawn_blocking(move || resume(&app)).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[test]
    fn the_public_key_is_empty_or_a_key() {
        let key = include_str!("../updates.pub").trim();
        if key.is_empty() {
            return;
        }
        use base64::Engine as _;
        let text = base64::engine::general_purpose::STANDARD
            .decode(key)
            .expect("updates.pub holds the line that `tauri signer generate` prints");
        assert!(
            String::from_utf8(text).unwrap().contains("public key"),
            "updates.pub must hold the public key, never the private one"
        );
    }

    #[test]
    fn a_new_version_takes_the_place_of_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("Frostflake.AppImage");
        fs::write(&app, b"old").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&app, fs::Permissions::from_mode(0o750)).unwrap();
        }
        // What a crash left behind.
        fs::write(beside(&app).unwrap(), b"half").unwrap();
        can_replace(&app).unwrap();
        // A program that runs from the old file goes on reading it.
        let mut running = fs::File::open(&app).unwrap();
        replace(&app, b"new version").unwrap();
        assert_eq!(fs::read(&app).unwrap(), b"new version");
        let mut old = String::new();
        io::Read::read_to_string(&mut running, &mut old).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(old, "old");
            assert_eq!(
                fs::metadata(&app).unwrap().permissions().mode() & 0o777,
                0o750
            );
        }
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_under_the_temporary_name_never_leads_to_another_file() {
        let dir = tempfile::tempdir().unwrap();
        let app = dir.path().join("Frostflake.AppImage");
        let other = dir.path().join("Somebody's notes.md");
        fs::write(&app, b"old").unwrap();
        fs::write(&other, b"mine").unwrap();
        std::os::unix::fs::symlink(&other, beside(&app).unwrap()).unwrap();
        can_replace(&app).unwrap();
        assert_eq!(fs::read(&other).unwrap(), b"mine");
        std::os::unix::fs::symlink(&other, beside(&app).unwrap()).unwrap();
        replace(&app, b"new").unwrap();
        assert_eq!(fs::read(&other).unwrap(), b"mine");
        assert_eq!(fs::read(&app).unwrap(), b"new");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[test]
    fn a_genuine_package_for_another_computer_is_refused() {
        use base64::Engine as _;
        let signature = |comment: &str| {
            base64::engine::general_purpose::STANDARD.encode(format!(
                "untrusted comment: file:x-{0}{PACKAGE}\nAAAA\ntrusted comment: {comment}\nBBBB\n",
                std::env::consts::ARCH
            ))
        };
        let named = |name: &str| signature(&format!("timestamp:1\tfile:{name}\tversion:0.1.9"));
        let own = format!("frostflake-nightly-abc-{}{PACKAGE}", std::env::consts::ARCH);
        assert_eq!(for_this_computer(&named(&own)), Ok(()));
        let refused = [
            named(&format!("frostflake-nightly-abc-riscv64{PACKAGE}")),
            named(&format!("frostflake-{}.zip", std::env::consts::ARCH)),
            named(&format!("{own}.old")),
            signature("timestamp:1\tversion:0.1.9"),
            "not a signature".to_owned(),
        ];
        for signature in refused {
            assert_eq!(for_this_computer(&signature), Err(Trouble::Signature));
        }
    }

    #[test]
    fn a_replacement_that_fails_leaves_the_app_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        // The rename fails: a folder with something in it is in the way.
        let app = dir.path().join("Frostflake.AppImage");
        fs::create_dir(&app).unwrap();
        fs::write(app.join("inside"), b"old").unwrap();
        assert!(replace(&app, b"new").is_err());
        assert_eq!(fs::read(app.join("inside")).unwrap(), b"old");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn each_failure_has_its_own_words() {
        use io::ErrorKind::*;
        assert_eq!(trouble_with(&StorageFull.into()), Trouble::DiskFull);
        assert_eq!(trouble_with(&PermissionDenied.into()), Trouble::NoAccess);
        assert_eq!(trouble_with(&ReadOnlyFilesystem.into()), Trouble::NoAccess);
        let mismatch = Error::SignedVersionMismatch {
            signed: "0.1.1".into(),
            announced: "9.0.0".into(),
        };
        assert_eq!(trouble_of(&mismatch, true), Trouble::Signature);
        let cut = Error::Network("connection reset".into());
        assert_eq!(trouble_of(&cut, true), Trouble::Interrupted);
        assert_eq!(trouble_of(&cut, false), Trouble::Unreachable);
        assert_eq!(trouble_of(&Error::ReleaseNotFound, false), Trouble::Nothing);
    }

    #[test]
    fn what_changed_is_kept_for_the_versions_seen_last() {
        let mut saved = Saved::default();
        for n in 1..=5 {
            saved.note(&format!("0.1.{n}"), Some(" - A change \n"));
        }
        saved.note("0.1.5", Some("Said better"));
        let seen: Vec<_> = saved.seen.iter().map(|one| one.version.as_str()).collect();
        assert_eq!(seen, ["0.1.3", "0.1.4", "0.1.5"]);
        assert_eq!(saved.seen[2].notes, "Said better");
        assert_eq!(saved.seen[0].notes, "- A change");
    }

    #[test]
    fn a_channel_has_an_address_that_does_not_move() {
        assert!(
            Channel::Nightly
                .manifest()
                .ends_with("/nightly/latest.json")
        );
        assert!(Channel::Beta.manifest().ends_with("/beta/latest.json"));
        assert_eq!(Channel::built_for(Some("beta")), Channel::Beta);
        assert!(Channel::Stable.manifest().ends_with("/stable/latest.json"));
        assert_eq!(Channel::built_for(Some("stable")), Channel::Stable);
        assert_eq!(Channel::built_for(None), Channel::Nightly);
    }

    /// Answers one request with `answer` and closes the connection.
    fn once(answer: &'static [u8]) -> String {
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/file", server.local_addr().unwrap());
        std::thread::spawn(move || {
            let (mut stream, _) = server.accept().unwrap();
            let mut request = [0; 1024];
            let _ = io::Read::read(&mut stream, &mut request);
            let _ = stream.write_all(answer);
        });
        address
    }

    #[test]
    fn the_phones_own_client_tells_a_whole_file_from_half_of_one() {
        let whole = once(b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nfile");
        let mut told = Vec::new();
        assert_eq!(
            plain::package(&whole, |percent| told.push(percent)).unwrap(),
            b"file"
        );
        assert_eq!(told.last(), Some(&Some(100)));
        let half = once(b"HTTP/1.1 200 OK\r\nContent-Length: 40\r\n\r\nfile");
        let error = plain::package(&half, |_| {}).unwrap_err();
        assert_eq!(trouble_of(&error, true), Trouble::Interrupted);
        let none = once(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n");
        let error = plain::manifest(&none).unwrap_err();
        assert_eq!(trouble_of(&error, false), Trouble::Nothing);
        let page = once(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\n<html>");
        let error = plain::manifest(&page).unwrap_err();
        assert_eq!(trouble_of(&error, false), Trouble::Unreachable);
    }
}
