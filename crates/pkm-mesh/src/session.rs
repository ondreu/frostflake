//! Two devices syncing over any ordered, reliable connection (a QUIC
//! stream, a TCP stream with Noise, a pipe in a test). The connection
//! carries whole messages; [`Conn`] frames them.
//!
//! The order follows Iris's transport requirements (`docs/p2p.md`):
//!
//! 1. `Hello` both ways: the same vault and merge algorithm.
//! 2. `Proof` both ways: each device signs the other's random challenge and
//!    the connection's channel binding with its device key, so a relay or
//!    a man in the middle cannot pose as a device.
//! 3. Membership: all operations each side lacks, applied and saved, then
//!    both decide whether the other is a member. Nothing else is sent to a
//!    device that is not.
//! 4. Vault history: log summaries, then the entries each side lacks;
//!    each side saves before it sends and after it receives.
//!
//! One side starts (the initiator) and the two take turns, so blocking
//! connections never wait on each other with full buffers.

use std::collections::BTreeSet;

pub use pkm_pairing::{AUTH_CAP, AsyncConn, Conn, PRE_AUTH_CAP, ROSTER_CAP};
pub use pkm_pairing::{Blocking, at_once};

use crate::{
    Author, Device, Entry, Frontier, Hash, MERGE_ALGORITHM, SyncError, VersionId,
    membership::{MemberKey, Op, OpId, RosterError, Signer},
    store::{Reader, put_bytes, put_entry, put_op},
};

/// Saving the device: called before sending history and after receiving.
pub trait Save {
    fn save(&mut self, device: &mut Device) -> Result<(), String>;
}

/// No saving, for tests and in-memory devices.
pub struct NoSave;

impl Save for NoSave {
    fn save(&mut self, device: &mut Device) -> Result<(), String> {
        device.sync();
        Ok(())
    }
}

#[derive(Debug)]
pub enum SessionError {
    Io(std::io::Error),
    /// A message that does not parse or comes out of order.
    Protocol,
    OtherVault,
    /// The peer uses a different merge algorithm (and must update).
    MergeAlgorithm {
        ours: u16,
        theirs: u16,
    },
    /// The peer's proof of its device key is wrong.
    BadProof,
    /// The named device is not a member (by our membership, or the peer
    /// said so of us).
    NotMember(MemberKey),
    Roster(RosterError),
    Sync(SyncError),
    Save(String),
}

impl From<std::io::Error> for SessionError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

/// The application protocol on the internet path, so an endpoint never
/// mistakes another application for a device.
pub const ALPN: &[u8] = b"pkm-mesh/1";
/// The TLS exporter label of [`Conn::binding`] there.
pub const BINDING_LABEL: &[u8] = b"pkm-mesh session binding";

const HELLO: u8 = 1;
const PROOF: u8 = 2;
const OPS: u8 = 3;
const VERDICT: u8 = 4;
const HISTORY: u8 = 5;
pub(crate) const PRIVATE: u8 = 6;
pub(crate) const QUESTION: u8 = 7;
pub(crate) const ANSWER: u8 = 8;
/// The last thing after a session ([`crate::pace`]).
pub(crate) const PACE: u8 = 12;
/// The hello of a connection for one question.
const HELLO_ASK: u8 = 9;
/// The hello of a guest ([`crate::guest`]).
pub(crate) const HELLO_GUEST: u8 = 10;
/// The same of somebody who has a link ([`crate::link`]).
pub(crate) const HELLO_LINK: u8 = 11;

pub struct Hello {
    pub create: OpId,
    pub merge: u16,
    pub key: MemberKey,
    pub challenge: [u8; 32],
}

pub fn hello(hello: &Hello) -> Vec<u8> {
    let mut out = vec![HELLO];
    out.extend(hello.create.0);
    out.extend(hello.merge.to_be_bytes());
    out.extend(hello.key.0);
    out.extend(hello.challenge);
    out
}

/// Refuses a peer that does not speak this build's merge algorithm.
fn check_merge(theirs: u16) -> Result<(), SessionError> {
    if theirs != MERGE_ALGORITHM {
        return Err(SessionError::MergeAlgorithm {
            ours: MERGE_ALGORITHM,
            theirs,
        });
    }
    Ok(())
}

