//! Links (`pkm_mesh::link`): who gets in, and what they can and cannot reach.

use std::{
    sync::{Arc, atomic::Ordering::SeqCst},
    thread::{self, JoinHandle},
    time::Duration,
};

use pkm_mesh::{
    Argon2Params, Device, MemberKey, RecoveryKit, Replica,
    guest::{Ask, Change, End, File, Guests, LONGEST, NotDone, Pass, Reply, Terms, Why, take},
    link::{
        self, Address, Door, Knocked, LONGEST_LINK, Link, LinkTerms, LinkView, MOST_FILES,
        MOST_GUESTS, MOST_LINKS, MOST_WRONG, No, NotMade, Protection, Scope, Secret, Verifier,
        good_password, knock,
    },
    membership::{DeviceKey, Signer},
    session::{Blocking, Conn, NoSave, Purpose, SessionError, at_once, run},
};

mod member;
use member::*;

const DAY: u64 = 24 * 60 * 60;
const OPEN: LinkTerms = LinkTerms {
    lasts: 7 * DAY,
    read_only: false,
    protection: Protection::None,
};

fn verifier(password: &str, id: &MemberKey) -> Verifier {
    Verifier::with(password, id, Argon2Params::for_test())
}

impl Member {
    /// Makes a link for the notes at `paths`, or for the whole vault.
    fn link(&self, paths: &[&str], terms: LinkTerms) -> Link {
        let paths: Vec<String> = paths.iter().map(|path| path.to_string()).collect();
        let scope = match paths.len() {
            0 => Scope::Vault,
            _ => {
                let inner = self.inner.lock().unwrap();
                Scope::of(&paths, &inner.device, &inner.applied).unwrap()
            }
        };
        let password = |id: &MemberKey| Some(verifier("orchard gate", id));
        let (link, half) = Link::new(
            &self.key,
            &self.vault,
            "Trip",
            scope,
            terms,
            password,
            self.now(),
        );
        let mut guests = self.guests.lock().unwrap();
        assert!(guests.add_link(link.clone(), half, self.now()));
        link
    }

    fn secret(&self, link: &Link) -> Secret {
        let text = link.address(&self.key, [].into_iter()).unwrap().text();
        Address::parse(&text).unwrap().secret
    }

    fn views(&self) -> Vec<LinkView> {
        let guests = self.guests.lock().unwrap();
        let me = self.key.member_key();
        let member = |key: &MemberKey| self.is_member(key);
        self.asking(|asking| guests.links(&me, asking, self.now(), &member, &|_| false))
    }

    fn put(&self, path: &str, text: Option<&str>) {
        let inner = self.inner.lock().unwrap();
        let mut files = inner.folder.files.borrow_mut();
        match text {
            Some(text) => files.insert(path.into(), text.as_bytes().to_vec()),
            None => files.remove(path),
        };
    }

    /// Moves a file outside the app, and the device sees it.
    fn moved(&self, from: &str, to: &str) {
        let text = self.text(from).unwrap();
        self.put(from, None);
        self.put(to, Some(&text));
        self.pass();
    }
}

/// Somebody knocks; `waits` is how often they hear that the user is asked.
fn knocks(
    member: &Arc<Member>,
    key: &DeviceKey,
    secret: &Secret,
    password: Option<&str>,
    waits: usize,
) -> Result<Knocked, SessionError> {
    let (mut conn, theirs) = pipes();
    let _door = answers(member, theirs);
    let password = password.map(|password| verifier(password, &secret.key().member_key()));
    let mut left = waits;
    at_once(knock(
        &mut Blocking(&mut conn),
        key,
        secret,
        &member.key.member_key(),
        "Library",
        password.as_ref(),
        &mut || {
            left = left.saturating_sub(1);
            left > 0
        },
    ))
}

fn answers(
    member: &Arc<Member>,
    mut conn: Pipe,
) -> JoinHandle<Result<Option<MemberKey>, SessionError>> {
    let door = Arc::clone(member);
    thread::spawn(move || at_once(link::answer(&mut Blocking(&mut conn), &*door)))
}

fn comes_in(member: &Arc<Member>, link: &Link) -> (DeviceKey, Pass) {
    let key = DeviceKey::generate();
    match knocks(member, &key, &member.secret(link), None, 1).unwrap() {
        Knocked::In(entry) => {
            assert_eq!(entry.title, "Trip");
            let whole = matches!(link.scope, Scope::Vault);
            assert_eq!(entry.notes, !whole);
            (key, entry.pass)
        }
        Knocked::Password => panic!("a password"),
        Knocked::No(why) => panic!("{why:?}"),
    }
}

fn refused(knocked: Result<Knocked, SessionError>) -> No {
    match knocked.unwrap() {
        Knocked::No(why) => why,
        Knocked::Password => panic!("a password"),
        Knocked::In(..) => panic!("let in"),
    }
}

fn watch(visit: &mut Visit) -> (Vec<File>, Vec<String>) {
    match visit.ask(&Ask::Watch, &[]).0 {
        Reply::Files { files, gone, .. } => (files, gone),
        other => panic!("{other:?}"),
    }
}

fn names(files: &[File]) -> Vec<&str> {
    files.iter().map(|file| file.path.as_str()).collect()
}

