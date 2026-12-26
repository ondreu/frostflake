//! This device's contacts with the others ([`pkm_mesh::contacts`]), in its
//! private state folder.

use std::{
    fs, io,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub use pkm_mesh::contacts::{Contact, Contacts, Via};

pub const FILE: &str = "contacts";

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_secs())
}

pub fn load(dir: &Path) -> Contacts {
    fs::read_to_string(dir.join(FILE))
        .map(|text| Contacts::from_text(&text))
        .unwrap_or_default()
}

/// Writes the file whole under a new name, then renames it over the old
/// one, so a crash leaves the old or the new contacts, never a mix.
pub fn save(dir: &Path, contacts: &Contacts) -> io::Result<()> {
    let aside = dir.join(format!("{FILE}.new"));
    let _ = fs::remove_file(&aside);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&aside)?;
    io::Write::write_all(&mut file, contacts.to_text().as_bytes())?;
    file.sync_all()?;
    fs::rename(&aside, dir.join(FILE))
}
