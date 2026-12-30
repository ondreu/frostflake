//! Who uses this server. Each client is one agent on this computer's list
//! (`pkm_agents::Registry`), and the user can cut it off there at any time,
//! so every call asks the list first.

use std::{
    env, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, PoisonError},
    time::{Duration, Instant},
};

use pkm_agents::{Publisher, Registry};
use pkm_vault_fs::{Vault, VaultError};
use rmcp::model::CallToolResult;
use serde_json::json;

/// How often a client's card in the vault is looked at.
const PUBLISH_EVERY: Duration = Duration::from_secs(20);

/// The user's data folder for Frostflake, as far as the environment tells.
pub fn data_dir() -> Option<PathBuf> {
    let dir = |name: &str| {
        env::var_os(name)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
    };
    dir("XDG_DATA_HOME")
        .map(|dir| dir.join("frostflake"))
        .or_else(|| dir("HOME").map(|dir| dir.join(".local/share/frostflake")))
        .or_else(|| dir("LOCALAPPDATA").map(|dir| dir.join("frostflake")))
}

/// The records behind an AI client's changes, in the user's data folder.
pub fn default_state(vault: &Path) -> io::Result<PathBuf> {
    let base = data_dir()
        .ok_or_else(|| io::Error::other("no data folder; name one with PKM_BATCH_STATE"))?;
    pkm_vault_fs::batch_state_dir(&base.join("mcp"), &pkm_vault_fs::vault_id(vault))
}

/// This computer's list for `vault`, or why there is none.
pub(crate) fn registry(vault: &Path) -> io::Result<Registry> {
    let given = env::var_os("XDG_DATA_HOME").is_some();
    let container = ["/.dockerenv", "/run/.containerenv"]
        .iter()
        .any(|file| Path::new(file).exists());
    if container && !given {
        // Gone with the container: each start would be a new device.
        return Err(io::Error::other(
            "in a container, set XDG_DATA_HOME to a folder that is kept",
        ));
    }
    let base = data_dir().ok_or_else(|| io::Error::other("no data folder"))?;
    let registry = Registry::of_vault(&base, vault);
    registry
        .change(|_| Ok(()))
        .map_err(|error| io::Error::other(error.to_string()))?;
    Ok(registry)
}

pub(crate) struct Identity {
    /// The whole vault: a card is written also for a client with few folders.
    pub vault: Arc<Vault>,
    pub registry: Registry,
    /// The name it was connected with. `None`: what it calls itself.
    pub given: Option<String>,
    pub write: bool,
    looked: Mutex<Option<Instant>>,
}

/// The agent behind a call, and whether its card was written just now.
pub(crate) struct Caller {
    pub name: String,
    /// Connected to read only, whatever this server was started with.
    pub read_only: bool,
    pub wrote: bool,
}

/// Without the list nobody can tell whether the caller was cut off.
pub(crate) fn no_list(error: &str) -> CallToolResult {
    refused(
        "agent_list_failed",
        &format!(
            "Frostflake cannot read which agents may use this vault, so nothing was done: {error}"
        ),
    )
}

/// The refusal of a tool that writes, for an agent that may only read.
pub(crate) fn only_reads() -> CallToolResult {
    refused(
        "agent_read_only",
        "The user connected this agent to read only. Nothing was changed. Tell the user; connecting it again in Settings, AI can allow changes.",
    )
}

fn refused(code: &str, message: &str) -> CallToolResult {
    CallToolResult::structured_error(json!({"error": code, "message": message}))
}

impl Identity {
    pub fn new(
        vault: &Vault,
        registry: Registry,
        given: Option<String>,
        write: bool,
    ) -> Result<Self, VaultError> {
        let mut vault = vault.view()?;
        vault.set_scopes(None, None)?;
        Ok(Self {
            vault: Arc::new(vault),
            registry,
            given,
            write,
            looked: Mutex::new(None),
        })
    }

    /// Who calls, or the refusal it gets. `said`: its own name and title.
    pub fn caller(&self, said: (&str, &str)) -> Result<Caller, CallToolResult> {
        let own = pkm_agents::name_from(said.0);
        let client = self.given.as_deref().unwrap_or(&own);
        let label = if said.1.is_empty() { client } else { said.1 };
        let name = match pkm_agents::contact(&self.vault, &self.registry, client, label, self.write)
        {
            Ok(Ok(name)) => name,
            Ok(Err(refusal)) => return Err(refused(refusal.code(), &refusal.to_string())),
            Err(error) => return Err(no_list(&error.to_string())),
        };
        let settings = self
            .registry
            .read()
            .map_err(|error| no_list(&error.to_string()))?;
        let read_only = settings.agent(&name).is_none_or(|agent| agent.read_only);
        let mut looked = self.looked.lock().unwrap_or_else(PoisonError::into_inner);
        let due = looked.is_none_or(|at| at.elapsed() >= PUBLISH_EVERY);
        let mut wrote = false;
        if self.write && due {
            *looked = Some(Instant::now());
            wrote = pkm_agents::publish(&self.vault, &self.registry, Publisher::Client)
                .unwrap_or_else(|error| {
                    eprintln!("pkm-mcp: the agent's card: {error}");
                    false
                });
        }
        Ok(Caller {
            name,
            read_only,
            wrote,
        })
    }
}
