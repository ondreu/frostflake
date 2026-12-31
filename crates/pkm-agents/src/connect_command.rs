//! `connect AGENT VAULT`: the one command that connects an agent. The app
//! shows it, the user gives it to their agent, and it does the rest on the
//! computer where the agent lives. It writes nothing into the vault.

use std::{
    ffi::OsString,
    fmt::Write as _,
    io,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

use pkm_vault_fs::Vault;

use crate::{
    Agent, Error, Registry, check_program, connect, find_program, keeper, name_from, registry,
};

pub const USAGE: &str = "usage: connect AGENT VAULT [--read-only] [--folder FOLDER] [--place NAME] [--for DEVICE_KEY] [--no-start] [--keep-running] [--instead RUNNER] [-- PROGRAM ARGUMENT...]\n\
     AGENT is claude, codex, hermes or a name of your own; after -- comes what starts it: a program that reads the message on standard input and prints its answer";

/// The program that runs `connect`, as the agent has to call it later.
pub struct Host {
    /// Such as `/usr/bin/frostflake mcp`, before the vault.
    pub command: Vec<String>,
    /// It has a window and starts the agents while that is open.
    pub app: bool,
    /// It sees no program of the computer (a Flatpak).
    pub sandboxed: bool,
    /// It came with the Flatpak and runs outside it ([`keeper`]).
    pub bundled: bool,
}

struct Known {
    kind: &'static str,
    label: &'static str,
    program: &'static str,
}

const KNOWN: [Known; 3] = [
    Known {
        kind: "claude",
        label: "Claude Code",
        program: "claude",
    },
    Known {
        kind: "codex",
        label: "Codex",
        program: "codex",
    },
    Known {
        kind: "hermes",
        label: "Hermes",
        program: "hermes",
    },
];

/// How each known agent answers one message and shows its answer on the way.
fn arguments_of(kind: &str, server: &str) -> Vec<String> {
    let own = format!("mcp__{server}");
    let list: &[&str] = match kind {
        "claude" => &[
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--allowedTools",
            &own,
        ],
        "codex" => &["exec", "--json", "--skip-git-repo-check", "-"],
        "hermes" => &["chat", "--query-file", "-", "-Q"],
        _ => &[],
    };
    list.iter().map(|arg| (*arg).to_owned()).collect()
}

/// `word` as one word of a shell command that can be pasted.
pub fn quoted(word: &str) -> String {
    let plain = |c: char| c.is_alphanumeric() || "/._-:=+@,".contains(c);
    if !word.is_empty() && word.chars().all(plain) {
        word.to_owned()
    } else if cfg!(windows) {
        format!("\"{word}\"")
    } else {
        format!("'{}'", word.replace('\'', "'\\''"))
    }
}

fn line(words: &[String]) -> String {
    words
        .iter()
        .map(|word| quoted(word))
        .collect::<Vec<_>>()
        .join(" ")
}

fn wrong(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidInput, message.to_owned())
}

#[derive(Default)]
struct Asked {
    agent: String,
    vault: PathBuf,
    read_only: bool,
    no_start: bool,
    keep_running: bool,
    instead: Option<String>,
    folder: Option<PathBuf>,
    place: Option<String>,
    device: Option<String>,
    program: Vec<String>,
}

fn asked(mut args: impl Iterator<Item = OsString>) -> io::Result<Asked> {
    let usage = || wrong(USAGE);
    let mut word = || {
        args.next()
            .filter(|word| !word.is_empty() && !word.to_string_lossy().starts_with("--"))
            .ok_or_else(usage)
    };
    let mut asked = Asked {
        agent: word()?.into_string().map_err(|_| usage())?,
        vault: word()?.into(),
        ..Asked::default()
    };
    while let Some(flag) = args.next() {
        let mut value = || args.next().ok_or_else(usage);
        let text = |value: OsString| value.into_string().map_err(|_| usage());
        match flag.to_str() {
            Some("--read-only") => asked.read_only = true,
            Some("--no-start") => asked.no_start = true,
            Some("--keep-running") => asked.keep_running = true,
            Some("--instead") => asked.instead = Some(text(value()?)?),
            Some("--folder") => asked.folder = Some(value()?.into()),
            Some("--place") => asked.place = Some(text(value()?)?),
            Some("--for") => asked.device = Some(text(value()?)?),
            Some("--") => {
                asked.program = args.by_ref().map(text).collect::<Result<_, _>>()?;
                if asked.program.is_empty() {
                    return Err(usage());
                }
            }
            _ => return Err(usage()),
        }
    }
    Ok(asked)
}