const VAULT: &[(&str, &str)] = &[
    ("Trip.md", "to the lake, see [[Packing]] and [[Diary]]"),
    ("Packing.md", "a tent"),
    ("Pictures/lake.png", "png"),
    ("Diary.md", "my own words"),
    ("Work/Salaries.md", "numbers"),
];

// --- the scope ---------------------------------------------------------------

#[test]
fn a_link_to_the_vault_opens_what_a_private_session_does_and_no_more() {
    let mut files = VAULT.to_vec();
    files.push(("Kept here.md", "apart"));
    files.push((".frostflake/sync.json", "{}"));
    let member = Arc::new(Member::new(&files));
    let (key, pass) = comes_in(&member, &member.link(&[], OPEN));
    assert_eq!(pass.members[0].1, "Phone");
    let mut visit = visit(&member, &key, &pass);
    assert_eq!(visit.entered, Ok(()));
    let (seen, _) = watch(&mut visit);
    assert_eq!(seen.len(), VAULT.len() + 1, "{seen:?}");
    assert!(seen.iter().all(|file| !file.first));
    assert_eq!(visit.read("Kept here.md").0, Reply::Missing);
    assert_eq!(visit.write("New.md", None, "new"), done("new"));
    assert_eq!(
        visit.write("Diary.md", Some("my own words"), "x"),
        done("x")
    );
    for kept in [
        ".frostflake/sync.json",
        ".frostflake/agents/a.json",
        ".frostflake/devices/a.json",
        ".frostflake/connections/a.json",
        ".obsidian/app.json",
        "Kept here.md",
    ] {
        assert_eq!(visit.write(kept, None, "mine"), NOT_FOR_GUESTS, "{kept}");
    }
    assert_eq!(member.text(".frostflake/sync.json").unwrap(), "{}");
}

#[test]
fn a_guest_of_one_note_learns_of_no_other() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&["Trip.md", "Pictures/lake.png"], OPEN);
    let (key, pass) = comes_in(&member, &link);
    assert_eq!(pass.members[0].1, "", "nor how the devices are called");
    let mut visit = visit(&member, &key, &pass);
    let (files, _) = watch(&mut visit);
    assert_eq!(names(&files), ["Pictures/lake.png", "Trip.md"]);
    assert_eq!(
        files.iter().map(|file| file.first).collect::<Vec<_>>(),
        [false, true]
    );
    assert_eq!(visit.read("Trip.md").1, VAULT[0].1.as_bytes());
    assert_eq!(visit.read("Pictures/lake.png").1, b"png");

    // A note that is there and one that is not get the same answer, letter by
    // letter, to every question and every change.
    let same = |visit: &mut Visit, there: &str, text: &str| {
        let hash = |text: &str| hash(text.as_bytes());
        let path = there.to_owned();
        let asks = [
            Ask::Read { path: path.clone() },
            Ask::Change(Change::Write {
                path: path.clone(),
                expected: None,
            }),
            Ask::Change(Change::Write {
                path: path.clone(),
                expected: Some(hash(text)),
            }),
            Ask::Change(Change::Write {
                path: path.clone(),
                expected: Some(hash("?")),
            }),
            Ask::Change(Change::Remove {
                path: path.clone(),
                expected: hash(text),
            }),
            Ask::Change(Change::Rename {
                from: path.clone(),
                to: "X.md".into(),
                expected: hash(text),
            }),
            Ask::Change(Change::Rename {
                from: "Trip.md".into(),
                to: path,
                expected: hash(VAULT[0].1),
            }),
        ];
        asks.map(|ask| format!("{:?}", visit.ask(&ask, b"mine")))
    };
    let nowhere = same(&mut visit, "Nowhere.md", "no");
    assert!(
        nowhere[1..]
            .iter()
            .all(|reply| reply.contains("NotForGuests")),
        "{nowhere:?}"
    );
    for (path, text) in [
        ("Diary.md", "my own words"),
        ("diary.md", "my own words"),
        ("./Diary.md", "my own words"),
        ("Pictures/../Diary.md", "my own words"),
        ("Packing.md", "a tent"),
        ("Work/Salaries.md", "numbers"),
    ] {
        assert_eq!(same(&mut visit, path, text), nowhere, "{path}");
    }
    let paths = ["Diary.md", "Trip.md", "Packing.md", "Nowhere.md"];
    let many = Ask::Many {
        paths: paths.map(String::from).into(),
    };
    let (Reply::Many { files, asked: 4 }, bytes) = visit.ask(&many, &[]) else {
        panic!();
    };
    assert_eq!(
        (names(&files), &bytes[..]),
        (vec!["Trip.md"], VAULT[0].1.as_bytes())
    );

    // Nothing of the others comes with a later answer either.
    member.put("Diary.md", Some("new words"));
    member.put("Secret plan.md", Some("new"));
    member.put("Trip.md", Some("to the sea"));
    member.pass();
    let (files, gone) = watch(&mut visit);
    assert_eq!((names(&files), gone), (vec!["Trip.md"], vec![]));
    for (path, text) in &VAULT[1..] {
        if *path != "Diary.md" {
            assert_eq!(member.text(path).as_deref(), Some(*text));
        }
    }
    assert_eq!(member.text("X.md"), None);
}

