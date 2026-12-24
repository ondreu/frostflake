//! Who belongs to a vault's mesh: signed membership changes and the
//! recovery kit (user decision of December 6, `docs/p2p.md`).
//!
//! Every change (create the vault, add a device, remove a device) is an
//! operation signed by a member device or by the vault's root key, and
//! names the operations it follows, so the changes form a DAG that every
//! device can merge in any order. The members are computed from that DAG:
//!
//! - An operation counts when its signer was a member in its causal past
//!   (everything it follows), or when the root key signed it.
//! - A removal wins: it takes away the additions of that device it saw and
//!   those made concurrently; only a later addition brings a device back.
//! - Two devices that remove each other concurrently are both removed.
//! - An addition signed by a device that another member removes
//!   concurrently does not count (also when it re-adds that device itself), and neither does anything signed by a
//!   device that only such an addition admitted (repeated until nothing
//!   changes), so a stolen device cannot add an attacker while it is being
//!   removed.
//!
//! The root key comes from the recovery kit (24 words and a passphrase)
//! and is derived only when a change needs it; it is never stored on a
//! device. It overrides devices: with it, the user restores devices a thief
//! removed.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use argon2::{Algorithm, Argon2, Params, Version};
use ed25519_dalek::{Signature, SigningKey, VerifyingKey};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

use crate::Hash;

/// A member's public key.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct MemberKey(pub [u8; 32]);

impl MemberKey {
    pub fn hex(&self) -> String {
        self.0.iter().map(|byte| format!("{byte:02x}")).collect()
    }

    pub fn from_hex(text: &str) -> Option<Self> {
        if text.len() != 64 {
            return None;
        }
        let mut key = [0u8; 32];
        for (index, byte) in key.iter_mut().enumerate() {
            *byte = u8::from_str_radix(text.get(index * 2..index * 2 + 2)?, 16).ok()?;
        }
        Some(Self(key))
    }
}

impl std::fmt::Debug for MemberKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", &self.hex()[..8])
    }
}

/// Something that signs membership changes: a device or the root key.
pub trait Signer {
    fn member_key(&self) -> MemberKey;
    fn sign(&self, message: &[u8]) -> [u8; 64];
}

/// A device's own key pair. Its secret never leaves the device and is
/// wiped on drop (CMR-05). `SigningKey` is rebuilt from the bytes at each
/// use and is itself wiped by ed25519-dalek when it goes out of scope.
pub struct DeviceKey([u8; 32]);

impl Drop for DeviceKey {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl std::fmt::Debug for DeviceKey {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "DeviceKey({:?})", self.member_key())
    }
}

impl DeviceKey {
    pub fn generate() -> Self {
        let mut secret = [0u8; 32];
        getrandom::fill(&mut secret).expect("the system random generator works");
        Self(secret)
    }

    /// The key saved in the device's private state folder.
    pub fn from_secret(secret: [u8; 32]) -> Self {
        Self(secret)
    }

    fn signing_key(&self) -> SigningKey {
        SigningKey::from_bytes(&self.0)
    }

    /// The secret, for saving in the device's private state folder only.
    /// Never log it or send it anywhere.
    pub fn secret(&self) -> [u8; 32] {
        self.0
    }
}

impl Signer for DeviceKey {
    fn member_key(&self) -> MemberKey {
        MemberKey(self.signing_key().verifying_key().to_bytes())
    }
    fn sign(&self, message: &[u8]) -> [u8; 64] {
        use ed25519_dalek::Signer as _;
        self.signing_key().sign(message).to_bytes()
    }
}

/// The vault's root key, derived from the recovery kit when needed and
/// wiped on drop (CMR-05).
pub struct RootKey([u8; 32]);

impl Drop for RootKey {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl Signer for RootKey {
    fn member_key(&self) -> MemberKey {
        MemberKey(SigningKey::from_bytes(&self.0).verifying_key().to_bytes())
    }
    fn sign(&self, message: &[u8]) -> [u8; 64] {
        use ed25519_dalek::Signer as _;
        SigningKey::from_bytes(&self.0).sign(message).to_bytes()
    }
}

/// Parameters of the optional recovery-kit passphrase KDF (CMR-04).
/// Production is Argon2id, m=64 MiB, t=3, p=1 with a 64-byte output.
/// Tests use a deliberately cheaper constructor, never production code.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Argon2Params {
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
    pub output_len: usize,
}

