//! The AI workspace's files: skills, agents, their memory, conversations and cards,
//! each in its own folder under `.frostflake/` (`pkm_core::ai_files`).
//!
//! These operations reach those folders and nothing else. Writes are
//! the vault's ordinary staged, revision-checked config writes; removing a
//! file moves it to the vault's trash, where it can be restored.

use std::{io, path::Path};

use cap_fs_ext::DirExt;
use pkm_core::{
    Revision,
    agent_rules::{MAX_RULE, RULES_FILE, add_rule, new_rules_file, rule_line, rules_text},
    ai_files::{
        CHATS_FOLDER, LIVE_FOLDER, Stored, is_ai_folder, is_ai_path, parse_event, split_event_path,
    },
};

use crate::{Vault, VaultError, audit::PlannedWrite, durable};

/// Largest AI file read or written.
const MAX_BYTES: u64 = pkm_sync::excludes::MAX_SETTINGS_BYTES;

impl Vault {
    /// Every AI file in `folder` (one of the AI folders), sorted. Links and names
    /// this app would not write are left out.
    pub fn list_ai_files(&self, folder: &str) -> Result<Vec<String>, VaultError> {
        if !is_ai_folder(folder) {
            return Err(VaultError::InvalidConfigPath);
        }
        let mut directory = self.root.try_clone()?;
        for part in folder.split('/') {
            directory = match directory.open_dir_nofollow(part) {
                Ok(next) => next,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
                Err(error) => return Err(error.into()),
            };
        }
        let mut out = Vec::new();
        for entry in directory.entries()? {
            let entry = entry?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let kind = entry.file_type()?;
            let path = format!("{folder}/{name}");
            if kind.is_file() && is_ai_path(&path) {
                out.push(path);
            } else if kind.is_dir()
                && folder == CHATS_FOLDER
                && let Ok(chat) = directory.open_dir_nofollow(&name)
            {
                for event in chat.entries()? {
                    let event = event?;
                    if let Ok(name) = event.file_name().into_string()
                        && event.file_type()?.is_file()
                        && is_ai_path(&format!("{path}/{name}"))
                    {
                        out.push(format!("{path}/{name}"));
                    }
                }
            }
        }
        out.sort();
        Ok(out)
    }

    /// The text and revision of one AI file, or `None` when it is gone.
    pub fn read_ai_file(&self, path: &str) -> Result<Option<(String, Revision)>, VaultError> {
        if !is_ai_path(path) {
            return Err(VaultError::InvalidConfigPath);
        }
        let Some(text) = self.read_config(path)? else {
            return Ok(None);
        };
        let revision = Revision::of(text.as_bytes());
        Ok(Some((text, revision)))
    }

    /// Several AI files at once. One that is gone, damaged, too large or
    /// unreadable is `None`, so it cannot hide the others.
    pub fn read_ai_files(
        &self,
        paths: &[String],
    ) -> Result<Vec<Option<(String, Revision)>>, VaultError> {
        paths
            .iter()
            .map(|path| match self.read_ai_file(path) {
                Err(VaultError::InvalidConfigPath) => Err(VaultError::InvalidConfigPath),
                other => Ok(other.unwrap_or_default()),
            })
            .collect()
    }

    /// Creates (`expected: None`) or replaces an AI file. A stale revision,
    /// or a file that already exists, writes nothing and fails with `conflict`.
    pub fn write_ai_file(
        &self,
        path: &str,
        text: &str,
        expected: Option<Revision>,
    ) -> Result<Revision, VaultError> {
        // The rules for every AI are an ordinary note: this only starts them.
        let rules = path == RULES_FILE && expected.is_none();
        if !rules && !is_ai_path(path) {
            return Err(VaultError::InvalidConfigPath);
        }
        if text.len() as u64 > MAX_BYTES {
            return Err(VaultError::TooLarge {
                size: text.len() as u64,
                limit: MAX_BYTES,
            });
        }
        let revision = Revision::of(text.as_bytes());
        if rules {
            self.create_rules(text)?;
            return Ok(revision);
        }
        // The picture of an answer under way is written every few seconds and
        // gone at its end; the answer itself is recorded.
        if path.starts_with(LIVE_FOLDER) {
            self.write_config(path, expected, text)?;
            return Ok(revision);
        }
        self.audited(
            PlannedWrite {
                kind: "ai_file",
                batch: None,
                path,
                new_path: None,
                base: expected,
                planned: revision,
                start: 0,
                end: 0,
                inserted: text.len(),
                reason: None,
            },
            || self.write_config(path, expected, text),
            |_| None,
        )?;
        Ok(revision)
    }

    /// The user's rules for every AI, as this client may read them.
    pub fn agent_rules(&self) -> Option<String> {
        let note = self.read_note(RULES_FILE).ok()?;
        rules_text(note.source())
    }

