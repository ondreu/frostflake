//! Adding a device: one shows a code, the other scans or types it, both
//! confirm (`pkm_mesh::handshake` is what they say to each other).
//!
//! The users choose which of the two shows it ([`PairingHost::open`] or
//! [`Joiner::show`]), and the other one looks ([`Joiner::new`] or
//! [`PairingHost::call`]). The code itself says which kind it is.
//!
//! Nobody picks a way to connect. The waiting device can be reached on the
//! local network and on a relay at the same time, and the other one tries
//! everything it knows at once: the addresses in the QR code, a call on the
//! local network (to everybody, and to each neighbour for routers that pass
//! no broadcasts), and the relay. The first way that leads to a device with
//! the same code wins.
//!
//! Connections that fail before the code was proved cost nothing: the window
//! stays open for the next one. Five wrong codes or ten minutes end it. The
//! device that looks counts too: see [`Tries`].

use std::{
    io,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use pkm_mesh::{
    Device, DeviceKey, MemberKey, Signer,
    guest::{Pass, Terms},
    handshake::{self, Answer, Gift, GreetError, Host, Info, Notice, PairError, Say},
    session::Conn,
};
use pkm_pairing::{Code, MAX_WRONG};
use pkm_vault_fs::Vault;
use serde::Serialize;

use crate::{
    contacts::{self, Via},
    internet::OpenMeeting,
    lock,
    meet::{self, Door, DoorOptions, Found, Greeted, Hello, Link, Look, Lost, Waits},
    noise::IDLE_TIMEOUT,
    relay::{RelayChoice, RelayLink},
    service::MeshService,
    state::{MeshState, StateError},
    tries::Tries,
};

pub use pkm_mesh::invite::{Invite, InviteError};

/// How long a code works.
pub const LIFETIME: Duration = Duration::from_secs(10 * 60);
/// How long after its end a window still tells callers that it is over.
const AFTERWARDS: Duration = Duration::from_secs(10 * 60);
/// How long a device looks for the one that shows the code.
pub const SEARCH: Duration = Duration::from_secs(30);
// --- the member's side ---------------------------------------------------

/// How the other device was reached.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Way {
    Network,
    Relay,
}

/// What the member's screen shows.
#[derive(Clone, Serialize, PartialEq)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum PairingStatus {
    Waiting {
        /// To type, as `ABC-DEF-GHJ`.
        code: String,
        /// The text of the QR code, for whoever draws it. It holds the relay's
        /// token, so it goes nowhere else.
        #[serde(skip)]
        invite: String,
        expires_at: u64,
        /// Wrong codes so far.
        wrong: u8,
        /// A device proved the code and then went away.
        left: bool,
        /// The relays the window can also be reached through.
        relays: Vec<RelayStanding>,
    },
    /// Looking for the new device, which shows the code.
    Searching {
        /// Seconds until it gives up.
        seconds: u64,
    },
    /// The new device was not found in [`SEARCH`]; see
    /// [`JoinProblem::NotFound`].
    NotFound {
        network: &'static str,
        vpn: bool,
        relay: Option<RelayStanding>,
        /// Why this device did not look on the relay where new devices wait.
        kept_off: Option<KeptOff>,
    },
    /// A device proved the code. `fingerprint` is shown on both screens.
    Approve {
        name: String,
        fingerprint: String,
        way: Way,
        /// The host of a relay both devices will use from now on, when this
        /// one used none and they met there.
        relay_added: Option<String>,
        /// This side's user has confirmed; the other one has not.
        confirmed: bool,
        /// It asks for a private session: some hours, and no device.
        guest: bool,
    },
    Syncing {
        name: String,
    },
    Added {
        name: String,
        /// The project's relay is used from now on, because it is the only
        /// way these two devices met and none was set.
        relay_added: Option<String>,
        /// A private session was let in, not a device.
        guest: bool,
    },
    /// Closed on this device.
    Ended,
    Failed {
        problem: HostProblem,
    },
}

/// Without the code.
impl std::fmt::Debug for PairingStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Waiting { .. } => "Waiting",
            Self::Searching { .. } => "Searching",
            Self::NotFound { .. } => "NotFound",
            Self::Approve { .. } => "Approve",
            Self::Syncing { .. } => "Syncing",
            Self::Added { .. } => "Added",
            Self::Ended => "Ended",
            Self::Failed { problem } => return write!(f, "Failed({problem:?})"),
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RelayStanding {
    pub host: String,
    /// `connecting`, `connected`, `refused` or `unreachable`.
    pub state: &'static str,
}

/// Why a window ended without a new device.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HostProblem {
    Expired,
    TooManyWrong,
    /// Declined here.
    Declined,
    /// Declined on the new device.
    DeclinedThere,
    /// This device was removed from the group.
    NotAMember,
    /// The approval could not be saved.
    NotSaved,
    /// The code this device scanned or typed is not the one on the new
    /// device.
    WrongCode,
    /// The new device stopped answering while the users confirmed.
    Left,
}

/// How a window is opened.
pub struct HostOptions {
    /// Where to listen, for example `0.0.0.0`.
    pub listen_host: String,
    /// The port to listen on; 0 takes any free one.
    pub listen_port: u16,
    /// Where to call on the local network; `None` for nowhere.
    pub announce: Option<SocketAddr>,
    pub lifetime: Duration,
    /// The notebook's name, for the new device's screen.
    pub notebook: String,
    pub server_key: Option<[u8; 32]>,
    /// What this device's user chose. An own relay is in the QR code; the
    /// new device gets the choice.
    pub relay: RelayChoice,
    /// A relay both apps know, so that a typed code works too when the
    /// devices share no network. Used only when the user chose nothing.
    pub common_relay: Option<RelayLink>,
    /// How to reach relays, on platforms that can.
    pub meeting: Option<OpenMeeting>,
    /// Told of the relay both apps know when a device was added through it
    /// and this device used none: it keeps the relay, or the two would not
    /// meet again.
    pub adopt: Option<Adopt>,
}

