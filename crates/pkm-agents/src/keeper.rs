//! The part that starts agents where no window does it: `agents VAULT` as a
//! service of the user's own systemd. No administrator rights, nothing
//! outside the user's own folders.
//!
//! The program that comes with a Flatpak (`Bundled`) looks after itself. It
//! runs outside the sandbox and keeps its list there, where the app cannot
//! write: the app may take something away through the vault, like any other
//! device, but it can never name a program. It starts again as the new version
//! after an update, and ends and takes its service away when Frostflake is
//! uninstalled or no agent is left.

use std::{
    fs, io,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

use crate::{AgentService, Registry, connect_command, find_program};

const APP: &str = "dev.frostflake.Frostflake";
/// It ended on purpose and is not to be started again.
pub const OVER: i32 = 77;
/// How often a bundled one looks around.
pub const EVERY: Duration = Duration::from_secs(20);
/// Something has to be gone this many looks in a row: an update or a disk
/// that comes back in between changes nothing.
const LOOKS: u8 = 3;

/// The program inside an installed Flatpak, by a path that stays the same
/// over updates. `None`: `exe` is no such program.
pub fn bundled(exe: &Path) -> Option<PathBuf> {
    let mut above = exe.ancestors();
    let file = above.next()?.file_name()?;
    let (bin, files) = (above.next()?, above.next()?);
    let app = above.nth(3)?;
    (bin.ends_with("files/bin")
        && files.ends_with("files")
        && app.file_name()? == APP
        && app.parent()?.ends_with("app"))
    .then(|| app.join("current/active/files/bin").join(file))
}

/// The folder behind a name that only the portal gives it, such as
/// `/run/user/1000/doc/ab12/Notes`: that name is there only while the user is
/// logged in, and an app in the sandbox does not always learn the real one.
pub(crate) fn outside(folder: &Path) -> Option<PathBuf> {
    let (id, rest) = exported(folder)?;
    let user = std::env::var_os("XDG_RUNTIME_DIR")?;
    let known = Path::new(&user)
        .join("doc")
        .join(id)
        .join(rest.iter().next()?);
    let said = said(
        Path::new("env"),
        &["LC_ALL=C", "flatpak", "document-info", known.to_str()?],
    )?;
    origin(&said, &rest)
}

/// The portal's id in a path, and what follows it.
fn exported(folder: &Path) -> Option<(String, PathBuf)> {
    let text = folder.to_str()?;
    let after = text.strip_prefix("/run/flatpak/doc/").or_else(|| {
        let (uid, after) = text.strip_prefix("/run/user/")?.split_once("/doc/")?;
        uid.bytes()
            .all(|byte| byte.is_ascii_digit())
            .then_some(after)
    })?;
    let (id, rest) = after.split_once('/')?;
    let plain = !id.is_empty()
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"-_".contains(&byte));
    (plain && !rest.is_empty()).then(|| (id.to_owned(), rest.into()))
}

/// The answer of `flatpak document-info` names the folder itself; what was
/// asked for may be inside it.
fn origin(said: &str, rest: &Path) -> Option<PathBuf> {
    let origin = Path::new(
        said.lines()
            .find_map(|line| line.strip_prefix("origin: "))?,
    );
    let mut inside = rest.components();
    let named = inside.next()?;
    (origin.is_absolute() && origin.file_name() == Some(named.as_os_str()))
        .then(|| origin.join(inside.as_path()).components().collect())
}

/// Runs a command that never waits for somebody to answer, for at most 45 s.
/// `None` when it fails.
pub(crate) fn said(program: &Path, args: &[&str]) -> Option<String> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = io::Read::read_to_end(&mut out, &mut text);
        text
    });
    let end = Instant::now() + Duration::from_secs(45);
    while Instant::now() < end {
        match child.try_wait() {
            // Something it left running may hold the pipe: then its words do not matter.
            Ok(Some(status)) => {
                let quiet = Instant::now() + Duration::from_secs(2);
                while !reader.is_finished() && Instant::now() < quiet {
                    std::thread::sleep(Duration::from_millis(20));
                }
                let text = if reader.is_finished() {
                    reader.join().unwrap_or_default()
                } else {
                    Vec::new()
                };
                return status
                    .success()
                    .then(|| String::from_utf8_lossy(&text).into_owned());
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(50)),
            Err(_) => return None,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

fn systemctl(args: &[&str]) -> bool {
    said(Path::new("systemctl"), &[&["--user"], args].concat()).is_some()
}

/// `word` in a unit file, where `%` and `$` mean something.
fn unit_word(word: &str) -> String {
    let word = word
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%")
        .replace('$', "$$");
    format!("\"{word}\"")
}

/// The name of the service for the vault of `registry`.
fn unit_name(registry: &Registry) -> String {
    let id = registry.path().parent().and_then(Path::file_name);
    format!(
        "frostflake-agents-{}.service",
        id.unwrap_or_default().to_string_lossy()
    )
}

fn unit_folder() -> io::Result<PathBuf> {
    Ok(std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|home| Path::new(&home).join(".config")))
        .ok_or_else(|| io::Error::other("no home folder"))?
        .join("systemd/user"))
}