#[test]
fn a_guest_of_one_note_changes_its_text_and_nothing_else() {
    let member = Arc::new(Member::new(VAULT));
    let (key, pass) = comes_in(&member, &member.link(&["Trip.md"], OPEN));
    let mut visit = visit(&member, &key, &pass);
    watch(&mut visit);
    let expected = hash(VAULT[0].1.as_bytes());
    for change in [
        Change::Remove {
            path: "Trip.md".into(),
            expected: expected.clone(),
        },
        Change::Rename {
            from: "Trip.md".into(),
            to: "Mine.md".into(),
            expected: expected.clone(),
        },
        Change::Rename {
            from: "Trip.md".into(),
            to: "trip.md".into(),
            expected,
        },
        Change::Write {
            path: "New.md".into(),
            expected: None,
        },
    ] {
        assert_eq!(visit.ask(&Ask::Change(change), b"x").0, NOT_FOR_GUESTS);
    }
    // A link that the guest writes shares nothing more.
    let text = "see [[Diary]], ![[Work/Salaries]] and ![[Pictures/lake.png]]";
    assert_eq!(visit.write("Trip.md", Some(VAULT[0].1), text), done(text));
    assert_eq!(
        visit.write("Trip.md", Some(VAULT[0].1), text),
        done(text),
        "sent again"
    );
    assert_eq!(names(&watch(&mut visit).0), ["Trip.md"]);
    for path in ["Diary.md", "Work/Salaries.md", "Pictures/lake.png"] {
        assert_eq!(visit.read(path), (Reply::Missing, vec![]), "{path}");
    }
    // Never over what it did not see.
    member.put("Trip.md", Some("by the owner"));
    let conflict = Reply::Conflict {
        current: Some(hash(b"by the owner")),
    };
    assert_eq!(visit.write("Trip.md", Some(text), "mine"), conflict);
    assert_eq!(member.text("Trip.md").unwrap(), "by the owner");
}

#[test]
fn a_shared_note_is_followed_to_its_new_name_and_lost_with_its_deletion() {
    let member = Arc::new(Member::new(VAULT));
    let (key, pass) = comes_in(&member, &member.link(&["Trip.md", "Packing.md"], OPEN));
    let mut visit = visit(&member, &key, &pass);
    watch(&mut visit);

    member.moved("Trip.md", "Travels/Lake.md");
    let (files, gone) = watch(&mut visit);
    assert_eq!(
        (names(&files), gone),
        (vec!["Travels/Lake.md"], vec!["Trip.md".into()])
    );
    assert!(files[0].first, "it is still the note of the link");
    member.moved("Travels/Lake.md", "Lake.md");
    watch(&mut visit);
    assert_eq!(
        visit.write("Lake.md", Some(VAULT[0].1), "changed"),
        done("changed")
    );
    watch(&mut visit);

    // Another note at a name that it had is not shared.
    member.put("Trip.md", Some("about a surprise"));
    member.pass();
    assert_eq!(visit.read("Trip.md").0, Reply::Missing);

    // Deleted: gone. What comes back there, or what is new there, is not it.
    member.put("Packing.md", None);
    member.pass();
    let (files, gone) = watch(&mut visit);
    assert_eq!((names(&files), gone), (vec![], vec!["Packing.md".into()]));
    member.put("Packing.md", Some("a present for the guest"));
    member.pass();
    assert_eq!(visit.read("Packing.md").0, Reply::Missing);
    assert_eq!(
        visit.write("Packing.md", Some("a present for the guest"), "x"),
        NOT_FOR_GUESTS
    );
    member.put("Packing.md", Some("a tent"));
    member.pass();
    assert_eq!(visit.read("Packing.md").0, Reply::Missing);
    assert_eq!(visit.read("Lake.md").1, b"changed");
}

#[test]
fn a_shared_note_in_the_trash_is_gone_and_stays_so_when_it_comes_back() {
    let member = Arc::new(Member::new(VAULT));
    let (key, pass) = comes_in(&member, &member.link(&["Trip.md", "Packing.md"], OPEN));
    let mut visit = visit(&member, &key, &pass);
    watch(&mut visit);
    let text = VAULT[0].1;

    // The Trash syncs: deleting moves the note there.
    member.moved("Trip.md", ".trash/Trip.md");
    let (files, gone) = watch(&mut visit);
    assert_eq!((names(&files), gone), (vec![], vec!["Trip.md".into()]));
    assert_eq!(visit.read(".trash/Trip.md"), (Reply::Missing, vec![]));
    assert_eq!(
        visit.write(".trash/Trip.md", Some(text), "x"),
        NOT_FOR_GUESTS
    );
    assert_eq!(member.text(".trash/Trip.md").unwrap(), text);

    // Out of it again, at its old place or at another, as it was or edited.
    member.moved(".trash/Trip.md", "Trip.md");
    assert_eq!(visit.read("Trip.md"), (Reply::Missing, vec![]));
    assert_eq!(visit.write("Trip.md", Some(text), "x"), NOT_FOR_GUESTS);
    member.put("Trip.md", Some("edited since"));
    member.pass();
    assert_eq!(visit.read("Trip.md"), (Reply::Missing, vec![]));
    member.moved("Packing.md", ".Trash/Packing.md");
    member.moved(".Trash/Packing.md", "Lists/Packing.md");
    assert_eq!(visit.read("Lists/Packing.md"), (Reply::Missing, vec![]));
}

