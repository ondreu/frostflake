//! Adding a device, version 2: both people confirm, and neither device is
//! left waiting for one that went away.
//!
//! The new device has the [`Code`] (scanned or typed). Over any [`Conn`]:
//!
//! 1. SPAKE2 with the code as the password. The code never crosses the
//!    connection, and an eavesdropper has nothing to test guesses against.
//! 2. The new device sends its key and name under a tag made with the
//!    exchanged key and the channel's binding. A wrong tag is one wrong
//!    code; [`pkm_pairing::MAX_WRONG`] of them end the window.
//! 3. The member answers under its own tag with its name and the notebook's,
//!    so the new device knows it is talking to someone who has the code too.
//! 4. Both screens show the other device and the same fingerprint (of the
//!    new device's key). The new device says every second whether its user
//!    has confirmed, and the member answers the same about its own. Silence
//!    longer than [`PATIENCE`] means the other device went away.
//! 5. When both have confirmed, the member records the approval and sends
//!    what the new device needs to be a member.
//!
//! Either device may show the code. Who shows it waits, and who scans or types
//! it calls; the steps above stay the same. Only a member that calls says
//! [`announce`] first, because the new device, which speaks first after that,
//! hears of a stream only once something came over it.
//!
//! A [`crate::session`] over the same connection then brings the notes.
//! Every message after the first exchange is tagged for its sender's role;
//! the connection itself is encrypted and bound into the tags, so nobody in
//! between can read, replay or answer them.

use std::time::Duration;

pub use pkm_pairing::MAX_NAME;
use pkm_pairing::{
    AsyncConn, Blocking, Code, Pake, PakeError, PakeHost, PakeJoiner, acceptable, at_once,
};

use crate::{
    Device,
    guest::Pass,
    membership::{DeviceKey, MemberKey, Op, RosterError, Signer},
    session::Conn,
    store::{Reader, put_bytes, put_op},
};

const JOINER: &[u8] = b"pkm-mesh pairing v2: new device";
const MEMBER: &[u8] = b"pkm-mesh pairing v2: member device";
/// Behind the name of a new device that asks to be a guest.
const GUEST: u8 = 1;

#[derive(Debug)]
pub enum PairError {
    Io(std::io::Error),
    /// A message that does not parse or comes out of order.
    Protocol,
    /// The two sides used different codes (or someone guessed): the tag
    /// does not match. The code is used up either way.
    WrongCode,
    /// The member device's user did not approve.
    Declined,
    /// The approving device is no longer a member itself.
    NotAMember,
    Roster(RosterError),
}

impl From<std::io::Error> for PairError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

impl From<PakeError> for PairError {
    fn from(error: PakeError) -> Self {
        match error {
            PakeError::Io(error) => Self::Io(error),
            PakeError::Protocol => Self::Protocol,
            PakeError::WrongCode => Self::WrongCode,
        }
    }
}

/// How long a device may stay silent while pairing.
pub const PATIENCE: Duration = Duration::from_secs(10);
/// How often the new device asks how things stand.
pub const BEAT: Duration = Duration::from_millis(500);

/// What a member that cannot pair answers instead of its half of the
/// exchange. Not tagged: there is no shared key yet. Someone on the network
/// could send one to spoil a pairing, as they could by cutting the
/// connection.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Notice {
    /// The code was right to look for, but its ten minutes are over.
    Expired,
    /// Too many wrong codes were tried.
    TooManyWrong,
    /// The code did not match.
    WrongCode,
}

impl Notice {
    const ALL: [Self; 3] = [Self::Expired, Self::TooManyWrong, Self::WrongCode];

    fn bytes(self) -> &'static [u8] {
        match self {
            Self::Expired => b"pkm-mesh pairing v2: expired",
            Self::TooManyWrong => b"pkm-mesh pairing v2: too many wrong codes",
            Self::WrongCode => b"pkm-mesh pairing v2: wrong code",
        }
    }

    fn read(message: &[u8]) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|notice| notice.bytes() == message)
    }
}

/// How a device's user stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Say {
    Undecided,
    Yes,
    No,
}

impl Say {
    fn byte(self) -> u8 {
        match self {
            Self::Undecided => 0,
            Self::Yes => 1,
            Self::No => 2,
        }
    }

    fn read(byte: u8) -> Option<Self> {
        [Self::Undecided, Self::Yes, Self::No]
            .into_iter()
            .find(|say| say.byte() == byte)
    }
}

const ADMITTED: u8 = 3;
const BUSY: u8 = 4;
const INFO: u8 = 5;
const GRANTED: u8 = 6;

/// What the member tells a device that proved the code.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Info {
    /// The member device's name.
    pub device: String,
    /// The notebook's name.
    pub notebook: String,
    /// The member device's key, so that the user can say whose it is. An
    /// app from before that question does not tell it: then the first
    /// session does.
    pub key: Option<MemberKey>,
}

