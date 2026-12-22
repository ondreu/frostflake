//! Membership: devices approve and remove each other; the recovery kit
//! overrides them (user decision of December 6).

use pkm_mesh::{
    ConnectError, Device, DeviceKey, RecoveryKit, RootKey, RosterError, Signer, connect,
};

fn kit() -> (RecoveryKit, RootKey) {
    let kit = RecoveryKit::generate();
    let root = kit.root_key("correct horse");
    (kit, root)
}

/// A vault with a first device, plus devices it approves.
fn vault(names: &[&str]) -> (RootKey, Vec<Device>) {
    let (_, root) = kit();
    let mut first = Device::first(&root, names[0]);
    let mut devices = Vec::new();
    for name in &names[1..] {
        let mut device = Device::joining(first.roster.create_op().clone()).unwrap();
        first.approve(device.member_key(), name).unwrap();
        connect(&mut first, &mut device, None).unwrap();
        devices.push(device);
    }
    devices.insert(0, first);
    // Everyone learns the whole membership before the test starts.
    for index in 1..devices.len() {
        pair(&mut devices, 0, index).unwrap();
    }
    (root, devices)
}

fn pair(devices: &mut [Device], i: usize, j: usize) -> Result<(), ConnectError> {
    let (low, high) = (i.min(j), i.max(j));
    let (left, right) = devices.split_at_mut(high);
    connect(&mut left[low], &mut right[0], None)
}

fn write(device: &mut Device, path: &str, text: &str) {
    device.replica.write(path, Some(text.as_bytes().to_vec()));
}

#[test]
fn the_kit_words_give_the_same_root_key_and_a_wrong_passphrase_does_not() {
    let kit = RecoveryKit::generate();
    let words = kit.words();
    assert_eq!(words.len(), 24);
    let typed = format!("  {}  ", words.join("   ").to_uppercase());
    let again = RecoveryKit::from_words(&typed).unwrap();
    assert_eq!(
        again.root_key("pass").member_key(),
        kit.root_key("pass").member_key()
    );
    assert_ne!(
        kit.root_key("pass").member_key(),
        kit.root_key("Pass").member_key()
    );
    assert!(RecoveryKit::from_words("not a real phrase").is_err());
}

#[test]
fn an_approved_device_syncs_and_an_unknown_one_is_refused() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    write(&mut devices[0], "Plan.md", "from the desktop\n");
    pair(&mut devices, 0, 2).unwrap();
    assert_eq!(
        devices[2].replica.view()["Plan.md"],
        b"from the desktop\n".to_vec()
    );
    let names: Vec<String> = devices[1]
        .roster
        .members()
        .values()
        .map(|m| m.name.clone())
        .collect();
    assert_eq!(names.len(), 3, "{names:?}");

    // A device that scanned the code but was never approved.
    let mut stranger = Device::joining(devices[0].roster.create_op().clone()).unwrap();
    let error = connect(&mut devices[0], &mut stranger, None).unwrap_err();
    assert_eq!(error, ConnectError::NotMember(stranger.member_key()));
}

#[test]
fn any_device_can_remove_a_stolen_one_and_the_removal_spreads() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let phone = devices[2].member_key();
    devices[1].remove(phone).unwrap();
    // The desktop learns of it from the laptop, then refuses the phone.
    pair(&mut devices, 0, 1).unwrap();
    assert!(!devices[0].roster.is_member(&phone));
    let error = pair(&mut devices, 0, 2).unwrap_err();
    assert_eq!(error, ConnectError::NotMember(phone));
}

#[test]
fn a_stolen_device_cannot_admit_an_attacker_while_it_is_being_removed() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let phone = devices[2].member_key();
    // The thief, offline, approves their own device on the stolen phone,
    // while the owner removes the phone from the laptop.
    let attacker = DeviceKey::generate();
    devices[2]
        .approve(attacker.member_key(), "Attacker")
        .unwrap();
    devices[1].remove(phone).unwrap();
    // The phone's operations reach the desktop before the removal does.
    let ops = devices[2].roster.missing_for(&devices[0].roster.ids());
    devices[0].roster.receive(&ops).unwrap();
    assert!(
        devices[0].roster.is_member(&attacker.member_key()),
        "not yet disputed"
    );
    pair(&mut devices, 0, 1).unwrap();
    for device in &devices[..2] {
        let members = device.roster.members();
        assert!(!members.contains_key(&phone));
        assert!(!members.contains_key(&attacker.member_key()), "{members:?}");
        assert_eq!(members.len(), 2);
    }
}

