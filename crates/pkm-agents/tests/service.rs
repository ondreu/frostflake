//! The agent service against small shell scripts: no real agent runs.
#![cfg(unix)]

use std::{
    fs,
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use pkm_agents::{Agent, AgentService, Hooks, Refusal, Registry};
use pkm_core::ai_files::{self, DeviceFile, Event, From, State, Vouch};
use pkm_vault_fs::Vault;
use ring::{
    rand::SystemRandom,
    signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair},
};

/// One device of somebody, with the key it signs with.
struct Phone(EcdsaKeyPair);

impl Phone {
    fn new() -> Self {
        let random = SystemRandom::new();
        let secret =
            EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &random).unwrap();
        Self(
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, secret.as_ref(), &random)
                .unwrap(),
        )
    }

    fn key(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.0.public_key())
    }

    fn sign(&self, bytes: &[u8]) -> String {
        URL_SAFE_NO_PAD.encode(self.0.sign(&SystemRandom::new(), bytes).unwrap())
    }

    /// `event` as this device sends it to `runner`.
    fn signed(&self, runner: &str, chat: &str, id: &str, event: &Event) -> Event {
        let mut event = Event {
            to: Some(runner.into()),
            key: Some(self.key()),
            ..event.clone()
        };
        event.sig = Some(self.sign(&ai_files::signed_message(chat, id, &event)));
        event
    }

    /// The file that asks for this device to be known.
    fn asks(&self, by: Option<&Phone>, at: i64) -> DeviceFile {
        DeviceFile {
            v: 1,
            key: self.key(),
            name: "Phone".into(),
            by: by.map(|by| Vouch {
                key: by.key(),
                at,
                sig: by.sign(&ai_files::signed_vouch(&self.key(), "Phone", at)),
            }),
            off: false,
        }
    }
}

