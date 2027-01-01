//! A private session: a browser that works with the vault for some hours and
//! is never one of its devices.
//!
//! A guest has a key of its own, made for the session and kept in memory, and
//! a [`Grant`]: a member's signature over that key, an end and whether it may
//! write. It is in no list of members, so no device takes history from it, it
//! cannot let anybody in or remove anybody, and it holds no key of the vault:
//! there is none to give (a member is known by its own key, and notes travel
//! only over connections between two devices). What ends the session is that
//! nobody serves it any more, and nothing has to be exchanged for new.
//!
//! A guest connects to a member and asks for one thing at a time ([`Ask`]):
//! what files there are, the bytes of one, a change. The member looks at the
//! grant before every answer. Changes are checked against the revision the
//! guest last saw, written to the member's own folder, and go on to the
//! others as that device's changes.
//!
//! Grants and [`End`]s travel between the members after each session
//! ([`share`]), so that "End now" on one device counts on the others. A
//! member that has not heard of a grant takes it from the guest itself; the
//! signature says that it is real. One that was away has not heard of an end
//! either: that is what the hours are for.

use std::{collections::BTreeMap, sync::Arc, time::Duration};

use pkm_core::paths::path_key;
use pkm_pairing::AsyncConn;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    Device, Hash,
    disk::{Applied, AsyncDisk, stays_here},
    membership::{MemberKey, OpId, Signer},
    session::{HELLO_GUEST, SessionError, exchange},
    store::{Reader, put_bytes},
};

/// The longest a grant may last, in seconds, whatever it says.
pub const LONGEST: u64 = 24 * 60 * 60;
/// The largest file a guest gets or sends.
pub const MAX_FILE: usize = 64 * 1024 * 1024;
/// About how much one answer to [`Ask::Many`] holds.
pub const MANY_BYTES: usize = 2 * 1024 * 1024;
/// How long a member waits for something to tell a guest that watches.
pub const WATCH: Duration = Duration::from_secs(20);
/// How often it looks meanwhile.
const LOOK: Duration = Duration::from_millis(250);
/// How long a guest may be silent. It says something more often than that.
pub const PATIENCE: Duration = Duration::from_secs(60);
/// How many grants a device keeps.
const MOST: usize = 200;
/// How long an end is remembered after the grant would have been over by
/// itself: the clocks of two devices differ.
const REMEMBER: u64 = 24 * 60 * 60;

const GRANT: &[u8] = b"pkm-mesh guest grant 1\0";
const END: &[u8] = b"pkm-mesh guest end 1\0";
const PROOF: &[u8] = b"pkm-mesh guest session 1\0";

// --- the grant ------------------------------------------------------------

/// What the user chose when they let a guest in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Terms {
    /// Seconds.
    pub lasts: u64,
    pub read_only: bool,
}

impl Default for Terms {
    fn default() -> Self {
        Self {
            lasts: 8 * 60 * 60,
            read_only: false,
        }
    }
}

/// A member's word that a guest may use the vault.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Grant {
    pub guest: MemberKey,
    pub name: String,
    /// Seconds since the Unix epoch.
    pub issued: u64,
    pub expires: u64,
    pub read_only: bool,
    pub granter: MemberKey,
    pub signature: [u8; 64],
}

/// The end of a guest before its time, by a member or by the guest itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct End {
    pub by: MemberKey,
    pub signature: [u8; 64],
}

fn signed(key: &MemberKey, message: &[u8], signature: &[u8; 64]) -> bool {
    ed25519_dalek::VerifyingKey::from_bytes(&key.0).is_ok_and(|key| {
        let signature = ed25519_dalek::Signature::from_bytes(signature);
        key.verify_strict(message, &signature).is_ok()
    })
}

impl Grant {
    /// `vault` is the operation that made the group.
    pub fn new(
        signer: &dyn Signer,
        vault: &OpId,
        guest: MemberKey,
        name: &str,
        terms: Terms,
        now: u64,
    ) -> Self {
        let mut grant = Self {
            guest,
            name: name.to_owned(),
            issued: now,
            expires: now.saturating_add(terms.lasts.min(LONGEST)),
            read_only: terms.read_only,
            granter: signer.member_key(),
            signature: [0; 64],
        };
        grant.signature = signer.sign(&grant.message(vault));
        grant
    }

    fn body(&self, out: &mut Vec<u8>) {
        out.extend(self.guest.0);
        put_bytes(out, self.name.as_bytes());
        out.extend(self.issued.to_be_bytes());
        out.extend(self.expires.to_be_bytes());
        out.push(u8::from(self.read_only));
        out.extend(self.granter.0);
    }

