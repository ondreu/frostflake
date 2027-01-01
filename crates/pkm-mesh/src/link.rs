//! Links: a private session ([`crate::guest`]) that somebody starts with an
//! address the user gave them, for the whole vault or for some notes.
//!
//! A [`Link`] is a record beside the grants, signed by the device that made
//! it. Whoever holds its secret knocks at one of the user's devices and, when
//! the link's protection lets them, gets a grant as any guest does, for some
//! hours and never beyond the end of the link. Everything after that is a
//! private session: the same connection, questions, limits and end.
//!
//! - The secret is in the address after the `#`, which no browser sends to a
//!   server. It is made from the key of the device that made the link, so
//!   that device alone can show it again; the other devices know only the
//!   public key that it proves ([`Link::id`]). One that was removed could not
//!   come back through a link.
//! - A password is asked with SPAKE2: who listens, or has the link, or runs
//!   the relay learns nothing to guess against, and each try at a device is
//!   counted there, and saved, before it is answered ([`MOST_WRONG`]).
//! - What a link for some notes shares is settled when it is made: those
//!   files, by the versions they had. A file is followed through edits and new
//!   names, and is lost with its deletion, which the way through the Trash is
//!   too. No text a guest writes adds one.

use std::{collections::BTreeSet, time::Duration};

use argon2::{Algorithm, Argon2, Version};
use pkm_core::paths::path_key;
use pkm_pairing::{AsyncConn, PakeError, PakeHost, PakeJoiner};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::Zeroizing;

use crate::{
    Device, Hash, VersionId,
    disk::Applied,
    guest::{
        self, End, Grant, GuestView, Guests, LONGEST, Listing, PROVE, Pass, Terms, Why, may_read,
        signed,
    },
    in_trash,
    membership::{Argon2Params, DeviceKey, MemberKey, OpId, Signer},
    session::{HELLO_LINK, SessionError, random_challenge},
    store::{Reader, put_bytes},
};

/// The longest a link may last, in seconds, whatever it says.
pub const LONGEST_LINK: u64 = 30 * 24 * 60 * 60;
/// How many links a device keeps, those that ended included.
pub const MOST_LINKS: usize = 100;
/// How many guests of one link a device keeps.
pub const MOST_GUESTS: usize = 20;
/// How many files one link may share.
pub const MOST_FILES: usize = 200;
/// How many wrong passwords, and how many people the user turned away, until
/// a device lets nobody new in through the link.
pub const MOST_WRONG: u8 = 20;
/// The shortest password.
pub const MIN_PASSWORD: usize = 8;
/// How many may wait for the user's answer at a time, for one link.
const MOST_ASKING: usize = 3;
/// How long they wait.
pub const ASKING: Duration = Duration::from_secs(10 * 60);
/// So many new guests in so short a time are no people.
const CROWD: u64 = 60;
/// How many devices an address names. They tell of the others.
const MOST_HOSTS: usize = 4;
/// How often a device says that it still waits for its user.
const BEAT: Duration = Duration::from_secs(2);
const LOOK: Duration = Duration::from_millis(250);

const LINK: &[u8] = b"pkm-mesh link 1\0";
const SECRET: &[u8] = b"pkm-mesh link secret 1\0";
const KEY: &[u8] = b"pkm-mesh link key 1\0";
const SALT: &[u8] = b"pkm-mesh link password 1\0";
const KNOCK: &[u8] = b"pkm-mesh link knock 1\0";
const ADDRESS: u8 = 1;
const WORD: u8 = 5;

fn sha(parts: &[&[u8]]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}

// --- the secret and the address ---------------------------------------------

/// What the address holds. It has no `Debug`, so it cannot be printed by
/// accident.
pub struct Secret(Zeroizing<[u8; 16]>);

impl Secret {
    fn of(device: &DeviceKey, salt: &[u8; 32]) -> Self {
        let device = Zeroizing::new(device.secret());
        let whole = Zeroizing::new(sha(&[SECRET, &device[..], salt]));
        let mut secret = Zeroizing::new([0; 16]);
        secret.copy_from_slice(&whole[..16]);
        Self(secret)
    }

    /// The key that whoever has the secret can prove.
    pub fn key(&self) -> DeviceKey {
        DeviceKey::from_secret(sha(&[KEY, &self.0[..]]))
    }
}