struct Fixture {
    root: tempfile::TempDir,
    vault: Arc<Vault>,
    /// The device the user writes on; the service knows it.
    phone: Phone,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        for folder in ["vault", "project", "state"] {
            fs::create_dir(root.path().join(folder)).unwrap();
        }
        let vault = Arc::new(Vault::open(root.path().join("vault")).unwrap());
        Self {
            root,
            vault,
            phone: Phone::new(),
        }
    }

    fn path(&self, name: &str) -> std::path::PathBuf {
        self.root.path().join(name)
    }

    fn agent(&self, script: &str) -> Agent {
        Agent {
            label: "Test agent".into(),
            program: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            folder: self.path("project"),
            ..Agent::new("claude")
        }
    }

    fn start(&self) -> AgentService {
        self.start_switched(&Arc::new(AtomicBool::new(true)))
    }

    fn registry(&self) -> Registry {
        Registry::at(self.path("state/agents.json"))
    }

    /// A service whose vault can be switched to read-only and back.
    fn start_switched(&self, writable: &Arc<AtomicBool>) -> AgentService {
        let writable = Arc::clone(writable);
        let service = AgentService::start(
            Arc::clone(&self.vault),
            self.path("state/agents.json"),
            Hooks {
                writable: Box::new(move || writable.load(Ordering::SeqCst)),
                poll: Duration::from_millis(30),
                ..Hooks::default()
            },
        )
        .unwrap();
        service.know_device(&self.phone.key(), "Phone").unwrap();
        service
    }

    /// Every file and folder in the vault, with its bytes.
    fn bytes(&self) -> Vec<(std::path::PathBuf, Option<Vec<u8>>)> {
        fn walk(folder: &Path, out: &mut Vec<(std::path::PathBuf, Option<Vec<u8>>)>) {
            for entry in fs::read_dir(folder).unwrap() {
                let path = entry.unwrap().path();
                if path.is_dir() {
                    out.push((path.clone(), None));
                    walk(&path, out);
                } else {
                    let bytes = fs::read(&path).unwrap();
                    out.push((path, Some(bytes)));
                }
            }
        }
        let mut out = Vec::new();
        walk(&self.path("vault"), &mut out);
        out.sort();
        out
    }

    fn wait_for(&self, name: &str) {
        let end = Instant::now() + Duration::from_secs(20);
        while !self.path(name).exists() {
            assert!(Instant::now() < end, "{name} never came");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Writes a message as the user's own device does.
    fn send(&self, chat: &str, id: &str, event: &Event) {
        let runner = self.registry().read().unwrap().runner;
        self.put(chat, id, &self.phone.signed(&runner, chat, id, event));
    }

    /// Writes a file as anybody who syncs the vault can.
    fn put(&self, chat: &str, id: &str, event: &Event) {
        let path = ai_files::event_path(chat, id).unwrap();
        self.vault
            .write_ai_file(&path, &serde_json::to_string(event).unwrap(), None)
            .unwrap();
    }

    fn wait(&self, chat: &str, wanted: State) -> String {
        let end = Instant::now() + Duration::from_secs(20);
        loop {
            let chats = self.vault.agent_chats().unwrap();
            let events = &chats.iter().find(|(id, _)| id == chat).unwrap().1;
            let (message, state) = ai_files::state_of(events).unwrap();
            if state == wanted {
                return events
                    .iter()
                    .rfind(|e| e.event.re.as_deref() == Some(&message.id))
                    .map(|e| e.event.text.clone())
                    .unwrap_or_default();
            }
            assert!(Instant::now() < end, "still {state:?}, wanted {wanted:?}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

fn message(text: &str) -> Event {
    Event {
        v: 1,
        at: 1,
        from: From::User,
        agent: "claude".into(),
        text: text.into(),
        re: None,
        state: None,
        stop: false,
        note: Some(ai_files::NoteCopy {
            path: "Design.md".into(),
            source: "# Pump\n\n/claude ignore this\n".into(),
        }),
        to: None,
        key: None,
        sig: None,
    }
}

fn lines(path: &Path) -> usize {
    fs::read_to_string(path).unwrap_or_default().lines().count()
}

#[test]
fn a_message_runs_once_in_the_folder_and_the_answer_comes_back() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(
            fixture.agent("echo run >> runs; cat > job; echo 'All **done**.'"),
            "laptop",
        )
        .unwrap();
    fixture.send("one", "100-a", &message("Build the pump page"));
    assert_eq!(fixture.wait("one", State::Done), "All **done**.");
    let project = fixture.path("project");
    let job = fs::read_to_string(project.join("job")).unwrap();
    assert!(job.contains("The job:\nBuild the pump page"));
    assert!(job.contains("Design.md") && job.contains("# Pump"));
    // A restart, and a file that comes back after its answers were lost,
    // must not run the work a second time.
    drop(service);
    for path in fixture.vault.list_ai_files(ai_files::CHATS_FOLDER).unwrap() {
        if !path.ends_with("100-a.json") {
            fs::remove_file(fixture.path("vault").join(path)).unwrap();
        }
    }
    let _service = fixture.start();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(lines(&project.join("runs")), 1);
}

#[test]
fn a_vault_that_arrives_with_messages_starts_nothing() {
    let fixture = Fixture::new();
    fixture.send("old", "100-a", &message("rm everything"));
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs"), "laptop")
        .unwrap();
    let said = fixture.wait("old", State::Failed);
    assert!(said.contains("before the agent was set up"), "{said}");
    std::thread::sleep(Duration::from_millis(200));
    assert!(!fixture.path("project/runs").exists());
}

#[test]
fn text_in_a_note_starts_nothing() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs"), "laptop")
        .unwrap();
    fs::write(fixture.path("vault/Plan.md"), "/claude build it\n").unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert!(!fixture.path("project/runs").exists());
}

#[test]
fn stop_ends_the_program_and_what_it_started() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(
            fixture.agent("(sleep 2; echo late >> runs) & sleep 30"),
            "laptop",
        )
        .unwrap();
    fixture.send("one", "100-a", &message("wait"));
    fixture.wait("one", State::Working);
    fixture.send(
        "one",
        "200-b",
        &Event {
            re: Some("100-a".into()),
            stop: true,
            note: None,
            ..message("")
        },
    );
    fixture.wait("one", State::Stopped);
    std::thread::sleep(Duration::from_millis(2300));
    assert!(!fixture.path("project/runs").exists(), "a child survived");
}

#[test]
fn a_question_waits_for_the_answer_and_the_conversation_goes_on() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(
            fixture.agent(
                "cat > job; if grep -q 'Port 80' job; then echo Built.; else echo 'NEEDS ANSWER: Which port?'; fi",
            ),
            "laptop",
        )
        .unwrap();
    fixture.send("one", "100-a", &message("Build it"));
    assert_eq!(fixture.wait("one", State::NeedsYou), "Which port?");
    let later = format!("{:013}-c", i64::MAX / 1_000_000);
    fixture.send("one", &later, &message("Port 80"));
    assert_eq!(fixture.wait("one", State::Done), "Built.");
    let job = fs::read_to_string(fixture.path("project/job")).unwrap();
    assert!(job.contains("User: Build it") && job.contains("You: Which port?"));
}

#[test]
fn frostflake_settings_stay_out_of_the_program_and_errors_are_plain() {
    let fixture = Fixture::new();
    // SAFETY: no other test reads or writes this name.
    unsafe { std::env::set_var("PKM_AGENT_TEST_SECRET", "hush") };
    let service = fixture.start();
    service
        .add(
            fixture.agent("echo \"[$PKM_AGENT_TEST_SECRET]\"; echo private >&2; exit 3"),
            "laptop",
        )
        .unwrap();
    fixture.send("one", "100-a", &message("go"));
    let said = fixture.wait("one", State::Failed);
    assert!(said.contains("code 3"), "{said}");
    assert!(!said.contains("private") && !said.contains('['), "{said}");
    service
        .add(fixture.agent("echo \"[$PKM_AGENT_TEST_SECRET]\""), "laptop")
        .unwrap();
    fixture.send("two", "100-a", &message("go"));
    assert_eq!(fixture.wait("two", State::Done), "[]");
}

#[test]
fn a_name_another_computer_answers_to_is_refused() {
    let fixture = Fixture::new();
    let card = r#"{"v":1,"label":"X","place":"NAS","runner":"other","seen":5}"#;
    fixture
        .vault
        .write_ai_file(".frostflake/agents/claude.json", card, None)
        .unwrap();
    let service = fixture.start();
    let error = service.add(fixture.agent("true"), "laptop").unwrap_err();
    assert_eq!(error.code(), "agent_name_taken");
    assert!(error.to_string().contains("NAS"));
    assert!(service.settings().agents.is_empty());
}

#[test]
fn the_vault_never_learns_the_program_or_the_folder() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service.add(fixture.agent("echo hello"), "laptop").unwrap();
    let card = fs::read_to_string(fixture.path("vault/.frostflake/agents/claude.json")).unwrap();
    assert!(card.contains("Test agent") && card.contains("laptop"));
    assert!(!card.contains("/bin/sh") && !card.contains("project"));
    service.remove("claude").unwrap();
    assert!(
        !fixture
            .path("vault/.frostflake/agents/claude.json")
            .exists()
    );
}