#[test]
fn an_edit_that_had_not_heard_of_the_deletion_brings_no_note_back_to_the_guest() {
    for synced_trash in [true, false] {
        let member = Arc::new(Member::new(VAULT));
        let (key, pass) = comes_in(&member, &member.link(&["Trip.md"], OPEN));
        let mut visit = visit(&member, &key, &pass);
        watch(&mut visit);
        let text = VAULT[0].1;
        let mut laptop = Replica::new("laptop");
        let all = |replica: &Replica, other: &Replica| replica.missing_for(&other.frontier());
        let sync = |laptop: &mut Replica| {
            let mut inner = member.inner.lock().unwrap();
            let replica = &mut inner.device.replica;
            laptop.receive(&all(replica, laptop)).unwrap();
            replica.receive(&all(laptop, replica)).unwrap();
        };
        sync(&mut laptop);
        laptop.write("Trip.md", Some(format!("{text}\nfrom the laptop").into()));

        // Deleted and restored here, before the laptop is heard.
        if synced_trash {
            member.moved("Trip.md", ".trash/Trip.md");
            member.moved(".trash/Trip.md", "Trip.md");
        } else {
            member.put("Trip.md", None);
            member.pass();
            member.put("Trip.md", Some(text));
            member.pass();
        }
        member.put("Trip.md", Some(&format!("restored\n{text}")));
        member.pass();
        assert_eq!(visit.read("Trip.md"), (Reply::Missing, vec![]));

        sync(&mut laptop);
        for _ in 0..3 {
            member.pass();
            assert_eq!(visit.read("Trip.md"), (Reply::Missing, vec![]));
            let now = member.text("Trip.md").unwrap();
            assert_eq!(visit.write("Trip.md", Some(&now), "x"), NOT_FOR_GUESTS);
            member.put("Trip.md", Some(&format!("{now}\nand on")));
        }
        assert!(
            member.text("Trip.md").unwrap().contains("from the laptop"),
            "the two were merged"
        );
    }
}

#[test]
fn nothing_of_a_file_that_took_the_name_is_told_before_the_device_has_looked() {
    let member = Arc::new(Member::new(VAULT));
    let (key, pass) = comes_in(&member, &member.link(&["Trip.md"], OPEN));
    let mut visit = visit(&member, &key, &pass);
    watch(&mut visit);
    // Renamed outside the app, and a secret note put at the old name: the
    // device saw the one, and not yet the other.
    member.moved("Trip.md", "Lake.md");
    watch(&mut visit);
    member.moved("Lake.md", "Trip.md");
    watch(&mut visit);
    let text = member.text("Trip.md").unwrap();
    member.put("Trip.md", None);
    member.put("Lake.md", Some(&text));
    member.pass();
    member.put("Trip.md", Some("a secret"));
    assert_eq!(visit.read("Trip.md"), (Reply::Missing, vec![]));
    let write = visit.write("Trip.md", Some("a secret"), "mine");
    assert_eq!(write, NOT_FOR_GUESTS);
    assert_eq!(member.text("Trip.md").unwrap(), "a secret");

    // The note itself was edited a moment ago: the guest gets the new text,
    // with its own revision.
    member.put("Lake.md", Some("edited outside"));
    let (reply, bytes) = visit.read("Lake.md");
    assert_eq!(
        (reply, &bytes[..]),
        (
            Reply::File {
                revision: hash(b"edited outside")
            },
            &b"edited outside"[..]
        )
    );
}

#[test]
fn what_a_link_may_share_is_checked_when_it_is_made() {
    let member = Member::new(&[
        ("A.md", "a"),
        ("Kept here.md", "b"),
        (".obsidian/plugins/x/data.json", "t"),
    ]);
    let inner = member.inner.lock().unwrap();
    let of = |paths: &[&str]| {
        let paths: Vec<String> = paths.iter().map(|path| path.to_string()).collect();
        Scope::of(&paths, &inner.device, &inner.applied)
    };
    assert!(of(&["A.md"]).is_ok());
    for paths in [
        &["No.md"][..],
        &["A.md", "No.md"],
        &["Kept here.md"],
        &["A.md", ".obsidian/plugins/x/data.json"],
        &[],
    ] {
        assert_eq!(of(paths), Err(NotMade::Missing), "{paths:?}");
    }
    let many: Vec<String> = (0..=MOST_FILES).map(|at| format!("{at}.md")).collect();
    assert_eq!(
        Scope::of(&many, &inner.device, &inner.applied),
        Err(NotMade::TooManyFiles)
    );
}

// --- read only, expiry and end -------------------------------------------------

#[test]
fn read_only_holds_whatever_is_asked() {
    for paths in [&[][..], &["Trip.md"]] {
        let member = Arc::new(Member::new(VAULT));
        let link = member.link(
            paths,
            LinkTerms {
                read_only: true,
                ..OPEN
            },
        );
        let (key, pass) = comes_in(&member, &link);
        assert!(pass.grant.read_only);
        let mut visit = visit(&member, &key, &pass);
        assert!(matches!(
            visit.ask(&Ask::Watch, &[]).0,
            Reply::Files {
                read_only: true,
                ..
            }
        ));
        let only = Reply::Refused {
            why: NotDone::ReadOnly,
        };
        let expected = hash(VAULT[0].1.as_bytes());
        let path = || "Trip.md".to_owned();
        for change in [
            Change::Write {
                path: path(),
                expected: Some(expected.clone()),
            },
            Change::Write {
                path: "New.md".into(),
                expected: None,
            },
            Change::Rename {
                from: path(),
                to: "B.md".into(),
                expected: expected.clone(),
            },
            Change::Remove {
                path: path(),
                expected,
            },
        ] {
            assert_eq!(visit.ask(&Ask::Change(change), b"x").0, only);
        }
        assert_eq!(member.text("Trip.md").unwrap(), VAULT[0].1);
        assert_eq!(member.text("New.md"), None);
        // A grant that says otherwise is not the one that was signed.
        let mut forged = pass.clone();
        forged.grant.read_only = false;
        forged.grant.guest = DeviceKey::generate().member_key();
        assert!(!member.guests(|guests| guests.learn(&member.vault, &forged.grant, NOW)));
    }
}

