//! The sync session over a connection: two threads, each running one side,
//! talking through channels that can drop part way or relay between two
//! different connections.

use std::sync::mpsc::{Receiver, Sender, channel};

use pkm_mesh::{
    Device, RecoveryKit, connect,
    session::{Conn, NoSave, SessionError, run},
};

struct Pipe {
    tx: Sender<Vec<u8>>,
    rx: Receiver<Vec<u8>>,
    binding: [u8; 32],
    /// Messages this end may still send before the connection drops.
    budget: Option<usize>,
}

impl Conn for Pipe {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        if let Some(budget) = &mut self.budget {
            if *budget == 0 {
                return Err(std::io::ErrorKind::ConnectionReset.into());
            }
            *budget -= 1;
        }
        self.tx
            .send(message.to_vec())
            .map_err(|_| std::io::ErrorKind::BrokenPipe.into())
    }
    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        self.rx
            .recv()
            .map_err(|_| std::io::ErrorKind::ConnectionReset.into())
    }
    fn binding(&self) -> [u8; 32] {
        self.binding
    }
}

fn pipes(budget: Option<usize>, bindings: ([u8; 32], [u8; 32])) -> (Pipe, Pipe) {
    let (a_tx, b_rx) = channel();
    let (b_tx, a_rx) = channel();
    (
        Pipe {
            tx: a_tx,
            rx: a_rx,
            binding: bindings.0,
            budget,
        },
        Pipe {
            tx: b_tx,
            rx: b_rx,
            binding: bindings.1,
            budget,
        },
    )
}

type Results = (
    Result<pkm_mesh::session::Outcome, SessionError>,
    Result<pkm_mesh::session::Outcome, SessionError>,
);

/// Runs a session between `a` (initiator) and `b` on two threads.
fn session(
    a: &mut Device,
    b: &mut Device,
    budget: Option<usize>,
    bindings: ([u8; 32], [u8; 32]),
) -> Results {
    let (mut left, mut right) = pipes(budget, bindings);
    std::thread::scope(|scope| {
        // Each pipe moves into its thread, so a side that stops closes it
        // and the other side's next read fails instead of waiting.
        let first = scope.spawn(move || run(a, &mut NoSave, &mut left, true));
        let second = scope.spawn(move || run(b, &mut NoSave, &mut right, false));
        let first = first.join().unwrap();
        // A side that failed drops its pipe, so the other one stops too.
        let second = second.join().unwrap();
        (first, second)
    })
}

fn sync(a: &mut Device, b: &mut Device) -> Results {
    session(a, b, None, ([7; 32], [7; 32]))
}

fn vault(names: &[&str]) -> Vec<Device> {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, names[0]);
    let mut devices = Vec::new();
    for name in &names[1..] {
        let mut device = Device::joining(first.roster.create_op().clone()).unwrap();
        first.approve(device.member_key(), name).unwrap();
        connect(&mut first, &mut device, None).unwrap();
        devices.push(device);
    }
    devices.insert(0, first);
    for index in 1..devices.len() {
        let (left, right) = devices.split_at_mut(index);
        connect(&mut left[0], &mut right[0], None).unwrap();
    }
    devices
}

fn write(device: &mut Device, path: &str, text: &str) {
    device.replica.write(path, Some(text.as_bytes().to_vec()));
}

/// A pipe whose ends refuse a message that would push the session's sent
/// bytes over `budget` — a connection that drops part way through a long
/// transfer, where the partial message is lost whole (framing is atomic).
struct BytePipe {
    tx: Sender<Vec<u8>>,
    rx: Receiver<Vec<u8>>,
    binding: [u8; 32],
    budget: usize,
    sent: usize,
}

impl Conn for BytePipe {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        if self.sent + message.len() > self.budget {
            return Err(std::io::ErrorKind::ConnectionReset.into());
        }
        self.sent += message.len();
        self.tx
            .send(message.to_vec())
            .map_err(|_| std::io::ErrorKind::BrokenPipe.into())
    }
    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        self.rx
            .recv()
            .map_err(|_| std::io::ErrorKind::ConnectionReset.into())
    }
    fn binding(&self) -> [u8; 32] {
        self.binding
    }
}