/// What a new device gets once both users confirmed. No Debug: it holds
/// keys.
#[derive(Clone, Default)]
pub struct Gift {
    /// The key for server sync, when the notebook has one.
    pub server_key: Option<[u8; 32]>,
    /// The relay setting of the devices: a link with its token, or `off`.
    pub relay: Option<String>,
    /// The port the member accepts sessions on, on the local network.
    pub port: u16,
}

/// The member's end of a pairing, after the code proved right.
pub struct Host {
    pake: Pake,
    pub key: MemberKey,
    pub name: String,
    /// It asks to be a guest for some hours, not a device
    /// ([`crate::guest`]).
    pub guest: bool,
}

/// Answers a new device's first message with a notice instead.
pub fn refuse(conn: &mut dyn Conn, notice: Notice) -> std::io::Result<()> {
    at_once(refuse_async(&mut Blocking(conn), notice))
}

/// [`refuse`] for a connection that cannot block.
pub async fn refuse_async(conn: &mut impl AsyncConn, notice: Notice) -> std::io::Result<()> {
    conn.patience(PATIENCE);
    conn.recv().await?;
    conn.send(notice.bytes()).await
}

const CALLING: &[u8] = b"pkm-mesh pairing v2: member calls";

/// What a member that calls a new device says first.
pub fn announce(conn: &mut dyn Conn) -> std::io::Result<()> {
    at_once(announce_async(&mut Blocking(conn)))
}

/// [`announce`] for a connection that cannot block.
pub async fn announce_async(conn: &mut impl AsyncConn) -> std::io::Result<()> {
    conn.send(CALLING).await
}

/// The new device's end of [`announce`].
pub fn announced(conn: &mut dyn Conn) -> std::io::Result<()> {
    at_once(announced_async(&mut Blocking(conn)))
}

/// [`announced`] for a connection that cannot block.
pub async fn announced_async(conn: &mut impl AsyncConn) -> std::io::Result<()> {
    conn.patience(PATIENCE);
    if conn.recv().await? == CALLING {
        Ok(())
    } else {
        Err(std::io::ErrorKind::InvalidData.into())
    }
}

impl Host {
    /// Lets the other side prove the code. `verdict` runs the check itself,
    /// so the caller can count wrong codes and refuse to check any more
    /// (`None`) without two connections getting past the count together.
    pub fn greet(
        conn: &mut dyn Conn,
        code: &Code,
        verdict: &mut dyn FnMut(&mut dyn FnMut() -> bool) -> Option<bool>,
    ) -> Result<Self, PairError> {
        at_once(Self::greet_async(
            &mut Blocking(conn),
            code,
            &mut async |check| verdict(check),
        ))
    }

    /// [`Self::greet`] for a connection that cannot block.
    pub async fn greet_async(
        conn: &mut impl AsyncConn,
        code: &Code,
        verdict: &mut impl AsyncFnMut(&mut dyn FnMut() -> bool) -> Option<bool>,
    ) -> Result<Self, PairError> {
        conn.patience(PATIENCE);
        let (machine, message) = PakeHost::start(&code.text(), conn.binding());
        let theirs = conn.recv().await?;
        conn.send(&message).await?;
        let pake = machine.step(&theirs)?;
        let request = conn.recv().await?;
        match verdict(&mut || pake.open(JOINER, &request).is_ok()).await {
            Some(true) => {}
            Some(false) => {
                let _ = conn.send(Notice::WrongCode.bytes()).await;
                return Err(PairError::WrongCode);
            }
            None => {
                let _ = conn.send(Notice::TooManyWrong.bytes()).await;
                return Err(PairError::WrongCode);
            }
        }
        let mut reader = Reader(pake.open(JOINER, &request)?);
        let (Some(key), Some(name)) = (reader.key(), reader.text()) else {
            return Err(PairError::Protocol);
        };
        let guest = match reader.0 {
            [] => false,
            [GUEST] => true,
            _ => return Err(PairError::Protocol),
        };
        if !acceptable(&name) {
            return Err(PairError::Protocol);
        }
        Ok(Self {
            pake,
            key,
            name,
            guest,
        })
    }

    /// Another device is being confirmed on this screen.
    pub fn busy(&self, conn: &mut dyn Conn) -> std::io::Result<()> {
        at_once(self.busy_async(&mut Blocking(conn)))
    }

    /// [`Self::busy`] for a connection that cannot block.
    pub async fn busy_async(&self, conn: &mut impl AsyncConn) -> std::io::Result<()> {
        conn.send(&self.pake.seal(MEMBER, &[BUSY])).await
    }

