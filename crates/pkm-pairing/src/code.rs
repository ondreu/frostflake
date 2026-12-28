//! The short code that adds a device: nine characters, shown as
//! `ABC-DEF-GHJ`, to scan inside a QR code or to type.
//!
//! The first three characters (15 bits) only say *where* to meet: they name
//! the waiting device on the local network and on a relay. One of those bits
//! says that it does not wait on the relay every app knows, so that the other
//! device does not ask there either; another one says which of the two shows
//! the code, the device that has the notes or the new one. The next five
//! (25 bits) are the secret, and are used in nothing but SPAKE2. The last
//! one is a check character, so a slip of the finger is caught before a
//! guess is spent on it. A code opens one pairing window, which ends after
//! ten minutes or [`MAX_WRONG`] wrong codes. A new device spends at most as
//! many proofs on strangers, so guessing at both ends succeeds 10 times in
//! 33 million.

use sha2::{Digest, Sha256};

/// Crockford's base 32: no I, L, O or U, which look like something else.
const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const LOCATOR: usize = 3;
const LENGTH: usize = 9;

/// How many wrong codes end a pairing window, and how many proofs of one
/// code a new device sends to others than the member.
pub const MAX_WRONG: u8 = 5;

/// Set in the first symbol of a code whose window is not on the relay every
/// app knows.
const APART: u8 = 16;

/// Set in the first symbol of a code that the new device shows, for the
/// device that has the notes to scan or type.
const NEW_DEVICE: u8 = 8;

/// A pairing code. It has no Debug or Display on purpose: it is a secret
/// for as long as its window is open.
#[derive(Clone, PartialEq, Eq)]
pub struct Code([u8; LENGTH]);

/// Why typed text is not a code.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CodeError {
    /// Not nine letters and digits.
    Length,
    /// The check character does not fit the others.
    Mistyped,
}

fn check(symbols: &[u8]) -> u8 {
    // Odd weights: any one wrong character changes the sum modulo 32.
    let sum: u32 = symbols
        .iter()
        .enumerate()
        .map(|(at, &symbol)| (2 * at as u32 + 1) * u32::from(symbol))
        .sum();
    (sum % 32) as u8
}

impl Code {
    /// A fresh code for a window on the relay every app knows.
    pub fn random() -> Self {
        Self::fresh(0)
    }

    /// A fresh code for a window that is not on that relay: the user turned
    /// relays off or has their own.
    pub fn random_apart() -> Self {
        Self::fresh(APART)
    }

    /// A fresh code for a new device to show. `apart` as in
    /// [`Self::random_apart`].
    pub fn of_new_device(apart: bool) -> Self {
        Self::fresh(NEW_DEVICE | if apart { APART } else { 0 })
    }

    /// Whether the new device shows this code. Otherwise the device that has
    /// the notes does.
    pub fn shown_by_new_device(&self) -> bool {
        self.0[0] & NEW_DEVICE != 0
    }

    /// Whether the window may be looked for on the relay every app knows.
    pub fn on_known_relay(&self) -> bool {
        self.0[0] & APART == 0
    }

    fn fresh(marks: u8) -> Self {
        let mut symbols = [0u8; LENGTH];
        getrandom::fill(&mut symbols[..LENGTH - 1]).expect("the system random generator works");
        for symbol in &mut symbols {
            *symbol &= 31;
        }
        symbols[0] = symbols[0] & !(APART | NEW_DEVICE) | marks;
        symbols[LENGTH - 1] = check(&symbols[..LENGTH - 1]);
        Self(symbols)
    }

    /// Reads a typed code: any case, any spaces and dashes, and the letters
    /// people mix up with digits.
    pub fn parse(text: &str) -> Result<Self, CodeError> {
        let mut symbols = [0u8; LENGTH];
        let mut count = 0;
        for character in text.chars() {
            if character.is_whitespace() || matches!(character, '-' | '\u{2013}' | '\u{2014}') {
                continue;
            }
            let character = match character.to_ascii_uppercase() {
                'O' => '0',
                'I' | 'L' => '1',
                other => other,
            };
            let symbol = ALPHABET
                .iter()
                .position(|&known| char::from(known) == character);
            let (Some(symbol), Some(place)) = (symbol, symbols.get_mut(count)) else {
                return Err(CodeError::Length);
            };
            *place = symbol as u8;
            count += 1;
        }
        if count != LENGTH {
            return Err(CodeError::Length);
        }
        if check(&symbols[..LENGTH - 1]) != symbols[LENGTH - 1] {
            return Err(CodeError::Mistyped);
        }
        Ok(Self(symbols))
    }