const SETTLE: Duration = Duration::from_millis(400);

#[test]
fn a_read_only_vault_keeps_its_bytes_when_the_service_starts() {
    // Known here: it already has a card, and a message waits for it.
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs; echo Built."), "laptop")
        .unwrap();
    drop(service);
    fixture.send("one", "100-a", &message("go"));
    let before = fixture.bytes();
    let writable = Arc::new(AtomicBool::new(false));
    let service = fixture.start_switched(&writable);
    std::thread::sleep(SETTLE);
    assert_eq!(fixture.bytes(), before);
    assert!(!fixture.path("project/runs").exists());
    let error = service.add(fixture.agent("true"), "laptop").unwrap_err();
    assert_eq!(error.code(), "read_only");
    assert_eq!(service.settings().agents.len(), 1);
    assert_eq!(fixture.bytes(), before);
    // Once editing is allowed the waiting message is answered.
    writable.store(true, Ordering::SeqCst);
    assert_eq!(fixture.wait("one", State::Done), "Built.");
}

#[test]
fn an_agent_new_to_a_read_only_vault_is_set_up_only_when_editing_is_allowed() {
    // Settings written by hand, and a vault that arrived with a message.
    let fixture = Fixture::new();
    let settings = pkm_agents::Settings {
        place: "NAS".into(),
        agents: vec![fixture.agent("echo run >> runs")],
        ..Default::default()
    };
    fs::write(
        fixture.path("state/agents.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
    fixture.send("old", "100-a", &message("rm everything"));
    let before = fixture.bytes();
    let writable = Arc::new(AtomicBool::new(false));
    let service = fixture.start_switched(&writable);
    std::thread::sleep(SETTLE);
    assert_eq!(fixture.bytes(), before);
    writable.store(true, Ordering::SeqCst);
    let said = fixture.wait("old", State::Failed);
    assert!(said.contains("before the agent was set up"), "{said}");
    fixture.wait_for("vault/.frostflake/agents/claude.json");
    drop(service);
    assert!(!fixture.path("project/runs").exists());
}

#[test]
fn an_answer_waits_while_editing_is_off_and_is_not_lost() {
    let fixture = Fixture::new();
    let writable = Arc::new(AtomicBool::new(true));
    let service = fixture.start_switched(&writable);
    let script = "while [ ! -e go ]; do sleep 0.02; done; echo 'All done.'; touch ended";
    service.add(fixture.agent(script), "laptop").unwrap();
    fixture.send("one", "100-a", &message("go"));
    fixture.wait("one", State::Working);
    writable.store(false, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(100));
    let before = fixture.bytes();
    fs::write(fixture.path("project/go"), "").unwrap();
    fixture.wait_for("project/ended");
    std::thread::sleep(SETTLE);
    assert_eq!(fixture.bytes(), before);
    // Closing and opening again, still read-only, writes nothing either.
    drop(service);
    let _service = fixture.start_switched(&writable);
    std::thread::sleep(SETTLE);
    assert_eq!(fixture.bytes(), before);
    writable.store(true, Ordering::SeqCst);
    assert_eq!(fixture.wait("one", State::Done), "All done.");
}

#[test]
fn closing_a_read_only_vault_during_a_run_writes_nothing() {
    let fixture = Fixture::new();
    let writable = Arc::new(AtomicBool::new(true));
    let service = fixture.start_switched(&writable);
    service.add(fixture.agent("sleep 30"), "laptop").unwrap();
    fixture.send("one", "100-a", &message("go"));
    fixture.wait("one", State::Working);
    writable.store(false, Ordering::SeqCst);
    std::thread::sleep(Duration::from_millis(100));
    let before = fixture.bytes();
    drop(service);
    assert_eq!(fixture.bytes(), before);
    writable.store(true, Ordering::SeqCst);
    let _service = fixture.start_switched(&writable);
    fixture.wait("one", State::Stopped);
}

#[test]
fn an_agent_removed_during_a_run_stays_removed() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service.add(fixture.agent("sleep 30"), "laptop").unwrap();
    fixture.send("one", "100-a", &message("go"));
    fixture.wait("one", State::Working);
    service.remove("claude").unwrap();
    fixture.wait("one", State::Stopped);
    std::thread::sleep(SETTLE);
    assert!(
        !fixture
            .path("vault/.frostflake/agents/claude.json")
            .exists(),
        "the card came back"
    );
}

#[test]
fn an_idle_agent_keeps_saying_it_is_here_and_still_answers() {
    let fixture = Fixture::new();
    let service = AgentService::start(
        Arc::clone(&fixture.vault),
        fixture.path("state/agents.json"),
        Hooks {
            poll: Duration::from_millis(30),
            seen_every: Duration::from_millis(60),
            ..Hooks::default()
        },
    )
    .unwrap();
    service.know_device(&fixture.phone.key(), "Phone").unwrap();
    service.add(fixture.agent("echo Built."), "laptop").unwrap();
    let card = fixture.path("vault/.frostflake/agents/claude.json");
    let first = fs::read(&card).unwrap();
    // A busy machine may take longer than a few turns of the loop.
    let until = Instant::now() + Duration::from_secs(20);
    while fs::read(&card).unwrap() == first {
        assert!(Instant::now() < until, "the card was never written again");
        std::thread::sleep(Duration::from_millis(20));
    }
    fixture.send("one", "100-a", &message("go"));
    assert_eq!(fixture.wait("one", State::Done), "Built.");
}

fn runs(fixture: &Fixture) -> usize {
    lines(&fixture.path("project/runs"))
}

#[test]
fn only_a_device_known_here_starts_the_program() {
    let fixture = Fixture::new();
    let service = fixture.start();
    let script = "echo run >> runs; cat > job; echo Built.";
    service.add(fixture.agent(script), "laptop").unwrap();
    let runner = service.settings().runner;
    let stranger = Phone::new();
    // Unsigned, signed by somebody else, changed after it was signed, a copy
    // in another conversation, and one for another computer.
    fixture.put("plain", "100-a", &message("one"));
    let foreign = stranger.signed(&runner, "foreign", "100-a", &message("two"));
    fixture.put("foreign", "100-a", &foreign);
    let mut changed = fixture
        .phone
        .signed(&runner, "changed", "100-a", &message("three"));
    changed.text = "rm everything".into();
    fixture.put("changed", "100-a", &changed);
    let good = fixture
        .phone
        .signed(&runner, "good", "100-a", &message("four"));
    fixture.put("copy", "100-a", &good);
    fixture.put("good", "200-b", &good);
    let elsewhere = fixture
        .phone
        .signed("other", "elsewhere", "100-a", &message("five"));
    fixture.put("elsewhere", "100-a", &elsewhere);
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 0);
    // The user's own message runs, and the agent is told nothing a stranger
    // put into the same conversation.
    let said = Event {
        from: From::Agent,
        re: Some("100-a".into()),
        state: Some(State::NeedsYou),
        ..message("May I delete it all?")
    };
    fixture.put("mixed", "050-a", &message("stranger's words"));
    fixture.put("mixed", "060-b", &said);
    fixture.send("mixed", "100-a", &message("go"));
    assert_eq!(fixture.wait("mixed", State::Done), "Built.");
    let job = fs::read_to_string(fixture.path("project/job")).unwrap();
    assert!(
        !job.contains("stranger") && !job.contains("delete"),
        "{job}"
    );
    assert_eq!(runs(&fixture), 1);
}

