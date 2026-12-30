//! A browser as the member that lets a new device in: it shows a code, or
//! looks for the device that does. The counterpart of `PairingHost` in
//! `pkm-mesh-native`, with the same rules, on the relay alone.

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::Duration,
};

use n0_future::time::Instant;
use pkm_mesh::{
    MemberKey,
    guest::{Pass, Terms},
    handshake::{self, Answer, Gift, Host, Info, Notice, PairError, Say},
    invite::{Invite, InviteError},
    membership::Op,
    relay::RelayLink,
};
use pkm_pairing::{AsyncConn, Code, MAX_WRONG, qr::Qr};
use wasm_bindgen_futures::spawn_local;

use crate::{
    join::{LIFETIME, SEARCH, Shown},
    meet::{Place, RelayView},
    mesh::{Inner, now},
    net::{IDLE_TIMEOUT, WebConn},
};

/// How long after its end a window still tells callers that it is over.
const AFTERWARDS: Duration = Duration::from_secs(10 * 60);

/// Where the pairing stands, in the words `pairing.tsx` reads.
#[derive(Clone, serde::Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum View {
    /// The code would lead nowhere yet.
    Preparing {
        relays: [RelayView; 1],
    },
    Waiting {
        #[serde(flatten)]
        shown: Shown,
        /// A device proved the code and then went away.
        left: bool,
    },
    Searching {
        seconds: u64,
    },
    NotFound {
        /// A browser cannot look around on the local network.
        network: &'static str,
        vpn: bool,
        relay: Option<RelayView>,
        /// `own`: the new device waits on the relay every app knows, and this
        /// one uses its own.
        kept_off: Option<&'static str>,
    },
    Approve {
        name: String,
        fingerprint: String,
        way: &'static str,
        relay_added: Option<String>,
        confirmed: bool,
        /// It asks for a private session: some hours, and no device.
        guest: bool,
    },
    Syncing {
        name: String,
    },
    Added {
        name: String,
        relay_added: Option<String>,
        guest: bool,
    },
    Ended,
    Failed {
        problem: Problem,
    },
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Problem {
    Expired,
    TooManyWrong,
    WrongCode,
    Declined,
    DeclinedThere,
    NotAMember,
    NotSaved,
    Left,
}

enum Stage {
    /// Before anyone proved the code.
    Open {
        left: bool,
    },
    Confirming {
        name: String,
        fingerprint: String,
        answer: Option<bool>,
        /// For a guest: what the user chose.
        guest: Option<Terms>,
    },
    Done(View),
}

/// One pairing, of a member that runs in this tab.
pub struct Window {
    inner: Rc<Inner>,
    invite: Invite,
    place: Rc<Place>,
    /// This device scanned or typed the code; otherwise it shows it.
    calls: bool,
    notebook: String,
    deadline: Instant,
    stage: RefCell<Stage>,
    wrong: Cell<u8>,
    cancelled: Cell<bool>,
}

impl Window {
    /// Shows a code.
    pub fn open(inner: Rc<Inner>, link: RelayLink, notebook: String) -> Rc<Self> {
        let code = if link.is_public() {
            Code::random()
        } else {
            Code::random_apart()
        };
        let invite = Invite {
            code,
            addresses: Vec::new(),
            relay: Some(link.clone()),
            expires_at: Some(now() + LIFETIME.as_secs()),
        };
        Self::begin(inner, invite, link, notebook, false)
    }

