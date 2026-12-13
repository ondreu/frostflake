//! Property: no edit saved by a mesh device is silently lost.
//!
//! Two to four in-process `pkm-mesh::Replica`s edit, delete, rename (delete
//! plus create of the same bytes), go offline, drop a connection mid-meeting
//! and restart from a backup (new incarnation, same history). Once every
//! pair meets, all views and pending conflict records must agree, and every
//! saved edit token must be in a current file, in retained log history, or
//! in a pending conflict record.

use std::collections::BTreeMap;

use pkm_mesh::{Replica, meet};
use proptest::prelude::*;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Op {
    Edit { device: u8, slot: u8, token: u16 },
    Delete { device: u8, slot: u8 },
    Rename { device: u8, from: u8, to: u8 },
    Meet { left: u8, right: u8, limit: u8 },
    Restart { device: u8 },
}

fn path(slot: u8) -> String {
    format!("Note-{slot}.md")
}

fn op_strategy(devices: usize) -> impl Strategy<Value = Op> {
    let device = 0u8..devices as u8;
    let slot = 0u8..3;
    prop_oneof![
        5 => (device.clone(), slot.clone(), 0u16..u16::MAX)
            .prop_map(|(device, slot, token)| Op::Edit { device, slot, token }),
        2 => (device.clone(), slot.clone()).prop_map(|(device, slot)| Op::Delete { device, slot }),
        2 => (device.clone(), slot.clone(), slot.clone())
            .prop_map(|(device, from, to)| Op::Rename { device, from, to }),
        8 => (device.clone(), device.clone(), 0u8..4).prop_map(|(left, right, limit)| Op::Meet {
            left,
            right,
            limit,
        }),
        1 => device.prop_map(|device| Op::Restart { device }),
    ]
}

fn pending_view(replica: &Replica) -> Vec<(String, String, String)> {
    let mut records: Vec<_> = replica
        .pending_conflicts()
        .into_iter()
        .map(|record| (record.path, record.shown, record.other))
        .collect();
    records.sort();
    records
}

fn run(ops: &[Op], devices: usize) -> Vec<String> {
    let mut all: Vec<Replica> = (0..devices as u8)
        .map(|i| Replica::new(&format!("device-{i}")))
        .collect();
    let mut saved: Vec<String> = Vec::new();

    for op in ops {
        match *op {
            Op::Edit {
                device,
                slot,
                token,
            } => {
                let target = path(slot);
                let old = all[device as usize]
                    .view()
                    .get(&target)
                    .cloned()
                    .unwrap_or_default();
                let token_text = format!("[{token}]\n");
                let mut bytes = old;
                bytes.extend_from_slice(token_text.as_bytes());
                all[device as usize].write(&target, Some(bytes));
                saved.push(token_text);
            }
            Op::Delete { device, slot } => {
                all[device as usize].write(&path(slot), None);
            }
            Op::Rename { device, from, to } => {
                if from == to {
                    continue;
                }
                let source = path(from);
                let target = path(to);
                let bytes = all[device as usize].view().get(&source).cloned();
                if let Some(bytes) = bytes
                    && !all[device as usize].view().contains_key(&target)
                {
                    all[device as usize].write(&source, None);
                    all[device as usize].write(&target, Some(bytes));
                }
            }
            Op::Meet { left, right, limit } => {
                if left == right {
                    continue;
                }
                let (low, high) = (left.min(right) as usize, left.max(right) as usize);
                let (head, tail) = all.split_at_mut(high);
                meet(
                    &mut head[low],
                    &mut tail[0],
                    (limit > 0).then_some(limit as usize),
                )
                .unwrap();
            }
            Op::Restart { device } => {
                all[device as usize] = all[device as usize].restored();
            }
        }
    }

    // Reconnect every pair until nothing changes.
    for _ in 0..devices {
        for i in 0..devices {
            for j in i + 1..devices {
                let (head, tail) = all.split_at_mut(j);
                meet(&mut head[i], &mut tail[0], None).unwrap();
            }
        }
    }

    let views: Vec<BTreeMap<String, Vec<u8>>> = all.iter().map(Replica::view).collect();
    for (index, view) in views.iter().enumerate().skip(1) {
        assert_eq!(view, &views[0], "device {index} disagrees on current files");
    }
    let pending: Vec<_> = all.iter().map(pending_view).collect();
    for (index, records) in pending.iter().enumerate().skip(1) {
        assert_eq!(
            records, &pending[0],
            "device {index} disagrees on pending conflict records"
        );
    }

    let mut history_texts: Vec<String> = Vec::new();
    for replica in &all {
        for entry in replica.missing_for(&Default::default()) {
            if let Some(bytes) = entry.version.content_bytes() {
                history_texts.push(String::from_utf8_lossy(&bytes).into_owned());
            }
        }
    }
    let mut shown_texts: Vec<String> = Vec::new();
    for replica in &all {
        for record in pending_view(replica) {
            shown_texts.push(record.1);
            shown_texts.push(record.2);
        }
    }
    let current_texts: Vec<String> = views[0]
        .values()
        .map(|bytes| String::from_utf8_lossy(bytes).into_owned())
        .collect();

    for token in &saved {
        let in_current = current_texts
            .iter()
            .any(|text| text.contains(token.as_str()));
        let in_history = history_texts
            .iter()
            .any(|text| text.contains(token.as_str()));
        let in_record = shown_texts.iter().any(|text| text.contains(token.as_str()));
        assert!(
            in_current || in_history || in_record,
            "edit {token:?} was silently lost"
        );
    }
    saved
}

proptest! {
    #![proptest_config(ProptestConfig::with_cases(48))]

    #[test]
    fn no_edit_is_lost_with_three_devices(
        ops in proptest::collection::vec(op_strategy(3), 1..18),
    ) {
        let _ = run(&ops, 3);
    }

    #[test]
    fn no_edit_is_lost_with_four_devices(
        ops in proptest::collection::vec(op_strategy(4), 1..14),
    ) {
        let _ = run(&ops, 4);
    }
}

/// Longer seed sweep behind an ignored test for nightly / heavy hosts.
#[test]
#[ignore = "long sweep: run with PKM_MESH_PROP_SEEDS on a heavy host"]
fn long_no_lost_edit_sweep() {
    let cases: usize = std::env::var("PKM_MESH_PROP_SEEDS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1500);
    let mut runner =
        proptest::test_runner::TestRunner::new(ProptestConfig::with_cases(cases as u32));
    for seed in 1..=cases {
        runner
            .run(&proptest::collection::vec(op_strategy(3), 1..18), |ops| {
                let _ = run(&ops, 3);
                Ok(())
            })
            .unwrap_or_else(|e| panic!("seed {seed}: {e}"));
    }
}