/// What the vault's server is called in an agent's own settings.
pub(crate) fn server_name(vault: &Path) -> String {
    let folder = vault.file_name().unwrap_or_default().to_string_lossy();
    let server = match name_from(&folder).as_str() {
        "agent" => "frostflake".to_owned(),
        name => format!("frostflake-{}", &name[..name.len().min(16)]).replace("--", "-"),
    };
    server.trim_end_matches('-').to_owned()
}

/// Connects the agent and returns what to tell it. `registry` finds this
/// computer's list for a vault.
pub fn run(
    args: impl Iterator<Item = OsString>,
    host: &Host,
    registry: impl FnOnce(&Path) -> io::Result<Registry>,
) -> Result<String, Box<dyn std::error::Error>> {
    let asked = asked(args)?;
    let vault = Vault::open(&asked.vault).map_err(|error| {
        wrong(&format!(
            "{} is not a folder: {error}",
            asked.vault.display()
        ))
    })?;
    let real = host
        .bundled
        .then(|| keeper::outside(&asked.vault))
        .flatten();
    let root = real.unwrap_or(asked.vault).canonicalize()?;
    let registry = registry(&root)?;
    let server = server_name(&root);

    let name = name_from(&asked.agent);
    let known = KNOWN.iter().find(|known| {
        name == known.kind
            || name
                .strip_prefix(known.kind)
                .is_some_and(|r| r.starts_with('-'))
    });
    let mut agent = Agent {
        label: known.map_or_else(|| asked.agent.trim().to_owned(), |known| known.label.into()),
        write: !asked.read_only,
        read_only: asked.read_only,
        auto: !asked.no_start,
        ..Agent::new(&name)
    };
    let wanted = asked
        .program
        .first()
        .cloned()
        .or_else(|| known.map(|known| known.program.to_owned()));
    let mut found = None;
    if !host.sandboxed
        && let Some(program) = &wanted
    {
        found = find_program(program);
        match &found {
            // The whole path: later it starts without this shell's settings.
            Some(path) => agent.program = path.to_string_lossy().into_owned(),
            // One that was named has to be there.
            None if !asked.program.is_empty() => return Err(Error::Program.into()),
            None => {}
        }
        agent.args = match (asked.program.len(), known) {
            (0, Some(known)) => arguments_of(known.kind, &server),
            _ => asked.program.iter().skip(1).cloned().collect(),
        };
    }
    if let Some(folder) = asked.folder {
        agent.folder = std::path::absolute(folder)?;
        if !agent.program.is_empty() {
            check_program(&vault, &agent)?;
        }
    }
    let starts = !agent.program.is_empty();
    // The same agent, connected inside the Flatpak before: that one could not
    // be started, and would keep the name.
    if let Some(runner) = asked.instead {
        registry::clear(&vault, &runner, &name)?;
    }
    let name = connect(
        &vault,
        &registry,
        agent,
        asked.place.as_deref(),
        asked.device.as_deref(),
    )?;
    let settings = registry.read()?;

    let vault_path = root.to_string_lossy().into_owned();
    let mut serve = host.command.clone();
    serve.extend([vault_path.clone(), "--as".into(), name.clone()]);
    if asked.read_only {
        serve.push("--read-only".into());
    }
    let mut out = format!(
        "Connected: \"{name}\" on {} {} the vault {vault_path}.\n",
        settings.place,
        if asked.read_only {
            "may read"
        } else {
            "may read and change"
        }
    );
    let registered = match (&found, known) {
        (Some(program), Some(known))
            if asked.program.is_empty() && matches!(known.kind, "claude" | "codex") =>
        {
            let scope: &[&str] = if known.kind == "claude" {
                &["--scope", "user"]
            } else {
                &[]
            };
            let args = |action| [&["mcp", action], scope, &[server.as_str()]].concat();
            // One from before would refuse the new one.
            keeper::said(program, &args("remove"));
            let more: Vec<&str> = serve.iter().map(String::as_str).collect();
            keeper::said(program, &[&args("add")[..], &["--"], &more].concat()).is_some()
        }
        _ => false,
    };
    if registered {
        let _ = writeln!(
            out,
            "The vault's tools were added to its own settings as the MCP server \"{server}\". They are there from its next session on."
        );
    } else {
        let config = serde_json::json!({
            "mcpServers": {(server.as_str()): {"command": serve[0], "args": serve[1..]}}
        });
        let _ = writeln!(
            out,
            "\nStill to do, by the agent itself: add this MCP server to your own settings for all projects, then say in one sentence that it is done.\n\n  name:    {server}\n  command: {}\n\nAs JSON:\n{}",
            line(&serve),
            serde_json::to_string_pretty(&config)?
        );
    }
    if starts {
        let _ = writeln!(
            out,
            "\nMessages from Frostflake's chat start it on this computer{}.",
            if asked.no_start {
                " once that is turned on in Settings, AI"
            } else {
                ""
            }
        );
        if !host.app || asked.keep_running {
            let serve = [&host.command[..], &["agents".into(), vault_path.clone()]].concat();
            out.push_str(&keep(
                &serve,
                &registry,
                &vault_path,
                asked.keep_running,
                host.bundled,
            ));
        } else if !registry.is_run() {
            out.push_str(
                "Frostflake has to be open on this computer, with this vault, for that.\n",
            );
        }
    } else if host.sandboxed {
        out.push_str(
            "\nThis Frostflake was installed as a Flatpak and cannot start programs of the computer, so a message in the chat does not start the agent. It works when it runs by itself. To have messages start it, use the AppImage or the package for your system from the same release, or pkm-mcp, and connect it there.\n",
        );
    } else {
        let _ = writeln!(
            out,
            "\n{} so a message in the chat does not start it. It answers when it runs by itself and looks for messages (list_chats).",
            match wanted {
                Some(program) =>
                    format!("The program \"{program}\" was not found on this computer,"),
                None => "No program was named after --,".into(),
            }
        );
    }
    Ok(out)
}

