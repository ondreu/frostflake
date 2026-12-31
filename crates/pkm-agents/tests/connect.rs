//! `connect` with small stand-ins for the agents' own programs.
#![cfg(unix)]

use std::{fs, os::unix::fs::PermissionsExt, path::Path};

use pkm_agents::{Registry, connect_command as command};

fn host(app: bool, sandboxed: bool) -> command::Host {
    command::Host {
        command: vec!["/opt/Frost flake/app".into(), "mcp".into()],
        app,
        sandboxed,
        bundled: false,
    }
}

fn program(path: &Path, text: &str) {
    fs::write(path, format!("#!/bin/sh\n{text}\n")).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn connect(
    root: &Path,
    host: &command::Host,
    args: &[&str],
) -> Result<String, Box<dyn std::error::Error>> {
    command::run(args.iter().map(Into::into), host, |_| {
        Ok(Registry::at(root.join("state/agents.json")))
    })
}

#[test]
fn one_command_connects_an_agent() {
    let root = tempfile::tempdir().unwrap();
    let vault = root.path().join("My notes");
    fs::create_dir_all(vault.join("sub")).unwrap();
    let vault_text = vault.to_str().unwrap();
    let bin = root.path().join("bin");
    fs::create_dir(&bin).unwrap();
    let log = root.path().join("log");
    program(
        &bin.join("claude"),
        &format!("printf '%s|' \"$@\" >> {0}; echo >> {0}", log.display()),
    );
    // SAFETY: the only test of this file that reads or changes PATH.
    unsafe {
        let path = std::env::var("PATH").unwrap_or_default();
        std::env::set_var("PATH", format!("{}:{path}", bin.display()));
    }
    let registry = Registry::at(root.path().join("state/agents.json"));

    let said = connect(root.path(), &host(true, false), &["claude", vault_text]).unwrap();
    assert!(said.contains("may read and change"), "{said}");
    assert!(said.contains("added to its own settings"), "{said}");
    let calls = fs::read_to_string(&log).unwrap();
    let canonical = vault.canonicalize().unwrap();
    assert_eq!(
        calls.lines().last().unwrap(),
        format!(
            "mcp|add|--scope|user|frostflake-my-notes|--|/opt/Frost flake/app|mcp|{}|--as|claude|",
            canonical.display()
        )
    );
    let settings = registry.read().unwrap();
    let agent = &settings.agents[0];
    assert_eq!(Path::new(&agent.program), bin.join("claude"));
    assert!(agent.args.contains(&"mcp__frostflake-my-notes".to_owned()));
    assert!(agent.on && agent.auto && agent.write && agent.folder.is_dir());
    assert!(!agent.folder.starts_with(&vault));
    // Nothing is written into the vault by connecting.
    assert_eq!(fs::read_dir(&vault).unwrap().count(), 1);

    // Again, now read only: still one agent.
    let said = connect(
        root.path(),
        &host(true, false),
        &["claude", vault_text, "--read-only"],
    )
    .unwrap();
    assert!(said.contains("may read the vault"), "{said}");
    assert!(
        fs::read_to_string(&log)
            .unwrap()
            .trim_end()
            .ends_with("|--read-only|")
    );
    let settings = registry.read().unwrap();
    assert!(settings.agents.len() == 1 && !settings.agents[0].write);

    // One of the user's own, and a folder in the vault, which is refused.
    let own = ["Night owl", vault_text, "--", "/bin/cat", "-u"];
    let said = connect(root.path(), &host(false, false), &own).unwrap();
    assert!(said.contains("add this MCP server"), "{said}");
    assert!(said.contains("'/opt/Frost flake/app' mcp agents"), "{said}");
    let settings = registry.read().unwrap();
    let owl = settings.agent("night-owl").unwrap();
    assert_eq!(
        (owl.label.as_str(), &owl.args[..]),
        ("Night owl", &["-u".to_owned()][..])
    );
    let sub = vault.join("sub");
    let inside = [
        "x",
        vault_text,
        "--folder",
        sub.to_str().unwrap(),
        "--",
        "/bin/cat",
    ];
    assert!(connect(root.path(), &host(true, false), &inside).is_err());
    assert!(
        connect(
            root.path(),
            &host(true, false),
            &["x", vault_text, "--", "/no/such"]
        )
        .is_err()
    );
    assert!(
        connect(
            root.path(),
            &host(true, false),
            &["x", vault_text, "--for", "nonsense"]
        )
        .is_err()
    );
    assert!(registry.read().unwrap().agent("x").is_none());

    // A Flatpak says what it cannot do and what works.
    let said = connect(root.path(), &host(true, true), &["codex", vault_text]).unwrap();
    assert!(
        said.contains("cannot start programs") && said.contains("AppImage"),
        "{said}"
    );
    assert!(
        registry
            .read()
            .unwrap()
            .agent("codex")
            .unwrap()
            .program
            .is_empty()
    );
}

/// What the Flatpak's own instruction says when the agent was connected in the
/// sandbox before.
#[test]
fn connecting_again_can_take_the_place_of_another_installation() {
    let root = tempfile::tempdir().unwrap();
    let vault = root.path().join("Notes");
    fs::create_dir(&vault).unwrap();
    let robot = root.path().join("robot");
    program(&robot, "cat");
    let args = |more: &[&str]| {
        let mut args = vec!["robot".to_owned(), vault.to_str().unwrap().to_owned()];
        args.extend(more.iter().map(|word| (*word).to_owned()));
        args.extend(["--".to_owned(), robot.to_str().unwrap().to_owned()]);
        args
    };
    let run = |state: &str, more: &[&str]| {
        let registry = Registry::at(root.path().join(state));
        command::run(
            args(more).into_iter().map(Into::into),
            &host(false, false),
            |_| Ok(Registry::at(root.path().join(state))),
        )
        .unwrap();
        let open = pkm_vault_fs::Vault::open(&vault).unwrap();
        pkm_agents::publish(&open, &registry, pkm_agents::Publisher::Client).unwrap();
        registry.read().unwrap()
    };
    let old = run("old.json", &[]);
    assert_eq!(old.agents[0].name, "robot");
    // Somebody else's card is not touched: the new one gets a name of its own.
    let other = run("other.json", &["--instead", "0000000000000000"]);
    assert_ne!(other.agents[0].name, "robot");
    let new = run("new.json", &["--instead", &old.runner]);
    assert_eq!(new.agents[0].name, "robot");
    let card = fs::read_to_string(vault.join(".frostflake/agents/robot.json")).unwrap();
    assert!(card.contains(&new.runner), "{card}");
}