/// The part of an address after its `#`.
pub struct Address {
    pub secret: Secret,
    /// The devices to knock at.
    pub hosts: Vec<MemberKey>,
}

impl Address {
    pub fn text(&self) -> String {
        use base64::Engine;
        let mut bytes = Zeroizing::new(vec![ADDRESS]);
        bytes.extend(&self.secret.0[..]);
        for host in self.hosts.iter().take(MOST_HOSTS) {
            bytes.extend(host.0);
        }
        // A letter that was lost on the way is no wrong link.
        let sum = sha(&[LINK, &bytes]);
        bytes.extend(&sum[..4]);
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(&bytes[..])
    }

    pub fn parse(text: &str) -> Option<Self> {
        use base64::Engine;
        let engine = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let bytes = Zeroizing::new(engine.decode(text.trim()).ok()?);
        let (body, sum) = bytes.split_at_checked(bytes.len().checked_sub(4)?)?;
        (sha(&[LINK, body])[..4] == *sum).then_some(())?;
        let mut reader = Reader(body);
        (reader.u8()? == ADDRESS).then_some(())?;
        let mut secret = Zeroizing::new([0; 16]);
        secret.copy_from_slice(reader.take(16)?);
        let mut hosts = Vec::new();
        while !reader.0.is_empty() {
            hosts.push(reader.key()?);
        }
        let whole = (1..=MOST_HOSTS).contains(&hosts.len());
        whole.then_some(Self {
            secret: Secret(secret),
            hosts,
        })
    }
}

// --- the password -------------------------------------------------------------

/// What a password gives for one link: the devices keep this, not the
/// password.
pub struct Verifier(Zeroizing<[u8; 32]>);

impl Verifier {
    pub fn of(password: &str, link: &MemberKey) -> Self {
        Self::with(password, link, Argon2Params::PRODUCTION)
    }

    #[doc(hidden)]
    pub fn with(password: &str, link: &MemberKey, params: Argon2Params) -> Self {
        let mut slow = Zeroizing::new([0u8; 64]);
        let salt = sha(&[SALT, &link.0]);
        // Spaces at the ends come from copying.
        let password = password.trim().as_bytes();
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params.params())
            .hash_password_into(password, &salt, &mut slow[..])
            .expect("the documented output length fits the buffer");
        Self(Zeroizing::new(sha(&[SALT, &slow[..]])))
    }

    fn code(&self) -> Zeroizing<String> {
        Zeroizing::new(Hash(*self.0).hex())
    }

    fn commit(&self) -> [u8; 32] {
        sha(&[LINK, &self.0[..]])
    }
}

/// Whether a password is long enough for a link.
pub fn good_password(password: &str) -> bool {
    password.trim().chars().count() >= MIN_PASSWORD
}

// --- the record -----------------------------------------------------------------

/// Whom a link lets in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Protection {
    /// Everybody who has it.
    None,
    /// Whom the user says yes to, one by one.
    Confirm,
    Password,
}

/// What a link is for.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Scope {
    Vault,
    /// These files, by the versions they had when it was made.
    Notes {
        /// The note it is about.
        first: BTreeSet<VersionId>,
        /// What comes with it.
        rest: BTreeSet<VersionId>,
        /// How many files these are.
        files: u32,
    },
}

/// Why no link was made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NotMade {
    /// A note is not there, or is not for guests.
    Missing,
    TooManyFiles,
    TooManyLinks,
    /// The password is too short.
    Password,
    /// This device is no member any more.
    NotAMember,
    NotSaved,
}

impl Scope {
    /// The note at the first of `paths`, and the files at the others with it.
    pub fn of(paths: &[String], device: &Device, applied: &Applied) -> Result<Self, NotMade> {
        if paths.len() > MOST_FILES {
            return Err(NotMade::TooManyFiles);
        }
        let asked: BTreeSet<&str> = paths.iter().map(String::as_str).collect();
        let (mut first, mut rest) = (BTreeSet::new(), BTreeSet::new());
        let mut files = 0;
        for (path, _, shows) in applied.shown() {
            let known = shows
                .iter()
                .all(|id| device.replica.version_content(id).is_some());
            let may = may_read(path) && !in_trash(path);
            if asked.contains(path) && may && !shows.is_empty() && known {
                let about = paths.first().is_some_and(|first| first == path);
                let into = if about { &mut first } else { &mut rest };
                into.extend(shows);
                files += 1;
            }
        }
        if first.is_empty() || files as usize != asked.len() {
            return Err(NotMade::Missing);
        }
        Ok(Self::Notes { first, rest, files })
    }
}

