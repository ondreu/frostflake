//! A device's private mesh state folder, outside the vault: its key, its
//! records (membership and history), and what its vault folder last agreed
//! with. Like the batch and recovery state, it never lives in the vault.
//!
//! - `device.key`: the device's secret key, created once, readable only by
//!   the owner (0600 in a 0700 folder on Unix).
//! - `mesh.log`: records appended and synced before anything leaves the
//!   device; a record torn by a crash is cut off when opening.
//! - `applied`: replaced atomically (written aside, synced, renamed).
//! - `relay`: the link to the user's own relay, when one is set
//!   ([`crate::relay`]); 0600 like the key.
//! - `owner.lock`: held while a process has the device open, so two
//!   processes (`pkm-mesh run` and `pkm-mcp --mesh`, say) never both
//!   append to its log.

use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Arc,
};

use pkm_mesh::{
    Device, DeviceKey, MemberKey, Op, OpenError, RootKey, RosterError,
    disk::{Applied, ReconcileError, Report, reconcile},
    session::{Conn, Outcome, Save, SessionError, run},
};
use pkm_vault_fs::{Vault, VaultError};

use crate::{
    VaultDisk,
    contacts::{self, Contact, Contacts, Via},
};

const KEY: &str = "device.key";
const LOG: &str = "mesh.log";
const APPLIED: &str = "applied";
const OWNER: &str = "owner.lock";

#[derive(Debug)]
pub enum StateError {
    Io(io::Error),
    /// The folder already holds a device.
    Exists,
    /// The key file is not a key.
    BadKey,
    Open(OpenError),
    Roster(RosterError),
    Vault(VaultError),
    /// Another process has this device open.
    Busy,
}

impl std::fmt::Display for StateError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Busy => {
                f.write_str("another process has this device open (stop it first, or use that one)")
            }
            other => write!(f, "{other:?}"),
        }
    }
}

/// Holds the folder's owner lock for as long as the file stays open.
fn own(dir: &Path) -> Result<File, StateError> {
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(OWNER))?;
    match pkm_vault_fs::file_lock::try_lock(&lock) {
        Ok(()) => Ok(lock),
        Err(fs::TryLockError::WouldBlock) => Err(StateError::Busy),
        Err(fs::TryLockError::Error(error)) => Err(error.into()),
    }
}

impl From<io::Error> for StateError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

pub struct MeshState {
    dir: PathBuf,
    _owner: File,
    log: Log,
    pub device: Device,
    pub applied: Applied,
}

/// `mesh.log`, and how much of the device's bytes it holds.
struct Log {
    dir: PathBuf,
    file: File,
    persisted: usize,
    /// The device was compacted but the file was not rewritten yet, so the
    /// file's bytes are not the start of the device's: only a rewrite may
    /// follow, never an append.
    outdated: bool,
    /// Framed size after the last compaction rewrite (0 = never). The
    /// auto-trigger fires only once the log has at least doubled past
    /// it (bug B2 churn rerun): rewriting the whole log on every flush
    /// over budget made merge-back take minutes and starved sessions.
    compacted_at: usize,
}

/// Compaction budget for `mesh.log` (bug B2): at most ~32 MiB of
/// framed history before the log is rewritten as checkpoint + tail.
pub const LOG_BUDGET: usize = 32 * 1024 * 1024;

/// The compaction budget as a named default, so tests and the stress
/// harness can state the production bound without hardcoding it.
pub const DEFAULT_LOG_BUDGET: usize = LOG_BUDGET;

/// Parses a candidate budget override: a positive byte count wins,
/// anything else (unset text, `0`, garbage) keeps the default. `0`
/// never disables compaction: silently rewriting at any size would
/// starve sessions (the doubling rule in [`MeshState::flush`] exists
/// for that reason); a tight positive budget is the stress knob.
pub fn log_budget_from(text: Option<&str>) -> usize {
    text.and_then(|text| text.trim().parse::<usize>().ok())
        .filter(|budget| *budget > 0)
        .unwrap_or(DEFAULT_LOG_BUDGET)
}

