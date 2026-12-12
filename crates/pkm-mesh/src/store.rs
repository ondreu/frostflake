//! A device's durable state as bytes: membership operations and log
//! entries, appended as framed records. The caller writes the bytes to a
//! file (or OPFS) and makes them durable; this module only decides what to
//! append and reads it back, so it builds for WASM and is tested without a
//! disk.
//!
//! Rule: an entry is durable before any peer sees it. [`crate::connect`]
//! syncs both devices before they exchange anything. If a device lost an
//! entry a peer already holds, its next write at that position would fork
//! its own log, and peers refuse forks; that is the restore case, which
//! needs a new incarnation.
//!
//! Record: payload length (u32, big endian), the first 8 bytes of the
//! payload's SHA-256, then the payload (a kind byte and its fields). A
//! short or damaged record ends the readable prefix: a write torn by a
//! crash is dropped, and everything before it is kept.

use std::collections::{BTreeMap, BTreeSet};

use sha2::{Digest, Sha256};

use crate::{
    Author, Entry, Frontier, Hash, Version,
    membership::{Change, MemberKey, Op, OpId},
};

const KIND_OP: u8 = 1;
const KIND_ENTRY: u8 = 2;
const KIND_CHECKPOINT: u8 = 3;

/// A compaction checkpoint (mesh bug B2): the frontier the log was
/// compacted at, plus the full roster. Kept versions follow as ordinary
/// entry records; dropped versions follow as digest-carrying metadata.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Checkpoint {
    pub frontier: Frontier,
    pub ops: Vec<Op>,
}

/// What a device has written to its durable bytes so far.
#[derive(Clone, Debug, Default)]
pub struct Saved {
    pub ops: BTreeSet<OpId>,
    pub frontier: Frontier,
}

/// A record read back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Record {
    Op(Op),
    Entry(Entry),
    Checkpoint(Checkpoint),
}

pub fn frame(record: &Record) -> Vec<u8> {
    let mut payload = Vec::new();
    match record {
        Record::Op(op) => {
            payload.push(KIND_OP);
            put_op(&mut payload, op);
        }
        Record::Entry(entry) => {
            payload.push(KIND_ENTRY);
            put_entry(&mut payload, entry);
        }
        Record::Checkpoint(cp) => {
            payload.push(KIND_CHECKPOINT);
            put_checkpoint(&mut payload, cp);
        }
    }
    let mut out = Vec::with_capacity(payload.len() + 12);
    out.extend((payload.len() as u32).to_be_bytes());
    out.extend(&Sha256::digest(&payload)[..8]);
    out.extend(payload);
    out
}

/// Reads records until the bytes end or a record is short or damaged.
/// Returns the records and the length of the readable prefix.
pub fn read(bytes: &[u8]) -> (Vec<Record>, usize) {
    let mut records = Vec::new();
    let mut at = 0;
    while let Some(header) = bytes.get(at..at + 12) {
        let length = u32::from_be_bytes(header[..4].try_into().expect("4 bytes")) as usize;
        // A damaged length must not overflow on 32-bit targets (WASM).
        let Some(end) = (at + 12).checked_add(length) else {
            break;
        };
        let Some(payload) = bytes.get(at + 12..end) else {
            break;
        };
        if Sha256::digest(payload)[..8] != header[4..12] {
            break;
        }
        let Some(record) = parse(payload) else {
            break;
        };
        records.push(record);
        at += 12 + length;
    }
    (records, at)
}

fn parse(payload: &[u8]) -> Option<Record> {
    let mut reader = Reader(payload);
    let record = match reader.u8()? {
        KIND_OP => Record::Op(reader.op()?),
        KIND_ENTRY => Record::Entry(reader.entry()?),
        KIND_CHECKPOINT => Record::Checkpoint(reader.checkpoint()?),
        _ => return None,
    };
    reader.0.is_empty().then_some(record)
}

pub(crate) fn put_bytes(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend((bytes.len() as u64).to_be_bytes());
    out.extend(bytes);
}

pub(crate) fn put_op(out: &mut Vec<u8>, op: &Op) {
    out.extend((op.parents.len() as u64).to_be_bytes());
    for parent in &op.parents {
        out.extend(parent.0);
    }
    match &op.change {
        Change::Create { root, device, name } => {
            out.push(0);
            out.extend(root.0);
            out.extend(device.0);
            put_bytes(out, name.as_bytes());
        }
        Change::Add { device, name } => {
            out.push(1);
            out.extend(device.0);
            put_bytes(out, name.as_bytes());
        }
        Change::Remove { device, accepted } => {
            out.push(2);
            out.extend(device.0);
            out.extend((accepted.len() as u64).to_be_bytes());
            for (incarnation, count) in accepted {
                out.extend(incarnation.to_be_bytes());
                out.extend(count.to_be_bytes());
            }
        }
    }
    out.extend(op.signer.0);
    out.extend(op.signature);
}

pub(crate) fn put_entry(out: &mut Vec<u8>, entry: &Entry) {
    put_bytes(out, entry.author.device.as_bytes());
    out.extend(entry.author.incarnation.to_be_bytes());
    out.extend(entry.seq.to_be_bytes());
    out.extend(entry.prev.0);
    put_bytes(out, entry.version.path.as_bytes());
    out.extend((entry.version.parents.len() as u64).to_be_bytes());
    for parent in &entry.version.parents {
        out.extend(parent.0);
    }
    if !entry.version.has_content() {
        out.push(0);
    } else if let Some(content) = entry.version.content_bytes() {
        out.push(1);
        put_bytes(out, content.as_ref());
    } else {
        // Dropped by compaction: kind 2 carries only the content digest,
        // so the version id survives a reopen without the bytes (B2).
        out.push(2);
        out.extend(entry.version.content.content_digest().unwrap_or([0u8; 32]));
    }
    out.extend(entry.signature);
}

