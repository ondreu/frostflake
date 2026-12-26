//! The user's own rules for the Inbox and daily notes, kept in the vault
//! (`.frostflake/rules.json`) and decided by `pkm-rules`. Saving a rule
//! writes that one file; no note is touched.

use crate::note_cache::Need;
use pkm_daily::DailySettings;
use pkm_rules::{Change, NoteFacts, RULES_PATH, Trial, VaultRules};

use crate::{Vault, VaultError};

/// Which notes are in the Inbox under one rule.
#[derive(Default)]
pub(crate) struct KnownInbox {
    under: String,
    /// By a hash of the path: a mark of the file, whose last bit says yes.
    notes: std::collections::HashMap<u64, u64>,
}

impl Vault {
    /// The vault's rules; none for a vault without the file. A file that is no
    /// text, or far too long, is as unreadable as one that is not JSON.
    pub fn rules(&self) -> Result<VaultRules, VaultError> {
        let text = match self.read_config(RULES_PATH) {
            Err(VaultError::NotText | VaultError::TooLarge { .. }) => Some(String::new()),
            Err(VaultError::Io(error)) if error.kind() == std::io::ErrorKind::InvalidData => {
                Some(String::new())
            }
            text => text?,
        };
        VaultRules::parse(text.as_deref()).map_err(VaultError::Rule)
    }

    /// [`Vault::rules`] for what must not fail: unreadable ones are none.
    pub(crate) fn rules_or_none(&self) -> Result<VaultRules, VaultError> {
        match self.rules() {
            Err(VaultError::Rule(_)) => VaultRules::parse(None).map_err(VaultError::Rule),
            rules => rules,
        }
    }

    /// Saves one page's part of the rules and keeps the other. A rule that
    /// new notes could not follow is refused. Unreadable rules are replaced.
    pub fn save_rules(&self, change: Change) -> Result<VaultRules, VaultError> {
        let before = self.config_revision(RULES_PATH)?;
        let rules = self.rules_or_none()?.with(change);
        let text = rules
            .text(self.is_object_notebook()?, &self.templates_folder())
            .map_err(VaultError::Rule)?;
        self.write_config(RULES_PATH, before, &text)?;
        Ok(rules)
    }

    /// How many notes a rule finds, before it is saved. Reads only.
    pub fn preview_rule(
        &self,
        change: Change,
        settings: &DailySettings,
        day: &str,
    ) -> Result<serde_json::Value, VaultError> {
        let mut trial = Trial::new(
            change,
            self.is_object_notebook()?,
            &self.templates_folder(),
            settings,
            day,
        )
        .map_err(VaultError::Rule)?;
        for path in self.markdown_paths()? {
            if let Ok(note) = self.read_note(&path) {
                trial.note(&path, note.source());
            }
        }
        Ok(trial.finish())
    }

    /// Changes the tag that makes a checkbox a task ("": every checkbox).
    /// The rest of `.frostflake/tasks.json` stays.
    pub fn save_task_filter(&self, filter: &str) -> Result<(), VaultError> {
        let path = crate::tasks::TASKS_SETTINGS_PATH;
        let before = self.config_revision(path)?;
        let text = pkm_rules::tasks_with_filter(self.read_config(path)?.as_deref(), filter)
            .map_err(VaultError::Rule)?;
        self.write_config(path, before, &text)
    }

    pub(crate) fn is_object_notebook(&self) -> Result<bool, VaultError> {
        Ok(self.notebook_kind()? == pkm_objects::notebook::NotebookKind::Objects)
    }

    pub(crate) fn markdown_paths(&self) -> Result<Vec<String>, VaultError> {
        let mut paths = self.list_paths()?;
        paths.retain(|path| path.to_ascii_lowercase().ends_with(".md"));
        Ok(paths)
    }

    /// Every note in the Inbox, for a listing or a count.
    pub(crate) fn inbox_entries(&self) -> Result<Vec<pkm_rules::InboxEntry>, VaultError> {
        let inbox = self.rules()?.inbox;
        let templates = self.templates_folder();
        // Which notes are in it follows from what the index knows of them, and
        // is known already for those that are as they were.
        let under = format!("{inbox:?} {templates}");
        let mut known = self
            .known_inbox
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if known.under != under {
            *known = KnownInbox {
                under,
                ..KnownInbox::default()
            };
        }
        let mut waiting = Vec::new();
        let mut seen = 0;
        self.scan_notes(Need::Properties, |_| true)?
            .each_marked(|_, path, mark, parsed| {
                seen += 1;
                let key = crate::found_tasks::key_of(path);
                let mark = mark & !1;
                let before = known.notes.get(&key).copied();
                let is_in = match before.filter(|before| mark != 0 && before & !1 == mark) {
                    Some(before) => before & 1 == 1,
                    None => {
                        let Some(parsed) = parsed()? else {
                            return Ok(());
                        };
                        let fields = parsed.properties().as_ref().clone();
                        let facts = NoteFacts::known(path, fields, parsed.tags());
                        let is_in = inbox.lists(&templates, &facts).is_some();
                        known.notes.insert(key, mark | u64::from(is_in));
                        is_in
                    }
                };
                if is_in {
                    waiting.push(path.to_owned());
                }
                Ok(())
            })?;
        if known.notes.len() > 2 * seen + 1024 {
            known.notes.clear();
        }
        drop(known);
        Ok(waiting
            .iter()
            .filter_map(|path| {
                let note = self.read_note(path).ok()?;
                inbox.entry(&templates, &NoteFacts::new(path, note.source()))
            })
            .collect())
    }
}