/// The compaction budget for this process: `PKM_MESH_LOG_BUDGET_BYTES`
/// overrides [`DEFAULT_LOG_BUDGET`] (mesh stress hunt: tight budgets
/// force frequent compaction so fetch-on-demand and floor-crossing
/// peers are exercised in short runs).
pub fn log_budget() -> usize {
    log_budget_from(std::env::var("PKM_MESH_LOG_BUDGET_BYTES").ok().as_deref())
}

impl Log {
    /// Appends what the file does not hold yet, in order: a save that
    /// failed earlier is made up for first.
    fn write(&mut self, device: &mut Device) -> io::Result<()> {
        device.sync();
        if self.outdated {
            return self.rewrite(device.bytes());
        }
        let bytes = &device.bytes()[self.persisted..];
        if !bytes.is_empty() {
            // A failed write may have left part of its bytes behind (a
            // full disk). Only this process writes the file.
            if self.file.metadata()?.len() > self.persisted as u64 {
                self.file.set_len(self.persisted as u64)?;
                // A handle that is not append-only writes at its position.
                #[cfg(windows)]
                io::Seek::seek(&mut self.file, io::SeekFrom::End(0))?;
            }
            self.file.write_all(bytes)?;
            self.file.sync_all()?;
            self.persisted += bytes.len();
        }
        Ok(())
    }

    /// Rewrites the log file from the device's compacted bytes (written
    /// aside, synced, renamed — the same discipline as `applied`).
    ///
    /// Crash safety (mesh stress hunt, finding MESH-STRESS-01): the
    /// rename is the atomic commit point. `sync_folder` after it makes
    /// the rename itself durable before anything else. A kill between
    /// the rename and the folder sync can still lose the rename and
    /// resurrect the old log, but that log loses nothing: its framed
    /// bytes are a prefix of the same history, and the torn tail (if
    /// any) is cut on open. The append handle is reopened on the NEW
    /// file only after a successful rename; on failure it is reopened
    /// on the old file at its end, so later appends never land in an
    /// unlinked inode (the pre-existing handle-reopen order reopened
    /// the old path BEFORE the rename and silently discarded the
    /// successful first reopen — the append handle then pointed at
    /// whichever file the rename left behind, and `persisted` no
    /// longer matched the file).
    fn rewrite(&mut self, bytes: &[u8]) -> io::Result<()> {
        let dir = self.dir.as_path();
        let aside = dir.join(format!("{LOG}.new"));
        let _ = fs::remove_file(&aside);
        create_private(&aside, bytes)?;
        // Close the append handle before replacing the file (required
        // on Windows; harmless elsewhere).
        drop(std::mem::replace(
            &mut self.file,
            File::open(dir.join(LOG))?,
        ));
        match fs::rename(&aside, dir.join(LOG)) {
            Ok(()) => {
                // Until the new file is open and durable, a later save
                // must rewrite again.
                self.file = open_log(&dir.join(LOG))?;
                sync_folder(dir)?;
                self.persisted = bytes.len();
                self.outdated = false;
            }
            Err(error) => {
                // Rename failed: the old log is still there. Reopen the
                // append handle on it at its end so later appends go to
                // the file that survives, and drop the aside file.
                let _ = fs::remove_file(&aside);
                self.file = open_log(&dir.join(LOG))?;
                return Err(error);
            }
        }
        Ok(())
    }
}

impl Save for Log {
    fn save(&mut self, device: &mut Device) -> Result<(), String> {
        self.write(device).map_err(|error| error.to_string())
    }
}

/// Opens the log for appending. On Windows an append-only handle has no
/// write-data access, so `set_len` (cutting a torn record) and the flush
/// would be refused: the log is opened for writing at its end instead. Only
/// the owner of the state folder writes it.
fn open_log(path: &Path) -> io::Result<File> {
    #[cfg(windows)]
    {
        let mut file = OpenOptions::new().write(true).open(path)?;
        io::Seek::seek(&mut file, io::SeekFrom::End(0))?;
        Ok(file)
    }
    #[cfg(not(windows))]
    OpenOptions::new().append(true).open(path)
}