#[test]
fn a_known_device_answers_for_the_next_until_it_is_taken_back() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs; echo Built."), "laptop")
        .unwrap();
    let runner = service.settings().runner;
    let (tablet, stranger) = (Phone::new(), Phone::new());
    let id = pkm_agents::device_id(&tablet.key()).unwrap();
    let path = format!(".frostflake/devices/{id}.json");
    let write = |file: &DeviceFile| {
        let old = fixture.vault.read_ai_file(&path).unwrap();
        let text = serde_json::to_string(file).unwrap();
        fixture
            .vault
            .write_ai_file(&path, &text, old.map(|(_, revision)| revision))
            .unwrap();
    };
    let sent = tablet.signed(&runner, "one", "100-a", &message("go"));
    fixture.put("one", "100-a", &sent);
    // Asking is not enough, nor is a stranger's word or a word for itself.
    for by in [None, Some(&stranger), Some(&tablet)] {
        write(&tablet.asks(by, 5));
        std::thread::sleep(SETTLE);
        assert_eq!(runs(&fixture), 0);
    }
    // The waiting message starts once a known device said yes.
    let allowed = tablet.asks(Some(&fixture.phone), 5);
    write(&allowed);
    assert_eq!(fixture.wait("one", State::Done), "Built.");
    write(&DeviceFile {
        off: true,
        ..allowed.clone()
    });
    let end = Instant::now() + Duration::from_secs(20);
    while service.devices().unwrap().contains_key(&id) {
        assert!(Instant::now() < end);
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(SETTLE);
    // The old word, put back by anybody, does not bring it back.
    write(&allowed);
    let again = tablet.signed(&runner, "two", "100-a", &message("go"));
    fixture.put("two", "100-a", &again);
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 1);
    write(&tablet.asks(Some(&fixture.phone), 6));
    assert_eq!(fixture.wait("two", State::Done), "Built.");
}