/// How the part that starts agents goes on running where there is no window.
fn keep(
    command: &[String],
    registry: &Registry,
    vault: &str,
    install: bool,
    bundled: bool,
) -> String {
    let by_hand = format!(
        "This has to go on running for that, also after a restart of the computer:\n\n  {}\n",
        line(command)
    );
    if registry.is_run() && (!bundled || keeper::is_installed(registry)) {
        return "It is running already.\n".into();
    }
    if !install {
        return format!(
            "{by_hand}\nThe same connect command with --keep-running sets that up for your own account, without administrator rights.\n"
        );
    }
    match keeper::install(command, registry, vault, bundled) {
        Ok(name) => {
            let end = Instant::now() + Duration::from_secs(10);
            while !registry.is_run() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(100));
            }
            // On a computer somebody sits at it goes with the session.
            let lingers = bundled
                || std::env::var("USER")
                    .is_ok_and(|user| Path::new("/var/lib/systemd/linger").join(user).exists())
                || keeper::said(Path::new("loginctl"), &["enable-linger"]).is_some();
            let mut out = if registry.is_run() {
                format!(
                    "It runs as your own service {name} and starts again by itself.{}\n",
                    if bundled {
                        " It is updated with Frostflake, and gone when that is uninstalled or the last agent is removed."
                    } else {
                        ""
                    }
                )
            } else {
                format!(
                    "The service {name} was set up but did not start. `systemctl --user status {name}` says why.\n"
                )
            };
            if !lingers {
                out.push_str("It ends when you log out: this system did not let your account keep services running.\n");
            }
            out
        }
        Err(error) => format!("A service could not be set up here ({error}).\n{by_hand}"),
    }
}