pub type Adopt = Box<dyn Fn(&RelayLink) + Send + Sync>;

/// How the member looks for a new device that shows the code. As in
/// [`HostOptions`] where the names are the same.
pub struct CallOptions {
    pub invite: Invite,
    /// Where to call on the local network; `None` for nowhere.
    pub call: Option<SocketAddr>,
    pub notebook: String,
    pub server_key: Option<[u8; 32]>,
    pub relay: RelayChoice,
    pub common_relay: Option<RelayLink>,
    /// Where [`Tries`] are counted; the same file for every attempt.
    pub tries: PathBuf,
    pub meeting: Option<OpenMeeting>,
    pub search: Duration,
    pub adopt: Option<Adopt>,
}

/// A new device waits on the relay every app knows, and this one does not go
/// there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeptOff {
    /// The user turned relays off.
    Off,
    /// The user has their own.
    Own,
}

/// What the member needs to find the new device.
struct Calling {
    look: Arc<Look<Host>>,
    kept_off: Option<KeptOff>,
}

/// How the member meets the new device.
enum Means {
    /// Shows the code.
    Door(Door),
    /// Scanned or typed it.
    Call(Calling),
}

struct Shared {
    service: Arc<MeshService>,
    code: Code,
    info: Info,
    server_key: Option<[u8; 32]>,
    /// What this device's user chose.
    relay: RelayChoice,
    means: Means,
    expires_at: u64,
    deadline: Instant,
    invite: String,
    stage: Mutex<Stage>,
    /// How many wrong codes were tried; held while one is checked.
    wrong: Mutex<u8>,
    cancelled: AtomicBool,
    adopt: Option<Adopt>,
}

/// How a confirmation ended without a new member.
enum HostEnd {
    Declined,
    /// It stopped answering.
    Away,
    Problem(HostProblem),
}

impl From<PairError> for HostEnd {
    fn from(error: PairError) -> Self {
        match error {
            PairError::Declined => Self::Declined,
            _ => Self::Away,
        }
    }
}

/// What a confirmed pairing gives.
enum Admission {
    /// The operation that made the group.
    Device(pkm_mesh::membership::Op),
    Guest(Pass),
}

enum Stage {
    Searching,
    Waiting {
        left: bool,
    },
    Confirming {
        name: String,
        fingerprint: String,
        way: Way,
        relay_added: Option<String>,
        answer: Option<bool>,
        /// For a guest: what the user chose.
        guest: Option<Terms>,
    },
    Done(PairingStatus),
}

/// The member side of one pairing window. Drop or [`PairingHost::cancel`]
/// closes it and joins its threads, so nothing outlives it.
pub struct PairingHost {
    shared: Arc<Shared>,
    threads: Mutex<Vec<JoinHandle<()>>>,
}

impl PairingHost {
    /// Shows a code and waits for the new device.
    pub fn open(service: Arc<MeshService>, options: HostOptions) -> io::Result<Arc<Self>> {
        // Whoever turned relays off or named their own is never on another.
        let link = match &options.relay {
            RelayChoice::Unset => options.common_relay.clone(),
            RelayChoice::Off => None,
            RelayChoice::On(own) => Some(own.clone()),
        }
        .filter(|_| options.meeting.is_some());
        let code = if link.is_some() && link == options.common_relay {
            Code::random()
        } else {
            Code::random_apart()
        };
        let expires_at = contacts::now().saturating_add(options.lifetime.as_secs());
        let (door, listening, addresses) = Door::bind(
            &code,
            DoorOptions {
                listen_host: options.listen_host,
                listen_port: options.listen_port,
                announce: options.announce,
                relay: link.clone(),
                service: Some(Arc::clone(&service)),
            },
        )?;
        let invite = Invite {
            code: code.clone(),
            addresses,
            relay: link,
            expires_at: Some(expires_at),
        };
        let shared = Arc::new(Shared {
            info: info(&service, options.notebook),
            service,
            server_key: options.server_key,
            relay: options.relay,
            means: Means::Door(door),
            expires_at,
            deadline: Instant::now() + options.lifetime,
            invite: invite.text(),
            code,
            stage: Mutex::new(Stage::Waiting { left: false }),
            wrong: Mutex::new(0),
            cancelled: AtomicBool::new(false),
            adopt: options.adopt,
        });
        let threads = meet::wait(&shared, listening, options.meeting.as_ref());
        Ok(Arc::new(Self {
            shared,
            threads: Mutex::new(threads),
        }))
    }

