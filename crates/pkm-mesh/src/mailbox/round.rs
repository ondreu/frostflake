//! One device's side of a mailbox: what to take, what to say, what to leave
//! and what to delete. No step needs to remember an earlier one: everything
//! follows from the box, the device's own logs and the others' notes, so a
//! round that was cut, or a server that lost everything, is made up for by the
//! next round.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{
    Gate, MailboxError,
    client::{Address, BoxDevice, Client, Contents, Post, hex},
    seal::{self, Epoch, KeyList, Kind, PIECE},
};
use crate::{
    Author, Device, Entry, Frontier, Hash, MERGE_ALGORITHM, MemberKey, SyncError, VersionId,
    store::Reader,
};

/// A device that has not been here for so long is not waited for.
const WAIT_FOR: u64 = 60 * 24 * 60 * 60;
/// How exact the comparison of a meeting with a visit to the server is: the
/// two happen at different ends of one round.
const SAME_TIME: u64 = 120;
/// How long the user is told that the server lost something.
const TOLD_FOR: u64 = 24 * 60 * 60;
/// Parcels up to this size are put together once there are many.
const SMALL: u64 = 128 * 1024;
const MANY_SMALL: usize = 32;
/// The most missing versions a note names; the rest come in the next rounds.
const MOST_WANTS: usize = 2000;
/// The most versions a parcel answers for, so that its label stays small.
const MOST_ANSWERS: usize = 1000;
/// The box is read whole after this long also when nothing in it changed: how
/// long the others have been away changes by itself.
const READ_ANEW: u64 = 6 * 60 * 60;

/// Log positions, as ranges.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Runs(BTreeMap<Author, Vec<(u64, u64)>>);

impl Runs {
    fn of(entries: &[Entry]) -> Self {
        let mut runs = Self::default();
        for entry in entries {
            runs.add(&entry.author, entry.seq, entry.seq + 1);
        }
        runs
    }

    fn add(&mut self, author: &Author, from: u64, to: u64) {
        if from >= to {
            return;
        }
        let ranges = self.0.entry(author.clone()).or_default();
        // The usual case: the next entry of the log.
        if let Some(last) = ranges.last_mut()
            && last.1 == from
        {
            last.1 = to;
            return;
        }
        ranges.push((from, to));
        ranges.sort_unstable();
        let mut joined: Vec<(u64, u64)> = Vec::with_capacity(ranges.len());
        for (from, to) in ranges.drain(..) {
            match joined.last_mut() {
                Some(last) if last.1 >= from => last.1 = last.1.max(to),
                _ => joined.push((from, to)),
            }
        }
        *ranges = joined;
    }

    fn add_all(&mut self, other: &Self) {
        for (author, from, to) in other.each() {
            self.add(author, from, to);
        }
    }

    fn each(&self) -> impl Iterator<Item = (&Author, u64, u64)> {
        self.0
            .iter()
            .flat_map(|(author, ranges)| ranges.iter().map(move |(from, to)| (author, *from, *to)))
    }

    fn holds(&self, author: &Author, from: u64, to: u64) -> bool {
        self.0.get(author).is_some_and(|ranges| {
            ranges
                .iter()
                .any(|(start, end)| *start <= from && to <= *end)
        })
    }

    fn within(&self, other: &Self) -> bool {
        self.each()
            .all(|(author, from, to)| other.holds(author, from, to))
    }

    /// Whether a device with these logs has all of it.
    fn reached_by(&self, frontier: &Frontier) -> bool {
        self.each().all(|(author, _, to)| {
            frontier
                .get(author)
                .is_some_and(|(length, _)| *length >= to)
        })
    }
}

fn put_author(out: &mut Vec<u8>, author: &Author) -> Option<()> {
    out.extend(MemberKey::from_hex(&author.device)?.0);
    out.extend(author.incarnation.to_be_bytes());
    Some(())
}

fn author(reader: &mut Reader<'_>) -> Option<Author> {
    Some(Author {
        device: reader.key()?.hex(),
        incarnation: reader.u32()?,
    })
}

/// What a device says about itself.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Note {
    merge: u16,
    frontier: Frontier,
    /// Versions whose bytes it needs.
    wants: Vec<VersionId>,
    /// Which of the others' wants it cannot help with either.
    lacks: Vec<VersionId>,
}

impl Note {
    fn encode(&self) -> Vec<u8> {
        let mut out = self.merge.to_be_bytes().to_vec();
        let mut count = 0u64;
        let mut logs = Vec::new();
        for (author, (length, hash)) in &self.frontier {
            if put_author(&mut logs, author).is_some() {
                logs.extend(length.to_be_bytes());
                logs.extend(hash.0);
                count += 1;
            }
        }
        out.extend(count.to_be_bytes());
        out.extend(logs);
        seal::put_versions(&mut out, &self.wants);
        seal::put_versions(&mut out, &self.lacks);
        out
    }

    fn decode(bytes: &[u8]) -> Option<Self> {
        let mut reader = Reader(bytes);
        let merge = u16::from_be_bytes([reader.u8()?, reader.u8()?]);
        let count = reader.count()?;
        let mut frontier = Frontier::new();
        for _ in 0..count {
            let author = author(&mut reader)?;
            let length = reader.u64()?;
            let hash = Hash(reader.take(32)?.try_into().ok()?);
            frontier.insert(author, (length, hash));
        }
        let note = Self {
            merge,
            frontier,
            wants: reader.hashes()?,
            lacks: reader.hashes()?,
        };
        reader.0.is_empty().then_some(note)
    }
}