fn byte_pipes(budget: usize) -> (BytePipe, BytePipe) {
    let (a_tx, b_rx) = channel();
    let (b_tx, a_rx) = channel();
    (
        BytePipe {
            tx: a_tx,
            rx: a_rx,
            binding: [9; 32],
            budget,
            sent: 0,
        },
        BytePipe {
            tx: b_tx,
            rx: b_rx,
            binding: [9; 32],
            budget,
            sent: 0,
        },
    )
}

/// B1 regression (`docs/bugs/2026-12-11-sync.md`): history must move in
/// bounded chunks that are applied as they arrive. With one atomic history
/// message per direction, a connection that drops part way through a long
/// transfer loses everything, and repeated drops at the same point (a busy
/// peer, a kill) starve the pair forever — the devices never converge even
/// in a quiet settle. Here every session drops once its byte budget is
/// spent; progress must still accumulate until the replicas agree.
#[test]
fn dropped_long_transfers_still_converge() {
    let mut devices = vault(&["Desktop", "Laptop"]);
    // One direction carries ~6.4 MiB of entry content (100 x 64 KiB).
    for index in 0..100 {
        let path = format!("att{index:03}.bin");
        let bytes = vec![(index % 251) as u8; 64 * 1024];
        devices[1].replica.write(&path, Some(bytes));
    }
    let budget = 5 * 1024 * 1024;
    let mut converged = false;
    for _round in 0..12 {
        let (mut left, mut right) = byte_pipes(budget);
        let (head, tail) = devices.split_at_mut(1);
        std::thread::scope(|scope| {
            // Pipes move into the threads: when a side stops, its end drops
            // and the other side's next read fails instead of waiting.
            let first = scope.spawn(move || run(&mut head[0], &mut NoSave, &mut left, true));
            let second = scope.spawn(move || run(&mut tail[0], &mut NoSave, &mut right, false));
            let _ = first.join().unwrap();
            let _ = second.join().unwrap();
        });
        if devices[0].replica.view() == devices[1].replica.view()
            && devices[0].replica.frontier() == devices[1].replica.frontier()
        {
            converged = true;
            break;
        }
    }
    assert!(
        converged,
        "replicas did not converge under repeated mid-transfer drops"
    );
    assert_eq!(devices[0].replica.view(), devices[1].replica.view());
    assert_eq!(devices[0].replica.view().len(), 100);
}

#[test]
fn two_devices_sync_over_a_connection() {
    let mut devices = vault(&["Desktop", "Laptop"]);
    write(&mut devices[0], "Plan.md", "desktop\n");
    write(&mut devices[1], "Ideas.md", "laptop\n");
    let [a, b] = &mut devices[..] else {
        unreachable!()
    };
    let (first, second) = sync(a, b);
    let (first, second) = (first.unwrap(), second.unwrap());
    assert_eq!(first.peer, b.member_key());
    assert_eq!(second.peer, a.member_key());
    assert_eq!((first.sent, first.received), (1, 1));
    assert_eq!(a.replica.view(), b.replica.view());
    assert_eq!(a.replica.view().len(), 2);
}

#[test]
fn a_removed_device_learns_of_its_removal_and_receives_nothing() {
    let mut devices = vault(&["Desktop", "Phone"]);
    let phone = devices[1].member_key();
    devices[0].remove(phone).unwrap();
    write(&mut devices[0], "Secret.md", "after the removal\n");
    let [a, b] = &mut devices[..] else {
        unreachable!()
    };
    // Whichever side starts.
    for initiator_is_phone in [false, true] {
        let (first, second) = if initiator_is_phone {
            sync(b, a)
        } else {
            sync(a, b)
        };
        assert!(first.is_err() && second.is_err(), "{first:?} {second:?}");
        assert!(!b.replica.view().contains_key("Secret.md"));
        // The phone now knows it was removed.
        assert!(!b.roster.is_member(&phone));
    }
}

#[test]
fn a_relay_that_joins_two_connections_cannot_pose_as_either_device() {
    let mut devices = vault(&["Desktop", "Laptop"]);
    let [a, b] = &mut devices[..] else {
        unreachable!()
    };
    // Each side's channel binding differs: the relay terminated two
    // separate encrypted connections and forwards between them.
    let (first, second) = session(a, b, None, ([1; 32], [2; 32]));
    assert!(matches!(first, Err(SessionError::BadProof)), "{first:?}");
    assert!(matches!(second, Err(SessionError::BadProof)), "{second:?}");
}

