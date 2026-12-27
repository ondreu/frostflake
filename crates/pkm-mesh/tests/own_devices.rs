//! What two of a user's own devices tell each other after a session, and one
//! device's question about another's versions: who gets an answer, who does
//! not, and that neither reaches the log.

use std::{
    cell::{Cell, RefCell},
    sync::mpsc::{Receiver, Sender, channel},
};

use pkm_mesh::{
    Device, MemberKey, RecoveryKit,
    ask::{self, Asked, Question},
    connect,
    private::{self, Records, Shared},
    session::{Blocking, Conn, NoSave, Opened, Purpose, SessionError, at_once, run},
};
use zeroize::Zeroizing;

struct Pipe {
    tx: Sender<Vec<u8>>,
    rx: Receiver<Vec<u8>>,
    /// Everything this end sent.
    said: Vec<Vec<u8>>,
}

impl Conn for Pipe {
    fn send(&mut self, message: &[u8]) -> std::io::Result<()> {
        self.said.push(message.to_vec());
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
        [7; 32]
    }
}

fn pipes() -> (Pipe, Pipe) {
    let (a_tx, b_rx) = channel();
    let (b_tx, a_rx) = channel();
    let said = Vec::new;
    (
        Pipe {
            tx: a_tx,
            rx: a_rx,
            said: said(),
        },
        Pipe {
            tx: b_tx,
            rx: b_rx,
            said: said(),
        },
    )
}

fn group() -> (Device, Device) {
    let root = RecoveryKit::generate().root_key("pass");
    let mut first = Device::first(&root, "Desk");
    let mut second = Device::joining(first.roster.create_op().clone()).unwrap();
    first.approve(second.member_key(), "Phone").unwrap();
    connect(&mut first, &mut second, None).unwrap();
    (first, second)
}

fn records(list: &[(&str, &str)]) -> Records {
    list.iter()
        .map(|(name, text)| ((*name).to_owned(), Zeroizing::new(text.as_bytes().to_vec())))
        .collect()
}

type Side = Result<Shared, SessionError>;

/// Both sides after a session; and what each put on the wire.
fn share(
    a: Option<&Records>,
    b: Option<&Records>,
    a_goes_on: bool,
) -> (Side, Side, Vec<Vec<u8>>, Vec<Vec<u8>>) {
    let (mut left, mut right) = pipes();
    std::thread::scope(|scope| {
        let first = scope.spawn(move || {
            let end = at_once(private::share(&mut Blocking(&mut left), true, a, &|| {
                a_goes_on
            }));
            (end, std::mem::take(&mut left.said))
        });
        let second = scope.spawn(move || {
            let end = at_once(private::share(&mut Blocking(&mut right), false, b, &|| {
                true
            }));
            (end, std::mem::take(&mut right.said))
        });
        let ((a, a_said), (b, b_said)) = (first.join().unwrap(), second.join().unwrap());
        (a, b, a_said, b_said)
    })
}

fn text(records: &Records, name: &str) -> String {
    String::from_utf8(records[name].to_vec()).unwrap()
}

#[test]
fn own_devices_get_the_records_they_lack_and_nothing_twice() {
    let a = records(&[("ai:main", "fake key one"), ("chat:1", "same")]);
    let b = records(&[("chat:1", "same"), ("chat:2", "from the phone")]);
    let (one, other, a_said, _) = share(Some(&a), Some(&b), true);
    let (one, other) = (one.unwrap(), other.unwrap());
    assert!(one.own && other.own);
    assert_eq!(one.received.len(), 1);
    assert_eq!(text(&one.received, "chat:2"), "from the phone");
    assert_eq!(other.received.len(), 1);
    assert_eq!(text(&other.received, "ai:main"), "fake key one");
    assert!(!a_said.concat().windows(4).any(|part| part == b"same"));
}

#[test]
fn a_device_that_only_one_side_calls_its_own_gets_nothing() {
    let a = records(&[("ai:main", "fake key one")]);
    let b = records(&[("chat:2", "from the phone")]);
    for (a, b) in [(Some(&a), None), (None, Some(&b)), (None, None)] {
        let (one, other, a_said, b_said) = share(a, b, true);
        let (one, other) = (one.unwrap(), other.unwrap());
        assert_eq!((one.own, other.own), (b.is_some(), a.is_some()));
        assert!(one.received.is_empty() && other.received.is_empty());
        // Not even the names, or how many there are.
        assert_eq!(a_said, [vec![6, u8::from(a.is_some())]]);
        assert_eq!(b_said, [vec![6, u8::from(b.is_some())]]);
    }
}

#[test]
fn a_device_removed_meanwhile_gets_nothing_more() {
    let a = records(&[("ai:main", "fake key one")]);
    let (one, other, a_said, _) = share(Some(&a), Some(&Records::new()), false);
    assert!(one.is_err() && other.is_err());
    assert_eq!(a_said.len(), 1, "only that it is its own");
}

#[test]
fn records_past_the_limits_are_refused() {
    assert!(private::fits("chat:1", &vec![0; private::MAX_RECORD]));
    assert!(!private::fits("chat:1", &vec![0; private::MAX_RECORD + 1]));
    let large = "x".repeat(private::MAX_RECORD + 1);
    let a = records(&[("chat:1", &large)]);
    let (_, other, ..) = share(Some(&a), Some(&Records::new()), true);
    assert!(matches!(other, Err(SessionError::Protocol)));
}

