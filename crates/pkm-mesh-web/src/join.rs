//! A browser as the new device: it finds the member with the code on a
//! relay, both users confirm, and the notes come over the same connection.
//! The counterpart of `Joiner` in `pkm-mesh-native`'s `pair`, without a
//! local network.

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::Duration,
};

use n0_future::time::{Instant, timeout};
use pkm_mesh::{
    Device, DeviceKey, Signer,
    contacts::{Contacts, Via},
    handshake::{self, Gift, GreetError, Notice, PairError, Say},
    invite::{Invite, InviteError},
    relay::{PUBLIC, RelayChoice, RelayLink},
    session::{NoSave, run_async},
};
use pkm_pairing::{AsyncConn, Code, qr::Qr};
use tokio::sync::Notify;
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::spawn_local;

use crate::{
    host::{JoinStore, message},
    meet::{Place, RelayView},
    mesh::now,
    net::{IDLE_TIMEOUT, WebConn},
};

/// How long a device looks for the one that shows the code.
pub const SEARCH: Duration = Duration::from_secs(30);
/// How long a code works.
pub const LIFETIME: Duration = Duration::from_secs(10 * 60);

/// Where the attempt stands, in the words `pairing.tsx` reads.
#[derive(Clone, serde::Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Status {
    Searching {
        seconds: u64,
    },
    /// This device shows the code, which would lead nowhere yet.
    Preparing {
        relays: [RelayView; 1],
    },
    Waiting(Shown),
    Confirm {
        device: String,
        notebook: String,
        fingerprint: String,
        /// The other device's, when it told it already.
        from: Option<String>,
        way: &'static str,
        confirmed: bool,
    },
    Copying,
    /// The page adds where the notebook is.
    Joined {
        synced: bool,
        relay: String,
        /// The other device, when the user was not asked yet whose it is.
        unasked: Option<Unasked>,
    },
    Failed(Problem),
    NotSaved {
        message: String,
    },
}

/// The code on the screen.
#[derive(Clone, serde::Serialize)]
pub struct Shown {
    pub code: String,
    pub qr: Option<Qr>,
    pub expires_at: u64,
    pub wrong: u8,
    pub relays: [RelayView; 1],
}

#[derive(Clone, serde::Serialize)]
struct Unasked {
    name: String,
    fingerprint: String,
}

#[derive(Clone, serde::Serialize)]
#[serde(tag = "problem", rename_all = "snake_case")]
enum Problem {
    NotFound {
        /// A browser cannot look around on the local network.
        network: &'static str,
        vpn: bool,
        relay: RelayView,
    },
    Expired,
    WrongCode,
    TooManyWrong,
    Declined,
    Cancelled,
    Left,
}

struct Search {
    store: JoinStore,
    invite: Invite,
    place: Rc<Place>,
    /// This device shows the code; otherwise it looks for the one that does.
    shows: bool,
    /// Callers with another code.
    wrong: Cell<u8>,
    name: String,
    key: DeviceKey,
    deadline: Instant,
    status: RefCell<Status>,
    answer: Cell<Option<bool>>,
    cancelled: Cell<bool>,
    /// Set when one attempt won or the search is over.
    decided: Cell<bool>,
    found: RefCell<Option<(WebConn, handshake::Joiner)>>,
    changed: Notify,
    /// Proofs whose answer is still awaited.
    proving: Cell<usize>,
}

/// One attempt to join; made anew for each.
#[wasm_bindgen]
pub struct Join(Rc<Search>);

#[wasm_bindgen]
impl Join {
    /// `code` is what was scanned or typed; `own` the link of the user's own
    /// relay, when they gave one. Rejects with `code_mistyped`,
    /// `code_invalid`, `code_of_new_device` (that one shows a code itself),
    /// `relay_link_invalid`, or `needs_relay`: the code
    /// belongs to a group that does not use the relay every app knows, so its
    /// QR code or that link has to say where to look.
    #[wasm_bindgen(constructor)]
    pub fn new(
        store: JoinStore,
        code: &str,
        name: String,
        own: Option<String>,
    ) -> Result<Join, JsError> {
        let invite = Invite::parse(code).map_err(|error| {
            JsError::new(match error {
                InviteError::Mistyped => "code_mistyped",
                InviteError::NotACode => "code_invalid",
            })
        })?;
        if invite.code.shown_by_new_device() {
            return Err(JsError::new("code_of_new_device"));
        }
        let own = own
            .map(|link| RelayLink::parse(&link).ok_or_else(|| JsError::new("relay_link_invalid")))
            .transpose()?;
        let known = || {
            let known = invite.code.on_known_relay();
            known.then(|| RelayLink::parse(PUBLIC)).flatten()
        };
        let link = invite.relay.clone().or(own).or_else(known);
        let link = link.ok_or_else(|| JsError::new("needs_relay"))?;
        Ok(Self::with(store, invite, link, name, false))
    }

