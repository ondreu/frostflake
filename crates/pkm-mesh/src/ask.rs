//! One question to another device of the group, on a connection of its own:
//! which earlier versions of a note it keeps, and the text of one of them.
//! Nothing is copied before somebody asks, and an answer is kept nowhere.
//!
//! The connection starts like a session (`crate::session`): both prove their
//! keys, both learn the membership the other knows, and each says whether
//! the other is a member. Only then is the path sent, so a removed device
//! neither gets an answer nor learns what a member asks for.

use pkm_pairing::AsyncConn;

use crate::{
    Device,
    membership::MemberKey,
    session::{ANSWER, NoSave, Purpose, QUESTION, SessionError, greet},
    store::{Reader, put_bytes},
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Question {
    /// The versions of the file at `path`, as a JSON list.
    Versions { path: String },
    /// The bytes of one of them.
    Version { path: String, revision: String },
}

impl Question {
    pub fn path(&self) -> &str {
        match self {
            Self::Versions { path } | Self::Version { path, .. } => path,
        }
    }

    fn to_bytes(&self) -> Vec<u8> {
        let (kind, revision) = match self {
            Self::Versions { .. } => (1, ""),
            Self::Version { revision, .. } => (2, revision.as_str()),
        };
        let mut out = vec![QUESTION, kind];
        put_bytes(&mut out, self.path().as_bytes());
        put_bytes(&mut out, revision.as_bytes());
        out
    }

    fn parse(bytes: &[u8]) -> Option<Self> {
        let mut reader = Reader(bytes);
        (reader.u8()? == QUESTION).then_some(())?;
        let kind = reader.u8()?;
        let path = reader.text()?;
        let revision = reader.text()?;
        reader.0.is_empty().then_some(())?;
        match kind {
            1 => Some(Self::Versions { path }),
            2 => Some(Self::Version { path, revision }),
            _ => None,
        }
    }
}

/// The largest answer: past this a version is not sent (a note is never near
/// it, and one question must not fill the asking device's memory).
pub const MAX_ANSWER: usize = 32 * 1024 * 1024;

/// One version of a note that another device keeps, as it lists them.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct AskedVersion {
    /// The SHA-256 of its bytes (hex).
    pub revision: String,
    pub time: String,
    pub size: u64,
    pub kind: String,
    #[serde(default)]
    pub deleted: bool,
}

impl AskedVersion {
    /// Whether it says what a list may show: the other end wrote it.
    fn reads(&self) -> bool {
        self.revision.len() == 64
            && self.revision.bytes().all(|byte| byte.is_ascii_hexdigit())
            && self.time.len() < 64
            && self.kind.len() < 64
    }

    /// The list in an answer to [`Question::Versions`], without what does not
    /// read. Every app takes it from here.
    pub fn listed(answer: Option<&[u8]>) -> Vec<Self> {
        let rows: Vec<serde_json::Value> = answer
            .and_then(|bytes| serde_json::from_slice(bytes).ok())
            .unwrap_or_default();
        rows.into_iter()
            .filter_map(|row| serde_json::from_value(row).ok())
            .filter(Self::reads)
            .collect()
    }
}

/// What became of a question.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Asked {
    /// `None`: the device answers that it does not have that.
    Answer(Option<Vec<u8>>),
    /// Another member is at this address. It was not asked.
    Other(MemberKey),
}

/// Asks the device `to`, on a connection this device opened. `device` is a
/// copy: what it learns here is learned again in the next session.
pub async fn ask(
    device: &mut Device,
    conn: &mut impl AsyncConn,
    to: &MemberKey,
    question: &Question,
) -> Result<Asked, SessionError> {
    let peer = greet(device, &mut NoSave, conn, true, Purpose::Ask).await?;
    if peer != *to {
        return Ok(Asked::Other(peer));
    }
    conn.send(&question.to_bytes()).await?;
    match conn.recv().await?.as_slice() {
        [ANSWER, 0] => Ok(Asked::Answer(None)),
        [ANSWER, 1, bytes @ ..] if bytes.len() <= MAX_ANSWER => {
            Ok(Asked::Answer(Some(bytes.to_vec())))
        }
        _ => Err(SessionError::Protocol),
    }
}

/// Answers the device that connected. `is_member` asks the live device, which
/// may know of a removal that the copy does not.
pub async fn answer(
    device: &mut Device,
    conn: &mut impl AsyncConn,
    is_member: &dyn Fn(&MemberKey) -> bool,
    find: impl AsyncFnOnce(&Question) -> Option<Vec<u8>>,
) -> Result<MemberKey, SessionError> {
    let peer = greet(device, &mut NoSave, conn, false, Purpose::Ask).await?;
    let question = conn.recv().await?;
    let question = Question::parse(&question).ok_or(SessionError::Protocol)?;
    if !is_member(&peer) {
        return Err(SessionError::NotMember(peer));
    }
    let found = find(&question)
        .await
        .filter(|bytes| bytes.len() <= MAX_ANSWER);
    let mut reply = vec![ANSWER, u8::from(found.is_some())];
    reply.extend(found.unwrap_or_default());
    conn.send(&reply).await?;
    Ok(peer)
}