/// Many records, several messages each way.
#[test]
fn many_records_arrive_whole() {
    let named: Vec<(String, String)> = (0..40)
        .map(|n| (format!("chat:{n}"), format!("{n} ").repeat(60_000)))
        .collect();
    let all: Vec<(&str, &str)> = named
        .iter()
        .map(|(a, b)| (a.as_str(), b.as_str()))
        .collect();
    let (a, b) = (records(&all[..20]), records(&all[20..]));
    let (one, other, ..) = share(Some(&a), Some(&b), true);
    assert!(one.unwrap().received == b && other.unwrap().received == a);
}

/// `a` asks and `b` answers with "PATH" in capitals; also what `a` sent and
/// whether `b` looked anything up.
fn asking(
    a: &mut Device,
    b: &mut Device,
    to: MemberKey,
    member_now: bool,
) -> (Result<Asked, SessionError>, Vec<u8>, bool) {
    let (mut left, mut right) = pipes();
    let question = Question::Versions {
        path: "Secret plans.md".into(),
    };
    std::thread::scope(|scope| {
        let first = scope.spawn(move || {
            let end = at_once(ask::ask(a, &mut Blocking(&mut left), &to, &question));
            (end, left.said.concat())
        });
        let second = scope.spawn(move || {
            let looked = Cell::new(false);
            // As the service does: the first message says what this is for.
            let hello = right.recv().unwrap();
            assert_eq!(Purpose::of(&hello), Purpose::Ask);
            let mut right = Opened::new(&mut right as &mut dyn Conn, hello);
            let _ = at_once(ask::answer(
                b,
                &mut Blocking(&mut right),
                &|_| member_now,
                async |question: &Question| {
                    looked.set(true);
                    Some(question.path().to_uppercase().into_bytes())
                },
            ));
            looked.get()
        });
        let ((end, said), looked) = (first.join().unwrap(), second.join().unwrap());
        (end, said, looked)
    })
}

fn names_the_note(said: &[u8]) -> bool {
    said.windows(6).any(|part| part == b"Secret")
}

#[test]
fn a_member_is_answered_without_a_session() {
    let (mut desk, mut phone) = group();
    let to = desk.member_key();
    let (end, ..) = asking(&mut phone, &mut desk, to, true);
    assert_eq!(
        end.unwrap(),
        Asked::Answer(Some(b"SECRET PLANS.MD".to_vec()))
    );
}

#[test]
fn a_removed_device_gets_no_answer() {
    let (mut desk, mut phone) = group();
    let to = desk.member_key();
    desk.remove(phone.member_key()).unwrap();
    let (end, said, looked) = asking(&mut phone, &mut desk, to, true);
    assert!(end.is_err() && !looked, "{end:?}");
    assert!(!names_the_note(&said));

    // Removed after the proofs, while the question was on its way.
    let (mut desk, mut phone) = group();
    let to = desk.member_key();
    let (end, _, looked) = asking(&mut phone, &mut desk, to, false);
    assert!(end.is_err() && !looked, "{end:?}");
}

#[test]
fn a_removed_device_does_not_learn_what_a_member_asks() {
    let (mut desk, mut phone) = group();
    let to = phone.member_key();
    desk.remove(to).unwrap();
    let (end, said, looked) = asking(&mut desk, &mut phone, to, true);
    assert!(end.is_err() && !looked, "{end:?}");
    assert!(!names_the_note(&said));
}

#[test]
fn another_member_at_the_address_is_not_asked() {
    let (mut desk, mut phone) = group();
    let nobody = Device::first(&RecoveryKit::generate().root_key("x"), "Else").member_key();
    let (end, said, looked) = asking(&mut phone, &mut desk, nobody, true);
    assert_eq!(end.unwrap(), Asked::Other(desk.member_key()));
    assert!(!looked && !names_the_note(&said));
}

#[test]
fn a_stranger_gets_no_answer() {
    let (mut desk, _) = group();
    let (mut stranger, _) = group();
    let to = desk.member_key();
    let (end, said, looked) = asking(&mut stranger, &mut desk, to, true);
    assert!(end.is_err() && !looked);
    assert!(!names_the_note(&said));
}

/// A session after the first message was read is a session as before, and one
/// on a connection for a question is refused.
#[test]
fn a_session_goes_on_after_its_purpose_was_read() {
    let (mut desk, mut phone) = group();
    desk.replica.write("Note.md", Some(b"text".to_vec()));
    let (mut left, mut right) = pipes();
    let done = RefCell::new(None);
    std::thread::scope(|scope| {
        let first = scope.spawn(|| run(&mut desk, &mut NoSave, &mut left, true));
        let hello = right.recv().unwrap();
        assert_eq!(Purpose::of(&hello), Purpose::Sync);
        let mut opened = Opened::new(&mut right as &mut dyn Conn, hello);
        run(&mut phone, &mut NoSave, &mut opened, false).unwrap();
        *done.borrow_mut() = Some(first.join().unwrap().unwrap());
    });
    assert_eq!(done.into_inner().unwrap().sent, 1);
    assert_eq!(phone.replica.view()["Note.md"], b"text");
}
