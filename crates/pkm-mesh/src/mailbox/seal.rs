//! What lies in a mailbox: the key list, and sealed objects under its key
//! (docs/crypto.md 4.13). Nothing here touches the network.

use std::collections::BTreeMap;

use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use ed25519_dalek::{Signature, SigningKey, VerifyingKey};
use sha2::{Digest, Sha256};
use x25519_dalek::{PublicKey, StaticSecret};
use zeroize::{Zeroize, Zeroizing};

use super::MailboxError;
use crate::{
    DeviceKey, Entry, MemberKey, Op, Signer, VersionId,
    store::{Reader, put_bytes, put_entry, put_op},
};

/// The most content one sealed object holds: small enough for one request over
/// a slow line.
pub const PIECE: usize = 1024 * 1024;
const NONCE: usize = 24;
/// Nonce, tag and the length before the content.
const OVERHEAD: usize = NONCE + 16 + 8;
/// The largest sealed object, and so the largest the server takes.
pub const MAX_SEALED: usize = PIECE + 4096;
/// More recipients than a group has devices; bounds what is read.
const MOST_RECIPIENTS: usize = 256;

pub type BoxId = [u8; 32];
pub type EpochId = [u8; 16];

fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes).expect("the system random generator works");
    bytes
}

fn hash(parts: &[&[u8]]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}

/// The name of a group's box.
pub fn box_id(create: &Op) -> BoxId {
    hash(&[b"frostflake mailbox box 1\0", &create.id().0])
}

/// What a device signs to log in.
pub fn login_message(at: &BoxId, challenge: &[u8], host: &str) -> Vec<u8> {
    let mut out = b"frostflake mailbox login 1\0".to_vec();
    out.extend(at);
    put_bytes(&mut out, challenge);
    out.extend(host.as_bytes());
    out
}

pub(super) fn verify(key: &MemberKey, message: &[u8], signature: &[u8; 64]) -> bool {
    VerifyingKey::from_bytes(&key.0).is_ok_and(|key| {
        key.verify_strict(message, &Signature::from_bytes(signature))
            .is_ok()
    })
}

/// 4 KiB steps to 64 KiB, then powers of two; a full piece stays one.
fn padded_len(content: usize) -> usize {
    let sealed = content + OVERHEAD;
    if sealed <= 64 * 1024 {
        sealed.next_multiple_of(4096)
    } else if sealed <= PIECE {
        sealed.next_power_of_two()
    } else {
        MAX_SEALED
    }
}

/// `None` when the content is longer than one object holds.
fn lock(key: &[u8; 32], aad: &[u8], content: &[u8]) -> Option<Vec<u8>> {
    if content.len() > PIECE {
        return None;
    }
    let total = padded_len(content.len());
    let mut padded = Zeroizing::new(Vec::with_capacity(total - NONCE - 16));
    padded.extend((content.len() as u64).to_be_bytes());
    padded.extend(content);
    padded.resize(total - NONCE - 16, 0);
    Some(seal_raw(key, aad, &padded))
}

fn seal_raw(key: &[u8; 32], aad: &[u8], message: &[u8]) -> Vec<u8> {
    let nonce: [u8; NONCE] = random();
    let mut out = nonce.to_vec();
    out.extend(
        XChaCha20Poly1305::new(key.into())
            .encrypt(XNonce::from_slice(&nonce), Payload { msg: message, aad })
            .expect("sealing in memory does not fail"),
    );
    out
}

fn open_raw(key: &[u8; 32], aad: &[u8], sealed: &[u8]) -> Option<Zeroizing<Vec<u8>>> {
    let (nonce, message) = sealed.split_at_checked(NONCE)?;
    XChaCha20Poly1305::new(key.into())
        .decrypt(XNonce::from_slice(nonce), Payload { msg: message, aad })
        .ok()
        .map(Zeroizing::new)
}

