//! The AI workspace's files inside a vault: skills, agent conversations and
//! the agents that answer them. They live in six folders under
//! `.frostflake/`, so they sync with the notes and stay out of the Explorer.
//!
//! - `.frostflake/skills/<name>.md`: one saved instruction.
//! - `.frostflake/assistants/<id>.md`: an agent of the app's own chat: its
//!   name and its instructions.
//! - `.frostflake/connections/main.json` and `agent-<id>.json`: the provider,
//!   address and model, never a key. A device that gets one by sync asks its
//!   user before it sends anything to that address.
//! - `.frostflake/memory/<id>.md`: what that agent keeps between chats.
//! - `.frostflake/agents/<name>.json`: an outside agent's public card (its name,
//!   where it runs, when it was last seen). Never a program or a folder:
//!   those stay on the computer that runs it.
//! - `.frostflake/chats/<chat>/<event>.json`: one conversation with an agent,
//!   one file per event. An event is only ever created, never changed, so two
//!   devices writing at once cannot conflict.
//!
//! Everything here is pure. Hosts pass only paths this module accepts.

use serde::{Deserialize, Serialize};

pub const SKILLS_FOLDER: &str = ".frostflake/skills";
pub const CHATS_FOLDER: &str = ".frostflake/chats";
pub const AGENTS_FOLDER: &str = ".frostflake/agents";
pub const ASSISTANTS_FOLDER: &str = ".frostflake/assistants";
pub const MEMORY_FOLDER: &str = ".frostflake/memory";
pub const CONNECTIONS_FOLDER: &str = ".frostflake/connections";

/// Longest text one event keeps (a reply or a message), in bytes.
pub const MAX_EVENT_TEXT: usize = 256 * 1024;

/// Whether `path` names a file the AI workspace may read or write. Nothing
/// else under `.frostflake/` is reachable through the AI file operations.
pub fn is_ai_path(path: &str) -> bool {
    if let Some(name) = in_folder(path, SKILLS_FOLDER) {
        return name.strip_suffix(".md").is_some_and(is_skill_name);
    }
    if let Some(name) = in_folder(path, AGENTS_FOLDER) {
        return name.strip_suffix(".json").is_some_and(is_agent_name);
    }
    if let Some(name) = in_folder(path, CONNECTIONS_FOLDER) {
        return name.strip_suffix(".json").is_some_and(is_connection_name);
    }
    for folder in [ASSISTANTS_FOLDER, MEMORY_FOLDER] {
        if let Some(id) = in_folder(path, folder) {
            return id.strip_suffix(".md").is_some_and(is_agent_name);
        }
    }
    in_folder(path, CHATS_FOLDER)
        .and_then(|rest| rest.split_once('/'))
        .is_some_and(|(chat, event)| is_id(chat) && event.strip_suffix(".json").is_some_and(is_id))
}

/// Whether `folder` is one of the AI folders.
pub fn is_ai_folder(folder: &str) -> bool {
    [
        SKILLS_FOLDER,
        CHATS_FOLDER,
        AGENTS_FOLDER,
        ASSISTANTS_FOLDER,
        MEMORY_FOLDER,
        CONNECTIONS_FOLDER,
    ]
    .contains(&folder)
}

fn in_folder<'a>(path: &'a str, folder: &str) -> Option<&'a str> {
    path.strip_prefix(folder)?.strip_prefix('/')
}

/// A chat or event ID: lowercase letters, digits and hyphens.
pub fn is_id(id: &str) -> bool {
    (1..=80).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// An agent's name as it is typed after a slash: `claude`, `nas-helper`.
pub fn is_agent_name(name: &str) -> bool {
    name.len() <= 32 && is_id(name) && !name.starts_with('-') && !name.ends_with('-')
}

/// `main`, or `agent-` and the ID of an agent of the app's own chat.
pub fn is_connection_name(name: &str) -> bool {
    name == "main" || name.strip_prefix("agent-").is_some_and(is_agent_name)
}

/// A skill's name is its file name on every platform.
pub fn is_skill_name(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default();
    !name.is_empty()
        && name.chars().count() <= 80
        && name.trim() == name
        && !name.starts_with('.')
        && !name.ends_with('.')
        && !name
            .chars()
            .any(|c| c.is_control() || r#"/\:*?"<>|"#.contains(c))
        && !matches!(
            stem.to_ascii_uppercase().as_str(),
            "CON" | "PRN" | "AUX" | "NUL"
        )
        && !((stem.len() == 4)
            && (stem.to_ascii_uppercase().starts_with("COM")
                || stem.to_ascii_uppercase().starts_with("LPT"))
            && stem.as_bytes()[3].is_ascii_digit())
}

/// Who wrote an event.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum From {
    User,
    Agent,
}

/// Where a request stands.
#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// Nobody has picked it up yet.
    Waiting,
    Working,
    /// The agent asked something and waits for the answer.
    NeedsYou,
    Done,
    Failed,
    Stopped,
}