fn unit_text(command: &[String], vault: &str, data: Option<&str>, bundled: bool) -> String {
    let words: Vec<String> = command.iter().map(|word| unit_word(word)).collect();
    let data = data.map_or_else(String::new, |data| {
        format!(
            "Environment={}\n",
            unit_word(&format!("XDG_DATA_HOME={data}"))
        )
    });
    // The bundled one goes with the app: once that is uninstalled nothing is
    // started, and nothing fails. After an update it ends to start as the new
    // version. One that keeps failing is left alone until the next login.
    let (unit, restart) = if bundled {
        (
            format!(
                "StartLimitIntervalSec=600\nStartLimitBurst=10\nConditionFileIsExecutable={}\n",
                command[0].replace('%', "%%")
            ),
            format!("Restart=always\nRestartPreventExitStatus={OVER}\nSuccessExitStatus={OVER}\n"),
        )
    } else {
        (String::new(), "Restart=on-failure\n".to_owned())
    };
    format!(
        "[Unit]\nDescription=Frostflake agents for {}\n{unit}\n[Service]\n{data}ExecStart={}\n{restart}RestartSec=10\n\n[Install]\nWantedBy=default.target\n",
        vault.replace('%', "%%").replace(['\n', '\r'], " "),
        words.join(" ")
    )
}

/// Whether the service for this vault was set up.
pub(crate) fn is_installed(registry: &Registry) -> bool {
    unit_folder().is_ok_and(|folder| folder.join(unit_name(registry)).is_file())
}

/// Makes and starts the service, or brings it up to date. Returns its name.
pub(crate) fn install(
    command: &[String],
    registry: &Registry,
    vault: &str,
    bundled: bool,
) -> io::Result<String> {
    if !cfg!(target_os = "linux") || !systemctl(&["show-environment"]) {
        return Err(io::Error::other("no systemd for your account"));
    }
    if command.iter().any(|word| word.contains(['\n', '\r'])) {
        return Err(io::Error::other("a path with a line break"));
    }
    let folder = unit_folder()?;
    fs::create_dir_all(&folder)?;
    let name = unit_name(registry);
    let data = std::env::var("XDG_DATA_HOME").ok();
    fs::write(
        folder.join(&name),
        unit_text(command, vault, data.as_deref(), bundled),
    )?;
    // One that failed too often may start again now.
    let _ = systemctl(&["daemon-reload"]) && systemctl(&["reset-failed", &name]);
    if systemctl(&["enable", "--now", &name]) {
        Ok(name)
    } else {
        Err(io::Error::other("systemctl refused it"))
    }
}

/// Takes the service away. What runs of it goes on until it ends by itself.
fn uninstall(registry: &Registry) {
    let name = unit_name(registry);
    let _ = systemctl(&["disable", &name]);
    if let Ok(folder) = unit_folder() {
        // Not read again here: systemd has to know until the end that this
        // one ends on purpose, or it is listed as failed.
        let _ = fs::remove_file(folder.join(&name));
    }
}

/// Takes this vault's server out of an agent's own settings, if it is there.
fn unregister(program: &Path, kind: &str, server: &str, vault: &str) {
    let ours = said(program, &["mcp", "get", server])
        .is_some_and(|text| text.contains(vault) && text.contains("--as"));
    if ours {
        let args: &[&str] = if kind == "claude" {
            &["mcp", "remove", "--scope", "user", server]
        } else {
            &["mcp", "remove", server]
        };
        let _ = said(program, args);
    }
}

/// Why a bundled service ends by itself.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum End {
    /// There is a newer version: started again, it is that one.
    Newer,
    /// The notebook's folder is not there. The next login looks again.
    NoVault,
    /// No agent is left to start.
    Nobody,
    /// Frostflake was uninstalled.
    Uninstalled,
}