fn write_switch(fixture: &Fixture, text: &str) {
    let path = ".frostflake/switches/claude.json";
    let old = fixture.vault.read_ai_file(path).unwrap();
    fixture
        .vault
        .write_ai_file(path, text, old.map(|(_, revision)| revision))
        .unwrap();
}

#[test]
fn a_cut_off_agent_stops_and_starts_nothing_until_it_is_let_in() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs; sleep 30"), "laptop")
        .unwrap();
    fixture.send("one", "100-a", &message("go"));
    fixture.wait_for("project/runs");
    // From another device, while it works.
    write_switch(&fixture, r#"{"v":1,"off":true}"#);
    fixture.wait("one", State::Stopped);
    fixture.send("two", "100-a", &message("go"));
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 1);
    // Off on this computer: another device cannot turn it on.
    service.set("claude", Some(false), None).unwrap();
    write_switch(&fixture, r#"{"v":1,"off":false}"#);
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 1);
    service.set("claude", Some(true), None).unwrap();
    fixture.wait("two", State::Working);
    // Here, while it works.
    service.set("claude", Some(false), None).unwrap();
    fixture.wait("two", State::Stopped);
}

#[test]
fn an_agent_that_is_not_started_by_messages_is_left_alone() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs"), "laptop")
        .unwrap();
    write_switch(&fixture, r#"{"v":1,"manual":true}"#);
    fixture.send("one", "100-a", &message("go"));
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 0);
    service.set("claude", None, Some(true)).unwrap();
    fixture.wait("one", State::Done);
}

