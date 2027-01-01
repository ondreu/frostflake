//! A private session in this tab: a guest of the vault's devices
//! ([`pkm_mesh::guest`]). It shows a code, is let in on another device, and
//! then asks whichever device is there. Its key, its grant and what it read
//! are in this memory and nowhere else. Whoever has a link
//! ([`pkm_mesh::link`]) knocks at the devices with it, in place of the code.

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::Duration,
};

use js_sys::{Array, Uint8Array};
use n0_future::time::{Instant, timeout};
use pkm_mesh::{
    DeviceKey, MemberKey, Signer,
    guest::{self, Ask, Change, NotDone, Pass, Reply, WATCH, Why, enter},
    handshake::{self, GreetError, Notice, PairError, Say},
    invite::Invite,
    link::{Address, Entry, Knocked, No, Verifier, knock},
    relay::{PUBLIC, RelayLink},
};
use pkm_pairing::{AsyncConn, Code, MAX_WRONG, qr::Qr};
use tokio::sync::{Mutex, Notify, mpsc};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::spawn_local;
use zeroize::Zeroizing;

use crate::{
    join::{LIFETIME, Shown},
    meet::{Place, RelayView},
    mesh::now,
    net::{Node, WebConn},
};

/// How long one answer may take before the device counts as gone.
const ANSWER: Duration = Duration::from_secs(20);
/// The pause before all devices are tried again.
const AGAIN: Duration = Duration::from_secs(3);
/// A connection that has nothing to say says so this often.
const STILL: Duration = Duration::from_secs(25);
/// The pause after a device said that it has too much to do.
const LATER: Duration = Duration::from_secs(15);
/// How long the end may take to be told.
const GOODBYE: Duration = Duration::from_secs(5);

#[wasm_bindgen(typescript_custom_section)]
const HOST: &str = r#"
/** What a private session tells its page. */
export interface GuestHost {
  /** What changed among the vault's files, as JSON:
   * `{"whole":bool,"files":[{path,revision,size}],"gone":[path]}`. */
  files(news: string): void;
  /** How the session stands changed ([`Guest.status`]). */
  changed(): void;
}
"#;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "GuestHost")]
    pub type GuestHost;
    #[wasm_bindgen(method)]
    fn files(this: &GuestHost, news: &str);
    #[wasm_bindgen(method)]
    fn changed(this: &GuestHost);
}

