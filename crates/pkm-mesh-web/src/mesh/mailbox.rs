//! The user's own server as a mailbox ([`pkm_mesh::mailbox`]) for a device in
//! a tab, with the rules of `MeshService` in `pkm-mesh-native`. The page sends
//! the requests and keeps the server's address (`MeshHost`).

use std::{
    cell::{Cell, RefCell},
    collections::{BTreeMap, BTreeSet},
    pin::pin,
    rc::{Rc, Weak},
    time::Duration,
};

use js_sys::Uint8Array;
use n0_future::time::{Instant, sleep, timeout};
use pkm_mesh::{
    Frontier, MemberKey,
    mailbox::{Address, Gate, Mailbox, MailboxError, Post, Request},
};
use tokio::sync::{Mutex, MutexGuard, oneshot};
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::spawn_local;

use super::{INTERVAL, Inner, MAX_BACKOFF, now};
use crate::{
    host::{MeshHost, message},
    live::Turn,
};

/// After a visit the next one waits so long, so that a note that is being
/// written is not sent with every save.
const PAUSE: Duration = Duration::from_secs(5);

#[derive(Clone)]
struct Status {
    address: String,
    state: &'static str,
    last: Option<u64>,
    went_back: bool,
    trouble: bool,
    other_version: bool,
}

impl Status {
    fn connecting(mailbox: &Mailbox) -> Self {
        Self {
            address: mailbox.address().shown().to_owned(),
            state: "connecting",
            last: None,
            went_back: false,
            trouble: false,
            other_version: false,
        }
    }
}

#[derive(Default)]
pub(super) struct Side {
    /// Locked while a visit runs.
    run: Mutex<Option<Mailbox>>,
    /// What the page has.
    kept: RefCell<String>,
    status: RefCell<Option<Status>>,
    /// The devices met directly since the last visit.
    pub met: RefCell<BTreeMap<MemberKey, (u64, Frontier)>>,
    busy: Cell<bool>,
    again: Cell<bool>,
    failures: Cell<u32>,
    not_before: Cell<Option<Instant>>,
    /// Ends a running visit: the user changes or turns off the server.
    cancel: Cell<bool>,
}

impl Side {
    /// `kept` is what the page saved, or nothing.
    pub fn open(kept: &str) -> Self {
        let side = Self::default();
        if kept.is_empty() {
            return side;
        }
        let mailbox = Mailbox::from_text(kept);
        let status = match &mailbox {
            Some(mailbox) => Status::connecting(mailbox),
            None => Status {
                address: String::new(),
                state: "unreadable",
                last: None,
                went_back: false,
                trouble: false,
                other_version: false,
            },
        };
        *side.status.borrow_mut() = Some(status);
        side.kept.replace(kept.to_owned());
        Self {
            run: Mutex::new(mailbox),
            ..side
        }
    }

    /// For the settings; the names are those of the desktop app.
    pub fn status(&self) -> Option<serde_json::Value> {
        self.status.borrow().as_ref().map(|status| {
            serde_json::json!({
                "address": status.address,
                "state": status.state,
                "last": status.last,
                "went_back": status.went_back,
                "trouble": status.trouble,
                "other_version": status.other_version,
            })
        })
    }

    /// Nothing holds the next visit back.
    pub fn no_wait(&self) {
        self.failures.set(0);
        self.not_before.set(None);
    }

    /// Ends a visit that runs and returns the connection.
    async fn take(&self) -> MutexGuard<'_, Option<Mailbox>> {
        self.cancel.set(true);
        let run = self.run.lock().await;
        self.cancel.set(false);
        run
    }
}

struct Posting<'a> {
    inner: &'a Inner,
    ended: &'a dyn Fn() -> bool,
    /// The turn, while this device sends a list of members.
    turn: RefCell<Weak<Turn>>,
}

impl<'a> Posting<'a> {
    fn new(inner: &'a Inner, ended: &'a dyn Fn() -> bool) -> Self {
        Self {
            inner,
            ended,
            turn: RefCell::default(),
        }
    }
}