/// What the user chose for a link.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LinkTerms {
    /// Seconds.
    pub lasts: u64,
    pub read_only: bool,
    pub protection: Protection,
}

/// A device's word that whoever proves the key `id` may be let in.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Link {
    pub id: MemberKey,
    /// The name of the notebook, or of the note.
    pub title: String,
    pub scope: Scope,
    /// Seconds since the Unix epoch.
    pub issued: u64,
    pub expires: u64,
    pub read_only: bool,
    pub protection: Protection,
    /// Which [`Verifier`] goes with it.
    password: Option<[u8; 32]>,
    salt: [u8; 32],
    pub maker: MemberKey,
    signature: [u8; 64],
}

impl Link {
    /// `vault` is the operation that made the group, `verifier` makes the
    /// password's half from the link's id.
    pub fn new(
        device: &DeviceKey,
        vault: &OpId,
        title: &str,
        scope: Scope,
        terms: LinkTerms,
        verifier: impl FnOnce(&MemberKey) -> Option<Verifier>,
        now: u64,
    ) -> (Self, Option<[u8; 32]>) {
        let salt = random_challenge();
        let id = Secret::of(device, &salt).key().member_key();
        let verifier = match terms.protection {
            Protection::Password => verifier(&id),
            _ => None,
        };
        let mut link = Self {
            id,
            title: shortened(title),
            scope,
            issued: now,
            expires: now.saturating_add(terms.lasts.min(LONGEST_LINK)),
            read_only: terms.read_only,
            protection: terms.protection,
            password: verifier.as_ref().map(Verifier::commit),
            salt,
            maker: device.member_key(),
            signature: [0; 64],
        };
        link.signature = device.sign(&link.message(vault));
        (link, verifier.map(|verifier| *verifier.0))
    }

    /// The address, on the device that made the link. `hosts` are the user's
    /// devices; this one comes first.
    pub fn address(
        &self,
        device: &DeviceKey,
        hosts: impl Iterator<Item = MemberKey>,
    ) -> Option<Address> {
        let me = device.member_key();
        let secret = Secret::of(device, &self.salt);
        let mine = me == self.maker && secret.key().member_key() == self.id;
        let others = hosts.filter(|host| *host != me);
        mine.then(|| Address {
            secret,
            hosts: [me].into_iter().chain(others).take(MOST_HOSTS).collect(),
        })
    }

    fn body(&self, out: &mut Vec<u8>) {
        out.extend(self.id.0);
        put_bytes(out, self.title.as_bytes());
        match &self.scope {
            Scope::Vault => out.push(0),
            Scope::Notes { first, rest, files } => {
                out.push(1);
                for ids in [first, rest] {
                    out.extend((ids.len() as u64).to_be_bytes());
                    out.extend(ids.iter().flat_map(|id| id.0));
                }
                out.extend(files.to_be_bytes());
            }
        }
        out.extend(self.issued.to_be_bytes());
        out.extend(self.expires.to_be_bytes());
        out.push(u8::from(self.read_only));
        match (self.protection, &self.password) {
            (Protection::None, _) => out.push(0),
            (Protection::Confirm, _) => out.push(1),
            (Protection::Password, commit) => {
                out.push(2);
                out.extend(commit.unwrap_or_default());
            }
        }
        out.extend(self.salt);
        out.extend(self.maker.0);
    }

    fn message(&self, vault: &OpId) -> Vec<u8> {
        let mut out = LINK.to_vec();
        out.extend(vault.0);
        self.body(&mut out);
        out
    }