fn unlock(key: &[u8; 32], aad: &[u8], sealed: &[u8]) -> Option<Vec<u8>> {
    if sealed.len() > MAX_SEALED {
        return None;
    }
    let padded = open_raw(key, aad, sealed)?;
    let (length, rest) = padded.split_at_checked(8)?;
    let length = usize::try_from(u64::from_be_bytes(length.try_into().ok()?)).ok()?;
    let content = rest.get(..length)?;
    // One way to pad only.
    (padded_len(length) == sealed.len() && rest[length..].iter().all(|byte| *byte == 0))
        .then(|| content.to_vec())
}

/// What a sealed object is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub(super) enum Kind {
    Members = 0,
    Note = 1,
    Label = 2,
    Piece = 3,
}

/// The key of a box, as its key list gave it to the members.
#[derive(Clone)]
pub struct Epoch {
    at: BoxId,
    id: EpochId,
    key: Zeroizing<[u8; 32]>,
}

/// Without the key.
impl std::fmt::Debug for Epoch {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Epoch").finish_non_exhaustive()
    }
}

impl Epoch {
    pub fn new(at: BoxId) -> Self {
        Self {
            at,
            id: random(),
            key: Zeroizing::new(random()),
        }
    }

    fn seal_key(&self) -> Zeroizing<[u8; 32]> {
        Zeroizing::new(hash(&[b"frostflake mailbox seal 1\0", &*self.key]))
    }

    fn bound(&self, kind: Kind, name: &[u8; 32], piece: u32, pieces: u32) -> Vec<u8> {
        let mut out = b"frostflake mailbox object 1\0".to_vec();
        out.extend(self.at);
        out.extend(self.id);
        out.push(kind as u8);
        out.extend(name);
        out.extend(piece.to_be_bytes());
        out.extend(pieces.to_be_bytes());
        out
    }

    /// The name of a parcel with this content.
    pub fn name_of(&self, content: &[u8]) -> [u8; 32] {
        let digest = hash(&[content]);
        hash(&[b"frostflake mailbox name 1\0", &*self.key, &digest])
    }

    /// `None` when the content is longer than [`PIECE`].
    pub fn seal_piece(
        &self,
        name: &[u8; 32],
        piece: u32,
        pieces: u32,
        content: &[u8],
    ) -> Option<Vec<u8>> {
        let aad = self.bound(Kind::Piece, name, piece, pieces);
        lock(&self.seal_key(), &aad, content)
    }

    pub fn open_piece(
        &self,
        name: &[u8; 32],
        piece: u32,
        pieces: u32,
        sealed: &[u8],
    ) -> Option<Vec<u8>> {
        let aad = self.bound(Kind::Piece, name, piece, pieces);
        unlock(&self.seal_key(), &aad, sealed)
    }

    /// Seals `content` signed by `key`; `None` when it is too long.
    pub(super) fn sign(
        &self,
        key: &DeviceKey,
        kind: Kind,
        name: &[u8; 32],
        content: &[u8],
    ) -> Option<Vec<u8>> {
        let aad = self.bound(kind, name, 0, 1);
        let mut message = aad.clone();
        message.extend(content);
        let mut out = key.member_key().0.to_vec();
        out.extend(key.sign(&message));
        out.extend(content);
        lock(&self.seal_key(), &aad, &out)
    }

    /// The content and the device that signed it.
    pub(super) fn signed(
        &self,
        kind: Kind,
        name: &[u8; 32],
        sealed: &[u8],
    ) -> Option<(MemberKey, Vec<u8>)> {
        let aad = self.bound(kind, name, 0, 1);
        let opened = unlock(&self.seal_key(), &aad, sealed)?;
        let mut reader = Reader(&opened);
        let signer = reader.key()?;
        let signature: [u8; 64] = reader.take(64)?.try_into().ok()?;
        let content = reader.0.to_vec();
        let mut message = aad;
        message.extend(&content);
        verify(&signer, &message, &signature).then_some((signer, content))
    }
}