impl Gate for Posting<'_> {
    type Held = Rc<Turn>;

    fn still(&self, members: &BTreeSet<MemberKey>) -> bool {
        self.inner.state.are(members)
    }

    async fn hold(&self) -> Option<Rc<Turn>> {
        let turn = Rc::new(self.inner.turn_unless(self.ended).await?);
        self.turn.replace(Rc::downgrade(&turn));
        Some(turn)
    }
}

impl Post for Posting<'_> {
    async fn send(&self, request: Request<'_>) -> Result<(u16, Vec<u8>), String> {
        let body = (!request.body.is_empty()).then(|| Uint8Array::from(&*request.body));
        let host: MeshHost = JsValue::from(&self.inner.host).unchecked_into();
        let token = request.token.map(str::to_owned);
        let content_type = request.content_type.map(str::to_owned);
        let (method, url) = (request.method, request.url);
        // A request that nobody waits for any more can still arrive: the turn
        // ends with it.
        let turn = self.turn.borrow().upgrade();
        let (tell, mut answer) = oneshot::channel();
        spawn_local(async move {
            let asked = host.ask_server(method, &url, token, content_type, body);
            let _ = tell.send(asked.await);
            drop(turn);
        });
        while !(self.ended)() {
            let Ok(answer) = timeout(Duration::from_millis(200), &mut answer).await else {
                continue;
            };
            let answer = answer.map_err(|_| "no answer")?;
            let answer = js_sys::Array::from(&answer.map_err(|error| message(&error))?);
            let status = answer.get(0).as_f64().ok_or("no status")? as u16;
            return Ok((status, Uint8Array::new(&answer.get(1)).to_vec()));
        }
        Err("stopped".into())
    }
}

impl Inner {
    /// The turn (see `Live::turn`), unless `ended` says so first.
    pub(super) async fn turn_unless(&self, ended: &dyn Fn() -> bool) -> Option<Turn> {
        let mut turn = pin!(self.state.turn());
        while !ended() {
            if let Ok(turn) = timeout(Duration::from_millis(100), &mut turn).await {
                return Some(turn);
            }
        }
        None
    }

    /// Keeps the connection with the page when it changed.
    async fn keep_mailbox(&self, mailbox: Option<&Mailbox>) -> Result<(), String> {
        let text = mailbox.map(Mailbox::to_text).unwrap_or_default();
        if *self.mailbox.kept.borrow() == text {
            return Ok(());
        }
        let saved = self.host.save_mailbox(&text).await;
        saved.map_err(|error| message(&error))?;
        self.mailbox.kept.replace(text);
        Ok(())
    }

