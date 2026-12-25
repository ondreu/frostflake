//! Runs the user's own agents (Claude Code, Codex, a Hermes script) when a
//! message for them arrives in the vault, and writes their answers back.
//!
//! The desktop app runs this while it is open, and `pkm-mcp --agents` on an
//! always-on machine. Messages and answers are files in the vault
//! (`pkm_core::ai_files`), so they travel with whatever syncs it.
//!
//! What may start a program, in one place:
//!
//! - **The program and the folder come only from this computer's settings
//!   file**, outside the vault. Nothing in a vault can name or change them.
//! - A message starts work only as an event file in `.frostflake/chats/`,
//!   which the app writes when the user confirms it. Text in a note is never
//!   looked at here.
//! - Messages that were in the vault before the agent was set up here are
//!   never run: opening somebody else's vault starts nothing.
//! - Each message runs at most once on this computer. It is recorded before
//!   the program starts, so a restart or a restored file cannot repeat it.
//! - The message goes in on standard input, never as an argument, and the
//!   program gets none of Frostflake's own environment variables.
//!
//! Whoever can write to the vault's `.frostflake/chats/` can give the agent
//! work. The app says so where an agent is added.

use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use pkm_core::ai_files::{
    self, AgentCard, CHATS_FOLDER, Event, From, MAX_EVENT_TEXT, State, Stored,
};
use pkm_vault_fs::Vault;
use serde::{Deserialize, Serialize};

mod prompt;
mod run;

pub use prompt::{NEEDS_ANSWER, job_prompt, split_question};

/// How often an idle agent says that it is still there.
const SEEN_EVERY: Duration = Duration::from_secs(15 * 60);

/// One agent this computer runs.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Agent {
    /// As typed after a slash.
    pub name: String,
    #[serde(default)]
    pub label: String,
    pub program: String,
    /// Fixed arguments. The message itself is never one of them.
    #[serde(default)]
    pub args: Vec<String>,
    /// The folder it works in, with that folder's own settings.
    pub folder: PathBuf,
}

/// This computer's agents for one vault: a private file outside the vault.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Settings {
    /// What the user calls this computer.
    pub place: String,
    pub agents: Vec<Agent>,
}

/// What this computer already did; kept beside the settings.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Memory {
    runner: String,
    /// Agents set up here before, with the messages never to run (again).
    handled: BTreeMap<String, BTreeSet<String>>,
    /// Answers that came while the vault could not be written, oldest first.
    /// They are written once editing is allowed again.
    owed: Vec<Owed>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct Owed {
    agent: String,
    chat: String,
    message: String,
    state: State,
    text: String,
}

#[derive(Debug)]
pub enum Error {
    /// The name cannot be typed after a slash.
    Name,
    /// Another computer already answers to this name.
    Taken(String),
    Program,
    Folder,
    /// Editing this vault is off.
    ReadOnly,
    Vault(pkm_vault_fs::VaultError),
    Io(io::Error),
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Name => "invalid_agent_name",
            Self::Taken(_) => "agent_name_taken",
            Self::Program => "agent_program_missing",
            Self::Folder => "agent_folder_missing",
            Self::ReadOnly => "read_only",
            Self::Vault(error) => error.code(),
            Self::Io(_) => "agent_settings_failed",
        }
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Name => write!(
                f,
                "Use lowercase letters, digits and hyphens for the name, such as claude."
            ),
            Self::Taken(place) if place.is_empty() => {
                write!(f, "Another device already runs an agent with this name.")
            }
            Self::Taken(place) => write!(f, "{place} already runs an agent with this name."),
            Self::Program => write!(f, "The program was not found on this computer."),
            Self::Folder => write!(f, "That folder does not exist on this computer."),
            Self::ReadOnly => write!(f, "This vault is read-only. Nothing was changed."),
            Self::Vault(error) => write!(f, "{error}"),
            Self::Io(error) => write!(f, "The agent settings could not be saved: {error}"),
        }
    }
}

impl std::error::Error for Error {}

impl std::convert::From<pkm_vault_fs::VaultError> for Error {
    fn from(error: pkm_vault_fs::VaultError) -> Self {
        Self::Vault(error)
    }
}

