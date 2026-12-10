//! Obsidian `%%…%%` comments on vault notes: listing a note's comments and
//! adding, editing, and removing one through the shared revision-checked
//! write path ([`Vault::edit_note_with_reason`]), so the bytes outside the
//! planned edit never change and a stale revision writes nothing. A scoped
//! client that may not write the note's folder is refused before any write;
//! hosts additionally gate their write tools on their own writable flag, as
//! for tasks.

use pkm_core::{Revision, comments::Comment};

use crate::{EditReceipt, Vault, VaultError};

impl Vault {
    /// A note's comments, read-only: anchored by the rules in
    /// [`pkm_core::comments`].
    pub fn list_comments(&self, path: &str) -> Result<Vec<Comment>, VaultError> {
        let note = self.read_note(path)?;
        Ok(pkm_core::comments::comments(note.source()))
    }

    /// Adds a comment on the byte range `start..end` of the note at
    /// `expected_revision` and returns the written note. Refuses a range
    /// that crosses a block boundary, overlaps an existing comment, or sits
    /// in code, and text that holds `%%`.
    pub fn add_comment(
        &self,
        path: &str,
        expected_revision: Revision,
        start: usize,
        end: usize,
        text: &str,
    ) -> Result<EditReceipt, VaultError> {
        self.add_comment_with_reason(path, expected_revision, start, end, text, None)
    }

    /// Like [`Vault::add_comment`], recording `reason` in the audit log.
    pub fn add_comment_with_reason(
        &self,
        path: &str,
        expected_revision: Revision,
        start: usize,
        end: usize,
        text: &str,
        reason: Option<&str>,
    ) -> Result<EditReceipt, VaultError> {
        self.check_write(std::path::Path::new(path))?;
        let note = self.read_note(path)?;
        let edit = pkm_core::comments::add_comment(note.source(), start, end, text)
            .map_err(VaultError::Comment)?;
        self.edit_note_with_reason(
            path,
            expected_revision,
            edit.range,
            &edit.replacement,
            reason,
        )
    }

    /// Replaces the text of `comment` (as [`Vault::list_comments`] reported
    /// it) in the note at `expected_revision`.
    pub fn edit_comment(
        &self,
        path: &str,
        expected_revision: Revision,
        comment: &Comment,
        text: &str,
    ) -> Result<EditReceipt, VaultError> {
        self.edit_comment_with_reason(path, expected_revision, comment, text, None)
    }

    /// Like [`Vault::edit_comment`], recording `reason` in the audit log.
    pub fn edit_comment_with_reason(
        &self,
        path: &str,
        expected_revision: Revision,
        comment: &Comment,
        text: &str,
        reason: Option<&str>,
    ) -> Result<EditReceipt, VaultError> {
        self.check_write(std::path::Path::new(path))?;
        let note = self.read_note(path)?;
        let edit = pkm_core::comments::edit_comment_text(note.source(), comment, text)
            .map_err(VaultError::Comment)?;
        self.edit_note_with_reason(
            path,
            expected_revision,
            edit.range,
            &edit.replacement,
            reason,
        )
    }

    /// Removes `comment` (as [`Vault::list_comments`] reported it) from the
    /// note at `expected_revision`; the annotated text stays.
    pub fn remove_comment(
        &self,
        path: &str,
        expected_revision: Revision,
        comment: &Comment,
    ) -> Result<EditReceipt, VaultError> {
        self.remove_comment_with_reason(path, expected_revision, comment, None)
    }

    /// Like [`Vault::remove_comment`], recording `reason` in the audit log.
    pub fn remove_comment_with_reason(
        &self,
        path: &str,
        expected_revision: Revision,
        comment: &Comment,
        reason: Option<&str>,
    ) -> Result<EditReceipt, VaultError> {
        self.check_write(std::path::Path::new(path))?;
        let note = self.read_note(path)?;
        let edit = pkm_core::comments::remove_comment(note.source(), comment)
            .map_err(VaultError::Comment)?;
        self.edit_note_with_reason(
            path,
            expected_revision,
            edit.range,
            &edit.replacement,
            reason,
        )
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    #[test]
    fn a_comment_round_trips_in_a_vault() {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("Plan.md"), "A target word here.\n").unwrap();
        let vault = Vault::open(root.path()).unwrap();
        let note = vault.read_note("Plan.md").unwrap();
        let receipt = vault
            .add_comment("Plan.md", note.revision(), 2, 8, "note")
            .unwrap();
        assert_eq!(receipt.note.source(), "A %%>%%target%%note%% word here.\n");
        let listed = vault.list_comments("Plan.md").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].text, "note");
    }
}