    fn message(&self, vault: &OpId) -> Vec<u8> {
        let mut out = GRANT.to_vec();
        out.extend(vault.0);
        self.body(&mut out);
        out
    }

    /// Whether the granter signed it for this vault, and for no longer than
    /// is allowed.
    fn holds(&self, vault: &OpId) -> bool {
        self.expires >= self.issued
            && self.expires - self.issued <= LONGEST
            && pkm_pairing::acceptable(&self.name)
            && signed(&self.granter, &self.message(vault), &self.signature)
    }

    fn put(&self, out: &mut Vec<u8>) {
        self.body(out);
        out.extend(self.signature);
    }

    fn read(reader: &mut Reader<'_>) -> Option<Self> {
        Some(Self {
            guest: reader.key()?,
            name: reader.text()?,
            issued: reader.u64()?,
            expires: reader.u64()?,
            read_only: match reader.u8()? {
                0 => false,
                1 => true,
                _ => return None,
            },
            granter: reader.key()?,
            signature: reader.take(64)?.try_into().ok()?,
        })
    }
}

impl End {
    pub fn new(signer: &dyn Signer, vault: &OpId, guest: &MemberKey) -> Self {
        Self {
            by: signer.member_key(),
            signature: signer.sign(&Self::message(vault, guest)),
        }
    }

    fn message(vault: &OpId, guest: &MemberKey) -> Vec<u8> {
        let mut out = END.to_vec();
        out.extend(vault.0);
        out.extend(guest.0);
        out
    }
}

/// Why a guest gets nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// Ended on a device, or by the guest.
    Ended,
    Expired,
    /// No grant that counts: a forged one, or its granter was removed.
    Unknown,
}

/// How a guest that is let in stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Standing {
    /// Seconds left.
    pub left: u64,
    pub read_only: bool,
}

struct Kept {
    grant: Grant,
    end: Option<End>,
}

/// A guest as the list in Settings shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct GuestView {
    /// The first 16 hex digits of its key, as on both screens.
    pub fingerprint: String,
    pub name: String,
    pub issued: u64,
    pub expires: u64,
    pub read_only: bool,
    /// It asked this device for something just now.
    pub here: bool,
}

/// The grants and ends a device knows of. Saved beside the device, never in
/// the vault.
#[derive(Default)]
pub struct Guests {
    kept: BTreeMap<MemberKey, Kept>,
    /// No grant from before this counts. Set when what was saved could not be
    /// read: an end may have been in it.
    not_before: u64,
}

impl Guests {
    /// Lets a guest in. The caller saves before the guest hears of it.
    pub fn grant(&mut self, grant: Grant, now: u64) -> bool {
        self.forget(now);
        // Never over one that is known: its end would be forgotten.
        if self.kept.len() >= MOST || self.kept.contains_key(&grant.guest) {
            return false;
        }
        self.kept.insert(grant.guest, Kept { grant, end: None });
        true
    }

    /// Takes a grant that somebody else tells of. Returns whether it is new.
    pub fn learn(&mut self, vault: &OpId, grant: &Grant, now: u64) -> bool {
        if self.kept.contains_key(&grant.guest) || self.kept.len() >= MOST {
            return false;
        }
        if now >= grant.expires.saturating_add(REMEMBER) || !grant.holds(vault) {
            return false;
        }
        let kept = Kept {
            grant: grant.clone(),
            end: None,
        };
        self.kept.insert(grant.guest, kept);
        true
    }

    /// Ends a guest for good: no later word lets it in again. `member` says
    /// who may end one, beside itself. Returns whether that is new.
    pub fn end(
        &mut self,
        vault: &OpId,
        guest: &MemberKey,
        end: &End,
        member: &dyn Fn(&MemberKey) -> bool,
    ) -> bool {
        let Some(kept) = self.kept.get_mut(guest) else {
            return false;
        };
        if kept.end.is_some()
            || !(end.by == *guest || end.by == kept.grant.granter || member(&end.by))
            || !signed(&end.by, &End::message(vault, guest), &end.signature)
        {
            return false;
        }
        kept.end = Some(end.clone());
        true
    }

    /// Whether the guest gets an answer now.
    pub fn standing(
        &self,
        guest: &MemberKey,
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
    ) -> Result<Standing, Why> {
        let kept = self.kept.get(guest).ok_or(Why::Unknown)?;
        if kept.end.is_some() {
            return Err(Why::Ended);
        }
        if now >= kept.grant.expires {
            return Err(Why::Expired);
        }
        if !member(&kept.grant.granter) || kept.grant.issued < self.not_before {
            return Err(Why::Unknown);
        }
        Ok(Standing {
            // Never more than a grant can give, whatever the clock says.
            left: (kept.grant.expires - now).min(kept.grant.expires - kept.grant.issued),
            read_only: kept.grant.read_only,
        })
    }