#[test]
fn an_attacker_admitted_in_a_dispute_cannot_remove_the_owner_devices() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let (phone, desktop) = (devices[2].member_key(), devices[0].member_key());
    let attacker = DeviceKey::generate();
    devices[2]
        .approve(attacker.member_key(), "Attacker")
        .unwrap();
    // The attacker's device, admitted only by the stolen phone, removes
    // the desktop.
    devices[2]
        .roster
        .remove(&attacker, desktop, Default::default());
    devices[1].remove(phone).unwrap();
    let ops = devices[2].roster.missing_for(&devices[1].roster.ids());
    devices[1].roster.receive(&ops).unwrap();
    let members = devices[1].roster.members();
    assert!(members.contains_key(&desktop), "{members:?}");
    assert!(!members.contains_key(&attacker.member_key()));
}

#[test]
fn devices_that_remove_each_other_are_both_removed_and_the_kit_restores_the_owner() {
    let (root, mut devices) = vault(&["Desktop", "Phone"]);
    let (desktop, phone) = (devices[0].member_key(), devices[1].member_key());
    devices[0].remove(phone).unwrap();
    devices[1].remove(desktop).unwrap();
    let ops = devices[1].roster.missing_for(&devices[0].roster.ids());
    devices[0].roster.receive(&ops).unwrap();
    assert!(devices[0].roster.members().is_empty());
    // The owner uses the recovery kit on the desktop.
    devices[0].roster.add(&root, desktop, "Desktop");
    let members = devices[0].roster.members();
    assert_eq!(members.keys().collect::<Vec<_>>(), [&desktop]);
    assert_eq!(members[&desktop].added_by, None, "added by the kit");
}

#[test]
fn members_do_not_depend_on_arrival_order() {
    let (_, mut devices) = vault(&["A", "B", "C", "D"]);
    let keys: Vec<_> = devices.iter().map(Device::member_key).collect();
    devices[0].remove(keys[3]).unwrap();
    devices[3].remove(keys[2]).unwrap();
    devices[1]
        .approve(DeviceKey::generate().member_key(), "E")
        .unwrap();
    devices[2].remove(keys[1]).unwrap();
    let mut views = Vec::new();
    for order in [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1]] {
        let mut roster = devices[0].roster.clone();
        for index in order {
            let ops = devices[index].roster.missing_for(&roster.ids());
            roster.receive(&ops).unwrap();
        }
        views.push(roster.members());
    }
    assert_eq!(views[0], views[1]);
    assert_eq!(views[0], views[2]);
}

#[test]
fn a_tampered_or_foreign_operation_is_refused() {
    let (_, mut devices) = vault(&["Desktop", "Phone"]);
    devices[1]
        .approve(DeviceKey::generate().member_key(), "Tablet")
        .unwrap();
    let mut ops = devices[1].roster.missing_for(&devices[0].roster.ids());
    if let pkm_mesh::Change::Add { name, .. } = &mut ops[0].change {
        *name = "Renamed".into();
    }
    assert_eq!(
        devices[0].roster.receive(&ops),
        Err(RosterError::BadSignature)
    );

    let (_, mut other) = vault(&["Elsewhere"]);
    let error = connect(&mut devices[0], &mut other[0], None).unwrap_err();
    assert_eq!(error, ConnectError::Roster(RosterError::OtherVault));
}

#[test]
fn a_device_cannot_sign_for_a_vault_it_does_not_belong_to() {
    let (_, mut devices) = vault(&["Desktop", "Phone"]);
    let outsider = DeviceKey::generate();
    let victim = devices[1].member_key();
    devices[0]
        .roster
        .remove(&outsider, victim, Default::default());
    assert!(devices[0].roster.is_member(&victim));
}

#[test]
fn an_approval_after_the_removal_brings_a_device_back() {
    // The desktop hears that the laptop removed the phone, and the user
    // approves the phone again on purpose; the device map shows who did.
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let (desktop, phone) = (devices[0].member_key(), devices[2].member_key());
    devices[1].remove(phone).unwrap();
    pair(&mut devices, 0, 1).unwrap();
    assert!(!devices[0].roster.is_member(&phone));
    devices[0].approve(phone, "Phone (again)").unwrap();
    pair(&mut devices, 0, 1).unwrap();
    let members = devices[1].roster.members();
    assert_eq!(members[&phone].name, "Phone (again)");
    assert_eq!(members[&phone].added_by, Some(desktop));
}

