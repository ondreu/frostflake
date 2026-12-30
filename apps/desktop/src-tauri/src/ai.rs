//! The AI workspace's native side: its files in the vault, the agents this
//! computer runs, and reading a web page for research.

use std::{io::Read, net::IpAddr, sync::Arc, time::Duration};

use pkm_agents::{Agent, AgentService, Device};
#[cfg(not(target_os = "android"))]
use pkm_agents::{Hooks, Registry};
use pkm_core::Revision;
use serde::Serialize;
use ureq::{
    http::Uri,
    unversioned::{
        resolver::{DefaultResolver, ResolvedSocketAddrs, Resolver},
        transport::{DefaultConnector, NextTimeout},
    },
};

use crate::{CommandError, Open, Session, failed, require_writable, vault_task, worker_failed};

#[derive(Serialize)]
pub struct AiFile {
    text: String,
    revision: String,
}

/// The files in one of the AI folders (skills, chats, agents), sorted.
#[tauri::command]
pub async fn ai_files_list(
    session: tauri::State<'_, Session>,
    folder: String,
) -> Result<Vec<String>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || vault.list_ai_files(&folder)).await
}

/// Several AI files at once; `null` for one that is gone or cannot be read.
#[tauri::command]
pub async fn ai_files_read(
    session: tauri::State<'_, Session>,
    paths: Vec<String>,
) -> Result<Vec<Option<AiFile>>, CommandError> {
    let vault = Arc::clone(&session.current()?.vault);
    vault_task(move || {
        Ok(vault
            .read_ai_files(&paths)?
            .into_iter()
            .map(|file| {
                file.map(|(text, revision)| AiFile {
                    text,
                    revision: revision.to_string(),
                })
            })
            .collect())
    })
    .await
}

fn revision(value: &str) -> Result<Revision, CommandError> {
    value
        .parse::<Revision>()
        .map_err(|error| failed("invalid_revision", error.to_string()))
}

/// Creates (`expected` null) or replaces one AI file; returns its revision.
#[tauri::command]
pub async fn ai_file_write(
    session: tauri::State<'_, Session>,
    path: String,
    text: String,
    expected: Option<String>,
) -> Result<String, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let expected = expected.as_deref().map(revision).transpose()?;
    let vault = Arc::clone(&open.vault);
    let written = vault_task(move || vault.write_ai_file(&path, &text, expected)).await?;
    open.wrote();
    open.wake_agents();
    Ok(written.to_string())
}

/// Moves one AI file to the vault's trash; returns where it went. `expected`
/// null is for a file that cannot be read.
#[tauri::command]
pub async fn ai_file_trash(
    session: tauri::State<'_, Session>,
    path: String,
    expected: Option<String>,
) -> Result<String, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    let expected = expected.as_deref().map(revision).transpose()?;
    let vault = Arc::clone(&open.vault);
    let trashed = vault_task(move || vault.trash_ai_file(&path, expected)).await?;
    open.wrote();
    Ok(trashed)
}

/// Starts the open vault's agents. Their list is shared with the MCP servers
/// that agents start for themselves (`pkm_mcp::run`), so it is found from the
/// vault's folder, not from this app's own settings.
#[cfg(not(target_os = "android"))]
pub fn start(open: &Arc<Open>) {
    let Some(data) = pkm_mcp::data_dir() else {
        return;
    };
    let registry = Registry::of_vault(&data, open.vault.root_path());
    let (writable, wrote) = (Arc::downgrade(open), Arc::downgrade(open));
    let hooks = Hooks {
        writable: Box::new(move || writable.upgrade().is_some_and(|open| open.allow_write())),
        wrote: Box::new(move || {
            if let Some(open) = wrote.upgrade() {
                open.wrote();
            }
        }),
        starts: !crate::sandbox::flatpak(),
        ..Hooks::default()
    };
    match AgentService::start(Arc::clone(&open.vault), registry.path().to_owned(), hooks) {
        Ok(service) => open.set_agents(service),
        Err(error) => log_line!("agents: not started: {error}"),
    }
}

#[cfg(target_os = "android")]
pub fn start(_: &Arc<Open>) {}

fn unavailable() -> CommandError {
    failed(
        "agents_unavailable",
        "The agents of this computer cannot be read.",
    )
}

/// What this computer knows of its agents, for the settings page.
#[derive(Serialize)]
pub struct LocalAgents {
    place: String,
    runner: String,
    /// Whether this app can start programs of the computer.
    starts: bool,
    agents: Vec<Agent>,
    devices: std::collections::BTreeMap<String, Device>,
}