pub fn parse_hello(bytes: &[u8]) -> Option<Hello> {
    let mut reader = Reader(bytes);
    (reader.u8()? == HELLO).then_some(())?;
    let create = Hash(reader.take(32)?.try_into().ok()?);
    let merge = u16::from_be_bytes(reader.take(2)?.try_into().ok()?);
    let key = reader.key()?;
    let challenge = reader.take(32)?.try_into().ok()?;
    reader.0.is_empty().then_some(Hello {
        create,
        merge,
        key,
        challenge,
    })
}

/// What a device signs to prove its key on this connection.
pub fn proof_message(
    binding: &[u8; 32],
    challenge: &[u8; 32],
    prover: &MemberKey,
    verifier: &MemberKey,
) -> Vec<u8> {
    let mut out = b"pkm-mesh session 1\0".to_vec();
    out.extend(binding);
    out.extend(challenge);
    out.extend(prover.0);
    out.extend(verifier.0);
    out
}

pub fn ops_message(have: Option<&BTreeSet<OpId>>, ops: &[Op]) -> Vec<u8> {
    let mut out = vec![OPS];
    match have {
        Some(have) => {
            out.push(1);
            out.extend((have.len() as u64).to_be_bytes());
            for id in have {
                out.extend(id.0);
            }
        }
        None => out.push(0),
    }
    out.extend((ops.len() as u64).to_be_bytes());
    for op in ops {
        let mut encoded = Vec::new();
        put_op(&mut encoded, op);
        put_bytes(&mut out, &encoded);
    }
    out
}

pub fn parse_ops(bytes: &[u8]) -> Option<(Option<BTreeSet<OpId>>, Vec<Op>)> {
    let mut reader = Reader(bytes);
    (reader.u8()? == OPS).then_some(())?;
    let have = match reader.u8()? {
        0 => None,
        1 => Some(reader.hashes()?.into_iter().collect()),
        _ => return None,
    };
    let count = reader.count()?;
    let mut ops = Vec::with_capacity(count);
    for _ in 0..count {
        let encoded = reader.bytes()?;
        let mut inner = Reader(&encoded);
        let op = inner.op()?;
        inner.0.is_empty().then_some(())?;
        ops.push(op);
    }
    reader.0.is_empty().then_some((have, ops))
}

pub fn history_message(frontier: Option<&Frontier>, entries: &[Entry]) -> Vec<u8> {
    let mut out = vec![HISTORY];
    match frontier {
        Some(frontier) => {
            out.push(1);
            out.extend((frontier.len() as u64).to_be_bytes());
            for (author, (count, hash)) in frontier {
                put_bytes(&mut out, author.device.as_bytes());
                out.extend(author.incarnation.to_be_bytes());
                out.extend(count.to_be_bytes());
                out.extend(hash.0);
            }
        }
        None => out.push(0),
    }
    out.extend((entries.len() as u64).to_be_bytes());
    for entry in entries {
        let mut encoded = Vec::new();
        put_entry(&mut encoded, entry);
        put_bytes(&mut out, &encoded);
    }
    out
}

pub fn parse_history(bytes: &[u8]) -> Option<(Option<Frontier>, Vec<Entry>)> {
    let mut reader = Reader(bytes);
    (reader.u8()? == HISTORY).then_some(())?;
    let frontier = match reader.u8()? {
        0 => None,
        1 => {
            let count = reader.count()?;
            let mut frontier = Frontier::new();
            for _ in 0..count {
                let device = reader.text()?;
                let incarnation = reader.u32()?;
                let length = reader.u64()?;
                let hash = Hash(reader.take(32)?.try_into().ok()?);
                frontier.insert(
                    Author {
                        device,
                        incarnation,
                    },
                    (length, hash),
                );
            }
            Some(frontier)
        }
        _ => return None,
    };
    let count = reader.count()?;
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        let encoded = reader.bytes()?;
        let mut inner = Reader(&encoded);
        let entry = inner.entry()?;
        inner.0.is_empty().then_some(())?;
        entries.push(entry);
    }
    reader.0.is_empty().then_some((frontier, entries))
}