#[test]
fn a_stolen_device_writes_after_its_removal_reach_no_one() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let phone = devices[2].member_key();
    write(&mut devices[2], "Plan.md", "honest edit\n");
    pair(&mut devices, 1, 2).unwrap();
    // The laptop removes the phone after accepting its honest edit.
    devices[1].remove(phone).unwrap();
    // The thief writes, and the desktop, which has not heard of the
    // removal yet, still syncs with the phone.
    write(&mut devices[2], "Plan.md", "thief's edit\n");
    pair(&mut devices, 0, 2).unwrap();
    // Before it hears of the removal, the desktop shows the thief's edit,
    // and its user edits on top of it.
    assert_eq!(
        devices[0].replica.view()["Plan.md"],
        b"thief's edit\n".to_vec()
    );
    write(&mut devices[0], "Notes.md", "unrelated desktop note\n");
    // Once the desktop meets the laptop, both show the same files again:
    // the thief's entry stays in the history but is hidden everywhere.
    pair(&mut devices, 0, 1).unwrap();
    for device in &devices[..2] {
        let view = device.replica.view();
        assert_eq!(
            view["Plan.md"],
            b"honest edit\n".to_vec(),
            "{:?}",
            device.member_key()
        );
        assert_eq!(view["Notes.md"], b"unrelated desktop note\n".to_vec());
    }
    assert_eq!(devices[0].replica.view(), devices[1].replica.view());
    // A device that joins later never receives it either.
    let mut tablet = Device::joining(devices[1].roster.create_op().clone()).unwrap();
    devices[1].approve(tablet.member_key(), "Tablet").unwrap();
    connect(&mut devices[1], &mut tablet, None).unwrap();
    connect(&mut devices[0], &mut tablet, None).unwrap();
    assert_eq!(tablet.replica.view(), devices[1].replica.view());
}

#[test]
fn an_edit_built_on_a_hidden_entry_still_syncs() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let phone = devices[2].member_key();
    write(&mut devices[2], "Plan.md", "v1\n");
    pair(&mut devices, 0, 2).unwrap();
    pair(&mut devices, 0, 1).unwrap();
    devices[1].remove(phone).unwrap();
    write(&mut devices[2], "Plan.md", "v1\nthief\n");
    pair(&mut devices, 0, 2).unwrap();
    // The desktop's user edits the note on top of the thief's version.
    write(&mut devices[0], "Plan.md", "v1\nthief\ndesktop line\n");
    pair(&mut devices, 0, 1).unwrap();
    let view = devices[1].replica.view();
    assert_eq!(view, devices[0].replica.view());
    // The user's own edit is kept (it includes what they saw).
    assert_eq!(view["Plan.md"], b"v1\nthief\ndesktop line\n".to_vec());
}

#[test]
fn a_forged_entry_is_refused() {
    let (_, mut devices) = vault(&["Desktop", "Phone"]);
    write(&mut devices[0], "Plan.md", "real\n");
    let mut entries = devices[0]
        .replica
        .missing_for(&devices[1].replica.frontier());
    entries[0].version.content = pkm_mesh::ContentCell::loaded(Some(b"forged\n".to_vec()));
    let error = devices[1].replica.receive(&entries).unwrap_err();
    assert!(
        matches!(error, pkm_mesh::SyncError::BadSignature { .. }),
        "{error:?}"
    );
}

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n as u64) as usize
    }
}