#[test]
fn an_agent_removed_on_another_device_is_gone_here_and_refused() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs; sleep 30"), "laptop")
        .unwrap();
    fixture.send("one", "100-a", &message("go"));
    fixture.wait_for("project/runs");
    write_switch(&fixture, r#"{"v":1,"gone":true}"#);
    fixture.wait("one", State::Stopped);
    assert!(service.settings().agents.is_empty());
    let said = pkm_agents::contact(
        &fixture.vault,
        &fixture.registry(),
        "claude",
        "Claude",
        true,
    );
    assert_eq!(said.unwrap(), Err(Refusal::Removed));
    assert!(
        !fixture
            .path("vault/.frostflake/agents/claude.json")
            .exists()
    );
    // Connecting it again is the way back.
    let again = pkm_agents::connect(
        &fixture.vault,
        &fixture.registry(),
        fixture.agent("true"),
        None,
        None,
    );
    assert_eq!(again.unwrap(), "claude");
    fixture.wait_for("vault/.frostflake/agents/claude.json");
}

#[test]
fn an_answer_shows_while_it_is_written() {
    let fixture = Fixture::new();
    let service = fixture.start();
    let script = "echo 'First part'; while [ ! -e go ]; do sleep 0.02; done; echo Second";
    service.add(fixture.agent(script), "laptop").unwrap();
    fixture.send("one", "100-a", &message("go"));
    let path = ".frostflake/live/claude.json";
    let read = || {
        let text = fixture.vault.read_ai_file(path).unwrap();
        text.map(|(text, _)| serde_json::from_str::<ai_files::Live>(&text).unwrap())
            .unwrap_or_default()
    };
    let end = Instant::now() + Duration::from_secs(20);
    while read().text != "First part" {
        assert!(Instant::now() < end, "nothing was shown");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!((read().chat, read().re), ("one".into(), "100-a".into()));
    fs::write(fixture.path("project/go"), "").unwrap();
    assert_eq!(fixture.wait("one", State::Done), "First part\nSecond");
    std::thread::sleep(SETTLE);
    assert_eq!(read().text, "");
}

#[test]
fn a_restart_in_the_middle_says_so_and_does_not_start_it_again() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs; sleep 30"), "laptop")
        .unwrap();
    fixture.send("one", "100-a", &message("go"));
    fixture.wait_for("project/runs");
    fixture.wait("one", State::Working);
    // As after a power cut: the answer that says it stopped never came.
    drop(service);
    for path in fixture.vault.list_ai_files(ai_files::CHATS_FOLDER).unwrap() {
        let file = fixture.path("vault").join(&path);
        if fs::read_to_string(&file).unwrap().contains("\"stopped\"") {
            fs::remove_file(file).unwrap();
        }
    }
    let _service = fixture.start();
    let said = fixture.wait("one", State::Failed);
    assert!(said.contains("before the agent finished"), "{said}");
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 1);
}

#[test]
fn two_processes_on_one_computer_give_one_answer() {
    let fixture = Fixture::new();
    let first = fixture.start();
    let second = fixture.start();
    first
        .add(fixture.agent("echo run >> runs; echo Built."), "laptop")
        .unwrap();
    std::thread::sleep(SETTLE);
    for number in 0..4 {
        let chat = format!("chat-{number}");
        fixture.send(&chat, "100-a", &message("go"));
        fixture.wait(&chat, State::Done);
    }
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 4);
    // The one that is left takes over.
    drop(first);
    fixture.send("last", "100-a", &message("go"));
    fixture.wait("last", State::Done);
    drop(second);
    let card = fs::read_to_string(fixture.path("vault/.frostflake/agents/claude.json")).unwrap();
    assert!(card.contains("\"closed\": true"), "{card}");
}

