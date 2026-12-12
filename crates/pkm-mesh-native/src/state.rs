//! A device's private mesh state folder, outside the vault: its key, its
//! records (membership and history), and what its vault folder last agreed
//! with. Like the batch and recovery state, it never lives in the vault.
//!
//! - `device.key`: the device's secret key, created once, readable only by
//!   the owner (0600 in a 0700 folder on Unix).
//! - `mesh.log`: records appended and synced before anything leaves the
//!   device; a record torn by a crash is cut off when opening.
//! - `applied`: replaced atomically (written aside, synced, renamed).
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
    match lock.try_lock() {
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
    /// Bounds simultaneous snapshot-clone sessions per peer (see
    /// [`SessionGate`]): a clone transiently copies the in-memory index
    /// (contents are `Arc`-shared), and unbounded concurrent sessions
    /// thrash; admission is try-only so mutual dials fail fast instead of
    /// deadlocking, and a refused session retries on the next round.
    pub session_gate: std::sync::Arc<SessionGate>,
}

/// One-at-a-time admission for snapshot sessions (see
/// [`MeshState::session_gate`]).
pub struct SessionGate {
    active: std::sync::Mutex<std::collections::BTreeSet<String>>,
    free: std::sync::Condvar,
}

/// Most snapshot sessions one device runs at once, across all peers.
const MAX_SNAPSHOT_SESSIONS: usize = 4;

impl SessionGate {
    pub fn new() -> Self {
        Self {
            active: std::sync::Mutex::new(std::collections::BTreeSet::new()),
            free: std::sync::Condvar::new(),
        }
    }

    /// Takes the slot for `peer` without waiting: fails if a session with
    /// this peer is already running, or too many sessions are. Failing
    /// fast (rather than queueing with the connection open) is
    /// load-bearing: two devices dialing each other at the same moment
    /// would otherwise deadlock — each side's outgoing session holding
    /// its gate while the incoming session waits behind it — until read
    /// timeouts fire (the Dec-10 mutual-dial lesson). A refused session
    /// retries on the next round. Per-peer keys (not one global slot)
    /// keep pairwise progress flowing while another pair's long transfer
    /// runs; a single global slot starved the trio again in testing.
    pub fn try_acquire(&self, peer: &str) -> bool {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if active.len() >= MAX_SNAPSHOT_SESSIONS || active.contains(peer) {
            return false;
        }
        active.insert(peer.to_owned());
        true
    }

    pub fn release(&self, peer: &str) {
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        active.remove(peer);
        self.free.notify_all();
    }
}

impl Default for SessionGate {
    fn default() -> Self {
        Self::new()
    }
}

/// `mesh.log`, and how much of the device's bytes it holds.
struct Log {
    file: File,
    persisted: usize,
}

impl Log {
    fn write(&mut self, device: &mut Device) -> io::Result<()> {
        device.sync();
        let bytes = &device.bytes()[self.persisted..];
        if !bytes.is_empty() {
            self.file.write_all(bytes)?;
            self.file.sync_all()?;
            self.persisted += bytes.len();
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

fn sync_folder(dir: &Path) -> io::Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

fn create_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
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
            log: Log { file, persisted: 0 },
            device,
            applied: Applied::default(),
            session_gate: Arc::new(SessionGate::new()),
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
                file,
                persisted: kept,
            },
            device,
            applied,
            session_gate: Arc::new(SessionGate::new()),
        })
    }

    /// Saves what changed and syncs it. Call before anything leaves the
    /// device.
    pub fn flush(&mut self) -> io::Result<()> {
        self.log.write(&mut self.device)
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
        // What the folder agrees with is saved even after a refused write.
        self.save_applied()?;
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
                    status: if key == me {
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