/// Why the mesh needs no vault-key rotation (`docs/p2p.md`): every
/// connection exchanges membership before any notes, so a device can only
/// hold a note written after a removal if it has heard of that removal,
/// and then it refuses the removed device. Through any chain of meetings,
/// the removed device never receives what was written by a device that
/// already knew it was removed.
#[test]
fn a_removed_device_never_receives_what_is_written_after_its_removal() {
    let seeds: u64 = std::env::var("PKM_MESH_SEEDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(40);
    for seed in 1..=seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let (_, mut devices) = vault(&["Desktop", "Laptop", "Tablet", "Phone", "Stolen"]);
        let thief = 4;
        let stolen = devices[thief].member_key();
        let remover = rng.below(thief);
        devices[remover].remove(stolen).unwrap();
        let mut secrets = Vec::new();
        for step in 0..60 {
            if rng.below(3) == 0 {
                let writer = rng.below(devices.len());
                let path = format!("{seed}-{step}.md");
                write(&mut devices[writer], &path, "text\n");
                if writer != thief && !devices[writer].roster.is_member(&stolen) {
                    secrets.push(path);
                }
            } else {
                let (i, j) = (rng.below(devices.len()), rng.below(devices.len()));
                if i != j {
                    // Some connections drop part way, possibly between
                    // membership and notes.
                    let limit = (rng.below(3) == 0).then(|| rng.below(4));
                    let (low, high) = (i.min(j), i.max(j));
                    let (left, right) = devices.split_at_mut(high);
                    // Refusals are expected once the removal has spread.
                    let _ = connect(&mut left[low], &mut right[0], limit);
                }
            }
            let seen = devices[thief].replica.view();
            for secret in &secrets {
                assert!(
                    !seen.contains_key(secret),
                    "seed {seed}: the removed device received {secret}"
                );
            }
        }
        // The members still exchange everything among themselves.
        for _ in 0..2 {
            for i in 0..thief {
                for j in 0..thief {
                    if i < j {
                        pair(&mut devices, i, j).unwrap();
                    }
                }
            }
        }
        for secret in &secrets {
            assert!(
                devices[0].replica.view().contains_key(secret),
                "seed {seed}"
            );
        }
    }
}

/// A thief approves a device of its own before the theft is noticed. That
/// device is a real member, so removing only the stolen one would leave it
/// receiving new notes; the removal also offers the devices it admitted.
#[test]
fn removing_a_stolen_device_can_also_remove_the_devices_it_admitted() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let phone = devices[2].member_key();
    let mut attacker = Device::joining(devices[2].roster.create_op().clone()).unwrap();
    devices[2]
        .approve(attacker.member_key(), "Attacker")
        .unwrap();
    connect(&mut devices[2], &mut attacker, None).unwrap();
    let mut honest = Device::joining(devices[0].roster.create_op().clone()).unwrap();
    devices[0].approve(honest.member_key(), "Tablet").unwrap();
    connect(&mut devices[0], &mut honest, None).unwrap();
    // The thief's device reaches the laptop through the phone.
    pair(&mut devices, 1, 2).unwrap();
    assert_eq!(devices[1].admitted_by(phone), vec![attacker.member_key()]);
    // The laptop removes the phone and what it admitted.
    for device in std::iter::once(phone).chain(devices[1].admitted_by(phone)) {
        devices[1].remove(device).unwrap();
    }
    write(&mut devices[1], "Secret.md", "after the theft\n");
    pair(&mut devices, 0, 1).unwrap();
    assert!(connect(&mut devices[0], &mut attacker, None).is_err());
    assert!(connect(&mut devices[1], &mut attacker, None).is_err());
    assert!(!attacker.replica.view().contains_key("Secret.md"));
    // The tablet the owner approved stays.
    connect(&mut devices[0], &mut honest, None).unwrap();
    assert!(honest.replica.view().contains_key("Secret.md"));
}

/// Iris's counterexample (December 6): the stolen device re-adds itself
/// before it hears of its removal. The removal has not seen that addition,
/// so as an observed-remove set it would survive.
#[test]
fn a_stolen_device_cannot_keep_itself_by_re_adding_itself() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let phone = devices[2].member_key();
    devices[2].approve(phone, "Phone").unwrap();
    devices[0].remove(phone).unwrap();
    pair(&mut devices, 1, 2).unwrap();
    pair(&mut devices, 0, 1).unwrap();
    for device in &devices[..2] {
        assert!(
            !device.roster.is_member(&phone),
            "{:?}",
            device.member_key()
        );
    }
    // And a second device approved by the thief concurrently gives no way back.
    let mut helper = Device::joining(devices[0].roster.create_op().clone()).unwrap();
    devices[2].approve(helper.member_key(), "Helper").unwrap();
    let _ = connect(&mut devices[2], &mut helper, None);
    let _ = pair(&mut devices, 0, 2);
    assert!(!devices[0].roster.is_member(&helper.member_key()));
}