/// Where the session stands. The first four are the words of `pairing.tsx`.
#[derive(Clone, serde::Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
enum Status {
    /// The code would lead nowhere yet.
    Preparing {
        relays: [RelayView; 1],
    },
    Waiting(Shown),
    /// The other device asks its user.
    Confirm {
        device: String,
        notebook: String,
        fingerprint: String,
    },
    Failed {
        problem: Problem,
    },
    /// Looks for a device of the link.
    Looking {
        /// None was there at the last attempt.
        alone: bool,
        relay: &'static str,
    },
    /// The link needs a password.
    Password {
        /// The one that was given is wrong.
        wrong: bool,
    },
    /// The user of the devices is asked. The number is on both screens.
    Asking {
        fingerprint: String,
    },
    Open {
        notebook: String,
        name: String,
        /// Seconds.
        left: u64,
        read_only: bool,
        /// The device that answers now; `None` while none does.
        device: Option<String>,
        /// None was reached at the last attempt.
        alone: bool,
        /// How the relay stands.
        relay: &'static str,
        /// The names of the devices it may ask.
        devices: Vec<String>,
        /// It came through a link.
        link: bool,
        /// It gets some notes, not the whole vault.
        notes: bool,
    },
    Over {
        why: Why,
    },
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Problem {
    Expired,
    TooManyWrong,
    Declined,
    Cancelled,
    Left,
    /// The link lets nobody new in, after too many wrong passwords.
    Locked,
    /// The user of the devices did not answer.
    Unanswered,
}

/// A session that was let in.
struct Open {
    pass: Pass,
    notebook: String,
    notes: bool,
    node: Node,
    host: Cell<Option<MemberKey>>,
    alone: Cell<bool>,
    /// What the member said last, and when.
    left: Cell<(u64, Instant)>,
    /// The device that is watched did not answer a question.
    broken: Notify,
    /// Questions a person waits for, and those nobody waits for.
    lanes: [Mutex<Option<(MemberKey, WebConn)>>; 2],
}

/// How it gets in.
enum Way {
    Code { invite: Invite, place: Rc<Place> },
    Link(Link),
}

struct Link {
    address: Address,
    relay: RelayLink,
    /// What was typed last, until it is tried.
    password: RefCell<Option<Zeroizing<String>>>,
    status: RefCell<Status>,
}

/// A device's answer to a knock; `None` when it was not reached.
type Answer = (MemberKey, Option<Knocked>);

struct Inner {
    page: GuestHost,
    key: DeviceKey,
    name: String,
    way: Way,
    deadline: Instant,
    /// Callers with another code, and proofs that strangers got.
    wrong: Cell<u8>,
    decided: Cell<bool>,
    cancelled: Cell<bool>,
    found: RefCell<Option<(WebConn, handshake::Joiner)>>,
    confirming: RefCell<Option<Status>>,
    end: RefCell<Option<Status>>,
    open: RefCell<Option<Rc<Open>>>,
    news: Notify,
}

/// One private session, from its code to its end.
#[wasm_bindgen]
pub struct Guest(Rc<Inner>);

impl Guest {
    fn new(page: GuestHost, name: String, way: Way) -> Self {
        Self(Rc::new(Inner {
            page,
            key: DeviceKey::generate(),
            name,
            way,
            deadline: Instant::now() + LIFETIME,
            wrong: Cell::new(0),
            decided: Cell::new(false),
            cancelled: Cell::new(false),
            found: RefCell::new(None),
            confirming: RefCell::new(None),
            end: RefCell::new(None),
            open: RefCell::new(None),
            news: Notify::new(),
        }))
    }
}

#[wasm_bindgen]
impl Guest {
    /// Shows a code for a device that has the notes. `name` is what that
    /// device calls this browser.
    pub fn show(page: GuestHost, name: String) -> Result<Guest, JsError> {
        let link = RelayLink::parse(PUBLIC).ok_or_else(|| JsError::new("no_relay"))?;
        let invite = Invite {
            code: Code::of_new_device(false),
            addresses: Vec::new(),
            relay: Some(link.clone()),
            expires_at: Some(now() + LIFETIME.as_secs()),
        };
        let place = Rc::new(Place::of(&invite.code, link));
        Ok(Self::new(page, name, Way::Code { invite, place }))
    }

    /// Goes in with a link: `address` is what its address has after the `#`.
    /// Rejects with `no_link` when it is not whole.
    pub fn follow(page: GuestHost, name: String, address: String) -> Result<Guest, JsError> {
        let relay = RelayLink::parse(PUBLIC).ok_or_else(|| JsError::new("no_relay"))?;
        let address = Address::parse(&address).ok_or_else(|| JsError::new("no_link"))?;
        let link = Link {
            address,
            relay,
            password: RefCell::new(None),
            status: RefCell::new(Status::Looking {
                alone: false,
                relay: "connecting",
            }),
        };
        Ok(Self::new(page, name, Way::Link(link)))
    }

    /// The password of a link, which is tried at once.
    pub fn password(&self, password: String) {
        if let Way::Link(link) = &self.0.way {
            *link.password.borrow_mut() = Some(Zeroizing::new(password));
            self.0.news.notify_waiters();
        }
    }

    /// Runs the session to its end; [`Guest::status`] tells how it stands.
    pub async fn run(&self) {
        let inner = Rc::clone(&self.0);
        let came = match &inner.way {
            Way::Code { invite, place } => inner.pair(&invite.code, place).await,
            Way::Link(link) => inner.go_in(link).await,
        };
        match came {
            Err(problem) => inner.finish(Status::Failed { problem }),
            Ok(()) => {
                let stays = Rc::clone(&inner);
                spawn_local(async move { stays.stay().await });
                inner.watch().await;
            }
        }
        inner.close().await;
    }

    /// As JSON.
    pub fn status(&self) -> String {
        serde_json::to_string(&self.0.status()).unwrap_or_default()
    }

    /// Ends the attempt to get in.
    pub fn cancel(&self) {
        self.0.cancelled.set(true);
        self.0.news.notify_waiters();
    }

    /// The browser is online again, or the page is on the screen again.
    pub async fn online(&self) {
        let open = self.0.open.borrow().clone();
        if let Some(open) = open {
            open.node.network_changed().await;
            self.0.news.notify_waiters();
        }
    }