/// The key a member's wraps are sealed for: its device key in the form that
/// agrees on secrets.
fn agreement_public(member: &MemberKey) -> Option<PublicKey> {
    let key = VerifyingKey::from_bytes(&member.0).ok()?;
    Some(PublicKey::from(key.to_montgomery().to_bytes()))
}

fn agreement_secret(key: &DeviceKey) -> StaticSecret {
    let mut secret = key.secret();
    let mut scalar = SigningKey::from_bytes(&secret).to_scalar_bytes();
    let out = StaticSecret::from(scalar);
    secret.zeroize();
    scalar.zeroize();
    out
}

fn wrap_key(
    shared: &x25519_dalek::SharedSecret,
    ephemeral: &PublicKey,
    member: &PublicKey,
    at: &BoxId,
    epoch: &EpochId,
) -> Option<Zeroizing<[u8; 32]>> {
    shared.was_contributory().then(|| {
        Zeroizing::new(hash(&[
            WRAP,
            shared.as_bytes(),
            ephemeral.as_bytes(),
            member.as_bytes(),
            at,
            epoch,
        ]))
    })
}

const WRAP: &[u8] = b"frostflake mailbox wrap 1\0";

fn wrap_bound(at: &BoxId, epoch: &EpochId) -> Vec<u8> {
    [WRAP, at, epoch].concat()
}

fn wrap_for(epoch: &Epoch, member: &MemberKey) -> Option<Vec<u8>> {
    let member = agreement_public(member)?;
    let secret = StaticSecret::from(random::<32>());
    let ephemeral = PublicKey::from(&secret);
    let shared = secret.diffie_hellman(&member);
    let key = wrap_key(&shared, &ephemeral, &member, &epoch.at, &epoch.id)?;
    let mut out = ephemeral.as_bytes().to_vec();
    out.extend(seal_raw(
        &key,
        &wrap_bound(&epoch.at, &epoch.id),
        &*epoch.key,
    ));
    Some(out)
}

fn unwrap(key: &DeviceKey, at: &BoxId, epoch: &EpochId, wrap: &[u8]) -> Option<Epoch> {
    let (ephemeral, sealed) = wrap.split_at_checked(32)?;
    let ephemeral = PublicKey::from(<[u8; 32]>::try_from(ephemeral).ok()?);
    let shared = agreement_secret(key).diffie_hellman(&ephemeral);
    let member = agreement_public(&key.member_key())?;
    let wrap_key = wrap_key(&shared, &ephemeral, &member, at, epoch)?;
    let opened = open_raw(&wrap_key, &wrap_bound(at, epoch), sealed)?;
    Some(Epoch {
        at: *at,
        id: *epoch,
        key: Zeroizing::new(opened.as_slice().try_into().ok()?),
    })
}

/// A key list that was opened. Whether it may be written under is for the
/// caller to say, who knows the membership.
#[derive(Clone, Debug)]
pub struct KeyList {
    pub number: u64,
    pub maker: MemberKey,
    pub recipients: Vec<MemberKey>,
    pub ops: Vec<Op>,
    pub epoch: Epoch,
}

const KEYS: &[u8] = b"frostflake mailbox keys 1\0";

/// Makes the key list `number` of `epoch` for `recipients`. Fails when one of
/// them has no usable key, or when the operations are too long.
pub fn key_list(
    key: &DeviceKey,
    epoch: &Epoch,
    number: u64,
    recipients: &[MemberKey],
    ops: &[Op],
) -> Result<Vec<u8>, MailboxError> {
    let mut body = epoch.at.to_vec();
    body.extend(number.to_be_bytes());
    body.extend(epoch.id);
    body.extend(key.member_key().0);
    body.extend((recipients.len() as u64).to_be_bytes());
    for recipient in recipients {
        body.extend(recipient.0);
        // A member whose key does not work could not sign either.
        let wrap = wrap_for(epoch, recipient).ok_or(MailboxError::NotAMember)?;
        put_bytes(&mut body, &wrap);
    }
    let mut members = (ops.len() as u64).to_be_bytes().to_vec();
    for op in ops {
        put_op(&mut members, op);
    }
    let aad = epoch.bound(Kind::Members, &[0; 32], 0, 1);
    let members = lock(&epoch.seal_key(), &aad, &members).ok_or(MailboxError::TooLong)?;
    put_bytes(&mut body, &members);
    let signature = key.sign(&[KEYS, &body].concat());
    body.extend(signature);
    Ok(body)
}