#[test]
fn a_link_ends_at_its_time_for_those_who_are_in_and_for_new_ones() {
    let member = Arc::new(Member::new(VAULT));
    let hour = LinkTerms {
        lasts: 3600,
        ..OPEN
    };
    let link = member.link(&["Trip.md"], hour);
    let (key, pass) = comes_in(&member, &link);
    assert_eq!(pass.grant.expires, NOW + 3600, "no later than the link");
    let mut visit = visit(&member, &key, &pass);
    watch(&mut visit);
    member.clock.store(NOW + 3599, SeqCst);
    assert_eq!(visit.read("Trip.md").1, VAULT[0].1.as_bytes());
    member.clock.store(NOW + 3600, SeqCst);
    assert_eq!(visit.read("Trip.md").0, Reply::Over { why: Why::Expired });
    assert_eq!(visit_again(&member, &key, &pass), Err(Why::Expired));
    let new = knocks(
        &member,
        &DeviceKey::generate(),
        &member.secret(&link),
        None,
        1,
    );
    assert_eq!(refused(new), No::Expired);
    assert_eq!(member.views(), []);

    // A longer link gives a day at a time, and lasts no longer than it may.
    let long = member.link(
        &[],
        LinkTerms {
            lasts: u64::MAX,
            ..OPEN
        },
    );
    assert_eq!(long.expires, member.now() + LONGEST_LINK);
    let (key, pass) = comes_in(&member, &long);
    assert_eq!(pass.grant.expires, member.now() + LONGEST);
    member.clock.fetch_add(LONGEST, SeqCst);
    assert_eq!(visit_again(&member, &key, &pass), Err(Why::Expired));
    comes_in(&member, &long);
}

fn visit_again(member: &Arc<Member>, key: &DeviceKey, pass: &Pass) -> Result<(), Why> {
    visit(member, key, pass).entered
}

#[test]
fn ending_a_link_ends_everybody_who_came_through_it() {
    let member = Arc::new(Member::new(VAULT));
    let (link, other) = (member.link(&["Trip.md"], OPEN), member.link(&[], OPEN));
    let (key, pass) = comes_in(&member, &link);
    let (theirs, still) = comes_in(&member, &other);
    let mut visit = visit(&member, &key, &pass);
    watch(&mut visit);
    let views = member.views();
    let view = views.iter().find(|view| view.files.is_some()).unwrap();
    assert_eq!(
        (view.files, view.guests.len(), view.mine),
        (Some(1), 1, true)
    );
    assert_eq!(view.guests[0].name, "Library");
    let found = member.guests(|guests| guests.named(&view.fingerprint));
    assert_eq!(found, Some(link.id));
    // No guest can end the link, nor whoever has it.
    let key_of_link = member.secret(&link).key();
    let end = End::new(&key_of_link, &member.vault, &link.id);
    let one = |key: &MemberKey| member.is_member(key);
    assert!(!member.guests(|guests| guests.end(&member.vault, &link.id, &end, &one)));

    member.end_now(&link.id);
    assert_eq!(visit.read("Trip.md").0, Reply::Over { why: Why::Ended });
    assert_eq!(visit_again(&member, &key, &pass), Err(Why::Ended));
    let new = knocks(&member, &key, &member.secret(&link), None, 1);
    assert_eq!(refused(new), No::Ended);
    assert_eq!(member.views().len(), 1);
    assert_eq!(
        visit_again(&member, &theirs, &still),
        Ok(()),
        "the other link goes on"
    );
    // It is saved so, and nothing that comes later brings it back.
    let saved = member.guests(|guests| guests.to_bytes());
    let again = Guests::from_bytes(Some(&saved), NOW);
    assert_eq!(again.link(&link.id, NOW, &|_| true).err(), Some(Why::Ended));
    let broken = Guests::from_bytes(Some(&saved[..saved.len() - 1]), NOW);
    assert_eq!(
        broken.link(&other.id, NOW, &|_| true).err(),
        Some(Why::Unknown)
    );
}

// --- the protection ---------------------------------------------------------------

const LOCKED: LinkTerms = LinkTerms {
    protection: Protection::Password,
    ..OPEN
};
const ASKS: LinkTerms = LinkTerms {
    protection: Protection::Confirm,
    ..OPEN
};

