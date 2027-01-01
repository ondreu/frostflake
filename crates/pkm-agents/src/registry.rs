//! The agents connected on this computer: one private file for each vault,
//! outside it. The app, the MCP server an agent starts for itself and
//! `pkm-mcp agents` all read and change this same file, so an agent that is
//! cut off in one of them is cut off in all.
//!
//! What syncs is only a public card of each agent (`AgentCard`) and the
//! switches other devices may use to take something away (`Switch`).

use std::{
    collections::{BTreeMap, BTreeSet},
    fs, io,
    path::{Path, PathBuf},
    time::Duration,
};

use pkm_core::{
    Revision,
    ai_files::{self, AgentCard, From, Starts, State, Switch},
};
use pkm_vault_fs::Vault;
use serde::{Deserialize, Serialize};

use crate::{Error, now_ms, random, trust, write_reply};

/// How old "last here" may be before it is written again: on this computer,
/// and in the vault, where each write also syncs.
const SEEN_HERE: i64 = 30_000;
pub(crate) const SEEN_SYNCED: Duration = Duration::from_secs(5 * 60);

fn yes() -> bool {
    true
}

/// One agent connected on this computer.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Agent {
    /// As typed after a slash.
    pub name: String,
    #[serde(default)]
    pub label: String,
    /// What Frostflake starts for a message. Empty: nothing, the agent only
    /// uses the tools when it runs by itself.
    #[serde(default)]
    pub program: String,
    /// Fixed arguments. The message itself is never one of them.
    #[serde(default)]
    pub args: Vec<String>,
    /// The folder it works in, with that folder's own settings.
    #[serde(default)]
    pub folder: PathBuf,
    /// Whether it may use this vault at all.
    #[serde(default = "yes")]
    pub on: bool,
    /// Whether a message starts it.
    #[serde(default = "yes")]
    pub auto: bool,
    /// Whether the server it uses may write.
    #[serde(default)]
    pub write: bool,
    /// Connected to read only. Every server that uses this name keeps to it,
    /// until the agent is connected again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read_only: bool,
    /// When it last used a tool or was started, in ms.
    #[serde(default)]
    pub seen: i64,
    /// Whether its card is in the vault. A card that is gone after that was
    /// removed by the user.
    #[serde(default)]
    pub published: bool,
    /// What the client calls itself, when `name` had to be another one.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub client: String,
}

impl Agent {
    pub fn new(name: &str) -> Self {
        Self {
            name: name.to_owned(),
            label: String::new(),
            program: String::new(),
            args: Vec::new(),
            folder: PathBuf::new(),
            on: true,
            auto: true,
            write: false,
            read_only: false,
            seen: 0,
            published: false,
            client: String::new(),
        }
    }

    fn is(&self, name: &str) -> bool {
        self.name == name || self.client == name
    }
}

/// A device whose messages may start the agents of this computer.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Device {
    pub key: String,
    #[serde(default)]
    pub name: String,
}

/// This computer's agents for one vault.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Settings {
    /// What the user calls this computer.
    pub place: String,
    /// This installation, so that two of them never answer for one agent.
    pub runner: String,
    pub agents: Vec<Agent>,
    /// Names that were removed: they stay out until they are connected again.
    pub removed: BTreeSet<String>,
    /// Known here, by ID: allowed on this computer itself.
    pub devices: BTreeMap<String, Device>,
    /// Taken back, by ID, with the time of the newest word for it that no
    /// longer counts.
    pub revoked: BTreeMap<String, i64>,
}

impl Settings {
    pub fn agent(&self, name: &str) -> Option<&Agent> {
        self.agents.iter().find(|agent| agent.is(name))
    }
}