/// What a parcel says is in it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct Label {
    merge: u16,
    runs: Runs,
    /// For a parcel that answers wants: whose bytes it brings.
    answers: Vec<VersionId>,
}

impl Label {
    fn encode(&self) -> Vec<u8> {
        let mut out = self.merge.to_be_bytes().to_vec();
        out.extend((self.runs.each().count() as u64).to_be_bytes());
        for (author, from, to) in self.runs.each() {
            // Every author of a verified entry is a key.
            let _ = put_author(&mut out, author);
            out.extend(from.to_be_bytes());
            out.extend(to.to_be_bytes());
        }
        seal::put_versions(&mut out, &self.answers);
        out
    }

    fn decode(bytes: &[u8]) -> Option<Self> {
        let mut reader = Reader(bytes);
        let merge = u16::from_be_bytes([reader.u8()?, reader.u8()?]);
        let count = reader.count()?;
        let mut runs = Runs::default();
        for _ in 0..count {
            let author = author(&mut reader)?;
            let (from, to) = (reader.u64()?, reader.u64()?);
            (from < to).then_some(())?;
            runs.add(&author, from, to);
        }
        let answers = reader.hashes()?;
        reader.0.is_empty().then_some(Self {
            merge,
            runs,
            answers,
        })
    }
}

/// How a parcel's label compares with what is in the parcel.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Word {
    True,
    /// It names something else than what is there.
    False,
    /// It names what is there, and that differs from this device's logs.
    Disagrees,
}

fn compare(label: &Label, entries: &[Entry], device: &Device) -> Word {
    let answers = || {
        let ids = entries.iter().map(|entry| entry.version.id());
        ids.eq(label.answers.iter().copied())
            && entries
                .iter()
                .all(|entry| entry.version.content_bytes().is_some())
    };
    if Runs::of(entries) != label.runs || (!label.answers.is_empty() && !answers()) {
        Word::False
    } else if !device.replica.agrees_with(entries) {
        Word::Disagrees
    } else {
        Word::True
    }
}

/// What this device knows another one has, from meeting it directly.
#[derive(Clone, Debug)]
struct Met {
    at: u64,
    frontier: Frontier,
}

/// What stays when the app closes. No key and no code: the key list on the
/// server is opened again.
#[derive(Serialize, Deserialize)]
struct Kept {
    address: String,
    #[serde(default)]
    number: u64,
    #[serde(default)]
    instance: String,
    #[serde(default)]
    change: u64,
    #[serde(default)]
    went_back: Option<u64>,
    #[serde(default)]
    met: BTreeMap<String, KeptMet>,
}

#[derive(Serialize, Deserialize)]
struct KeptMet {
    at: u64,
    /// Device, incarnation, length and hash of each log.
    logs: Vec<(String, u32, u64, String)>,
}

/// The box as last read, opened.
struct Opened {
    contents: Contents,
    /// The key list, if it opened.
    list: Option<KeyList>,
    notes: BTreeMap<MemberKey, Note>,
    /// Of each parcel its label, or nothing when it does not open or is not
    /// from a member.
    labels: BTreeMap<[u8; 32], Option<Label>>,
}

struct Unfit {
    /// How far this device was then: with more it may fit.
    at: Frontier,
    /// It says something else than what is held here, and will never fit.
    disagrees: bool,
}

/// What the last whole [`Mailbox::send`] started from: from the same there is
/// nothing to do.
#[derive(PartialEq)]
struct Settled {
    change: u64,
    number: u64,
    frontier: Frontier,
    ops: usize,
    wants: Vec<VersionId>,
}

/// What [`Mailbox::fetch`] brought.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Fetched {
    pub received: usize,
}

/// What [`Mailbox::send`] did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Sent {
    /// Parcels left there, and deleted.
    pub left: usize,
    pub deleted: usize,
}

/// A device's connection to its group's box on one server.
pub struct Mailbox {
    address: Address,
    /// The highest key list this device has seen or made.
    number: u64,
    instance: String,
    change: u64,
    went_back: Option<u64>,
    met: BTreeMap<MemberKey, Met>,
    token: Option<String>,
    opened: Option<Opened>,
    /// The note the server should have of this device.
    said: Option<[u8; 32]>,
    /// Parcels whose entries did not fit.
    unfit: BTreeMap<[u8; 32], Unfit>,
    /// Parcels whose label was compared with what is in them. Nothing is left
    /// out or deleted on the word of another label.
    checked: BTreeSet<[u8; 32]>,
    /// Another device's history does not agree with what is held here.
    trouble: bool,
    /// Another member runs an app that merges differently.
    other_version: bool,
    read_at: u64,
    settled: Option<Settled>,
}

impl std::fmt::Debug for Mailbox {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Mailbox")
            .field("address", &self.address)
            .finish_non_exhaustive()
    }
}

/// The logs a member may lack something of, at the shortest: what is after
/// these somebody needs.
fn shortest<'a>(frontiers: impl Iterator<Item = &'a Frontier>) -> Option<Frontier> {
    frontiers.fold(None, |least: Option<Frontier>, next| {
        Some(match least {
            None => next.clone(),
            Some(least) => least
                .into_iter()
                .filter_map(|(author, held)| {
                    let other = *next.get(&author)?;
                    Some((author, if other.0 < held.0 { other } else { held }))
                })
                .collect(),
        })
    })
}

