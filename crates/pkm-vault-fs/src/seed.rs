//! Default-vault seeding: one pure plan, hosts only write bytes.
//!
//! [`seed_plan`] plans every file a new vault starts with from the date
//! alone: `.frostflake/types.json` with the default object types, their
//! templates and bases, the Inbox and Tasks bases, the task filter, a
//! Templates/Daily.md for the daily folder convention (`Daily/YYYY-MM-DD.md`),
//! and a few short starter notes. Desktop writes the plan through
//! [`Vault::seed`]; the web app plans through WASM `pkm_seed_plan` and
//! writes each file through its store. Nothing here runs for a vault opened
//! from disk.

use std::io::{self, Write};
use std::path::{Component, Path};

use cap_fs_ext::DirExt;
use cap_tempfile::TempDir;

use crate::{Vault, VaultError};

pub use pkm_objects::seed::{SeedFile, seed_plan};

/// The error seeding a vault that already holds files.
fn not_empty() -> VaultError {
    VaultError::Object {
        code: "vault_not_empty",
        message:
            "this folder is not empty; choose an empty folder for a new vault, or open it instead"
                .into(),
        related_path: None,
        detail: None,
    }
}

impl Vault {
    /// Seeds a new vault: checks the folder is empty, then writes every
    /// file of [`seed_plan`] for today's date through the audited staged
    /// write (folders created, `sync_file` before each commit). A
    /// non-empty folder is refused before anything is written, as
    /// `prepare_new` refuses it on desktop. Never called for a vault
    /// opened from disk.
    pub fn seed(&self) -> Result<(), VaultError> {
        let today = today_string()?;
        let plan = seed_plan(&today);
        self.seed_with(&today, &plan)
    }

    /// [`Vault::seed`] with the date and plan given, for tests: the write
    /// path is the same.
    pub fn seed_with(&self, _today: &str, plan: &[SeedFile]) -> Result<(), VaultError> {
        if self.root.entries()?.next().is_some() {
            return Err(not_empty());
        }
        // The plan is written once; a second write of the same path in one
        // run is a caller bug, and the hard link refuses it (AlreadyExists).
        for file in plan {
            self.check_write(Path::new(&file.path))?;
        }
        for file in plan {
            self.write_seed_file(file).map_err(|error| match error {
                VaultError::Io(inner) if inner.kind() == io::ErrorKind::AlreadyExists => {
                    VaultError::Object {
                        code: "vault_not_empty",
                        message: format!(
                            "the seed file {:?} could not be written: it already exists",
                            file.path
                        ),
                        related_path: Some(file.path.clone()),
                        detail: None,
                    }
                }
                other => other,
            })?;
        }
        Ok(())
    }

    fn write_seed_file(&self, file: &SeedFile) -> Result<(), VaultError> {
        let path = Path::new(&file.path);
        let mut components = path.components();
        let Some(Component::Normal(name)) = components.next_back() else {
            return Err(VaultError::InvalidNotePath);
        };
        let mut directory = self.root.try_clone()?;
        let mut created_here = Vec::new();
        for component in components {
            let Component::Normal(folder) = component else {
                return Err(VaultError::InvalidNotePath);
            };
            match directory.open_dir_nofollow(folder) {
                Ok(next) => directory = next,
                Err(error) if error.kind() == io::ErrorKind::NotFound => {
                    match directory.create_dir(folder) {
                        Ok(()) => {
                            created_here.push(directory.try_clone()?);
                        }
                        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                        Err(error) => return Err(error.into()),
                    }
                    let next = directory.open_dir_nofollow(folder)?;
                    directory = next;
                }
                Err(error) => return Err(error.into()),
            }
        }
        for parent in &created_here {
            crate::durable::sync_directory_after(parent, "seed_folder")?;
        }
        let text = String::from_utf8_lossy(&file.bytes).into_owned();
        let planned = pkm_core::Note::from_source(text).revision();
        let stage = format!("seed-{}", file.path.replace('/', "-"));
        let write = || -> Result<(), VaultError> {
            let temp = TempDir::new_in(&directory)?;
            let mut staged = temp.create(&stage)?;
            staged.write_all(&file.bytes)?;
            crate::durable::sync_file(&staged, "seed_file")?;
            drop(staged);
            temp.hard_link(&stage, &directory, name)?;
            crate::durable::sync_directory_after(&directory, "seed_file_directory")?;
            Ok(())
        };
        self.audited(
            crate::audit::PlannedWrite {
                kind: "seed_vault",
                batch: None,
                path: &file.path,
                new_path: None,
                base: None,
                planned,
                start: 0,
                end: 0,
                inserted: file.bytes.len(),
                reason: None,
            },
            write,
            |_| None,
        )
    }
}

/// Today's date (`YYYY-MM-DD`) in the system's zone, for [`Vault::seed`].
fn today_string() -> Result<String, VaultError> {
    let now = crate::typed::resolve_now(None, None)?;
    let clock = crate::typed::local_time(&now)?;
    Ok(format!(
        "{:04}-{:02}-{:02}",
        clock.year, clock.month, clock.day
    ))
}