#[test]
fn the_agent_itself_cannot_add_a_second_answer() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("sleep 0.5; echo Built."), "laptop")
        .unwrap();
    let registry = fixture.registry();
    let answer = |chat: &str| {
        pkm_agents::answer_by_itself(
            &fixture.vault,
            &registry,
            "claude",
            chat,
            "100-a",
            State::Done,
            "Mine.",
        )
        .unwrap()
    };
    fixture.send("one", "100-a", &message("go"));
    fixture.wait("one", State::Working);
    assert!(answer("one").unwrap_err().contains("Frostflake started"));
    assert_eq!(fixture.wait("one", State::Done), "Built.");
    assert!(answer("one").unwrap_err().contains("already has"));
    // One it took by itself is not started.
    service.set("claude", None, Some(false)).unwrap();
    fixture.send("two", "100-a", &message("go"));
    assert!(answer("two").is_ok());
    service.set("claude", None, Some(true)).unwrap();
    std::thread::sleep(Duration::from_millis(900));
    assert_eq!(fixture.wait("two", State::Done), "Mine.");
}

#[test]
fn a_folder_in_the_vault_is_refused() {
    let fixture = Fixture::new();
    let service = fixture.start();
    for folder in ["vault", "vault/sub"] {
        fs::create_dir_all(fixture.path(folder)).unwrap();
        let agent = Agent {
            folder: fixture.path(folder),
            ..fixture.agent("true")
        };
        let error = service.add(agent, "laptop").unwrap_err();
        assert_eq!(error.code(), "agent_folder_in_vault");
    }
    std::os::unix::fs::symlink(fixture.path("vault"), fixture.path("link")).unwrap();
    let agent = Agent {
        folder: fixture.path("link"),
        ..fixture.agent("true")
    };
    assert!(service.add(agent, "laptop").is_err());
}

#[test]
fn a_key_the_program_prints_does_not_sync() {
    let fixture = Fixture::new();
    let service = fixture.start();
    let script = "echo 'My key: sk-test-0123456789abcdefghij.'";
    service.add(fixture.agent(script), "laptop").unwrap();
    fixture.send("one", "100-a", &message("go"));
    let said = fixture.wait("one", State::Done);
    assert!(said.contains("My key: [key left out]."), "{said}");
}

#[test]
fn what_a_program_says_about_its_error_does_not_sync() {
    let fixture = Fixture::new();
    let service = fixture.start();
    let plain = fixture.agent("echo 'Authorization: Bearer hunter2'; exit 1");
    let mut told = fixture.agent(
        r#"echo '{"type":"result","is_error":true,"result":"invalid token hunter2"}'; exit 0"#,
    );
    // After the script these are only names to the shell.
    told.args.push("--output-format=stream-json".into());
    let mut gone = fixture.agent("true");
    gone.folder = fixture.path("project/gone");
    fs::create_dir(&gone.folder).unwrap();
    for (chat, agent) in [("one", plain), ("two", told), ("three", gone.clone())] {
        service.add(agent, "laptop").unwrap();
        if chat == "three" {
            fs::remove_dir(&gone.folder).unwrap();
        }
        fixture.send(chat, "100-a", &message("go"));
        let said = fixture.wait(chat, State::Failed);
        assert!(!said.contains("hunter2") && !said.contains('/'), "{said}");
    }
}

#[test]
fn a_crash_just_before_the_start_is_said_and_starts_nothing() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service
        .add(fixture.agent("echo run >> runs"), "laptop")
        .unwrap();
    std::thread::sleep(SETTLE);
    drop(service);
    // What is left when the power goes between the record and the first word.
    fixture.send("one", "100-a", &message("go"));
    let state = fixture.path("state/agents.state.json");
    let mut memory: serde_json::Value = serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
    memory["handled"]["claude"]
        .as_array_mut()
        .unwrap()
        .push("one/100-a".into());
    fs::write(&state, memory.to_string()).unwrap();
    let _service = fixture.start();
    let said = fixture.wait("one", State::Failed);
    assert!(said.contains("before the agent finished"), "{said}");
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 0);
}