fn private_folder(dir: &Path) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(dir, fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

pub(crate) fn sync_folder(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

pub(crate) fn create_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DeviceStatus {
    ThisDevice,
    Member,
    /// Removed from the vault (shown in grey on the map).
    Removed,
    /// This device itself was removed by the mesh (B3): it has learned
    /// of its removal and shows itself as removed, never as an active
    /// member. Only for this device when it is named in the roster and
    /// no longer a member; a not-yet-approved joining device reads
    /// `ThisDevice` instead.
    RemovedSelf,
}

/// One device on the device map.
#[derive(Clone, Debug)]
pub struct DeviceView {
    pub key: MemberKey,
    pub name: String,
    pub status: DeviceStatus,
    /// Who admitted it; `None` for the recovery kit (or a removed device).
    pub added_by: Option<MemberKey>,
    /// This device's last completed session with it, if any.
    pub contact: Option<Contact>,
}

impl MeshState {
    /// The first device of a new vault mesh, admitted by the recovery
    /// kit's root key.
    pub fn create_first(dir: &Path, root: &RootKey, name: &str) -> Result<Self, StateError> {
        Self::create(dir, |_| Ok(Device::first(root, name)))
    }

    /// A device joining a vault mesh from its create operation (carried by
    /// the pairing code); a member must still approve it.
    pub fn create_joining(dir: &Path, create: Op) -> Result<Self, StateError> {
        Self::create(dir, |_| Device::joining(create).map_err(StateError::Roster))
    }

    /// A device that pairing just brought in ([`pkm_mesh::pairing::join`]).
    pub fn create_paired(dir: &Path, device: Device) -> Result<Self, StateError> {
        Self::create(dir, |_| Ok(device))
    }

    /// Whether a device already lives in `dir` (checked before pairing, so
    /// a code is not used up on a folder that cannot take the device).
    pub fn exists(dir: &Path) -> bool {
        dir.join(KEY).exists() || dir.join(LOG).exists()
    }

    fn create(
        dir: &Path,
        device: impl FnOnce(()) -> Result<Device, StateError>,
    ) -> Result<Self, StateError> {
        private_folder(dir)?;
        let owner = own(dir)?;
        if dir.join(KEY).exists() || dir.join(LOG).exists() {
            return Err(StateError::Exists);
        }
        let device = device(())?;
        create_private(&dir.join(KEY), &device.key.secret())?;
        create_private(&dir.join(LOG), &[])?;
        sync_folder(dir)?;
        let file = open_log(&dir.join(LOG))?;
        let mut state = Self {
            dir: dir.to_owned(),
            _owner: owner,
            log: Log {
                dir: dir.to_owned(),
                file,
                persisted: 0,
                outdated: false,
                compacted_at: 0,
            },
            device,
            applied: Applied::default(),
        };
        state.flush()?;
        Ok(state)
    }

    /// Opens the device saved in `dir`. A record torn by a crash is cut
    /// off the log.
    pub fn open(dir: &Path) -> Result<Self, StateError> {
        let owner = own(dir)?;
        let mut secret = Vec::new();
        File::open(dir.join(KEY))?.read_to_end(&mut secret)?;
        let secret: [u8; 32] = secret.try_into().map_err(|_| StateError::BadKey)?;
        let key = Arc::new(DeviceKey::from_secret(secret));
        let bytes = fs::read(dir.join(LOG))?;
        let (device, kept) = Device::open(key, &bytes).map_err(StateError::Open)?;
        let file = open_log(&dir.join(LOG))?;
        if kept < bytes.len() {
            file.set_len(kept as u64)?;
            file.sync_all()?;
            // A handle that is not append-only writes at its position.
            #[cfg(windows)]
            io::Seek::seek(&mut &file, io::SeekFrom::End(0))?;
        }
        let applied = match fs::read(dir.join(APPLIED)) {
            Ok(bytes) => Applied::from_bytes(&bytes).unwrap_or_default(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Applied::default(),
            Err(error) => return Err(error.into()),
        };
        Ok(Self {
            dir: dir.to_owned(),
            _owner: owner,
            log: Log {
                dir: dir.to_owned(),
                file,
                persisted: kept,
                outdated: false,
                compacted_at: 0,
            },
            device,
            applied,
        })
    }

    /// Saves what changed and syncs it. Call before anything leaves the
    /// device.
    pub fn flush(&mut self) -> io::Result<()> {
        self.log.write(&mut self.device)?;
        if self.device.bytes().len() > log_budget()
            && self.device.bytes().len() >= self.log.compacted_at.saturating_mul(2).max(1)
        {
            self.compact().map_err(|error| match error {
                StateError::Io(inner) => inner,
                other => io::Error::other(format!("{other:?}")),
            })?;
        }
        Ok(())
    }

    /// Whether `mesh.log` holds everything this device knows.
    pub fn is_saved(&self) -> bool {
        !self.log.outdated && self.log.persisted == self.device.bytes().len()
    }

    /// Makes every save fail (`false`) or work again (`true`), as a full
    /// disk does and stops doing.
    #[cfg(test)]
    pub(crate) fn saves_work(&mut self, work: bool) {
        let path = self.dir.join(LOG);
        self.log.file = if work {
            open_log(&path)
        } else {
            File::open(&path)
        }
        .unwrap();
    }

    /// Compacts the log now (bug B2): rewrites `mesh.log` as
    /// checkpoint + tail and drops non-live content from RAM. Safe to
    /// call any time the device is exclusively held (the state lock).
    pub fn compact(&mut self) -> Result<usize, StateError> {
        let size = self
            .device
            .compact(0)
            .map_err(|error| StateError::Io(io::Error::other(format!("{error:?}"))))?;
        self.log.outdated = true;
        self.log.rewrite(self.device.bytes())?;
        self.log.compacted_at = size;
        Ok(size)
    }

    /// One sync session with a peer over `conn`, saving as it goes.
    pub fn sync_over(
        &mut self,
        conn: &mut dyn Conn,
        initiator: bool,
    ) -> Result<Outcome, SessionError> {
        run(&mut self.device, &mut self.log, conn, initiator)
    }

    /// Takes edits made in the vault folder into the mesh and writes the
    /// mesh's view there, then saves what the folder now agrees with.
    pub fn reconcile(&mut self, vault: &Vault) -> Result<Report, StateError> {
        // `save` below gets only what the reconcile adds; anything an
        // earlier failed save left out must be in the file before it.
        self.log.write(&mut self.device)?;
        let Self {
            log,
            device,
            applied,
            ..
        } = self;
        let mut save = |bytes: &[u8]| -> Result<(), String> {
            log.file
                .write_all(bytes)
                .and_then(|()| log.file.sync_all())
                .map_err(|error| error.to_string())?;
            log.persisted += bytes.len();
            Ok(())
        };
        let result = reconcile(device, applied, &VaultDisk(vault), &mut save);
        // What the folder agrees with is saved even after a refused write,
        // but never ahead of the log: after a restart, an edit marked as
        // taken that the log does not hold would be overwritten.
        if !matches!(result, Err(ReconcileError::Save(_))) {
            self.save_applied()?;
        }
        result.map_err(|error| match error {
            ReconcileError::Disk(error) => StateError::Vault(error),
            ReconcileError::Save(message) => StateError::Io(io::Error::other(message)),
        })
    }

    /// Records a completed session in the contacts file (history for the
    /// device map; a failure to write it loses only history).
    pub fn record_contact(&self, peer: MemberKey, via: Via, outcome: &Outcome) -> io::Result<()> {
        let mut contacts = Contacts::load(&self.dir);
        contacts.record(peer, via, outcome.received, outcome.sent, contacts::now());
        contacts::save(&self.dir, &contacts)?;
        sync_folder(&self.dir)
    }

    /// Every device the vault has named, for the device map: this one, the
    /// members, and removed ones, with what this device saw of each.
    pub fn devices(&self) -> Vec<DeviceView> {
        let members = self.device.roster.members();
        let contacts = Contacts::load(&self.dir);
        let me = self.device.member_key();
        self.device
            .roster
            .named()
            .into_iter()
            .map(|(key, name)| {
                let member = members.get(&key);
                DeviceView {
                    key,
                    name: member.map_or(name, |member| member.name.clone()),
                    status: if key == me && member.is_none() {
                        DeviceStatus::RemovedSelf
                    } else if key == me {
                        DeviceStatus::ThisDevice
                    } else if member.is_some() {
                        DeviceStatus::Member
                    } else {
                        DeviceStatus::Removed
                    },
                    added_by: member.and_then(|member| member.added_by),
                    contact: contacts.0.get(&key).cloned(),
                }
            })
            .collect()
    }

    fn save_applied(&self) -> io::Result<()> {
        let aside = self.dir.join(format!("{APPLIED}.new"));
        let _ = fs::remove_file(&aside);
        create_private(&aside, &self.applied.to_bytes())?;
        fs::rename(&aside, self.dir.join(APPLIED))?;
        sync_folder(&self.dir)
    }
}

/// One pending conflict as the status reader reports it: the path and
/// the two version ids it was made from. The full record (sides, ranges)
/// stays in the replica; the harness only needs to know that a pending
/// conflict survived, where, and from which heads.
#[derive(Clone, Debug, serde::Serialize)]
pub struct PendingPath {
    pub path: String,
    pub heads: Vec<String>,
}

/// A read-only snapshot of a device's mesh state for inspection tools
/// (mesh stress hunt): pending conflicts, per-path version listings,
/// and resident content size. Never writes anything and never takes
/// the state lock, so it works while the owning process runs.
#[derive(Clone, Debug, serde::Serialize)]
pub struct StateStatus {
    /// Pending conflicts, sorted by path.
    pub pending: Vec<PendingPath>,
    /// `(path, revisions)`: every version the log retains for each
    /// path, newest first — exactly what `note_versions` lists.
    pub versions: Vec<(String, Vec<String>)>,
    /// Bytes of version content currently resident in RAM.
    pub resident_bytes: usize,
    /// Framed `mesh.log` size on disk.
    pub log_bytes: usize,
}

/// Opens a device's state read-only: reads the key and the whole log,
/// replays it in memory, and never truncates, appends, or takes the
/// owner lock (a torn tail is simply not replayed, which is exactly
/// what the next exclusive `open` would cut). Used by the `status`
/// and `history` CLI commands and the stress harness assertions.
pub fn status(dir: &Path) -> Result<StateStatus, StateError> {
    let mut secret = Vec::new();
    File::open(dir.join(KEY))?.read_to_end(&mut secret)?;
    let secret: [u8; 32] = secret.try_into().map_err(|_| StateError::BadKey)?;
    let key = Arc::new(DeviceKey::from_secret(secret));
    let bytes = fs::read(dir.join(LOG))?;
    let log_bytes = bytes.len();
    let (device, _) = Device::open(key, &bytes).map_err(StateError::Open)?;
    let replica = &device.replica;
    let mut pending = Vec::new();
    for record in replica.pending_conflicts() {
        pending.push(PendingPath {
            path: record.path,
            heads: record.heads,
        });
    }
    // Version listing per path: `note_versions` follows rename lineages,
    // so listing every view path (what `view` shows) plus every path the
    // replica knows gives each lineage exactly once under its winner.
    let mut paths: std::collections::BTreeSet<String> = replica.view().keys().cloned().collect();
    for path in replica.paths() {
        paths.insert(path);
    }
    let mut versions = Vec::new();
    for path in paths {
        let revisions: Vec<String> = replica
            .note_versions(&path)
            .into_iter()
            .map(|version| version.revision)
            .collect();
        if !revisions.is_empty() {
            versions.push((path, revisions));
        }
    }
    Ok(StateStatus {
        pending,
        versions,
        resident_bytes: replica.resident_content_bytes(),
        log_bytes,
    })
}