/// What this computer already did; kept beside the settings.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub(crate) struct Memory {
    /// Agents set up here before, with the messages never to start (again).
    pub handled: BTreeMap<String, BTreeSet<String>>,
    /// Messages an agent took by itself, through the tools.
    pub taken: BTreeSet<String>,
    /// Hashes of the answers written here, by `<chat>/<event>`. Only these
    /// are the agent's own words in a later job.
    pub wrote: BTreeMap<String, String>,
    /// Answers that came while the vault could not be written, oldest first.
    /// They are written once editing is allowed again.
    pub owed: Vec<Owed>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(crate) struct Owed {
    pub agent: String,
    pub chat: String,
    pub message: String,
    pub state: State,
    pub text: String,
}

/// Why an agent may not use the vault.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Refusal {
    Off,
    Removed,
    /// Another computer answers to the name.
    Taken,
}

impl Refusal {
    pub fn code(self) -> &'static str {
        match self {
            Self::Off => "agent_cut_off",
            Self::Removed => "agent_removed",
            Self::Taken => "agent_name_taken",
        }
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Off => {
                "The user cut this agent off from the vault in Frostflake (Settings, AI). Nothing was read or changed. Do not try again or look for another way; tell the user."
            }
            Self::Removed => {
                "The user removed this agent from the vault in Frostflake. Nothing was read or changed. Do not try again; the user can connect it again in Settings, AI."
            }
            Self::Taken => {
                "An agent on another computer uses this name in the vault. Nothing was read or changed. Tell the user to connect this one again in Settings, AI; it gets a name of its own."
            }
        })
    }
}

/// The private folder and files of one vault's agents on this computer.
#[derive(Clone, Debug)]
pub struct Registry {
    path: PathBuf,
}

fn read_json<T: Default + for<'a> Deserialize<'a>>(path: &Path) -> io::Result<T> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(T::default()),
        Err(error) => Err(error),
    }
}

/// Replaces a private file whole, synced before it is trusted.
fn write_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    use std::io::Write;
    let staged = path.with_extension("staged");
    let mut file = private(&staged, true)?;
    file.write_all(&serde_json::to_vec_pretty(value)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&staged, path)?;
    // The rename itself has to last too: it says what was started already.
    #[cfg(unix)]
    if let Some(folder) = path.parent() {
        fs::File::open(folder)?.sync_all()?;
    }
    Ok(())
}

fn private(path: &Path, empty: bool) -> io::Result<fs::File> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(empty);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

impl Registry {
    /// The agents file itself; the others are kept beside it.
    pub fn at(path: PathBuf) -> Self {
        Self { path }
    }