    fn read(reader: &mut Reader<'_>) -> Option<Self> {
        let id = reader.key()?;
        let title = reader.text()?;
        let scope = match reader.u8()? {
            0 => Scope::Vault,
            1 => Scope::Notes {
                first: reader.hashes()?.into_iter().collect(),
                rest: reader.hashes()?.into_iter().collect(),
                files: reader.u32()?,
            },
            _ => return None,
        };
        let (issued, expires) = (reader.u64()?, reader.u64()?);
        let read_only = match reader.u8()? {
            0 => false,
            1 => true,
            _ => return None,
        };
        let (protection, password) = match reader.u8()? {
            0 => (Protection::None, None),
            1 => (Protection::Confirm, None),
            2 => (
                Protection::Password,
                Some(reader.take(32)?.try_into().ok()?),
            ),
            _ => return None,
        };
        Some(Self {
            id,
            title,
            scope,
            issued,
            expires,
            read_only,
            protection,
            password,
            salt: reader.take(32)?.try_into().ok()?,
            maker: reader.key()?,
            signature: reader.take(64)?.try_into().ok()?,
        })
    }

    /// What of `whole` is shared: the files that go on from those the link
    /// was made for. All of what a file shows has to: one that was merged
    /// with a stranger's text in this very moment waits until the merge is
    /// the note's own text.
    pub(crate) fn notes(&self, whole: &Listing, device: &Device, applied: &Applied) -> Listing {
        let Scope::Notes { first, rest, .. } = &self.scope else {
            return Listing::new();
        };
        let replica = &device.replica;
        let names: BTreeSet<String> = first
            .iter()
            .chain(rest)
            .flat_map(|root| replica.names_since(root))
            .collect();
        let from = |shows: &[VersionId], roots: &BTreeSet<VersionId>| {
            !shows.is_empty() && shows.iter().all(|id| replica.goes_on_from(id, roots))
        };
        let all: BTreeSet<VersionId> = first.union(rest).copied().collect();
        let mut notes = Listing::new();
        for (path, _, shows) in applied.shown() {
            let Some(file) = whole.get(path) else {
                continue;
            };
            if names.contains(&path_key(path)) && from(shows, &all) {
                let mut file = file.clone();
                file.first = from(shows, first) && !notes.values().any(|other| other.first);
                notes.insert(path.to_owned(), file);
            }
        }
        notes
    }
}

/// A name that [`pkm_pairing::acceptable`] takes.
fn shortened(title: &str) -> String {
    let mut out: String = title.chars().filter(|char| !char.is_control()).collect();
    while out.len() > pkm_pairing::MAX_NAME {
        out.pop();
    }
    if out.trim().is_empty() {
        out = "Notes".into();
    }
    out
}

/// A link as a device keeps it.
pub(crate) struct KeptLink {
    pub link: Link,
    pub verifier: Option<[u8; 32]>,
    /// Passwords that were wrong here, and people turned away.
    wrong: u8,
    pub end: Option<End>,
}

impl KeptLink {
    pub fn new(link: Link, verifier: Option<[u8; 32]>) -> Self {
        Self {
            link,
            verifier,
            wrong: 0,
            end: None,
        }
    }

    pub fn put(&self, out: &mut Vec<u8>) {
        self.link.body(out);
        out.extend(self.link.signature);
        out.push(u8::from(self.verifier.is_some()));
        out.extend(self.verifier.iter().flatten());
        out.push(self.wrong);
    }

    pub fn read(reader: &mut Reader<'_>) -> Option<Self> {
        let link = Link::read(reader)?;
        let verifier = match reader.u8()? {
            0 => None,
            1 => Some(reader.take(32)?.try_into().ok()?),
            _ => return None,
        };
        let wrong = reader.u8()?;
        Some(Self {
            wrong,
            ..Self::new(link, verifier)
        })
    }

    /// Whether its maker signed it for this vault, for no longer than is
    /// allowed, and with this password.
    pub fn holds(&self, vault: &OpId) -> bool {
        let link = &self.link;
        let verifier = self.verifier.map(|half| Verifier(Zeroizing::new(half)));
        link.expires >= link.issued
            && link.expires - link.issued <= LONGEST_LINK
            && pkm_pairing::acceptable(&link.title)
            && link.password == verifier.as_ref().map(Verifier::commit)
            && signed(&link.maker, &link.message(vault), &link.signature)
    }

    fn locked(&self) -> bool {
        self.wrong >= MOST_WRONG
    }

    pub fn view(&self, guests: Vec<GuestView>, me: &MemberKey, asking: &Asking) -> LinkView {
        let link = &self.link;
        LinkView {
            fingerprint: link.id.hex()[..16].to_owned(),
            title: link.title.clone(),
            files: match &link.scope {
                Scope::Vault => None,
                Scope::Notes { files, .. } => Some(*files),
            },
            issued: link.issued,
            expires: link.expires,
            read_only: link.read_only,
            protection: link.protection,
            mine: link.maker == *me,
            locked: self.locked(),
            guests,
            asking: asking.of(&link.id),
        }
    }
}

