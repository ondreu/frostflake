//! The user's own rules for the Inbox and daily notes, kept in the vault
//! (`.frostflake/rules.json`) and decided by `pkm-rules`. Saving a rule
//! writes that one file; no note is touched.

use pkm_daily::DailySettings;
use pkm_rules::{Change, NoteFacts, RULES_PATH, Trial, VaultRules};

use crate::{Vault, VaultError};

impl Vault {
    /// The vault's rules; none for a vault without the file.
    pub fn rules(&self) -> Result<VaultRules, VaultError> {
        VaultRules::parse(self.read_config(RULES_PATH)?.as_deref()).map_err(VaultError::Rule)
    }

    /// Saves one page's part of the rules and keeps the other. A rule that
    /// new notes could not follow is refused. Unreadable rules are replaced.
    pub fn save_rules(&self, change: Change) -> Result<VaultRules, VaultError> {
        let before = self.config_revision(RULES_PATH)?;
        let rules = match self.rules() {
            Err(VaultError::Rule(_)) => VaultRules::parse(None).map_err(VaultError::Rule)?,
            rules => rules?,
        }
        .with(change);
        let text = rules
            .text(self.is_object_notebook()?)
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
        Ok(self
            .markdown_paths()?
            .iter()
            .filter_map(|path| {
                let note = self.read_note(path).ok()?;
                inbox.entry(&templates, &NoteFacts::new(path, note.source()))
            })
            .collect())
    }
}