/// Opens a key list of the box `at`; `None` when it is not one, was changed,
/// or is not for this device.
pub fn open_key_list(key: &DeviceKey, at: &BoxId, bytes: &[u8]) -> Option<KeyList> {
    let (body, signature) = bytes.split_at_checked(bytes.len().checked_sub(64)?)?;
    let mut reader = Reader(body);
    (reader.take(32)? == at).then_some(())?;
    let number = reader.u64()?;
    let id: EpochId = reader.take(16)?.try_into().ok()?;
    let maker = reader.key()?;
    verify(&maker, &[KEYS, body].concat(), &signature.try_into().ok()?).then_some(())?;
    let count = reader.count()?;
    (count <= MOST_RECIPIENTS).then_some(())?;
    let mut wraps = BTreeMap::new();
    for _ in 0..count {
        let recipient = reader.key()?;
        wraps.insert(recipient, reader.bytes()?);
    }
    let members = reader.bytes()?;
    reader.0.is_empty().then_some(())?;
    let epoch = unwrap(key, at, &id, wraps.get(&key.member_key())?)?;
    let aad = epoch.bound(Kind::Members, &[0; 32], 0, 1);
    let members = unlock(&epoch.seal_key(), &aad, &members)?;
    let mut reader = Reader(&members);
    let count = reader.count()?;
    let ops = (0..count)
        .map(|_| reader.op())
        .collect::<Option<Vec<_>>>()?;
    reader.0.is_empty().then_some(())?;
    Some(KeyList {
        number,
        maker,
        recipients: wraps.into_keys().collect(),
        ops,
        epoch,
    })
}

/// Log entries as a parcel carries them.
pub fn encode_entries(entries: &[Entry]) -> Vec<u8> {
    let mut out = (entries.len() as u64).to_be_bytes().to_vec();
    for entry in entries {
        put_entry(&mut out, entry);
    }
    out
}

pub fn decode_entries(bytes: &[u8]) -> Option<Vec<Entry>> {
    let mut reader = Reader(bytes);
    let count = reader.count()?;
    let entries = (0..count)
        .map(|_| reader.entry())
        .collect::<Option<Vec<_>>>()?;
    reader.0.is_empty().then_some(entries)
}