/// The note a request was written in, as it was when the user sent it.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct NoteCopy {
    pub path: String,
    pub source: String,
}

/// One file of a conversation.
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct Event {
    pub v: u32,
    /// Milliseconds since the epoch, on the writing device's clock.
    pub at: i64,
    pub from: From,
    /// The agent spoken to (user events) or speaking (agent events).
    pub agent: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub text: String,
    /// Agent events: the user message they answer. Stop: the one to stop.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub re: Option<String>,
    /// Agent events: where the request stands now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<State>,
    /// A user event that asks the agent to stop working on `re`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub stop: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<NoteCopy>,
}

/// An event with its ID (the file name without `.json`).
#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct Stored {
    pub id: String,
    #[serde(flatten)]
    pub event: Event,
}

impl Stored {
    fn is_message(&self) -> bool {
        self.event.from == From::User && !self.event.stop
    }
}

/// `<milliseconds, 13 digits>-<random>`: sorted names are in time order.
pub fn event_id(at: i64, random: &str) -> String {
    format!("{:013}-{random}", at.max(0))
}

pub fn event_path(chat: &str, id: &str) -> Option<String> {
    (is_id(chat) && is_id(id)).then(|| format!("{CHATS_FOLDER}/{chat}/{id}.json"))
}

pub fn agent_path(name: &str) -> Option<String> {
    is_agent_name(name).then(|| format!("{AGENTS_FOLDER}/{name}.json"))
}

/// The chat and event ID in an event's path.
pub fn split_event_path(path: &str) -> Option<(&str, &str)> {
    let (chat, event) = in_folder(path, CHATS_FOLDER)?.split_once('/')?;
    let id = event.strip_suffix(".json")?;
    (is_id(chat) && is_id(id)).then_some((chat, id))
}

/// Reads one event; `None` for a file that is not one (a damaged or newer
/// file is skipped, never guessed at).
pub fn parse_event(text: &str) -> Option<Event> {
    let event: Event = serde_json::from_str(text).ok()?;
    (event.v == 1 && is_agent_name(&event.agent)).then_some(event)
}

/// Where the last request of a conversation stands. Agent events count only
/// when they answer that request by ID, so a clock that runs behind cannot
/// hide a reply. `events` are in name order.
pub fn state_of(events: &[Stored]) -> Option<(&Stored, State)> {
    let last = events.iter().rev().find(|event| event.is_message())?;
    let answers = || {
        events
            .iter()
            .filter(|event| event.event.re.as_deref() == Some(last.id.as_str()))
    };
    let ended = answers()
        .filter(|event| event.event.from == From::Agent)
        .filter_map(|event| event.event.state)
        .rfind(|state| !matches!(state, State::Working | State::Waiting));
    let working = answers().any(|event| event.event.state == Some(State::Working));
    let stop = answers().any(|event| event.event.from == From::User && event.event.stop);
    Some((
        last,
        match ended {
            Some(state) => state,
            None if working => State::Working,
            None if stop => State::Stopped,
            None => State::Waiting,
        },
    ))
}

/// Whether the user asked to stop the request `message`.
pub fn stop_asked(events: &[Stored], message: &str) -> bool {
    events.iter().any(|event| {
        event.event.from == From::User
            && event.event.stop
            && event.event.re.as_deref() == Some(message)
    })
}

