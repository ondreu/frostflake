//! What this device knows about its contacts with the others: when it last
//! completed a session with each, over what, and how much moved. It feeds
//! the device map in Settings (active connections, past ones, relays) and
//! stays in the private state folder; it is never synced, because it
//! describes this device's view of the network.

use std::collections::BTreeMap;

use crate::MemberKey;

/// How a session reached the other device.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Via {
    /// The local network, at an address given or found by discovery.
    Lan,
    /// The internet path (iroh), directly between the devices.
    Internet,
    /// The internet path through the user's relay.
    Relay,
}

impl Via {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lan => "lan",
            Self::Internet => "internet",
            Self::Relay => "relay",
        }
    }
    fn parse(text: &str) -> Option<Self> {
        match text {
            "lan" => Some(Self::Lan),
            "internet" => Some(Self::Internet),
            "relay" => Some(Self::Relay),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Contact {
    /// Seconds since the Unix epoch at the end of the last session.
    pub last: u64,
    pub via: Via,
    pub sessions: u64,
    pub received: u64,
    pub sent: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Contacts(pub BTreeMap<MemberKey, Contact>);

impl Contacts {
    /// One line per device: key, last, sessions, received, sent, via.
    pub fn to_text(&self) -> String {
        self.0
            .iter()
            .map(|(key, contact)| {
                format!(
                    "{} {} {} {} {} {}\n",
                    key.hex(),
                    contact.last,
                    contact.sessions,
                    contact.received,
                    contact.sent,
                    contact.via.as_str()
                )
            })
            .collect()
    }

    /// Reads what `to_text` wrote; lines that do not parse (a torn or
    /// edited file) are skipped: losing a contact only loses history.
    pub fn from_text(text: &str) -> Self {
        let mut out = BTreeMap::new();
        for line in text.lines() {
            let fields: Vec<&str> = line.split(' ').collect();
            let [key, last, sessions, received, sent, via] = fields[..] else {
                continue;
            };
            let (Some(key), Ok(last), Ok(sessions), Ok(received), Ok(sent), Some(via)) = (
                MemberKey::from_hex(key),
                last.parse(),
                sessions.parse(),
                received.parse(),
                sent.parse(),
                Via::parse(via),
            ) else {
                continue;
            };
            out.insert(
                key,
                Contact {
                    last,
                    via,
                    sessions,
                    received,
                    sent,
                },
            );
        }
        Self(out)
    }

    /// Records a completed session with `peer`.
    pub fn record(&mut self, peer: MemberKey, via: Via, received: usize, sent: usize, at: u64) {
        let contact = self.0.entry(peer).or_insert(Contact {
            last: at,
            via,
            sessions: 0,
            received: 0,
            sent: 0,
        });
        contact.last = at;
        contact.via = via;
        contact.sessions += 1;
        contact.received += received as u64;
        contact.sent += sent as u64;
    }
}