pub fn verdict(member: bool) -> Vec<u8> {
    vec![VERDICT, member as u8]
}

/// History moves in rounds of at most this many bytes of entry content
/// (one entry always moves, so a single large attachment is one round).
/// A drop mid-transfer then costs one round, not the whole history, and
/// every landed round is applied and saved before the next is sent — this
/// is what makes repeated drops converge instead of starving (bug B1).
pub const MAX_HISTORY_CHUNK: usize = 4 * 1024 * 1024;

/// The next history round from `entries` starting at `from`: a prefix of
/// at most [`MAX_HISTORY_CHUNK`] bytes of content (at least one entry),
/// and the cursor after it. The full list is computed once per session
/// (see step 4 in [`run_gated`]); slicing it here keeps rounds linear.
fn chunk_from(entries: &[Entry], from: usize) -> (&[Entry], usize) {
    let mut next = from;
    let mut bytes = 0usize;
    while next < entries.len() {
        let size = entries[next].version.content_bytes().map_or(0, |c| c.len());
        if next > from && bytes + size > MAX_HISTORY_CHUNK {
            break;
        }
        bytes += size;
        next += 1;
    }
    (&entries[from..next], next)
}

pub fn parse_verdict(bytes: &[u8]) -> Option<bool> {
    match bytes {
        [VERDICT, 0] => Some(false),
        [VERDICT, 1] => Some(true),
        _ => None,
    }
}

pub(crate) fn random_challenge() -> [u8; 32] {
    let mut challenge = [0u8; 32];
    getrandom::fill(&mut challenge).expect("the system random generator works");
    challenge
}

/// What the session learned about the peer.
#[derive(Debug, PartialEq, Eq)]
pub struct Outcome {
    pub peer: MemberKey,
    /// Entries received.
    pub received: usize,
    /// Entries sent.
    pub sent: usize,
}

/// A fetch-on-demand wants message (bug B2): HISTORY byte, tag 2, then
/// the wanted version ids. The peer replies with the entries it holds
/// loaded as ordinary None-frontier rounds (see `recv_round`).
pub fn wants_message(wants: &[VersionId]) -> Vec<u8> {
    let mut out = vec![HISTORY, 2];
    out.extend((wants.len() as u64).to_be_bytes());
    for want in wants {
        out.extend(want.0);
    }
    out
}

/// Parses a wants message, if `bytes` is one.
pub fn parse_wants(bytes: &[u8]) -> Option<Vec<VersionId>> {
    let mut reader = Reader(bytes);
    (reader.u8()? == HISTORY).then_some(())?;
    (reader.u8()? == 2).then_some(())?;
    let count = reader.count()?;
    let mut wants = Vec::with_capacity(count);
    for _ in 0..count {
        wants.push(Hash(reader.take(32)?.try_into().ok()?));
    }
    reader.0.is_empty().then_some(wants)
}

/// Sends entries as None-frontier rounds in bounded chunks, ending
/// with an empty round so the peer knows the reply is complete.
async fn send_entries(conn: &mut impl AsyncConn, entries: &[Entry]) -> Result<(), SessionError> {
    let mut cursor = 0usize;
    while cursor < entries.len() {
        let (chunk, next) = chunk_from(entries, cursor);
        cursor = next;
        conn.send(&history_message(None, chunk)).await?;
    }
    // Exactly one empty terminator round: the peer reads until it.
    conn.send(&history_message(None, &[])).await?;
    Ok(())
}

