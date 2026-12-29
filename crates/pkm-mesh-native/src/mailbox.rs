//! The user's own sync server as a mailbox ([`pkm_mesh::mailbox`]) for a
//! device that keeps running: when it is asked, what is kept in the state
//! folder, and what the settings show. The requests themselves come from the
//! app ([`Courier`]), so this crate knows no HTTP.

use std::{
    collections::BTreeMap,
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{RecvTimeoutError, channel},
    },
    time::{Duration, Instant},
};

pub use pkm_mesh::mailbox::{Address, MailboxError, Request};
use pkm_mesh::{
    Frontier, MemberKey,
    mailbox::{Mailbox, Post},
};

use crate::state::{create_private, sync_folder};

/// Sends one request and returns the answer's status and body. It ends by
/// itself after a while also when nothing answers.
pub type Courier = Arc<dyn Fn(Request<'_>) -> Result<(u16, Vec<u8>), String> + Send + Sync>;

const FILE: &str = "mailbox";

/// After a visit the next one waits so long. A note that is being written is
/// saved every second, and need not be sent as often.
pub(crate) const PAUSE: Duration = Duration::from_secs(5);

/// How this device stands with the server, for the settings.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MailboxStatus {
    /// The server, as the user would write it.
    pub address: String,
    /// `connecting`, `on`, `unreadable`, or a [`MailboxError::code`].
    pub state: &'static str,
    /// When everything there was last taken and left (Unix seconds).
    pub last: Option<u64>,
    /// The server lost something, and the devices fill it again.
    pub went_back: bool,
    /// Another device's history does not agree with this one's.
    pub trouble: bool,
    /// Another device runs a version of the app that this one cannot share
    /// with.
    pub other_version: bool,
}

/// The connection to the server; locked while a visit runs.
pub(crate) struct Run {
    pub mailbox: Mailbox,
    kept: String,
}

#[derive(Default)]
pub(crate) struct Timing {
    pub busy: bool,
    /// A round came while a visit ran, or soon after it.
    pub again: bool,
    pub failures: u32,
    pub not_before: Option<Instant>,
}

/// What the service has for the server.
#[derive(Default)]
pub(crate) struct MailboxSide {
    pub courier: Mutex<Option<Courier>>,
    pub run: Mutex<Option<Run>>,
    pub status: Mutex<Option<MailboxStatus>>,
    pub timing: Mutex<Timing>,
    /// The devices met directly since the last visit.
    pub met: Mutex<BTreeMap<MemberKey, (u64, Frontier)>>,
    /// Ends a running visit: the user changed or turned off the server.
    pub cancel: AtomicBool,
}

impl Run {
    pub fn new(mailbox: Mailbox) -> Self {
        Self {
            mailbox,
            kept: String::new(),
        }
    }

    /// The server kept in a state folder.
    pub fn load(state: &Path) -> io::Result<Option<Self>> {
        match fs::read_to_string(state.join(FILE)) {
            Ok(kept) => match Mailbox::from_text(&kept) {
                Some(mailbox) => Ok(Some(Self { mailbox, kept })),
                None => Err(io::ErrorKind::InvalidData.into()),
            },
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Keeps it: owner-only, replaced whole.
    pub fn save(&mut self, state: &Path) -> io::Result<()> {
        let text = self.mailbox.to_text();
        if text == self.kept {
            return Ok(());
        }
        let aside = state.join(format!("{FILE}.new"));
        remove(&aside)?;
        create_private(&aside, text.as_bytes())?;
        fs::rename(&aside, state.join(FILE))?;
        sync_folder(state)?;
        self.kept = text;
        Ok(())
    }
}

fn remove(path: &PathBuf) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Forgets the server kept in a state folder.
pub(crate) fn forget(state: &Path) -> io::Result<()> {
    remove(&state.join(format!("{FILE}.new")))?;
    remove(&state.join(FILE))?;
    sync_folder(state)
}

/// Hands requests to the courier and stops waiting for an answer as soon as
/// `ended` says so, so that closing the app does not wait for the network.
pub(crate) struct Posting<'a> {
    pub courier: Courier,
    pub ended: &'a dyn Fn() -> bool,
}

impl Post for Posting<'_> {
    async fn send(&self, request: Request<'_>) -> Result<(u16, Vec<u8>), String> {
        if (self.ended)() {
            return Err("stopped".into());
        }
        let courier = Arc::clone(&self.courier);
        let token = request.token.map(str::to_owned);
        let (method, url) = (request.method, request.url);
        let (content_type, body) = (request.content_type, request.body);
        let (answer, answered) = channel();
        std::thread::spawn(move || {
            let token = token.as_deref();
            let _ = answer.send(courier(Request {
                method,
                url,
                token,
                content_type,
                body,
            }));
        });
        loop {
            match answered.recv_timeout(Duration::from_millis(100)) {
                Ok(result) => return result,
                Err(RecvTimeoutError::Timeout) if !(self.ended)() => {}
                Err(RecvTimeoutError::Timeout) => return Err("stopped".into()),
                Err(RecvTimeoutError::Disconnected) => return Err("no answer".into()),
            }
        }
    }
}

impl MailboxSide {
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
}