#[test]
fn a_password_is_asked_and_each_wrong_one_counts() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&["Trip.md"], LOCKED);
    let secret = member.secret(&link);
    let key = DeviceKey::generate();
    let tries = |password| knocks(&member, &key, &secret, password, 1);
    assert!(matches!(tries(None).unwrap(), Knocked::Password));
    assert!(matches!(
        tries(Some(" orchard gate ")).unwrap(),
        Knocked::In(..)
    ));
    let key = DeviceKey::generate();
    let tries = |password| knocks(&member, &key, &secret, password, 1);
    for _ in 0..MOST_WRONG {
        assert!(!member.views()[0].locked);
        assert_eq!(refused(tries(Some("orchard gates"))), No::Wrong);
    }
    assert!(member.views()[0].locked);
    // Now the right one is no use either, and nobody is asked for one.
    assert_eq!(refused(tries(Some("orchard gate"))), No::Locked);
    assert_eq!(refused(tries(None)), No::Locked);
    // It stays so after a restart.
    let saved = member.guests(|guests| guests.to_bytes());
    *member.guests.lock().unwrap() = Guests::from_bytes(Some(&saved), NOW);
    assert_eq!(refused(tries(Some("orchard gate"))), No::Locked);
    assert!(!good_password(" 1234567 ") && good_password("12345678"));
}

/// The messages of a knock up to where a password is asked, by hand.
fn up_to_the_password(member: &Arc<Member>, secret: &Secret) -> (Pipe, [u8; 32]) {
    let (mut conn, theirs) = pipes();
    answers(member, theirs);
    let (link, guest) = (secret.key(), DeviceKey::generate());
    let host = member.key.member_key();
    let mut hello = vec![11];
    hello.extend(link.member_key().0);
    hello.extend(guest.member_key().0);
    hello.extend([5; 32]);
    conn.send(&hello).unwrap();
    let answer = conn.recv().unwrap();
    let mut proof = b"pkm-mesh link knock 1\0".to_vec();
    proof.extend(conn.binding());
    proof.extend(&answer[1..33]);
    for key in [link.member_key(), guest.member_key(), host] {
        proof.extend(key.0);
    }
    let mut shown = vec![3];
    shown.extend(guest.sign(&proof));
    shown.extend(link.sign(&proof));
    shown.extend([0, 0, 0, 0, 0, 0, 0, 3]);
    shown.extend(b"Bot");
    conn.send(&shown).unwrap();
    let binding = conn.binding();
    assert!(String::from_utf8_lossy(&conn.recv().unwrap()).contains("password"));
    (conn, binding)
}

#[test]
fn a_guess_that_is_not_finished_counts_too_and_many_at_once_get_no_more() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&[], LOCKED);
    let secret = member.secret(&link);
    let mut open = Vec::new();
    let mut answered = 0;
    let (_, first) = pkm_pairing::PakeJoiner::start("guess", [7; 32]);
    // All are asked for a password before any gives one.
    for _ in 0..MOST_WRONG + 10 {
        open.push(up_to_the_password(&member, &secret).0);
    }
    for conn in &mut open {
        conn.send(&first).unwrap();
    }
    for conn in &mut open {
        let heard = conn.recv().unwrap();
        answered += usize::from(!String::from_utf8_lossy(&heard).contains("locked"));
    }
    assert_eq!(answered, usize::from(MOST_WRONG));
    assert!(member.views()[0].locked);

    // A device that cannot save the count answers no guess.
    let link = member.link(&[], LOCKED);
    let secret = member.secret(&link);
    member.inner.lock().unwrap().full = true;
    let new = knocks(
        &member,
        &DeviceKey::generate(),
        &secret,
        Some("orchard gate"),
        1,
    );
    assert_eq!(refused(new), No::Busy);
}

#[test]
fn what_is_said_and_kept_gives_nothing_to_guess_the_password_by() {
    // The device says its half before it knows whether the guess is right,
    // and its proof never: the same answer to both but for the last word.
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&[], LOCKED);
    let secret = member.secret(&link);
    let (mut conn, binding) = up_to_the_password(&member, &secret);
    let (pake, first) = pkm_pairing::PakeJoiner::start("guess", binding);
    conn.send(&first).unwrap();
    let theirs = conn.recv().unwrap();
    assert_eq!(theirs.len(), first.len(), "one group element and no tag");
    let pake = pake.step(&theirs).unwrap();
    conn.send(&pake.seal(pkm_pairing::JOINER, &[])).unwrap();
    let last = String::from_utf8_lossy(&conn.recv().unwrap()).into_owned();
    assert!(last.contains("wrong"), "{last}");
    // The password is not in what the device keeps, nor is the secret.
    let saved = member.guests(|guests| guests.to_bytes());
    let holds = |what: &[u8]| saved.windows(what.len()).any(|window| window == what);
    assert!(!holds(b"orchard gate"));
    assert!(!holds(&secret.key().secret()));
    assert!(holds(&link.id.0), "the check finds what is there");
}