    /// Where the agents of `vault` are kept below the user's data folder.
    pub fn of_vault(data: &Path, vault: &Path) -> Self {
        Self::at(
            data.join("agents")
                .join(pkm_vault_fs::vault_id(vault))
                .join("agents.json"),
        )
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The vault's folder was renamed: its agents, which are kept by where the
    /// vault is, go with it. `old` is the folder before, resolved.
    pub fn follow(data: &Path, old: &Path, new: &Path) -> Result<(), Error> {
        let at = |vault: &Path| data.join("agents").join(pkm_vault_fs::vault_id(vault));
        let (from, to) = (at(old), at(new));
        if from == to || !from.is_dir() {
            return Ok(());
        }
        // Left by a vault that was once at the new place and is gone from there.
        if to.exists() {
            let aside = (1..)
                .map(|count| to.with_extension(format!("old{count}")))
                .find(|aside| !aside.exists())
                .expect("numbers do not run out");
            fs::rename(&to, aside)?;
        }
        fs::rename(&from, &to)?;
        let registry = Self::of_vault(data, new);
        if !registry.path.is_file() {
            return Ok(());
        }
        registry.change(|settings| {
            for agent in &mut settings.agents {
                for (before, after) in [(&from, to.as_path()), (&old.to_path_buf(), new)] {
                    if let Ok(rest) = agent.folder.strip_prefix(before) {
                        agent.folder = if rest.as_os_str().is_empty() {
                            after.to_path_buf()
                        } else {
                            after.join(rest)
                        };
                        break;
                    }
                }
            }
            Ok(())
        })
    }

    /// A private folder for an agent that was given none.
    pub fn work_folder(&self, name: &str) -> PathBuf {
        self.path.with_file_name("work").join(name)
    }

    fn memory_path(&self) -> PathBuf {
        self.path.with_extension("state.json")
    }

    pub fn read(&self) -> io::Result<Settings> {
        read_json(&self.path)
    }

    pub(crate) fn memory(&self) -> io::Result<Memory> {
        read_json(&self.memory_path())
    }

    fn folder(&self) -> io::Result<()> {
        self.path.parent().map_or(Ok(()), fs::create_dir_all)
    }

    /// Every change goes through this lock, also between processes. It is
    /// not taken twice: nothing that holds it may call `change` again.
    fn locked(&self) -> io::Result<fs::File> {
        self.folder()?;
        let file = private(&self.path.with_extension("lock"), false)?;
        pkm_vault_fs::file_lock::lock(&file)?;
        Ok(file)
    }

    /// Changes the settings, or leaves them as they are when `change` fails.
    pub fn change<T>(
        &self,
        change: impl FnOnce(&mut Settings) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let _lock = self.locked()?;
        let mut settings = self.read()?;
        if settings.runner.is_empty() {
            settings.runner = random()?;
        }
        if settings.place.is_empty() {
            settings.place = host_name();
        }
        let out = change(&mut settings)?;
        write_json(&self.path, &settings)?;
        Ok(out)
    }

    pub(crate) fn change_memory<T>(
        &self,
        change: impl FnOnce(&mut Memory) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let _lock = self.locked()?;
        let mut memory = self.memory()?;
        let out = change(&mut memory)?;
        write_json(&self.memory_path(), &memory)?;
        Ok(out)
    }

    /// Taken by the one process that starts this computer's agents, for as
    /// long as it runs. `None`: another one has it.
    pub(crate) fn take_runner(&self) -> io::Result<Option<fs::File>> {
        self.folder()?;
        let file = private(&self.path.with_extension("runner.lock"), false)?;
        match pkm_vault_fs::file_lock::try_lock(&file) {
            Ok(()) => Ok(Some(file)),
            Err(fs::TryLockError::WouldBlock) => Ok(None),
            Err(fs::TryLockError::Error(error)) => Err(error),
        }
    }

    /// Whether a process on this computer starts its agents now.
    pub fn is_run(&self) -> bool {
        self.path.is_file() && matches!(self.take_runner(), Ok(None))
    }
}

/// What this computer calls itself.
pub fn host_name() -> String {
    #[cfg(unix)]
    let name = rustix::system::uname()
        .nodename()
        .to_string_lossy()
        .into_owned();
    #[cfg(not(unix))]
    let name = std::env::var("COMPUTERNAME").unwrap_or_default();
    let name = name.trim().trim_end_matches(".local").to_owned();
    if name.is_empty() || name == "localhost" {
        "This computer".into()
    } else {
        name
    }
}

/// `text` as an agent's name: lowercase letters, digits and hyphens.
pub fn name_from(text: &str) -> String {
    let mut name = String::new();
    for character in text.chars().take(60) {
        if character.is_ascii_alphanumeric() {
            name.push(character.to_ascii_lowercase());
        } else if !name.is_empty() && !name.ends_with('-') {
            name.push('-');
        }
    }
    let name = name
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '-')
        .chars()
        .take(24)
        .collect::<String>();
    let name = name.trim_end_matches('-');
    if ai_files::is_agent_name(name) {
        name.to_owned()
    } else {
        "agent".into()
    }
}

pub(crate) fn card(vault: &Vault, name: &str) -> Result<Option<(AgentCard, Revision)>, Error> {
    let path = ai_files::agent_path(name).ok_or(Error::Name)?;
    Ok(vault
        .read_ai_file(&path)?
        .map(|(text, revision)| (serde_json::from_str(&text).unwrap_or_default(), revision)))
}