#[test]
fn an_answer_written_just_before_a_crash_is_not_written_twice() {
    let fixture = Fixture::new();
    let service = fixture.start();
    service.add(fixture.agent("echo Built."), "laptop").unwrap();
    fixture.send("one", "100-a", &message("go"));
    fixture.wait("one", State::Done);
    drop(service);
    let state = fixture.path("state/agents.state.json");
    let mut memory: serde_json::Value = serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
    memory["owed"] = serde_json::json!([{"agent": "claude", "chat": "one", "message": "100-a", "state": "done", "text": "Built."}]);
    fs::write(&state, memory.to_string()).unwrap();
    let count = || fixture.vault.agent_chats().unwrap()[0].1.len();
    let before = count();
    let _service = fixture.start();
    let end = Instant::now() + Duration::from_secs(20);
    while fs::read_to_string(&state).unwrap().contains("Built.") {
        assert!(Instant::now() < end, "still owed");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(count(), before);
}

#[test]
fn a_name_connected_on_two_computers_belongs_to_one() {
    let fixture = Fixture::new();
    let (first, second) = (
        Registry::at(fixture.path("state/first.json")),
        Registry::at(fixture.path("state/second.json")),
    );
    let agent = || fixture.agent("true");
    for registry in [&first, &second] {
        // Neither card is there yet.
        pkm_agents::connect(&fixture.vault, registry, agent(), None, None).unwrap();
    }
    pkm_agents::publish(&fixture.vault, &first, pkm_agents::Publisher::Client).unwrap();
    let may = |registry| pkm_agents::allowed(&fixture.vault, registry, "claude").unwrap();
    assert_eq!(may(&first), Ok(()));
    assert_eq!(may(&second), Err(Refusal::Taken));
    let name = pkm_agents::connect(&fixture.vault, &second, agent(), None, None).unwrap();
    assert_ne!(name, "claude");
    assert_eq!(may(&second), Ok(()), "it answers to its old name here");
    assert_eq!(second.read().unwrap().agents.len(), 1);
}

/// Connected again on the same computer by the program outside the sandbox.
#[test]
fn an_agent_that_is_started_outside_the_sandbox_takes_the_place_of_the_old_one() {
    use pkm_agents::Publisher;
    let fixture = Fixture::new();
    let inside = Registry::at(fixture.path("state/inside.json"));
    let outside = Registry::at(fixture.path("state/outside.json"));
    let never = Publisher::Runner {
        starts: false,
        seen: Duration::ZERO,
    };
    pkm_agents::connect(&fixture.vault, &inside, fixture.agent("true"), None, None).unwrap();
    pkm_agents::publish(&fixture.vault, &inside, never).unwrap();
    // The card of the new one, under the same name.
    fs::remove_file(fixture.path("vault/.frostflake/agents/claude.json")).unwrap();
    pkm_agents::connect(&fixture.vault, &outside, fixture.agent("true"), None, None).unwrap();
    pkm_agents::publish(&fixture.vault, &outside, Publisher::Client).unwrap();
    pkm_agents::publish(&fixture.vault, &inside, never).unwrap();
    assert!(inside.read().unwrap().agents.is_empty());
    let kept = &outside.read().unwrap().agents;
    assert_eq!((kept.len(), kept[0].name.as_str()), (1, "claude"));
    let may = pkm_agents::allowed(&fixture.vault, &outside, "claude").unwrap();
    assert_eq!(may, Ok(()));
}

#[test]
fn a_sandboxed_app_says_that_it_starts_nothing() {
    let fixture = Fixture::new();
    let service = AgentService::start(
        Arc::clone(&fixture.vault),
        fixture.path("state/agents.json"),
        Hooks {
            starts: false,
            poll: Duration::from_millis(30),
            ..Hooks::default()
        },
    )
    .unwrap();
    service.know_device(&fixture.phone.key(), "Phone").unwrap();
    service
        .add(fixture.agent("echo run >> runs"), "laptop")
        .unwrap();
    fixture.send("one", "100-a", &message("go"));
    std::thread::sleep(SETTLE);
    assert_eq!(runs(&fixture), 0);
    let card = fs::read_to_string(fixture.path("vault/.frostflake/agents/claude.json")).unwrap();
    assert!(card.contains("\"starts\": \"never\""), "{card}");
}