/// Iris's review, item 2: a member that has not heard of the removal
/// approves the stolen device again (the thief asks it to). A removal wins
/// over an addition of the same device it did not see; only an addition
/// made after the removal brings a device back.
#[test]
fn a_removal_wins_over_a_concurrent_re_approval_of_the_same_device() {
    let (root, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let phone = devices[2].member_key();
    devices[1].approve(phone, "Phone").unwrap();
    devices[0].remove(phone).unwrap();
    pair(&mut devices, 0, 1).unwrap();
    for device in &devices[..2] {
        assert!(!device.roster.is_member(&phone));
    }
    // An addition made after the removal (here by the kit) restores it.
    devices[0].roster.add(&root, phone, "Phone");
    pair(&mut devices, 0, 1).unwrap();
    assert!(devices[1].roster.is_member(&phone));
}

/// Iris's review, round 2: a device that has already been removed tries to
/// remove the thief. Its removal would not count, so it is refused instead
/// of silently doing nothing; after the kit restores the owner's device,
/// the kit removes the thief.
#[test]
fn a_removed_device_cannot_remove_and_the_kit_can() {
    let (root, mut devices) = vault(&["Desktop", "Phone"]);
    let (desktop, phone) = (devices[0].member_key(), devices[1].member_key());
    devices[1].remove(desktop).unwrap();
    pair(&mut devices, 0, 1).unwrap_err();
    assert!(!devices[0].roster.is_member(&desktop));
    assert_eq!(
        devices[0].remove(phone),
        Err(pkm_mesh::MembershipError::NotAMember(desktop))
    );
    // The user restores the desktop and removes the thief with the kit.
    devices[0].roster.add(&root, desktop, "Desktop");
    devices[0].remove_with(&root, phone);
    assert!(devices[0].roster.is_member(&desktop));
    assert!(!devices[0].roster.is_member(&phone));
    write(&mut devices[0], "Secret.md", "after the restore\n");
    assert!(pair(&mut devices, 0, 1).is_err());
    assert!(!devices[1].replica.view().contains_key("Secret.md"));
}

/// A caller must never remove itself, even when it is still a member in
/// its own view and the admitted-by chain runs through it. This is the
/// library half of B3's sequential cascade: the caller's local roster
/// can still list it (and the target) as members while the target's
/// admission chain leads back to the caller.
#[test]
fn a_member_cannot_remove_itself_through_a_cascade() {
    let (_, mut devices) = vault(&["alpha", "beta", "gamma"]);
    let (alpha, beta, gamma) = (
        devices[0].member_key(),
        devices[1].member_key(),
        devices[2].member_key(),
    );
    // Gamma admits a helper of its own; the chain gamma -> helper is
    // real, and helper -> alpha would close a loop comes from the caller
    // admitting alpha... build the probe chain instead: alpha admitted
    // beta, beta admitted gamma, gamma admitted helper. Removing alpha
    // from gamma would cascade into gamma itself.
    let mut helper = Device::joining(devices[0].roster.create_op().clone()).unwrap();
    devices[2].approve(helper.member_key(), "helper").unwrap();
    connect(&mut devices[2], &mut helper, None).unwrap();
    pair(&mut devices, 0, 2).unwrap();
    pair(&mut devices, 1, 2).unwrap();
    // Gamma's view: alpha admitted beta, beta admitted gamma, gamma
    // admitted helper. A stolen-cascade on alpha therefore Includes
    // gamma (the caller).
    assert!(devices[2].admitted_by(alpha).contains(&gamma));
    assert_eq!(
        devices[2].remove_stolen(alpha),
        Err(pkm_mesh::MembershipError::WouldRemoveSelf(gamma))
    );
    // Refused means untouched: no removal ops were signed.
    assert!(devices[2].roster.is_member(&alpha));
    assert!(devices[2].roster.is_member(&beta));
    assert!(devices[2].roster.is_member(&gamma));
    // A single remove of itself is refused the same way.
    assert_eq!(
        devices[2].remove(gamma),
        Err(pkm_mesh::MembershipError::WouldRemoveSelf(gamma))
    );
    assert!(devices[2].roster.is_member(&gamma));
}

/// Removing a stolen device also removes the devices it admitted.
#[test]
fn remove_stolen_takes_the_devices_it_admitted_too() {
    let (_, mut devices) = vault(&["Desktop", "Phone"]);
    let phone = devices[1].member_key();
    let mut accomplice = Device::joining(devices[1].roster.create_op().clone()).unwrap();
    devices[1]
        .approve(accomplice.member_key(), "Accomplice")
        .unwrap();
    let mut second = Device::joining(devices[1].roster.create_op().clone()).unwrap();
    accomplice
        .roster
        .receive(&devices[1].roster.missing_for(&accomplice.roster.ids()))
        .unwrap();
    accomplice.approve(second.member_key(), "Second").unwrap();
    connect(&mut accomplice, &mut second, None).unwrap();
    connect(&mut devices[1], &mut accomplice, None).unwrap();
    pair(&mut devices, 0, 1).unwrap();
    let removed = devices[0].remove_stolen(phone).unwrap();
    assert_eq!(removed.len(), 3);
    for key in [phone, accomplice.member_key(), second.member_key()] {
        assert!(!devices[0].roster.is_member(&key));
    }
}

/// A removed device must not be able to remove others back, and a member
/// must be able to re-admit a removed device. Regression (bughunt
/// 2026-12-11): after Desktop removes Phone and they meet (the session
/// is refused, but the roster exchange still delivers), Phone tries to
/// remove Desktop back. `Device::remove` refuses it locally, but the
/// `pkm-mesh remove` CLI goes through `remove_stolen`, whose cascade
/// removed 3 devices in the probe (the target plus the devices the
/// caller itself had admitted, including the caller). This test pins
/// the library contract: a non-member's removal is refused, and a
/// member can re-admit the removed device afterwards.
#[test]
fn a_removed_device_cannot_remove_back_and_a_member_can_readd_it() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let desktop = devices[0].member_key();
    let phone = devices[2].member_key();
    // Desktop removes the phone. A direct session with the phone is now
    // refused, but the removal still reaches the phone through the laptop.
    devices[0].remove(phone).unwrap();
    assert!(pair(&mut devices, 0, 2).is_err());
    pair(&mut devices, 0, 1).unwrap();
    assert!(pair(&mut devices, 1, 2).is_err());
    assert!(!devices[2].roster.is_member(&phone));
    // The removed phone tries to remove the desktop back. It is no longer
    // a member, so this must be refused and must not spread.
    assert!(devices[2].remove(desktop).is_err());
    assert!(devices[2].remove_stolen(desktop).is_err());
    pair(&mut devices, 0, 1).unwrap();
    assert!(devices[0].roster.is_member(&desktop));
    assert!(devices[1].roster.is_member(&desktop));
    // A member can re-admit the removed device: it becomes a member again
    // and syncs.
    devices[0].approve(phone, "Phone").unwrap();
    pair(&mut devices, 0, 2).unwrap();
    assert!(devices[2].roster.is_member(&phone));
    write(&mut devices[0], "Secret.md", "after the re-add\n");
    pair(&mut devices, 0, 2).unwrap();
    assert_eq!(
        devices[2].replica.view()["Secret.md"],
        b"after the re-add\n".to_vec()
    );
}