impl Argon2Params {
    pub const PRODUCTION: Self = Self {
        memory_kib: 64 * 1024,
        iterations: 3,
        parallelism: 1,
        output_len: 64,
    };

    /// Test-only: 8 KiB and one pass keep the suite fast. The salt and
    /// domain separation are identical to production.
    #[doc(hidden)]
    pub fn for_test() -> Self {
        Self {
            memory_kib: 8,
            iterations: 1,
            parallelism: 1,
            output_len: 64,
        }
    }

    pub(crate) fn params(self) -> Params {
        Params::new(
            self.memory_kib,
            self.iterations,
            self.parallelism,
            Some(self.output_len),
        )
        .expect("documented Argon2id parameters are valid")
    }
}

/// The 24 words the user keeps on paper or in a password manager, plus an
/// optional passphrase. The passphrase is never stored outside this value.
pub struct RecoveryKit {
    mnemonic: bip39::Mnemonic,
    passphrase: Zeroizing<String>,
    params: Argon2Params,
}

#[derive(Debug, PartialEq, Eq)]
pub struct InvalidKit;

impl RecoveryKit {
    /// A kit without a passphrase: key derivation is byte-for-byte what it
    /// was before CMR-04, with no migration or compatibility path.
    pub fn generate() -> Self {
        Self::build(None, Argon2Params::PRODUCTION)
    }

    /// A kit of the old form, whose keys need both the words and this
    /// passphrase. New vaults never get one: their keys come from the words
    /// alone, and a passphrase opens a box with the words in it
    /// (`passphrase.rs`). Kept so that vaults made with one still open.
    pub fn generate_with_passphrase(passphrase: &str) -> Self {
        Self::build(Some(passphrase), Argon2Params::PRODUCTION)
    }

    /// Test-only constructor with cheaper Argon2id parameters.
    #[doc(hidden)]
    pub fn generate_with_params(passphrase: &str, params: Argon2Params) -> Self {
        Self::build(Some(passphrase), params)
    }

    fn build(passphrase: Option<&str>, params: Argon2Params) -> Self {
        let mut entropy = [0u8; 32];
        getrandom::fill(&mut entropy).expect("the system random generator works");
        Self {
            mnemonic: bip39::Mnemonic::from_entropy(&entropy).expect("32 bytes make 24 words"),
            passphrase: Zeroizing::new(passphrase.unwrap_or_default().to_owned()),
            params,
        }
    }

    fn parse(
        words: &str,
        passphrase: Option<&str>,
        params: Argon2Params,
    ) -> Result<Self, InvalidKit> {
        let parts: Vec<&str> = words.split_whitespace().collect();
        if parts.len() != 24 {
            return Err(InvalidKit);
        }
        // A passphrase-protected kit refuses an empty passphrase: accepting
        // one would silently turn it into a different, unprotected kit.
        if passphrase.is_some_and(str::is_empty) {
            return Err(InvalidKit);
        }
        let normalized = parts.join(" ").to_lowercase();
        let mnemonic = bip39::Mnemonic::parse(normalized).map_err(|_| InvalidKit)?;
        Ok(Self {
            mnemonic,
            passphrase: Zeroizing::new(passphrase.unwrap_or_default().to_owned()),
            params,
        })
    }

    /// Reads 24 words back, ignoring case and extra spaces. Only the
    /// 24-word form Frostflake generates (256-bit entropy) is a kit:
    /// `bip39` also parses shorter phrases, and accepting one would
    /// silently derive a weaker root than the user saved.
    pub fn from_words(words: &str) -> Result<Self, InvalidKit> {
        Self::parse(words, None, Argon2Params::PRODUCTION)
    }

    /// Restores a kit made with a passphrase. A wrong or missing
    /// passphrase produces different keys, so the vault refuses them.
    pub fn from_words_with_passphrase(words: &str, passphrase: &str) -> Result<Self, InvalidKit> {
        Self::parse(words, Some(passphrase), Argon2Params::PRODUCTION)
    }

    /// The kit's 256 bits, for the box a passphrase opens.
    pub(crate) fn entropy(&self) -> Zeroizing<Vec<u8>> {
        Zeroizing::new(self.mnemonic.to_entropy())
    }