#[test]
fn the_user_lets_each_guest_in_or_not() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&["Trip.md"], ASKS);
    let knocking = |key: DeviceKey| {
        let (member, link) = (Arc::clone(&member), link.clone());
        thread::spawn(move || {
            let secret = member.secret(&link);
            let knocked = knocks(&member, &key, &secret, None, usize::MAX);
            (key, knocked)
        })
    };
    let asked = |count: usize| {
        for _ in 0..400 {
            let asking = member.views()[0].asking.clone();
            if asking.len() == count {
                return asking;
            }
            thread::sleep(Duration::from_millis(10));
        }
        panic!("{:?}", member.views()[0].asking);
    };
    let first = knocking(DeviceKey::generate());
    let one = asked(1).remove(0);
    assert_eq!(one.name, "Library");
    assert!(
        member.views()[0].guests.is_empty(),
        "not in before the answer"
    );
    assert!(!member.asking(|asking| asking.answer("0123456789abcdef", true)));
    assert!(member.asking(|asking| asking.answer(&one.fingerprint, true)));
    assert!(
        !member.asking(|asking| asking.answer(&one.fingerprint, false)),
        "the first answer counts"
    );
    let (key, knocked) = first.join().unwrap();
    let Knocked::In(entry) = knocked.unwrap() else {
        panic!();
    };
    assert_eq!(
        key.member_key().hex()[..16],
        one.fingerprint,
        "the number on both screens"
    );
    assert_eq!(visit_again(&member, &key, &entry.pass), Ok(()));
    asked(0);

    // Turned away.
    let second = knocking(DeviceKey::generate());
    let one = asked(1).remove(0);
    member.asking(|asking| asking.answer(&one.fingerprint, false));
    assert_eq!(refused(second.join().unwrap().1), No::Declined);

    // No more than three wait, and the end of the link ends their wait.
    let waiting = [(); 3].map(|()| knocking(DeviceKey::generate()));
    asked(3);
    assert_eq!(
        refused(knocking(DeviceKey::generate()).join().unwrap().1),
        No::Busy
    );
    member.end_now(&link.id);
    for one in waiting {
        assert_eq!(refused(one.join().unwrap().1), No::Ended);
    }
    assert!(member.asking(|asking| asking.is_empty()));
}

#[test]
fn somebody_who_leaves_is_asked_for_no_more() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&[], ASKS);
    let gone = knocks(
        &member,
        &DeviceKey::generate(),
        &member.secret(&link),
        None,
        1,
    );
    assert_eq!(refused(gone), No::Declined, "the guest itself gave up");
    for _ in 0..400 {
        if member.asking(|asking| asking.is_empty()) {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("still asked for");
}

// --- who has no link ------------------------------------------------------------------

#[test]
fn only_the_link_lets_in_and_only_at_a_device_that_knows_it() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&["Trip.md"], OPEN);
    // Of another device's making, or made up: this one knows no such link.
    let other = Member::new(&[]);
    let strange = other.link(&[], OPEN);
    let new = knocks(
        &member,
        &DeviceKey::generate(),
        &other.secret(&strange),
        None,
        1,
    );
    assert_eq!(refused(new), No::Unknown);
    // The id is known to other devices and to guests. It is not the secret.
    let (mut conn, theirs) = pipes();
    let door = answers(&member, theirs);
    let guest = DeviceKey::generate();
    let mut hello = vec![11];
    hello.extend(link.id.0);
    hello.extend(guest.member_key().0);
    hello.extend([5; 32]);
    conn.send(&hello).unwrap();
    conn.recv().unwrap();
    let mut shown = vec![3];
    shown.extend([1; 128]);
    shown.extend([0, 0, 0, 0, 0, 0, 0, 1, b'X']);
    conn.send(&shown).unwrap();
    assert!(matches!(door.join().unwrap(), Err(SessionError::BadProof)));
    assert!(member.views()[0].guests.is_empty());

    // A guest of the one note who says it came for all: the grant is signed.
    let (key, pass) = comes_in(&member, &link);
    let mut wider = pass.clone();
    wider.grant.link = None;
    wider.grant.guest = key.member_key();
    *member.guests.lock().unwrap() = Guests::default();
    assert_eq!(visit_again(&member, &key, &wider), Err(Why::Unknown));
    // The true one is no use where the link is not known.
    assert_eq!(visit_again(&member, &key, &pass), Err(Why::Unknown));
    assert!(member.guests(|guests| guests.is_empty()));
}

#[test]
fn a_link_of_a_device_that_was_removed_lets_nobody_in() {
    let member = Arc::new(Member::new(VAULT));
    let second = DeviceKey::generate();
    let (link, _) = Link::new(
        &second,
        &member.vault,
        "Trip",
        Scope::Vault,
        OPEN,
        |_| None,
        NOW,
    );
    member
        .inner
        .lock()
        .unwrap()
        .device
        .approve(second.member_key(), "Laptop")
        .unwrap();
    member.guests(|guests| guests.add_link(link.clone(), None, NOW));
    // Only the device that made it can show the address again.
    assert!(link.address(&member.key, [].into_iter()).is_none());
    assert!(!member.views()[0].mine);
    let address = link
        .address(&second, [member.key.member_key()].into_iter())
        .unwrap();
    assert_eq!(
        address.hosts,
        [second.member_key(), member.key.member_key()]
    );
    let new = || knocks(&member, &DeviceKey::generate(), &address.secret, None, 1);
    let Knocked::In(..) = new().unwrap() else {
        panic!()
    };
    member
        .inner
        .lock()
        .unwrap()
        .device
        .remove(second.member_key())
        .unwrap();
    assert_eq!(refused(new()), No::Unknown);
    assert_eq!(member.views(), []);
}