    /// Looks for the new device that shows the code.
    pub fn call(service: Arc<MeshService>, options: CallOptions) -> Arc<Self> {
        let CallOptions { invite, search, .. } = options;
        let (code, tries) = (invite.code.clone(), Tries::of(options.tries, &invite.code));
        // The new device waits on the relay every app knows or on none. Who
        // turned relays off or named their own does not go there for it.
        let link = match &options.relay {
            RelayChoice::Unset => options.common_relay.clone(),
            RelayChoice::Off => None,
            RelayChoice::On(own) => Some(own.clone()),
        }
        .filter(|link| Some(link) == options.common_relay.as_ref())
        .filter(|_| invite.code.on_known_relay());
        let kept_off = match &options.relay {
            _ if link.is_some() || !invite.code.on_known_relay() => None,
            RelayChoice::Off => Some(KeptOff::Off),
            RelayChoice::On(_) => Some(KeptOff::Own),
            // This app knows no such relay.
            RelayChoice::Unset => None,
        };
        let relay = options.meeting.zip(link);
        let through = relay.as_ref().map(|(_, link)| link.clone());
        let spent = tries.spent();
        let look = Look::new(
            invite,
            search,
            Arc::new({
                let code = code.clone();
                move |conn: &mut dyn Conn| calls(conn, &code, &tries)
            }),
        );
        let shared = Arc::new(Shared {
            info: info(&service, options.notebook),
            service,
            server_key: options.server_key,
            relay: options.relay,
            means: Means::Call(Calling {
                look: Arc::clone(&look),
                kept_off,
            }),
            expires_at: 0,
            deadline: Instant::now() + search,
            invite: String::new(),
            code,
            stage: Mutex::new(if spent {
                failed(HostProblem::TooManyWrong)
            } else {
                Stage::Searching
            }),
            wrong: Mutex::new(0),
            cancelled: AtomicBool::new(false),
            adopt: options.adopt,
        });
        let looking = (!spent).then(|| {
            let shared = Arc::clone(&shared);
            thread::spawn(move || match look.run(options.call, relay) {
                Ok(Found {
                    mut link,
                    hello,
                    way,
                }) => {
                    let through = through.filter(|_| way == Way::Relay);
                    shared.meets(hello, link.conn(), way, through.as_ref());
                    link.hang_up();
                }
                Err(lost) => shared.lost(lost),
            })
        });
        Arc::new(Self {
            shared,
            threads: Mutex::new(looking.into_iter().collect()),
        })
    }

    /// What to show now. Only a waiting window tells its code.
    pub fn status(&self) -> PairingStatus {
        self.shared.status()
    }

    /// The user lets the named guest in, on these terms. Anything but a guest
    /// is left as it is.
    pub fn answer_guest(&self, terms: Terms) {
        if let Stage::Confirming {
            answer,
            guest: Some(chosen),
            ..
        } = &mut *lock(&self.shared.stage)
        {
            (*answer, *chosen) = (Some(true), terms);
        }
    }

    /// The user confirms (`true`) or declines the named device, or guest.
    pub fn answer(&self, approve: bool) {
        if let Stage::Confirming { answer, .. } = &mut *lock(&self.shared.stage) {
            *answer = Some(approve);
        }
    }

    /// Ends the window now.
    pub fn cancel(&self) {
        self.shared.cancelled.store(true, Ordering::SeqCst);
        match &self.shared.means {
            Means::Door(door) => door.close(),
            Means::Call(calling) => calling.look.cancel(),
        }
        let threads: Vec<_> = lock(&self.threads).drain(..).collect();
        for thread in threads {
            let _ = thread.join();
        }
        let mut stage = lock(&self.shared.stage);
        if !matches!(*stage, Stage::Done(PairingStatus::Added { .. })) {
            *stage = Stage::Done(PairingStatus::Ended);
        }
    }
}

impl Drop for PairingHost {
    fn drop(&mut self) {
        self.cancel();
    }
}

fn info(service: &MeshService, notebook: String) -> Info {
    Info {
        device: service.device_name(),
        notebook,
        key: Some(service.status().device),
    }
}

fn failed(problem: HostProblem) -> Stage {
    Stage::Done(PairingStatus::Failed { problem })
}

/// The member's first words to whoever may be the new device. Each check of
/// a proof lets a stranger test one guess, so they are counted.
fn calls(conn: &mut dyn Conn, code: &Code, tries: &Tries) -> Greeted<Host> {
    if handshake::announce(conn).is_err() {
        return Greeted::Again;
    }
    let mut spent = false;
    let greeted = Host::greet(conn, code, &mut |right| {
        spent = !tries.take();
        if spent {
            return None;
        }
        let right = right();
        if right {
            tries.give_back();
        }
        Some(right)
    });
    match greeted {
        Ok(host) => Greeted::Right(host),
        Err(_) if spent => Greeted::Over(Notice::TooManyWrong),
        Err(PairError::WrongCode) => Greeted::Over(Notice::WrongCode),
        Err(_) => Greeted::Again,
    }
}

impl Hello for Host {
    fn not_needed(&self, conn: &mut dyn Conn) {
        // It gets its proof back.
        let _ = self.busy(conn);
    }
}

impl Hello for handshake::Joiner {}

impl Shared {
    fn lost(&self, lost: Lost) {
        *lock(&self.stage) = match lost {
            Lost::Cancelled => Stage::Done(PairingStatus::Ended),
            Lost::Over(Notice::Expired) => failed(HostProblem::Expired),
            Lost::Over(Notice::TooManyWrong) => failed(HostProblem::TooManyWrong),
            Lost::Over(Notice::WrongCode) => failed(HostProblem::WrongCode),
            Lost::Nowhere {
                network,
                vpn,
                relay,
            } => Stage::Done(PairingStatus::NotFound {
                network,
                vpn,
                relay,
                kept_off: match &self.means {
                    Means::Call(it) => it.kept_off,
                    Means::Door(_) => None,
                },
            }),
        };
    }

    /// Ends the window when its time is over, unless someone is confirming.
    fn check_time(&self) {
        let mut stage = lock(&self.stage);
        if Instant::now() >= self.deadline && matches!(*stage, Stage::Waiting { .. }) {
            *stage = Stage::Done(PairingStatus::Failed {
                problem: HostProblem::Expired,
            });
        }
    }

