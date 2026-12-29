//! How two devices that hold the same code reach each other, for a browser:
//! on one relay. One waits there under the code's key, the other one dials
//! it. The counterpart of `meet` in `pkm-mesh-native`.

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    time::Duration,
};

use iroh::endpoint::Incoming;
use n0_future::time::{Instant, sleep, timeout};
use pkm_mesh::{DeviceKey, Signer, relay::RelayLink};
use pkm_pairing::Code;
use wasm_bindgen_futures::spawn_local;

use crate::net::{Node, Standing, WebConn, open_incoming};

/// How long a way to the relay may take before a new one is tried.
const RELAY_PATIENCE: Duration = Duration::from_secs(6);
/// How many connections a waiting device serves at once.
const MAX_SERVED: usize = 8;

/// How a relay stands, as `pairing.tsx` reads it.
#[derive(Clone, serde::Serialize)]
pub struct RelayView {
    pub host: String,
    pub state: &'static str,
}

/// The place on a relay that a code names.
pub struct Place {
    key: [u8; 32],
    pub link: RelayLink,
    node: RefCell<Option<Node>>,
    /// A way there was given up before.
    failed: Cell<bool>,
    /// The way that carries a connection; it stays open for that.
    kept: Cell<bool>,
    serving: Cell<usize>,
}

impl Place {
    pub fn of(code: &Code, link: RelayLink) -> Self {
        Self {
            key: code.meeting_key(),
            link,
            node: RefCell::new(None),
            failed: Cell::new(false),
            kept: Cell::new(false),
            serving: Cell::new(0),
        }
    }

    pub fn standing(&self) -> RelayView {
        let node = self.node.borrow();
        let mut standing = node.as_ref().map_or(Standing::Connecting, Node::standing);
        if standing == Standing::Connecting && self.failed.get() {
            standing = Standing::Unreachable;
        }
        RelayView {
            host: self.link.host().to_owned(),
            state: standing.word(),
        }
    }

    /// Whether another device can meet this one there now.
    pub fn ready(&self) -> bool {
        let node = self.node.borrow();
        node.as_ref().map(Node::standing) == Some(Standing::Connected)
    }

    /// Whoever got through needs the way, also when nobody looks any more.
    pub fn keep(&self) {
        self.kept.set(true);
    }

    pub async fn close(&self) {
        let node = self.node.borrow_mut().take();
        if let Some(node) = node {
            node.close().await;
        }
    }

    /// Keeps a way to the relay open until `over`, and uses it.
    async fn stay(&self, secret: impl Fn() -> [u8; 32], over: &dyn Fn() -> bool, used: &NodeUse) {
        while !over() {
            let Ok(way) = Node::bind(secret(), &self.link).await else {
                self.failed.set(true);
                sleep(Duration::from_secs(2)).await;
                continue;
            };
            *self.node.borrow_mut() = Some(way.clone());
            let since = Instant::now();
            let mut next = Instant::now();
            while !over() {
                next = used.turn(&way, next).await;
                let up = matches!(way.standing(), Standing::Connected | Standing::Refused);
                if since.elapsed() > RELAY_PATIENCE && !up && self.serving.get() == 0 {
                    // Made anew: a way waits longer and longer between its
                    // own attempts to reach the relay.
                    self.failed.set(true);
                    break;
                }
            }
            if !(over() && self.kept.get()) {
                self.close().await;
            }
        }
    }

    /// Waits there until `over` and serves every device that comes.
    pub async fn wait(
        self: &Rc<Self>,
        over: &dyn Fn() -> bool,
        serve: impl AsyncFn(WebConn) + Clone + 'static,
    ) {
        let place = Rc::clone(self);
        let take = move |incoming: Incoming| {
            if place.serving.get() >= MAX_SERVED {
                incoming.refuse();
                return;
            }
            place.serving.set(place.serving.get() + 1);
            let (place, serve) = (Rc::clone(&place), serve.clone());
            spawn_local(async move {
                if let Some(conn) = open_incoming(incoming).await {
                    serve(conn).await;
                }
                place.serving.set(place.serving.get() - 1);
            });
        };
        self.stay(|| self.key, over, &NodeUse::Wait(Box::new(take)))
            .await;
    }

    /// Dials the device that waits there until `over`: an attempt made
    /// before it is there takes long to notice when it comes, so a new one
    /// starts every few seconds.
    pub async fn look(
        self: &Rc<Self>,
        over: &dyn Fn() -> bool,
        meet: impl AsyncFn(WebConn) + Clone + 'static,
    ) {
        let there = DeviceKey::from_secret(self.key).member_key();
        let dial = move |node: &Node| {
            let (node, meet) = (node.clone(), meet.clone());
            spawn_local(async move {
                if let Ok(conn) = node.connect(there).await {
                    meet(conn).await;
                }
            });
        };
        let own = || DeviceKey::generate().secret();
        self.stay(own, over, &NodeUse::Look(Box::new(dial))).await;
    }
}

enum NodeUse {
    Wait(Box<dyn Fn(Incoming)>),
    Look(Box<dyn Fn(&Node)>),
}

impl NodeUse {
    /// A short step; returns when the next dial is due.
    async fn turn(&self, node: &Node, next: Instant) -> Instant {
        const STEP: Duration = Duration::from_millis(100);
        match self {
            Self::Wait(take) => {
                match timeout(STEP, node.incoming()).await {
                    Ok(Some(incoming)) => take(incoming),
                    // Closed meanwhile.
                    Ok(None) => sleep(STEP).await,
                    Err(_) => {}
                }
                next
            }
            Self::Look(dial) => {
                let due = Instant::now() >= next;
                if due {
                    dial(node);
                }
                sleep(STEP).await;
                if due {
                    Instant::now() + Duration::from_secs(3)
                } else {
                    next
                }
            }
        }
    }
}
