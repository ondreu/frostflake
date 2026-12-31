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
//!   file**, outside the vault. Nothing in a vault can name or change them,
//!   and the folder is never in the vault: an agent takes orders from
//!   settings files in its folder, and those would sync.
//! - A message starts work only as an event file in `.frostflake/chats/`,
//!   which the app writes when the user sends it. Text in a note is never
//!   looked at here.
//! - The message is addressed to this installation and signed by a device
//!   this computer knows (`trust`). Other people who sync the vault can write
//!   files into it, and theirs start nothing.
//! - Messages that were in the vault before the agent was set up here are
//!   never run: opening somebody else's vault starts nothing.
//! - Each message runs at most once on this computer. It is recorded before
//!   the program starts, so a restart or a restored file cannot repeat it.
//! - The message goes in on standard input, never as an argument, and the
//!   program gets none of Frostflake's own environment variables.
//!
//! - Files in the vault can only take away: another device can cut an agent
//!   off or stop its work, and never turn on what is off here.

use std::{
    collections::{BTreeMap, HashMap},
    io,
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard, PoisonError,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use pkm_core::ai_files::{self, CHATS_FOLDER, Event, From, Live, MAX_EVENT_TEXT, State, Stored};
use pkm_vault_fs::Vault;

pub mod connect_command;
pub mod keeper;
mod prompt;
mod registry;
mod run;
mod stream;
mod trust;

pub use prompt::{NEEDS_ANSWER, job_prompt, split_question};
use registry::Owed;
pub use registry::{
    Agent, Device, Publisher, Refusal, Registry, Settings, allowed, answer_by_itself, connect,
    contact, host_name, name_from, publish,
};
pub use run::find_program;
pub use trust::{device_id, known as known_devices};

/// Whether `event`, as it is stored, was sent by a device known here.
pub fn is_from(known: &BTreeMap<String, Device>, chat: &str, event: &Stored) -> bool {
    trust::signer(chat, &event.id, &event.event).is_some_and(|id| known.contains_key(&id))
}

/// How often an idle agent says that it is still there.
const SEEN_EVERY: Duration = Duration::from_secs(15 * 60);

/// How often a part of an answer is written: soon at first, then less often,
/// because each time syncs.
const LIVE_EVERY: Duration = Duration::from_millis(1500);
const LIVE_LATER: Duration = Duration::from_secs(4);
/// Longest part shown while it is written; the answer itself is whole.
const MAX_LIVE: usize = 32 * 1024;

#[derive(Debug)]
pub enum Error {
    /// The name cannot be typed after a slash.
    Name,
    /// Another computer already answers to this name.
    Taken(String),
    Program,
    Folder,
    /// The folder is in the vault, where others can put settings into it.
    FolderInVault,
    /// Not a device's public key.
    Key,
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
            Self::FolderInVault => "agent_folder_in_vault",
            Self::Key => "invalid_device_key",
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
            Self::FolderInVault => write!(
                f,
                "Choose a folder outside the vault. An agent obeys settings files in its folder, and everybody who syncs the vault could change those."
            ),
            Self::Key => write!(
                f,
                "That is not the key of a device. Copy the whole instruction again."
            ),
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
    /// Whether this process may start programs. A sandboxed app may not.
    pub starts: bool,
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
            starts: true,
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
    registry: Registry,
    hooks: Hooks,
    /// Held while the list and the cards change, so a removed agent's card
    /// cannot come back.
    cards: Mutex<()>,
    /// Work in progress, by agent: one at a time each, because an agent works
    /// in one folder.
    running: Mutex<HashMap<String, Running>>,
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

impl AgentService {
    /// Starts answering for the agents in the file `settings` (a missing
    /// one: none). When another process on this computer already does, this
    /// one waits until that ends.
    pub fn start(vault: Arc<Vault>, settings: PathBuf, hooks: Hooks) -> Result<Self, Error> {
        let registry = Registry::at(settings);
        // A damaged file is said now, not at the first message.
        registry.read()?;
        registry.memory()?;
        let inner = Arc::new(Inner {
            vault,
            registry,
            hooks,
            cards: Mutex::default(),
            running: Mutex::default(),
            closing: AtomicBool::new(false),
        });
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
        self.inner.registry.read().unwrap_or_default()
    }

    /// Adds an agent, or changes the program or folder of one that runs here.
    pub fn add(&self, mut agent: Agent, place: &str) -> Result<(), Error> {
        if !ai_files::is_agent_name(&agent.name) {
            return Err(Error::Name);
        }
        check_program(&self.inner.vault, &agent)?;
        let _cards = lock(&self.inner.cards);
        self.inner.may_write()?;
        let runner = self.settings().runner;
        if let Some((card, _)) = registry::card(&self.inner.vault, &agent.name)?
            && !card.runner.is_empty()
            && card.runner != runner
        {
            return Err(Error::Taken(card.place));
        }
        self.inner.registry.change(|settings| {
            place.trim().clone_into(&mut settings.place);
            settings.removed.remove(&agent.name);
            match settings.agents.iter_mut().find(|a| a.name == agent.name) {
                Some(known) => {
                    known.label.clone_from(&agent.label);
                    known.program = std::mem::take(&mut agent.program);
                    known.args = std::mem::take(&mut agent.args);
                    known.folder = std::mem::take(&mut agent.folder);
                }
                None => {
                    agent.seen = now_ms();
                    agent.published = false;
                    settings.agents.push(agent);
                }
            }
            Ok(())
        })?;
        self.inner.publish()?;
        self.wake();
        Ok(())
    }

    /// Cuts an agent off or lets it back in, and whether messages start it.
    /// What was taken away on another device comes back with it, too.
    pub fn set(&self, name: &str, on: Option<bool>, auto: Option<bool>) -> Result<(), Error> {
        let _cards = lock(&self.inner.cards);
        self.inner.registry.change(|settings| {
            if let Some(agent) = settings.agents.iter_mut().find(|agent| agent.name == name) {
                agent.on = on.unwrap_or(agent.on);
                agent.auto = auto.unwrap_or(agent.auto);
            }
            Ok(())
        })?;
        if on == Some(false) {
            self.inner.stop(name);
        }
        if (self.inner.hooks.writable)() {
            if let Some((mut switch, revision)) = registry::switch(&self.inner.vault, name)?
                && let Some(path) = ai_files::switch_path(name)
                && !switch.gone
            {
                let was = switch;
                switch.off &= on != Some(true);
                switch.manual &= auto != Some(true);
                if switch != was {
                    let text = serde_json::to_string(&switch).map_err(io::Error::from)?;
                    self.inner
                        .vault
                        .write_ai_file(&path, &text, Some(revision))?;
                }
            }
            self.inner.publish()?;
        }
        self.wake();
        Ok(())
    }

    /// Stops answering to `name` and refuses it from now on. Its
    /// conversations stay; its card goes to the vault's trash.
    pub fn remove(&self, name: &str) -> Result<(), Error> {
        let _cards = lock(&self.inner.cards);
        registry::forget(&self.inner.registry, name)?;
        self.inner.stop(name);
        // While editing is off the card stays: this device refuses anyway.
        if (self.inner.hooks.writable)()
            && registry::clear(&self.inner.vault, &self.settings().runner, name)?
        {
            (self.inner.hooks.wrote)();
        }
        Ok(())
    }

    /// Lets messages of the device with this public key start agents here.
    /// Returns its ID.
    pub fn know_device(&self, key: &str, name: &str) -> Result<String, Error> {
        let id = device_id(key)?;
        let settings = self.inner.registry.read()?;
        if settings
            .devices
            .get(&id)
            .is_none_or(|known| known.name != name)
        {
            let device = Device {
                key: key.to_owned(),
                name: name.chars().take(60).collect(),
            };
            self.inner.registry.change(|settings| {
                settings.revoked.remove(&id);
                settings.devices.insert(id.clone(), device);
                Ok(())
            })?;
            self.wake();
        }
        Ok(id)
    }

    /// The devices whose messages start agents here, by ID.
    pub fn devices(&self) -> Result<BTreeMap<String, Device>, Error> {
        known_devices(&self.inner.vault, &self.inner.registry)
    }

    pub fn forget_device(&self, id: &str) -> Result<(), Error> {
        trust::forget_device(&self.inner.registry, id, None)?;
        self.wake();
        Ok(())
    }

    /// Whether an agent works on an answer now.
    pub fn is_busy(&self) -> bool {
        !lock(&self.inner.running).is_empty()
    }

    /// Looks for new messages now instead of at the next poll.
    pub fn wake(&self) {
        let _ = self.wake.send(());
    }
}

/// Whether this computer could run the agent as it is described.
pub fn check_program(vault: &Vault, agent: &Agent) -> Result<(), Error> {
    let folder = agent.folder.canonicalize().map_err(|_| Error::Folder)?;
    if !agent.folder.is_absolute() || !folder.is_dir() {
        return Err(Error::Folder);
    }
    let root = vault.root_path();
    if folder.starts_with(root.canonicalize().unwrap_or_else(|_| root.to_owned())) {
        return Err(Error::FolderInVault);
    }
    find_program(&agent.program).ok_or(Error::Program)?;
    Ok(())
}

impl Drop for AgentService {
    fn drop(&mut self) {
        self.inner.closing.store(true, Ordering::SeqCst);
        self.wake();
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Inner {
    /// A vault that was deleted, or is on a disk that is off, must not come
    /// back as a folder with nothing but an agent's card.
    fn there(&self) -> bool {
        self.vault.root_path().is_dir()
    }

    fn may_write(&self) -> Result<(), Error> {
        if !self.there() {
            return Err(io::Error::from(io::ErrorKind::NotFound).into());
        }
        if (self.hooks.writable)() {
            Ok(())
        } else {
            Err(Error::ReadOnly)
        }
    }

    fn publish(&self) -> Result<(), Error> {
        self.may_write()?;
        let by = if self.closing.load(Ordering::SeqCst) {
            Publisher::Closing {
                starts: self.hooks.starts,
            }
        } else {
            Publisher::Runner {
                starts: self.hooks.starts,
                seen: registry::SEEN_SYNCED.min(self.hooks.seen_every),
            }
        };
        if publish(&self.vault, &self.registry, by)? {
            (self.hooks.wrote)();
        }
        Ok(())
    }

    fn stop(&self, name: &str) {
        if let Some(running) = lock(&self.running).get(name) {
            running.stop.store(true, Ordering::SeqCst);
        }
    }

    /// Whether the agent may use the vault, and whether messages start it.
    /// Anything that cannot be read takes both away.
    fn may(&self, name: &str) -> (bool, bool) {
        let Ok(settings) = self.registry.read() else {
            return (false, false);
        };
        let on = matches!(allowed(&self.vault, &self.registry, name), Ok(Ok(())));
        let auto = settings
            .agent(name)
            .is_some_and(|agent| agent.auto && agent.published && !agent.program.is_empty())
            && matches!(
                registry::switch(&self.vault, name),
                Ok(None | Some((ai_files::Switch { manual: false, .. }, _)))
            )
            // Another computer may have taken the name meanwhile.
            && matches!(registry::card(&self.vault, name), Ok(Some((card, _))) if card.runner == settings.runner);
        (on, on && auto && self.hooks.starts)
    }

    fn run(self: Arc<Self>, woken: &mpsc::Receiver<()>) {
        // Events never change, so each file is read once.
        let mut read: HashMap<String, Read> = HashMap::new();
        let mut mine = None;
        let mut first = true;
        let mut said = Instant::now();
        while !self.closing.load(Ordering::SeqCst) {
            let agents = self
                .registry
                .read()
                .map(|settings| settings.agents)
                .unwrap_or_default();
            if mine.is_none() && !agents.is_empty() {
                mine = self.registry.take_runner().unwrap_or_else(|error| {
                    eprintln!("agents: nothing starts here: {error}");
                    None
                });
            }
            if mine.is_some() && !agents.is_empty() && (self.hooks.writable)() && self.there() {
                if first || said.elapsed() >= self.hooks.seen_every {
                    said = Instant::now();
                    self.say_seen();
                }
                self.look(&mut read, std::mem::take(&mut first));
            }
            match woken.recv_timeout(self.hooks.poll) {
                Ok(()) | Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
        for running in lock(&self.running).values() {
            running.stop.store(true, Ordering::SeqCst);
        }
        // Each run notices, stops its program and writes that it stopped.
        let end = Instant::now() + Duration::from_secs(6);
        while !lock(&self.running).is_empty() && Instant::now() < end {
            std::thread::sleep(Duration::from_millis(20));
        }
        if mine.is_some() && (self.hooks.writable)() && self.there() {
            let _cards = lock(&self.cards);
            if let Err(error) = self.publish() {
                eprintln!("agents: {error}");
            }
        }
    }

    /// The agents this process can start are here as long as it is.
    fn say_seen(&self) {
        let done = self.registry.change(|settings| {
            for agent in &mut settings.agents {
                if !agent.program.is_empty() && self.hooks.starts {
                    agent.seen = now_ms();
                }
            }
            Ok(())
        });
        if let Err(error) = done {
            eprintln!("agents: {error}");
        }
    }

    /// One round: the list, what waited, and new messages.
    fn look(self: &Arc<Self>, read: &mut HashMap<String, Read>, first: bool) {
        let ready = {
            let _cards = lock(&self.cards);
            trust::take_back(&self.vault, &self.registry).and_then(|()| self.publish())
        };
        if let Err(error) = ready {
            eprintln!("agents: the list could not be brought up to date: {error}");
            return;
        }
        self.pay_owed();
        let chats = self.chats(read);
        let known = known_devices(&self.vault, &self.registry);
        let (Ok(chats), Ok(known), Ok(settings), Ok(memory)) =
            (chats, known, self.registry.read(), self.registry.memory())
        else {
            eprintln!("agents: the messages could not be read");
            return;
        };
        let mine = Mine {
            runner: &settings.runner,
            known: &known,
            memory: &memory,
        };
        if first {
            self.close_interrupted(&settings, &chats, &mine);
        }
        // Removed on another device while it worked.
        for (name, running) in lock(&self.running).iter() {
            if settings.agent(name).is_none() {
                running.stop.store(true, Ordering::SeqCst);
            }
        }
        for agent in &settings.agents {
            self.look_for(agent, &chats, &mine);
        }
    }

    fn chats(&self, read: &mut HashMap<String, Read>) -> Result<Chats, Error> {
        let paths = self.vault.list_ai_files(CHATS_FOLDER)?;
        let mut chats: Chats = Vec::new();
        for path in &paths {
            let Some((chat, id)) = ai_files::split_event_path(path) else {
                continue;
            };
            if !read.contains_key(path) {
                let Ok(Some((text, revision))) = self.vault.read_ai_file(path) else {
                    continue;
                };
                let Some(event) = ai_files::parse_event(&text) else {
                    continue;
                };
                let one = Read {
                    signer: trust::signer(chat, id, &event),
                    stored: Stored {
                        id: id.to_owned(),
                        event,
                    },
                    revision: revision.to_string(),
                };
                read.insert(path.clone(), one);
            }
            let Some(stored) = read.get(path).cloned() else {
                continue;
            };
            match chats.last_mut() {
                Some((last, events)) if last == chat => events.push(stored),
                _ => chats.push((chat.to_owned(), vec![stored])),
            }
        }
        if read.len() > paths.len() {
            let kept: std::collections::BTreeSet<&String> = paths.iter().collect();
            read.retain(|path, _| kept.contains(path));
        }
        Ok(chats)
    }

    /// Work that was running when the app last closed did not finish.
    fn close_interrupted(&self, settings: &Settings, chats: &Chats, mine: &Mine) {
        for agent in &settings.agents {
            for (chat, events) in chats {
                let events = mine.events(chat, events);
                let Some((message, state)) = ai_files::state_of(&events) else {
                    continue;
                };
                let key = format!("{chat}/{}", message.id);
                // Recorded, but closed before it could say that it works.
                let begun = state == State::Waiting && mine.has_handled(&agent.name, &key);
                if (begun || state == State::Working)
                    && message.event.agent == agent.name
                    && !mine.memory.taken.contains(&key)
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
            self.show(&agent.name, &Live::default());
        }
    }

    fn look_for(self: &Arc<Self>, agent: &Agent, chats: &Chats, mine: &Mine) {
        let (on, auto) = self.may(&agent.name);
        let running = lock(&self.running)
            .get(&agent.name)
            .map(|running| (running.key.clone(), Arc::clone(&running.stop)));
        if let Some((key, stop)) = running {
            let asked = key.split_once('/').is_some_and(|(chat, message)| {
                chats.iter().any(|(id, events)| {
                    let events: Vec<Stored> = events.iter().map(|e| e.stored.clone()).collect();
                    id == chat && ai_files::stop_asked(&events, message)
                })
            });
            if asked || !on {
                stop.store(true, Ordering::SeqCst);
            }
            return;
        }
        if !auto {
            return;
        }
        let next = chats.iter().find_map(|(chat, events)| {
            let events = mine.events(chat, events);
            let (message, state) = ai_files::state_of(&events)?;
            let key = format!("{chat}/{}", message.id);
            (state == State::Waiting
                && message.event.agent == agent.name
                && !mine.has_handled(&agent.name, &key))
            .then(|| (chat.clone(), message.clone(), events.clone(), key))
        });
        if let Some((chat, message, events, key)) = next {
            self.begin(agent.clone(), chat, message, events, key);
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
        // Recorded first: if this cannot be kept, nothing starts.
        let recorded = self.registry.change_memory(|memory| {
            Ok(memory
                .handled
                .entry(agent.name.clone())
                .or_default()
                .insert(key.clone()))
        });
        match recorded {
            Ok(true) => {}
            // The agent took it by itself since this round began.
            Ok(false) => return,
            Err(error) => {
                eprintln!("agents: nothing was started, the record cannot be kept: {error}");
                return;
            }
        }
        let stop = Arc::new(AtomicBool::new(false));
        lock(&self.running).insert(
            agent.name.clone(),
            Running {
                key,
                stop: Arc::clone(&stop),
            },
        );
        // Cut off since this round began: `stop` found nothing to stop.
        if !self.may(&agent.name).1 {
            stop.store(true, Ordering::SeqCst);
        }
        let service = Arc::clone(self);
        std::thread::spawn(move || {
            service.answer(&agent.name, &chat, &message.id, State::Working, "");
            let mut live = Live {
                v: 1,
                chat: chat.clone(),
                re: message.id.clone(),
                text: String::new(),
            };
            let began = Instant::now();
            let mut shown = Instant::now();
            let outcome = run::run(
                &agent,
                &job_prompt(&agent.name, &message, &events),
                &stop,
                service.hooks.limit,
                |so_far| {
                    let wait = if began.elapsed() < Duration::from_secs(60) {
                        LIVE_EVERY
                    } else {
                        LIVE_LATER
                    };
                    let text = last_part(&without_keys(so_far));
                    if text != live.text && shown.elapsed() >= wait {
                        live.text = text;
                        service.show(&agent.name, &live);
                        shown = Instant::now();
                    }
                },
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
            service.answer(&agent.name, &chat, &message.id, state, &without_keys(&text));
            if !live.text.is_empty() {
                service.show(&agent.name, &Live::default());
            }
            lock(&service.running).remove(&agent.name);
        });
    }

    /// Writes how far an answer is, for the devices that look at it. Only a
    /// picture of work under way: when it cannot be written, nothing is lost.
    fn show(&self, name: &str, live: &Live) {
        let Some(path) = ai_files::live_path(name) else {
            return;
        };
        let Ok(old) = self.vault.read_ai_file(&path) else {
            return;
        };
        if old.is_none() && live.text.is_empty() {
            return;
        }
        let Ok(text) = serde_json::to_string(live) else {
            return;
        };
        if old.as_ref().is_some_and(|(old, _)| *old == text) || self.may_write().is_err() {
            return;
        }
        if self
            .vault
            .write_ai_file(&path, &text, old.map(|(_, revision)| revision))
            .is_ok()
        {
            (self.hooks.wrote)();
        }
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
        let kept = self.registry.change_memory(|memory| {
            memory.owed.push(Owed {
                agent: agent.to_owned(),
                chat: chat.to_owned(),
                message: message.to_owned(),
                state,
                text: text.to_owned(),
            });
            Ok(())
        });
        if let Err(error) = kept {
            eprintln!("agents: an answer could not be kept: {error}");
        }
    }

    /// Writes the answers that waited for editing to be allowed.
    fn pay_owed(&self) {
        loop {
            // Only this thread takes from the front; others add at the end.
            let Some(owed) = self
                .registry
                .memory()
                .ok()
                .and_then(|memory| memory.owed.first().cloned())
            else {
                return;
            };
            // Written just before the app closed: only the record is behind.
            let written = self.vault.agent_chats().is_ok_and(|chats| {
                chats.iter().any(|(id, events)| {
                    *id == owed.chat
                        && events.iter().any(|event| {
                            event.event.from == ai_files::From::Agent
                                && event.event.re.as_deref() == Some(&owed.message)
                                && event.event.state == Some(owed.state)
                                && event.event.text == owed.text
                        })
                })
            });
            if !written
                && let Err(Error::ReadOnly) = self.reply(
                    &owed.agent,
                    &owed.chat,
                    &owed.message,
                    owed.state,
                    &owed.text,
                )
            {
                return;
            }
            let paid = self.registry.change_memory(|memory| {
                memory.owed.remove(0);
                Ok(())
            });
            if let Err(error) = paid {
                eprintln!("agents: the record cannot be kept: {error}");
                return;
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
                Ok(id) => {
                    let kept = self.registry.change_memory(|memory| {
                        registry::remember(memory, &self.vault, chat, &id);
                        Ok(())
                    });
                    if let Err(error) = kept {
                        eprintln!("agents: the record cannot be kept: {error}");
                    }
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

/// One event file as it was read, and the device that signed it.
#[derive(Clone)]
struct Read {
    stored: Stored,
    signer: Option<String>,
    revision: String,
}

type Chats = Vec<(String, Vec<Read>)>;

/// What this installation takes as said by the user or by its own agents.
struct Mine<'a> {
    runner: &'a str,
    known: &'a BTreeMap<String, Device>,
    memory: &'a registry::Memory,
}

impl Mine<'_> {
    fn has_handled(&self, agent: &str, key: &str) -> bool {
        self.memory
            .handled
            .get(agent)
            .is_some_and(|done| done.contains(key))
    }

    /// The messages known devices sent to this installation, and the answers
    /// written here. Anything else in the conversation may be by anybody who
    /// syncs the vault: it starts nothing and is not told to the agent.
    fn events(&self, chat: &str, events: &[Read]) -> Vec<Stored> {
        events
            .iter()
            .filter(|read| match read.stored.event.from {
                From::User => {
                    read.stored.event.to.as_deref() == Some(self.runner)
                        && read
                            .signer
                            .as_ref()
                            .is_some_and(|id| self.known.contains_key(id))
                }
                From::Agent => self
                    .memory
                    .wrote
                    .get(&format!("{chat}/{}", read.stored.id))
                    .is_some_and(|hash| *hash == read.revision),
            })
            .map(|read| read.stored.clone())
            .collect()
    }
}

/// The end of a long answer under way, from the start of a line.
fn last_part(text: &str) -> String {
    if text.len() <= MAX_LIVE {
        return text.to_owned();
    }
    let mut start = text.len() - MAX_LIVE;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    let part = &text[start..];
    format!(
        "…\n{}",
        part.split_once('\n').map_or(part, |(_, rest)| rest)
    )
}

/// An answer syncs to every device: what looks like an access key in it is
/// left out. A program that fails sometimes prints the one it used.
fn without_keys(text: &str) -> String {
    const STARTS: [&str; 9] = [
        "sk-",
        "ghp_",
        "gho_",
        "github_pat_",
        "glpat-",
        "xoxb-",
        "xoxp-",
        "AIza",
        "AKIA",
    ];
    let part_of = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '_');
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(first) = rest.chars().next() {
        let end = rest
            .find(|c| part_of(c) != part_of(first))
            .unwrap_or(rest.len());
        let word = &rest[..end];
        if word.len() >= 20
            && STARTS.iter().any(|start| word.starts_with(start))
            && word.bytes().any(|b| b.is_ascii_digit())
        {
            out.push_str("[key left out]");
        } else {
            out.push_str(word);
        }
        rest = &rest[end..];
    }
    out
}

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
        to: None,
        key: None,
        sig: None,
    };
    let text = serde_json::to_string_pretty(&event).map_err(io::Error::from)?;
    vault.write_ai_file(&path, &text, None)?;
    Ok(id)
}