    /// What a caller is told instead of a pairing, once the window is over.
    fn over(&self) -> Option<Notice> {
        self.check_time();
        match &*lock(&self.stage) {
            Stage::Done(PairingStatus::Failed {
                problem: HostProblem::TooManyWrong,
            }) => Some(Notice::TooManyWrong),
            Stage::Done(_) => Some(Notice::Expired),
            _ => None,
        }
    }

    fn status(&self) -> PairingStatus {
        self.check_time();
        let wrong = *lock(&self.wrong);
        match &*lock(&self.stage) {
            Stage::Searching => PairingStatus::Searching {
                seconds: match &self.means {
                    Means::Call(calling) => calling.look.seconds(),
                    Means::Door(_) => 0,
                },
            },
            Stage::Waiting { left } => PairingStatus::Waiting {
                code: self.code.shown(),
                invite: self.invite.clone(),
                expires_at: self.expires_at,
                wrong,
                left: *left,
                relays: match &self.means {
                    Means::Door(door) => door.relays(),
                    Means::Call(_) => Vec::new(),
                },
            },
            Stage::Confirming {
                name,
                fingerprint,
                way,
                relay_added,
                answer,
                guest,
            } => PairingStatus::Approve {
                guest: guest.is_some(),
                name: name.clone(),
                fingerprint: fingerprint.clone(),
                way: *way,
                relay_added: relay_added.clone(),
                confirmed: *answer == Some(true),
            },
            Stage::Done(status) => status.clone(),
        }
    }

    /// One connection to the code on this screen, from the first message to
    /// the first sync.
    fn answers(&self, conn: &mut dyn Conn, way: Way, through: Option<&RelayLink>) {
        if let Some(notice) = self.over() {
            let _ = handshake::refuse(conn, notice);
            return;
        }
        let greeted = Host::greet(conn, &self.code, &mut |right| {
            // Held during the check: of many guesses at once, only as many
            // as are left are looked at.
            let mut wrong = lock(&self.wrong);
            if *wrong >= MAX_WRONG {
                return None;
            }
            let right = right();
            if !right {
                *wrong += 1;
                if *wrong == MAX_WRONG {
                    // A device that is being confirmed had the right code
                    // and is not disturbed.
                    let mut stage = lock(&self.stage);
                    if matches!(*stage, Stage::Waiting { .. }) {
                        *stage = Stage::Done(PairingStatus::Failed {
                            problem: HostProblem::TooManyWrong,
                        });
                    }
                }
            }
            Some(right)
        });
        if let Ok(host) = greeted {
            self.meets(host, conn, way, through);
        }
    }

    /// The new device proved the code: both users decide, then the notes go
    /// over.
    fn meets(&self, host: Host, conn: &mut dyn Conn, way: Way, through: Option<&RelayLink>) {
        {
            let mut stage = lock(&self.stage);
            if !matches!(*stage, Stage::Waiting { .. } | Stage::Searching) {
                let _ = host.busy(conn);
                return;
            }
            *stage = Stage::Confirming {
                name: host.name.clone(),
                fingerprint: fingerprint(&host.key),
                way,
                relay_added: through
                    .filter(|_| self.relay == RelayChoice::Unset)
                    .map(|link| link.host().to_owned()),
                answer: None,
                guest: host.guest.then(Terms::default),
            };
        }
        let result = self.confirm(&host, conn, through);
        let next = match result {
            Ok(relay_added) if host.guest => {
                if relay_added.is_some() {
                    self.service.round_soon();
                }
                Stage::Done(PairingStatus::Added {
                    name: host.name,
                    relay_added,
                    guest: true,
                })
            }
            Ok(adopted) => {
                *lock(&self.stage) = Stage::Done(PairingStatus::Syncing {
                    name: host.name.clone(),
                });
                conn.patience(IDLE_TIMEOUT);
                let via = match way {
                    Way::Network => Via::Lan,
                    Way::Relay => Via::Relay,
                };
                self.service.first_session(conn, via);
                self.service.round_soon();
                Stage::Done(PairingStatus::Added {
                    name: host.name,
                    relay_added: adopted,
                    guest: false,
                })
            }
            Err(HostEnd::Declined) => {
                let here = matches!(
                    &*lock(&self.stage),
                    Stage::Confirming {
                        answer: Some(false),
                        ..
                    }
                );
                Stage::Done(PairingStatus::Failed {
                    problem: if here {
                        HostProblem::Declined
                    } else {
                        HostProblem::DeclinedThere
                    },
                })
            }
            Err(HostEnd::Problem(problem)) => Stage::Done(PairingStatus::Failed { problem }),
            Err(HostEnd::Away) if *lock(&self.wrong) >= MAX_WRONG => {
                Stage::Done(PairingStatus::Failed {
                    problem: HostProblem::TooManyWrong,
                })
            }
            Err(HostEnd::Away) if matches!(self.means, Means::Call(_)) => failed(HostProblem::Left),
            // The window waits for it to come back.
            Err(HostEnd::Away) => Stage::Waiting { left: true },
        };
        *lock(&self.stage) = next;
    }