    pub(crate) fn from_entropy(entropy: &[u8]) -> Result<Self, InvalidKit> {
        if entropy.len() != 32 {
            return Err(InvalidKit);
        }
        Ok(Self {
            mnemonic: bip39::Mnemonic::from_entropy(entropy).map_err(|_| InvalidKit)?,
            passphrase: Zeroizing::default(),
            params: Argon2Params::PRODUCTION,
        })
    }

    /// Test-only constructor with cheaper Argon2id parameters.
    #[doc(hidden)]
    pub fn from_words_with_params(
        words: &str,
        passphrase: &str,
        params: Argon2Params,
    ) -> Result<Self, InvalidKit> {
        Self::parse(words, Some(passphrase), params)
    }

    pub fn words(&self) -> Vec<&'static str> {
        self.mnemonic.words().collect()
    }

    /// The seed every kit key derives from. Without a passphrase this is
    /// the unchanged BIP39 seed of the words. With one, the words seed is
    /// the salt (domain-separated) and Argon2id hashes the passphrase into
    /// a fresh 64-byte seed; no extra field is stored on the server.
    fn seed(&self, passphrase: &str) -> Zeroizing<[u8; 64]> {
        if self.passphrase.is_empty() {
            // No optional passphrase was set: the original derivation,
            // including an explicitly supplied BIP39 passphrase, is intact.
            return Zeroizing::new(self.mnemonic.to_seed(passphrase));
        }
        let words_seed = Zeroizing::new(self.mnemonic.to_seed(""));
        let mut salt_input = Sha256::new();
        salt_input.update(b"pkm-mesh kit passphrase salt 1\0");
        salt_input.update(*words_seed);
        let digest = salt_input.finalize();
        let mut salt = [0u8; 32];
        salt.copy_from_slice(&digest[..32]);
        let mut out = [0u8; 64];
        let argon = Argon2::new(Algorithm::Argon2id, Version::V0x13, self.params.params());
        argon
            .hash_password_into(self.passphrase.as_bytes(), &salt, &mut out)
            .expect("the documented output length fits the buffer");
        Zeroizing::new(out)
    }

    /// The root key for these words and passphrase. A different passphrase
    /// gives a different key, which the vault will not accept.
    pub fn root_key(&self, passphrase: &str) -> RootKey {
        let seed = self.seed(passphrase);
        let mut hasher = Sha256::new();
        hasher.update(b"pkm-mesh root key 1\0");
        hasher.update(*seed);
        RootKey(hasher.finalize().into())
    }

    /// The server content key derived from the same kit and passphrase,
    /// with a different domain label from the mesh root key. It is not the
    /// mesh signing key and can be rotated independently later.
    pub fn server_content_key(&self, passphrase: &str) -> [u8; 32] {
        let seed = self.seed(passphrase);
        pkm_pairing::derive_server_content_key(&seed[..])
    }

    /// The deterministic X25519 secret for epoch recovery wraps. The public
    /// half is stored with the server vault; a recovery device derives the
    /// private half from the words and opens every canonical epoch.
    pub fn recovery_wrapping_secret(&self, passphrase: &str) -> [u8; 32] {
        let seed = self.seed(passphrase);
        pkm_pairing::keys::derive_recovery_wrapping_secret(&seed[..])
    }

    /// The vault owner (root) signing secret for the server key chain
    /// (docs/crypto.md 4.9), domain-separated from the mesh root key.
    /// Derived only when a restore or root change needs it.
    pub fn owner_signing_secret(&self, passphrase: &str) -> [u8; 32] {
        let seed = self.seed(passphrase);
        pkm_pairing::derive_owner_signing_secret(&seed[..])
    }

    /// The public half of the recovery wrapping key, 64 lowercase hex digits.
    pub fn recovery_public(&self, passphrase: &str) -> String {
        let secret = x25519_dalek::StaticSecret::from(self.recovery_wrapping_secret(passphrase));
        x25519_dalek::PublicKey::from(&secret)
            .as_bytes()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
}

/// A membership change.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Change {
    /// The vault's first operation, signed by the root key: names the root
    /// key and the first device.
    Create {
        root: MemberKey,
        device: MemberKey,
        name: String,
    },
    Add {
        device: MemberKey,
        name: String,
    },
    /// `accepted`: how many entries of each incarnation of the device's
    /// vault history the remover had accepted; later ones are refused.
    Remove {
        device: MemberKey,
        accepted: BTreeMap<u32, u64>,
    },
}

