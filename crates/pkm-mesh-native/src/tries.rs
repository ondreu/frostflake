//! Counts the guesses at a pairing code across attempts and restarts.

use std::{
    io,
    path::{Path, PathBuf},
    sync::Mutex,
};

use pkm_pairing::{Code, MAX_WRONG};

use crate::{
    contacts, lock,
    state::{create_private, sync_folder},
};

/// How many proofs of one code this device sent to someone who did not show
/// that they have it too. Whoever takes the member's place on the network
/// can test one guess with each, so there are [`MAX_WRONG`] of them for a
/// code, however often the user tries again and also after a restart: the
/// count is in a file. The file names the code by its meeting tag, which the
/// device calls out on the network anyway.
pub(crate) struct Tries {
    file: PathBuf,
    tag: String,
}

/// How long a count is kept: much longer than any code works.
const TRIES_KEPT: u64 = 24 * 60 * 60;
/// Held while a count changes; attempts overlap when one is replaced.
static COUNTING: Mutex<()> = Mutex::new(());

impl Tries {
    pub(crate) fn of(file: PathBuf, code: &Code) -> Self {
        let tag = code.lan_tag();
        Self {
            file,
            tag: tag.iter().map(|byte| format!("{byte:02x}")).collect(),
        }
    }

    /// The counts still kept: tag, count, and when it last changed.
    fn read(&self) -> io::Result<Vec<(String, u8, u64)>> {
        let text = match std::fs::read_to_string(&self.file) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => String::new(),
            text => text?,
        };
        let now = contacts::now();
        Ok(text
            .lines()
            .filter_map(|line| {
                let mut fields = line.split(' ');
                let (tag, count, at) = (fields.next()?, fields.next()?, fields.next()?);
                Some((tag.to_owned(), count.parse().ok()?, at.parse::<u64>().ok()?))
            })
            .filter(|(_, _, at)| at.saturating_add(TRIES_KEPT) > now)
            .collect())
    }

    /// Changes the count of this code; `None` leaves it.
    fn change(&self, next: impl FnOnce(u8) -> Option<u8>) -> io::Result<bool> {
        let _counting = lock(&COUNTING);
        let mut counts = self.read()?;
        let here = counts.iter().position(|(tag, _, _)| *tag == self.tag);
        let count = here.map_or(0, |at| counts.remove(at).1);
        let Some(next) = next(count) else {
            return Ok(false);
        };
        if next > 0 {
            counts.push((self.tag.clone(), next, contacts::now()));
        }
        let text: String = counts
            .iter()
            .map(|(tag, count, at)| format!("{tag} {count} {at}\n"))
            .collect();
        let folder = self.file.parent().unwrap_or(Path::new("."));
        std::fs::create_dir_all(folder)?;
        let mut aside = self.file.clone().into_os_string();
        aside.push(".new");
        match std::fs::remove_file(&aside) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
        create_private(Path::new(&aside), text.as_bytes())?;
        std::fs::rename(&aside, &self.file)?;
        sync_folder(folder)?;
        Ok(true)
    }

    /// Whether one more proof may be sent. It is counted on disk first, and
    /// what cannot be counted is not sent.
    pub(crate) fn take(&self) -> bool {
        self.change(|count| (count < MAX_WRONG).then(|| count + 1))
            .unwrap_or(false)
    }

    pub(crate) fn give_back(&self) {
        let _ = self.change(|count| count.checked_sub(1));
    }

    pub(crate) fn spent(&self) -> bool {
        let _counting = lock(&COUNTING);
        self.read().is_ok_and(|counts| {
            counts
                .iter()
                .any(|(tag, count, _)| *tag == self.tag && *count >= MAX_WRONG)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn proofs_are_counted_in_the_file_and_given_back() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("app/tries");
        let code = Code::random();
        let tries = || Tries::of(file.clone(), &code);
        // A member that showed the code costs nothing.
        for _ in 0..20 {
            assert!(tries().take());
            tries().give_back();
        }
        for _ in 0..MAX_WRONG {
            assert!(!tries().spent());
            assert!(tries().take());
        }
        assert!(tries().spent() && !tries().take());
        tries().give_back();
        assert!(!tries().spent() && tries().take() && !tries().take());
        // What cannot be counted is not sent.
        let nowhere = Tries::of(dir.path().join("app/tries/below"), &code);
        assert!(!nowhere.take());
        // Codes from long ago make room.
        let old = contacts::now() - TRIES_KEPT - 1;
        std::fs::write(&file, format!("{} 5 {old}\n", tries().tag)).unwrap();
        assert!(tries().take());
        assert_eq!(std::fs::read_to_string(&file).unwrap().lines().count(), 1);
    }
}
