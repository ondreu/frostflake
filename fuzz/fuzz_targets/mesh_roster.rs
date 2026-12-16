//! Membership roster decoding: framed op/entry records fed to a
//! roster must be refused or accepted without panic, and accepted
//! ops must keep the roster computable (members, named, accepts_until
//! on arbitrary keys).
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_mesh::store::{self, Record};
use pkm_mesh::membership::Signer;
use pkm_mesh::{DeviceKey, MemberKey, RecoveryKit, Roster};

fuzz_target!(|data: &[u8]| {
    let (records, _kept) = store::read(data);
    let ops: Vec<_> = records
        .iter()
        .filter_map(|r| match r {
            Record::Op(op) => Some(op.clone()),
            // A checkpoint is a compacted roster snapshot (its ops are a
            // whole roster, not incremental changes), so it is not fed to
            // this fresh roster; like an entry, it yields no op here.
            Record::Entry(_) | Record::Checkpoint(_) => None,
        })
        .collect();
    let kit = RecoveryKit::from_words(
        "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art",
    ).unwrap();
    let root = kit.root_key("");
    let first = DeviceKey::from_secret([0x77; 32]);
    let mut roster = Roster::create(&root, first.member_key(), "fuzz");
    // Foreign / damaged ops are refused; whatever lands must evaluate.
    let _ = roster.receive(&ops);
    let _members = roster.members();
    let _named = roster.named();
    let probe = MemberKey([data.first().copied().unwrap_or(0); 32]);
    let _ = roster.accepts_until(&probe, 0);
    let _ = roster.is_member(&probe);
});
