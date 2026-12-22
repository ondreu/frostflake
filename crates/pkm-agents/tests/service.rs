//! The agent service against small shell scripts: no real agent runs.
#![cfg(unix)]

use std::{
    fs,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

use pkm_agents::{Agent, AgentService, Hooks};
use pkm_core::ai_files::{self, Event, From, State};
use pkm_vault_fs::Vault;

struct Fixture {
    root: tempfile::TempDir,
    vault: Arc<Vault>,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        for folder in ["vault", "project", "state"] {
            fs::create_dir(root.path().join(folder)).unwrap();
        }
        let vault = Arc::new(Vault::open(root.path().join("vault")).unwrap());
        Self { root, vault }
    }

    fn path(&self, name: &str) -> std::path::PathBuf {
        self.root.path().join(name)
    }

    fn agent(&self, script: &str) -> Agent {
        Agent {
            name: "claude".into(),
            label: "Test agent".into(),
            program: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            folder: self.path("project"),
        }
    }

    fn start(&self) -> AgentService {
        AgentService::start(
            Arc::clone(&self.vault),
            self.path("state/agents.json"),
            Hooks {
                poll: Duration::from_millis(30),
                ..Hooks::default()
            },
        )
        .unwrap()
    }

    fn send(&self, chat: &str, id: &str, event: &Event) {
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
    assert!(said.contains("code 3") && said.contains("[]"), "{said}");
    assert!(!said.contains("private"));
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

#[test]
fn nothing_runs_while_the_vault_is_read_only() {
    let fixture = Fixture::new();
    let service = AgentService::start(
        Arc::clone(&fixture.vault),
        fixture.path("state/agents.json"),
        Hooks {
            writable: Box::new(|| false),
            poll: Duration::from_millis(30),
            ..Hooks::default()
        },
    )
    .unwrap();
    service
        .add(fixture.agent("echo run >> runs"), "laptop")
        .unwrap();
    fixture.send("one", "100-a", &message("go"));
    std::thread::sleep(Duration::from_millis(300));
    assert!(!fixture.path("project/runs").exists());
}