    /// The guests that are let in now, the newest first. `here` says which are
    /// connected to this device.
    pub fn views(
        &self,
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
        here: &dyn Fn(&MemberKey) -> bool,
    ) -> Vec<GuestView> {
        let mut views: Vec<GuestView> = self
            .kept
            .values()
            .filter(|kept| self.standing(&kept.grant.guest, now, member).is_ok())
            .map(|kept| GuestView {
                fingerprint: kept.grant.guest.hex()[..16].to_owned(),
                name: kept.grant.name.clone(),
                issued: kept.grant.issued,
                expires: kept.grant.expires,
                read_only: kept.grant.read_only,
                here: here(&kept.grant.guest),
            })
            .collect();
        views.sort_by_key(|view| std::cmp::Reverse(view.issued));
        views
    }

    /// The guest with this fingerprint.
    pub fn named(&self, fingerprint: &str) -> Option<MemberKey> {
        let mut named = self
            .kept
            .keys()
            .filter(|key| key.hex()[..16] == *fingerprint);
        let first = named.next().copied()?;
        named.next().is_none().then_some(first)
    }

    /// Drops what no device can need any more.
    pub fn forget(&mut self, now: u64) {
        self.kept
            .retain(|_, kept| now < kept.grant.expires.saturating_add(REMEMBER));
    }

    pub fn is_empty(&self) -> bool {
        self.kept.is_empty()
    }

    /// For saving, and for the other members.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = vec![GUESTS];
        out.extend(self.not_before.to_be_bytes());
        out.extend((self.kept.len() as u64).to_be_bytes());
        for kept in self.kept.values() {
            kept.grant.put(&mut out);
            out.push(u8::from(kept.end.is_some()));
            if let Some(end) = &kept.end {
                out.extend(end.by.0);
                out.extend(end.signature);
            }
        }
        out
    }

    /// Changes with what [`share`] tells the other members.
    pub fn mark(&self) -> Hash {
        Hash(Sha256::digest(self.to_bytes()).into())
    }

    /// What was saved here. When it cannot be read, no grant from before
    /// `now` counts.
    pub fn from_bytes(bytes: Option<&[u8]>, now: u64) -> Self {
        let Some(bytes) = bytes else {
            return Self::default();
        };
        let Some((not_before, records)) = records(bytes) else {
            return Self {
                kept: BTreeMap::new(),
                not_before: now.saturating_add(1),
            };
        };
        let kept = records
            .into_iter()
            .map(|(grant, end)| (grant.guest, Kept { grant, end }))
            .collect();
        Self { kept, not_before }
    }

    /// Takes over what another member knows. Returns whether that was news.
    fn merge(
        &mut self,
        vault: &OpId,
        bytes: &[u8],
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
    ) -> Option<bool> {
        let (_, records) = records(bytes)?;
        let mut news = false;
        for (grant, end) in records {
            news |= self.learn(vault, &grant, now);
            if let Some(end) = end {
                news |= self.end(vault, &grant.guest, &end, member);
            }
        }
        Some(news)
    }
}

type Record = (Grant, Option<End>);

fn records(bytes: &[u8]) -> Option<(u64, Vec<Record>)> {
    let mut reader = Reader(bytes);
    (reader.u8()? == GUESTS).then_some(())?;
    let not_before = reader.u64()?;
    let count = reader.count()?;
    (count <= MOST).then_some(())?;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let grant = Grant::read(&mut reader)?;
        let end = match reader.u8()? {
            0 => None,
            1 => Some(End {
                by: reader.key()?,
                signature: reader.take(64)?.try_into().ok()?,
            }),
            _ => return None,
        };
        out.push((grant, end));
    }
    reader.0.is_empty().then_some((not_before, out))
}

/// Two members tell each other of their guests, after a session, on the same
/// connection. `mine` is what this one knows. Returns what the other knows,
/// for [`take`].
pub async fn share(
    conn: &mut impl AsyncConn,
    initiator: bool,
    mine: Vec<u8>,
) -> Result<Vec<u8>, SessionError> {
    exchange(conn, initiator, mine).await
}