impl std::convert::From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// How the service reaches its surroundings.
pub struct Hooks {
    /// Whether the vault may be written right now. Asked before every write;
    /// nothing is started while it says no.
    pub writable: Box<dyn Fn() -> bool + Send + Sync>,
    /// Called after each write, so sync takes it along at once.
    pub wrote: Box<dyn Fn() + Send + Sync>,
    pub poll: Duration,
    /// How often an idle agent's card says that it is still here.
    pub seen_every: Duration,
    /// Longest one piece of work may take.
    pub limit: Duration,
}

impl Default for Hooks {
    fn default() -> Self {
        Self {
            writable: Box::new(|| true),
            wrote: Box::new(|| {}),
            poll: Duration::from_secs(2),
            seen_every: SEEN_EVERY,
            limit: Duration::from_secs(4 * 60 * 60),
        }
    }
}

struct Running {
    /// `<chat>/<message>`.
    key: String,
    stop: Arc<AtomicBool>,
}

struct Inner {
    vault: Arc<Vault>,
    settings_path: PathBuf,
    hooks: Hooks,
    settings: Mutex<Settings>,
    memory: Mutex<Memory>,
    /// Agents still to be set up here: their vault was read-only so far.
    pending: Mutex<BTreeSet<String>>,
    /// Held while an agent is added, removed or its card is written, so a
    /// removed agent's card cannot come back.
    cards: Mutex<()>,
    /// Work in progress, by agent: one at a time each, because an agent works
    /// in one folder.
    running: Mutex<HashMap<String, Running>>,
    seen: Mutex<HashMap<String, Instant>>,
    closing: AtomicBool,
}

/// The running service. Dropping it stops the programs it started.
pub struct AgentService {
    inner: Arc<Inner>,
    wake: mpsc::Sender<()>,
    thread: Option<std::thread::JoinHandle<()>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_millis()).ok())
        .unwrap_or(0)
}

fn random() -> io::Result<String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|_| io::Error::other("no random numbers"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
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
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let staged = path.with_extension("staged");
    let mut options = fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&staged)?;
    file.write_all(&serde_json::to_vec_pretty(value)?)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&staged, path)
}

fn memory_path(settings: &Path) -> PathBuf {
    settings.with_extension("state.json")
}

impl AgentService {
    /// Starts answering for the agents in `settings` (a missing file: none).
    pub fn start(vault: Arc<Vault>, settings: PathBuf, hooks: Hooks) -> Result<Self, Error> {
        let loaded: Settings = read_json(&settings)?;
        let mut memory: Memory = read_json(&memory_path(&settings))?;
        if memory.runner.is_empty() {
            memory.runner = random()?;
        }
        let inner = Arc::new(Inner {
            vault,
            settings_path: settings,
            hooks,
            pending: Mutex::new(loaded.agents.iter().map(|a| a.name.clone()).collect()),
            settings: Mutex::new(loaded),
            memory: Mutex::new(memory),
            cards: Mutex::default(),
            running: Mutex::default(),
            seen: Mutex::default(),
            closing: AtomicBool::new(false),
        });
        inner.prepare();
        let (wake, woken) = mpsc::channel();
        let worker = Arc::clone(&inner);
        let thread = std::thread::Builder::new()
            .name("agents".into())
            .spawn(move || worker.run(&woken))?;
        Ok(Self {
            inner,
            wake,
            thread: Some(thread),
        })
    }

    pub fn settings(&self) -> Settings {
        lock(&self.inner.settings).clone()
    }

    /// Adds an agent, or changes the program or folder of one that runs here.
    pub fn add(&self, agent: Agent, place: &str) -> Result<(), Error> {
        if !ai_files::is_agent_name(&agent.name) {
            return Err(Error::Name);
        }
        if !agent.folder.is_dir() {
            return Err(Error::Folder);
        }
        run::find_program(&agent.program).ok_or(Error::Program)?;
        let _cards = lock(&self.inner.cards);
        self.inner.may_write()?;
        let mut next = self.settings();
        next.place = place.trim().to_owned();
        lock(&self.inner.settings).place.clone_from(&next.place);
        self.inner.set_up(&agent, true)?;
        next.agents.retain(|other| other.name != agent.name);
        lock(&self.inner.pending).remove(&agent.name);
        next.agents.push(agent);
        write_json(&self.inner.settings_path, &next)?;
        *lock(&self.inner.settings) = next;
        self.wake();
        Ok(())
    }