/// The agents connected on this computer for the open vault.
#[tauri::command]
pub async fn local_agents(session: tauri::State<'_, Session>) -> Result<LocalAgents, CommandError> {
    let open = session.current()?;
    on_agents("local_agents", open, |service| {
        let settings = service.settings();
        Ok(LocalAgents {
            place: if settings.place.is_empty() {
                pkm_agents::host_name()
            } else {
                settings.place
            },
            runner: settings.runner,
            starts: !crate::sandbox::flatpak(),
            agents: settings.agents,
            devices: service.devices()?,
        })
    })
    .await
}

/// Runs `with` on the open vault's agents, away from the window's thread.
async fn on_agents<T: Send + 'static>(
    what: &'static str,
    open: Arc<Open>,
    with: impl FnOnce(&AgentService) -> Result<T, pkm_agents::Error> + Send + 'static,
) -> Result<T, CommandError> {
    crate::busy::spawn_blocking(move || {
        open.agents(with)
            .ok_or_else(unavailable)?
            .map_err(|error| failed(error.code(), error.to_string()))
    })
    .await
    .map_err(|error| worker_failed(what, &error))?
}

/// Cuts an agent of this computer off or lets it back in, and whether
/// messages start it. Works while editing is off, too.
#[tauri::command]
pub async fn set_local_agent(
    session: tauri::State<'_, Session>,
    name: String,
    on: Option<bool>,
    auto: Option<bool>,
) -> Result<(), CommandError> {
    let open = session.current()?;
    on_agents("agent_set", open, move |service| {
        service.set(&name, on, auto)
    })
    .await
}

/// Lets messages signed with this public key start agents here: the key of
/// this app's own window, or of a device the user confirmed. Returns its ID.
#[tauri::command]
pub async fn know_device(
    session: tauri::State<'_, Session>,
    key: String,
    name: String,
) -> Result<String, CommandError> {
    let open = session.current()?;
    on_agents("device_add", open, move |service| {
        service.know_device(&key, &name)
    })
    .await
}

#[tauri::command]
pub async fn forget_device(
    session: tauri::State<'_, Session>,
    id: String,
) -> Result<(), CommandError> {
    let open = session.current()?;
    on_agents("device_forget", open, move |service| {
        service.forget_device(&id)
    })
    .await
}

/// Adds an agent, or changes one. The system asks outside the app's page, so
/// nothing shown in the page can choose what this computer runs.
#[tauri::command]
pub async fn add_local_agent(
    app: tauri::AppHandle,
    session: tauri::State<'_, Session>,
    agent: Agent,
    place: String,
) -> Result<bool, CommandError> {
    let open = session.current()?;
    require_writable(&open)?;
    if open.agents(|_| ()).is_none() {
        return Err(unavailable());
    }
    tauri::async_runtime::spawn_blocking(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
        let command = std::iter::once(agent.program.as_str())
            .chain(agent.args.iter().map(String::as_str))
            .collect::<Vec<_>>()
            .join(" ");
        let yes = app
            .dialog()
            .message(format!(
                "When you send {} a message, Frostflake runs\n\n{command}\n\nin {}\n\nwith your own account's rights.",
                agent.name,
                agent.folder.display()
            ))
            .title("Let this computer run the agent?")
            .buttons(MessageDialogButtons::OkCancelCustom(
                "Allow".into(),
                "Cancel".into(),
            ))
            .blocking_show();
        if !yes {
            return Ok(false);
        }
        open.agents(|service| service.add(agent, &place))
            .ok_or_else(unavailable)?
            .map_err(|error| failed(error.code(), error.to_string()))?;
        Ok(true)
    })
    .await
    .map_err(|error| worker_failed("agent_add", &error))?
}

#[tauri::command]
pub async fn remove_local_agent(
    session: tauri::State<'_, Session>,
    name: String,
) -> Result<(), CommandError> {
    let open = session.current()?;
    on_agents("agent_remove", open, move |service| service.remove(&name)).await
}

/// Largest page read, and how many redirects are followed.
const MAX_PAGE: u64 = 3 << 20;
const MAX_HOPS: usize = 5;

/// Whether an address is on the public internet. A page the AI reads must
/// not reach the user's own computer, router or network.
fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_broadcast()
                || ip.is_documentation()
                || ip.is_multicast()
                || a == 0
                || a >= 240
                || (a == 100 && (64..128).contains(&b))
                || (a == 192 && b == 0)
                || (a == 198 && (b == 18 || b == 19)))
        }
        IpAddr::V6(ip) => {
            if let Some(ip) = ip.to_ipv4() {
                return is_public(IpAddr::V4(ip));
            }
            let first = ip.segments()[0];
            // Global unicast only; not documentation, 6to4 or NAT64.
            (0x2000..0x4000).contains(&first)
                && first != 0x2002
                && !(first == 0x2001 && ip.segments()[1] == 0x0db8)
        }
    }
}

/// Refuses a name that resolves to an address off the public internet, at
/// the moment of connecting, so a name cannot change after a check.
#[derive(Debug, Default)]
struct PublicOnly(DefaultResolver);