pub type OpId = Hash;

/// A signed membership operation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Op {
    /// The operations it follows, sorted.
    pub parents: Vec<OpId>,
    pub change: Change,
    pub signer: MemberKey,
    pub signature: [u8; 64],
}

impl Op {
    fn payload(parents: &[OpId], change: &Change, signer: &MemberKey) -> Vec<u8> {
        let mut out = b"pkm-mesh membership 1\0".to_vec();
        out.extend((parents.len() as u64).to_be_bytes());
        for parent in parents {
            out.extend(parent.0);
        }
        let name = |text: &str, out: &mut Vec<u8>| {
            out.extend((text.len() as u64).to_be_bytes());
            out.extend(text.as_bytes());
        };
        match change {
            Change::Create {
                root,
                device,
                name: label,
            } => {
                out.push(0);
                out.extend(root.0);
                out.extend(device.0);
                name(label, &mut out);
            }
            Change::Add {
                device,
                name: label,
            } => {
                out.push(1);
                out.extend(device.0);
                name(label, &mut out);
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
        out.extend(signer.0);
        out
    }

    fn new(parents: Vec<OpId>, change: Change, signer: &dyn Signer) -> Self {
        let key = signer.member_key();
        let signature = signer.sign(&Self::payload(&parents, &change, &key));
        Self {
            parents,
            change,
            signer: key,
            signature,
        }
    }

    /// The signed payload bytes for these parents, change and signer, in
    /// wire order. Public so known-answer tests can pin the exact bytes
    /// a signature covers without reconstructing them by hand.
    pub fn payload_for_test(parents: &[OpId], change: &Change, signer: &MemberKey) -> Vec<u8> {
        Self::payload(parents, change, signer)
    }

    pub fn id(&self) -> OpId {
        let mut hasher = Sha256::new();
        hasher.update(Self::payload(&self.parents, &self.change, &self.signer));
        hasher.update(self.signature);
        Hash(hasher.finalize().into())
    }

    fn verify(&self) -> bool {
        let Ok(key) = VerifyingKey::from_bytes(&self.signer.0) else {
            return false;
        };
        key.verify_strict(
            &Self::payload(&self.parents, &self.change, &self.signer),
            &Signature::from_bytes(&self.signature),
        )
        .is_ok()
    }
}

/// Why operations from a peer were refused.
#[derive(Debug, PartialEq, Eq)]
pub enum RosterError {
    BadSignature,
    UnknownParent,
    /// The operations belong to a different vault.
    OtherVault,
    /// A second `Create`, or one not signed by the root it names.
    InvalidCreate,
}

/// What the device map shows about a member.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Member {
    pub name: String,
    /// Who admitted it; `None` for the root key (the recovery kit).
    pub added_by: Option<MemberKey>,
}

/// A vault's membership operations and the members they give.
#[derive(Clone, Debug)]
pub struct Roster {
    create: OpId,
    root: MemberKey,
    ops: HashMap<OpId, Op>,
}

impl Roster {
    /// A new vault: the root key admits the first device.
    pub fn create(root: &RootKey, first: MemberKey, name: &str) -> Self {
        let op = Op::new(
            Vec::new(),
            Change::Create {
                root: root.member_key(),
                device: first,
                name: name.to_owned(),
            },
            root,
        );
        let id = op.id();
        Self {
            create: id,
            root: root.member_key(),
            ops: HashMap::from([(id, op)]),
        }
    }

    /// A device joining an existing vault starts from its `Create`
    /// operation (from the pairing code) and receives the rest.
    pub fn join(create: Op) -> Result<Self, RosterError> {
        let Change::Create { root, .. } = create.change else {
            return Err(RosterError::InvalidCreate);
        };
        if !create.parents.is_empty() || create.signer != root || !create.verify() {
            return Err(RosterError::InvalidCreate);
        }
        let id = create.id();
        Ok(Self {
            create: id,
            root,
            ops: HashMap::from([(id, create)]),
        })
    }

    pub fn create_op(&self) -> &Op {
        &self.ops[&self.create]
    }