    /// Stops answering to `name`. Its conversations stay; its card goes to
    /// the vault's trash.
    pub fn remove(&self, name: &str) -> Result<(), Error> {
        let _cards = lock(&self.inner.cards);
        self.inner.may_write()?;
        let mut next = self.settings();
        next.agents.retain(|agent| agent.name != name);
        write_json(&self.inner.settings_path, &next)?;
        *lock(&self.inner.settings) = next;
        if let Some(running) = lock(&self.inner.running).get(name) {
            running.stop.store(true, Ordering::SeqCst);
        }
        if let Some(path) = ai_files::agent_path(name)
            && let Some((card, revision)) = self.inner.card(name)?
            && card.runner == lock(&self.inner.memory).runner
        {
            self.inner.vault.trash_ai_file(&path, Some(revision))?;
            (self.inner.hooks.wrote)();
        }
        Ok(())
    }

    /// Looks for new messages now instead of at the next poll.
    pub fn wake(&self) {
        let _ = self.wake.send(());
    }
}

impl Drop for AgentService {
    fn drop(&mut self) {
        self.inner.closing.store(true, Ordering::SeqCst);
        self.wake();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        // Each run notices, stops its program and writes that it stopped.
        let end = Instant::now() + Duration::from_secs(6);
        while !lock(&self.inner.running).is_empty() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Inner {
    fn may_write(&self) -> Result<(), Error> {
        if (self.hooks.writable)() {
            Ok(())
        } else {
            Err(Error::ReadOnly)
        }
    }

    /// Sets up the agents from the settings file, as soon as the vault may be
    /// written; until then they wait.
    fn prepare(&self) {
        let names = lock(&self.pending).clone();
        for name in names {
            let _cards = lock(&self.cards);
            let agent = lock(&self.settings)
                .agents
                .iter()
                .find(|agent| agent.name == name)
                .cloned();
            match agent.map(|agent| self.set_up(&agent, false)) {
                Some(Err(Error::ReadOnly)) => return,
                Some(Err(error)) => eprintln!("agents: {name} does not run here: {error}"),
                Some(Ok(())) | None => {}
            }
            lock(&self.pending).remove(&name);
        }
    }

    fn card(&self, name: &str) -> Result<Option<(AgentCard, pkm_core::Revision)>, Error> {
        let path = ai_files::agent_path(name).ok_or(Error::Name)?;
        Ok(self
            .vault
            .read_ai_file(&path)?
            .map(|(text, revision)| (serde_json::from_str(&text).unwrap_or_default(), revision)))
    }

    /// Takes the name for this computer. The first time here, every message
    /// already in the vault is marked as never to be run.
    fn set_up(&self, agent: &Agent, asked: bool) -> Result<(), Error> {
        self.may_write()?;
        let card = self.card(&agent.name)?;
        let mut memory = lock(&self.memory);
        if let Some((card, _)) = &card
            && !card.runner.is_empty()
            && card.runner != memory.runner
        {
            return Err(Error::Taken(card.place.clone()));
        }
        let known = memory.handled.contains_key(&agent.name);
        if known && card.is_none() && !asked {
            // Removed on another device; only the user brings it back.
            return Ok(());
        }
        if !known || card.is_none() {
            let mut before = BTreeSet::new();
            let mut unanswered = Vec::new();
            for (chat, events) in self.vault.agent_chats()? {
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
            memory
                .handled
                .entry(agent.name.clone())
                .or_default()
                .extend(before);
            write_json(&memory_path(&self.settings_path), &*memory)?;
            drop(memory);
            let done = unanswered
                .iter()
                .try_for_each(|(chat, message)| {
                    self.reply(
                        &agent.name,
                        chat,
                        message,
                        State::Failed,
                        "This was sent before the agent was set up. Send it again to start it.",
                    )
                })
                .and_then(|()| self.say_seen(agent));
            if done.is_err() && !known {
                // Not set up after all: the next try starts from the beginning.
                let mut memory = lock(&self.memory);
                memory.handled.remove(&agent.name);
                write_json(&memory_path(&self.settings_path), &*memory)?;
            }
            return done;
        }
        drop(memory);
        self.say_seen(agent)
    }

    /// Says again that the agent is here, unless it was removed meanwhile.
    fn refresh(&self, name: &str) {
        let _cards = lock(&self.cards);
        let agent = lock(&self.settings)
            .agents
            .iter()
            .find(|agent| agent.name == name)
            .cloned();
        if let Some(agent) = agent
            && self.ours(name)
        {
            match self.say_seen(&agent) {
                Ok(()) | Err(Error::ReadOnly) => {}
                Err(error) => eprintln!("agents: {name}: {error}"),
            }
        }
    }

    /// Writes the agent's public card: who it is, where, and that it is here.
    fn say_seen(&self, agent: &Agent) -> Result<(), Error> {
        let path = ai_files::agent_path(&agent.name).ok_or(Error::Name)?;
        let old = self.card(&agent.name)?;
        let card = AgentCard {
            v: 1,
            label: if agent.label.is_empty() {
                agent.program.clone()
            } else {
                agent.label.clone()
            },
            place: lock(&self.settings).place.clone(),
            runner: lock(&self.memory).runner.clone(),
            seen: now_ms(),
        };
        let text = serde_json::to_string_pretty(&card).map_err(io::Error::from)?;
        self.may_write()?;
        self.vault
            .write_ai_file(&path, &text, old.map(|(_, revision)| revision))?;
        lock(&self.seen).insert(agent.name.clone(), Instant::now());
        (self.hooks.wrote)();
        Ok(())
    }

    /// Whether this computer still answers for the agent.
    fn ours(&self, name: &str) -> bool {
        matches!(self.card(name), Ok(Some((card, _))) if card.runner == lock(&self.memory).runner)
    }

    fn run(self: Arc<Self>, woken: &mpsc::Receiver<()>) {
        // Events never change, so each file is read once.
        let mut read: HashMap<String, Event> = HashMap::new();
        let mut first = true;
        while !self.closing.load(Ordering::SeqCst) {
            if (self.hooks.writable)() {
                self.prepare();
                self.pay_owed();
            }
            if (self.hooks.writable)()
                && lock(&self.pending).is_empty()
                && !lock(&self.settings).agents.is_empty()
            {
                match self.chats(&mut read) {
                    Ok(chats) => {
                        if std::mem::take(&mut first) {
                            self.close_interrupted(&chats);
                        }
                        self.look(&chats);
                    }
                    Err(error) => eprintln!("agents: the messages could not be read: {error}"),
                }
            }
            match woken.recv_timeout(self.hooks.poll) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        for running in lock(&self.running).values() {
            running.stop.store(true, Ordering::SeqCst);
        }
    }

    fn chats(&self, read: &mut HashMap<String, Event>) -> Result<Chats, Error> {
        let paths = self.vault.list_ai_files(CHATS_FOLDER)?;
        let mut chats: Chats = Vec::new();
        for path in &paths {
            if !read.contains_key(path) {
                let Ok(Some((text, _))) = self.vault.read_ai_file(path) else {
                    continue;
                };
                let Some(event) = ai_files::parse_event(&text) else {
                    continue;
                };
                read.insert(path.clone(), event);
            }
            let (Some((chat, id)), Some(event)) =
                (ai_files::split_event_path(path), read.get(path))
            else {
                continue;
            };
            let stored = Stored {
                id: id.to_owned(),
                event: event.clone(),
            };
            match chats.last_mut() {
                Some((last, events)) if last == chat => events.push(stored),
                _ => chats.push((chat.to_owned(), vec![stored])),
            }
        }
        if read.len() > paths.len() {
            let kept: BTreeSet<&String> = paths.iter().collect();
            read.retain(|path, _| kept.contains(path));
        }
        Ok(chats)
    }

    /// Work that was running when the app last closed did not finish.
    fn close_interrupted(&self, chats: &Chats) {
        // Bound first: in the loop's head the lock would be held throughout.
        let agents = lock(&self.settings).agents.clone();
        for agent in agents {
            if !self.ours(&agent.name) {
                continue;
            }
            for (chat, events) in chats {
                if let Some((message, State::Working)) = ai_files::state_of(events)
                    && message.event.agent == agent.name
                {
                    self.answer(
                        &agent.name,
                        chat,
                        &message.id,
                        State::Failed,
                        "Frostflake closed before the agent finished. Send it again to start over.",
                    );
                }
            }
        }
    }

    fn look(self: &Arc<Self>, chats: &Chats) {
        // Bound first: in the loop's head the lock would be held throughout.
        let agents = lock(&self.settings).agents.clone();
        for agent in agents {
            let running = lock(&self.running)
                .get(&agent.name)
                .map(|running| (running.key.clone(), Arc::clone(&running.stop)));
            if let Some((key, stop)) = running {
                if let Some((chat, message)) = key.split_once('/')
                    && let Some((_, events)) = chats.iter().find(|(id, _)| id == chat)
                    && ai_files::stop_asked(events, message)
                {
                    stop.store(true, Ordering::SeqCst);
                }
                continue;
            }
            let next = chats.iter().find_map(|(chat, events)| {
                let (message, state) = ai_files::state_of(events)?;
                let key = format!("{chat}/{}", message.id);
                (state == State::Waiting
                    && message.event.agent == agent.name
                    && !lock(&self.memory)
                        .handled
                        .get(&agent.name)
                        .is_some_and(|done| done.contains(&key)))
                .then(|| (chat.clone(), message.clone(), events.clone(), key))
            });
            let stale = lock(&self.seen)
                .get(&agent.name)
                .is_some_and(|at| at.elapsed() >= self.hooks.seen_every);
            if (next.is_some() || stale) && !self.ours(&agent.name) {
                continue;
            }
            if stale {
                self.refresh(&agent.name);
            }
            if let Some((chat, message, events, key)) = next {
                self.begin(agent, chat, message, events, key);
            }
        }
    }

    fn begin(
        self: &Arc<Self>,
        agent: Agent,
        chat: String,
        message: Stored,
        events: Vec<Stored>,
        key: String,
    ) {
        if self.may_write().is_err() {
            return;
        }
        {
            // Recorded first: if this cannot be kept, nothing starts.
            let mut memory = lock(&self.memory);
            let mut next = memory.clone();
            next.handled
                .entry(agent.name.clone())
                .or_default()
                .insert(key.clone());
            if let Err(error) = write_json(&memory_path(&self.settings_path), &next) {
                eprintln!("agents: nothing was started, the record cannot be kept: {error}");
                return;
            }
            *memory = next;
        }
        let stop = Arc::new(AtomicBool::new(false));
        lock(&self.running).insert(
            agent.name.clone(),
            Running {
                key,
                stop: Arc::clone(&stop),
            },
        );
        // Removed since this round began: `remove` found nothing to stop.
        if !lock(&self.settings)
            .agents
            .iter()
            .any(|other| other.name == agent.name)
        {
            lock(&self.running).remove(&agent.name);
            return;
        }
        let service = Arc::clone(self);
        std::thread::spawn(move || {
            service.answer(&agent.name, &chat, &message.id, State::Working, "");
            let outcome = run::run(
                &agent,
                &job_prompt(&agent.name, &message, &events),
                &stop,
                service.hooks.limit,
            );
            let (state, text) = match outcome {
                run::Outcome::Answered(text) => {
                    let (text, question) = split_question(&text);
                    match question {
                        Some(question) if text.is_empty() => (State::NeedsYou, question),
                        Some(question) => (State::NeedsYou, format!("{text}\n\n{question}")),
                        None if text.is_empty() => {
                            (State::Done, "Done, without a message.".to_owned())
                        }
                        None => (State::Done, text),
                    }
                }
                run::Outcome::Stopped => (State::Stopped, "Stopped.".to_owned()),
                run::Outcome::Failed(text) => (State::Failed, text),
            };
            service.answer(&agent.name, &chat, &message.id, state, &text);
            service.refresh(&agent.name);
            lock(&service.running).remove(&agent.name);
        });
    }

    /// Adds one agent event to the conversation. While the vault is read-only
    /// it is kept on this computer instead, and written later: a lost answer
    /// is work the user cannot see.
    fn answer(&self, agent: &str, chat: &str, message: &str, state: State, text: &str) {
        if !matches!(
            self.reply(agent, chat, message, state, text),
            Err(Error::ReadOnly)
        ) {
            return;
        }
        let mut memory = lock(&self.memory);
        memory.owed.push(Owed {
            agent: agent.to_owned(),
            chat: chat.to_owned(),
            message: message.to_owned(),
            state,
            text: text.to_owned(),
        });
        if let Err(error) = write_json(&memory_path(&self.settings_path), &*memory) {
            eprintln!("agents: an answer is kept only until Frostflake closes: {error}");
        }
    }

    /// Writes the answers that waited for editing to be allowed.
    fn pay_owed(&self) {
        loop {
            // Only this thread takes from the front; others add at the end.
            let Some(owed) = lock(&self.memory).owed.first().cloned() else {
                return;
            };
            if let Err(Error::ReadOnly) = self.reply(
                &owed.agent,
                &owed.chat,
                &owed.message,
                owed.state,
                &owed.text,
            ) {
                return;
            }
            let mut memory = lock(&self.memory);
            memory.owed.remove(0);
            if let Err(error) = write_json(&memory_path(&self.settings_path), &*memory) {
                eprintln!("agents: the record cannot be kept: {error}");
            }
        }
    }

    /// Writes one agent event, trying again when the disk refuses. Fails only
    /// with `ReadOnly`; another failure is logged.
    fn reply(
        &self,
        agent: &str,
        chat: &str,
        message: &str,
        state: State,
        text: &str,
    ) -> Result<(), Error> {
        for attempt in 0..5u64 {
            self.may_write()?;
            match write_reply(&self.vault, agent, chat, message, state, text) {
                Ok(_) => {
                    (self.hooks.wrote)();
                    return Ok(());
                }
                Err(error) => eprintln!("agents: an answer was not saved: {error}"),
            }
            std::thread::sleep(Duration::from_millis(200 * (attempt + 1)));
        }
        Ok(())
    }
}

/// Marks an agent that answers through the MCP tools as seen now. An agent a
/// computer runs is left alone: its own computer says when it is there.
pub fn seen(vault: &Vault, agent: &str) -> Result<(), Error> {
    let path = ai_files::agent_path(agent).ok_or(Error::Name)?;
    let Some((text, revision)) = vault.read_ai_file(&path)? else {
        return Ok(());
    };
    let mut card: AgentCard = serde_json::from_str(&text).unwrap_or_default();
    if !card.runner.is_empty() || now_ms() - card.seen < 60_000 {
        return Ok(());
    }
    card.v = 1;
    card.seen = now_ms();
    let text = serde_json::to_string_pretty(&card).map_err(io::Error::from)?;
    vault.write_ai_file(&path, &text, Some(revision))?;
    Ok(())
}

type Chats = Vec<(String, Vec<Stored>)>;

/// Writes one agent event answering `message`, and returns its ID. Also used
/// by the MCP tool an agent calls to answer by itself.
pub fn write_reply(
    vault: &Vault,
    agent: &str,
    chat: &str,
    message: &str,
    state: State,
    text: &str,
) -> Result<String, Error> {
    let at = now_ms();
    let id = ai_files::event_id(at, &random()?);
    let path = ai_files::event_path(chat, &id).ok_or(Error::Name)?;
    let mut end = text.len().min(MAX_EVENT_TEXT);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut text = text[..end].to_owned();
    if end == MAX_EVENT_TEXT {
        text.push_str("\n\n[…cut: the answer was longer]");
    }
    let event = Event {
        v: 1,
        at,
        from: From::Agent,
        agent: agent.to_owned(),
        text,
        re: Some(message.to_owned()),
        state: Some(state),
        stop: false,
        note: None,
    };
    let text = serde_json::to_string_pretty(&event).map_err(io::Error::from)?;
    vault.write_ai_file(&path, &text, None)?;
    Ok(id)
}
