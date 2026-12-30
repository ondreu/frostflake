//! The real program with agents on its list: who may call, who is refused.
#![cfg(unix)]

use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    time::{Duration, Instant},
};

use pkm_agents::Registry;
use serde_json::{Value, json};

struct Place {
    root: tempfile::TempDir,
}

impl Place {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        for folder in ["vault", "data", "home", "bin"] {
            fs::create_dir(root.path().join(folder)).unwrap();
        }
        fs::write(root.path().join("vault/Note.md"), "# Note\n").unwrap();
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.path().join(name)
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_pkm-mcp"));
        command
            .args(args)
            .env("XDG_DATA_HOME", self.path("data"))
            .env("HOME", self.path("home"))
            .env("PKM_SEARCH", "bm25")
            .env(
                "PATH",
                format!("{}:/usr/bin:/bin", self.path("bin").display()),
            )
            .stderr(Stdio::null());
        command
    }

    fn registry(&self) -> Registry {
        Registry::of_vault(&self.path("data/frostflake"), &self.path("vault"))
    }

    fn vault(&self) -> String {
        self.path("vault").to_str().unwrap().to_owned()
    }
}

/// An agent that started the server for itself.
struct Client {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    id: u64,
}

impl Client {
    fn new(place: &Place, args: &[&str], name: &str) -> Self {
        let mut child = place
            .command(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let mut client = Self {
            child,
            input,
            output,
            id: 0,
        };
        client.ask(
            "initialize",
            json!({"protocolVersion": "2025-06-18", "capabilities": {},
                   "clientInfo": {"name": name, "version": "1"}}),
        );
        let ready = json!({"jsonrpc": "2.0", "method": "notifications/initialized"});
        writeln!(client.input, "{ready}").unwrap();
        client
    }

    fn ask(&mut self, method: &str, params: Value) -> Value {
        self.id += 1;
        let request = json!({"jsonrpc": "2.0", "id": self.id, "method": method, "params": params});
        writeln!(self.input, "{request}").unwrap();
        let mut line = String::new();
        self.output.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    fn call(&mut self, tool: &str, arguments: Value) -> Value {
        let mut answer = self.ask("tools/call", json!({"name": tool, "arguments": arguments}));
        answer["result"]["structuredContent"].take()
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn until(what: &str, mut done: impl FnMut() -> bool) {
    let end = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < end, "never: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn every_client_is_on_the_list_and_a_cut_off_one_is_refused_on_its_next_call() {
    let place = Place::new();
    let vault = place.vault();
    let mut client = Client::new(&place, &[&vault], "Some Editor");
    let read = json!({"path": "Note.md"});
    assert!(
        client
            .call("read_note", read.clone())
            .to_string()
            .contains("# Note")
    );
    let registry = place.registry();
    let agent = registry.read().unwrap().agents[0].clone();
    assert_eq!((agent.name.as_str(), agent.write), ("some-editor", true));
    let card = place.path("vault/.frostflake/agents/some-editor.json");
    until("its card", || card.is_file());

    // From another device, then on this one.
    let switches = place.path("vault/.frostflake/switches");
    fs::create_dir_all(&switches).unwrap();
    let switch = switches.join("some-editor.json");
    fs::write(&switch, r#"{"v":1,"off":true}"#).unwrap();
    let said = client.call("read_note", read.clone());
    assert_eq!(said["error"], "agent_cut_off", "{said}");
    assert!(
        said["message"]
            .as_str()
            .unwrap()
            .contains("cut this agent off")
    );
    fs::remove_file(&switch).unwrap();
    assert!(client.call("read_note", read.clone())["error"].is_null());
    registry
        .change(|settings| {
            settings.agents[0].on = false;
            Ok(())
        })
        .unwrap();
    assert_eq!(
        client.call("read_note", read.clone())["error"],
        "agent_cut_off"
    );
    registry
        .change(|settings| {
            settings.agents.clear();
            settings.removed.insert("some-editor".into());
            Ok(())
        })
        .unwrap();
    assert_eq!(
        client.call("read_note", read.clone())["error"],
        "agent_removed"
    );
    // Starting the server again does not help it.
    drop(client);
    let mut again = Client::new(&place, &[&vault], "Some Editor");
    assert_eq!(again.call("read_note", read)["error"], "agent_removed");
}

#[test]
fn a_read_only_client_is_listed_and_leaves_the_vault_as_it_is() {
    let place = Place::new();
    let vault = place.vault();
    let mut client = Client::new(&place, &[&vault, "--read-only"], "reader");
    client.call("read_note", json!({"path": "Note.md"}));
    let settings = place.registry().read().unwrap();
    assert_eq!(settings.agents[0].name, "reader");
    assert!(!settings.agents[0].write);
    assert_eq!(fs::read_dir(place.path("vault")).unwrap().count(), 1);
}

#[test]
fn one_connected_to_read_only_writes_through_no_server() {
    let place = Place::new();
    let vault = place.vault();
    let connect = |more: &[&str]| {
        let done = place
            .command(&[&["connect", "helper", &vault], more].concat())
            .output()
            .unwrap();
        assert!(done.status.success());
    };
    connect(&["--read-only"]);
    // Started without --read-only, by mistake or on purpose.
    let mut client = Client::new(&place, &[&vault, "--as", "helper"], "Helper");
    let read = client.call("read_note", json!({"path": "Note.md"}));
    assert!(read["error"].is_null(), "{read}");
    let edit = json!({"path": "Note.md", "expected_revision": read["revision"],
                      "start_byte": 0, "end_byte": 0, "replacement": "New. "});
    let said = client.call("edit_note", edit.clone());
    assert_eq!(said["error"], "agent_read_only", "{said}");
    let note = || fs::read_to_string(place.path("vault/Note.md")).unwrap();
    assert_eq!(note(), "# Note\n");
    assert!(!place.registry().read().unwrap().agents[0].write);
    connect(&[]);
    let said = client.call("edit_note", edit);
    assert!(said["error"].is_null(), "{said}");
    assert_eq!(note(), "New. # Note\n");
}

#[test]
fn without_the_list_nothing_is_done() {
    let place = Place::new();
    let vault = place.vault();
    drop(Client::new(&place, &[&vault], "editor"));
    let list = place.registry().path().to_owned();
    until("the list", || list.is_file());
    fs::write(&list, "{").unwrap();
    let mut client = Client::new(&place, &[&vault], "editor");
    let said = client.call("read_note", json!({"path": "Note.md"}));
    assert_eq!(said["error"], "agent_list_failed", "{said}");
}

#[test]
fn an_agent_answers_only_its_own_messages_and_each_once() {
    let place = Place::new();
    let vault = place.vault();
    let chats = place.path("vault/.frostflake/chats/c1");
    fs::create_dir_all(&chats).unwrap();
    let send = |id: &str, agent: &str| {
        let text = json!({"v": 1, "at": 5, "from": "user", "agent": agent, "text": "Tidy"});
        fs::write(chats.join(format!("{id}.json")), text.to_string()).unwrap();
    };
    let mut client = Client::new(&place, &[&vault, "--as", "helper"], "whatever");
    let listed = client.call("list_chats", json!({}));
    assert_eq!(listed["you"], "helper", "{listed}");
    send("0000000000005-m", "helper");
    send("0000000000006-m", "other");
    let answer = |message: &str| json!({"chat": "c1", "message": message, "state": "done", "text": "Tidied."});
    let told = client.call("read_chat", json!({"chat": "c1"}));
    assert_eq!(told["events"][0]["own_device"], false, "{told}");
    let other = client.call("append_chat_reply", answer("0000000000006-m"));
    assert_eq!(other["error"], "message_for_another_agent", "{other}");
    let first = client.call("append_chat_reply", answer("0000000000005-m"));
    assert_eq!(first["status"], "added", "{first}");
    let second = client.call("append_chat_reply", answer("0000000000005-m"));
    assert_eq!(second["error"], "message_already_answered", "{second}");
}

fn program(path: &Path, text: &str) {
    fs::write(path, format!("#!/bin/sh\n{text}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

#[test]
fn a_computer_without_a_window_connects_an_agent_and_says_when_it_is_gone() {
    let place = Place::new();
    let vault = place.vault();
    program(&place.path("bin/robot"), "cat > /dev/null; echo Hello.");
    let said = place
        .command(&["connect", "robot", &vault, "--place", "NAS", "--", "robot"])
        .output()
        .unwrap();
    let said = String::from_utf8(said.stdout).unwrap();
    assert!(said.contains("\"robot\" on NAS"), "{said}");
    assert!(
        said.contains("agents") && said.contains("--keep-running"),
        "{said}"
    );
    let mut service = place
        .command(&["agents", &vault])
        .stdin(Stdio::null())
        .spawn()
        .unwrap();
    let card = place.path("vault/.frostflake/agents/robot.json");
    until("the card", || card.is_file());
    let read = || serde_json::from_str::<Value>(&fs::read_to_string(&card).unwrap()).unwrap();
    assert_eq!(
        (&read()["starts"], &read()["closed"]),
        (&json!("on"), &json!(false))
    );
    assert!(!fs::read_to_string(&card).unwrap().contains("bin"));
    // Told to end, as a service is, it says that nothing starts any more.
    let pid = service.id().to_string();
    assert!(
        Command::new("kill")
            .args(["-TERM", &pid])
            .status()
            .unwrap()
            .success()
    );
    assert!(service.wait().unwrap().success());
    assert_eq!(read()["closed"], true);
}