    /// Returns the host of the relay both devices use from now on, when that
    /// is new.
    fn confirm(
        &self,
        host: &Host,
        conn: &mut dyn Conn,
        through: Option<&RelayLink>,
    ) -> Result<Option<String>, HostEnd> {
        // The relay they met on becomes theirs when the user chose nothing.
        let adopted = through
            .filter(|_| self.relay == RelayChoice::Unset)
            .cloned();
        let relay = adopted
            .clone()
            .map_or_else(|| self.relay.clone(), RelayChoice::On);
        // Saving the approval waits for a sync in progress, so it runs aside
        // while the new device is still answered.
        let mut admitting: Option<JoinHandle<Result<Admission, PairError>>> = None;
        let mut created = None;
        host.confirm(conn, &self.info, &mut |theirs| {
            if self.cancelled.load(Ordering::SeqCst) {
                return Answer::Say(Say::No);
            }
            let (mine, terms) = match &*lock(&self.stage) {
                Stage::Confirming { answer, guest, .. } => (*answer, *guest),
                _ => (Some(false), None),
            };
            match (mine, theirs) {
                (Some(false), _) => Answer::Say(Say::No),
                (Some(true), Say::Yes) => {
                    let running = admitting.get_or_insert_with(|| {
                        let service = Arc::clone(&self.service);
                        let (key, name) = (host.key, host.name.clone());
                        // Never a member on the way of a guest: `terms` is
                        // there exactly when it asked to be one.
                        thread::spawn(move || match terms {
                            Some(terms) => service.let_in(key, &name, terms).map(Admission::Guest),
                            None => service.admit(key, &name).map(Admission::Device),
                        })
                    });
                    if running.is_finished() {
                        created = admitting.take().map(JoinHandle::join);
                        Answer::Admit
                    } else {
                        Answer::Say(Say::Yes)
                    }
                }
                (Some(true), _) => Answer::Say(Say::Yes),
                (None, _) => Answer::Say(Say::Undecided),
            }
        })
        .map_err(HostEnd::from)?;
        let admission = match created {
            Some(Ok(Ok(admission))) => admission,
            Some(Ok(Err(PairError::NotAMember))) => {
                return Err(HostEnd::Problem(HostProblem::NotAMember));
            }
            _ => return Err(HostEnd::Problem(HostProblem::NotSaved)),
        };
        match admission {
            Admission::Device(create) => {
                let gift = Gift {
                    server_key: self.server_key,
                    relay: Some(relay.text()),
                    port: self.service.listening().port(),
                };
                host.admit(conn, &create, &gift)
            }
            Admission::Guest(pass) => host.grant(conn, &pass),
        }
        .map_err(HostEnd::from)?;
        if let (Some(link), Some(adopt)) = (&adopted, &self.adopt) {
            adopt(link);
        }
        Ok(adopted.map(|link| link.host().to_owned()))
    }
}

impl Waits for Shared {
    fn door(&self) -> &Door {
        match &self.means {
            Means::Door(door) => door,
            Means::Call(_) => unreachable!("only a window waits"),
        }
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// Whether the window needs its threads no more. One that expired or was
    /// closed by wrong codes still says so to who asks, for a while.
    fn finished(&self) -> bool {
        if self.cancelled() || Instant::now() >= self.deadline + AFTERWARDS {
            return true;
        }
        match &*lock(&self.stage) {
            Stage::Done(PairingStatus::Syncing { .. })
            | Stage::Done(PairingStatus::Failed {
                problem: HostProblem::Expired | HostProblem::TooManyWrong,
            }) => false,
            Stage::Done(_) => true,
            _ => false,
        }
    }

    fn serve(&self, mut link: Link, way: Way, through: Option<&RelayLink>) {
        self.answers(link.conn(), way, through);
        link.finish();
    }
}

/// The first 16 hex digits of a device key, as the device map shows it.
fn fingerprint(key: &MemberKey) -> String {
    key.hex()[..16].to_owned()
}

// --- the new device's side ----------------------------------------------

/// Which step did not work, for a screen that says what to do.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "problem", rename_all = "snake_case")]
pub enum JoinProblem {
    /// The other device was not found in [`SEARCH`].
    NotFound {
        /// Something answered or refused on the local network, or nothing
        /// did (`silent`), or this device was not allowed to look
        /// (`blocked`).
        network: &'static str,
        /// A VPN is on here, which may keep this device off its network.
        vpn: bool,
        /// How the relay stood, when one was tried; `connected` means the
        /// other device was not there.
        relay: Option<RelayStanding>,
    },
    Expired,
    WrongCode,
    TooManyWrong,
    /// Declined on the other device.
    Declined,
    /// Closed on this device.
    Cancelled,
    /// It stopped answering while the users confirmed.
    Left,
}

/// What the new device's screen shows until it is a member.
#[derive(Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum JoinStatus {
    /// The code is on this device's screen; as [`PairingStatus::Waiting`].
    Waiting {
        code: String,
        #[serde(skip)]
        invite: String,
        expires_at: u64,
        wrong: u8,
        relays: Vec<RelayStanding>,
    },
    Searching {
        /// Seconds until it gives up.
        seconds: u64,
    },
    Confirm {
        device: String,
        notebook: String,
        /// This device's fingerprint, as the other screen shows it.
        fingerprint: String,
        /// The other device's, when it told it already.
        from: Option<String>,
        way: Way,
        confirmed: bool,
    },
    Admitted,
    Failed(JoinProblem),
}

/// Without the code.
impl std::fmt::Debug for JoinStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Waiting { .. } => "Waiting",
            Self::Searching { .. } => "Searching",
            Self::Confirm { .. } => "Confirm",
            Self::Admitted => "Admitted",
            Self::Failed(problem) => return write!(f, "Failed({problem:?})"),
        })
    }
}

/// How a new device looks for the other one.
pub struct JoinOptions {
    pub invite: Invite,
    /// This device's name.
    pub name: String,
    /// Where to call on the local network; `None` for nowhere.
    pub call: Option<SocketAddr>,
    /// Tried when the invite names no relay (a typed code) and the code
    /// says that the other device is on it.
    pub common_relay: Option<RelayLink>,
    /// Where [`Tries`] are counted; the same file for every attempt.
    pub tries: PathBuf,
    pub meeting: Option<OpenMeeting>,
    pub search: Duration,
}