/// A link as the list in Settings shows it. Its address is not in it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LinkView {
    /// The first 16 hex digits of its id, for [`Guests::named`].
    pub fingerprint: String,
    pub title: String,
    /// How many files it shares; `None` for the whole vault.
    pub files: Option<u32>,
    pub issued: u64,
    pub expires: u64,
    pub read_only: bool,
    pub protection: Protection,
    /// This device made it, and can show its address.
    pub mine: bool,
    /// Nobody new gets in on this device, after too many wrong passwords.
    pub locked: bool,
    pub guests: Vec<GuestView>,
    /// Who waits for the user's answer on this device.
    pub asking: Vec<AskView>,
}

// --- who waits for an answer --------------------------------------------------

/// Somebody who waits for the user's answer.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AskView {
    /// The number that is on both screens.
    pub fingerprint: String,
    pub name: String,
}

struct Waiting {
    link: MemberKey,
    guest: MemberKey,
    name: String,
    answer: Option<bool>,
}

/// Those who wait for the user's answer on this device. Kept in memory: each
/// is a connection.
#[derive(Default)]
pub struct Asking(Vec<Waiting>);

impl Asking {
    fn add(&mut self, link: MemberKey, guest: MemberKey, name: &str) -> bool {
        let waiting = self.0.iter().filter(|one| one.link == link).count();
        if waiting >= MOST_ASKING || self.0.iter().any(|one| one.guest == guest) {
            return false;
        }
        self.0.push(Waiting {
            link,
            guest,
            name: name.to_owned(),
            answer: None,
        });
        true
    }

    /// The user's answer. Returns whether somebody waits for it.
    pub fn answer(&mut self, fingerprint: &str, yes: bool) -> bool {
        let mut those = self.0.iter_mut();
        let one = those.find(|one| one.guest.hex()[..16] == *fingerprint);
        // The first answer counts.
        one.is_some_and(|one| *one.answer.get_or_insert(yes) == yes)
    }

    fn answered(&self, guest: &MemberKey) -> Option<bool> {
        let one = self.0.iter().find(|one| one.guest == *guest);
        one.and_then(|one| one.answer)
    }

    fn forget(&mut self, guest: &MemberKey) {
        self.0.retain(|one| one.guest != *guest);
    }

    fn of(&self, link: &MemberKey) -> Vec<AskView> {
        let open = self.0.iter();
        let open = open.filter(|one| one.link == *link && one.answer.is_none());
        open.map(|one| AskView {
            fingerprint: one.guest.hex()[..16].to_owned(),
            name: one.name.clone(),
        })
        .collect()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
}

// --- knocking --------------------------------------------------------------------

/// What a device answers to a knock. Nothing of it names the vault, a note or
/// a device before the guest is let in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "word", rename_all = "snake_case")]
enum Word {
    /// It is in. The pass goes behind.
    Come {
        title: String,
        /// It gets some notes, not the whole vault.
        notes: bool,
    },
    Password,
    /// The user is asked.
    Ask,
    No {
        why: No,
    },
}

/// Why somebody with a link is not let in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum No {
    Ended,
    Expired,
    /// This device knows of no such link; another one may.
    Unknown,
    /// The password is wrong.
    Wrong,
    /// Too many were, or too many were turned away.
    Locked,
    /// Too many at once, or the device could not keep it.
    Busy,
    Declined,
    /// The user did not answer.
    Unanswered,
}

impl From<Why> for No {
    fn from(why: Why) -> Self {
        match why {
            Why::Ended => Self::Ended,
            Why::Expired => Self::Expired,
            Why::Unknown => Self::Unknown,
        }
    }
}

fn knocking(
    binding: &[u8; 32],
    challenge: &[u8; 32],
    link: &MemberKey,
    by: &MemberKey,
    to: &MemberKey,
) -> Vec<u8> {
    let mut out = KNOCK.to_vec();
    out.extend(binding);
    out.extend(challenge);
    out.extend(link.0);
    out.extend(by.0);
    out.extend(to.0);
    out
}