impl End {
    pub fn code(self) -> i32 {
        if self == Self::Newer { 0 } else { OVER }
    }
}

/// Looks after the service of a program that came with the Flatpak.
pub struct Keeper {
    /// The path that stays, and the file this process was started from.
    program: PathBuf,
    running: PathBuf,
    registry: Registry,
    vault: PathBuf,
    seen: Option<(End, u8)>,
}

impl Keeper {
    pub fn new(program: PathBuf, running: PathBuf, registry: Registry, vault: PathBuf) -> Self {
        Self {
            program,
            running,
            registry,
            vault,
            seen: None,
        }
    }

    fn now(&self) -> Option<End> {
        // Not there, although the place it was in is: gone, not a disk that is off.
        let gone = |path: &Path| !path.exists() && path.parent().is_some_and(Path::is_dir);
        // …/app/ID/current/active/files/bin/pkm-mcp
        if self.program.ancestors().nth(5).is_some_and(gone) {
            return Some(End::Uninstalled);
        }
        if self
            .program
            .canonicalize()
            .is_ok_and(|file| file != self.running)
        {
            return Some(End::Newer);
        }
        if gone(&self.vault) {
            return Some(End::NoVault);
        }
        self.registry
            .read()
            .is_ok_and(|settings| settings.agents.iter().all(|agent| agent.program.is_empty()))
            .then_some(End::Nobody)
    }

    /// Asked every [`EVERY`] while no agent works. `Some`: it is time to end.
    pub fn look(&mut self) -> Option<End> {
        let Some(end) = self.now() else {
            self.seen = None;
            return None;
        };
        let looks = match self.seen {
            Some((before, looks)) if before == end => looks + 1,
            _ => 1,
        };
        self.seen = Some((end, looks));
        (end == End::Newer || looks >= LOOKS).then_some(end)
    }