pub(crate) fn switch(vault: &Vault, name: &str) -> Result<Option<(Switch, Revision)>, Error> {
    let path = ai_files::switch_path(name).ok_or(Error::Name)?;
    Ok(vault.read_ai_file(&path)?.map(|(text, revision)| {
        // One that cannot be read was meant to take something away.
        let switch = serde_json::from_str(&text).unwrap_or(Switch {
            off: true,
            ..Switch::default()
        });
        (switch, revision)
    }))
}

/// Whether another computer answers to the name.
fn is_taken(vault: &Vault, settings: &Settings, name: &str) -> Result<bool, Error> {
    Ok(card(vault, name)?
        .is_some_and(|(card, _)| !card.runner.is_empty() && card.runner != settings.runner))
}

/// A name nobody answers to: `wanted`, or that with the place, or a number.
fn free_name(vault: &Vault, settings: &Settings, wanted: &str) -> Result<String, Error> {
    let base = name_from(wanted);
    let placed = name_from(&format!(
        "{}-{}",
        base.chars().take(12).collect::<String>(),
        settings.place
    ));
    let numbered = (2..100).map(|number| format!("{base}-{number}"));
    for name in [base.clone(), placed].into_iter().chain(numbered) {
        let free = settings.agent(&name).is_none() && !is_taken(vault, settings, &name)?;
        if free && ai_files::is_agent_name(&name) {
            return Ok(name);
        }
    }
    Err(Error::Name)
}

/// An agent that is connected on purpose, or again: it is on, whatever
/// happened to it before. Returns the name it got.
pub fn connect(
    vault: &Vault,
    registry: &Registry,
    mut agent: Agent,
    place: Option<&str>,
    device: Option<&str>,
) -> Result<String, Error> {
    let device = device
        .map(|key| trust::device_id(key).map(|id| (id, key)))
        .transpose()?;
    registry.change(|settings| {
        if let Some(place) = place.map(str::trim).filter(|place| !place.is_empty()) {
            settings.place = place.to_owned();
        }
        let wanted = agent.name.clone();
        let known = settings.agent(&wanted).map(|known| known.name.clone());
        let name = match known {
            Some(known) if !is_taken(vault, settings, &known)? => known,
            // Connected here and elsewhere before either knew of the other.
            Some(known) => {
                let name = free_name(vault, settings, &wanted)?;
                settings.agents.retain(|other| other.name != known);
                name
            }
            None => free_name(vault, settings, &wanted)?,
        };
        agent.client = if name == wanted {
            String::new()
        } else {
            wanted.clone()
        };
        agent.name.clone_from(&name);
        agent.seen = now_ms();
        // Read again as new: what a switch said before does not hold.
        agent.published = false;
        if agent.folder.as_os_str().is_empty() && !agent.program.is_empty() {
            agent.folder = registry.work_folder(&name);
            fs::create_dir_all(&agent.folder)?;
        }
        settings.agents.retain(|other| other.name != name);
        settings.removed.remove(&name);
        settings.removed.remove(&wanted);
        settings.agents.push(agent);
        if let Some((id, key)) = device {
            settings.revoked.remove(&id);
            settings.devices.insert(
                id,
                Device {
                    key: key.to_owned(),
                    name: String::new(),
                },
            );
        }
        Ok(name)
    })
}

/// A client uses the server: puts it on the list the first time, and says
/// that it is here. `Err` in the inner result: it was cut off.
pub fn contact(
    vault: &Vault,
    registry: &Registry,
    client: &str,
    label: &str,
    write: bool,
) -> Result<Result<String, Refusal>, Error> {
    let settings = registry.read()?;
    if settings.removed.contains(client) {
        return Ok(Err(Refusal::Removed));
    }
    let name = match settings.agent(client) {
        Some(agent)
            if agent.write == (write && !agent.read_only) && now_ms() - agent.seen < SEEN_HERE =>
        {
            agent.name.clone()
        }
        _ => registry.change(|settings| {
            if let Some(agent) = settings.agents.iter_mut().find(|agent| agent.is(client)) {
                if agent.on {
                    agent.seen = now_ms();
                    agent.write = write && !agent.read_only;
                }
                return Ok(agent.name.clone());
            }
            let name = free_name(vault, settings, client)?;
            settings.agents.push(Agent {
                label: label.chars().take(60).collect(),
                write,
                seen: now_ms(),
                client: if name == client {
                    String::new()
                } else {
                    client.to_owned()
                },
                ..Agent::new(&name)
            });
            Ok(name)
        })?,
    };
    Ok(allowed(vault, registry, &name)?.map(|()| name))
}