    fn heads(&self) -> Vec<OpId> {
        let followed: BTreeSet<OpId> = self
            .ops
            .values()
            .flat_map(|op| op.parents.iter().copied())
            .collect();
        let mut heads: Vec<OpId> = self
            .ops
            .keys()
            .copied()
            .filter(|id| !followed.contains(id))
            .collect();
        heads.sort();
        heads
    }

    fn record(&mut self, change: Change, signer: &dyn Signer) -> OpId {
        let op = Op::new(self.heads(), change, signer);
        let id = op.id();
        self.ops.insert(id, op);
        id
    }

    /// Admits a device. Counts only if `signer` is a member (or the root).
    pub fn add(&mut self, signer: &dyn Signer, device: MemberKey, name: &str) -> OpId {
        self.record(
            Change::Add {
                device,
                name: name.to_owned(),
            },
            signer,
        )
    }

    /// Removes a device, for example a stolen one.
    pub fn remove(
        &mut self,
        signer: &dyn Signer,
        device: MemberKey,
        accepted: BTreeMap<u32, u64>,
    ) -> OpId {
        self.record(Change::Remove { device, accepted }, signer)
    }

    pub fn ids(&self) -> BTreeSet<OpId> {
        self.ops.keys().copied().collect()
    }

    /// Operations a peer holding `have` lacks, parents first.
    pub fn missing_for(&self, have: &BTreeSet<OpId>) -> Vec<Op> {
        self.order()
            .into_iter()
            .filter(|id| !have.contains(id))
            .map(|id| self.ops[&id].clone())
            .collect()
    }

    /// Takes a peer's operations (parents first). Signatures are checked
    /// here; whether a signer was allowed is decided when members are
    /// computed, so the result does not depend on arrival order.
    pub fn receive(&mut self, ops: &[Op]) -> Result<usize, RosterError> {
        let mut added = 0;
        for op in ops {
            let id = op.id();
            if self.ops.contains_key(&id) {
                continue;
            }
            if matches!(op.change, Change::Create { .. }) {
                return Err(if op.parents.is_empty() {
                    RosterError::OtherVault
                } else {
                    RosterError::InvalidCreate
                });
            }
            if !op.verify() {
                return Err(RosterError::BadSignature);
            }
            if op.parents.is_empty()
                || op
                    .parents
                    .iter()
                    .any(|parent| !self.ops.contains_key(parent))
            {
                return Err(RosterError::UnknownParent);
            }
            self.ops.insert(id, op.clone());
            added += 1;
        }
        Ok(added)
    }

    /// Operation IDs in a deterministic topological order.
    fn order(&self) -> Vec<OpId> {
        let mut waiting: BTreeMap<OpId, usize> = self
            .ops
            .iter()
            .map(|(id, op)| (*id, op.parents.len()))
            .collect();
        let mut children: HashMap<OpId, Vec<OpId>> = HashMap::new();
        for (id, op) in &self.ops {
            for parent in &op.parents {
                children.entry(*parent).or_default().push(*id);
            }
        }
        let mut ready: BTreeSet<OpId> = waiting
            .iter()
            .filter(|(_, count)| **count == 0)
            .map(|(id, _)| *id)
            .collect();
        let mut order = Vec::with_capacity(self.ops.len());
        while let Some(id) = ready.pop_first() {
            order.push(id);
            for child in children.get(&id).into_iter().flatten() {
                let count = waiting.get_mut(child).expect("known");
                *count -= 1;
                if *count == 0 {
                    ready.insert(*child);
                }
            }
        }
        order
    }

    fn ancestors(&self, id: OpId) -> BTreeSet<OpId> {
        let mut seen = BTreeSet::new();
        let mut stack: Vec<OpId> = self.ops[&id].parents.clone();
        while let Some(next) = stack.pop() {
            if seen.insert(next) {
                stack.extend(self.ops[&next].parents.iter().copied());
            }
        }
        seen
    }

