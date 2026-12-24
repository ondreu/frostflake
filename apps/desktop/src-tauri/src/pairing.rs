//! Adding a device in the app: one screen shows a QR code and a short code
//! to type, the other device scans or types it, and both confirm
//! (`pkm_mesh_native::pair`).
//!
//! Joining needs no open vault. The notebook's folder is made when the user
//! says yes on the new device, before the other one is told, so a device is
//! never added that has nowhere to keep the notes. An open, empty-handed
//! vault can join from Settings → Sync as well.
//!
//! The code and the QR text go to the screen that shows them and to nothing
//! else: not to logs, errors or app configuration.

use std::{
    env, fs,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

use pkm_mesh_native::{
    config::MeshConfig,
    pair::{
        Admitted, HostOptions, Invite, InviteError, JoinOptions, JoinProblem, JoinStatus, Joiner,
        LIFETIME, PairingHost, PairingStatus, Way,
    },
    relay::{PUBLIC, RelayLink},
};
use pkm_vault_fs::Vault;
use serde::Serialize;
use tauri::Manager;

use crate::{
    AppConfig, CommandError, Open, Session, failed,
    sync_setup::{self, Busy, MeshRun, SyncFiles},
    vaults::{self, VaultKind},
};

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The relay where a typed code meets, because nine characters cannot name
/// the user's own. Tests stay on their own machine: they name a relay in a
/// file, or have none.
fn common_relay() -> Option<RelayLink> {
    if let Some(file) = env::var_os("PKM_TEST_COMMON_RELAY") {
        return RelayLink::parse(&fs::read_to_string(file).ok()?);
    }
    if env::var_os("PKM_TEST_MESH_HOST").is_some() || env::var_os("PKM_CONFIG_DIR").is_some() {
        return None;
    }
    RelayLink::parse(PUBLIC)
}

// --- the QR code ---------------------------------------------------------

/// A QR code as its dark squares, row by row: `1` dark, `0` light.
#[derive(Clone, Serialize, PartialEq)]
pub struct Qr {
    size: usize,
    squares: String,
}

fn qr(text: &str) -> Option<Qr> {
    use qrcodegen::{QrCode, QrCodeEcc, QrSegment};
    let segments = QrSegment::make_segments(text);
    // The least error correction, for the largest squares: a screen has no
    // scratches.
    let code = QrCode::encode_segments(&segments, QrCodeEcc::Low).ok()?;
    let size = code.size();
    let squares = (0..size)
        .flat_map(|y| (0..size).map(move |x| (x, y)))
        .map(|(x, y)| if code.get_module(x, y) { '1' } else { '0' })
        .collect();
    Some(Qr {
        size: size as usize,
        squares,
    })
}

/// The largest picture read, in pixels: a camera's preview, scaled down.
const MAX_PICTURE: usize = 1024 * 1024;

/// Reads the text of a QR code in a camera picture, given as grey values
/// row by row; `None` when there is none in it.
fn read_qr(width: usize, grey: &[u8]) -> Option<String> {
    if width == 0 || grey.len() > MAX_PICTURE || !grey.len().is_multiple_of(width) {
        return None;
    }
    // The reader misses some codes at one size and finds them at another:
    // in 300 pictures of codes 120 to 340 pixels wide it read 84% as they
    // were, and 99% in one of these three sizes.
    [2, 4, 3]
        .into_iter()
        .find_map(|halves| read_enlarged(width, grey, halves))
}

/// Reads the picture enlarged to `halves` halves of its size.
fn read_enlarged(width: usize, grey: &[u8], halves: usize) -> Option<String> {
    let height = grey.len() / width;
    // Where a pixel of the enlarged picture is: the pixel before it, and how
    // far it is towards the next one, in 256ths.
    let place = |at: usize, length: usize| {
        let at = ((2 * at + 1) * 256 / halves).saturating_sub(128);
        let at = at.min((length - 1) * 256);
        (at / 256, at % 256)
    };
    let pixel =
        |x: usize, y: usize| usize::from(grey[y.min(height - 1) * width + x.min(width - 1)]);
    let mut picture = rqrr::PreparedImage::prepare_from_greyscale(
        width * halves / 2,
        height * halves / 2,
        |x, y| {
            let ((x, right), (y, down)) = (place(x, width), place(y, height));
            let row = |y| pixel(x, y) * (256 - right) + pixel(x + 1, y) * right;
            ((row(y) * (256 - down) + row(y + 1) * down) >> 16) as u8
        },
    );
    picture
        .detect_grids()
        .into_iter()
        .find_map(|grid| grid.decode().ok().map(|(_, text)| text))
}

/// What a camera picture shows.
#[derive(Serialize, PartialEq, Debug)]
#[serde(tag = "seen", rename_all = "snake_case")]
pub enum Seen {
    Nothing,
    /// A QR code of something else.
    Other,
    /// Ours; the text goes to [`mesh_join_start`].
    Code {
        text: String,
    },
}

fn seen(width: usize, grey: &[u8]) -> Seen {
    match read_qr(width, grey) {
        None => Seen::Nothing,
        Some(text) if Invite::parse(&text).is_ok() => Seen::Code { text },
        Some(_) => Seen::Other,
    }
}

/// Looks for a pairing code in one camera picture (`grey`: base64 of one
/// byte for each pixel).
#[tauri::command]
pub async fn mesh_read_code(width: usize, grey: String) -> Result<Seen, CommandError> {
    sync_setup::run_blocking(move || {
        use base64::Engine;
        let grey = base64::engine::general_purpose::STANDARD
            .decode(grey)
            .map_err(|_| failed("picture_invalid", "The camera picture could not be read."))?;
        Ok(seen(width, &grey))
    })
    .await
}

// --- the device that shows the code ----------------------------------------

/// [`PairingStatus`] for the screen: the QR code drawn, not its text.
#[derive(Serialize)]
#[serde(untagged)]
pub enum HostView {
    Waiting {
        state: &'static str,
        code: String,
        qr: Option<Qr>,
        expires_at: u64,
        wrong: u8,
        left: bool,
        relays: Vec<pkm_mesh_native::pair::RelayStanding>,
    },
    Other(PairingStatus),
}

fn view(status: PairingStatus) -> HostView {
    match status {
        PairingStatus::Waiting {
            code,
            invite,
            expires_at,
            wrong,
            left,
            relays,
        } => HostView::Waiting {
            state: "waiting",
            code,
            qr: qr(&invite),
            expires_at,
            wrong,
            left,
            relays,
        },
        other => HostView::Other(other),
    }
}

/// Opens a pairing window (ending one still open) and returns its code.
#[tauri::command]
pub async fn mesh_add_device(session: tauri::State<'_, Session>) -> Result<HostView, CommandError> {
    let open = session.current()?;
    sync_setup::run_blocking(move || {
        let run = sync_setup::running(&open)?;
        let mut pairing = lock(&run.pairing);
        if let Some(previous) = pairing.take() {
            previous.cancel();
        }
        let server_key = match &open.sync_files {
            Some(files) => sync_setup::stored_server_key(files.id())?,
            None => None,
        };
        let keeper = Arc::downgrade(&run);
        let host = PairingHost::open(
            Arc::clone(&run.service),
            HostOptions {
                listen_host: run.listen_host.clone(),
                listen_port: 0,
                announce: run.announce,
                lifetime: LIFETIME,
                notebook: open.info().name,
                server_key,
                relay: run.relay_choice(),
                common_relay: common_relay(),
                meeting: Some(pkm_mesh_iroh::open_meeting(relay_ca()?)),
                adopt: Some(Box::new(move |link| {
                    if let Some(run) = keeper.upgrade() {
                        run.adopt_relay(link);
                    }
                })),
            },
        )
        .map_err(|error| {
            log_line!("pkm-desktop: mesh: pairing: {error}");
            failed(
                "pairing_failed",
                "This device could not wait for a new one. Check that it is connected to a network, then try again.",
            )
        })?;
        let status = host.status();
        *pairing = Some(host);
        Ok(view(status))
    })
    .await
}

fn relay_ca() -> Result<Vec<Vec<u8>>, CommandError> {
    sync_setup::relay_ca().map_err(|error| failed("relay_failed", error))
}

fn window(session: &Session) -> Option<(Arc<MeshRun>, Option<Arc<PairingHost>>)> {
    let run = session.get()?.mesh()?;
    let host = lock(&run.pairing).clone();
    Some((run, host))
}

#[tauri::command]
pub async fn mesh_pairing(
    session: tauri::State<'_, Session>,
) -> Result<Option<HostView>, CommandError> {
    let host = window(&session).and_then(|(_, host)| host);
    sync_setup::run_blocking(move || Ok(host.map(|host| view(host.status())))).await
}

#[tauri::command]
pub async fn mesh_pairing_answer(
    session: tauri::State<'_, Session>,
    approve: bool,
) -> Result<(), CommandError> {
    let host = window(&session).and_then(|(_, host)| host);
    sync_setup::run_blocking(move || {
        if let Some(host) = host {
            host.answer(approve);
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn mesh_pairing_cancel(session: tauri::State<'_, Session>) -> Result<(), CommandError> {
    let Some((run, _)) = window(&session) else {
        return Ok(());
    };
    let host = lock(&run.pairing).take();
    sync_setup::run_blocking(move || {
        if let Some(host) = host {
            host.cancel();
        }
        Ok(())
    })
    .await
}

// --- the new device ----------------------------------------------------------

/// The one attempt to join, kept by the app so a screen can come back to it.
#[derive(Default)]
pub struct Joining(Mutex<Option<Arc<Attempt>>>);

struct Attempt {
    joiner: Joiner,
    /// The open vault that joins; `None` when the notebook gets a folder of
    /// its own.
    into: Option<Arc<Open>>,
    /// Where the notebook's folder goes, when the user picked a place.
    parent: Mutex<Option<PathBuf>>,
    /// Its folder, once the user said yes.
    folder: Mutex<Option<Folder>>,
    end: Mutex<Option<End>>,
}

/// Where the notebook goes.
struct Folder {
    path: PathBuf,
    /// This attempt made it. An empty folder that was there before is used
    /// too, and is the user's.
    made: bool,
}

impl Folder {
    fn take(path: PathBuf) -> std::io::Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        let made = match fs::create_dir(&path) {
            Ok(()) => true,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                vaults::prepare_new(&path)?;
                false
            }
            Err(error) => return Err(error),
        };
        Ok(Self { path, made })
    }

    /// Takes back what [`Self::take`] made, and only while it is empty.
    fn give_back(self) {
        if self.made {
            let _ = fs::remove_dir(self.path);
        }
    }
}

#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
enum End {
    Joined {
        /// The new notebook, to open next; `None` for the vault that is open.
        location: Option<String>,
        /// The notes are here. Otherwise the next round brings them.
        synced: bool,
        relay: Option<String>,
    },
    Failed(JoinProblem),
    /// This device could not save what it got.
    NotSaved {
        message: String,
    },
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum JoinView {
    Confirm {
        state: &'static str,
        device: String,
        notebook: String,
        fingerprint: String,
        way: Way,
        confirmed: bool,
        /// Where the notebook will be, unless the user picks another place.
        folder: Option<String>,
    },
    Searching(JoinStatus),
    Copying {
        state: &'static str,
    },
    #[allow(private_interfaces)]
    Ended(End),
}

/// What this device is probably called, for the other one's screen.
#[tauri::command]
pub fn mesh_device_name() -> String {
    pkm_mesh_native::setup::suggested_device_name()
}

/// Starts looking for the device that shows `code` (typed, or the text of
/// its QR code). With `here` the open vault joins, otherwise a new one.
#[tauri::command]
pub async fn mesh_join_start(
    app: tauri::AppHandle,
    session: tauri::State<'_, Session>,
    joining: tauri::State<'_, Joining>,
    code: String,
    name: String,
    here: bool,
) -> Result<(), CommandError> {
    let name = sync_setup::checked_name(&name)?;
    let invite = Invite::parse(&code).map_err(|error| match error {
        InviteError::Mistyped => failed(
            "code_mistyped",
            "One character of the code is not right. Compare it with your other device.",
        ),
        InviteError::NotACode => failed(
            "code_invalid",
            "The code has nine letters and digits. Your other device shows it under Settings → Sync → Add a device.",
        ),
    })?;
    let into = here.then(|| session.current()).transpose()?;
    if let Some(open) = &into {
        sync_setup::refuse_setup(open)?;
    }
    let settings = sync_setup::app_settings();
    let call = settings.discover.map(|port| {
        settings
            .announce
            .unwrap_or_else(|| SocketAddr::from(([255, 255, 255, 255], port)))
    });
    let attempt = Arc::new(Attempt {
        joiner: Joiner::new(JoinOptions {
            invite,
            name,
            call,
            common_relay: common_relay(),
            tries: app.state::<AppConfig>().dir.join("pairing-tries"),
            meeting: Some(pkm_mesh_iroh::open_meeting(relay_ca()?)),
            search: search_time(),
        }),
        into,
        parent: Mutex::new(None),
        folder: Mutex::new(None),
        end: Mutex::new(None),
    });
    if let Some(previous) = lock(&joining.0).replace(Arc::clone(&attempt)) {
        previous.joiner.cancel();
    }
    std::thread::spawn(move || {
        let end = attempt.run(&app);
        *lock(&attempt.end) = Some(end);
    });
    Ok(())
}

/// Tests need not wait half a minute to see what a failed search shows.
fn search_time() -> Duration {
    env::var("PKM_TEST_PAIR_SEARCH")
        .ok()
        .and_then(|seconds| seconds.parse().ok())
        .map_or(pkm_mesh_native::pair::SEARCH, Duration::from_secs)
}

impl Attempt {
    fn run(&self, app: &tauri::AppHandle) -> End {
        // Another way to set sync up must not start in the open vault
        // meanwhile.
        let _busy = match self.into.as_deref().map(Busy::begin).transpose() {
            Ok(busy) => busy,
            Err(error) => return not_saved(error),
        };
        let admitted = match self.joiner.run() {
            Ok(admitted) => admitted,
            Err(problem) => {
                if let Some(folder) = lock(&self.folder).take() {
                    folder.give_back();
                }
                return End::Failed(problem);
            }
        };
        self.settle(app, admitted).unwrap_or_else(not_saved)
    }

    fn settle(&self, app: &tauri::AppHandle, admitted: Admitted) -> Result<End, CommandError> {
        let relay = admitted.relay.link().cloned();
        let joined = |location, synced| End::Joined {
            location,
            synced,
            relay: relay.as_ref().map(|link| link.host().to_owned()),
        };
        if let Some(open) = &self.into {
            let files = sync_setup::refuse_setup(open)?;
            let mut replica = open.vault.view().map_err(CommandError::from)?;
            replica.set_scopes(None, None).map_err(CommandError::from)?;
            if let Some(log) = &open.audit {
                replica.set_audit(log.clone(), "mesh", &pkm_vault_fs::vault_id(&open.path));
            }
            let (config, state, synced) = keep(files, admitted, &replica)?;
            sync_setup::start_now(open, &config, state)?;
            return Ok(joined(None, synced));
        }
        // Made before this device said yes.
        let folder = lock(&self.folder)
            .as_ref()
            .map(|folder| folder.path.clone())
            .ok_or_else(|| failed("open_failed", "The new notebook has no folder."))?;
        let vault = Vault::open(&folder).map_err(CommandError::from)?;
        let config = app.state::<AppConfig>();
        let known = config
            .registry
            .remember(&folder, &folder_name(&admitted.notebook), VaultKind::App)
            .map_err(|_| {
                failed(
                    "config_failed",
                    "The vault list could not be saved. Check that the app's storage is writable, then try again.",
                )
            })?;
        let files = SyncFiles::for_vault(&config.dir, &known.id);
        let (_, state, synced) = keep(&files, admitted, &vault)?;
        // The app opens the notebook next and takes the device over.
        drop(state);
        Ok(joined(Some(folder.display().to_string()), synced))
    }
}

fn not_saved(error: CommandError) -> End {
    End::NotSaved {
        message: sync_setup::command_text(error),
    }
}

/// Keeps the new device in the vault's sync files and brings the notes over
/// the connection it was let in on.
fn keep(
    files: &SyncFiles,
    admitted: Admitted,
    vault: &Vault,
) -> Result<(MeshConfig, pkm_mesh_native::state::MeshState, bool), CommandError> {
    let (server_key, relay) = (admitted.server_key, admitted.relay.clone());
    let state_dir = files.state();
    let (state, synced) = admitted.settle(&state_dir, vault).map_err(|error| {
        log_line!("pkm-desktop: mesh: joining: {error}");
        failed(
            "join_failed",
            "This device was added but could not save that. Check that the app's storage is writable, remove this device on the other one, then try again.",
        )
    })?;
    // The device exists now. What follows is written again at the next open
    // or can be set in Settings, so a failure does not undo it.
    if let Err(error) = relay.save(&state_dir) {
        log_line!("pkm-desktop: mesh: relay setting: {error}");
    }
    let config = sync_setup::app_settings();
    config.save(&files.settings()).map_err(|_| {
        failed(
            "config_failed",
            "The sync settings could not be saved. Check that the app's storage is writable, then try again.",
        )
    })?;
    let config =
        MeshConfig::load(&files.settings()).map_err(|error| failed("config_failed", error))?;
    if let Some(key) = server_key {
        sync_setup::save_server_key(files.id(), key)?;
    }
    Ok((config, state, synced))
}

/// The notebook's name as a folder's name. The name comes from the other
/// device, so nothing in it may lead out of the place chosen here.
fn folder_name(notebook: &str) -> String {
    let safe: String = notebook
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:*?\"<>|".contains(c) {
                ' '
            } else {
                c
            }
        })
        .take(60)
        .collect();
    let safe = safe.trim_matches(|c: char| c.is_whitespace() || c == '.');
    if safe.is_empty() { "Notes" } else { safe }.to_owned()
}

/// `name` in `parent`, or the first numbered one that is free: an existing
/// folder with something in it is never joined into.
fn free_folder(parent: &Path, name: &str) -> PathBuf {
    let free = |folder: &Path| {
        fs::read_dir(folder).map_or(!folder.exists(), |mut inside| inside.next().is_none())
    };
    let first = parent.join(name);
    if free(&first) {
        return first;
    }
    (2..)
        .map(|number| parent.join(format!("{name} {number}")))
        .find(|folder| free(folder))
        .expect("numbers do not run out")
}

impl Attempt {
    fn place(&self, app: &tauri::AppHandle, notebook: &str) -> Option<PathBuf> {
        let parent = lock(&self.parent).clone();
        let parent = parent.or_else(|| crate::new_vaults_folder(app))?;
        Some(free_folder(&parent, &folder_name(notebook)))
    }
}

/// How the attempt to join stands, or `None` without one.
#[tauri::command]
pub async fn mesh_join_status(
    app: tauri::AppHandle,
    joining: tauri::State<'_, Joining>,
) -> Result<Option<JoinView>, CommandError> {
    let Some(attempt) = lock(&joining.0).clone() else {
        return Ok(None);
    };
    sync_setup::run_blocking(move || {
        if let Some(end) = lock(&attempt.end).clone() {
            return Ok(Some(JoinView::Ended(end)));
        }
        Ok(Some(match attempt.joiner.status() {
            JoinStatus::Confirm {
                device,
                notebook,
                fingerprint,
                way,
                confirmed,
            } => {
                let folder = match (
                    &attempt.into,
                    lock(&attempt.folder)
                        .as_ref()
                        .map(|folder| folder.path.clone()),
                ) {
                    (Some(_), _) => None,
                    (None, Some(made)) => Some(made),
                    (None, None) => attempt.place(&app, &notebook),
                };
                JoinView::Confirm {
                    state: "confirm",
                    device,
                    notebook,
                    fingerprint,
                    way,
                    confirmed,
                    folder: folder.map(|folder| folder.display().to_string()),
                }
            }
            searching @ JoinStatus::Searching { .. } => JoinView::Searching(searching),
            JoinStatus::Admitted => JoinView::Copying { state: "copying" },
            JoinStatus::Failed(problem) => JoinView::Ended(End::Failed(problem)),
        }))
    })
    .await
}

/// Puts the new notebook into another folder (desktop).
#[tauri::command]
pub async fn mesh_join_place(
    joining: tauri::State<'_, Joining>,
    parent: String,
) -> Result<(), CommandError> {
    let parent = PathBuf::from(parent);
    if cfg!(mobile) || !parent.is_absolute() {
        return Err(failed(
            "invalid_folder",
            "Choose a folder for the new vault.",
        ));
    }
    if let Some(attempt) = &*lock(&joining.0) {
        *lock(&attempt.parent) = Some(parent);
    }
    Ok(())
}

/// The user confirms or declines the notebook on the screen. Its folder is
/// made first: when that fails, the other device is told nothing.
#[tauri::command]
pub async fn mesh_join_answer(
    app: tauri::AppHandle,
    joining: tauri::State<'_, Joining>,
    join: bool,
) -> Result<(), CommandError> {
    let Some(attempt) = lock(&joining.0).clone() else {
        return Ok(());
    };
    sync_setup::run_blocking(move || {
        if join
            && attempt.into.is_none()
            && let JoinStatus::Confirm { notebook, .. } = attempt.joiner.status()
        {
            let mut made = lock(&attempt.folder);
            if made.is_none() {
                let folder = attempt.place(&app, &notebook).ok_or_else(|| {
                    failed("invalid_folder", "Choose a folder for the new vault.")
                })?;
                *made = Some(Folder::take(folder).map_err(|_| {
                    failed(
                        "invalid_folder",
                        "The notebook's folder could not be made there. Choose another place.",
                    )
                })?);
            }
        }
        attempt.joiner.answer(join);
        Ok(())
    })
    .await
}

/// Ends the attempt, whatever it is doing. A device that was let in already
/// keeps copying.
#[tauri::command]
pub fn mesh_join_cancel(joining: tauri::State<'_, Joining>) {
    if let Some(attempt) = lock(&joining.0).take() {
        attempt.joiner.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The QR code as a camera sees it: `scale` pixels for each square, a
    /// light border, uneven light and some noise.
    fn picture(qr: &Qr, scale: usize) -> (usize, Vec<u8>) {
        let width = (qr.size + 8) * scale;
        let squares = qr.squares.as_bytes();
        let grey = (0..width * width)
            .map(|at| {
                let (x, y) = (at % width / scale, at / width / scale);
                let dark = (4..qr.size + 4).contains(&x)
                    && (4..qr.size + 4).contains(&y)
                    && squares[(y - 4) * qr.size + x - 4] == b'1';
                let light = 70 * (at % width) / width + (at * 7919) % 23;
                (if dark { 25 } else { 140 } + light) as u8
            })
            .collect();
        (width, grey)
    }

    #[test]
    fn a_full_code_is_drawn_small_enough_and_read_back() {
        let invite = Invite {
            code: pkm_pairing::Code::random(),
            addresses: (1..=4)
                .map(|n| SocketAddr::from(([192, 168, n, 20], 49_152)))
                .collect(),
            relay: RelayLink::parse(&format!(
                "https://relay.long-name.example.org/#token={}",
                "a5".repeat(32)
            )),
            expires_at: Some(1_800_000_000),
        };
        let text = invite.text();
        let drawn = qr(&text).unwrap();
        // Version 7: easy for a phone held over a laptop's screen.
        assert!(drawn.size <= 45, "{}", drawn.size);
        for scale in [3, 4, 6, 9] {
            let (width, grey) = picture(&drawn, scale);
            assert!(
                seen(width, &grey) == Seen::Code { text: text.clone() },
                "{scale}"
            );
        }
    }

    #[test]
    fn other_codes_and_pictures_are_told_apart() {
        let (width, grey) = picture(&qr("https://example.com/").unwrap(), 6);
        assert!(seen(width, &grey) == Seen::Other);
        assert!(seen(64, &[128; 64 * 64]) == Seen::Nothing);
        for (width, length) in [(0, 0), (0, 9), (10, 95), (1, MAX_PICTURE + 1)] {
            assert!(seen(width, &vec![0; length]) == Seen::Nothing);
        }
    }

    #[test]
    fn the_notebooks_name_cannot_leave_its_place() {
        for (name, folder) in [
            ("Garden", "Garden"),
            ("../../etc", "etc"),
            ("/", "Notes"),
            ("..", "Notes"),
            ("", "Notes"),
            ("a/b\\c", "a b c"),
            (" .hidden ", "hidden"),
            ("C:\\x", "C  x"),
        ] {
            assert_eq!(folder_name(name), folder, "{name}");
        }
        assert_eq!(folder_name(&"é".repeat(200)).chars().count(), 60);
    }

    /// A join that is cancelled or fails, up to the point where the folder
    /// is taken back.
    fn fails_with(folder: &Path) {
        Folder::take(folder.to_owned()).unwrap().give_back();
    }

    #[test]
    fn a_failed_join_removes_only_the_folder_it_made() {
        let dir = tempfile::tempdir().unwrap();
        let (new, old) = (dir.path().join("Vaults/New"), dir.path().join("Old"));
        fails_with(&new);
        assert!(!new.exists());
        fs::create_dir(&old).unwrap();
        fails_with(&old);
        assert!(old.is_dir(), "an empty folder of the user's stays");
        // Something came into the one it made.
        let made = Folder::take(new.clone()).unwrap();
        fs::write(new.join("Note.md"), "mine").unwrap();
        made.give_back();
        assert!(new.join("Note.md").exists());
        assert!(Folder::take(new).is_err());
    }

    /// What goes from the core to the page holds the code to type, and not
    /// the QR code's text, which can hold a relay's token.
    #[test]
    fn the_qr_codes_text_is_drawn_and_never_sent() {
        let status = || PairingStatus::Waiting {
            code: "ABC-DEF-GHJ".into(),
            invite: "FROSTFLAKE/2/ABCDEFGHJ/0/HOST*TOKEN/".into(),
            expires_at: 1,
            wrong: 0,
            left: false,
            relays: Vec::new(),
        };
        let plain = serde_json::to_value(status()).unwrap();
        assert!(plain.get("invite").is_none());
        let shown = serde_json::to_string(&view(status())).unwrap();
        assert!(shown.contains("ABC-DEF-GHJ") && shown.contains("squares"));
        assert!(!shown.contains("TOKEN") && !shown.contains("FROSTFLAKE"));
        assert!(!plain.to_string().contains("TOKEN"));
    }

    #[test]
    fn a_folder_with_something_in_it_is_never_joined_into() {
        let dir = tempfile::tempdir().unwrap();
        let place = || free_folder(dir.path(), "Garden");
        assert_eq!(place(), dir.path().join("Garden"));
        fs::create_dir(dir.path().join("Garden")).unwrap();
        assert_eq!(place(), dir.path().join("Garden"));
        fs::write(dir.path().join("Garden/Note.md"), "mine").unwrap();
        fs::write(dir.path().join("Garden 2"), "a file").unwrap();
        assert_eq!(place(), dir.path().join("Garden 3"));
    }
}