/// Receives entry rounds (None frontier) until the empty terminator,
/// applying each via `receive_snapshot` (twin-resolving dropped cells).
async fn recv_entries(
    device: &mut Device,
    save: &mut dyn Save,
    conn: &mut impl AsyncConn,
    received: &mut usize,
) -> Result<(), SessionError> {
    loop {
        let (frontier, entries) =
            parse_history(&conn.recv().await?).ok_or(SessionError::Protocol)?;
        match frontier {
            None => {
                let done = entries.is_empty();
                *received += device
                    .replica
                    .receive_snapshot(&entries)
                    .map_err(SessionError::Sync)?;
                device.refresh_cutoffs();
                save.save(device).map_err(SessionError::Save)?;
                if done {
                    return Ok(());
                }
            }
            Some(frontier) => {
                // The peer may lag one round behind our drain point and
                // send its final (empty) history round first; apply any
                // entries and keep reading for the reply rounds.
                device
                    .replica
                    .check_frontier(&frontier)
                    .map_err(SessionError::Sync)?;
                *received += device
                    .replica
                    .receive(&entries)
                    .map_err(SessionError::Sync)?;
                device.refresh_cutoffs();
                save.save(device).map_err(SessionError::Save)?;
            }
        }
    }
}

/// Receives one history round, transparently consuming any
/// full-state snapshot extras (frontier `None`, bug B2) that precede it:
/// a snapshot is applied and saved, then the next round is read. Returns
/// the peer frontier and the round's entries (already frontier-checked;
/// the caller still applies them with `receive`).
async fn recv_round(
    device: &mut Device,
    save: &mut dyn Save,
    conn: &mut impl AsyncConn,
    received: &mut usize,
) -> Result<(Frontier, Vec<Entry>), SessionError> {
    loop {
        let (frontier, entries) =
            parse_history(&conn.recv().await?).ok_or(SessionError::Protocol)?;
        match frontier {
            None => {
                *received += device
                    .replica
                    .receive_snapshot(&entries)
                    .map_err(SessionError::Sync)?;
                device.refresh_cutoffs();
                save.save(device).map_err(SessionError::Save)?;
            }
            Some(frontier) => {
                device
                    .replica
                    .check_frontier(&frontier)
                    .map_err(SessionError::Sync)?;
                return Ok((frontier, entries));
            }
        }
    }
}

/// A connection whose first message was read already, to see what it is for
/// ([`Purpose::of`]): the session reads it once more.
pub struct Opened<'a, C: ?Sized> {
    conn: &'a mut C,
    first: Option<Vec<u8>>,
}

impl<'a, C: ?Sized> Opened<'a, C> {
    pub fn new(conn: &'a mut C, first: Vec<u8>) -> Self {
        Self {
            conn,
            first: Some(first),
        }
    }
}

impl Conn for Opened<'_, dyn Conn + '_> {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.conn.send(message)
    }
    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        self.first.take().map_or_else(|| self.conn.recv(), Ok)
    }
    fn proved(&mut self) {
        self.conn.proved();
    }
    fn authenticate(&mut self) {
        self.conn.authenticate();
    }
    fn binding(&self) -> [u8; 32] {
        self.conn.binding()
    }
    fn through_relay(&self) -> bool {
        self.conn.through_relay()
    }
    fn patience(&mut self, limit: std::time::Duration) {
        self.conn.patience(limit);
    }
}

impl<C: AsyncConn> AsyncConn for Opened<'_, C> {
    async fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.conn.send(message).await
    }
    async fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        match self.first.take() {
            Some(first) => Ok(first),
            None => self.conn.recv().await,
        }
    }
    fn proved(&mut self) {
        self.conn.proved();
    }
    fn authenticate(&mut self) {
        self.conn.authenticate();
    }
    fn binding(&self) -> [u8; 32] {
        self.conn.binding()
    }
    fn patience(&mut self, limit: std::time::Duration) {
        self.conn.patience(limit);
    }
    async fn pause(&mut self, time: std::time::Duration) {
        self.conn.pause(time).await;
    }
}

/// Runs one sync with a peer. `initiator` is true on the side that opened
/// the connection.
pub fn run(
    device: &mut Device,
    save: &mut dyn Save,
    conn: &mut dyn Conn,
    initiator: bool,
) -> Result<Outcome, SessionError> {
    run_gated(device, save, conn, initiator, &|_| true)
}