    /// Members given by the valid operations among `scope`: additions that
    /// follow every removal of their device.
    fn members_among(
        &self,
        scope: &BTreeSet<OpId>,
        valid: &BTreeSet<OpId>,
        ancestry: &HashMap<OpId, BTreeSet<OpId>>,
    ) -> BTreeMap<MemberKey, Member> {
        let mut additions: Vec<(OpId, MemberKey, Member)> = Vec::new();
        let mut removals: Vec<(OpId, MemberKey)> = Vec::new();
        for id in scope.intersection(valid) {
            let op = &self.ops[id];
            match &op.change {
                Change::Create { device, name, .. } => additions.push((
                    *id,
                    *device,
                    Member {
                        name: name.clone(),
                        added_by: None,
                    },
                )),
                Change::Add { device, name } => additions.push((
                    *id,
                    *device,
                    Member {
                        name: name.clone(),
                        added_by: (op.signer != self.root).then_some(op.signer),
                    },
                )),
                Change::Remove { device, .. } => removals.push((*id, *device)),
            }
        }
        let mut members = BTreeMap::new();
        // Later additions (in a fixed order) supply the shown name.
        additions.sort_by_key(|(id, ..)| *id);
        for (id, device, member) in additions {
            // A removal takes away the additions it saw and those made
            // concurrently; only an addition made after it brings the
            // device back.
            let removed = removals
                .iter()
                .any(|(removal, target)| *target == device && !ancestry[&id].contains(removal));
            if !removed {
                members.insert(device, member);
            }
        }
        members
    }

    /// The current members, with who added each.
    pub fn members(&self) -> BTreeMap<MemberKey, Member> {
        self.evaluate().0
    }

    /// How many entries of `device`'s vault history (in `incarnation`) to
    /// accept: `None` for all (a member), else the most any counted
    /// removal kept; 0 for a device that never belonged.
    pub fn accepts_until(&self, device: &MemberKey, incarnation: u32) -> Option<u64> {
        let (members, valid) = self.evaluate();
        if members.contains_key(device) {
            return None;
        }
        let kept = valid
            .iter()
            .filter_map(|id| match &self.ops[id].change {
                Change::Remove {
                    device: target,
                    accepted,
                } if target == device => Some(accepted.get(&incarnation).copied().unwrap_or(0)),
                _ => None,
            })
            .max();
        Some(kept.unwrap_or(0))
    }

    /// The members and the operations that count.
    fn evaluate(&self) -> (BTreeMap<MemberKey, Member>, BTreeSet<OpId>) {
        let order = self.order();
        let ancestry: HashMap<OpId, BTreeSet<OpId>> =
            order.iter().map(|id| (*id, self.ancestors(*id))).collect();
        let all: BTreeSet<OpId> = order.iter().copied().collect();
        let mut excluded: BTreeSet<OpId> = BTreeSet::new();
        loop {
            let mut valid = BTreeSet::new();
            for id in &order {
                if excluded.contains(id) {
                    continue;
                }
                let op = &self.ops[id];
                let allowed = if *id == self.create || op.signer == self.root {
                    true
                } else {
                    self.members_among(&ancestry[id], &valid, &ancestry)
                        .contains_key(&op.signer)
                };
                if allowed {
                    valid.insert(*id);
                }
            }
            let members = self.members_among(&all, &valid, &ancestry);
            // Additions by a device that another member removes
            // concurrently do not count, even one that would keep the
            // signer itself a member (a thief re-adding the stolen device).
            let disputed: BTreeSet<OpId> = valid
                .iter()
                .copied()
                .filter(|id| {
                    let op = &self.ops[id];
                    matches!(op.change, Change::Add { .. })
                        && op.signer != self.root
                        && valid.iter().any(|other| {
                            matches!(&self.ops[other].change, Change::Remove { device, .. } if *device == op.signer)
                                && !ancestry[other].contains(id)
                                && !ancestry[id].contains(other)
                        })
                })
                .collect();
            if disputed.is_subset(&excluded) {
                return (members, valid);
            }
            excluded.extend(disputed);
        }
    }

    /// Every device the vault has ever named, members and removed ones,
    /// with its name (when it was named more than once, the name in the
    /// operation with the greatest id, so every device agrees).
    pub fn named(&self) -> BTreeMap<MemberKey, String> {
        let mut ops: Vec<&Op> = self.ops.values().collect();
        ops.sort_by_key(|op| op.id());
        let mut out = BTreeMap::new();
        for op in ops {
            match &op.change {
                Change::Create { device, name, .. } | Change::Add { device, name } => {
                    out.insert(*device, name.clone());
                }
                Change::Remove { .. } => {}
            }
        }
        out
    }

    pub fn is_member(&self, key: &MemberKey) -> bool {
        self.members().contains_key(key)
    }

    pub fn root(&self) -> MemberKey {
        self.root
    }
}
