//! The relay this device uses, kept in its private state folder
//! ([`pkm_mesh::relay`] says what a link is).

use std::{fs, io, path::Path};

pub use pkm_mesh::relay::{PUBLIC, PUBLIC_HOST, RelayChoice, RelayLink};

use crate::state::{create_private, sync_folder};

const FILE: &str = "relay";

/// A [`RelayChoice`] in a state folder.
pub trait KeptRelay: Sized {
    /// The choice kept in the device's state folder.
    fn load(state: &Path) -> io::Result<Self>;
    /// Keeps a choice in the state folder: owner-only, replaced whole. The
    /// link of a relay that was used before is gone afterwards.
    fn save(&self, state: &Path) -> io::Result<()>;
    /// Keeps the relay two devices met on, unless the user chose something:
    /// also "off" is a choice. Says whether it was kept.
    fn adopt(state: &Path, link: &RelayLink) -> io::Result<bool>;
}

impl KeptRelay for RelayChoice {
    fn load(state: &Path) -> io::Result<Self> {
        let damaged = || {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "the saved relay link is damaged",
            )
        };
        match fs::read_to_string(state.join(FILE)) {
            // An empty file says nothing; it must not pass for no choice.
            Ok(text) if text.trim().is_empty() => Err(damaged()),
            Ok(text) => Self::parse(&text).ok_or_else(damaged),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Self::Unset),
            Err(error) => Err(error),
        }
    }

    fn save(&self, state: &Path) -> io::Result<()> {
        if *self == Self::Unset {
            return Ok(());
        }
        let aside = state.join(format!("{FILE}.new"));
        // A save that was cut short may have left one: it holds a token too.
        match fs::remove_file(&aside) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        create_private(&aside, format!("{}\n", self.text()).as_bytes())?;
        fs::rename(&aside, state.join(FILE))?;
        sync_folder(state)
    }

    fn adopt(state: &Path, link: &RelayLink) -> io::Result<bool> {
        if Self::load(state)? != Self::Unset {
            return Ok(false);
        }
        Self::On(link.clone()).save(state)?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(host: &str, digit: &str) -> RelayLink {
        RelayLink::parse(&format!("https://{host}/#token={}", digit.repeat(64))).unwrap()
    }

    #[test]
    fn the_choice_is_saved_privately_and_leaves_no_token_when_turned_off() {
        let dir = tempfile::tempdir().unwrap();
        let load = || RelayChoice::load(dir.path()).unwrap();
        assert_eq!(load(), RelayChoice::Unset);
        let second = RelayChoice::On(link("b.example:444", "b"));
        RelayChoice::On(link("a.example", "a"))
            .save(dir.path())
            .unwrap();
        second.save(dir.path()).unwrap();
        assert_eq!(load(), second);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(dir.path().join(FILE))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        // A save that was cut short.
        fs::write(dir.path().join("relay.new"), "half a link").unwrap();
        RelayChoice::Off.save(dir.path()).unwrap();
        assert_eq!(load(), RelayChoice::Off);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), "off\n");
        for damaged in ["torn", ""] {
            fs::write(dir.path().join(FILE), damaged).unwrap();
            assert!(RelayChoice::load(dir.path()).is_err());
        }
    }

    #[test]
    fn a_relay_is_adopted_only_when_nothing_was_chosen() {
        let met = link("met.example", "c");
        for (chosen, kept) in [
            (RelayChoice::Unset, RelayChoice::On(met.clone())),
            (RelayChoice::Off, RelayChoice::Off),
            (
                RelayChoice::On(link("own.example", "d")),
                RelayChoice::On(link("own.example", "d")),
            ),
        ] {
            let dir = tempfile::tempdir().unwrap();
            chosen.save(dir.path()).unwrap();
            let adopted = RelayChoice::adopt(dir.path(), &met).unwrap();
            assert_eq!(adopted, chosen == RelayChoice::Unset);
            assert_eq!(RelayChoice::load(dir.path()).unwrap(), kept);
        }
    }
}