/// The device that somebody with a link knocks at.
#[allow(async_fn_in_trait)]
pub trait Door {
    fn key(&self) -> &dyn Signer;
    fn vault(&self) -> OpId;
    fn now(&self) -> u64;
    fn is_member(&self, key: &MemberKey) -> bool;
    fn guests<T>(&self, work: impl FnOnce(&mut Guests) -> T) -> T;
    fn asking<T>(&self, work: impl FnOnce(&mut Asking) -> T) -> T;
    /// Saves the guests. Returns whether that went well.
    async fn save(&self) -> bool;
    /// The user's devices by name, this one first.
    async fn members(&self) -> Vec<(MemberKey, String)>;
    /// The list in Settings shows something else now.
    fn changed(&self);
    /// Whether this device stops.
    fn stopping(&self) -> bool;
}

/// Answers one knock. Returns the guest, when it was let in.
pub async fn answer(
    conn: &mut impl AsyncConn,
    door: &impl Door,
) -> Result<Option<MemberKey>, SessionError> {
    conn.patience(crate::handshake::PATIENCE);
    let me = door.key().member_key();
    let hello = conn.recv().await?;
    let mut reader = Reader(&hello);
    let (id, guest, challenge) = (|| {
        (reader.u8()? == HELLO_LINK).then_some(())?;
        let (id, guest) = (reader.key()?, reader.key()?);
        let challenge: [u8; 32] = reader.take(32)?.try_into().ok()?;
        reader.0.is_empty().then_some((id, guest, challenge))
    })()
    .ok_or(SessionError::Protocol)?;
    let binding = conn.binding();
    let mine = random_challenge();
    let proof = knocking(&binding, &challenge, &id, &me, &guest);
    let mut answer = vec![PROVE];
    answer.extend(mine);
    answer.extend(door.key().sign(&proof));
    conn.send(&answer).await?;

    let shown = conn.recv().await?;
    let mut reader = Reader(&shown);
    let (by_guest, by_link, name) = (|| {
        (reader.u8()? == PROVE).then_some(())?;
        let by_guest: [u8; 64] = reader.take(64)?.try_into().ok()?;
        let by_link: [u8; 64] = reader.take(64)?.try_into().ok()?;
        let name = reader.text()?;
        reader.0.is_empty().then_some((by_guest, by_link, name))
    })()
    .ok_or(SessionError::Protocol)?;
    let proof = knocking(&binding, &mine, &id, &guest, &me);
    if !signed(&guest, &proof, &by_guest) || !signed(&id, &proof, &by_link) {
        return Err(SessionError::BadProof);
    }
    if !pkm_pairing::acceptable(&name) {
        return Err(SessionError::Protocol);
    }
    let let_in = match admit(conn, door, &id, &guest, &name).await? {
        Ok(()) => come_in(door, &id, &guest, &name).await,
        Err(why) => Err(why),
    };
    match let_in {
        Ok((link, pass)) => {
            let mut bytes = Vec::new();
            pass.put(&mut bytes);
            let notes = !matches!(link.scope, Scope::Vault);
            let title = link.title;
            let word = guest::message(WORD, &Word::Come { title, notes }, &bytes);
            conn.send(&word).await?;
            Ok(Some(guest))
        }
        Err(why) => {
            say(conn, &Word::No { why }).await?;
            Ok(None)
        }
    }
}

async fn say(conn: &mut impl AsyncConn, word: &Word) -> Result<(), SessionError> {
    Ok(conn.send(&guest::message(WORD, word, &[])).await?)
}

/// How the link stands now, for somebody new.
fn standing(door: &impl Door, id: &MemberKey) -> Result<Link, No> {
    if !door.is_member(&door.key().member_key()) {
        return Err(No::Unknown);
    }
    let now = door.now();
    door.guests(|guests| {
        let link = guests.link(id, now, &|key| door.is_member(key))?.clone();
        if guests.kept_link(id).is_some_and(|kept| kept.locked()) {
            return Err(No::Locked);
        }
        // A program that makes guests is not let fill the list.
        let crowd = guests.crowd(id);
        if crowd.is_some_and(|since| now.saturating_sub(since) < CROWD) {
            return Err(No::Busy);
        }
        Ok(link)
    })
}