/// How a new device shows a code; as in [`HostOptions`] where the names are
/// the same.
pub struct ShowOptions {
    pub listen_host: String,
    pub announce: Option<SocketAddr>,
    pub lifetime: Duration,
    /// This device's name.
    pub name: String,
    pub common_relay: Option<RelayLink>,
    pub tries: PathBuf,
    pub meeting: Option<OpenMeeting>,
    /// The service of the vault that is open here, if there is one.
    pub service: Option<Arc<MeshService>>,
}

/// A device that both users let in. The connection stays open for the first
/// sync ([`Admitted::settle`]).
pub struct Admitted {
    device: Device,
    pub server_key: Option<[u8; 32]>,
    /// What the group's user chose, to keep for this device.
    pub relay: RelayChoice,
    /// Where the other device accepts sessions, when it is on this network.
    pub peer: Option<SocketAddr>,
    pub notebook: String,
    /// The other device's name, and its key when it told it before.
    host: (String, Option<MemberKey>),
    way: Way,
    link: Link,
}

/// What came of an [`Admitted`].
pub struct Settled {
    pub state: MeshState,
    /// Whether the notes are here; else the next round brings them.
    pub synced: bool,
    /// The device that let this one in, when only the session told its key:
    /// the user was not asked whose it is.
    pub unasked: Option<Unasked>,
}

/// A device whose owner the user still has to name.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Unasked {
    pub name: String,
    pub fingerprint: String,
}

impl Admitted {
    /// Gives the device its home in `state_dir` and brings the notes to
    /// `vault` over the same connection. The device is a member whatever
    /// happens to that first sync.
    pub fn settle(self, state_dir: &Path, vault: &Vault) -> Result<Settled, StateError> {
        let Self {
            device,
            host: (name, told),
            way,
            mut link,
            ..
        } = self;
        let mut state = MeshState::create_paired(state_dir, device)?;
        let outcome = state.sync_over(link.conn(), true);
        // What arrived before a cut is kept and shown.
        let written = state.reconcile(vault);
        let via = match way {
            Way::Network => Via::Lan,
            Way::Relay => Via::Relay,
        };
        let synced = outcome.is_ok() && written.is_ok();
        let unasked = match (&outcome, told) {
            (Ok(outcome), None) => Some(Unasked {
                name,
                fingerprint: fingerprint(&outcome.peer),
            }),
            _ => None,
        };
        if let Ok(outcome) = outcome {
            let _ = state.record_contact(outcome.peer, via, &outcome);
        }
        link.hang_up();
        Ok(Settled {
            state,
            synced,
            unasked,
        })
    }
}

/// What the new device needs to prove that it has the code.
struct Proofs {
    code: Code,
    name: String,
    key: DeviceKey,
    tries: Tries,
    /// Proofs whose answer is still awaited.
    proving: AtomicUsize,
}

impl Proofs {
    fn new(code: Code, name: String, tries: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            tries: Tries::of(tries, &code),
            code,
            name,
            key: DeviceKey::generate(),
            proving: AtomicUsize::new(0),
        })
    }

    fn greet(&self, conn: &mut dyn Conn) -> Greeted<handshake::Joiner> {
        // Counted before it is sent: of many strangers that answer at once,
        // only as many get a proof as are left.
        let mut proving = false;
        let mut may_prove = || {
            self.proving.fetch_add(1, Ordering::SeqCst);
            proving = self.tries.take();
            if !proving {
                self.proving.fetch_sub(1, Ordering::SeqCst);
            }
            proving
        };
        let greeted =
            handshake::Joiner::greet(conn, &self.code, &self.key, &self.name, &mut may_prove);
        if matches!(greeted, Ok(_) | Err(GreetError::Busy)) {
            // It showed that it has the code, so its proof was no guess.
            self.tries.give_back();
        }
        if proving {
            self.proving.fetch_sub(1, Ordering::SeqCst);
        }
        match greeted {
            Ok(joiner) => Greeted::Right(joiner),
            Err(GreetError::Refused(notice)) => Greeted::Over(notice),
            Err(GreetError::Busy) => Greeted::Again,
            Err(GreetError::Nobody) if self.all_failed() => Greeted::Over(Notice::TooManyWrong),
            Err(GreetError::Nobody) => Greeted::Again,
        }
    }

    /// No proof is left, and none under way can still turn out right.
    fn all_failed(&self) -> bool {
        self.proving.load(Ordering::SeqCst) == 0 && self.tries.spent()
    }
}

/// A new device that shows the code.
struct Showing {
    proofs: Arc<Proofs>,
    door: Door,
    invite: String,
    expires_at: u64,
    deadline: Instant,
    /// Callers with another code.
    wrong: AtomicU8,
    cancelled: AtomicBool,
    decided: AtomicBool,
    found: Mutex<Option<Found<handshake::Joiner>>>,
}

impl Showing {
    fn run(&self) -> Result<Found<handshake::Joiner>, JoinProblem> {
        loop {
            if self.cancelled() {
                return Err(JoinProblem::Cancelled);
            }
            if let Some(found) = lock(&self.found).take() {
                return Ok(found);
            }
            let problem = if Instant::now() >= self.deadline {
                Some(JoinProblem::Expired)
            } else {
                self.proofs
                    .all_failed()
                    .then_some(JoinProblem::TooManyWrong)
            };
            if let Some(problem) = problem
                && !self.decided.swap(true, Ordering::SeqCst)
            {
                return Err(problem);
            }
            thread::sleep(Duration::from_millis(50));
        }
    }
}