/// Takes over what [`share`] brought from a member. Returns whether there was
/// news: the caller saves it, and tells the others.
pub fn take(
    guests: &mut Guests,
    device: &Device,
    theirs: &[u8],
    now: u64,
) -> Result<bool, SessionError> {
    let vault = device.roster.create_op().id();
    // Also one that was removed since: an end always counts.
    let named = device.roster.named();
    guests
        .merge(&vault, theirs, now, &|key| named.contains_key(key))
        .ok_or(SessionError::Protocol)
}

/// What a guest gets when it is let in. No secret is in it: the grant is of
/// use only with the guest's own key.
#[derive(Clone, Debug)]
pub struct Pass {
    /// The operation that made the group.
    pub vault: OpId,
    pub grant: Grant,
    /// Whom it can ask, by name. The one that let it in is the first.
    pub members: Vec<(MemberKey, String)>,
}

impl Pass {
    pub(crate) fn put(&self, out: &mut Vec<u8>) {
        out.extend(self.vault.0);
        self.grant.put(out);
        out.extend((self.members.len() as u64).to_be_bytes());
        for (key, name) in &self.members {
            out.extend(key.0);
            put_bytes(out, name.as_bytes());
        }
    }

    /// `guest` is the key the grant has to be for.
    pub(crate) fn read(mut reader: Reader<'_>, guest: &MemberKey) -> Option<Self> {
        let vault = crate::Hash(reader.take(32)?.try_into().ok()?);
        let grant = Grant::read(&mut reader)?;
        let count = reader.count()?;
        let mut members = Vec::new();
        for _ in 0..count {
            members.push((reader.key()?, reader.text()?));
        }
        let whole = reader.0.is_empty() && grant.guest == *guest && grant.holds(&vault);
        whole.then_some(Self {
            vault,
            grant,
            members,
        })
    }
}

// --- what it may see and change --------------------------------------------

/// Whether a guest gets to know of the file at `path`. The code and settings
/// of another program's plugins often hold keys, and no screen of the app
/// needs them.
pub fn may_read(path: &str) -> bool {
    !stays_here(path) && !under(path, ".obsidian/plugins")
}

/// Whether a guest may change the file at `path`. It may work with notes and
/// with what the app keeps beside them. It may not touch what decides how the
/// other devices act: other programs' settings (a plugin is a program), what
/// syncs, where assistants connect, which agents are cut off and which devices
/// they listen to.
pub fn may_write(path: &str) -> bool {
    let first = path_key(path.split('/').next().unwrap_or_default());
    let hidden_folder = first.starts_with('.') && path.contains('/');
    let ours = first == ".trash" || first == ".frostflake";
    may_read(path)
        && path
            .split('/')
            .all(|part| !matches!(part, "" | "." | "..") && !part.contains(['\\', '\0']))
        && (!hidden_folder || ours)
        && ![
            ".frostflake/sync.json",
            ".frostflake/connections",
            ".frostflake/agents",
            ".frostflake/switches",
            ".frostflake/devices",
        ]
        .iter()
        .any(|kept| under(path, kept))
}

fn under(path: &str, folder: &str) -> bool {
    let path = path_key(path);
    path == folder
        || path
            .strip_prefix(folder)
            .is_some_and(|rest| rest.starts_with('/'))
}

/// A file as a guest sees it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct File {
    pub path: String,
    pub revision: String,
    /// `None` when the member does not know without reading it.
    pub size: Option<u64>,
}

/// The files of a member's folder that a guest sees, by path.
pub type Listing = BTreeMap<String, File>;

/// What the folder showed when it last agreed with the device: only what
/// syncs, so nothing that a device keeps to itself.
pub fn listing(device: &Device, applied: &Applied) -> Listing {
    applied
        .shown()
        .filter(|(path, _, _)| may_read(path))
        .map(|(path, revision, shows)| {
            let size = match shows {
                [one] => device.replica.version_content(one),
                _ => None,
            };
            let file = File {
                path: path.to_owned(),
                revision: revision.to_owned(),
                size: size.map(|bytes| bytes.len() as u64),
            };
            (path.to_owned(), file)
        })
        .collect()
}

// --- what is asked and answered ---------------------------------------------

/// What a guest asks. The bytes of a file go behind it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "ask", rename_all = "snake_case")]
pub enum Ask {
    /// What changed since the last answer on this connection. The first one
    /// has every file; a later one waits until there is something to tell, or
    /// for [`WATCH`].
    Watch,
    /// Nothing: the guest is still here.
    Still,
    Read {
        path: String,
    },
    /// Many files at once, for the search and the links: about
    /// [`MANY_BYTES`] of them.
    Many {
        paths: Vec<String>,
    },
    Change(Change),
    /// The guest ends its session.
    End {
        signature: String,
    },
}