/// What the link's protection asks of somebody.
async fn admit(
    conn: &mut impl AsyncConn,
    door: &impl Door,
    id: &MemberKey,
    guest: &MemberKey,
    name: &str,
) -> Result<Result<(), No>, SessionError> {
    let link = match standing(door, id) {
        Ok(link) => link,
        Err(why) => return Ok(Err(why)),
    };
    match link.protection {
        Protection::None => Ok(Ok(())),
        Protection::Password => password(conn, door, id).await,
        Protection::Confirm => {
            say(conn, &Word::Ask).await?;
            if !door.asking(|asking| asking.add(*id, *guest, name)) {
                return Ok(Err(No::Busy));
            }
            let _waits = Waits { door, guest };
            door.changed();
            wait(conn, door, id, guest).await
        }
    }
}

/// Takes somebody off the list however their wait ends, also when the
/// connection is dropped.
struct Waits<'a, D: Door> {
    door: &'a D,
    guest: &'a MemberKey,
}

impl<D: Door> Drop for Waits<'_, D> {
    fn drop(&mut self) {
        self.door.asking(|asking| asking.forget(self.guest));
        self.door.changed();
    }
}

async fn wait(
    conn: &mut impl AsyncConn,
    door: &impl Door,
    id: &MemberKey,
    guest: &MemberKey,
) -> Result<Result<(), No>, SessionError> {
    let (mut waited, mut beat) = (Duration::ZERO, Duration::ZERO);
    loop {
        match door.asking(|asking| asking.answered(guest)) {
            Some(true) => return Ok(Ok(())),
            Some(false) => {
                door.guests(|guests| guests.count_wrong(id));
                door.save().await;
                return Ok(Err(No::Declined));
            }
            None => {}
        }
        if let Err(why) = standing(door, id) {
            return Ok(Err(why));
        }
        if waited >= ASKING || door.stopping() {
            return Ok(Err(No::Unanswered));
        }
        if beat >= BEAT {
            beat = Duration::ZERO;
            say(conn, &Word::Ask).await?;
        }
        conn.pause(LOOK).await;
        waited += LOOK;
        beat += LOOK;
    }
}

async fn password(
    conn: &mut impl AsyncConn,
    door: &impl Door,
    id: &MemberKey,
) -> Result<Result<(), No>, SessionError> {
    say(conn, &Word::Password).await?;
    let theirs = conn.recv().await?;
    // Counted, and saved, before anything is answered that a guess can be
    // tried on: of many at once only as many get an answer as are left.
    let Some(verifier) = door.guests(|guests| guests.count_try(id)) else {
        return Ok(Err(No::Locked));
    };
    if !door.save().await {
        return Ok(Err(No::Busy));
    }
    let (pake, mine) = PakeHost::start(&verifier.code(), conn.binding());
    conn.send(&mine).await?;
    let shown = conn.recv().await?;
    let right = pake
        .step(&theirs)
        .and_then(|pake| pake.open(pkm_pairing::JOINER, &shown).map(|_| ()));
    match right {
        Ok(()) => {
            door.guests(|guests| guests.count_right(id));
            Ok(Ok(()))
        }
        Err(PakeError::Io(error)) => Err(error.into()),
        Err(_) => {
            door.changed();
            Ok(Err(No::Wrong))
        }
    }
}

/// Makes the guest's grant, if the link still stands.
async fn come_in(
    door: &impl Door,
    id: &MemberKey,
    guest: &MemberKey,
    name: &str,
) -> Result<(Link, Pass), No> {
    let link = match standing(door, id) {
        // The one who just gave the right password is no new guess.
        Ok(link) => link,
        Err(why) => return Err(why),
    };
    let now = door.now();
    let vault = door.vault();
    let terms = Terms {
        lasts: link.expires.saturating_sub(now).min(LONGEST),
        read_only: link.read_only,
    };
    let grant = Grant::through(door.key(), &vault, *guest, name, terms, Some(*id), now);
    if !door.guests(|guests| guests.grant(grant.clone(), now)) {
        return Err(No::Busy);
    }
    if !door.save().await {
        door.guests(|guests| guests.take_back(guest));
        return Err(No::Busy);
    }
    door.changed();
    let mut members = door.members().await;
    if !matches!(link.scope, Scope::Vault) {
        // Whoever reads one note need not hear how the devices are called.
        members.iter_mut().for_each(|(_, name)| name.clear());
    }
    let pass = Pass {
        vault,
        grant,
        members,
    };
    Ok((link, pass))
}