    /// The bytes of a file with their revision, or nothing when it is gone.
    /// Rejects with `unreachable`, `over` or `too_large`.
    pub async fn read(&self, path: String) -> Result<JsValue, JsError> {
        let (reply, bytes) = self.0.ask(0, &Ask::Read { path }, &[]).await?;
        match reply {
            Reply::File { revision } => {
                let file = Array::of2(&revision.into(), &Uint8Array::from(&bytes[..]).into());
                Ok(file.into())
            }
            Reply::Missing => Ok(JsValue::NULL),
            Reply::Refused {
                why: NotDone::TooLarge,
            } => Err(JsError::new("too_large")),
            _ => Err(JsError::new("unreachable")),
        }
    }

    /// Many files, for the search: how many of `paths` this answers, then a
    /// path, a revision and bytes for each that is there. It holds up nobody
    /// who asks for one.
    pub async fn load(&self, paths: Vec<String>) -> Result<Array, JsError> {
        let (reply, bytes) = self.0.ask(1, &Ask::Many { paths }, &[]).await?;
        let Reply::Many { files, asked } = reply else {
            return Err(JsError::new("unreachable"));
        };
        let out = Array::of1(&(asked as f64).into());
        let mut rest = &bytes[..];
        for file in files {
            let size = file.size.unwrap_or_default() as usize;
            let (body, after) = rest
                .split_at_checked(size)
                .ok_or_else(|| JsError::new("unreachable"))?;
            rest = after;
            out.push(&file.path.into());
            out.push(&file.revision.into());
            out.push(&Uint8Array::from(body).into());
        }
        Ok(out)
    }

    /// Makes a change (`Change` as JSON) at the device that answers now, and
    /// returns its reply as JSON. Rejects with `unreachable` or `over`; then
    /// it may have been made or not, and can be sent again.
    pub async fn change(&self, change: String, bytes: Vec<u8>) -> Result<String, JsError> {
        let change: Change =
            serde_json::from_str(&change).map_err(|_| JsError::new("not a change"))?;
        let (reply, _) = self.0.ask(0, &Ask::Change(change), &bytes).await?;
        Ok(serde_json::to_string(&reply)?)
    }

    /// Ends the session here and, when one is reached, on the devices.
    /// Returns whether one was told.
    pub async fn end(&self) -> bool {
        let open = self.0.open.borrow().clone();
        let Some(open) = open else {
            self.cancel();
            return false;
        };
        let ending = guest::ending(&self.0.key, &open.pass.vault);
        let told = timeout(GOODBYE, self.0.ask(0, &ending, &[])).await;
        let told = matches!(told, Ok(Err(Failed::Over)));
        self.0.finish(Status::Over { why: Why::Ended });
        told
    }
}

/// Why a question has no answer.
enum Failed {
    Unreachable,
    Over,
}

impl From<Failed> for JsError {
    fn from(failed: Failed) -> Self {
        Self::new(match failed {
            Failed::Unreachable => "unreachable",
            Failed::Over => "over",
        })
    }
}

impl Inner {
    fn status(&self) -> Status {
        if let Some(end) = &*self.end.borrow() {
            return end.clone();
        }
        if let Some(open) = &*self.open.borrow() {
            let host = open.host.get();
            let named = |key: MemberKey| {
                let mut members = open.pass.members.iter();
                let found = members.find(|(member, _)| *member == key);
                found.map(|(_, name)| name.clone()).unwrap_or_default()
            };
            return Status::Open {
                notebook: open.notebook.clone(),
                name: self.name.clone(),
                link: open.pass.grant.link.is_some(),
                notes: open.notes,
                left: open.left(),
                read_only: open.pass.grant.read_only,
                device: host.map(named),
                alone: open.alone.get(),
                relay: open.node.standing().word(),
                devices: open
                    .pass
                    .members
                    .iter()
                    .map(|(_, name)| name.clone())
                    .collect(),
            };
        }
        if let Some(confirming) = &*self.confirming.borrow() {
            return confirming.clone();
        }
        let (invite, place) = match &self.way {
            Way::Code { invite, place } => (invite, place),
            Way::Link(link) => return link.status.borrow().clone(),
        };
        let relays = [place.standing()];
        if !place.ready() {
            return Status::Preparing { relays };
        }
        Status::Waiting(Shown {
            code: invite.code.shown(),
            qr: Qr::of(&invite.text()),
            expires_at: invite.expires_at.unwrap_or_default(),
            wrong: self.wrong.get(),
            relays,
        })
    }