    /// Answers the new device's questions until `mine` says that this side
    /// is ready to admit it (`Yes` while the other side said yes too) or
    /// refuses. `mine` gets what the other side says.
    pub fn confirm(
        &self,
        conn: &mut dyn Conn,
        info: &Info,
        mine: &mut dyn FnMut(Say) -> Answer,
    ) -> Result<(), PairError> {
        at_once(self.confirm_async(&mut Blocking(conn), info, mine))
    }

    /// [`Self::confirm`] for a connection that cannot block.
    pub async fn confirm_async(
        &self,
        conn: &mut impl AsyncConn,
        info: &Info,
        mine: &mut dyn FnMut(Say) -> Answer,
    ) -> Result<(), PairError> {
        let mut body = vec![INFO];
        put_bytes(&mut body, info.device.as_bytes());
        put_bytes(&mut body, info.notebook.as_bytes());
        // Last: an app from before it reads only as far as it knows.
        if let Some(key) = &info.key {
            body.extend_from_slice(&key.0);
        }
        conn.send(&self.pake.seal(MEMBER, &body)).await?;
        loop {
            let message = conn.recv().await?;
            let theirs = match self.pake.open(JOINER, &message)? {
                [byte] => Say::read(*byte).ok_or(PairError::Protocol)?,
                _ => return Err(PairError::Protocol),
            };
            if theirs == Say::No {
                return Err(PairError::Declined);
            }
            match mine(theirs) {
                Answer::Say(say) => {
                    conn.send(&self.pake.seal(MEMBER, &[say.byte()])).await?;
                    if say == Say::No {
                        return Err(PairError::Declined);
                    }
                }
                Answer::Admit => return Ok(()),
            }
        }
    }

    /// Sends the new device what makes it a member. The approval must be on
    /// disk already.
    pub fn admit(&self, conn: &mut dyn Conn, create: &Op, gift: &Gift) -> Result<(), PairError> {
        at_once(self.admit_async(&mut Blocking(conn), create, gift))
    }

    /// [`Self::admit`] for a connection that cannot block.
    pub async fn admit_async(
        &self,
        conn: &mut impl AsyncConn,
        create: &Op,
        gift: &Gift,
    ) -> Result<(), PairError> {
        let mut body = vec![ADMITTED];
        put_op(&mut body, create);
        body.extend_from_slice(&gift.port.to_be_bytes());
        put_bytes(
            &mut body,
            gift.server_key.as_ref().map_or(&[][..], |key| key),
        );
        put_bytes(
            &mut body,
            gift.relay.as_deref().unwrap_or_default().as_bytes(),
        );
        conn.send(&self.pake.seal(MEMBER, &body)).await?;
        Ok(())
    }

    /// Sends a guest what lets it in. Its grant must be on disk already.
    pub async fn grant_async(
        &self,
        conn: &mut impl AsyncConn,
        pass: &Pass,
    ) -> Result<(), PairError> {
        let mut body = vec![GRANTED];
        pass.put(&mut body);
        conn.send(&self.pake.seal(MEMBER, &body)).await?;
        Ok(())
    }

    /// [`Self::grant_async`] over a connection that blocks.
    pub fn grant(&self, conn: &mut dyn Conn, pass: &Pass) -> Result<(), PairError> {
        at_once(self.grant_async(&mut Blocking(conn), pass))
    }
}

/// What the member's side does with the new device's question.
pub enum Answer {
    Say(Say),
    /// Both confirmed and the approval is saved.
    Admit,
}

/// The new device's end, once the member proved that it has the code too.
pub struct Joiner {
    pake: Pake,
    pub info: Info,
}

/// Why a connection did not lead to a waiting member.
#[derive(Debug)]
pub enum GreetError {
    /// The member said why.
    Refused(Notice),
    /// The member is confirming another connection.
    Busy,
    /// Nobody who showed that they have the code.
    Nobody,
}

impl Joiner {
    /// Proves the code to whoever is at the other end and checks that they
    /// have it too. `may_prove` is asked right before the proof is sent, so
    /// the caller can keep count of how many went to strangers.
    pub fn greet(
        conn: &mut dyn Conn,
        code: &Code,
        key: &DeviceKey,
        name: &str,
        may_prove: &mut dyn FnMut() -> bool,
    ) -> Result<Self, GreetError> {
        at_once(Self::greet_async(
            &mut Blocking(conn),
            code,
            key,
            name,
            false,
            &mut async || may_prove(),
        ))
    }