/// What a device has that said the one and showed the other.
fn furthest(one: &Frontier, other: &Frontier) -> Frontier {
    let mut both = one.clone();
    for (author, held) in other {
        let known = both.entry(author.clone()).or_insert(*held);
        if known.0 < held.0 {
            *known = *held;
        }
    }
    both
}

/// Cuts entries into parcels of at most a piece and `most` entries, whole
/// entries each.
fn portions(entries: Vec<Entry>, most: usize) -> Vec<Vec<Entry>> {
    let mut portions: Vec<Vec<Entry>> = Vec::new();
    let mut size = 0;
    for entry in entries {
        let content = entry.version.content_bytes().map_or(0, |b| b.len());
        let whole = content + 400 + entry.version.path.len() + 32 * entry.version.parents.len();
        let full = |portion: &Vec<Entry>| size + whole > PIECE || portion.len() >= most;
        if portions.last().is_none_or(full) {
            portions.push(Vec::new());
            size = 0;
        }
        size += whole;
        portions.last_mut().expect("just made").push(entry);
    }
    portions
}

/// One entry with its bytes for each of these versions, as far as `device` has
/// them: two that carry a version have the same bytes.
fn one_each(device: &Device, versions: &[VersionId]) -> Vec<Entry> {
    let mut once = BTreeSet::new();
    let mut entries = device.replica.entries_for_versions(versions);
    entries.retain(|entry| once.insert(entry.version.id()));
    entries
}

impl Mailbox {
    pub fn new(address: Address) -> Self {
        Self {
            address,
            number: 0,
            instance: String::new(),
            change: 0,
            went_back: None,
            met: BTreeMap::new(),
            token: None,
            opened: None,
            said: None,
            unfit: BTreeMap::new(),
            checked: BTreeSet::new(),
            trouble: false,
            other_version: false,
            read_at: 0,
            settled: None,
        }
    }

    /// Reads what [`Mailbox::to_text`] wrote.
    pub fn from_text(text: &str) -> Option<Self> {
        let kept: Kept = serde_json::from_str(text).ok()?;
        let mut mailbox = Self::new(Address::parse(&kept.address)?);
        mailbox.number = kept.number;
        mailbox.instance = kept.instance;
        mailbox.change = kept.change;
        mailbox.went_back = kept.went_back;
        for (key, met) in kept.met {
            let logs = met
                .logs
                .into_iter()
                .map(|(device, incarnation, length, hash)| {
                    let author = Author {
                        device,
                        incarnation,
                    };
                    Some((author, (length, Hash::from_hex(&hash)?)))
                });
            let frontier = logs.collect::<Option<Frontier>>()?;
            let met = Met {
                at: met.at,
                frontier,
            };
            mailbox.met.insert(MemberKey::from_hex(&key)?, met);
        }
        Some(mailbox)
    }

    /// What to keep in the device's private storage.
    pub fn to_text(&self) -> String {
        let met = self.met.iter().map(|(key, met)| {
            let logs = met.frontier.iter().map(|(author, (length, hash))| {
                (
                    author.device.clone(),
                    author.incarnation,
                    *length,
                    hash.hex(),
                )
            });
            let met = KeptMet {
                at: met.at,
                logs: logs.collect(),
            };
            (key.hex(), met)
        });
        serde_json::to_string(&Kept {
            address: self.address.as_str().to_owned(),
            number: self.number,
            instance: self.instance.clone(),
            change: self.change,
            went_back: self.went_back,
            met: met.collect(),
        })
        .expect("plain fields")
    }

    pub fn address(&self) -> &Address {
        &self.address
    }

    /// Whether the server was found to have lost something not long ago.
    pub fn went_back(&self, now: u64) -> bool {
        self.went_back
            .is_some_and(|at| now.saturating_sub(at) < TOLD_FOR)
    }

    /// Whether something in the box does not agree with this device's logs.
    pub fn trouble(&self) -> bool {
        self.trouble || self.unfit.values().any(|unfit| unfit.disagrees)
    }

    /// Whether another member runs an app that merges differently, so that
    /// the two cannot use each other's parcels.
    pub fn other_version(&self) -> bool {
        self.other_version
    }

    /// A direct session with `peer` ended well: it has all that is in
    /// `frontier`, and nothing of that needs to go through the server.
    pub fn met(&mut self, peer: MemberKey, frontier: Frontier, now: u64) {
        self.met.insert(peer, Met { at: now, frontier });
    }