/// [`run`] with a gate checked before every history round is sent:
/// `on_round(peer) == false` aborts the session with
/// [`SessionError::NotMember`] before that round's entries leave this
/// device (entries already received stay applied). A caller running the
/// session on a snapshot without holding the device lock uses it to stop
/// sending to a peer the live device has since learned was removed.
pub fn run_gated(
    device: &mut Device,
    save: &mut dyn Save,
    conn: &mut dyn Conn,
    initiator: bool,
    on_round: &dyn Fn(&MemberKey) -> bool,
) -> Result<Outcome, SessionError> {
    at_once(run_async(
        device,
        save,
        &mut Blocking(conn),
        initiator,
        on_round,
    ))
}

/// [`run_gated`] for a connection that cannot block. A session that is
/// dropped half way leaves in `device` whatever landed before.
pub async fn run_async(
    device: &mut Device,
    save: &mut dyn Save,
    conn: &mut impl AsyncConn,
    initiator: bool,
    on_round: &dyn Fn(&MemberKey) -> bool,
) -> Result<Outcome, SessionError> {
    let peer = greet(device, save, conn, initiator, Purpose::Sync).await?;

    // 4. History, in bounded chunks applied as they arrive, with each side
    // saving after it receives. One atomic message per direction (the old
    // shape) loses the whole transfer when the connection drops part way
    // through a long one — under churn those drops repeat at the same
    // point and the pair starves (bug B1). Chunking bounds the loss to a
    // chunk and keeps every landed chunk. Rounds repeat until one moves
    // nothing either way. The `HISTORY` wire shape is unchanged.
    //
    // Each side computes its missing list ONCE, from the peer's first
    // frontier, and walks it with a cursor: recomputing (and cloning) the
    // whole missing list every round made a session quadratic in the
    // delta — measured at ~130 s for a 327-entry transfer before this
    // cursor form. Prefixes of one dependency-ordered list stay
    // applicable at the receiver, whose frontier only advances by them.
    let mut sent = 0;
    let mut received = 0;
    if initiator {
        conn.send(&history_message(Some(&device.replica.frontier()), &[]))
            .await?;
        let mut to_send: Vec<Entry> = Vec::new();
        let mut cursor = 0usize;
        loop {
            let (frontier, entries) = recv_round(device, save, conn, &mut received).await?;
            if cursor == 0 && to_send.is_empty() {
                // No snapshot fallback (bug B2): compaction keeps the
                // whole log index, so a peer behind the floor still
                // prefix-agrees and the normal chunked rounds carry it
                // across. A per-session snapshot duplicated the delta
                // on the wire and churn sessions never finished.
                to_send = device.replica.missing_for(&frontier);
            }
            received += device
                .replica
                .receive(&entries)
                .map_err(SessionError::Sync)?;
            device.refresh_cutoffs();
            save.save(device).map_err(SessionError::Save)?;
            if !on_round(&peer) {
                return Err(SessionError::NotMember(peer));
            }
            let (mine, next) = chunk_from(&to_send, cursor);
            cursor = next;
            sent += mine.len();
            let drained = entries.is_empty() && mine.is_empty();
            conn.send(&history_message(Some(&device.replica.frontier()), mine))
                .await?;
            if drained {
                break;
            }
        }
        // Fetch-on-demand (bug B2): ask for dropped content we need
        // (merge bases, live heads), receive replies, then answer the
        // responder's wants (read after our reply round below).
        let wants = device.replica.missing_content_wants();
        conn.send(&wants_message(&wants)).await?;
        recv_entries(device, save, conn, &mut received).await?;
        device.replica.was_answered_by(peer);
        let wants = parse_wants(&conn.recv().await?).ok_or(SessionError::Protocol)?;
        let reply = device.replica.entries_for_versions(&wants);
        send_entries(conn, &reply).await?;
    } else {
        let (frontier, _) = parse_history(&conn.recv().await?).ok_or(SessionError::Protocol)?;
        let frontier = frontier.ok_or(SessionError::Protocol)?;
        device
            .replica
            .check_frontier(&frontier)
            .map_err(SessionError::Sync)?;
        let to_send = device.replica.missing_for(&frontier);
        let mut cursor = 0usize;
        let mut pending_wants: Option<Vec<VersionId>> = None;
        loop {
            if !on_round(&peer) {
                return Err(SessionError::NotMember(peer));
            }
            let (mine, next) = chunk_from(&to_send, cursor);
            cursor = next;
            sent += mine.len();
            let sent_empty = mine.is_empty();
            conn.send(&history_message(Some(&device.replica.frontier()), mine))
                .await?;
            // The initiator may finish sending a round before us and
            // move to fetch-on-demand while we still owe rounds: accept
            // its wants message at any round boundary (bug B2).
            let mut round_wants: Option<Vec<VersionId>> = None;
            let entries = loop {
                let raw = conn.recv().await?;
                if let Some(w) = parse_wants(&raw) {
                    round_wants = Some(w);
                    break Vec::new();
                }
                let (frontier, entries) = parse_history(&raw).ok_or(SessionError::Protocol)?;
                match frontier {
                    None => {
                        received += device
                            .replica
                            .receive_snapshot(&entries)
                            .map_err(SessionError::Sync)?;
                        device.refresh_cutoffs();
                        save.save(device).map_err(SessionError::Save)?;
                    }
                    Some(frontier) => {
                        device
                            .replica
                            .check_frontier(&frontier)
                            .map_err(SessionError::Sync)?;
                        break entries;
                    }
                }
            };
            received += device
                .replica
                .receive(&entries)
                .map_err(SessionError::Sync)?;
            device.refresh_cutoffs();
            save.save(device).map_err(SessionError::Save)?;
            if round_wants.is_some() {
                pending_wants = round_wants;
                break;
            }
            if sent_empty && entries.is_empty() {
                break;
            }
        }
        // Fetch-on-demand (bug B2): answer the initiator's wants,
        // state our own, then receive the initiator's reply entries.
        let wants = match pending_wants {
            Some(w) => w,
            None => parse_wants(&conn.recv().await?).ok_or(SessionError::Protocol)?,
        };
        let reply = device.replica.entries_for_versions(&wants);
        send_entries(conn, &reply).await?;
        let own = device.replica.missing_content_wants();
        conn.send(&wants_message(&own)).await?;
        recv_entries(device, save, conn, &mut received).await?;
        device.replica.was_answered_by(peer);
    }
    Ok(Outcome {
        peer,
        received,
        sent,
    })
}