    /// Leaves nothing behind that would still run or be called. The agents'
    /// own folders and the conversations stay.
    pub fn clean(&self, end: End, service: Option<&AgentService>) {
        if !matches!(end, End::Nobody | End::Uninstalled) {
            return;
        }
        let server = connect_command::server_name(&self.vault);
        let vault = self.vault.to_string_lossy();
        for kind in ["claude", "codex"] {
            if let Some(program) = find_program(kind) {
                unregister(&program, kind, &server, &vault);
            }
        }
        if end == End::Uninstalled
            && let Some(service) = service
        {
            for agent in service.settings().agents {
                if let Err(error) = service.remove(&agent.name) {
                    eprintln!("agents: {}: {error}", agent.name);
                }
            }
        }
        uninstall(&self.registry);
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::Agent;

    #[test]
    fn a_program_in_a_flatpak_is_known_by_a_path_that_stays() {
        let app = Path::new("/home/me/.local/share/flatpak/app/dev.frostflake.Frostflake");
        assert_eq!(
            bundled(&app.join("x86_64/beta/0123/files/bin/pkm-mcp")),
            Some(app.join("current/active/files/bin/pkm-mcp"))
        );
        for other in [
            "/usr/bin/pkm-mcp",
            "/home/me/files/bin/pkm-mcp",
            "/x/app/org.other.App/x86_64/beta/0123/files/bin/pkm-mcp",
        ] {
            assert_eq!(bundled(Path::new(other)), None, "{other}");
        }
    }

    #[test]
    fn a_folder_from_the_portal_is_known_by_its_real_name() {
        let rest = PathBuf::from("My notes/Sub");
        for path in [
            "/run/user/1000/doc/ab-1_2/My notes/Sub",
            "/run/flatpak/doc/ab-1_2/My notes/Sub",
        ] {
            assert_eq!(
                exported(Path::new(path)),
                Some(("ab-1_2".into(), rest.clone()))
            );
        }
        for path in [
            "/home/me/doc/ab/Notes",
            "/run/user/1000/doc/ab",
            "/run/user/me/doc/ab/Notes",
        ] {
            assert_eq!(exported(Path::new(path)), None, "{path}");
        }
        let said = "id: ab-1_2\npath: /run/user/1000/doc/ab-1_2/My notes\norigin: /home/me/My notes\npermissions:\n";
        assert_eq!(origin(said, &rest), Some("/home/me/My notes/Sub".into()));
        assert_eq!(origin(said, Path::new("Other")), None);
        assert_eq!(origin("id: x\n", &rest), None);
    }

    #[test]
    fn a_unit_starts_only_what_is_there_and_keeps_every_word_whole() {
        let command = ["/a b/100%/pkm-mcp", "agents", "/no\"tes/$HOME"].map(String::from);
        let text = unit_text(&command, "/no\"tes/$HOME", None, true);
        assert!(
            text.contains("ConditionFileIsExecutable=/a b/100%%/pkm-mcp\n"),
            "{text}"
        );
        assert!(
            text.contains("ExecStart=\"/a b/100%%/pkm-mcp\" \"agents\" \"/no\\\"tes/$$HOME\"\n"),
            "{text}"
        );
        assert!(text.contains("RestartPreventExitStatus=77"), "{text}");
        let other = unit_text(&command, "/v", Some("/data"), false);
        assert!(!other.contains("Condition") && other.contains("Restart=on-failure"));
        assert!(
            other.contains("Environment=\"XDG_DATA_HOME=/data\""),
            "{other}"
        );
    }

    struct Place {
        root: tempfile::TempDir,
        keeper: Keeper,
    }

    /// An installed app, a vault and one connected agent.
    fn place() -> Place {
        let root = tempfile::tempdir().unwrap();
        let base = root.path().canonicalize().unwrap();
        let app = base.join("flatpak/app").join(APP);
        for version in ["one", "two"] {
            let bin = app.join("x86_64/beta").join(version).join("files/bin");
            fs::create_dir_all(&bin).unwrap();
            fs::write(bin.join("pkm-mcp"), version).unwrap();
        }
        std::os::unix::fs::symlink("x86_64/beta", app.join("current")).unwrap();
        std::os::unix::fs::symlink("one", app.join("x86_64/beta/active")).unwrap();
        let vault = base.join("vaults/Notes");
        fs::create_dir_all(&vault).unwrap();
        let registry = Registry::at(base.join("data/agents/x/agents.json"));
        registry
            .change(|settings| {
                settings.agents.push(Agent {
                    program: "/bin/true".into(),
                    ..Agent::new("claude")
                });
                Ok(())
            })
            .unwrap();
        let running = app.join("x86_64/beta/one/files/bin/pkm-mcp");
        let keeper = Keeper::new(bundled(&running).unwrap(), running, registry, vault);
        Place { root, keeper }
    }

    fn app(place: &Place) -> PathBuf {
        place.root.path().join("flatpak/app").join(APP)
    }

    #[test]
    fn it_goes_on_while_all_is_there_and_ends_at_once_for_a_new_version() {
        let mut place = place();
        assert_eq!(place.keeper.look(), None);
        let active = app(&place).join("x86_64/beta/active");
        fs::remove_file(&active).unwrap();
        // In the middle of an update there is no version at all.
        assert_eq!([(); 4].map(|()| place.keeper.look()), [None; 4]);
        std::os::unix::fs::symlink("two", &active).unwrap();
        assert_eq!(place.keeper.look(), Some(End::Newer));
        assert_eq!(End::Newer.code(), 0);
    }

    #[test]
    fn it_ends_only_when_the_app_stays_away() {
        let mut place = place();
        let (there, away) = (app(&place), place.root.path().join("away"));
        fs::rename(&there, &away).unwrap();
        assert_eq!([(); 2].map(|()| place.keeper.look()), [None; 2]);
        fs::rename(&away, &there).unwrap();
        assert_eq!(place.keeper.look(), None);
        // The whole installation is not there: a disk that is off.
        let base = place.root.path().join("flatpak");
        fs::rename(&base, place.root.path().join("off")).unwrap();
        assert_eq!([(); 4].map(|()| place.keeper.look()), [None; 4]);
        fs::rename(place.root.path().join("off"), &base).unwrap();
        fs::remove_dir_all(&there).unwrap();
        let looks = [(); 3].map(|()| place.keeper.look());
        assert_eq!(looks, [None, None, Some(End::Uninstalled)]);
        assert_eq!(End::Uninstalled.code(), OVER);
    }

    #[test]
    fn it_ends_without_a_vault_or_an_agent() {
        let mut place = place();
        let vault = place.root.path().join("vaults/Notes");
        fs::remove_dir(&vault).unwrap();
        let looks = [(); 3].map(|()| place.keeper.look());
        assert_eq!(looks, [None, None, Some(End::NoVault)]);
        fs::create_dir(&vault).unwrap();
        assert_eq!(place.keeper.look(), None);
        crate::registry::forget(&place.keeper.registry, "claude").unwrap();
        let looks = [(); 3].map(|()| place.keeper.look());
        assert_eq!(looks, [None, None, Some(End::Nobody)]);
    }
}