/// Whether the agent may use the vault now.
pub fn allowed(
    vault: &Vault,
    registry: &Registry,
    name: &str,
) -> Result<Result<(), Refusal>, Error> {
    let settings = registry.read()?;
    let Some(agent) = settings.agent(name) else {
        return Ok(Err(Refusal::Removed));
    };
    if !agent.on {
        return Ok(Err(Refusal::Off));
    }
    if is_taken(vault, &settings, &agent.name)? {
        return Ok(Err(Refusal::Taken));
    }
    if agent.published {
        match switch(vault, &agent.name)? {
            Some((switch, _)) if switch.gone => return Ok(Err(Refusal::Removed)),
            Some((switch, _)) if switch.off => return Ok(Err(Refusal::Off)),
            _ => {}
        }
        if card(vault, &agent.name)?.is_none() {
            return Ok(Err(Refusal::Removed));
        }
    }
    Ok(Ok(()))
}

/// Takes an agent off this computer's list. Its conversations stay.
pub(crate) fn forget(registry: &Registry, name: &str) -> Result<(), Error> {
    registry.change(|settings| {
        for agent in settings.agents.iter().filter(|agent| agent.name == name) {
            settings.removed.insert(agent.name.clone());
            if !agent.client.is_empty() {
                settings.removed.insert(agent.client.clone());
            }
        }
        settings.agents.retain(|agent| agent.name != name);
        Ok(())
    })
}

/// Moves an agent's card and switch to the vault's trash, if they are this
/// computer's.
pub(crate) fn clear(vault: &Vault, runner: &str, name: &str) -> Result<bool, Error> {
    let Some((card, revision)) = card(vault, name)? else {
        return Ok(false);
    };
    if card.runner != runner {
        return Ok(false);
    }
    if let (Some(path), Some((_, revision))) = (ai_files::switch_path(name), switch(vault, name)?) {
        vault.trash_ai_file(&path, Some(revision))?;
    }
    if let Some(path) = ai_files::agent_path(name) {
        vault.trash_ai_file(&path, Some(revision))?;
    }
    Ok(true)
}

/// Who publishes: the process that starts the agents, or one that does not.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Publisher {
    /// It can start programs, or is one that never can (a sandbox).
    /// It says again that they are here when that is `seen` old.
    Runner { starts: bool, seen: Duration },
    /// The runner is closing.
    Closing { starts: bool },
    /// An agent's own server: what only the runner knows stays as it was.
    Client,
}

/// Brings the vault up to date with this computer's list: a card for every
/// agent, and what other devices took away. Returns whether it wrote.
pub fn publish(vault: &Vault, registry: &Registry, by: Publisher) -> Result<bool, Error> {
    let settings = registry.read()?;
    if settings.agents.is_empty() {
        return Ok(false);
    }
    let knows: Vec<String> = trust::known(vault, registry)?.into_keys().collect();
    let mut wrote = false;
    for agent in &settings.agents {
        match publish_one(vault, registry, &settings, agent, &knows, by) {
            Ok(changed) => wrote |= changed,
            // Connected again on this computer outside the sandbox: that one
            // can be started, so it takes the place of this one.
            Err(Error::Taken(place))
                if place == settings.place
                    && matches!(
                        by,
                        Publisher::Runner { starts: false, .. }
                            | Publisher::Closing { starts: false }
                    ) =>
            {
                forget(registry, &agent.name)?;
            }
            // The app shows it; said here it would be said every round.
            Err(Error::Taken(_)) => {}
            // One damaged file must not hide the others.
            Err(error) => eprintln!("agents: {}: {error}", agent.name),
        }
    }
    Ok(wrote)
}