    /// The first end counts.
    fn finish(&self, end: Status) {
        self.end.borrow_mut().get_or_insert(end);
        self.decided.set(true);
        self.news.notify_waiters();
        self.page.changed();
    }

    fn is_over(&self) -> bool {
        self.end.borrow().is_some()
    }

    async fn close(&self) {
        if let Way::Code { place, .. } = &self.way {
            place.close().await;
        }
        let open = self.open.borrow().clone();
        if let Some(open) = open {
            open.node.close().await;
        }
    }

    // --- getting in ---------------------------------------------------------

    async fn pair(self: &Rc<Self>, code: &Code, place: &Rc<Place>) -> Result<(), Problem> {
        let (waiting, meets) = (Rc::clone(self), Rc::clone(self));
        let (place_of_code, code) = (Rc::clone(place), code.clone());
        spawn_local(async move {
            let over = || waiting.no_longer_waits();
            let at = Rc::clone(&place_of_code);
            let meet = async move |conn| Rc::clone(&meets).meet(conn, &code, &at).await;
            place_of_code.wait(&over, meet).await;
        });
        loop {
            if self.cancelled.get() {
                return Err(Problem::Cancelled);
            }
            let found = self.found.borrow_mut().take();
            if let Some((conn, joiner)) = found {
                return self.confirm(conn, joiner, place).await;
            }
            if self.wrong.get() >= MAX_WRONG {
                return Err(Problem::TooManyWrong);
            }
            if Instant::now() >= self.deadline && !self.decided.replace(true) {
                return Err(Problem::Expired);
            }
            let _ = timeout(Duration::from_millis(100), self.news.notified()).await;
        }
    }

    fn no_longer_waits(&self) -> bool {
        self.decided.get()
            || self.cancelled.get()
            || self.wrong.get() >= MAX_WRONG
            || Instant::now() >= self.deadline
    }

    async fn meet(self: Rc<Self>, mut conn: WebConn, code: &Code, place: &Place) {
        if self.no_longer_waits() || handshake::announced_async(&mut conn).await.is_err() {
            return;
        }
        // Counted before it is sent: each proof lets a stranger test one
        // guess, and of many at once only as many get one as are left.
        let mut may_prove = async || {
            let left = self.wrong.get() < MAX_WRONG;
            self.wrong
                .set(self.wrong.get().saturating_add(1).min(MAX_WRONG));
            left
        };
        let greeted = handshake::Joiner::greet_async(
            &mut conn,
            code,
            &self.key,
            &self.name,
            true,
            &mut may_prove,
        )
        .await;
        match greeted {
            Ok(joiner) => {
                self.wrong.set(self.wrong.get().saturating_sub(1));
                if !self.decided.replace(true) {
                    place.keep();
                    *self.found.borrow_mut() = Some((conn, joiner));
                    self.news.notify_waiters();
                }
            }
            // It has the code, so its proof was no guess.
            Err(GreetError::Busy) => self.wrong.set(self.wrong.get().saturating_sub(1)),
            Err(GreetError::Refused(Notice::WrongCode) | GreetError::Nobody) => {}
            Err(GreetError::Refused(_)) => {}
        }
        self.news.notify_waiters();
    }

    /// The person at this screen has said yes by showing the code; the one at
    /// the device decides.
    async fn confirm(
        &self,
        mut conn: WebConn,
        joiner: handshake::Joiner,
        place: &Place,
    ) -> Result<(), Problem> {
        *self.confirming.borrow_mut() = Some(Status::Confirm {
            device: joiner.info.device.clone(),
            notebook: joiner.info.notebook.clone(),
            fingerprint: self.key.member_key().hex()[..16].to_owned(),
        });
        self.page.changed();
        let mut say = |_: Say| {
            if self.cancelled.get() {
                Say::No
            } else {
                Say::Yes
            }
        };
        let granted = joiner.confirm_guest(&mut conn, &self.key, &mut say).await;
        let pass = granted.map_err(|error| match error {
            PairError::Declined if self.cancelled.get() => Problem::Cancelled,
            PairError::Declined => Problem::Declined,
            _ => Problem::Left,
        })?;
        conn.finish().await;
        place.close().await;
        let node = Node::bind(self.key.secret(), &place.link)
            .await
            .map_err(|_| Problem::Left)?;
        self.is_in(node, pass, joiner.info.notebook.clone(), false);
        Ok(())
    }