    /// Looks for the new device whose code was scanned or typed. Fails with
    /// `code_mistyped`, `code_invalid`, or `code_of_member`: the other device
    /// is in a group already and shows a code for new ones.
    pub fn call(
        inner: Rc<Inner>,
        link: RelayLink,
        notebook: String,
        code: &str,
    ) -> Result<Rc<Self>, &'static str> {
        let invite = Invite::parse(code).map_err(|error| match error {
            InviteError::Mistyped => "code_mistyped",
            InviteError::NotACode => "code_invalid",
        })?;
        if !invite.code.shown_by_new_device() {
            return Err("code_of_member");
        }
        Ok(Self::begin(inner, invite, link, notebook, true))
    }

    fn begin(
        inner: Rc<Inner>,
        invite: Invite,
        link: RelayLink,
        notebook: String,
        calls: bool,
    ) -> Rc<Self> {
        // A new device waits on the relay every app knows. Who has their own
        // does not go there for it.
        let kept_off = calls && !(link.is_public() && invite.code.on_known_relay());
        let window = Rc::new(Self {
            place: Rc::new(Place::of(&invite.code, link)),
            inner,
            invite,
            calls,
            notebook,
            deadline: Instant::now() + if calls { SEARCH } else { LIFETIME },
            stage: RefCell::new(if kept_off {
                Stage::Done(View::NotFound {
                    network: "none",
                    vpn: false,
                    relay: None,
                    kept_off: Some("own"),
                })
            } else {
                Stage::Open { left: false }
            }),
            wrong: Cell::new(0),
            cancelled: Cell::new(false),
        });
        if !kept_off {
            spawn_local(Rc::clone(&window).run());
        }
        window
    }

    /// The name of the notebook on the other screen, for a window that takes
    /// this one's place.
    pub fn notebook(&self) -> String {
        self.notebook.clone()
    }

    /// Whether this code is on a screen and nobody has used it yet.
    pub fn shows_code(&self) -> bool {
        self.check_time();
        !self.calls && matches!(*self.stage.borrow(), Stage::Open { .. })
    }

    /// As JSON.
    pub fn status(&self) -> String {
        self.check_time();
        let relays = [self.place.standing()];
        let view = match &*self.stage.borrow() {
            Stage::Open { .. } if self.calls => View::Searching {
                seconds: self
                    .deadline
                    .saturating_duration_since(Instant::now())
                    .as_secs(),
            },
            Stage::Open { .. } if !self.place.ready() => View::Preparing { relays },
            Stage::Open { left } => View::Waiting {
                shown: Shown {
                    code: self.invite.code.shown(),
                    qr: Qr::of(&self.invite.text()),
                    expires_at: self.invite.expires_at.unwrap_or_default(),
                    wrong: self.wrong.get(),
                    relays,
                },
                left: *left,
            },
            Stage::Confirming {
                name,
                fingerprint,
                answer,
                guest,
            } => View::Approve {
                guest: guest.is_some(),
                name: name.clone(),
                fingerprint: fingerprint.clone(),
                way: "relay",
                relay_added: None,
                confirmed: *answer == Some(true),
            },
            Stage::Done(view) => view.clone(),
        };
        serde_json::to_string(&view).unwrap_or_default()
    }

    /// The user confirms or declines the device on the screen. `terms` are
    /// for a guest.
    pub fn answer(&self, approve: bool, terms: Terms) {
        if let Stage::Confirming { answer, guest, .. } = &mut *self.stage.borrow_mut() {
            *answer = Some(approve);
            if let Some(chosen) = guest {
                *chosen = terms;
            }
        }
    }

    pub async fn cancel(&self) {
        self.cancelled.set(true);
        self.place.close().await;
    }

    fn end(&self, view: View) {
        *self.stage.borrow_mut() = Stage::Done(view);
    }

    fn fail(&self, problem: Problem) {
        self.end(View::Failed { problem });
    }

    fn is_open(&self) -> bool {
        matches!(*self.stage.borrow(), Stage::Open { .. })
    }

    /// Ends what nobody proved in time.
    fn check_time(&self) {
        if Instant::now() < self.deadline || !self.is_open() {
            return;
        }
        if !self.calls || self.invite.expires_at.is_some_and(|at| now() > at) {
            self.fail(Problem::Expired);
        } else {
            self.end(View::NotFound {
                network: "none",
                vpn: false,
                relay: Some(self.place.standing()),
                kept_off: None,
            });
        }
    }

    /// What a caller is told instead of a pairing, once the window is over.
    fn over(&self) -> Option<Notice> {
        self.check_time();
        match &*self.stage.borrow() {
            Stage::Done(View::Failed {
                problem: Problem::TooManyWrong,
            }) => Some(Notice::TooManyWrong),
            Stage::Done(_) => Some(Notice::Expired),
            _ => None,
        }
    }

    /// Whether nobody has to be answered any more.
    fn finished(&self) -> bool {
        self.check_time();
        if self.cancelled.get() || Instant::now() >= self.deadline + AFTERWARDS {
            return true;
        }
        match &*self.stage.borrow() {
            Stage::Open { .. } | Stage::Confirming { .. } => false,
            Stage::Done(View::Syncing { .. }) => false,
            Stage::Done(View::Failed {
                problem: Problem::Expired | Problem::TooManyWrong,
            }) => self.calls,
            Stage::Done(_) => true,
        }
    }

    async fn run(self: Rc<Self>) {
        let window = Rc::clone(&self);
        let over = || self.finished();
        if !self.calls {
            let serve = async move |conn| Rc::clone(&window).answers(conn).await;
            return self.place.wait(&over, serve).await;
        }
        if self.tries(0).await {
            let meet = async move |conn| Rc::clone(&window).calls(conn).await;
            self.place.look(&over, meet).await;
        } else {
            self.fail(Problem::TooManyWrong);
        }
    }

    async fn tries(&self, change: i32) -> bool {
        self.inner
            .count_try(&self.invite.code.lan_tag(), change)
            .await
    }

    /// One connection to the code on this screen.
    async fn answers(self: Rc<Self>, mut conn: WebConn) {
        if let Some(notice) = self.over() {
            let _ = handshake::refuse_async(&mut conn, notice).await;
            return conn.finish().await;
        }
        let greeted = Host::greet_async(&mut conn, &self.invite.code, &mut async |right| {
            // Nothing else runs between these: of many guesses at once, only
            // as many as are left are looked at.
            if self.wrong.get() >= MAX_WRONG {
                return None;
            }
            let right = right();
            if !right {
                self.wrong.set(self.wrong.get() + 1);
                // A device that is being confirmed had the right code and is
                // not disturbed.
                if self.wrong.get() == MAX_WRONG && self.is_open() {
                    self.fail(Problem::TooManyWrong);
                }
            }
            Some(right)
        })
        .await;
        match greeted {
            Ok(host) => self.meets(host, conn).await,
            // Lets it read why.
            Err(_) => conn.finish().await,
        }
    }

    /// One connection to what may be the new device. Each check of a proof
    /// lets a stranger test one guess, so they are counted.
    async fn calls(self: Rc<Self>, mut conn: WebConn) {
        if !self.is_open() || handshake::announce_async(&mut conn).await.is_err() {
            return;
        }
        let spent = Cell::new(false);
        let greeted = Host::greet_async(&mut conn, &self.invite.code, &mut async |right| {
            spent.set(!self.tries(1).await);
            if spent.get() {
                return None;
            }
            let right = right();
            if right {
                self.tries(-1).await;
            }
            Some(right)
        })
        .await;
        match greeted {
            Ok(host) => return self.meets(host, conn).await,
            Err(_) if !self.is_open() => {}
            Err(_) if spent.get() => self.fail(Problem::TooManyWrong),
            Err(PairError::WrongCode) => self.fail(Problem::WrongCode),
            Err(_) => {}
        }
        conn.finish().await;
    }

    /// The new device proved the code: both users decide, then the notes go
    /// over.
    async fn meets(&self, host: Host, mut conn: WebConn) {
        if !self.is_open() {
            let _ = host.busy_async(&mut conn).await;
            return conn.finish().await;
        }
        *self.stage.borrow_mut() = Stage::Confirming {
            name: host.name.clone(),
            fingerprint: host.key.hex()[..16].to_owned(),
            answer: None,
            guest: host.guest.then(Terms::default),
        };
        match self.confirm(&host, &mut conn).await {
            Ok(()) if host.guest => {
                conn.finish().await;
                self.end(View::Added {
                    name: host.name,
                    relay_added: None,
                    guest: true,
                });
            }
            Ok(()) => {
                self.end(View::Syncing {
                    name: host.name.clone(),
                });
                conn.patience(IDLE_TIMEOUT);
                Rc::clone(&self.inner).first_session(conn).await;
                self.end(View::Added {
                    name: host.name,
                    relay_added: None,
                    guest: false,
                });
            }
            Err(end) => {
                conn.finish().await;
                match end {
                    End::Problem(problem) => self.fail(problem),
                    End::Away if self.wrong.get() >= MAX_WRONG => self.fail(Problem::TooManyWrong),
                    End::Away if self.calls => self.fail(Problem::Left),
                    // The window waits for it to come back.
                    End::Away => *self.stage.borrow_mut() = Stage::Open { left: true },
                }
            }
        }
    }

    async fn confirm(&self, host: &Host, conn: &mut WebConn) -> Result<(), End> {
        let info = self.inner.info(self.notebook.clone());
        // Saving the approval waits for a sync in progress, so it runs aside
        // while the new device is still answered.
        let admitting: RefCell<Option<Admitting>> = RefCell::new(None);
        let stands = || match &*self.stage.borrow() {
            Stage::Confirming { answer, guest, .. } => (*answer, *guest),
            _ => (Some(false), None),
        };
        let answer = || stands().0;
        host.confirm_async(conn, &info, &mut |theirs| {
            if self.cancelled.get() {
                return Answer::Say(Say::No);
            }
            let (answer, terms) = stands();
            match (answer, theirs) {
                (Some(false), _) => Answer::Say(Say::No),
                (Some(true), Say::Yes) => {
                    let mut admitting = admitting.borrow_mut();
                    let running = admitting.get_or_insert_with(|| {
                        Admitting::begin(&self.inner, host.key, host.name.clone(), terms)
                    });
                    if running.0.borrow().is_some() {
                        Answer::Admit
                    } else {
                        Answer::Say(Say::Yes)
                    }
                }
                (Some(true), _) => Answer::Say(Say::Yes),
                (None, _) => Answer::Say(Say::Undecided),
            }
        })
        .await
        .map_err(|error| match error {
            PairError::Declined if answer() == Some(false) || self.cancelled.get() => {
                End::Problem(Problem::Declined)
            }
            PairError::Declined => End::Problem(Problem::DeclinedThere),
            _ => End::Away,
        })?;
        let created = admitting.take().and_then(|running| running.0.take());
        let admission = match created {
            Some(Ok(admission)) => admission,
            Some(Err(PairError::NotAMember)) => return Err(End::Problem(Problem::NotAMember)),
            _ => return Err(End::Problem(Problem::NotSaved)),
        };
        match admission {
            Admission::Device(create) => {
                let gift = Gift {
                    server_key: None,
                    relay: Some(self.place.link.text()),
                    port: 0,
                };
                host.admit_async(conn, &create, &gift).await
            }
            Admission::Guest(pass) => host.grant_async(conn, &pass).await,
        }
        .map_err(|_| End::Away)
    }
}

/// How a confirmation ended without a new member.
enum End {
    Problem(Problem),
    /// It stopped answering.
    Away,
}

/// An approval that is being saved.
struct Admitting(Rc<RefCell<Option<Result<Admission, PairError>>>>);

/// What a confirmed pairing gives.
enum Admission {
    /// The operation that made the group.
    Device(Op),
    Guest(Pass),
}

impl Admitting {
    fn begin(inner: &Rc<Inner>, key: MemberKey, name: String, terms: Option<Terms>) -> Self {
        let done = Rc::new(RefCell::new(None));
        let (inner, end) = (Rc::clone(inner), Rc::clone(&done));
        spawn_local(async move {
            // Never a member on the way of a guest: `terms` is there exactly
            // when it asked to be one.
            let admitted = match terms {
                Some(terms) => inner.let_in(key, &name, terms).await.map(Admission::Guest),
                None => inner.admit(key, &name).await.map(Admission::Device),
            };
            *end.borrow_mut() = Some(admitted);
        });
        Self(done)
    }
}

impl Inner {
    fn info(&self, notebook: String) -> Info {
        let (device, key) = self.this_device();
        Info {
            device,
            notebook,
            key: Some(key),
        }
    }
}