    fn client<'a, P: Post>(
        address: &'a Address,
        token: &'a mut Option<String>,
        device: &'a Device,
        post: &'a P,
    ) -> Client<'a, P> {
        Client {
            post,
            address,
            at: seal::box_id(device.roster.create_op()),
            key: &device.key,
            token,
        }
    }

    /// The step in Settings: opens the box, with a code when this device is
    /// not on its list yet. A code that is not needed is not used up. `before`
    /// is the server this device used until now, if any: which key lists are
    /// too old holds for the group and not for a server.
    pub async fn connect(
        before: Option<&Self>,
        address: Address,
        code: &str,
        device: &Device,
        post: &impl Post,
        gate: &impl Gate,
    ) -> Result<Self, MailboxError> {
        let me = device.member_key();
        if !device.roster.is_member(&me) {
            return Err(MailboxError::NotAMember);
        }
        let mut mailbox = Self::new(address);
        if let Some(before) = before {
            mailbox.number = before.number;
            mailbox.met = before.met.clone();
        }
        let mut client = Self::client(&mailbox.address, &mut mailbox.token, device, post);
        client.about().await?;
        match client.login().await {
            Err(MailboxError::Refused | MailboxError::Gone) if !code.trim().is_empty() => {
                let members: BTreeSet<_> = device.roster.members().into_keys().collect();
                let held = gate.hold().await.ok_or(MailboxError::MembersChanged)?;
                if !gate.still(&members) {
                    return Err(MailboxError::MembersChanged);
                }
                let listed: Vec<_> = members.into_iter().collect();
                client.open_with(code.trim(), &listed).await?;
                drop(held);
                client.login().await?;
            }
            other => other?,
        }
        Ok(mailbox)
    }

    /// Tells the server that this device does not come any more.
    pub async fn leave(&mut self, device: &Device, post: &impl Post) -> Result<(), MailboxError> {
        Self::client(&self.address, &mut self.token, device, post)
            .leave()
            .await
    }

    /// Takes what the box has for `device`, a copy whose gains the caller
    /// merges into the live device whatever this returns.
    pub async fn fetch(
        &mut self,
        device: &mut Device,
        now: u64,
        post: &impl Post,
    ) -> Result<Fetched, MailboxError> {
        self.read_box(device, now, post).await?;
        let mut fetched = Fetched::default();
        let Some(opened) = &self.opened else {
            return Ok(fetched);
        };
        let Some(epoch) = opened.list.as_ref().map(|list| list.epoch.clone()) else {
            return Ok(fetched);
        };
        let fits = |label: &Label| label.merge == MERGE_ALGORITHM;
        let labelled: Vec<_> = opened
            .contents
            .parcels
            .iter()
            .filter_map(|parcel| {
                let label = opened.labels.get(&parcel.id)?.clone()?;
                fits(&label).then(|| (parcel.clone(), label))
            })
            .collect();
        // History, in the order it came. What builds on a parcel further down
        // waits for it.
        let mut waiting: Vec<([u8; 32], Vec<Entry>)> = Vec::new();
        for (parcel, label) in &labelled {
            let frontier = device.replica.frontier();
            if !label.answers.is_empty()
                || label.runs.reached_by(&frontier)
                || self
                    .unfit
                    .get(&parcel.id)
                    .is_some_and(|unfit| unfit.at == frontier)
            {
                continue;
            }
            self.unfit.remove(&parcel.id);
            let Some(entries) =
                Self::take(&self.address, &mut self.token, device, post, &epoch, parcel).await?
            else {
                // Lost or damaged on the server: `send` deletes it, and the
                // others see that this device still lacks what it held.
                self.spoil(&parcel.id);
                continue;
            };
            if !self.believe(&parcel.id, compare(label, &entries, device), &frontier) {
                continue;
            }
            waiting.push((parcel.id, entries));
            loop {
                let before = waiting.len();
                let mut left = Vec::new();
                for (id, entries) in waiting {
                    let length = |device: &Device| -> u64 {
                        device.replica.frontier().values().map(|log| log.0).sum()
                    };
                    let had = length(device);
                    let result = device.replica.receive(&entries);
                    fetched.received += (length(device) - had) as usize;
                    match result {
                        Ok(_) => {}
                        Err(SyncError::Gap { .. } | SyncError::UnknownParent { .. }) => {
                            left.push((id, entries));
                        }
                        // Nobody can take these: as if it did not open.
                        Err(SyncError::BadSignature { .. }) => self.spoil(&id),
                        Err(SyncError::Fork { .. }) => {
                            self.believe(&id, Word::Disagrees, &device.replica.frontier());
                        }
                    }
                }
                waiting = left;
                if waiting.len() == before || waiting.is_empty() {
                    break;
                }
            }
        }
        for (id, _) in waiting {
            let at = device.replica.frontier();
            let disagrees = false;
            self.unfit.insert(id, Unfit { at, disagrees });
        }
        // Bytes this device asked for.
        let wants: BTreeSet<VersionId> =
            device.replica.missing_content_wants().into_iter().collect();
        for (parcel, label) in &labelled {
            if !label.answers.iter().any(|id| wants.contains(id)) {
                continue;
            }
            let taken =
                Self::take(&self.address, &mut self.token, device, post, &epoch, parcel).await?;
            match taken {
                Some(entries) => {
                    let word = compare(label, &entries, device);
                    if !self.believe(&parcel.id, word, &device.replica.frontier()) {
                        continue;
                    }
                    // Only fills what is held already; a position that is not
                    // comes with the history.
                    let _ = device.replica.receive_snapshot(&entries);
                }
                None => self.spoil(&parcel.id),
            }
        }
        device.refresh_cutoffs();
        if let Some(opened) = &self.opened {
            for (peer, note) in &opened.notes {
                device.replica.was_answered_without(*peer, &note.lacks);
            }
        }
        Ok(fetched)
    }

    /// Notes how a parcel's label compared; returns whether it holds.
    fn believe(&mut self, id: &[u8; 32], word: Word, frontier: &Frontier) -> bool {
        self.checked.remove(id);
        match word {
            Word::True => {
                self.checked.insert(*id);
            }
            Word::False => self.spoil(id),
            Word::Disagrees => {
                let at = frontier.clone();
                let disagrees = true;
                self.unfit.insert(*id, Unfit { at, disagrees });
            }
        }
        word == Word::True
    }

    /// Compares the labels that were not yet compared with what is in the
    /// parcels. A member that others know was removed can still sign a label
    /// here: it must not hide what somebody lacks. What this device holds
    /// itself it need not fetch, because a parcel's name says what is in it.
    async fn check_labels(
        &mut self,
        device: &Device,
        epoch: &Epoch,
        post: &impl Post,
    ) -> Result<(), MailboxError> {
        let Some(opened) = &self.opened else {
            return Ok(());
        };
        let open: Vec<_> = opened
            .contents
            .parcels
            .iter()
            .filter(|parcel| !self.checked.contains(&parcel.id))
            .filter(|parcel| {
                let unfit = self.unfit.get(&parcel.id);
                !unfit.is_some_and(|unfit| unfit.disagrees)
            })
            .filter_map(|parcel| {
                let label = opened.labels.get(&parcel.id)?.clone()?;
                (label.merge == MERGE_ALGORITHM).then(|| (parcel.clone(), label))
            })
            .collect();
        let frontier = device.replica.frontier();
        for (parcel, label) in open {
            let own = if label.answers.is_empty() {
                device.replica.whole_entries(label.runs.each())
            } else {
                Some(one_each(device, &label.answers))
            };
            let same =
                |entries: &Vec<Entry>| epoch.name_of(&seal::encode_entries(entries)) == parcel.id;
            let entries = match own.filter(same) {
                Some(entries) => Some(entries),
                None => {
                    Self::take(&self.address, &mut self.token, device, post, epoch, &parcel).await?
                }
            };
            let word = entries.map_or(Word::False, |entries| compare(&label, &entries, device));
            self.believe(&parcel.id, word, &frontier);
        }
        Ok(())
    }

    fn spoil(&mut self, id: &[u8; 32]) {
        self.checked.remove(id);
        if let Some(opened) = &mut self.opened {
            opened.labels.insert(*id, None);
        }
    }

    /// Reads the box when it changed, and applies the membership in it.
    async fn read_box(
        &mut self,
        device: &mut Device,
        now: u64,
        post: &impl Post,
    ) -> Result<(), MailboxError> {
        let known = self
            .opened
            .as_ref()
            .filter(|_| now.saturating_sub(self.read_at) < READ_ANEW)
            .map(|opened| (opened.contents.instance.clone(), opened.contents.change));
        let known = known
            .as_ref()
            .map(|(instance, change)| (&**instance, *change));
        let mut client = Self::client(&self.address, &mut self.token, device, post);
        let Some(contents) = client.contents(known).await? else {
            return Ok(());
        };
        let me = device.member_key();
        let at = seal::box_id(device.roster.create_op());
        let list = contents
            .keys
            .as_ref()
            .and_then(|keys| seal::open_key_list(&device.key, &at, keys));
        // Before anything else, as in a session: what a removed device may
        // still add is decided by it.
        if let Some(list) = &list
            && device.roster.receive(&list.ops).is_ok()
        {
            device.refresh_cutoffs();
        }
        let epoch = list.as_ref().map(|list| &list.epoch);
        let note_of = |key: &MemberKey, row: &BoxDevice| {
            let (signer, note) = epoch?.signed(Kind::Note, &key.0, row.note.as_ref()?)?;
            (signer == *key && device.roster.is_member(key)).then_some(())?;
            Note::decode(&note)
        };
        let notes: BTreeMap<MemberKey, Note> = contents
            .devices
            .iter()
            .filter_map(|(key, row)| Some((*key, note_of(key, row)?)))
            .collect();
        let labels = contents.parcels.iter().map(|parcel| {
            let label = epoch
                .and_then(|epoch| epoch.signed(Kind::Label, &parcel.id, &parcel.label))
                .filter(|(signer, _)| device.roster.is_member(signer))
                .and_then(|(_, label)| Label::decode(&label));
            (parcel.id, label)
        });
        let labels = labels.collect();
        let mine = contents.devices.get(&me).and_then(|row| row.note.as_ref());
        let mine = mine.map(|note| Sha256::digest(note).into());
        // An older box than this device has seen: a restored backup, or a
        // server that began anew.
        let older = contents.number < self.number
            || (self.instance == contents.instance && contents.change < self.change)
            || (!self.instance.is_empty() && self.instance != contents.instance)
            || (self.said.is_some() && contents.number == self.number && self.said != mine);
        if older {
            self.went_back = Some(now);
            self.said = None;
        }
        self.instance.clone_from(&contents.instance);
        self.change = contents.change;
        self.other_version = notes.values().any(|note| note.merge != MERGE_ALGORITHM);
        self.read_at = now;
        self.settled = None;
        // A box that was emptied has no notes. What they said is still true,
        // and saves sending all of it again.
        let before = self.opened.take().map(|opened| opened.notes);
        for (member, note) in before.into_iter().flatten() {
            if !notes.contains_key(&member) {
                self.remember(member, note, &contents, now);
            }
        }
        let there: BTreeSet<_> = contents.parcels.iter().map(|parcel| parcel.id).collect();
        self.unfit.retain(|id, _| there.contains(id));
        self.checked.retain(|id| there.contains(id));
        self.opened = Some(Opened {
            contents,
            list,
            notes,
            labels,
        });
        Ok(())
    }

    /// The entries of a parcel; `None` when it is not whole or not itself.
    async fn take(
        address: &Address,
        token: &mut Option<String>,
        device: &Device,
        post: &impl Post,
        epoch: &Epoch,
        parcel: &super::client::BoxParcel,
    ) -> Result<Option<Vec<Entry>>, MailboxError> {
        let mut client = Self::client(address, token, device, post);
        let mut content = Vec::new();
        for piece in 0..parcel.pieces {
            let Some(sealed) = client.piece(&parcel.id, piece).await? else {
                return Ok(None);
            };
            let Some(opened) = epoch.open_piece(&parcel.id, piece, parcel.pieces, &sealed) else {
                return Ok(None);
            };
            content.extend(opened);
        }
        if epoch.name_of(&content) != parcel.id {
            return Ok(None);
        }
        Ok(seal::decode_entries(&content))
    }

    /// Whether `list` may be written under: it was made by a member, for
    /// exactly the members this device knows, from exactly what it knows.
    fn is_current(&self, list: &KeyList, device: &Device) -> bool {
        let members: Vec<MemberKey> = device.roster.members().into_keys().collect();
        let ops: BTreeSet<_> = list.ops.iter().map(|op| op.id()).collect();
        list.number >= self.number
            && members.contains(&list.maker)
            && list.recipients == members
            && ops == device.roster.ids()
    }

    /// Says how far `device` has come, and leaves what the others lack. All
    /// that `device` holds must be saved. `gate` is asked before anything
    /// leaves whether these are the members at this moment.
    pub async fn send(
        &mut self,
        device: &Device,
        now: u64,
        post: &impl Post,
        host: &impl Gate,
    ) -> Result<Sent, MailboxError> {
        let me = device.member_key();
        let members: BTreeSet<MemberKey> = device.roster.members().into_keys().collect();
        if !members.contains(&me) {
            return Err(MailboxError::NotAMember);
        }
        let gate = || {
            host.still(&members)
                .then_some(())
                .ok_or(MailboxError::MembersChanged)
        };
        gate()?;
        let Some(opened) = &self.opened else {
            return Ok(Sent::default());
        };
        let current = opened
            .list
            .as_ref()
            .is_some_and(|list| self.is_current(list, device));
        if !current {
            self.make_list(device, &members, now, post, host).await?;
        }
        let Some(opened) = &self.opened else {
            return Ok(Sent::default());
        };
        let Some(list) = &opened.list else {
            return Ok(Sent::default());
        };
        let (number, epoch) = (list.number, list.epoch.clone());
        self.number = number;

        let frontier = device.replica.frontier();
        let own = device.replica.missing_content_wants();
        let start = Settled {
            change: opened.contents.change,
            number,
            frontier: frontier.clone(),
            ops: list.ops.len(),
            wants: own.clone(),
        };
        if self.settled.as_ref() == Some(&start) {
            return Ok(Sent::default());
        }

        // Who still needs something, and how far each has come.
        let mut trouble = false;
        let mut wants: BTreeSet<VersionId> = BTreeSet::new();
        let mut needs: Vec<Frontier> = Vec::new();
        let mut told: Vec<Option<Frontier>> = Vec::new();
        for member in members.iter().filter(|member| **member != me) {
            let note = opened.notes.get(member);
            if let Some(note) = note {
                wants.extend(&note.wants);
            }
            let Some(row) = opened.contents.devices.get(member) else {
                continue;
            };
            if row.left || row.age >= WAIT_FOR {
                continue;
            }
            told.push(note.map(|note| note.frontier.clone()));
            let seen = now.saturating_sub(row.age);
            let met = self.met.get(member).filter(|met| {
                // What it says itself later counts more: it may have lost
                // what it took from this device before it was saved.
                note.is_none() || !row.seen || seen <= met.at + SAME_TIME
            });
            let has = match (note, met) {
                (Some(note), Some(met)) => furthest(&note.frontier, &met.frontier),
                (None, Some(met)) => met.frontier.clone(),
                (Some(note), None) => note.frontier.clone(),
                (None, None) => Frontier::new(),
            };
            if device.replica.check_frontier(&has).is_err() {
                // As in a session: nothing goes to a device whose history
                // disagrees, and it is said.
                trouble = true;
                continue;
            }
            needs.push(has);
        }
        self.trouble = trouble;

        // Word first: the others can delete, and one that comes in the middle
        // of the uploads knows what is still to come.
        let helps: BTreeSet<VersionId> = device
            .replica
            .entries_for_versions(&wants.iter().copied().collect::<Vec<_>>())
            .iter()
            .map(|entry| entry.version.id())
            .collect();
        let note = Note {
            merge: MERGE_ALGORITHM,
            frontier: frontier.clone(),
            wants: own.into_iter().take(MOST_WANTS).collect(),
            lacks: wants.difference(&helps).copied().take(MOST_WANTS).collect(),
        };
        if opened.notes.get(&me) != Some(&note) {
            let sealed = epoch
                .sign(&device.key, Kind::Note, &me.0, &note.encode())
                .ok_or(MailboxError::TooLong)?;
            gate()?;
            // Until the answer is here nobody knows which one is there.
            self.said = None;
            Self::client(&self.address, &mut self.token, device, post)
                .put_note(number, &sealed)
                .await?;
            self.said = Some(Sha256::digest(&sealed).into());
            if let Some(opened) = &mut self.opened {
                opened.notes.insert(me, note);
            }
        }
        self.check_labels(device, &epoch, post).await?;
        let opened = self.opened.as_ref().expect("read above");

        let mut held = Runs::default();
        let mut answered: BTreeSet<VersionId> = BTreeSet::new();
        for (id, label) in &opened.labels {
            if let Some(label) = label
                && self.checked.contains(id)
            {
                if label.answers.is_empty() {
                    held.add_all(&label.runs);
                }
                answered.extend(&label.answers);
            }
        }
        let mut sent = Sent::default();
        let missing: Vec<Entry> = shortest(needs.iter())
            .map(|least| device.replica.missing_for(&least))
            .unwrap_or_default()
            .into_iter()
            .filter(|entry| !held.holds(&entry.author, entry.seq, entry.seq + 1))
            .collect();
        let mut up: Vec<(Label, Vec<Entry>)> = Vec::new();
        for portion in portions(missing, usize::MAX) {
            let label = Label {
                merge: MERGE_ALGORITHM,
                runs: Runs::of(&portion),
                answers: Vec::new(),
            };
            up.push((label, portion));
        }
        let asked: Vec<VersionId> = helps.difference(&answered).copied().collect();
        for portion in portions(one_each(device, &asked), MOST_ANSWERS) {
            let label = Label {
                merge: MERGE_ALGORITHM,
                runs: Runs::of(&portion),
                answers: portion.iter().map(|entry| entry.version.id()).collect(),
            };
            up.push((label, portion));
        }

        // What nobody waits for any more, what does not open, and what is in
        // another parcel too.
        let mut done: Vec<[u8; 32]> = Vec::new();
        let mut kept: Vec<(u64, usize, [u8; 32], &Label)> = Vec::new();
        for (index, parcel) in opened.contents.parcels.iter().enumerate() {
            let Some(label) = opened.labels.get(&parcel.id).and_then(Option::as_ref) else {
                done.push(parcel.id);
                continue;
            };
            if !label.answers.is_empty() {
                if !label.answers.iter().any(|id| wants.contains(id)) {
                    done.push(parcel.id);
                }
            } else if label.runs.reached_by(&frontier)
                && told.iter().all(|told| {
                    told.as_ref()
                        .is_some_and(|told| label.runs.reached_by(told))
                })
            {
                done.push(parcel.id);
            } else if self.checked.contains(&parcel.id) {
                kept.push((parcel.size, index, parcel.id, label));
            }
        }
        // The same choice on every device: the largest first, then the oldest.
        kept.sort_by_key(|(size, index, ..)| (std::cmp::Reverse(*size), *index));
        let mut covered = Runs::default();
        let mut small: Vec<([u8; 32], &Label)> = Vec::new();
        for (size, _, id, label) in &kept {
            // Only what this device holds itself.
            if label.runs.within(&covered) && label.runs.reached_by(&frontier) {
                done.push(*id);
                continue;
            }
            covered.add_all(&label.runs);
            if *size <= SMALL {
                small.push((*id, label));
            }
        }
        let mut replaced: Vec<[u8; 32]> = Vec::new();
        if small.len() >= MANY_SMALL {
            let mut runs = Runs::default();
            for (_, label) in &small {
                runs.add_all(&label.runs);
            }
            // The bytes of an old version may be given up here and still be
            // in the parcel: then the parcels stay as they are.
            if runs.reached_by(&frontier)
                && let Some(entries) = device.replica.whole_entries(runs.each())
            {
                for portion in portions(entries, usize::MAX) {
                    let label = Label {
                        merge: MERGE_ALGORITHM,
                        runs: Runs::of(&portion),
                        answers: Vec::new(),
                    };
                    up.push((label, portion));
                }
                replaced = small.iter().map(|(id, _)| *id).collect();
            }
        }

        let mut client = Self::client(&self.address, &mut self.token, device, post);
        // Room first, where that loses nothing.
        for id in &done {
            gate()?;
            client.delete_parcel(number, id).await?;
            sent.deleted += 1;
        }
        let mut names = BTreeSet::new();
        for (label, entries) in &up {
            gate()?;
            let content = seal::encode_entries(entries);
            let name = epoch.name_of(&content);
            names.insert(name);
            let pieces = content.len().div_ceil(PIECE) as u32;
            let there = if pieces > 1 {
                client.pieces_of(&name).await?
            } else {
                Vec::new()
            };
            for (index, piece) in content.chunks(PIECE).enumerate() {
                let index = index as u32;
                if there.contains(&index) {
                    continue;
                }
                gate()?;
                let sealed = epoch
                    .seal_piece(&name, index, pieces, piece)
                    .ok_or(MailboxError::TooLong)?;
                client.put_piece(number, &name, index, &sealed).await?;
            }
            let label = epoch
                .sign(&device.key, Kind::Label, &name, &label.encode())
                .ok_or(MailboxError::TooLong)?;
            gate()?;
            client.finish_parcel(number, &name, pieces, &label).await?;
            sent.left += 1;
        }
        for id in replaced.iter().filter(|id| !names.contains(*id)) {
            gate()?;
            client.delete_parcel(number, id).await?;
            sent.deleted += 1;
        }
        self.settled = Some(start);
        Ok(sent)
    }

    /// Makes the next key list. A new key when somebody the old one was made
    /// for is no member, or when it cannot be known.
    async fn make_list(
        &mut self,
        device: &Device,
        members: &BTreeSet<MemberKey>,
        now: u64,
        post: &impl Post,
        gate: &impl Gate,
    ) -> Result<(), MailboxError> {
        let Some(opened) = &mut self.opened else {
            return Ok(());
        };
        let at = seal::box_id(device.roster.create_op());
        let recipients: Vec<MemberKey> = members.iter().copied().collect();
        let goes_on = opened.list.as_ref().filter(|list| {
            list.number >= self.number
                && members.contains(&list.maker)
                && list.recipients.iter().all(|key| members.contains(key))
        });
        let (epoch, empty) = match goes_on {
            Some(list) => (list.epoch.clone(), false),
            None => (Epoch::new(at), true),
        };
        let before = opened.contents.number;
        let number = before.max(self.number).saturating_add(1);
        let ops = device.roster_ordered_ops();
        let keys = seal::key_list(&device.key, &epoch, number, &recipients, &ops)?;
        // A list with a device on it that is removed at this moment would let
        // it in again, and the others would seal for it.
        let held = gate.hold().await.ok_or(MailboxError::MembersChanged)?;
        if !gate.still(members) {
            return Err(MailboxError::MembersChanged);
        }
        Self::client(&self.address, &mut self.token, device, post)
            .put_keys(before, number, &recipients, empty, &keys)
            .await?;
        drop(held);
        self.number = number;
        self.said = None;
        if empty {
            // Their notes went with the box. What they said is still true,
            // and saves sending all of it again.
            opened.contents.parcels.clear();
            opened.labels.clear();
            let notes = std::mem::take(&mut opened.notes);
            let contents = opened.contents.clone();
            for (member, note) in notes {
                self.remember(member, note, &contents, now);
            }
        }
        let Some(opened) = &mut self.opened else {
            return Ok(());
        };
        opened
            .contents
            .devices
            .retain(|key, _| members.contains(key));
        for member in members {
            let new = BoxDevice {
                age: 0,
                seen: false,
                left: false,
                note: None,
            };
            opened.contents.devices.entry(*member).or_insert(new);
        }
        opened.contents.number = number;
        opened.list = Some(KeyList {
            number,
            maker: device.member_key(),
            recipients,
            ops,
            epoch,
        });
        Ok(())
    }

    /// Keeps how far a member said it was when it was last at the server.
    fn remember(&mut self, member: MemberKey, note: Note, contents: &Contents, now: u64) {
        let age = contents.devices.get(&member).map_or(0, |row| row.age);
        let at = now.saturating_sub(age);
        if self.met.get(&member).is_none_or(|met| met.at < at) {
            let frontier = note.frontier;
            self.met.insert(member, Met { at, frontier });
        }
    }

    /// A label for the parcel `id` that says what a changed app of a member
    /// could say: these log positions, and whose bytes it answers with.
    #[doc(hidden)]
    pub fn label_for_tests(
        &self,
        device: &Device,
        id: &[u8; 32],
        runs: &[(Author, u64, u64)],
        answers: &[VersionId],
    ) -> Option<Vec<u8>> {
        let mut label = Label {
            merge: MERGE_ALGORITHM,
            runs: Runs::default(),
            answers: answers.to_vec(),
        };
        for (author, from, to) in runs {
            label.runs.add(author, *from, *to);
        }
        let epoch = &self.opened.as_ref()?.list.as_ref()?.epoch;
        epoch.sign(&device.key, Kind::Label, id, &label.encode())
    }

    /// The name of the box, for tests and tools that look at the server.
    pub fn box_name(device: &Device) -> String {
        hex(&seal::box_id(device.roster.create_op()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::RecoveryKit;

    #[test]
    fn a_label_counts_only_for_what_is_there() {
        let mut device = Device::first(&RecoveryKit::generate().root_key(""), "Laptop");
        device.replica.write("A.md", Some(b"one".to_vec()));
        device.replica.write("A.md", None);
        let entries = device.replica.missing_for(&Frontier::new());
        let mut label = Label {
            merge: MERGE_ALGORITHM,
            runs: Runs::of(&entries),
            answers: Vec::new(),
        };
        assert_eq!(compare(&label, &entries, &device), Word::True);
        assert_eq!(compare(&label, &entries[..1], &device), Word::False);
        // Bytes that were asked for: a version without any answers nothing.
        let ids: Vec<_> = entries.iter().map(|entry| entry.version.id()).collect();
        label.answers.clone_from(&ids);
        assert_eq!(compare(&label, &entries, &device), Word::False);
        label.answers.truncate(1);
        label.runs = Runs::of(&entries[..1]);
        assert_eq!(compare(&label, &entries[..1], &device), Word::True);
        // The right positions with somebody else's text.
        let mut other = entries[..1].to_vec();
        other[0].version.path = "B.md".into();
        label.answers.clear();
        assert_eq!(compare(&label, &other, &device), Word::Disagrees);
    }
}