/// What a connection between two devices is for: the first byte of its
/// first message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Purpose {
    /// A whole session ([`run_async`]).
    Sync = HELLO,
    /// One question, which waits for no session ([`crate::ask`]).
    Ask = HELLO_ASK,
    /// A private session, which is with no member ([`crate::guest`]).
    Guest = HELLO_GUEST,
    /// Somebody with a link, who wants to be let in ([`crate::link`]).
    Link = HELLO_LINK,
}

impl Purpose {
    /// What the device that connected wants, by its first message. Anything
    /// unknown is left to the session, which refuses it.
    pub fn of(first: &[u8]) -> Self {
        match first.first() {
            Some(&HELLO_ASK) => Self::Ask,
            Some(&HELLO_GUEST) => Self::Guest,
            Some(&HELLO_LINK) => Self::Link,
            _ => Self::Sync,
        }
    }
}

/// Steps 1 to 3 of a session: the same vault, proofs of both device keys,
/// the membership both know together, and both verdicts. Returns the other
/// device, which is a member now, as this one is for it.
pub(crate) async fn greet(
    device: &mut Device,
    save: &mut dyn Save,
    conn: &mut impl AsyncConn,
    initiator: bool,
    purpose: Purpose,
) -> Result<MemberKey, SessionError> {
    // Whatever this device holds is saved before any of it leaves.
    save.save(device).map_err(SessionError::Save)?;
    let me = device.member_key();
    let mine = Hello {
        create: device.roster.create_op().id(),
        merge: MERGE_ALGORITHM,
        key: me,
        challenge: random_challenge(),
    };
    let binding = conn.binding();

    // 1. Hello.
    let mut greeting = hello(&mine);
    greeting[0] = purpose as u8;
    let mut theirs = exchange(conn, initiator, greeting).await?;
    // Both ends mean the same kind of connection.
    if theirs.first() != Some(&(purpose as u8)) {
        return Err(SessionError::Protocol);
    }
    theirs[0] = HELLO;
    let theirs = parse_hello(&theirs).ok_or(SessionError::Protocol)?;
    if theirs.create != mine.create {
        return Err(SessionError::OtherVault);
    }
    check_merge(theirs.merge)?;
    let peer = theirs.key;

    // 2. Proofs of the device keys, bound to this connection.
    let signature = device
        .key
        .sign(&proof_message(&binding, &theirs.challenge, &me, &peer));
    let mut proof = vec![PROOF];
    proof.extend(signature);
    let their_proof = exchange(conn, initiator, proof).await?;
    let [PROOF, signature @ ..] = their_proof.as_slice() else {
        return Err(SessionError::Protocol);
    };
    let signature: [u8; 64] = signature.try_into().map_err(|_| SessionError::Protocol)?;
    let key =
        ed25519_dalek::VerifyingKey::from_bytes(&peer.0).map_err(|_| SessionError::BadProof)?;
    key.verify_strict(
        &proof_message(&binding, &mine.challenge, &peer, &me),
        &ed25519_dalek::Signature::from_bytes(&signature),
    )
    .map_err(|_| SessionError::BadProof)?;
    // The peer proved a device key on this connection, though maybe not a
    // member's: only OPS and VERDICT come next, so only they get room.
    conn.proved();

    // 3. Membership: the initiator sends what it has, the responder
    // answers with what the initiator lacks and what it has, and the
    // initiator sends what the responder lacks.
    if initiator {
        conn.send(&ops_message(Some(&device.roster.ids()), &[]))
            .await?;
        let (have, ops) = parse_ops(&conn.recv().await?).ok_or(SessionError::Protocol)?;
        let have = have.ok_or(SessionError::Protocol)?;
        device.roster.receive(&ops).map_err(SessionError::Roster)?;
        conn.send(&ops_message(None, &device.roster.missing_for(&have)))
            .await?;
    } else {
        let (have, _) = parse_ops(&conn.recv().await?).ok_or(SessionError::Protocol)?;
        let have = have.ok_or(SessionError::Protocol)?;
        let reply = ops_message(
            Some(&device.roster.ids()),
            &device.roster.missing_for(&have),
        );
        conn.send(&reply).await?;
        let (_, ops) = parse_ops(&conn.recv().await?).ok_or(SessionError::Protocol)?;
        device.roster.receive(&ops).map_err(SessionError::Roster)?;
    }
    device.refresh_cutoffs();
    save.save(device).map_err(SessionError::Save)?;
    // Both now hold the same operations, so they reach the same verdicts;
    // each still says so before anything else is sent.
    let accepted = device.roster.is_member(&peer);
    let their_verdict = exchange(conn, initiator, verdict(accepted)).await?;
    let their_verdict = parse_verdict(&their_verdict).ok_or(SessionError::Protocol)?;
    if !accepted {
        return Err(SessionError::NotMember(peer));
    }
    if !their_verdict {
        return Err(SessionError::NotMember(me));
    }
    // A member: whole history rounds may come now.
    conn.authenticate();
    Ok(peer)
}

/// The initiator sends first and then reads; the responder reads first.
pub(crate) async fn exchange(
    conn: &mut impl AsyncConn,
    initiator: bool,
    mine: Vec<u8>,
) -> Result<Vec<u8>, SessionError> {
    if initiator {
        conn.send(&mine).await?;
        Ok(conn.recv().await?)
    } else {
        let theirs = conn.recv().await?;
        conn.send(&mine).await?;
        Ok(theirs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_older_merge_algorithm_is_refused() {
        match check_merge(14) {
            Err(SessionError::MergeAlgorithm { ours, theirs }) => {
                assert_eq!(ours, MERGE_ALGORITHM);
                assert_eq!(theirs, 14);
            }
            other => panic!("{other:?}"),
        }
        assert!(check_merge(MERGE_ALGORITHM).is_ok());
    }
}