    /// As `MeshService::set_mailbox`; fails with a code.
    pub(super) async fn set_mailbox(&self, address: &str, code: &str) -> Result<(), &'static str> {
        let address = Address::parse(address).ok_or("address")?;
        let mut run = self.mailbox.take().await;
        let device = self.state.lock().await.device.session_snapshot();
        let ended = || self.stopping.get();
        let post = Posting::new(self, &ended);
        let mailbox = Mailbox::connect(run.as_ref(), address, code, &device, &post, &post)
            .await
            .map_err(|error| error.code())?;
        let kept = self.keep_mailbox(Some(&mailbox)).await;
        kept.map_err(|_| "save")?;
        if let Some(old) = run
            .as_mut()
            .filter(|old| old.address() != mailbox.address())
        {
            let _ = old.leave(&device, &post).await;
        }
        let status = Status::connecting(&mailbox);
        *self.mailbox.status.borrow_mut() = Some(status);
        *run = Some(mailbox);
        drop(run);
        self.mailbox.no_wait();
        self.soon.notify_one();
        Ok(())
    }

    /// Stops using the server and tells it, if it can be reached.
    pub(super) async fn leave_mailbox(&self) -> Result<(), &'static str> {
        let mut run = self.mailbox.take().await;
        self.keep_mailbox(None).await.map_err(|_| "save")?;
        *self.mailbox.status.borrow_mut() = None;
        if let Some(mut left) = run.take() {
            let device = self.state.lock().await.device.session_snapshot();
            let ended = || self.stopping.get();
            let post = Posting::new(self, &ended);
            let _ = left.leave(&device, &post).await;
        }
        Ok(())
    }

    /// Goes to the server beside the rounds, when it is time.
    pub(super) fn visit_soon(self: &Rc<Self>) {
        let side = &self.mailbox;
        if side.status.borrow().is_none() {
            return;
        }
        if side.busy.get() {
            side.again.set(true);
            return;
        }
        let waits = |at: Instant| at > Instant::now();
        if side.failures.get() > 0 && side.not_before.get().is_some_and(waits) {
            return;
        }
        side.busy.set(true);
        let inner = Rc::clone(self);
        spawn_local(async move {
            inner.visits().await;
            inner.mailbox.busy.set(false);
        });
    }

    async fn visits(&self) {
        let side = &self.mailbox;
        let mut reconcile = false;
        loop {
            while !self.stopping.get()
                && side.not_before.get().is_some_and(|at| at > Instant::now())
            {
                reconcile = true;
                sleep(Duration::from_millis(100)).await;
            }
            if self.stopping.get() {
                return;
            }
            side.again.set(false);
            let mut pause = PAUSE;
            match self.visit(reconcile).await {
                Ok(()) => side.failures.set(0),
                // Another device was faster: again, from what it left.
                Err(MailboxError::Overtaken | MailboxError::MembersChanged)
                    if side.failures.get() < 5 =>
                {
                    side.failures.set(side.failures.get() + 1);
                    side.again.set(true);
                }
                Err(_) => {
                    let failures = side.failures.get() + 1;
                    side.failures.set(failures);
                    let wait = INTERVAL.saturating_mul(1 << failures.min(16));
                    pause = Duration::from_secs(wait).min(MAX_BACKOFF);
                    side.again.set(false);
                }
            }
            side.not_before.set(Some(Instant::now() + pause));
            if !side.again.get() {
                return;
            }
        }
    }

    async fn visit(&self, reconcile: bool) -> Result<(), MailboxError> {
        let side = &self.mailbox;
        let mut run = side.run.lock().await;
        let Some(mailbox) = run.as_mut() else {
            return Ok(());
        };
        let ended = || self.stopping.get() || side.cancel.get();
        for (peer, (at, frontier)) in side.met.take() {
            mailbox.met(peer, frontier, at);
        }
        let post = Posting::new(self, &ended);
        let result = self.visit_with(mailbox, reconcile, &post).await;
        if ended() {
            return Ok(());
        }
        // Losing it costs a longer way next time and nothing else.
        let _ = self.keep_mailbox(Some(mailbox)).await;
        if let Some(status) = &mut *side.status.borrow_mut() {
            match &result {
                Ok(()) => (status.state, status.last) = ("on", Some(now())),
                Err(MailboxError::Overtaken | MailboxError::MembersChanged) => {}
                Err(error) => status.state = error.code(),
            }
            status.went_back = mailbox.went_back(now());
            status.trouble = mailbox.trouble();
            status.other_version = mailbox.other_version();
        }
        self.host.changed(Vec::new());
        result
    }

    async fn visit_with(
        &self,
        mailbox: &mut Mailbox,
        reconcile: bool,
        post: &Posting<'_>,
    ) -> Result<(), MailboxError> {
        let mut snapshot = self.state.lock().await.device.session_snapshot();
        let before = snapshot.replica.frontier();
        let known = snapshot.roster.ids();
        let fetched = mailbox.fetch(&mut snapshot, now(), post).await;
        // Also a removal that came from there waits for a list that is on its
        // way: one of a server that was left just now.
        let turn = if snapshot.roster.ids() == known {
            None
        } else {
            let turn = self.turn_unless(post.ended).await;
            Some(turn.ok_or(MailboxError::MembersChanged)?)
        };
        let snapshot = {
            let mut state = self.state.lock().await;
            if self.stopping.get() {
                return Err(MailboxError::Local);
            }
            let news = fetched != Ok(Default::default()) || snapshot.replica.frontier() != before;
            let own = |_: String| MailboxError::Local;
            state
                .change(|state| state.device.take_over(&snapshot))
                .map_err(own)?;
            // Saved before the others hear that it is here.
            state.flush(&self.host).await.map_err(own)?;
            if news || reconcile {
                self.reconcile(&mut state).await.map_err(own)?;
            }
            state.device.session_snapshot()
        };
        drop(turn);
        fetched?;
        mailbox.send(&snapshot, now(), post, post).await.map(|_| ())
    }
}
