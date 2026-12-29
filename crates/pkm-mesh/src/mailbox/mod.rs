//! The user's own sync server as a mailbox: devices that are never on at the
//! same time leave each other their log entries there, sealed
//! (docs/p2p.md, "The user's own server as a mailbox"; keys and messages in
//! docs/crypto.md 4.13).
//!
//! The host has an implementation of [`Post`] and runs, once a round:
//! [`Mailbox::fetch`] on a copy of the device, merges that copy back and saves,
//! then [`Mailbox::send`] on a new copy. Saving in between is a rule and not a
//! detail: `send` tells the others how far this device has come, and they
//! delete by it.

use std::collections::BTreeSet;

use crate::MemberKey;

mod client;
mod round;
mod seal;

pub use client::{Address, Post, Request};
pub use round::{Fetched, Mailbox, Sent};
pub use seal::{BoxId, MAX_SEALED, PIECE, box_id, login_message};

/// Who is a member at this moment, whatever the copy of the device that is
/// being sent from says.
pub trait Gate {
    /// While it lives, no member is removed.
    type Held;
    /// Whether exactly these are the members now. A host that cannot tell
    /// says no.
    fn still(&self, members: &BTreeSet<MemberKey>) -> bool;
    /// Waits for a removal that is being made, and holds the next one back
    /// until the result is dropped *and* the requests sent meanwhile have
    /// ended. `None` when this device stops.
    #[allow(async_fn_in_trait)]
    async fn hold(&self) -> Option<Self::Held>;
}

/// Why a round with the mailbox stopped. What it did before is kept.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MailboxError {
    /// The server did not answer.
    Offline(String),
    /// What answers there is not a sync server that has mailboxes.
    NotAServer,
    /// The server does not know this group.
    Gone,
    /// The server does not let this device in.
    Refused,
    /// The code is wrong, was used, or is too old.
    WrongCode,
    /// Too many tries; again in a minute.
    TooMany,
    /// The box, or the server's disk, has no room left.
    Full,
    /// Another device changed the key list at this moment: the next round
    /// goes on from there.
    Overtaken,
    /// This device is no member of the group.
    NotAMember,
    /// The membership changed while a round ran: the next one starts from it.
    MembersChanged,
    /// The group's membership, or this device's word, is longer than the box
    /// takes.
    TooLong,
    /// This device could not save what it took.
    Local,
    /// The server answered something else.
    Unexpected(u16),
}

impl std::fmt::Display for MailboxError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Offline(why) => write!(f, "the server did not answer: {why}"),
            other => write!(f, "{other:?}"),
        }
    }
}

impl MailboxError {
    /// Its name in the app's texts.
    pub fn code(&self) -> &'static str {
        match self {
            Self::Offline(_) => "offline",
            Self::NotAServer => "not_a_server",
            Self::Gone => "gone",
            Self::Refused => "refused",
            Self::WrongCode => "wrong_code",
            Self::TooMany => "too_many",
            Self::Full => "full",
            Self::NotAMember => "not_a_member",
            Self::Overtaken | Self::MembersChanged => "busy",
            Self::TooLong => "too_long",
            Self::Local => "save",
            Self::Unexpected(_) => "server_error",
        }
    }
}
