//! What two of a user's own devices tell each other after a session, and one
//! device's question about another's versions: who gets an answer, who does
//! not, and that neither reaches the log.

use std::{
    cell::{Cell, RefCell},
    sync::mpsc::{Receiver, Sender, channel},
};

use pkm_mesh::{
    Device, MemberKey, RecoveryKit,
    ask::{self, Asked, AskedVersion, Question},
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
    // One of them, or its owner's other app, is no reason to end the rest.
    let large = "x".repeat(private::MAX_RECORD + 1);
    let a = records(&[("chat:1", &large), ("chat:2", "a chat"), ("own", "mine")]);
    let (one, other, ..) = share(Some(&a), Some(&Records::new()), true);
    assert!(one.is_ok());
    let other = other.unwrap();
    assert_eq!(
        other.received,
        records(&[("chat:2", "a chat"), ("own", "mine")])
    );
}

fn put(out: &mut Vec<u8>, bytes: &[u8]) {
    out.extend((bytes.len() as u64).to_be_bytes());
    out.extend(bytes);
}

/// An app that sends one all the same.
#[test]
fn a_record_that_is_refused_does_not_stop_the_others() {
    let (mut left, mut right) = pipes();
    let mine = records(&[("chat:3", "mine")]);
    std::thread::scope(|scope| {
        let taking = scope.spawn(move || {
            at_once(private::share(
                &mut Blocking(&mut right),
                false,
                Some(&mine),
                &|| true,
            ))
        });
        left.send(&[6, 1]).unwrap();
        left.recv().unwrap();
        left.send(&[&[6][..], &[0; 8]].concat()).unwrap();
        left.recv().unwrap();
        let mut message = vec![6];
        put(&mut message, b"chat:1");
        put(&mut message, &vec![0; private::MAX_RECORD + 1]);
        put(&mut message, b"chat:2");
        put(&mut message, b"a chat");
        left.send(&message).unwrap();
        left.send(&[6]).unwrap();
        let shared = taking.join().unwrap().unwrap();
        assert_eq!(shared.received, records(&[("chat:2", "a chat")]));
        assert!(names(&left.recv().unwrap(), "chat:3"));
    });
}

fn names(said: &[u8], name: &str) -> bool {
    said.windows(name.len()).any(|part| part == name.as_bytes())
}

/// More than one exchange takes goes in several.
#[test]
fn more_than_the_limit_in_all_arrives_after_a_few_exchanges() {
    let mut a = records(&[("ai:main", "fake key one"), ("own", "mine")]);
    for n in 0..36_u8 {
        a.insert(
            format!("chat:{n}"),
            Zeroizing::new(vec![n; private::MAX_RECORD]),
        );
    }
    let mut b = Records::new();
    for exchange in 0..2 {
        let (one, other, ..) = share(Some(&a), Some(&b), true);
        assert!(one.is_ok(), "{exchange}");
        b.extend(other.unwrap().received);
        assert!(b.contains_key("ai:main") && b.contains_key("own"));
    }
    assert!(a == b, "{} of {}", b.len(), a.len());
}

/// The user says "not mine" while records come and go.
#[test]
fn what_is_under_way_ends_when_the_device_is_no_longer_own() {
    let mut a = Records::new();
    for n in 0..12_u8 {
        a.insert(format!("chat:{n}"), Zeroizing::new(vec![n; 1024 * 1024]));
    }
    // The side that sends, and the side that gets, takes it back.
    for sender in [true, false] {
        let (mut left, mut right) = pipes();
        let (sent, taken, said) = std::thread::scope(|scope| {
            // Each end hangs up when it is done, as a connection does.
            let taking = scope.spawn(move || {
                let asked = Cell::new(0);
                let goes_on = || {
                    asked.set(asked.get() + 1);
                    sender || asked.get() < 5
                };
                let none = Records::new();
                at_once(private::share(
                    &mut Blocking(&mut right),
                    false,
                    Some(&none),
                    &goes_on,
                ))
            });
            let a = &a;
            let sending = scope.spawn(move || {
                let asked = Cell::new(0);
                let goes_on = || {
                    asked.set(asked.get() + 1);
                    !sender || asked.get() < 5
                };
                let end = at_once(private::share(
                    &mut Blocking(&mut left),
                    true,
                    Some(a),
                    &goes_on,
                ));
                (end, left.said.concat().len())
            });
            let (end, said) = sending.join().unwrap();
            (end, taking.join().unwrap(), said)
        });
        assert!(taken.is_err(), "nothing of it is kept: {sender}");
        if sender {
            assert!(sent.is_err());
            assert!(said <= 5 * 1024 * 1024, "{said} bytes went out");
        }
    }
}

/// The other end wrote the list: it says only what a list may show.
#[test]
fn a_list_of_versions_keeps_only_rows_that_read() {
    let row = |revision: &str, kind: &str| {
        format!(
            r#"{{"revision":"{revision}","time":"2026-12-27T10:00:00Z","size":3,"kind":"{kind}"}}"#
        )
    };
    let good = "ab".repeat(32);
    let list = [
        row(&good, "edit"),
        row("../../etc", "edit"),
        row(&"zz".repeat(32), "edit"),
        row(&good, &"k".repeat(5000)),
        r#"{"revision":7}"#.to_owned(),
    ];
    let answer = format!("[{}]", list.join(","));
    let rows = AskedVersion::listed(Some(answer.as_bytes()));
    assert_eq!(rows.len(), 1);
    assert_eq!((&*rows[0].revision, &*rows[0].kind), (&*good, "edit"));
    for none in [None, Some(&b"no list"[..]), Some(b"{}")] {
        assert!(AskedVersion::listed(none).is_empty());
    }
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
