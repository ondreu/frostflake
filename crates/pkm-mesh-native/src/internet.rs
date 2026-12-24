//! The path beyond the local network, as the running service sees it. The
//! service knows only this interface; `pkm-mesh-iroh` implements it, so the
//! tools and platforms without that path do not carry it.

use std::sync::Arc;

use pkm_mesh::{MemberKey, session::Conn};

use crate::relay::RelayLink;

/// How this device stands with its relay.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RelayState {
    Connecting,
    Connected,
    /// The relay answered and does not accept this device's token.
    Refused,
    /// The relay did not answer, or not as a relay.
    Unreachable,
}

/// One session's connection to another device.
pub trait InternetConn: Conn + Send {
    /// Ends the connection once the peer has read everything (or after a
    /// short wait, when it no longer does).
    fn finish(self: Box<Self>);
}

/// Reaches devices by their key.
pub trait Internet: Send + Sync {
    /// Waits for the next device that connects; `None` once closed.
    fn accept(&self) -> Option<Box<dyn InternetConn>>;
    /// Dials a device; gives up after a few seconds.
    fn connect(&self, device: MemberKey) -> Result<Box<dyn InternetConn>, String>;
    fn relay(&self) -> RelayState;
    /// Ends every connection; waiting calls return.
    fn close(&self);
}

/// Opens the path with this device's secret key.
pub type OpenInternet<'a> = &'a dyn Fn([u8; 32]) -> Result<Arc<dyn Internet>, String>;

/// Opens a path that goes through `relay` and nowhere else, under a key
/// made for it: how two devices that are not in one group yet can meet.
pub type OpenMeeting =
    Arc<dyn Fn(&RelayLink, [u8; 32]) -> Result<Arc<dyn Internet>, String> + Send + Sync>;