    fn is_in(&self, node: Node, pass: Pass, notebook: String, notes: bool) {
        let left = pass.grant.expires.saturating_sub(pass.grant.issued);
        *self.open.borrow_mut() = Some(Rc::new(Open {
            notebook,
            notes,
            node,
            host: Cell::new(None),
            alone: Cell::new(false),
            left: Cell::new((left, Instant::now())),
            broken: Notify::new(),
            lanes: Default::default(),
            pass,
        }));
        self.page.changed();
    }

    // --- getting in with a link ----------------------------------------------

    fn shows(&self, link: &Link, status: Status) {
        *link.status.borrow_mut() = status;
        self.page.changed();
    }

    /// Knocks until a device lets this guest in, or says that none will. When
    /// none is there it goes on trying.
    async fn go_in(self: &Rc<Self>, link: &Link) -> Result<(), Problem> {
        let node = Node::bind(self.key.secret(), &link.relay)
            .await
            .map_err(|_| Problem::Left)?;
        match self.knocks(link, &node).await {
            Ok(Some(entry)) => {
                let Entry { pass, title, notes } = *entry;
                self.is_in(node, pass, title, notes);
                Ok(())
            }
            Ok(None) => {
                node.close().await;
                Ok(())
            }
            Err(problem) => {
                node.close().await;
                Err(problem)
            }
        }
    }

    /// `Ok(None)`: the link is over, which the status says.
    async fn knocks(
        self: &Rc<Self>,
        link: &Link,
        node: &Node,
    ) -> Result<Option<Box<Entry>>, Problem> {
        let id = link.address.secret.key().member_key();
        // The device that asked for the password: each guess goes to one.
        let mut asks: Option<MemberKey> = None;
        let mut password: Option<Verifier> = None;
        let hosts = &link.address.hosts;
        loop {
            if self.cancelled.get() {
                return Err(Problem::Cancelled);
            }
            let (host, came) = match (&asks, password.take()) {
                (Some(host), Some(password)) => {
                    let came = self
                        .knock(node, *host, Some(&password), &Cell::new(false))
                        .await;
                    (*host, came)
                }
                _ => match self.knock_everywhere(node, hosts).await {
                    Some(came) => came,
                    None => {
                        let relay = node.standing().word();
                        self.shows(link, Status::Looking { alone: true, relay });
                        let _ = timeout(AGAIN, self.news.notified()).await;
                        continue;
                    }
                },
            };
            let wrong = match came {
                Some(Knocked::In(entry)) => return Ok(Some(entry)),
                Some(Knocked::Password) => false,
                Some(Knocked::No(No::Wrong)) => true,
                Some(Knocked::No(why)) => match why {
                    No::Ended | No::Expired | No::Unknown => {
                        self.finish(Status::Over {
                            why: match why {
                                No::Ended => Why::Ended,
                                No::Expired => Why::Expired,
                                _ => Why::Unknown,
                            },
                        });
                        return Ok(None);
                    }
                    No::Declined if self.cancelled.get() => return Err(Problem::Cancelled),
                    No::Declined => return Err(Problem::Declined),
                    No::Unanswered => return Err(Problem::Unanswered),
                    No::Locked => return Err(Problem::Locked),
                    No::Busy | No::Wrong => {
                        let _ = timeout(LATER, self.news.notified()).await;
                        continue;
                    }
                },
                // It went while the password was typed: any other will do.
                None => {
                    asks = None;
                    continue;
                }
            };
            asks = Some(host);
            self.shows(link, Status::Password { wrong });
            let typed = loop {
                if self.cancelled.get() {
                    return Err(Problem::Cancelled);
                }
                if let Some(typed) = link.password.borrow_mut().take() {
                    break typed;
                }
                let _ = timeout(Duration::from_millis(100), self.news.notified()).await;
            };
            let relay = node.standing().word();
            let alone = false;
            self.shows(link, Status::Looking { alone, relay });
            // Lets the page show that before this thread is busy.
            n0_future::time::sleep(Duration::from_millis(50)).await;
            password = Some(Verifier::of(&typed, &id));
        }
    }