impl Waits for Showing {
    fn door(&self) -> &Door {
        &self.door
    }

    fn cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn finished(&self) -> bool {
        self.cancelled() || self.decided.load(Ordering::SeqCst)
    }

    fn serve(&self, mut link: Link, way: Way, _: Option<&RelayLink>) {
        if self.finished() || handshake::announced(link.conn()).is_err() {
            return;
        }
        match self.proofs.greet(link.conn()) {
            Greeted::Right(hello) => {
                // Held until the path is safe from the door's end.
                let mut found = lock(&self.found);
                if !self.decided.swap(true, Ordering::SeqCst) {
                    if way == Way::Relay {
                        self.door.hand_over();
                    }
                    *found = Some(Found { link, hello, way });
                }
            }
            // Of that caller only; others may still come.
            Greeted::Over(Notice::WrongCode) => {
                self.wrong.fetch_add(1, Ordering::SeqCst);
            }
            Greeted::Over(_) | Greeted::Again => {}
        }
    }
}

/// The new device's side: finds the other device and carries the user's
/// answer to it.
pub struct Joiner {
    shared: Arc<Search>,
}

type AtRelay = Option<(OpenMeeting, RelayLink)>;

enum Finding {
    Look {
        look: Arc<Look<handshake::Joiner>>,
        call: Option<SocketAddr>,
        relay: Mutex<AtRelay>,
    },
    Show(Arc<Showing>),
}

struct Search {
    proofs: Arc<Proofs>,
    finding: Finding,
    status: Mutex<JoinStatus>,
    answer: Mutex<Option<bool>>,
    cancelled: AtomicBool,
}

impl Joiner {
    /// Looks for the device that shows the code.
    pub fn new(options: JoinOptions) -> Self {
        let JoinOptions { invite, search, .. } = options;
        let proofs = Proofs::new(invite.code.clone(), options.name, options.tries);
        let link = invite.relay.clone().or(options
            .common_relay
            .filter(|_| invite.code.on_known_relay()));
        let greet = Arc::clone(&proofs);
        Self::with(
            proofs,
            Finding::Look {
                look: Look::new(
                    invite,
                    search,
                    Arc::new(move |conn: &mut dyn Conn| greet.greet(conn)),
                ),
                call: options.call,
                relay: Mutex::new(options.meeting.zip(link)),
            },
            JoinStatus::Searching {
                seconds: search.as_secs(),
            },
        )
    }

    /// Shows a code for the other device to scan or type.
    pub fn show(options: ShowOptions) -> io::Result<Self> {
        let link = options.common_relay.filter(|_| options.meeting.is_some());
        let code = Code::of_new_device(link.is_none());
        let expires_at = contacts::now().saturating_add(options.lifetime.as_secs());
        let (door, listening, addresses) = Door::bind(
            &code,
            DoorOptions {
                listen_host: options.listen_host,
                listen_port: 0,
                announce: options.announce,
                relay: link.clone(),
                service: options.service,
            },
        )?;
        let invite = Invite {
            code: code.clone(),
            addresses,
            relay: link,
            expires_at: Some(expires_at),
        };
        let proofs = Proofs::new(code, options.name, options.tries);
        let showing = Arc::new(Showing {
            proofs: Arc::clone(&proofs),
            door,
            invite: invite.text(),
            expires_at,
            deadline: Instant::now() + options.lifetime,
            wrong: AtomicU8::new(0),
            cancelled: AtomicBool::new(false),
            decided: AtomicBool::new(false),
            found: Mutex::new(None),
        });
        meet::wait(&showing, listening, options.meeting.as_ref());
        // What is on the screen meanwhile is told by `status`.
        let status = JoinStatus::Searching { seconds: 0 };
        Ok(Self::with(proofs, Finding::Show(showing), status))
    }

    fn with(proofs: Arc<Proofs>, finding: Finding, status: JoinStatus) -> Self {
        Self {
            shared: Arc::new(Search {
                proofs,
                finding,
                status: Mutex::new(status),
                answer: Mutex::new(None),
                cancelled: AtomicBool::new(false),
            }),
        }
    }

    pub fn status(&self) -> JoinStatus {
        let status = lock(&self.shared.status).clone();
        match (status, &self.shared.finding) {
            (JoinStatus::Searching { .. }, Finding::Look { look, .. }) => JoinStatus::Searching {
                seconds: look.seconds(),
            },
            (JoinStatus::Searching { .. }, Finding::Show(showing)) => JoinStatus::Waiting {
                code: showing.proofs.code.shown(),
                invite: showing.invite.clone(),
                expires_at: showing.expires_at,
                wrong: showing.wrong.load(Ordering::SeqCst),
                relays: showing.door.relays(),
            },
            (other, _) => other,
        }
    }

    /// The user confirms (`true`) or declines the device on the screen.
    pub fn answer(&self, join: bool) {
        if matches!(*lock(&self.shared.status), JoinStatus::Confirm { .. }) {
            *lock(&self.shared.answer) = Some(join);
            if let JoinStatus::Confirm { confirmed, .. } = &mut *lock(&self.shared.status) {
                *confirmed = join;
            }
        }
    }

    pub fn cancel(&self) {
        self.shared.cancelled.store(true, Ordering::SeqCst);
        match &self.shared.finding {
            Finding::Look { look, .. } => look.cancel(),
            Finding::Show(showing) => {
                showing.cancelled.store(true, Ordering::SeqCst);
                showing.door.close();
            }
        }
    }