    /// Shows a code for the device that has the notes: that one scans or
    /// types it. New devices wait on the relay every app knows.
    pub fn show(store: JoinStore, name: String) -> Result<Join, JsError> {
        let link = RelayLink::parse(PUBLIC).ok_or_else(|| JsError::new("needs_relay"))?;
        let invite = Invite {
            code: Code::of_new_device(false),
            addresses: Vec::new(),
            relay: Some(link.clone()),
            expires_at: Some(now() + LIFETIME.as_secs()),
        };
        Ok(Self::with(store, invite, link, name, true))
    }

    fn with(store: JoinStore, invite: Invite, link: RelayLink, name: String, shows: bool) -> Self {
        let time = if shows { LIFETIME } else { SEARCH };
        Self(Rc::new(Search {
            store,
            place: Rc::new(Place::of(&invite.code, link)),
            invite,
            shows,
            wrong: Cell::new(0),
            name,
            key: DeviceKey::generate(),
            deadline: Instant::now() + time,
            status: RefCell::new(Status::Searching { seconds: 0 }),
            answer: Cell::new(None),
            cancelled: Cell::new(false),
            decided: Cell::new(false),
            found: RefCell::new(None),
            changed: Notify::new(),
            proving: Cell::new(0),
        }))
    }

    /// Runs the attempt to its end; [`Join::status`] says how it went.
    pub async fn run(&self) {
        let search = Rc::clone(&self.0);
        let end = match search.run().await {
            Ok(end) => end,
            Err(problem) => Status::Failed(problem),
        };
        search.decided.set(true);
        *search.status.borrow_mut() = end;
        search.place.close().await;
    }

    /// As JSON.
    pub fn status(&self) -> String {
        let mut status = self.0.status.borrow().clone();
        if matches!(status, Status::Searching { .. }) {
            status = self.0.meeting();
        }
        serde_json::to_string(&status).unwrap_or_default()
    }

    /// The user confirms or declines the device on the screen.
    pub fn answer(&self, join: bool) {
        if let Status::Confirm { confirmed, .. } = &mut *self.0.status.borrow_mut() {
            self.0.answer.set(Some(join));
            *confirmed = join;
        }
    }

    /// Ends the attempt. A device that was let in already keeps copying.
    pub fn cancel(&self) {
        self.0.cancelled.set(true);
        self.0.changed.notify_waiters();
    }
}

impl Search {
    fn meeting(&self) -> Status {
        let relays = [self.place.standing()];
        if !self.shows {
            let left = self.deadline.saturating_duration_since(Instant::now());
            Status::Searching {
                seconds: left.as_secs(),
            }
        } else if !self.place.ready() {
            Status::Preparing { relays }
        } else {
            Status::Waiting(Shown {
                code: self.invite.code.shown(),
                qr: Qr::of(&self.invite.text()),
                expires_at: self.invite.expires_at.unwrap_or_default(),
                wrong: self.wrong.get(),
                relays,
            })
        }
    }

    fn over(&self) -> bool {
        self.decided.get() || self.cancelled.get() || Instant::now() >= self.deadline
    }

    async fn tries(&self, change: i32) -> bool {
        let code: String = self
            .invite
            .code
            .lan_tag()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        // What cannot be counted is not sent.
        let counted = self.store.count_try(&code, change).await;
        counted.is_ok_and(|left| left.as_bool() == Some(true))
    }

    fn fail(&self, problem: Problem) {
        if !self.decided.replace(true) {
            *self.status.borrow_mut() = Status::Failed(problem);
            self.changed.notify_waiters();
        }
    }

    async fn run(self: &Rc<Self>) -> Result<Status, Problem> {
        if !self.tries(0).await {
            return Err(Problem::TooManyWrong);
        }
        let (search, meets) = (Rc::clone(self), Rc::clone(self));
        spawn_local(async move {
            let over = || search.over();
            let meet = async move |conn| Rc::clone(&meets).meet(conn).await;
            if search.shows {
                search.place.wait(&over, meet).await;
            } else {
                search.place.look(&over, meet).await;
            }
        });
        loop {
            if self.cancelled.get() {
                return Err(Problem::Cancelled);
            }
            let found = self.found.borrow_mut().take();
            if let Some((conn, joiner)) = found {
                return self.confirm(conn, joiner).await;
            }
            if let Status::Failed(problem) = &*self.status.borrow() {
                return Err(problem.clone());
            }
            // An attempt may be in the middle of its proof: one that wins
            // now still counts.
            if Instant::now() >= self.deadline && !self.decided.replace(true) {
                return Err(self.not_found());
            }
            let _ = timeout(Duration::from_millis(100), self.changed.notified()).await;
        }
    }

    fn not_found(&self) -> Problem {
        if self.invite.expires_at.is_some_and(|at| now() > at) {
            return Problem::Expired;
        }
        if self.shows {
            return Problem::Expired;
        }
        Problem::NotFound {
            network: "none",
            vpn: false,
            relay: self.place.standing(),
        }
    }