    /// The first answer that leads on; otherwise the best of the others, when
    /// all devices gave one. `None`: one that may know better is not there.
    async fn knock_everywhere(self: &Rc<Self>, node: &Node, hosts: &[MemberKey]) -> Option<Answer> {
        let (found, mut finds) = mpsc::unbounded_channel::<Answer>();
        let decided = Rc::new(Cell::new(false));
        for host in hosts {
            let (me, node, found) = (Rc::clone(self), node.clone(), found.clone());
            let (host, decided) = (*host, Rc::clone(&decided));
            spawn_local(async move {
                let came = me.knock(&node, host, None, &decided).await;
                let _ = found.send((host, came));
            });
        }
        drop(found);
        let (mut silent, mut locked, mut busy) = (false, None, None);
        let mut unknown = None;
        while let Some((host, came)) = finds.recv().await {
            match came {
                None => silent = true,
                Some(Knocked::No(No::Unknown)) => unknown = Some(host),
                Some(Knocked::No(No::Locked)) => locked = Some(host),
                Some(Knocked::No(No::Busy)) => busy = Some(host),
                came => {
                    decided.set(true);
                    return Some((host, came));
                }
            }
        }
        let no = |host, why| (host, Some(Knocked::No(why)));
        match (busy, locked, unknown) {
            (Some(host), ..) => Some(no(host, No::Busy)),
            (_, Some(host), _) => Some(no(host, No::Locked)),
            (.., Some(host)) if !silent => Some(no(host, No::Unknown)),
            _ => None,
        }
    }

    /// `decided`: another device gave the answer.
    async fn knock(
        &self,
        node: &Node,
        host: MemberKey,
        password: Option<&Verifier>,
        decided: &Cell<bool>,
    ) -> Option<Knocked> {
        let Way::Link(link) = &self.way else {
            return None;
        };
        let mut conn = node.connect(host).await.ok()?;
        let mut waits = || {
            let on = !decided.get() && !self.cancelled.get();
            if on {
                let fingerprint = self.key.member_key().hex()[..16].to_owned();
                self.shows(link, Status::Asking { fingerprint });
            }
            on
        };
        let (key, name, secret) = (&self.key, &self.name, &link.address.secret);
        let came = knock(&mut conn, key, secret, &host, name, password, &mut waits).await;
        conn.finish().await;
        came.ok()
    }

    // --- being in -----------------------------------------------------------

    fn opened(&self) -> Result<Rc<Open>, Failed> {
        if self.is_over() {
            return Err(Failed::Over);
        }
        self.open.borrow().clone().ok_or(Failed::Unreachable)
    }

    fn over(&self, why: Why) -> Failed {
        self.finish(Status::Over { why });
        Failed::Over
    }

    /// One device says that the session is over. When it only knows of none,
    /// it may be the one that was removed: the others are asked first
    /// ([`Self::enter_any`]).
    fn told(&self, why: Why) -> Option<Failed> {
        (why != Why::Unknown).then(|| self.over(why))
    }

    /// Hears what changes, from whichever device is there, until the end.
    async fn watch(&self) {
        while let Ok(open) = self.opened() {
            if open.left() == 0 {
                self.over(Why::Expired);
                return;
            }
            let until = Duration::from_secs(open.left());
            let found = match timeout(until, self.enter_any(&open)).await {
                Ok(found) => found,
                Err(_) => continue,
            };
            let Ok(Some((host, mut conn))) = found else {
                if !self.is_over() {
                    open.alone.set(true);
                    self.page.changed();
                    let _ = timeout(AGAIN, self.news.notified()).await;
                }
                continue;
            };
            open.host.set(Some(host));
            open.alone.set(false);
            conn.patience(WATCH + ANSWER);
            // Told once the list is here, too: then the page can say so.
            while !self.is_over() && self.hear(&open, &mut conn).await {
                self.page.changed();
            }
            open.host.set(None);
            self.page.changed();
        }
    }

    /// One answer of the device that is watched. `false`: it is gone.
    async fn hear(&self, open: &Open, conn: &mut WebConn) -> bool {
        // The end of the time also counts when the device has gone silent.
        let limit = Duration::from_secs(open.left() + 1);
        let asked = async { guest::ask(conn, &Ask::Watch, &[]).await.ok() };
        let broken = async {
            open.broken.notified().await;
            None
        };
        match timeout(limit, n0_future::future::or(asked, broken)).await {
            Err(_) => {
                self.over(Why::Expired);
                false
            }
            Ok(None) => false,
            Ok(Some((reply, _))) => match reply {
                Reply::Files {
                    whole,
                    files,
                    gone,
                    left,
                    ..
                } => {
                    open.left.set((left, Instant::now()));
                    if whole || !files.is_empty() || !gone.is_empty() {
                        let host = open.host.get().map(|key| key.hex()[..16].to_owned());
                        let news = serde_json::json!({
                            "host": host, "whole": whole, "files": files, "gone": gone,
                        });
                        self.page.files(&news.to_string());
                    }
                    true
                }
                Reply::Over { why } => {
                    self.told(why);
                    false
                }
                _ => false,
            },
        }
    }