fn publish_one(
    vault: &Vault,
    registry: &Registry,
    settings: &Settings,
    agent: &Agent,
    knows: &[String],
    by: Publisher,
) -> Result<bool, Error> {
    let old = card(vault, &agent.name)?;
    if let Some((card, _)) = &old
        && !card.runner.is_empty()
        && card.runner != settings.runner
    {
        return Err(Error::Taken(card.place.clone()));
    }
    let switch = switch(vault, &agent.name)?;
    if agent.published {
        let gone = switch.as_ref().is_some_and(|(switch, _)| switch.gone);
        if old.is_none() || gone {
            // Removed on another device; only connecting again brings it back.
            forget(registry, &agent.name)?;
            return clear(vault, &settings.runner, &agent.name);
        }
    } else {
        before_first(vault, registry, agent)?;
        if let (Some((_, revision)), Some(path)) = (switch, ai_files::switch_path(&agent.name)) {
            vault.trash_ai_file(&path, Some(revision))?;
        }
    }
    let was = old
        .as_ref()
        .map(|(card, _)| card.clone())
        .unwrap_or_default();
    let starts = |can: bool| match (can && !agent.program.is_empty(), agent.auto) {
        (false, _) => Starts::Never,
        (true, false) => Starts::Off,
        (true, true) => Starts::On,
    };
    let (starts, closed) = match by {
        Publisher::Runner { starts: can, .. } => (starts(can), false),
        Publisher::Closing { starts: can } => (starts(can), true),
        Publisher::Client if agent.published => (was.starts, was.closed),
        Publisher::Client => (starts(true), !registry.is_run()),
    };
    let mut card = AgentCard {
        v: 1,
        label: if agent.label.is_empty() {
            agent.name.clone()
        } else {
            agent.label.clone()
        },
        place: settings.place.clone(),
        runner: settings.runner.clone(),
        seen: was.seen,
        starts,
        write: agent.write,
        off: !agent.on,
        closed,
        knows: knows.to_vec(),
    };
    let every = match by {
        Publisher::Runner { seen, .. } => seen,
        _ => SEEN_SYNCED,
    };
    let fresh = agent.seen - was.seen < i64::try_from(every.as_millis()).unwrap_or(i64::MAX);
    if old.is_some() && card == was && fresh && agent.published {
        return Ok(false);
    }
    card.seen = was.seen.max(agent.seen);
    let text = serde_json::to_string_pretty(&card).map_err(io::Error::from)?;
    let path = ai_files::agent_path(&agent.name).ok_or(Error::Name)?;
    vault.write_ai_file(&path, &text, old.map(|(_, revision)| revision))?;
    if !agent.published {
        registry.change(|settings| {
            if let Some(known) = settings.agents.iter_mut().find(|a| a.name == agent.name) {
                known.published = true;
            }
            Ok(())
        })?;
    }
    Ok(true)
}

/// The first time an agent is on the list, every message already in the
/// vault is marked as never to start it: a vault that arrives with messages
/// starts nothing.
fn before_first(vault: &Vault, registry: &Registry, agent: &Agent) -> Result<(), Error> {
    let mut before = BTreeSet::new();
    let mut unanswered = Vec::new();
    for (chat, events) in vault.agent_chats()? {
        for event in &events {
            if event.event.from == From::User && event.event.agent == agent.name {
                before.insert(format!("{chat}/{}", event.id));
            }
        }
        if let Some((last, State::Waiting)) = ai_files::state_of(&events)
            && last.event.agent == agent.name
        {
            unanswered.push((chat.clone(), last.id.clone()));
        }
    }
    registry.change_memory(|memory| {
        memory
            .handled
            .entry(agent.name.clone())
            .or_default()
            .extend(before);
        Ok(())
    })?;
    for (chat, message) in unanswered {
        write_reply(
            vault,
            &agent.name,
            &chat,
            &message,
            State::Failed,
            "This was sent before the agent was set up. Send it again to start it.",
        )?;
    }
    Ok(())
}