    /// The nine characters, without dashes. Also the SPAKE2 password.
    pub fn text(&self) -> String {
        self.0
            .iter()
            .map(|&symbol| char::from(ALPHABET[usize::from(symbol)]))
            .collect()
    }

    /// As people read it: `ABC-DEF-GHJ`.
    pub fn shown(&self) -> String {
        let text = self.text();
        format!("{}-{}-{}", &text[..3], &text[3..6], &text[6..])
    }

    fn derive(&self, label: &[u8]) -> [u8; 32] {
        let mut hash = Sha256::new();
        hash.update(label);
        hash.update(&self.0[..LOCATOR]);
        hash.finalize().into()
    }

    /// What a device calls out on the local network to find this window.
    /// Made from the meeting part alone.
    pub fn lan_tag(&self) -> [u8; 8] {
        self.derive(b"frostflake pairing lan 2\0")[..8]
            .try_into()
            .expect("8 of 32 bytes")
    }

    /// The key a waiting device listens under on a relay. Anyone who knows
    /// the meeting part can derive it, so it proves nothing: the exchange
    /// that follows does.
    pub fn meeting_key(&self) -> [u8; 32] {
        self.derive(b"frostflake pairing relay 2\0")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_code_says_whether_its_window_is_on_the_relay_every_app_knows() {
        for _ in 0..200 {
            for (code, known) in [(Code::random(), true), (Code::random_apart(), false)] {
                let typed = Code::parse(&code.shown().to_lowercase()).unwrap();
                assert_eq!(typed.on_known_relay(), known);
                assert!(!typed.shown_by_new_device());
                let new = Code::of_new_device(!known);
                let typed = Code::parse(&new.shown()).unwrap();
                assert_eq!(typed.on_known_relay(), known);
                assert!(typed.shown_by_new_device());
            }
        }
    }

    #[test]
    fn a_code_survives_the_way_people_type_it() {
        for _ in 0..200 {
            let code = Code::random();
            let shown = code.shown();
            assert_eq!(shown.len(), 11);
            let typed = shown
                .to_lowercase()
                .replace('-', " ")
                .replace('0', "o")
                .replace('1', "l");
            assert!(Code::parse(&typed) == Ok(code));
        }
    }

    #[test]
    fn one_wrong_character_is_caught_before_a_guess_is_spent() {
        let code = Code::random();
        let right = code.text();
        for at in 0..LENGTH {
            for &other in ALPHABET {
                let mut wrong = right.clone().into_bytes();
                if wrong[at] == other {
                    continue;
                }
                wrong[at] = other;
                let wrong = String::from_utf8(wrong).unwrap();
                assert!(Code::parse(&wrong) == Err(CodeError::Mistyped));
            }
        }
        for text in ["", "123456", "ABC-DEF-GHJ-K", "ABC-DEF-GH!"] {
            assert!(Code::parse(text) == Err(CodeError::Length), "{text}");
        }
    }

    /// Whoever hears a call or watches a relay learns the meeting part, and
    /// nothing about the secret.
    #[test]
    fn finding_uses_only_the_meeting_part() {
        let code = Code::random();
        let mut other = code.clone();
        other.0[LOCATOR] ^= 1;
        assert_eq!(code.lan_tag(), other.lan_tag());
        assert_eq!(code.meeting_key(), other.meeting_key());
        other.0[0] ^= 1;
        assert_ne!(code.lan_tag(), other.lan_tag());
        assert_ne!(code.meeting_key(), other.meeting_key());
        assert_ne!(code.lan_tag(), code.meeting_key()[..8]);
    }
}