#[test]
fn a_guest_of_a_link_is_no_member() {
    let member = Arc::new(Member::new(VAULT));
    let (key, _) = comes_in(&member, &member.link(&["Trip.md"], OPEN));
    // It asks for a session, where the whole history is.
    let (mut conn, mut theirs) = pipes();
    let history = thread::spawn(move || {
        let mut inner = member.inner.lock().unwrap();
        run(&mut inner.device, &mut NoSave, &mut theirs, false).is_ok()
    });
    let mut device = Device::first(&RecoveryKit::generate().root_key(""), "Guest");
    device.key = Arc::new(key);
    assert!(run(&mut device, &mut NoSave, &mut conn, true).is_err());
    drop(conn);
    assert!(!history.join().unwrap());
    assert_eq!(device.replica.view().len(), 0);
    assert_eq!(Purpose::of(&[11]), Purpose::Link);
}

// --- what devices keep and tell each other ---------------------------------------------

#[test]
fn members_tell_each_other_of_links_and_of_their_ends() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&["Trip.md"], LOCKED);
    let secret = member.secret(&link);
    let wrong = || {
        knocks(
            &member,
            &DeviceKey::generate(),
            &secret,
            Some("wrong one"),
            1,
        )
    };
    assert_eq!(refused(wrong()), No::Wrong);
    let mine = member.guests(|guests| guests.to_bytes());
    let mut other = Guests::default();
    let hears = |other: &mut Guests, bytes: &[u8]| {
        let inner = member.inner.lock().unwrap();
        take(other, &inner.device, bytes, NOW).unwrap()
    };
    assert!(hears(&mut other, &mine));
    assert!(!hears(&mut other, &mine), "nothing is news twice");
    assert_eq!(other.link(&link.id, NOW, &|_| true), Ok(&link));
    // A record that was changed on the way does not count: longer, wider, or
    // with another password.
    for at in 9..mine.len() {
        let mut changed = mine.clone();
        changed[at] ^= 1;
        let mut third = Guests::default();
        let inner = member.inner.lock().unwrap();
        let _ = take(&mut third, &inner.device, &changed, NOW);
        // The last byte but the end's and the guests' is the own count.
        let counts = at == mine.len() - 10;
        let taken = third.link(&link.id, NOW, &|_| true).is_ok();
        assert!(!taken || counts, "{at} of {}", mine.len());
    }
    member.end_now(&link.id);
    let mine = member.guests(|guests| guests.to_bytes());
    assert!(hears(&mut other, &mine));
    assert_eq!(other.link(&link.id, NOW, &|_| true), Err(Why::Ended));
}

#[test]
fn a_crowd_fills_no_list() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&["Trip.md"], OPEN);
    let secret = member.secret(&link);
    let (first, pass) = comes_in(&member, &link);
    member.clock.fetch_add(1, SeqCst);
    for _ in 1..MOST_GUESTS {
        comes_in(&member, &link);
    }
    let new = || knocks(&member, &DeviceKey::generate(), &secret, None, 1);
    assert_eq!(
        refused(new()),
        No::Busy,
        "so many in a minute are no people"
    );
    member.clock.fetch_add(61, SeqCst);
    assert!(matches!(new().unwrap(), Knocked::In(..)));
    assert_eq!(member.views()[0].guests.len(), MOST_GUESTS);
    // The one that gave way for it is still let in with its grant.
    let known = |guests: &mut Guests| guests.named(&first.member_key().hex()[..16]);
    assert_eq!(member.guests(known), None);
    member.clock.fetch_add(61, SeqCst);
    // Private sessions have room of their own.
    let guest = DeviceKey::generate();
    let own = member.let_in(&guest, Terms::default());
    assert_eq!(visit_again(&member, &guest, &own), Ok(()));
    assert_eq!(visit_again(&member, &first, &pass), Ok(()));
    assert_eq!(member.views()[0].guests.len(), MOST_GUESTS);

    for _ in 1..MOST_LINKS {
        member.link(&[], OPEN);
    }
    let (more, _) = Link::new(
        &member.key,
        &member.vault,
        "X",
        Scope::Vault,
        OPEN,
        |_| None,
        NOW,
    );
    assert!(!member.guests(|guests| guests.add_link(more, None, NOW)));
}

#[test]
fn a_guest_whose_grant_is_not_saved_is_not_let_in() {
    let member = Arc::new(Member::new(VAULT));
    let link = member.link(&[], OPEN);
    member.inner.lock().unwrap().full = true;
    let new = knocks(
        &member,
        &DeviceKey::generate(),
        &member.secret(&link),
        None,
        1,
    );
    assert_eq!(refused(new), No::Busy);
    assert!(member.views()[0].guests.is_empty());
}

#[test]
fn an_address_is_read_as_it_was_written_or_not_at_all() {
    let member = Member::new(&[]);
    let link = member.link(&[], OPEN);
    let more = [(); 6].map(|()| DeviceKey::generate().member_key());
    let text = link.address(&member.key, more.into_iter()).unwrap().text();
    let read = Address::parse(&text).unwrap();
    assert_eq!(read.hosts.len(), 4);
    assert_eq!(read.hosts[0], member.key.member_key());
    assert_eq!(read.secret.key().member_key(), link.id);
    assert!(
        text.bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte))
    );
    assert_eq!(
        text,
        link.address(&member.key, more.into_iter()).unwrap().text()
    );
    for broken in [
        "",
        "AA",
        &text[1..],
        &text[..text.len() - 1],
        &text.to_lowercase(),
        "é",
    ] {
        assert!(Address::parse(broken).is_none(), "{broken}");
    }
}