    async fn meet(self: Rc<Self>, mut conn: WebConn) {
        if self.shows && (self.over() || handshake::announced_async(&mut conn).await.is_err()) {
            return;
        }
        // Counted before it is sent: of many strangers that answer at once,
        // only as many get a proof as are left.
        let mut proving = false;
        let greeted = {
            let proving = &mut proving;
            let mut may_prove = async || {
                self.proving.set(self.proving.get() + 1);
                *proving = self.tries(1).await;
                if !*proving {
                    self.proving.set(self.proving.get() - 1);
                }
                *proving
            };
            handshake::Joiner::greet_async(
                &mut conn,
                &self.invite.code,
                &self.key,
                &self.name,
                false,
                &mut may_prove,
            )
            .await
        };
        if matches!(greeted, Ok(_) | Err(GreetError::Busy)) {
            // It showed that it has the code, so its proof was no guess.
            self.tries(-1).await;
        }
        if proving {
            self.proving.set(self.proving.get() - 1);
        }
        match greeted {
            Ok(joiner) => {
                if !self.decided.replace(true) {
                    self.place.keep();
                    *self.found.borrow_mut() = Some((conn, joiner));
                    self.changed.notify_waiters();
                }
            }
            // Of that caller only; others may still come.
            Err(GreetError::Refused(notice)) if self.shows => {
                if notice == Notice::WrongCode {
                    self.wrong.set(self.wrong.get() + 1);
                }
                self.check_tries().await;
            }
            Err(GreetError::Refused(notice)) => self.fail(match notice {
                Notice::Expired => Problem::Expired,
                Notice::TooManyWrong => Problem::TooManyWrong,
                Notice::WrongCode => Problem::WrongCode,
            }),
            Err(GreetError::Busy) => {}
            Err(GreetError::Nobody) => self.check_tries().await,
        }
    }

    async fn check_tries(&self) {
        // One of the others may still turn out to be the member.
        if self.proving.get() == 0 && !self.tries(0).await {
            self.fail(Problem::TooManyWrong);
        }
    }

    async fn confirm(
        &self,
        mut conn: WebConn,
        joiner: handshake::Joiner,
    ) -> Result<Status, Problem> {
        *self.status.borrow_mut() = Status::Confirm {
            device: joiner.info.device.clone(),
            notebook: joiner.info.notebook.clone(),
            fingerprint: self.key.member_key().hex()[..16].to_owned(),
            from: joiner.info.key.map(|key| key.hex()[..16].to_owned()),
            way: "relay",
            confirmed: false,
        };
        let key = DeviceKey::from_secret(self.key.secret());
        let mut say = |_: Say| match self.answer.get() {
            _ if self.cancelled.get() => Say::No,
            Some(true) => Say::Yes,
            Some(false) => Say::No,
            None => Say::Undecided,
        };
        let admitted = joiner.confirm_async(&mut conn, key, &mut say).await;
        let (device, gift) = admitted.map_err(|error| match error {
            PairError::Declined if self.answer.get() == Some(false) || self.cancelled.get() => {
                Problem::Cancelled
            }
            PairError::Declined => Problem::Declined,
            _ => Problem::Left,
        })?;
        *self.status.borrow_mut() = Status::Copying;
        conn.patience(IDLE_TIMEOUT);
        Ok(self.settle(conn, device, &gift, &joiner.info).await)
    }

    /// Keeps the new device, then brings the notes. The device is a member
    /// whatever happens to that first sync; what is missing comes later.
    async fn settle(
        &self,
        mut conn: WebConn,
        mut device: Device,
        gift: &Gift,
        info: &handshake::Info,
    ) -> Status {
        let chosen = gift.relay.as_deref().and_then(RelayChoice::parse);
        let link = chosen
            .as_ref()
            .and_then(RelayChoice::link)
            .unwrap_or(&self.place.link)
            .clone();
        device.sync();
        let secret = device.key.secret();
        let kept = self
            .store
            .keep(
                secret.as_slice().into(),
                device.bytes().into(),
                &link.text(),
                &info.notebook,
            )
            .await;
        if let Err(error) = kept {
            return Status::NotSaved {
                message: message(&error),
            };
        }
        let first = device.bytes().len();
        // Kept in memory and saved at the end: the peer needs nothing from
        // here that it does not send first.
        let outcome = run_async(&mut device, &mut NoSave, &mut conn, true, &|_| true).await;
        conn.finish().await;
        device.sync();
        let new = &device.bytes()[first..];
        let saved = new.is_empty()
            || self
                .store
                .append_log(first as f64, new.into())
                .await
                .is_ok();
        if let Ok(outcome) = &outcome {
            let mut contacts = Contacts::default();
            let (received, sent) = (outcome.received, outcome.sent);
            contacts.record(outcome.peer, Via::Relay, received, sent, now());
            let _ = self.store.save_first_contact(&contacts.to_text()).await;
        }
        let unasked = match (&outcome, info.key) {
            (Ok(outcome), None) => Some(Unasked {
                name: info.device.clone(),
                fingerprint: outcome.peer.hex()[..16].to_owned(),
            }),
            _ => None,
        };
        Status::Joined {
            unasked,
            synced: outcome.is_ok() && saved,
            relay: link.host().to_owned(),
        }
    }
}