/// Probe 7 (docs/bugs/2026-12-11-sync.md B3): the sequential removal
/// cascade. Alpha removes gamma; sessions with gamma are refused, but
/// the removal reaches gamma, so gamma tries to remove alpha back
/// through the stolen-cascade and must be refused without destroying
/// the mesh. Alpha and beta stay members, keep syncing, and gamma
/// knows it is removed.
#[test]
fn probe_seven_sequential_removal_cannot_destroy_the_mesh() {
    let (_, mut devices) = vault(&["alpha", "beta", "gamma"]);
    let (alpha, beta, gamma) = (
        devices[0].member_key(),
        devices[1].member_key(),
        devices[2].member_key(),
    );
    devices[0].remove(gamma).unwrap();
    // Alpha-beta sync carries the removal toward gamma; gamma's own
    // refused sessions must still deliver it (B3 decision 2).
    pair(&mut devices, 0, 1).unwrap();
    assert!(pair(&mut devices, 0, 2).is_err());
    assert!(pair(&mut devices, 1, 2).is_err());
    assert!(
        !devices[2].roster.is_member(&gamma),
        "gamma must learn of its removal from the refused sessions"
    );
    // Gamma tries to remove alpha, and to cascade-remove it as stolen.
    // Both must be refused before anything is signed.
    assert_eq!(
        devices[2].remove(alpha),
        Err(pkm_mesh::MembershipError::NotAMember(gamma))
    );
    assert_eq!(
        devices[2].remove_stolen(alpha),
        Err(pkm_mesh::MembershipError::NotAMember(gamma))
    );
    assert!(devices[2].roster.is_member(&alpha));
    assert!(devices[2].roster.is_member(&beta));
    // Alpha and beta are untouched and still sync.
    pair(&mut devices, 0, 1).unwrap();
    assert!(devices[0].roster.is_member(&alpha));
    assert!(devices[0].roster.is_member(&beta));
    assert!(devices[1].roster.is_member(&alpha));
    assert!(devices[1].roster.is_member(&beta));
    write(&mut devices[0], "After.md", "alpha still syncs\n");
    pair(&mut devices, 0, 1).unwrap();
    assert_eq!(
        devices[1].replica.view()["After.md"],
        b"alpha still syncs\n".to_vec()
    );
    assert!(!devices[2].replica.view().contains_key("After.md"));
}