/// Writes an agent's own answer, given through the tools. A message has one
/// answer: what the runner works on, and what already has an end, is refused.
pub fn answer_by_itself(
    vault: &Vault,
    registry: &Registry,
    agent: &str,
    chat: &str,
    message: &str,
    state: State,
    text: &str,
) -> Result<Result<String, &'static str>, Error> {
    const ENDED: &str =
        "This message already has an answer. A new message from the user starts the next one.";
    const RUNS: &str = "Frostflake started an agent for this message and writes its answer itself: print the answer as your result instead.";
    let key = format!("{chat}/{message}");
    let taken = registry.change_memory(|memory| {
        // Read under the lock, so two answers cannot pass each other.
        let ended = vault.agent_chats()?.iter().any(|(id, events)| {
            id == chat
                && events.iter().any(|event| {
                    event.event.from == From::Agent
                        && event.event.re.as_deref() == Some(message)
                        && !matches!(event.event.state, Some(State::Working) | None)
                })
        });
        if ended {
            return Ok(Err(ENDED));
        }
        let handled = memory.handled.entry(agent.to_owned()).or_default();
        if handled.contains(&key) && !memory.taken.contains(&key) {
            return Ok(Err(RUNS));
        }
        // From here the runner leaves it alone.
        handled.insert(key.clone());
        memory.taken.insert(key);
        let id = write_reply(vault, agent, chat, message, state, text)?;
        remember(memory, vault, chat, &id);
        Ok(Ok(id))
    })?;
    Ok(taken)
}

pub(crate) fn remember(memory: &mut Memory, vault: &Vault, chat: &str, id: &str) {
    if let Some(path) = ai_files::event_path(chat, id)
        && let Ok(Some((_, revision))) = vault.read_ai_file(&path)
    {
        memory
            .wrote
            .insert(format!("{chat}/{id}"), revision.to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_client_calls_itself_becomes_a_name() {
        for (said, name) in [
            ("claude-code", "claude-code"),
            ("Codex MCP Client", "codex-mcp-client"),
            ("42 things", "things"),
            ("ÄÖ", "agent"),
            ("", "agent"),
        ] {
            assert_eq!(name_from(said), name);
        }
        assert!(ai_files::is_agent_name(&name_from(&"long name ".repeat(9))));
    }

    #[test]
    fn agents_follow_a_renamed_vault() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let (data, old, new) = (root.join("data"), root.join("Old"), root.join("New"));
        fs::create_dir(&old).unwrap();
        let before = Registry::of_vault(&data, &old);
        let work = before.work_folder("one");
        fs::create_dir_all(&work).unwrap();
        fs::write(work.join("kept"), "x").unwrap();
        before
            .change(|settings| {
                for (name, folder) in [
                    ("one", work.clone()),
                    ("two", old.join("Code")),
                    ("three", old.clone()),
                    ("four", root.join("Older")),
                ] {
                    let mut agent: Agent =
                        serde_json::from_value(serde_json::json!({ "name": name })).unwrap();
                    agent.folder = folder;
                    settings.agents.push(agent);
                }
                Ok(())
            })
            .unwrap();
        fs::rename(&old, &new).unwrap();
        Registry::follow(&data, &old, &new).unwrap();
        let now = Registry::of_vault(&data, &new);
        let folders: Vec<PathBuf> = now
            .read()
            .unwrap()
            .agents
            .into_iter()
            .map(|agent| agent.folder)
            .collect();
        assert_eq!(
            folders,
            [
                now.work_folder("one"),
                new.join("Code"),
                new.clone(),
                root.join("Older")
            ]
        );
        assert!(now.work_folder("one").join("kept").is_file());
        assert!(!before.path().exists());
    }
}