pub(super) fn put_versions(out: &mut Vec<u8>, ids: &[VersionId]) {
    out.extend((ids.len() as u64).to_be_bytes());
    for id in ids {
        out.extend(id.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{RecoveryKit, Roster};

    fn group() -> (DeviceKey, DeviceKey, Roster) {
        let (a, b) = (DeviceKey::generate(), DeviceKey::generate());
        let root = RecoveryKit::generate().root_key("");
        let mut roster = Roster::create(&root, a.member_key(), "Phone of Synthetic Person");
        roster.add(&a, b.member_key(), "Laptop");
        (a, b, roster)
    }

    #[test]
    fn a_key_list_opens_for_its_recipients_only() {
        let (a, b, roster) = group();
        let at = box_id(roster.create_op());
        let epoch = Epoch::new(at);
        let ops = roster.missing_for(&Default::default());
        let members = [a.member_key(), b.member_key()];
        let bytes = key_list(&a, &epoch, 3, &members, &ops).unwrap();
        let opened = open_key_list(&b, &at, &bytes).unwrap();
        assert_eq!((opened.number, opened.maker), (3, a.member_key()));
        assert_eq!(opened.ops, ops);
        assert_eq!(*opened.epoch.key, *epoch.key);
        assert!(open_key_list(&DeviceKey::generate(), &at, &bytes).is_none());
        assert!(open_key_list(&b, &[1; 32], &bytes).is_none());
        // Not a byte can change: what is readable is signed.
        for index in 0..bytes.len() {
            let mut changed = bytes.clone();
            changed[index] ^= 1;
            assert!(open_key_list(&b, &at, &changed).is_none(), "byte {index}");
        }
        // The server learns no name.
        for name in [b"Synthetic".as_slice(), b"Laptop"] {
            assert!(!bytes.windows(name.len()).any(|part| part == name));
        }
    }

    /// Devices that came and went for years: an error, and not the end of the
    /// app.
    #[test]
    fn a_membership_that_is_too_long_is_an_error() {
        let (a, b, roster) = group();
        let epoch = Epoch::new(box_id(roster.create_op()));
        let one = roster.missing_for(&Default::default());
        let members = [a.member_key(), b.member_key()];
        let ops: Vec<Op> = one.iter().cycle().take(20_000).cloned().collect();
        let made = key_list(&a, &epoch, 3, &members, &ops);
        assert_eq!(made, Err(MailboxError::TooLong));
        let long = vec![0; PIECE + 1];
        assert!(epoch.seal_piece(&[1; 32], 0, 1, &long).is_none());
        assert!(epoch.sign(&a, Kind::Note, &[1; 32], &long).is_none());
    }

    #[test]
    fn a_sealed_object_opens_only_where_it_belongs() {
        let epoch = Epoch::new([7; 32]);
        let name = epoch.name_of(b"text");
        let sealed = epoch.seal_piece(&name, 1, 2, b"text").unwrap();
        assert_eq!(sealed.len(), 4096);
        assert_eq!(epoch.open_piece(&name, 1, 2, &sealed).unwrap(), b"text");
        assert!(epoch.open_piece(&name, 0, 2, &sealed).is_none());
        assert!(epoch.open_piece(&name, 1, 3, &sealed).is_none());
        assert!(epoch.open_piece(&[0; 32], 1, 2, &sealed).is_none());
        let mut elsewhere = epoch.clone();
        elsewhere.at = [8; 32];
        assert!(elsewhere.open_piece(&name, 1, 2, &sealed).is_none());
        assert!(
            Epoch::new([7; 32])
                .open_piece(&name, 1, 2, &sealed)
                .is_none()
        );
    }

    #[test]
    fn a_signed_object_names_who_made_it() {
        let (a, _, _) = group();
        let epoch = Epoch::new([7; 32]);
        let sealed = epoch.sign(&a, Kind::Label, &[1; 32], b"label").unwrap();
        let opened = epoch.signed(Kind::Label, &[1; 32], &sealed);
        assert_eq!(opened, Some((a.member_key(), b"label".to_vec())));
        assert!(epoch.signed(Kind::Note, &[1; 32], &sealed).is_none());
        // Another member that passes its own text off as `a`'s.
        let aad = epoch.bound(Kind::Label, &[1; 32], 0, 1);
        let mut forged = a.member_key().0.to_vec();
        forged.extend(DeviceKey::generate().sign(b"anything"));
        forged.extend(b"label");
        let sealed = lock(&epoch.seal_key(), &aad, &forged).unwrap();
        assert!(epoch.signed(Kind::Label, &[1; 32], &sealed).is_none());
    }

    #[test]
    fn sizes_are_told_in_steps() {
        for (content, sealed) in [
            (0, 4096),
            (4096 - OVERHEAD, 4096),
            (4097 - OVERHEAD, 8192),
            (70_000, 131_072),
            (PIECE - OVERHEAD, PIECE),
            (PIECE, MAX_SEALED),
        ] {
            assert_eq!(padded_len(content), sealed, "{content}");
        }
    }
}