/// A removed device whose stale view still lists everyone as members
/// (it has not met a member since its removal) must still be refused
/// by `remove_stolen` when the cascade would include itself: the
/// caller's membership check runs against its merged local view, so
/// this pins the self-protection half of B3 decision 1 on a view where
/// the caller still believes it is a member.
#[test]
fn a_stale_view_cascade_that_would_remove_the_caller_is_refused_without_signing() {
    let (_, mut devices) = vault(&["alpha", "beta", "gamma"]);
    let (alpha, beta, gamma) = (
        devices[0].member_key(),
        devices[1].member_key(),
        devices[2].member_key(),
    );
    // Alpha admitted beta and gamma (vault helper), so on gamma's
    // pre-removal view the cascade from alpha runs through gamma.
    devices[0].remove(gamma).unwrap();
    // Gamma never meets anyone: its local view is unchanged and still
    // lists alpha, beta and itself as members.
    assert!(devices[2].roster.is_member(&gamma));
    assert!(devices[2].admitted_by(alpha).contains(&gamma));
    assert_eq!(
        devices[2].remove_stolen(alpha),
        Err(pkm_mesh::MembershipError::WouldRemoveSelf(gamma))
    );
    // Nothing was signed: gamma's roster is exactly as before.
    assert!(devices[2].roster.is_member(&alpha));
    assert!(devices[2].roster.is_member(&beta));
    assert!(devices[2].roster.is_member(&gamma));
    // And the honest members still sync with each other.
    pair(&mut devices, 0, 1).unwrap();
    assert!(devices[0].roster.is_member(&alpha));
    assert!(devices[1].roster.is_member(&beta));
}

/// Delivery on a refused session (B3 decision 2): after alpha removes
/// gamma, a refused session between alpha and gamma delivers the
/// signed removal op itself, signature-verified by `receive`, before
/// the session aborts. Gamma then shows itself as removed and cannot
/// remove anyone.
#[test]
fn a_refused_session_delivers_the_removal_op() {
    let (_, mut devices) = vault(&["alpha", "beta", "gamma"]);
    let (alpha, gamma) = (devices[0].member_key(), devices[2].member_key());
    devices[0].remove(gamma).unwrap();
    let before = devices[2].roster.ids();
    let error = pair(&mut devices, 0, 2).unwrap_err();
    assert_eq!(error, ConnectError::NotMember(gamma));
    let learned = devices[2].roster.ids().difference(&before).count();
    assert!(
        learned >= 1,
        "the refused session delivered no membership op; ids before={before:?}"
    );
    assert!(!devices[2].roster.is_member(&gamma));
    // A removed device that learned of its removal cannot remove anyone.
    assert!(devices[2].remove(alpha).is_err());
    assert!(devices[2].remove_stolen(alpha).is_err());
}