pub(crate) fn put_checkpoint(out: &mut Vec<u8>, cp: &Checkpoint) {
    out.extend((cp.frontier.len() as u64).to_be_bytes());
    for (author, (count, hash)) in &cp.frontier {
        put_bytes(out, author.device.as_bytes());
        out.extend(author.incarnation.to_be_bytes());
        out.extend(count.to_be_bytes());
        out.extend(hash.0);
    }
    out.extend((cp.ops.len() as u64).to_be_bytes());
    for op in &cp.ops {
        let mut encoded = Vec::new();
        put_op(&mut encoded, op);
        put_bytes(out, &encoded);
    }
}

pub(crate) struct Reader<'a>(pub(crate) &'a [u8]);

impl Reader<'_> {
    pub(crate) fn take(&mut self, count: usize) -> Option<&[u8]> {
        if self.0.len() < count {
            return None;
        }
        let (head, rest) = self.0.split_at(count);
        self.0 = rest;
        Some(head)
    }
    fn array<const N: usize>(&mut self) -> Option<[u8; N]> {
        self.take(N)?.try_into().ok()
    }
    pub(crate) fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    pub(crate) fn u32(&mut self) -> Option<u32> {
        Some(u32::from_be_bytes(self.array()?))
    }
    pub(crate) fn u64(&mut self) -> Option<u64> {
        Some(u64::from_be_bytes(self.array()?))
    }
    pub(crate) fn count(&mut self) -> Option<usize> {
        let count = usize::try_from(self.u64()?).ok()?;
        // Every counted item takes at least one byte.
        (count <= self.0.len()).then_some(count)
    }
    pub(crate) fn bytes(&mut self) -> Option<Vec<u8>> {
        let count = self.count()?;
        Some(self.take(count)?.to_vec())
    }
    pub(crate) fn text(&mut self) -> Option<String> {
        String::from_utf8(self.bytes()?).ok()
    }
    pub(crate) fn hashes(&mut self) -> Option<Vec<Hash>> {
        let count = self.count()?;
        (0..count).map(|_| Some(Hash(self.array()?))).collect()
    }
    pub(crate) fn key(&mut self) -> Option<MemberKey> {
        Some(MemberKey(self.array()?))
    }

    pub(crate) fn op(&mut self) -> Option<Op> {
        let parents = self.hashes()?;
        let change = match self.u8()? {
            0 => Change::Create {
                root: self.key()?,
                device: self.key()?,
                name: self.text()?,
            },
            1 => Change::Add {
                device: self.key()?,
                name: self.text()?,
            },
            2 => {
                let device = self.key()?;
                let count = self.count()?;
                let mut accepted = BTreeMap::new();
                for _ in 0..count {
                    accepted.insert(self.u32()?, self.u64()?);
                }
                Change::Remove { device, accepted }
            }
            _ => return None,
        };
        Some(Op {
            parents,
            change,
            signer: self.key()?,
            signature: self.array()?,
        })
    }

    pub(crate) fn checkpoint(&mut self) -> Option<Checkpoint> {
        let count = self.count()?;
        let mut frontier = Frontier::new();
        for _ in 0..count {
            let device = self.text()?;
            let incarnation = self.u32()?;
            let length = self.u64()?;
            let hash = Hash(self.array()?);
            frontier.insert(
                Author {
                    device,
                    incarnation,
                },
                (length, hash),
            );
        }
        let op_count = self.count()?;
        let mut ops = Vec::with_capacity(op_count);
        for _ in 0..op_count {
            let encoded = self.bytes()?;
            let mut inner = Reader(&encoded);
            let op = inner.op()?;
            inner.0.is_empty().then_some(())?;
            ops.push(op);
        }
        Some(Checkpoint { frontier, ops })
    }

    pub(crate) fn entry(&mut self) -> Option<Entry> {
        let device = self.text()?;
        let incarnation = self.u32()?;
        let seq = self.u64()?;
        let prev = Hash(self.array()?);
        let path = self.text()?;
        let parents = self.hashes()?;
        let (version_content, dropped_digest) = match self.u8()? {
            0 => (None, None),
            1 => (Some(self.bytes()?), None),
            2 => (None, Some(self.array::<32>()?)),
            _ => return None,
        };
        let present = version_content.is_some() || dropped_digest.is_some();
        let version = match (version_content, dropped_digest) {
            (Some(bytes), _) => Version::new(path, parents, Some(bytes)),
            (None, Some(digest)) => Version::dropped_with_digest(path, parents, true, Some(digest)),
            (None, None) => Version::new(path, parents, None),
        };
        let _ = present;
        Some(Entry {
            author: Author {
                device,
                incarnation,
            },
            seq,
            prev,
            version,
            signature: self.array()?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn random_and_truncated_bytes_never_panic() {
        let mut state = 0x9E37_79B9_7F4A_7C15u64;
        for length in 0..2000 {
            let bytes: Vec<u8> = (0..length % 300)
                .map(|_| {
                    state ^= state << 13;
                    state ^= state >> 7;
                    state ^= state << 17;
                    state as u8
                })
                .collect();
            let (_, kept) = read(&bytes);
            assert!(kept <= bytes.len());
        }
        // A length near the top of the range.
        let mut bytes = u32::MAX.to_be_bytes().to_vec();
        bytes.extend([0; 20]);
        assert_eq!(read(&bytes), (Vec::new(), 0));
    }
}