#[test]
fn a_device_of_another_vault_is_refused() {
    let mut ours = vault(&["Desktop"]);
    let mut theirs = vault(&["Stranger"]);
    let (first, second) = sync(&mut ours[0], &mut theirs[0]);
    assert!(matches!(first, Err(SessionError::OtherVault)), "{first:?}");
    assert!(
        matches!(second, Err(SessionError::OtherVault)),
        "{second:?}"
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

/// The removal secrecy test over sessions that drop after any message: a
/// removed device never receives what a device that knew of the removal
/// wrote, and the members still converge.
#[test]
fn dropped_sessions_never_leak_to_a_removed_device_and_members_converge() {
    let seeds: u64 = std::env::var("PKM_MESH_SEEDS")
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(20);
    for seed in 1..=seeds {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut devices = vault(&["Desktop", "Laptop", "Tablet", "Stolen"]);
        let thief = 3;
        let stolen = devices[thief].member_key();
        devices[rng.below(thief)].remove(stolen).unwrap();
        let mut secrets = Vec::new();
        for step in 0..40 {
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
                    let budget = (rng.below(2) == 0).then(|| rng.below(8));
                    let (low, high) = (i.min(j), i.max(j));
                    let (left, right) = devices.split_at_mut(high);
                    let _ = session(&mut left[low], &mut right[0], budget, ([3; 32], [3; 32]));
                }
            }
            let seen = devices[thief].replica.view();
            for secret in &secrets {
                assert!(!seen.contains_key(secret), "seed {seed}: leaked {secret}");
            }
        }
        for _ in 0..2 {
            for i in 0..thief {
                for j in i + 1..thief {
                    let (left, right) = devices.split_at_mut(j);
                    let (first, second) = sync(&mut left[i], &mut right[0]);
                    first.unwrap();
                    second.unwrap();
                }
            }
        }
        let view = devices[0].replica.view();
        for device in &devices[1..thief] {
            assert_eq!(device.replica.view(), view, "seed {seed}");
        }
        for secret in &secrets {
            assert!(view.contains_key(secret), "seed {seed}");
        }
    }
}

/// Notes how much room the session gives the peer, and when.
struct CapPipe {
    pipe: Pipe,
    raised: std::sync::Arc<std::sync::Mutex<Vec<&'static str>>>,
}

impl Conn for CapPipe {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.pipe.send(message)
    }
    fn recv(&mut self) -> std::io::Result<Vec<u8>> {
        self.pipe.recv()
    }
    fn proved(&mut self) {
        self.raised.lock().unwrap().push("proved");
    }
    fn authenticate(&mut self) {
        self.raised.lock().unwrap().push("member");
    }
    fn binding(&self) -> [u8; 32] {
        self.pipe.binding()
    }
}

/// Anybody can prove a key of their own: only a member gets the room a
/// history round needs.
#[test]
fn a_proved_stranger_never_gets_the_room_of_a_member() {
    let mut devices = vault(&["Desktop", "Laptop"]);
    let stranger = Device::joining(devices[0].roster.create_op().clone()).unwrap();
    devices.push(stranger);
    for (peer, raised) in [(1, vec!["proved", "member"]), (2, vec!["proved"])] {
        for starts in [true, false] {
            let seen = std::sync::Arc::default();
            let (left, mut right) = pipes(None, ([5; 32], [5; 32]));
            let mut left = CapPipe {
                pipe: left,
                raised: std::sync::Arc::clone(&seen),
            };
            let (host, others) = devices.split_at_mut(1);
            std::thread::scope(|scope| {
                scope.spawn(move || {
                    let _ = run(&mut host[0], &mut NoSave, &mut left, starts);
                });
                scope.spawn(move || {
                    let _ = run(&mut others[peer - 1], &mut NoSave, &mut right, !starts);
                });
            });
            assert_eq!(
                *seen.lock().unwrap(),
                raised,
                "peer {peer}, starts {starts}"
            );
        }
    }
}