/// An agent's public card. `runner` is the random ID of the installation
/// that answers for it, so two computers never both start the same work.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
pub struct AgentCard {
    pub v: u32,
    /// What the user reads beside the name: "Claude Code", "Hermes".
    #[serde(default)]
    pub label: String,
    /// The device it runs on, as the user named it: "laptop", "NAS".
    #[serde(default)]
    pub place: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub runner: String,
    /// When it last answered or was ready to, in ms; 0: never.
    #[serde(default)]
    pub seen: i64,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stored(id: &str, from: From, re: Option<&str>, state: Option<State>, stop: bool) -> Stored {
        Stored {
            id: id.into(),
            event: Event {
                v: 1,
                at: 0,
                from,
                agent: "claude".into(),
                text: String::new(),
                re: re.map(Into::into),
                state,
                stop,
                note: None,
            },
        }
    }

    #[test]
    fn only_the_ai_folders_are_reachable() {
        for good in [
            ".frostflake/skills/Make it shorter.md",
            ".frostflake/skills/Zkrátit.md",
            ".frostflake/agents/claude.json",
            ".frostflake/assistants/frosty.md",
            ".frostflake/memory/frosty.md",
            ".frostflake/connections/main.json",
            ".frostflake/connections/agent-frosty.json",
            ".frostflake/chats/abc-1/0001766400000-aa.json",
        ] {
            assert!(is_ai_path(good), "{good}");
        }
        for bad in [
            ".frostflake/sync.json",
            ".frostflake/types.json",
            ".frostflake/skills/../sync.md",
            ".frostflake/skills/a/b.md",
            ".frostflake/skills/.hidden.md",
            ".frostflake/skills/CON.md",
            ".frostflake/skills/com1.md",
            ".frostflake/skills/a.txt",
            ".frostflake/skills/.md",
            ".frostflake/skills/a .md",
            ".frostflake/agents/Claude.json",
            ".frostflake/agents/-x.json",
            ".frostflake/assistants/Frosty.md",
            ".frostflake/assistants/frosty.json",
            ".frostflake/memory/a/b.md",
            ".frostflake/memory/../sync.md",
            ".frostflake/connections/other.json",
            ".frostflake/connections/agent-.json",
            ".frostflake/connections/agent-../main.json",
            ".frostflake/connections/main.md",
            ".frostflake/chats/a.json",
            ".frostflake/chats/a/b/c.json",
            ".frostflake/chats/../agents/a.json",
            "Notes/a.md",
        ] {
            assert!(!is_ai_path(bad), "{bad}");
        }
    }

    #[test]
    fn a_reply_counts_by_the_message_it_answers_not_by_the_clock() {
        // The agent's clock runs behind, so its events sort first.
        let events = [
            stored("0-a", From::Agent, Some("5-m"), Some(State::Working), false),
            stored("1-a", From::Agent, Some("5-m"), Some(State::Done), false),
            stored("5-m", From::User, None, None, false),
        ];
        assert_eq!(state_of(&events).unwrap().1, State::Done);
        // A new message starts over.
        let mut more = events.to_vec();
        more.push(stored("6-m", From::User, None, None, false));
        assert_eq!(state_of(&more).unwrap().1, State::Waiting);
        // Stopping before anyone picked it up ends it; while it works, the
        // agent says when it has stopped.
        more.push(stored("7-s", From::User, Some("6-m"), None, true));
        assert_eq!(state_of(&more).unwrap().1, State::Stopped);
        assert!(stop_asked(&more, "6-m"));
        more.push(stored(
            "8-a",
            From::Agent,
            Some("6-m"),
            Some(State::Working),
            false,
        ));
        assert_eq!(state_of(&more).unwrap().1, State::Working);
    }

    #[test]
    fn an_unknown_or_damaged_event_is_skipped() {
        assert!(parse_event("{").is_none());
        assert!(parse_event(r#"{"v":2,"at":1,"from":"user","agent":"claude"}"#).is_none());
        assert!(parse_event(r#"{"v":1,"at":1,"from":"user","agent":"../x"}"#).is_none());
        let event = parse_event(r#"{"v":1,"at":1,"from":"user","agent":"claude","text":"hi"}"#);
        assert_eq!(event.unwrap().text, "hi");
    }
}