impl Resolver for PublicOnly {
    fn resolve(
        &self,
        uri: &Uri,
        config: &ureq::config::Config,
        timeout: NextTimeout,
    ) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let found = self.0.resolve(uri, config, timeout)?;
        if found.iter().any(|address| !is_public(address.ip())) {
            return Err(ureq::Error::HostNotFound);
        }
        Ok(found)
    }
}

#[derive(Debug, Serialize)]
pub struct Page {
    url: String,
    html: String,
}

/// What an address answered in the end, with its body still to be read.
pub(crate) struct Answer {
    pub url: tauri::Url,
    pub response: ureq::http::Response<ureq::Body>,
}

impl Answer {
    pub fn status(&self) -> u16 {
        self.response.status().as_u16()
    }

    pub fn header(&self, name: &str) -> Option<String> {
        self.response
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned)
    }

    /// The first `limit` bytes of the body as text.
    pub fn text(&mut self, limit: u64) -> std::io::Result<String> {
        let mut bytes = Vec::new();
        self.response
            .body_mut()
            .as_reader()
            .take(limit)
            .read_to_end(&mut bytes)?;
        Ok(String::from_utf8_lossy(&bytes).into_owned())
    }
}

fn refused(message: &str) -> CommandError {
    failed("page_unavailable", message)
}

/// Asks one public web address, following where it sends on to. Without
/// cookies, and never an address on the user's own network.
pub(crate) fn ask(url: &str, wait: Duration) -> Result<Answer, CommandError> {
    let agent = ureq::Agent::with_parts(
        ureq::Agent::config_builder()
            .timeout_global(Some(wait))
            .max_redirects(0)
            .http_status_as_error(false)
            .proxy(None)
            .user_agent("Mozilla/5.0 (compatible; Frostflake)")
            .build(),
        DefaultConnector::default(),
        PublicOnly::default(),
    );
    let mut at = tauri::Url::parse(url).map_err(|_| refused("That is not a web address."))?;
    for _ in 0..=MAX_HOPS {
        if !matches!(at.scheme(), "http" | "https")
            || !at.username().is_empty()
            || at.password().is_some()
        {
            return Err(refused("That is not a web address."));
        }
        let response = agent
            .get(at.as_str())
            .header("accept", "text/html,text/plain;q=0.8")
            .call()
            .map_err(|_| refused("The page did not answer."))?;
        let answer = Answer { url: at, response };
        if (300..400).contains(&answer.status())
            && let Some(next) = answer.header("location")
        {
            at = answer
                .url
                .join(&next)
                .map_err(|_| refused("The page sent on to a bad address."))?;
            continue;
        }
        return Ok(answer);
    }
    Err(refused("The page kept sending on to other addresses."))
}

fn fetch(url: &str) -> Result<Page, CommandError> {
    let mut answer = ask(url, Duration::from_secs(20))?;
    let status = answer.status();
    if !(200..300).contains(&status) {
        return Err(refused(&format!("The page answered with {status}.")));
    }
    let kind = answer.header("content-type").unwrap_or_default();
    if !kind.starts_with("text/") && !kind.contains("xhtml") {
        return Err(refused("That address is not a web page with text."));
    }
    let html = answer
        .text(MAX_PAGE)
        .map_err(|_| refused("The page stopped answering."))?;
    Ok(Page {
        url: answer.url.to_string(),
        html,
    })
}

/// Reads one public web page as HTML, without cookies or scripts.
#[tauri::command]
pub async fn fetch_page(url: String) -> Result<Page, CommandError> {
    tauri::async_runtime::spawn_blocking(move || fetch(&url))
        .await
        .map_err(|error| worker_failed("fetch_page", &error))?
}

/// Used by [`crate::run_desktop`] when the app closes.
pub fn stop(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Some(open) = app.state::<Session>().get() {
        open.stop_agents();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_cannot_be_on_the_users_own_network() {
        for private in [
            "127.0.0.1",
            "10.1.2.3",
            "192.168.1.1",
            "172.16.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fe80::1",
            "fd00::1",
            "::ffff:192.168.1.1",
            "2002:c0a8:0101::1",
        ] {
            assert!(!is_public(private.parse().unwrap()), "{private}");
        }
        for public in ["93.184.216.34", "2606:4700::1111"] {
            assert!(is_public(public.parse().unwrap()), "{public}");
        }
        // The check holds where the connection is made.
        for url in [
            "http://127.0.0.1:9/",
            "http://localhost:9/",
            "http://[::1]:9/",
        ] {
            let error = fetch(url).unwrap_err();
            assert!(matches!(
                error,
                CommandError::Failed {
                    code: "page_unavailable",
                    ..
                }
            ));
        }
        assert!(fetch("file:///etc/passwd").is_err());
        assert!(fetch("https://user:pass@example.com/").is_err());
    }
}