    /// Adds one rule to `AGENTS.md`, which is made when it is not there.
    /// Returns the line, and whether it was added: a rule is kept once.
    pub fn add_agent_rule(&self, rule: &str) -> Result<(String, bool), VaultError> {
        let line = rule_line(rule).ok_or_else(|| VaultError::Attachment {
            code: "invalid_rule",
            message: format!("a rule is one sentence of at most {MAX_RULE} characters"),
        })?;
        let note = match self.read_note(RULES_FILE) {
            Ok(note) => note,
            Err(error) if error.code() == "note_not_found" => {
                self.create_rules(&new_rules_file(&line))?;
                return Ok((line, true));
            }
            Err(error) => return Err(error),
        };
        let Some((at, text)) = add_rule(note.source(), &line) else {
            return Ok((line, false));
        };
        self.edit_note_with_reason(
            RULES_FILE,
            note.revision(),
            at..at,
            &text,
            Some("A rule for every AI"),
        )?;
        Ok((line, true))
    }

    fn create_rules(&self, text: &str) -> Result<(), VaultError> {
        let path = Path::new(RULES_FILE);
        self.check_write(path)?;
        self.refuse_case_collision(RULES_FILE)?;
        if self.root.symlink_metadata(path).is_ok() {
            return Err(VaultError::Attachment {
                code: "destination_exists",
                message: format!("{RULES_FILE} is there already"),
            });
        }
        self.create_file_bytes(RULES_FILE, text.as_bytes())
    }

    /// Moves an AI file to the vault's trash and returns where it went.
    /// `expected: None` is for a file nobody could read (too large or not
    /// text), so nobody knows its revision; one that can be read is refused
    /// with `conflict`, because its text has to be seen first.
    pub fn trash_ai_file(
        &self,
        path: &str,
        expected: Option<Revision>,
    ) -> Result<String, VaultError> {
        if !is_ai_path(path) {
            return Err(VaultError::InvalidConfigPath);
        }
        let _guard = crate::SAVE_LOCK
            .lock()
            .map_err(|_| io::Error::other("vault save lock is poisoned"))?;
        let limit = if expected.is_some() {
            MAX_BYTES
        } else {
            u64::MAX
        };
        let bytes = self
            .read_vault_file(path, limit)?
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
        let current = Revision::of(&bytes);
        let agreed = match expected {
            Some(expected) => current == expected,
            None => bytes.len() as u64 > MAX_BYTES || std::str::from_utf8(&bytes).is_err(),
        };
        if !agreed {
            return Err(pkm_core::EditError::StaleRevision { actual: current }.into());
        }
        let trash_path = self.free_trash_path(path, &[]);
        let (from, name) = self.config_location(path)?;
        let (folder, trash_name) = trash_path
            .rsplit_once('/')
            .ok_or(VaultError::InvalidTrashPath)?;
        let mut to = self.root.try_clone()?;
        for part in folder.split('/') {
            match to.create_dir(part) {
                Ok(()) => durable::sync_directory_after(&to, "move_directories")?,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
            to = to.open_dir_nofollow(part)?;
        }
        self.audited(
            PlannedWrite {
                kind: "delete",
                batch: None,
                path,
                new_path: Some(&trash_path),
                base: Some(current),
                planned: current,
                start: 0,
                end: 0,
                inserted: 0,
                reason: None,
            },
            || {
                crate::rename::rename_no_replace(
                    &from,
                    std::ffi::OsStr::new(&name),
                    &to,
                    std::ffi::OsStr::new(trash_name),
                )?;
                durable::sync_directory_after(&from, "move_directories")?;
                durable::sync_directory_after(&to, "move_directories")?;
                Ok(())
            },
            |_| None,
        )?;
        self.write_trash_meta(&trash_path, path);
        Ok(trash_path)
    }

    /// Every agent conversation: the chat's ID and its events in name order.
    /// Files that are not events are skipped.
    pub fn agent_chats(&self) -> Result<Vec<(String, Vec<Stored>)>, VaultError> {
        let mut chats: Vec<(String, Vec<Stored>)> = Vec::new();
        for path in self.list_ai_files(CHATS_FOLDER)? {
            let Some((chat, id)) = split_event_path(&path) else {
                continue;
            };
            // One file that cannot be read must not hide the others.
            let Ok(Some((text, _))) = self.read_ai_file(&path) else {
                continue;
            };
            let Some(event) = parse_event(&text) else {
                continue;
            };
            let stored = Stored {
                id: id.to_owned(),
                event,
            };
            match chats.last_mut() {
                Some((last, events)) if last == chat => events.push(stored),
                _ => chats.push((chat.to_owned(), vec![stored])),
            }
        }
        Ok(chats)
    }
}