    /// [`Self::greet`] for a connection that cannot block.
    pub async fn greet_async(
        conn: &mut impl AsyncConn,
        code: &Code,
        key: &DeviceKey,
        name: &str,
        guest: bool,
        may_prove: &mut impl AsyncFnMut() -> bool,
    ) -> Result<Self, GreetError> {
        let nobody = |_: std::io::Error| GreetError::Nobody;
        conn.patience(PATIENCE);
        let (machine, message) = PakeJoiner::start(&code.text(), conn.binding());
        conn.send(&message).await.map_err(nobody)?;
        let theirs = conn.recv().await.map_err(nobody)?;
        if let Some(notice) = Notice::read(&theirs) {
            return Err(GreetError::Refused(notice));
        }
        let pake = machine.step(&theirs).map_err(|_| GreetError::Nobody)?;
        if !may_prove().await {
            return Err(GreetError::Nobody);
        }
        let mut body = key.member_key().0.to_vec();
        put_bytes(&mut body, name.as_bytes());
        if guest {
            body.push(GUEST);
        }
        conn.send(&pake.seal(JOINER, &body)).await.map_err(nobody)?;
        let answer = conn.recv().await.map_err(nobody)?;
        if let Some(notice) = Notice::read(&answer) {
            return Err(GreetError::Refused(notice));
        }
        let Ok(body) = pake.open(MEMBER, &answer) else {
            return Err(GreetError::Nobody);
        };
        let mut reader = Reader(body);
        match reader.u8() {
            Some(BUSY) => return Err(GreetError::Busy),
            Some(INFO) => {}
            _ => return Err(GreetError::Nobody),
        }
        let (Some(device), Some(notebook)) = (reader.text(), reader.text()) else {
            return Err(GreetError::Nobody);
        };
        let key = reader.key();
        Ok(Self {
            pake,
            info: Info {
                device,
                notebook,
                key,
            },
        })
    }

    /// Asks how things stand until the member admits this device; `mine`
    /// gets what the member says and returns what this device's user says.
    pub fn confirm(
        &self,
        conn: &mut dyn Conn,
        key: DeviceKey,
        mine: &mut dyn FnMut(Say) -> Say,
    ) -> Result<(Device, Gift), PairError> {
        at_once(self.confirm_async(&mut Blocking(conn), key, mine))
    }

    /// [`Self::confirm`] for a connection that cannot block.
    pub async fn confirm_async(
        &self,
        conn: &mut impl AsyncConn,
        key: DeviceKey,
        mine: &mut dyn FnMut(Say) -> Say,
    ) -> Result<(Device, Gift), PairError> {
        let body = self.settle(conn, ADMITTED, mine).await?;
        admitted(Reader(&body), key).ok_or(PairError::Protocol)?
    }

    /// [`Self::confirm_async`] for a guest, which gets a grant and nothing
    /// that would make it a member.
    pub async fn confirm_guest(
        &self,
        conn: &mut impl AsyncConn,
        key: &DeviceKey,
        mine: &mut dyn FnMut(Say) -> Say,
    ) -> Result<Pass, PairError> {
        let body = self.settle(conn, GRANTED, mine).await?;
        Pass::read(Reader(&body), &key.member_key()).ok_or(PairError::Protocol)
    }

    /// Waits for both users; returns what the member sent with `last`.
    async fn settle(
        &self,
        conn: &mut impl AsyncConn,
        last: u8,
        mine: &mut dyn FnMut(Say) -> Say,
    ) -> Result<Vec<u8>, PairError> {
        let mut theirs = Say::Undecided;
        loop {
            let say = mine(theirs);
            conn.send(&self.pake.seal(JOINER, &[say.byte()])).await?;
            if say == Say::No {
                return Err(PairError::Declined);
            }
            let message = conn.recv().await?;
            let mut reader = Reader(self.pake.open(MEMBER, &message)?);
            match reader.u8() {
                Some(byte) if byte == last && say == Say::Yes => {
                    return Ok(reader.0.to_vec());
                }
                Some(byte) if reader.0.is_empty() => {
                    theirs = Say::read(byte).ok_or(PairError::Protocol)?;
                }
                _ => return Err(PairError::Protocol),
            }
            if theirs == Say::No {
                return Err(PairError::Declined);
            }
            conn.pause(BEAT).await;
        }
    }
}

fn admitted(mut reader: Reader<'_>, key: DeviceKey) -> Option<Result<(Device, Gift), PairError>> {
    let create = reader.op()?;
    let port = u16::from_be_bytes(reader.take(2)?.try_into().ok()?);
    let server_key = match reader.bytes()? {
        bytes if bytes.is_empty() => None,
        bytes => Some(bytes.try_into().ok()?),
    };
    let relay = Some(reader.text()?).filter(|link| !link.is_empty());
    if !reader.0.is_empty() {
        return None;
    }
    let gift = Gift {
        server_key,
        relay,
        port,
    };
    Some(
        Device::joining_with(create, key)
            .map(|device| (device, gift))
            .map_err(PairError::Roster),
    )
}