impl Guests {
    fn count_try(&mut self, id: &MemberKey) -> Option<Verifier> {
        let kept = self.kept_link(id).filter(|kept| !kept.locked())?;
        let verifier = kept.verifier?;
        kept.wrong += 1;
        Some(Verifier(Zeroizing::new(verifier)))
    }

    fn count_right(&mut self, id: &MemberKey) {
        if let Some(kept) = self.kept_link(id) {
            kept.wrong = kept.wrong.saturating_sub(1);
        }
    }

    fn count_wrong(&mut self, id: &MemberKey) {
        if let Some(kept) = self.kept_link(id) {
            kept.wrong = kept.wrong.saturating_add(1);
        }
    }
}

/// What somebody gets who is let in.
pub struct Entry {
    pub pass: Pass,
    /// The name of the notebook, or of the note.
    pub title: String,
    /// It is for some notes, not for the whole vault.
    pub notes: bool,
}

/// What came of a knock.
pub enum Knocked {
    In(Box<Entry>),
    /// A password is needed, and none was given.
    Password,
    No(No),
}

/// Knocks at the device `host`. `waits` hears each time that its user is
/// still asked, and says whether to go on waiting.
pub async fn knock(
    conn: &mut impl AsyncConn,
    key: &dyn Signer,
    secret: &Secret,
    host: &MemberKey,
    name: &str,
    password: Option<&Verifier>,
    waits: &mut dyn FnMut() -> bool,
) -> Result<Knocked, SessionError> {
    conn.patience(crate::handshake::PATIENCE);
    let link = secret.key();
    let (me, id) = (key.member_key(), link.member_key());
    let challenge = random_challenge();
    let mut hello = vec![HELLO_LINK];
    hello.extend(id.0);
    hello.extend(me.0);
    hello.extend(challenge);
    conn.send(&hello).await?;
    let answer = conn.recv().await?;
    let mut reader = Reader(&answer);
    let (theirs, signature) = (|| {
        (reader.u8()? == PROVE).then_some(())?;
        let challenge: [u8; 32] = reader.take(32)?.try_into().ok()?;
        let signature: [u8; 64] = reader.take(64)?.try_into().ok()?;
        reader.0.is_empty().then_some((challenge, signature))
    })()
    .ok_or(SessionError::Protocol)?;
    let binding = conn.binding();
    let proof = knocking(&binding, &challenge, &id, host, &me);
    if !signed(host, &proof, &signature) {
        return Err(SessionError::BadProof);
    }
    let proof = knocking(&binding, &theirs, &id, &me, host);
    let mut shown = vec![PROVE];
    shown.extend(key.sign(&proof));
    shown.extend(link.sign(&proof));
    put_bytes(&mut shown, name.as_bytes());
    conn.send(&shown).await?;
    let mut tried = false;
    loop {
        let heard = conn.recv().await?;
        let (word, bytes) = guest::parse::<Word>(WORD, &heard)?;
        match word {
            Word::Come { title, notes } => {
                let pass = Pass::read(Reader(bytes), &me).ok_or(SessionError::Protocol)?;
                let ours = pass.grant.link == Some(id);
                return if ours {
                    Ok(Knocked::In(Box::new(Entry { pass, title, notes })))
                } else {
                    Err(SessionError::Protocol)
                };
            }
            Word::No { why } => return Ok(Knocked::No(why)),
            Word::Ask if waits() => {}
            Word::Ask => return Ok(Knocked::No(No::Declined)),
            Word::Password if tried => return Err(SessionError::Protocol),
            Word::Password => {
                let Some(password) = password else {
                    return Ok(Knocked::Password);
                };
                tried = true;
                let (pake, mine) = PakeJoiner::start(&password.code(), binding);
                conn.send(&mine).await?;
                let theirs = conn.recv().await?;
                // The device may have had enough of guesses meanwhile.
                if let Ok((Word::No { why }, _)) = guest::parse::<Word>(WORD, &theirs) {
                    return Ok(Knocked::No(why));
                }
                let pake = pake.step(&theirs).map_err(|_| SessionError::Protocol)?;
                conn.send(&pake.seal(pkm_pairing::JOINER, &[])).await?;
            }
        }
    }
}