/// A change, checked against what the guest saw. Sent twice, it is made once.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "change", rename_all = "snake_case")]
pub enum Change {
    /// `expected` is `None` for a file that must not be there yet.
    Write {
        path: String,
        expected: Option<String>,
    },
    Rename {
        from: String,
        to: String,
        expected: String,
    },
    Remove {
        path: String,
        expected: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NotDone {
    ReadOnly,
    /// This file is not for guests, or does not sync.
    NotForGuests,
    TooLarge,
    /// The member could not keep it (a full disk, say).
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "reply", rename_all = "snake_case")]
pub enum Reply {
    Files {
        /// Whether `files` is all there is.
        whole: bool,
        files: Vec<File>,
        gone: Vec<String>,
        left: u64,
        read_only: bool,
    },
    Here {
        left: u64,
    },
    /// Its bytes go behind.
    File {
        revision: String,
    },
    /// Their bytes go behind, one after the other. Those that are not there
    /// are left out. `asked` says how many of the paths this answers.
    Many {
        files: Vec<File>,
        asked: usize,
    },
    Missing,
    /// It is in the member's folder and records.
    Done {
        revision: Option<String>,
    },
    /// The file is not what the guest saw. `current` is `None` when there is
    /// none.
    Conflict {
        current: Option<String>,
    },
    Refused {
        why: NotDone,
    },
    /// The session is over. Nothing comes after it.
    Over {
        why: Why,
    },
}

const ASK: u8 = 1;
const REPLY: u8 = 2;
const PROVE: u8 = 3;
const ENTRY: u8 = 4;
const GUESTS: u8 = 11;

fn message(tag: u8, head: &impl Serialize, bytes: &[u8]) -> Vec<u8> {
    let head = serde_json::to_vec(head).expect("plain data");
    let mut out = Vec::with_capacity(9 + head.len() + bytes.len());
    out.push(tag);
    put_bytes(&mut out, &head);
    out.extend_from_slice(bytes);
    out
}

fn parse<T: for<'a> Deserialize<'a>>(tag: u8, message: &[u8]) -> Result<(T, &[u8]), SessionError> {
    let mut reader = Reader(message);
    if reader.u8() != Some(tag) {
        return Err(SessionError::Protocol);
    }
    let count = reader.count().ok_or(SessionError::Protocol)?;
    let (head, bytes) = reader.0.split_at(count);
    let head = serde_json::from_slice(head).map_err(|_| SessionError::Protocol)?;
    Ok((head, bytes))
}

fn proof(binding: &[u8; 32], challenge: &[u8; 32], by: &MemberKey, to: &MemberKey) -> Vec<u8> {
    let mut out = PROOF.to_vec();
    out.extend(binding);
    out.extend(challenge);
    out.extend(by.0);
    out.extend(to.0);
    out
}

// --- the member's side -------------------------------------------------------

/// The member device that guests ask.
#[allow(async_fn_in_trait)]
pub trait Desk {
    fn signer(&self) -> &dyn Signer;
    fn vault(&self) -> OpId;
    /// A guest shows its grant: it may be the first this device hears of it.
    async fn shown(&self, grant: &Grant);
    /// Asked before every answer. Also says that the guest is here.
    fn standing(&self, guest: &MemberKey) -> Result<Standing, Why>;
    /// The files as they are now: the same `Arc` while nothing changed.
    fn files(&self) -> Arc<Listing>;
    /// The bytes of a file that syncs; `None` when there is none.
    async fn read(&self, path: &str) -> Option<Vec<u8>>;
    /// Makes a change with [`apply`], takes it into the device, saves it and
    /// tells the others.
    async fn change(&self, change: &Change, bytes: Vec<u8>) -> Reply;
    /// The guest ends its own session.
    async fn end(&self, guest: &MemberKey, end: End);
    /// Whether this device stops, or takes no more connections of this guest:
    /// it is let go without an answer, and asks another one.
    fn stopping(&self) -> bool;
}

/// Serves one connection of a guest until it goes, or is over.
pub async fn serve(conn: &mut impl AsyncConn, desk: &impl Desk) -> Result<MemberKey, SessionError> {
    conn.patience(PATIENCE);
    let me = desk.signer().member_key();
    let hello = conn.recv().await?;
    let mut reader = Reader(&hello);
    let (vault, guest, challenge) = (|| {
        (reader.u8()? == HELLO_GUEST).then_some(())?;
        let vault = crate::Hash(reader.take(32)?.try_into().ok()?);
        let guest = reader.key()?;
        let challenge: [u8; 32] = reader.take(32)?.try_into().ok()?;
        reader.0.is_empty().then_some((vault, guest, challenge))
    })()
    .ok_or(SessionError::Protocol)?;
    if vault != desk.vault() {
        return Err(SessionError::OtherVault);
    }
    let binding = conn.binding();
    let mine = crate::session::random_challenge();
    let mut answer = vec![PROVE];
    answer.extend(me.0);
    answer.extend(mine);
    answer.extend(
        desk.signer()
            .sign(&proof(&binding, &challenge, &me, &guest)),
    );
    conn.send(&answer).await?;

    let shown = conn.recv().await?;
    let mut reader = Reader(&shown);
    let (signature, grant) = (|| {
        (reader.u8()? == PROVE).then_some(())?;
        let signature: [u8; 64] = reader.take(64)?.try_into().ok()?;
        let grant = Grant::read(&mut reader)?;
        (reader.0.is_empty() && grant.guest == guest).then_some((signature, grant))
    })()
    .ok_or(SessionError::Protocol)?;
    if !signed(&guest, &proof(&binding, &mine, &guest, &me), &signature) {
        return Err(SessionError::BadProof);
    }
    desk.shown(&grant).await;
    if desk.stopping() {
        return Err(SessionError::Io(
            std::io::ErrorKind::ConnectionAborted.into(),
        ));
    }
    let left = match desk.standing(&guest) {
        Ok(standing) => standing.left,
        Err(why) => {
            conn.send(&message(ENTRY, &Reply::Over { why }, &[]))
                .await?;
            return Err(SessionError::NotMember(guest));
        }
    };
    conn.send(&message(ENTRY, &Reply::Here { left }, &[]))
        .await?;
    conn.proved();
    conn.authenticate();

    let mut told: Option<Arc<Listing>> = None;
    loop {
        let asked = conn.recv().await?;
        let (ask, bytes) = parse::<Ask>(ASK, &asked)?;
        let (mut reply, mut body) = match desk.standing(&guest) {
            Err(why) => (Reply::Over { why }, Vec::new()),
            Ok(standing) => match ask {
                Ask::Watch => match watch(conn, desk, &guest, standing, &mut told).await {
                    Some(reply) => (reply, Vec::new()),
                    None => {
                        return Err(SessionError::Io(
                            std::io::ErrorKind::ConnectionAborted.into(),
                        ));
                    }
                },
                Ask::Still => (
                    Reply::Here {
                        left: standing.left,
                    },
                    Vec::new(),
                ),
                Ask::Read { path } => read(desk, &path).await,
                Ask::Many { paths } => many(desk, &paths).await,
                Ask::Change(_) if standing.read_only => (refused(NotDone::ReadOnly), Vec::new()),
                Ask::Change(_) if bytes.len() > MAX_FILE => {
                    (refused(NotDone::TooLarge), Vec::new())
                }
                Ask::Change(change) => {
                    let bytes = bytes.to_vec();
                    (desk.change(&change, bytes).await, Vec::new())
                }
                Ask::End { signature } => {
                    let signature = unhex(&signature).ok_or(SessionError::Protocol)?;
                    if !signed(&guest, &End::message(&vault, &guest), &signature) {
                        return Err(SessionError::Protocol);
                    }
                    let end = End {
                        by: guest,
                        signature,
                    };
                    desk.end(&guest, end).await;
                    (Reply::Over { why: Why::Ended }, Vec::new())
                }
            },
        };
        // It may have ended while the answer was made. What was changed
        // before that is changed, and the guest hears so.
        if matches!(
            reply,
            Reply::File { .. } | Reply::Files { .. } | Reply::Many { .. }
        ) && let Err(why) = desk.standing(&guest)
        {
            (reply, body) = (Reply::Over { why }, Vec::new());
        }
        conn.send(&message(REPLY, &reply, &body)).await?;
        if matches!(reply, Reply::Over { .. }) {
            return Ok(guest);
        }
    }
}

fn refused(why: NotDone) -> Reply {
    Reply::Refused { why }
}

async fn read(desk: &impl Desk, path: &str) -> (Reply, Vec<u8>) {
    // Only what is in the list: a file that is there and does not sync stays
    // unknown to the guest.
    let Some(file) = desk.files().get(path).cloned() else {
        return (Reply::Missing, Vec::new());
    };
    if file.size.is_some_and(|size| size > MAX_FILE as u64) {
        return (refused(NotDone::TooLarge), Vec::new());
    }
    match desk.read(path).await {
        None => (Reply::Missing, Vec::new()),
        Some(bytes) if bytes.len() > MAX_FILE => (refused(NotDone::TooLarge), Vec::new()),
        Some(bytes) => {
            let revision = pkm_core::Revision::of(&bytes).to_string();
            (Reply::File { revision }, bytes)
        }
    }
}

async fn many(desk: &impl Desk, paths: &[String]) -> (Reply, Vec<u8>) {
    let (mut files, mut bodies) = (Vec::new(), Vec::new());
    let mut asked = 0;
    for path in paths {
        if bodies.len() >= MANY_BYTES {
            break;
        }
        asked += 1;
        if let (Reply::File { revision }, body) = read(desk, path).await {
            files.push(File {
                path: path.clone(),
                revision,
                size: Some(body.len() as u64),
            });
            bodies.extend(body);
        }
    }
    (Reply::Many { files, asked }, bodies)
}

async fn watch(
    conn: &mut impl AsyncConn,
    desk: &impl Desk,
    guest: &MemberKey,
    mut standing: Standing,
    told: &mut Option<Arc<Listing>>,
) -> Option<Reply> {
    let mut waited = Duration::ZERO;
    let (now, whole) = loop {
        let now = desk.files();
        let Some(before) = told.as_ref() else {
            break (now, true);
        };
        if !Arc::ptr_eq(before, &now) && **before != *now || waited >= WATCH {
            break (now, false);
        }
        conn.pause(LOOK).await;
        waited += LOOK;
        if desk.stopping() {
            return None;
        }
        standing = match desk.standing(guest) {
            Ok(standing) => standing,
            Err(why) => return Some(Reply::Over { why }),
        };
    };
    let empty = Listing::new();
    let before = told.as_deref().unwrap_or(&empty);
    let files = now
        .values()
        .filter(|file| before.get(&file.path) != Some(file))
        .cloned()
        .collect();
    let gone = before
        .keys()
        .filter(|path| !now.contains_key(*path))
        .cloned()
        .collect();
    *told = Some(now);
    Some(Reply::Files {
        whole,
        files,
        gone,
        left: standing.left,
        read_only: standing.read_only,
    })
}

/// Makes a guest's change in the member's folder, if the file is still what
/// the guest saw. The caller holds the device, so no session writes meanwhile,
/// and reconciles after [`Reply::Done`].
/// `files` is the folder as the device knows it: a new name that differs from
/// one there only in its spelling is the same file on some devices.
pub async fn apply<D: AsyncDisk>(
    disk: &D,
    files: &Listing,
    change: &Change,
    bytes: &[u8],
) -> Reply {
    let spelled_otherwise = |path: &str| {
        let key = path_key(path);
        !files.contains_key(path) && files.keys().any(|other| path_key(other) == key)
    };
    let paths = match change {
        Change::Write { path, .. } | Change::Remove { path, .. } => vec![path.as_str()],
        Change::Rename { from, to, .. } => vec![from.as_str(), to.as_str()],
    };
    if !paths.iter().all(|path| may_write(path)) {
        return refused(NotDone::NotForGuests);
    }
    match disk.kept_apart(&paths).await {
        Ok(apart) if apart.is_empty() => {}
        Ok(_) => return refused(NotDone::NotForGuests),
        Err(_) => return refused(NotDone::Failed),
    }
    let held = async |path: &str| -> Option<(String, Vec<u8>)> {
        let bytes = disk.read(path).await.ok()?;
        Some((disk.revision(&bytes), bytes))
    };
    let revision = async |path: &str| held(path).await.map(|(revision, _)| revision);
    match change {
        Change::Write { path, expected } => {
            let new = disk.revision(bytes);
            let current = revision(path).await;
            if current.as_ref() == Some(&new) {
                return Reply::Done {
                    revision: Some(new),
                };
            }
            if current != *expected || (current.is_none() && spelled_otherwise(path)) {
                return Reply::Conflict { current };
            }
            match disk.write(path, bytes, expected.as_deref()).await {
                Ok(()) => Reply::Done {
                    revision: Some(new),
                },
                Err(_) => failed(revision(path).await, expected.as_deref()),
            }
        }
        Change::Rename { from, to, expected } => {
            let there = revision(to).await;
            let Some((current, bytes)) = held(from).await else {
                return match there {
                    // Asked before, and done.
                    Some(there) if there == *expected => Reply::Done {
                        revision: Some(there),
                    },
                    _ => Reply::Conflict { current: None },
                };
            };
            let respelled = path_key(from) == path_key(to);
            let taken = there.is_some() || spelled_otherwise(to);
            if current != *expected || (taken && !respelled) {
                return Reply::Conflict {
                    current: Some(current),
                };
            }
            if respelled {
                return match disk.rename(from, to, expected).await {
                    Ok(()) => Reply::Done {
                        revision: Some(current),
                    },
                    Err(_) => refused(NotDone::Failed),
                };
            }
            // The new one first: at no moment is there none.
            if disk.write(to, &bytes, None).await.is_err() {
                return refused(NotDone::Failed);
            }
            if disk.delete(from, expected).await.is_err() {
                let _ = disk.delete(to, expected).await;
                return failed(revision(from).await, Some(expected));
            }
            Reply::Done {
                revision: Some(current),
            }
        }
        Change::Remove { path, expected } => match revision(path).await {
            None => Reply::Done { revision: None },
            Some(current) if current != *expected => Reply::Conflict {
                current: Some(current),
            },
            Some(_) => match disk.delete(path, expected).await {
                Ok(()) => Reply::Done { revision: None },
                Err(_) => failed(revision(path).await, Some(expected)),
            },
        },
    }
}

/// A change that did not go through: because the file changed meanwhile, or
/// because the device could not make it.
fn failed(current: Option<String>, expected: Option<&str>) -> Reply {
    if current.as_deref() == expected {
        refused(NotDone::Failed)
    } else {
        Reply::Conflict { current }
    }
}

fn unhex(text: &str) -> Option<[u8; 64]> {
    let bytes = text.as_bytes();
    let mut out = [0; 64];
    (bytes.len() == 128 && text.is_ascii()).then_some(())?;
    for (at, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[at * 2..at * 2 + 2], 16).ok()?;
    }
    Some(out)
}

