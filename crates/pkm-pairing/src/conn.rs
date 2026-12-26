//! A connection that carries whole messages, in order.

/// The largest message a peer may announce before its proof verifies
/// (`PRE_AUTH_CAP`). Hello and Proof are fixed-size; a Pake frame is
/// small; OPS is the only pre-auth-adjacent message with variable size,
/// and it is verified only after the proof — so this delta only covers
/// Hello/Proof/PAKE: 64 KiB is far above them (each is under a KiB) and
/// far below anything worth buffering for a stranger.
pub const PRE_AUTH_CAP: u64 = 64 * 1024;
/// The largest message a peer may announce once its proof has verified but
/// before both sides agree that it is a member (`ROSTER_CAP`). Anybody can
/// prove a key of their own, so until then only the membership operations
/// are let through: a few hundred bytes each, thousands of them.
pub const ROSTER_CAP: u64 = 4 * 1024 * 1024;
/// The largest message a member may announce
/// (`AUTH_CAP`). History moves in rounds capped by entry content (see
/// `pkm_mesh::session::MAX_HISTORY_CHUNK`), but one oversized entry
/// always moves whole, so the round cap bounds *sender-selected*
/// rounds, not the wire message: the wire cap must sit above the
/// largest legitimate round (round content plus per-entry framing and
/// the frontier echo) yet far below the old 4 GiB announce-and-buffer
/// bound. 128 MiB leaves wide headroom over the 4 MiB round while
/// keeping a proved peer's worst-case buffering two orders below
/// stream-everything.
pub const AUTH_CAP: u64 = 128 * 1024 * 1024;

/// A connection that carries whole messages, in order.
pub trait Conn {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()>;
    fn recv(&mut self) -> std::io::Result<Vec<u8>>;
    /// Raises the announce cap applied by subsequent [`recv`] calls
    /// from [`PRE_AUTH_CAP`] to [`ROSTER_CAP`]. The session calls this
    /// only after the peer's proof over this connection's binding
    /// verifies.
    fn proved(&mut self) {}
    /// Raises the cap to [`AUTH_CAP`]. The session calls this only after
    /// both sides said that the other is a member; transports without a phase gate keep the default
    /// no-op (their `recv` already enforces [`AUTH_CAP`]).
    fn authenticate(&mut self) {}
    /// A value both ends of this connection share and nobody else can
    /// choose (for example the TLS or Noise handshake hash), so a proof
    /// made for one connection is useless on another.
    fn binding(&self) -> [u8; 32];
    /// Whether the connection currently runs through a relay (for the
    /// device map); transports without relays keep the default.
    fn through_relay(&self) -> bool {
        false
    }
    /// How long the peer may stay silent before a send or a receive fails.
    /// Pairing asks for seconds, so a device that fell asleep is noticed;
    /// transports without a clock keep the default.
    fn patience(&mut self, _limit: std::time::Duration) {}
}

/// The same connection where nobody may wait on the thread: a browser runs
/// everything on one, and the answer arrives only once it is free. What is
/// said over a connection is written against this form, so there is one
/// protocol; [`Blocking`] runs it over a [`Conn`].
#[allow(async_fn_in_trait)]
pub trait AsyncConn {
    async fn send(&mut self, message: &[u8]) -> std::io::Result<()>;
    async fn recv(&mut self) -> std::io::Result<Vec<u8>>;
    /// See [`Conn::proved`].
    fn proved(&mut self);
    /// See [`Conn::authenticate`].
    fn authenticate(&mut self);
    /// See [`Conn::binding`].
    fn binding(&self) -> [u8; 32];
    /// See [`Conn::patience`].
    fn patience(&mut self, limit: std::time::Duration);
    /// Lets `time` pass between two questions.
    async fn pause(&mut self, time: std::time::Duration);
}

/// A blocking connection in the form the protocol is written against. None
/// of its calls is ever pending; see [`at_once`].
pub struct Blocking<'a>(pub &'a mut dyn Conn);

impl AsyncConn for Blocking<'_> {
    async fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.0.send(message)
    }
    async fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        self.0.recv()
    }
    fn proved(&mut self) {
        self.0.proved();
    }
    fn authenticate(&mut self) {
        self.0.authenticate();
    }
    fn binding(&self) -> [u8; 32] {
        self.0.binding()
    }
    fn patience(&mut self, limit: std::time::Duration) {
        self.0.patience(limit);
    }
    async fn pause(&mut self, time: std::time::Duration) {
        std::thread::sleep(time);
    }
}

/// Runs a future that only waits by blocking, as one over [`Blocking`] does.
///
/// # Panics
///
/// When the future is pending after all: nothing would ever wake it.
pub fn at_once<T>(future: impl Future<Output = T>) -> T {
    let mut context = std::task::Context::from_waker(std::task::Waker::noop());
    match std::pin::pin!(future).poll(&mut context) {
        std::task::Poll::Ready(value) => value,
        std::task::Poll::Pending => panic!("a blocking connection was left pending"),
    }
}