    /// Runs the search and the confirmation; returns once this device was
    /// admitted or a step failed.
    pub fn run(&self) -> Result<Admitted, JoinProblem> {
        let result = self
            .shared
            .find()
            .and_then(|found| self.shared.confirm(found));
        *lock(&self.shared.status) = match &result {
            Ok(_) => JoinStatus::Admitted,
            Err(problem) => JoinStatus::Failed(problem.clone()),
        };
        result
    }
}

/// Nobody is let in by a code that is no longer on the screen.
impl Drop for Joiner {
    fn drop(&mut self) {
        if let Finding::Show(showing) = &self.shared.finding {
            showing.cancelled.store(true, Ordering::SeqCst);
        }
    }
}

impl Search {
    fn find(&self) -> Result<Found<handshake::Joiner>, JoinProblem> {
        match &self.finding {
            Finding::Show(showing) => showing.run(),
            Finding::Look { look, call, relay } => {
                if self.proofs.tries.spent() {
                    return Err(JoinProblem::TooManyWrong);
                }
                look.run(*call, lock(relay).take())
                    .map_err(|lost| match lost {
                        Lost::Cancelled => JoinProblem::Cancelled,
                        Lost::Over(Notice::Expired) => JoinProblem::Expired,
                        Lost::Over(Notice::TooManyWrong) => JoinProblem::TooManyWrong,
                        Lost::Over(Notice::WrongCode) => JoinProblem::WrongCode,
                        Lost::Nowhere {
                            network,
                            vpn,
                            relay,
                        } => JoinProblem::NotFound {
                            network,
                            vpn,
                            relay,
                        },
                    })
            }
        }
    }

    fn confirm(&self, mut found: Found<handshake::Joiner>) -> Result<Admitted, JoinProblem> {
        *lock(&self.status) = JoinStatus::Confirm {
            device: found.hello.info.device.clone(),
            notebook: found.hello.info.notebook.clone(),
            fingerprint: fingerprint(&self.proofs.key.member_key()),
            from: found.hello.info.key.as_ref().map(fingerprint),
            way: found.way,
            confirmed: false,
        };
        let key = DeviceKey::from_secret(self.proofs.key.secret());
        let result = found.hello.confirm(found.link.conn(), key, &mut |_| {
            if self.cancelled.load(Ordering::SeqCst) {
                return Say::No;
            }
            match *lock(&self.answer) {
                Some(true) => Say::Yes,
                Some(false) => Say::No,
                None => Say::Undecided,
            }
        });
        let (device, gift) = result.map_err(|error| match error {
            PairError::Declined if *lock(&self.answer) == Some(false) => JoinProblem::Cancelled,
            PairError::Declined if self.cancelled.load(Ordering::SeqCst) => JoinProblem::Cancelled,
            PairError::Declined => JoinProblem::Declined,
            _ => JoinProblem::Left,
        })?;
        found.link.conn().patience(IDLE_TIMEOUT);
        Ok(Admitted {
            device,
            server_key: gift.server_key,
            relay: gift
                .relay
                .as_deref()
                .and_then(RelayChoice::parse)
                .unwrap_or_default(),
            peer: found
                .link
                .peer()
                .filter(|_| gift.port != 0)
                .map(|ip| SocketAddr::new(ip, gift.port)),
            notebook: found.hello.info.notebook,
            host: (found.hello.info.device, found.hello.info.key),
            way: found.way,
            link: found.link,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::net::UdpSocket;

    use super::*;
    use crate::{discovery, service::LanSettings};

    /// Where no broadcasts pass, a device tells each neighbour by itself. A
    /// pairing window that is open here must not take what is meant for the
    /// service.
    #[test]
    fn an_open_window_leaves_announcements_to_the_service() {
        let dirs = [(); 2].map(|()| tempfile::tempdir().unwrap());
        let root = pkm_mesh::RecoveryKit::generate().root_key("pass");
        let state = MeshState::create_first(dirs[0].path(), &root, "Desk").unwrap();
        let vault = state.device.roster.create_op().id().hex();
        let port = UdpSocket::bind(("127.0.0.1", 0))
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let heard = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&heard);
        let service = MeshService::start(
            state,
            pkm_vault_fs::Vault::open(dirs[1].path()).unwrap(),
            LanSettings {
                listen: "127.0.0.1:0".into(),
                peers: Vec::new(),
                discover: Some(port),
                announce: Some(([127, 0, 0, 1], port).into()),
                interval: 30,
            },
            Box::new(move |line| {
                if line.starts_with("discovered") {
                    count.fetch_add(1, Ordering::SeqCst);
                }
            }),
        )
        .unwrap();
        let window = PairingHost::open(
            Arc::clone(&service),
            HostOptions {
                listen_host: "127.0.0.1".into(),
                listen_port: 0,
                announce: Some(([127, 255, 255, 255], port).into()),
                lifetime: Duration::from_secs(60),
                notebook: "Garden".into(),
                server_key: None,
                relay: RelayChoice::Unset,
                common_relay: None,
                meeting: None,
                adopt: None,
            },
        )
        .unwrap();
        // The system picks the listener by the sender, so there are many.
        let tag = discovery::tag(&vault, discovery::hour_now());
        for device in 1..=32 {
            let phone = UdpSocket::bind(("127.0.0.1", 0)).unwrap();
            let packet = discovery::encode(u64::from(device), &tag, device);
            phone.send_to(&packet, ("127.0.0.1", port)).unwrap();
        }
        let until = Instant::now() + Duration::from_secs(5);
        while heard.load(Ordering::SeqCst) < 32 && Instant::now() < until {
            thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(heard.load(Ordering::SeqCst), 32);
        window.cancel();
        service.stop();
    }
}