// --- the guest's side --------------------------------------------------------

/// Goes in at the member `host`. `Ok(Err(_))`: it says that the session is
/// over.
pub async fn enter(
    conn: &mut impl AsyncConn,
    key: &dyn Signer,
    pass: &Pass,
    host: &MemberKey,
) -> Result<Result<(), Why>, SessionError> {
    conn.patience(crate::handshake::PATIENCE);
    let me = key.member_key();
    let challenge = crate::session::random_challenge();
    let mut hello = vec![HELLO_GUEST];
    hello.extend(pass.vault.0);
    hello.extend(me.0);
    hello.extend(challenge);
    conn.send(&hello).await?;
    let answer = conn.recv().await?;
    let mut reader = Reader(&answer);
    let (their_challenge, signature) = (|| {
        (reader.u8()? == PROVE && reader.key()? == *host).then_some(())?;
        let challenge: [u8; 32] = reader.take(32)?.try_into().ok()?;
        let signature: [u8; 64] = reader.take(64)?.try_into().ok()?;
        reader.0.is_empty().then_some((challenge, signature))
    })()
    .ok_or(SessionError::Protocol)?;
    let binding = conn.binding();
    if !signed(host, &proof(&binding, &challenge, host, &me), &signature) {
        return Err(SessionError::BadProof);
    }
    let mut shown = vec![PROVE];
    shown.extend(key.sign(&proof(&binding, &their_challenge, &me, host)));
    pass.grant.put(&mut shown);
    conn.send(&shown).await?;
    let answer = conn.recv().await?;
    let (reply, _) = parse::<Reply>(ENTRY, &answer)?;
    conn.proved();
    conn.authenticate();
    conn.patience(PATIENCE);
    Ok(match reply {
        Reply::Over { why } => Err(why),
        _ => Ok(()),
    })
}

/// Asks for one thing. The bytes belong to [`Reply::File`].
pub async fn ask(
    conn: &mut impl AsyncConn,
    ask: &Ask,
    bytes: &[u8],
) -> Result<(Reply, Vec<u8>), SessionError> {
    conn.send(&message(ASK, ask, bytes)).await?;
    let answer = conn.recv().await?;
    let (reply, bytes) = parse::<Reply>(REPLY, &answer)?;
    if let Reply::File { revision } = &reply
        && pkm_core::Revision::of(bytes).to_string() != *revision
    {
        return Err(SessionError::Protocol);
    }
    Ok((reply, bytes.to_vec()))
}

/// The guest's own word that it is done.
pub fn ending(key: &dyn Signer, vault: &OpId) -> Ask {
    let end = End::new(key, vault, &key.member_key());
    let signature = end.signature.iter().map(|byte| format!("{byte:02x}"));
    Ask::End {
        signature: signature.collect(),
    }
}