    /// Dials every device at once; the first that lets this guest in counts.
    async fn enter_any(&self, open: &Rc<Open>) -> Result<Option<(MemberKey, WebConn)>, Failed> {
        let (found, mut finds) = mpsc::unbounded_channel();
        for (host, _) in &open.pass.members {
            let (open, host, found) = (Rc::clone(open), *host, found.clone());
            let key = DeviceKey::from_secret(self.key.secret());
            spawn_local(async move {
                let _ = found.send(match open.node.connect(host).await {
                    Err(_) => (host, None),
                    Ok(mut conn) => match enter(&mut conn, &key, &open.pass, &host).await {
                        Ok(Ok(())) => (host, Some(Ok(conn))),
                        Ok(Err(why)) => (host, Some(Err(why))),
                        Err(_) => (host, None),
                    },
                });
            });
        }
        drop(found);
        let (mut unknown, mut silent) = (false, false);
        while let Some((host, answer)) = finds.recv().await {
            match answer {
                Some(Ok(conn)) => return Ok(Some((host, conn))),
                // It has not heard of the one that let this guest in, or that
                // one was removed: only when all say so is it the latter.
                Some(Err(Why::Unknown)) => unknown = true,
                Some(Err(why)) => return Err(self.over(why)),
                None => silent = true,
            }
        }
        if unknown && !silent {
            return Err(self.over(Why::Unknown));
        }
        Ok(None)
    }

    /// Asks the device that is watched. A connection that broke is made anew
    /// once; every question can be asked twice.
    async fn ask(&self, lane: usize, ask: &Ask, bytes: &[u8]) -> Result<(Reply, Vec<u8>), Failed> {
        let open = self.opened()?;
        let mut held = open.lanes[lane].lock().await;
        for _ in 0..2 {
            if self.is_over() {
                return Err(Failed::Over);
            }
            let host = open.host.get().ok_or(Failed::Unreachable)?;
            if held.as_ref().is_none_or(|(at, _)| *at != host) {
                *held = None;
                *held = self.enter_one(&open, host).await?;
            }
            let Some((_, conn)) = held.as_mut() else {
                continue;
            };
            conn.patience(ANSWER);
            match guest::ask(conn, ask, bytes).await {
                Ok((Reply::Over { why }, _)) => {
                    if let Some(over) = self.told(why) {
                        return Err(over);
                    }
                    *held = None;
                }
                Ok(answer) => return Ok(answer),
                Err(_) => *held = None,
            }
        }
        // The others are tried now.
        open.broken.notify_waiters();
        Err(Failed::Unreachable)
    }

    async fn enter_one(
        &self,
        open: &Open,
        host: MemberKey,
    ) -> Result<Option<(MemberKey, WebConn)>, Failed> {
        let Ok(mut conn) = open.node.connect(host).await else {
            return Ok(None);
        };
        match enter(&mut conn, &self.key, &open.pass, &host).await {
            Ok(Ok(())) => Ok(Some((host, conn))),
            Ok(Err(why)) => self.told(why).map_or(Ok(None), Err),
            Err(_) => Ok(None),
        }
    }

    /// Says on the connections for questions that this guest is still here,
    /// so that they are there for the next one.
    async fn stay(&self) {
        while let Ok(open) = self.opened() {
            n0_future::time::sleep(STILL).await;
            for lane in &open.lanes {
                // One that is in use needs no word.
                let Ok(mut held) = lane.try_lock() else {
                    continue;
                };
                if let Some((_, conn)) = held.as_mut()
                    && guest::ask(conn, &Ask::Still, &[]).await.is_err()
                {
                    *held = None;
                }
            }
        }
    }
}

impl Open {
    fn left(&self) -> u64 {
        let (left, since) = self.left.get();
        left.saturating_sub(since.elapsed().as_secs())
    }
}
