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
//!
//! A guest may also come through a link ([`crate::link`]), to the whole vault
//! or to some notes. Its grant names the link and counts only while the link
//! does.

use std::{cell::Cell, collections::BTreeMap, sync::Arc, time::Duration};

use pkm_core::paths::path_key;
use pkm_pairing::AsyncConn;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{
    Device, Hash,
    disk::{Applied, AsyncDisk, stays_here},
    link::{Asking, KeptLink, Link, LinkView, MOST_GUESTS, MOST_LINKS, Scope},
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
/// How many private sessions a device keeps. The guests of links have room of
/// their own ([`MOST_GUESTS`]): whoever holds one takes none of it.
const MOST: usize = 200;
/// How long an end is remembered after the grant would have been over by
/// itself: the clocks of two devices differ.
const REMEMBER: u64 = 24 * 60 * 60;

const GRANT: &[u8] = b"pkm-mesh guest grant 2\0";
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
    /// The link it came through. It counts only while that one does.
    pub link: Option<MemberKey>,
    pub granter: MemberKey,
    pub signature: [u8; 64],
}

/// The end of a guest before its time, by a member or by the guest itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct End {
    pub by: MemberKey,
    pub signature: [u8; 64],
}

pub(crate) fn signed(key: &MemberKey, message: &[u8], signature: &[u8; 64]) -> bool {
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
        Self::through(signer, vault, guest, name, terms, None, now)
    }

    /// A grant for somebody who came through a link.
    pub(crate) fn through(
        signer: &dyn Signer,
        vault: &OpId,
        guest: MemberKey,
        name: &str,
        terms: Terms,
        link: Option<MemberKey>,
        now: u64,
    ) -> Self {
        let mut grant = Self {
            guest,
            name: name.to_owned(),
            issued: now,
            expires: now.saturating_add(terms.lasts.min(LONGEST)),
            read_only: terms.read_only,
            link,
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
        out.push(u8::from(self.link.is_some()));
        out.extend(self.link.iter().flat_map(|link| link.0));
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
            link: match reader.u8()? {
                0 => None,
                1 => Some(reader.key()?),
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

    fn put(end: Option<&Self>, out: &mut Vec<u8>) {
        out.push(u8::from(end.is_some()));
        if let Some(end) = end {
            out.extend(end.by.0);
            out.extend(end.signature);
        }
    }

    fn read(reader: &mut Reader<'_>) -> Option<Option<Self>> {
        Some(match reader.u8()? {
            0 => None,
            1 => Some(Self {
                by: reader.key()?,
                signature: reader.take(64)?.try_into().ok()?,
            }),
            _ => return None,
        })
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
    /// The link whose notes are all it gets. `None`: the whole vault.
    pub only: Option<MemberKey>,
}

struct Kept {
    grant: Grant,
    end: Option<End>,
    /// When it last asked here for something. Not saved.
    seen: Cell<u64>,
}

impl Kept {
    fn new(grant: Grant, end: Option<End>) -> Self {
        let seen = Cell::new(grant.issued);
        Self { grant, end, seen }
    }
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

/// The grants, links and ends a device knows of. Saved beside the device, never in
/// the vault.
#[derive(Default)]
pub struct Guests {
    kept: BTreeMap<MemberKey, Kept>,
    links: BTreeMap<MemberKey, KeptLink>,
    /// No grant or link from before this counts. Set when what was saved could not be
    /// read: an end may have been in it.
    not_before: u64,
}

impl Guests {
    /// Lets a guest in. The caller saves before the guest hears of it.
    pub fn grant(&mut self, grant: Grant, now: u64) -> bool {
        self.forget(now);
        // Never over one that is known: its end would be forgotten.
        if self.kept.contains_key(&grant.guest) || !self.has_room(&grant) {
            return false;
        }
        self.keep(grant, now);
        true
    }

    /// Takes a grant that a guest itself shows. Returns whether it is new.
    pub fn shown(&mut self, vault: &OpId, grant: &Grant, now: u64) -> bool {
        // It is here, so it does not give way to one that is not.
        self.take(vault, grant, now, now)
    }

    /// Takes a grant that another member tells of. Returns whether it is new.
    pub fn learn(&mut self, vault: &OpId, grant: &Grant, now: u64) -> bool {
        self.take(vault, grant, grant.issued, now)
    }

    fn take(&mut self, vault: &OpId, grant: &Grant, seen: u64, now: u64) -> bool {
        if self.kept.contains_key(&grant.guest) || !self.has_room(grant) {
            return false;
        }
        if now >= grant.expires.saturating_add(REMEMBER) || !grant.holds(vault) {
            return false;
        }
        self.keep(grant.clone(), seen);
        self.kept.contains_key(&grant.guest)
    }

    fn of_link(&self, link: Option<MemberKey>) -> impl Iterator<Item = &Kept> {
        let kept = self.kept.values();
        kept.filter(move |kept| kept.grant.link == link)
    }

    fn has_room(&self, grant: &Grant) -> bool {
        match &grant.link {
            None => self.of_link(None).count() < MOST,
            Some(link) => self.links.contains_key(link),
        }
    }

    /// Of a link's guests only so many are kept: who was not here for the
    /// longest time gives way. One that comes back shows its grant again,
    /// which is real.
    fn keep(&mut self, grant: Grant, seen: u64) {
        let link = grant.link;
        let kept = Kept::new(grant, None);
        kept.seen.set(seen);
        self.kept.insert(kept.grant.guest, kept);
        if link.is_none() {
            return;
        }
        let last = |kept: &Kept| (kept.seen.get(), kept.grant.guest);
        while self.of_link(link).count() > MOST_GUESTS {
            let oldest = self.of_link(link).map(last).min();
            self.kept.remove(&oldest.expect("there are some").1);
        }
    }

    /// Ends a guest or a link for good: no later word lets it in again.
    /// `member` says who may end one, beside a guest itself. Returns whether
    /// that is new.
    pub fn end(
        &mut self,
        vault: &OpId,
        whom: &MemberKey,
        end: &End,
        member: &dyn Fn(&MemberKey) -> bool,
    ) -> bool {
        let (kept, may) = if let Some(kept) = self.kept.get_mut(whom) {
            (
                &mut kept.end,
                end.by == *whom || end.by == kept.grant.granter,
            )
        } else if let Some(kept) = self.links.get_mut(whom) {
            // Not by the key of the link: everybody who has it holds that.
            (&mut kept.end, end.by == kept.link.maker)
        } else {
            return false;
        };
        if kept.is_some()
            || !(may || member(&end.by))
            || !signed(&end.by, &End::message(vault, whom), &end.signature)
        {
            return false;
        }
        *kept = Some(end.clone());
        true
    }

    /// Whether the guest gets an answer now, when it asks for one.
    pub fn standing(
        &self,
        guest: &MemberKey,
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
    ) -> Result<Standing, Why> {
        if let Some(kept) = self.kept.get(guest) {
            kept.seen.set(now);
        }
        self.stands(guest, now, member)
    }

    fn stands(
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
        let link = match &kept.grant.link {
            Some(link) => Some(self.link(link, now, member)?),
            None => None,
        };
        Ok(Standing {
            // Never more than a grant can give, whatever the clock says.
            left: (kept.grant.expires - now).min(kept.grant.expires - kept.grant.issued),
            read_only: kept.grant.read_only || link.is_some_and(|link| link.read_only),
            only: link
                .filter(|link| matches!(link.scope, Scope::Notes { .. }))
                .map(|link| link.id),
        })
    }

    /// The link `id`, while it lets anybody in.
    pub fn link(
        &self,
        id: &MemberKey,
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
    ) -> Result<&Link, Why> {
        let kept = self.links.get(id).ok_or(Why::Unknown)?;
        if kept.end.is_some() {
            return Err(Why::Ended);
        }
        if now >= kept.link.expires {
            return Err(Why::Expired);
        }
        if !member(&kept.link.maker) || kept.link.issued < self.not_before {
            return Err(Why::Unknown);
        }
        Ok(&kept.link)
    }

    /// The links that let somebody in now, the newest first. `me` is this
    /// device, `asking` who waits for its user.
    pub fn links(
        &self,
        me: &MemberKey,
        asking: &Asking,
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
        here: &dyn Fn(&MemberKey) -> bool,
    ) -> Vec<LinkView> {
        let live = self.links.values();
        let live = live.filter(|kept| self.link(&kept.link.id, now, member).is_ok());
        let mut views: Vec<LinkView> = live
            .map(|kept| {
                let guests = self.view(Some(kept.link.id), now, member, here);
                kept.view(guests, me, asking)
            })
            .collect();
        views.sort_by_key(|view| std::cmp::Reverse(view.issued));
        views
    }

    /// Keeps a link that was made here. The caller saves before it is shown.
    pub fn add_link(&mut self, link: Link, verifier: Option<[u8; 32]>, now: u64) -> bool {
        self.forget(now);
        if self.links.len() >= MOST_LINKS {
            return false;
        }
        self.links.insert(link.id, KeptLink::new(link, verifier));
        true
    }

    /// A link that could not be saved: nobody has heard of it.
    pub fn drop_link(&mut self, id: &MemberKey) {
        self.links.remove(id);
    }

    /// Takes back a grant that could not be saved: the guest has not heard.
    pub(crate) fn take_back(&mut self, guest: &MemberKey) {
        self.kept.remove(guest);
    }

    pub(crate) fn kept_link(&mut self, id: &MemberKey) -> Option<&mut KeptLink> {
        self.links.get_mut(id)
    }

    pub(crate) fn link_records(&self) -> impl Iterator<Item = &Link> {
        self.links.values().map(|kept| &kept.link)
    }

    /// When the last guests of a link came, if it has all it may have.
    pub(crate) fn crowd(&self, link: &MemberKey) -> Option<u64> {
        let came = || self.of_link(Some(*link)).map(|kept| kept.grant.issued);
        (came().count() >= MOST_GUESTS)
            .then(|| came().min())
            .flatten()
    }

    /// The private sessions that are open now, the newest first. `here` says
    /// which are connected to this device.
    pub fn views(
        &self,
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
        here: &dyn Fn(&MemberKey) -> bool,
    ) -> Vec<GuestView> {
        self.view(None, now, member, here)
    }

    fn view(
        &self,
        link: Option<MemberKey>,
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
        here: &dyn Fn(&MemberKey) -> bool,
    ) -> Vec<GuestView> {
        let mut views: Vec<GuestView> = self
            .of_link(link)
            .filter(|kept| self.stands(&kept.grant.guest, now, member).is_ok())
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

    /// The guest or the link with this fingerprint.
    pub fn named(&self, fingerprint: &str) -> Option<MemberKey> {
        let mut named = self
            .kept
            .keys()
            .chain(self.links.keys())
            .filter(|key| key.hex()[..16] == *fingerprint);
        let first = named.next().copied()?;
        named.next().is_none().then_some(first)
    }

    /// Drops what no device can need any more.
    pub fn forget(&mut self, now: u64) {
        self.kept
            .retain(|_, kept| now < kept.grant.expires.saturating_add(REMEMBER));
        self.links
            .retain(|_, kept| now < kept.link.expires.saturating_add(REMEMBER));
        let links = &self.links;
        self.kept.retain(|_, kept| {
            let link = kept.grant.link;
            link.is_none_or(|link| links.contains_key(&link))
        });
    }

    pub fn is_empty(&self) -> bool {
        self.kept.is_empty() && self.links.is_empty()
    }

    /// For saving, and for the other members.
    pub fn to_bytes(&self) -> Vec<u8> {
        let mut out = vec![GUESTS];
        out.extend(self.not_before.to_be_bytes());
        out.extend((self.links.len() as u64).to_be_bytes());
        for kept in self.links.values() {
            kept.put(&mut out);
            End::put(kept.end.as_ref(), &mut out);
        }
        out.extend((self.kept.len() as u64).to_be_bytes());
        for kept in self.kept.values() {
            kept.grant.put(&mut out);
            End::put(kept.end.as_ref(), &mut out);
        }
        out
    }

    /// Changes with what [`share`] tells the other members.
    pub fn mark(&self) -> Hash {
        Hash(Sha256::digest(self.to_bytes()).into())
    }

    /// What was saved here. When it cannot be read, no grant or link from
    /// before `now` counts.
    pub fn from_bytes(bytes: Option<&[u8]>, now: u64) -> Self {
        let Some(bytes) = bytes else {
            return Self::default();
        };
        let Some(records) = records(bytes) else {
            return Self {
                not_before: now.saturating_add(1),
                ..Self::default()
            };
        };
        let kept = records
            .kept
            .into_iter()
            .map(|kept| (kept.grant.guest, kept));
        let links = records.links.into_iter().map(|kept| (kept.link.id, kept));
        Self {
            kept: kept.collect(),
            links: links.collect(),
            not_before: records.not_before,
        }
    }

    /// Takes over what another member knows. Returns whether that was news.
    fn merge(
        &mut self,
        vault: &OpId,
        bytes: &[u8],
        now: u64,
        member: &dyn Fn(&MemberKey) -> bool,
    ) -> Option<bool> {
        let records = records(bytes)?;
        let mut news = false;
        // The links first: a guest of an unknown one is not taken.
        for kept in records.links {
            let (id, end) = (kept.link.id, kept.end.clone());
            if !self.links.contains_key(&id)
                && self.links.len() < MOST_LINKS
                && now < kept.link.expires.saturating_add(REMEMBER)
                && kept.holds(vault)
            {
                // How often somebody guessed is each device's own count.
                let verifier = kept.verifier;
                self.links.insert(id, KeptLink::new(kept.link, verifier));
                news = true;
            }
            if let Some(end) = end {
                news |= self.end(vault, &id, &end, member);
            }
        }
        for kept in records.kept {
            news |= self.learn(vault, &kept.grant, now);
            if let Some(end) = kept.end {
                news |= self.end(vault, &kept.grant.guest, &end, member);
            }
        }
        Some(news)
    }
}

struct Records {
    not_before: u64,
    links: Vec<KeptLink>,
    kept: Vec<Kept>,
}

fn records(bytes: &[u8]) -> Option<Records> {
    let mut reader = Reader(bytes);
    (reader.u8()? == GUESTS).then_some(())?;
    let not_before = reader.u64()?;
    let count = reader.count()?;
    (count <= MOST_LINKS).then_some(())?;
    let mut links = Vec::with_capacity(count);
    for _ in 0..count {
        let mut link = KeptLink::read(&mut reader)?;
        link.end = End::read(&mut reader)?;
        links.push(link);
    }
    let count = reader.count()?;
    (count <= MOST + MOST_LINKS * MOST_GUESTS).then_some(())?;
    let mut kept = Vec::with_capacity(count);
    for _ in 0..count {
        let grant = Grant::read(&mut reader)?;
        let end = End::read(&mut reader)?;
        kept.push(Kept::new(grant, end));
    }
    reader.0.is_empty().then_some(Records {
        not_before,
        links,
        kept,
    })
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
    /// The note that a link is about.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub first: bool,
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
                first: false,
            };
            (path.to_owned(), file)
        })
        .collect()
}

/// What each guest sees of a folder: all of it, or the notes of its link.
#[derive(Default)]
pub struct Shelf {
    whole: Arc<Listing>,
    of: BTreeMap<MemberKey, Arc<Listing>>,
}

impl Shelf {
    /// Takes the folder as it is now. What did not change stays the same
    /// `Arc`.
    pub fn set(&mut self, guests: &Guests, device: &Device, applied: &Applied) {
        let whole = listing(device, applied);
        let mut of = BTreeMap::new();
        for link in guests.link_records() {
            let Scope::Notes { .. } = link.scope else {
                continue;
            };
            let now = link.notes(&whole, device, applied);
            let before = self.of.remove(&link.id);
            let same = before.filter(|before| **before == now);
            of.insert(link.id, same.unwrap_or_else(|| Arc::new(now)));
        }
        self.of = of;
        if *self.whole != whole {
            self.whole = Arc::new(whole);
        }
    }

    /// What a guest that stands so sees. Nothing, when its link is not known.
    pub fn of(&self, standing: &Standing) -> Arc<Listing> {
        match &standing.only {
            None => Arc::clone(&self.whole),
            Some(link) => self.of.get(link).cloned().unwrap_or_default(),
        }
    }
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

pub(crate) const ASK: u8 = 1;
const REPLY: u8 = 2;
pub(crate) const PROVE: u8 = 3;
const ENTRY: u8 = 4;
const GUESTS: u8 = 12;

pub(crate) fn message(tag: u8, head: &impl Serialize, bytes: &[u8]) -> Vec<u8> {
    let head = serde_json::to_vec(head).expect("plain data");
    let mut out = Vec::with_capacity(9 + head.len() + bytes.len());
    out.push(tag);
    put_bytes(&mut out, &head);
    out.extend_from_slice(bytes);
    out
}

pub(crate) fn parse<T: for<'a> Deserialize<'a>>(
    tag: u8,
    message: &[u8],
) -> Result<(T, &[u8]), SessionError> {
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
    /// The files as they are now, for a guest that stands so
    /// ([`Shelf::of`]): the same `Arc` while nothing changed.
    fn files(&self, standing: &Standing) -> Arc<Listing>;
    /// Takes the folder as it is now into the device and into the list.
    async fn refresh(&self);
    /// The bytes of a file that syncs; `None` when there is none.
    async fn read(&self, path: &str) -> Option<Vec<u8>>;
    /// Makes a change with [`make`], takes it into the device, saves it and
    /// tells the others.
    async fn change(&self, guest: &MemberKey, change: &Change, bytes: Vec<u8>) -> Reply;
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
                Ask::Read { path } => read(desk, &standing, &path).await,
                Ask::Many { paths } => many(desk, &standing, &paths).await,
                Ask::Change(_) if standing.read_only => (refused(NotDone::ReadOnly), Vec::new()),
                Ask::Change(_) if bytes.len() > MAX_FILE => {
                    (refused(NotDone::TooLarge), Vec::new())
                }
                Ask::Change(change) => {
                    let bytes = bytes.to_vec();
                    (desk.change(&guest, &change, bytes).await, Vec::new())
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

async fn read(desk: &impl Desk, standing: &Standing, path: &str) -> (Reply, Vec<u8>) {
    for _ in 0..3 {
        let (reply, bytes, listed) = read_once(desk, standing, path).await;
        // A guest of some notes gets what the list speaks of and nothing
        // else: the file may be another note by now, under the same name.
        match &reply {
            Reply::File { revision } if standing.only.is_some() && *revision != listed => {
                desk.refresh().await;
            }
            _ => return (reply, bytes),
        }
    }
    (refused(NotDone::Failed), Vec::new())
}

async fn read_once(desk: &impl Desk, standing: &Standing, path: &str) -> (Reply, Vec<u8>, String) {
    let without = |reply| (reply, Vec::new(), String::new());
    // Only what is in the list: a file that is there and does not sync, or is
    // not shared, stays unknown to the guest.
    let Some(file) = desk.files(standing).get(path).cloned() else {
        return without(Reply::Missing);
    };
    if file.size.is_some_and(|size| size > MAX_FILE as u64) {
        return without(refused(NotDone::TooLarge));
    }
    match desk.read(path).await {
        None => without(Reply::Missing),
        Some(bytes) if bytes.len() > MAX_FILE => without(refused(NotDone::TooLarge)),
        Some(bytes) => {
            let revision = pkm_core::Revision::of(&bytes).to_string();
            (Reply::File { revision }, bytes, file.revision)
        }
    }
}

async fn many(desk: &impl Desk, standing: &Standing, paths: &[String]) -> (Reply, Vec<u8>) {
    let (mut files, mut bodies) = (Vec::new(), Vec::new());
    let mut asked = 0;
    for path in paths {
        if bodies.len() >= MANY_BYTES {
            break;
        }
        asked += 1;
        if let (Reply::File { revision }, body) = read(desk, standing, path).await {
            files.push(File {
                path: path.clone(),
                revision,
                size: Some(body.len() as u64),
                first: false,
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
        let now = desk.files(&standing);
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

/// Makes the change of a guest that stands so. A guest of some notes changes
/// the text of these and nothing else, and every other change gets the same
/// answer, whether or not there is such a file. For such a guest the caller
/// has just reconciled, so that `files` is what the folder holds.
pub async fn make<D: AsyncDisk>(
    disk: &D,
    files: &Listing,
    standing: &Standing,
    change: &Change,
    bytes: &[u8],
) -> Reply {
    if standing.read_only {
        return refused(NotDone::ReadOnly);
    }
    if standing.only.is_none() {
        return apply(disk, files, change, bytes).await;
    }
    let Change::Write {
        path,
        expected: Some(expected),
    } = change
    else {
        return refused(NotDone::NotForGuests);
    };
    let Some(file) = files.get(path) else {
        return refused(NotDone::NotForGuests);
    };
    let conflict = Reply::Conflict {
        current: Some(file.revision.clone()),
    };
    if file.revision != *expected && file.revision != disk.revision(bytes) {
        return conflict;
    }
    match apply(disk, files, change, bytes).await {
        // What is there now may be another note: nothing is said of it.
        Reply::Conflict { .. } => conflict,
        reply => reply,
    }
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