/// Regression (crypto review 2026-12-11, checklist 9 / §7 item 9): a
/// signature with a non-canonical `s` (the classic Ed25519 malleation,
/// `s + L`) must not verify, so the same membership op cannot gain a
/// second op id. Membership, entry and session verification use
/// `verify_strict`, which also rejects weak/small-order keys that plain
/// `verify` lets through.
#[test]
fn a_malleated_membership_signature_is_refused() {
    let (_, mut devices) = vault(&["Desktop", "Phone"]);
    let phone = devices[1].member_key();
    devices[0].remove(phone).unwrap();
    let mut ops = devices[0].roster.missing_for(&devices[1].roster.ids());
    assert_eq!(ops.len(), 1);
    // Malleate: s' = s + L (mod 2^256), R unchanged. The payload is the
    // same, so a lenient verifier would accept it under a second op id.
    let sig = &mut ops[0].signature;
    let mut s_bytes = [0u8; 32];
    s_bytes.copy_from_slice(&sig[32..]);
    // L = 2^252 + 27742317777372353535851937790883648493, little-endian.
    const L: [u8; 32] = [
        0xed, 0xd3, 0xf5, 0x5c, 0x1a, 0x63, 0x12, 0x58, 0xd6, 0x9c, 0xf7, 0xa2, 0xde, 0xf9, 0xde,
        0x14, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        0x00, 0x10,
    ];
    let mut carry = 0u16;
    for i in 0..32 {
        let sum = s_bytes[i] as u16 + L[i] as u16 + carry;
        s_bytes[i] = sum as u8;
        carry = sum >> 8;
    }
    sig[32..].copy_from_slice(&s_bytes);
    // The malleated op must be refused by the receiving device.
    let result = devices[1].roster.receive(&ops);
    assert!(
        matches!(result, Err(RosterError::BadSignature)),
        "malleated op must be refused, got {result:?}"
    );
    // The honest op (the sender roster still holds it unmutated) is
    // accepted by the same receiver.
    let honest = devices[0].roster.missing_for(&devices[1].roster.ids());
    assert_eq!(
        devices[1].roster.receive(&honest),
        Ok(1),
        "honest op must still be accepted"
    );
}

/// Regression (fuzz, recovery_kit target): a 21-word phrase whose
/// normalised form parses as a *12-word* mnemonic plus trailing words
/// must not be accepted as a 24-word recovery kit. `bip39::Mnemonic::
/// parse` accepts 12/15/18/21/24-word phrases; Frostflake kits are
/// always 24 words (256-bit entropy), so anything else is refused.
#[test]
fn a_shorter_word_count_is_not_a_recovery_kit() {
    // 21 words: valid BIP39 length, wrong kit length. The fuzz crash
    // input had this shape (abandon/divorce/.../art).
    let twentyone = "abandon divorce abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
    assert_eq!(twentyone.split_whitespace().count(), 21);
    assert!(
        RecoveryKit::from_words(twentyone).is_err(),
        "a 21-word phrase must not become a recovery kit"
    );
    // 12 words likewise (the other short length the parser accepts).
    let twelve = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon";
    // (checksum will almost surely fail too; either way it is refused)
    assert!(RecoveryKit::from_words(twelve).is_err());
}

/// The removal screen signs exactly what the user picked: a device can
/// remove the one that once admitted it and stay a member, and a list with
/// the caller on it is refused before anything is signed.
#[test]
fn remove_each_removes_only_the_listed_devices() {
    let (_, mut devices) = vault(&["Desktop", "Laptop", "Phone"]);
    let (desktop, laptop, phone) = (
        devices[0].member_key(),
        devices[1].member_key(),
        devices[2].member_key(),
    );
    pair(&mut devices, 0, 1).unwrap();
    pair(&mut devices, 1, 2).unwrap();
    let before = devices[1].roster.ids();
    assert_eq!(
        devices[1].remove_each(&[phone, laptop]),
        Err(pkm_mesh::MembershipError::WouldRemoveSelf(laptop))
    );
    assert_eq!(devices[1].roster.ids(), before, "nothing was signed");

    // The laptop came in through the desktop's chain and still removes it.
    assert!(devices[1].admitted_by(desktop).contains(&laptop));
    devices[1].remove_each(&[desktop]).unwrap();
    assert!(!devices[1].roster.is_member(&desktop));
    pair(&mut devices, 1, 2).unwrap();
    for device in &devices[1..] {
        assert!(device.roster.is_member(&laptop) && device.roster.is_member(&phone));
        assert!(!device.roster.is_member(&desktop));
    }
    // Told of its removal, the desktop cannot remove anyone back.
    assert!(pair(&mut devices, 1, 0).is_err());
    assert_eq!(
        devices[0].remove_each(&[laptop]),
        Err(pkm_mesh::MembershipError::NotAMember(desktop))
    );
}
