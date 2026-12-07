//! The transport-neutral SPAKE2 exchange and its authenticated channel.

use hmac::{Hmac, Mac};
use sha2::Sha256;
use spake2::{Ed25519Group, Identity, Password, Spake2};

use crate::conn::Conn;

/// The longest device name a new device may propose, in bytes.
pub const MAX_NAME: usize = 64;

/// The role labels used by the mesh's pairing wire format. They are kept
/// here so the mesh can keep sending exactly the same bytes.
pub const JOINER: &[u8] = b"pkm-mesh pairing v1: new device";
pub const MEMBER: &[u8] = b"pkm-mesh pairing v1: member device";
/// What the member sends, untagged, when the new device's tag is wrong.
pub const WRONG_CODE: &[u8] = b"pkm-mesh pairing v1: wrong code";

#[derive(Debug)]
pub enum PakeError {
    Io(std::io::Error),
    /// A message that does not parse or comes out of order.
    Protocol,
    /// The two sides used different codes (or someone guessed).
    WrongCode,
}

impl From<std::io::Error> for PakeError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

/// A name the member device's user can be shown safely: not empty, not
/// too long, and without control characters.
pub fn acceptable(name: &str) -> bool {
    !name.trim().is_empty() && name.len() <= MAX_NAME && !name.chars().any(char::is_control)
}

/// A fresh six-digit code, as text (`"042917"`).
pub fn new_code() -> String {
    loop {
        let mut bytes = [0u8; 4];
        getrandom::fill(&mut bytes).expect("the system random generator works");
        let value = u32::from_be_bytes(bytes);
        // Reject the top sliver so every code is equally likely.
        if value < u32::MAX - u32::MAX % 1_000_000 {
            return format!("{:06}", value % 1_000_000);
        }
    }
}

/// The system random generator for SPAKE2.
struct SystemRng;

impl rand_core::RngCore for SystemRng {
    fn next_u32(&mut self) -> u32 {
        rand_core::impls::next_u32_via_fill(self)
    }

    fn next_u64(&mut self) -> u64 {
        rand_core::impls::next_u64_via_fill(self)
    }

    fn fill_bytes(&mut self, dest: &mut [u8]) {
        getrandom::fill(dest).expect("the system random generator works");
    }

    fn try_fill_bytes(&mut self, dest: &mut [u8]) -> Result<(), rand_core::Error> {
        self.fill_bytes(dest);
        Ok(())
    }
}

impl rand_core::CryptoRng for SystemRng {}

/// The shared key and channel binding after SPAKE2.
pub struct Pake {
    shared: Vec<u8>,
    binding: [u8; 32],
}

/// Runs SPAKE2 and returns the shared key; the new device starts.
pub fn establish(conn: &mut dyn Conn, code: &str, joiner: bool) -> Result<Pake, PakeError> {
    let password = Password::new(code.trim().as_bytes());
    let (ids_a, ids_b) = (Identity::new(JOINER), Identity::new(MEMBER));
    let (state, message) = if joiner {
        Spake2::<Ed25519Group>::start_a_with_rng(&password, &ids_a, &ids_b, SystemRng)
    } else {
        Spake2::<Ed25519Group>::start_b_with_rng(&password, &ids_a, &ids_b, SystemRng)
    };
    let theirs = if joiner {
        conn.send(&message)?;
        conn.recv()?
    } else {
        let theirs = conn.recv()?;
        conn.send(&message)?;
        theirs
    };
    // A malformed point is as good as a wrong code: nothing is learned.
    let shared = state.finish(&theirs).map_err(|_| PakeError::WrongCode)?;
    Ok(Pake {
        shared,
        binding: conn.binding(),
    })
}

/// A member's accepted joiner: the PAKE channel and the tagged body the
/// joiner sent. The member reads exactly one PAKE frame here (inside
/// [`establish`]) and then exactly one tagged key-confirmation frame; a
/// second PAKE frame, or a bad tag, is an error. The caller must cancel the
/// server slot on any error, so a dishonest or replayed joiner cannot keep
/// guessing; [`accept_joiner`] calls `cancel` for you.
pub struct AcceptedJoiner {
    pub pake: Pake,
    pub body: Vec<u8>,
}

/// The member side of a server pairing: one PAKE frame, then one tagged
/// key-confirmation frame. `cancel` runs once on any error, before the
/// error is returned. A second PAKE frame presented as confirmation fails
/// the tag, as a wrong code does.
pub fn accept_joiner(
    conn: &mut dyn Conn,
    code: &str,
    cancel: &mut dyn FnMut(),
) -> Result<AcceptedJoiner, PakeError> {
    let result = (|| {
        let pake = establish(conn, code, false)?;
        let message = conn.recv()?;
        let body = pake.open(JOINER, &message)?.to_vec();
        Ok(AcceptedJoiner { pake, body })
    })();
    if result.is_err() {
        cancel();
    }
    result
}

fn tag(key: &[u8], role: &[u8], binding: &[u8; 32], body: &[u8]) -> [u8; 32] {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(role);
    mac.update(binding);
    mac.update(body);
    mac.finalize().into_bytes().into()
}

fn check(key: &[u8], role: &[u8], binding: &[u8; 32], body: &[u8], got: &[u8]) -> bool {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(role);
    mac.update(binding);
    mac.update(body);
    mac.verify_slice(got).is_ok()
}

impl Pake {
    /// The channel binding that the PAKE tags cover.
    pub fn binding(&self) -> [u8; 32] {
        self.binding
    }

    /// A tagged message: the tag, then the body. The mesh uses this with
    /// [`JOINER`] and [`MEMBER`], preserving its wire format.
    pub fn seal(&self, role: &[u8], body: &[u8]) -> Vec<u8> {
        let mut out = tag(&self.shared, role, &self.binding, body).to_vec();
        out.extend_from_slice(body);
        out
    }

    /// Opens a tagged message. A wrong tag is a wrong code, not a generic
    /// protocol error.
    pub fn open<'a>(&self, role: &[u8], message: &'a [u8]) -> Result<&'a [u8], PakeError> {
        if message.len() < 32 {
            return Err(PakeError::Protocol);
        }
        let (got, body) = message.split_at(32);
        if check(&self.shared, role, &self.binding, body, got) {
            Ok(body)
        } else {
            Err(PakeError::WrongCode)
        }
    }

    /// Encrypts the server setup envelope with a key derived from the PAKE
    /// secret and bound to this channel.
    pub fn seal_secrets(
        &self,
        secrets: &crate::envelope::PairingSecrets,
    ) -> Result<Vec<u8>, crate::envelope::EnvelopeError> {
        crate::envelope::seal(self, secrets)
    }

    /// Opens a server setup envelope sealed by the other side.
    pub fn open_secrets(
        &self,
        sealed: &[u8],
    ) -> Result<crate::envelope::PairingSecrets, crate::envelope::EnvelopeError> {
        crate::envelope::open(self, sealed)
    }

    pub(crate) fn shared(&self) -> &[u8] {
        &self.shared
    }
}
