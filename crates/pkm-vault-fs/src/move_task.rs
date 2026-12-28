//! Moving one task to another note or under another heading, planned by
//! [`pkm_retrieval::task_move`]. The target is written first and the task is
//! removed second, each at the revision that was read. When the removal
//! fails, the copy is taken back if the task is still in its old place and
//! nobody changed the target since; otherwise it stays, so a failure can
//! leave the task twice and never loses it.

use std::path::Path;

use pkm_core::transaction::Patch;
use pkm_core::{EditError, Note};
use pkm_retrieval::metadata;
use pkm_retrieval::task_move::{MoveOne, plan_move_one};
use serde::Serialize;

use crate::{EditReceipt, Vault, VaultError};

/// What to move where; see [`Vault::move_task`].
#[derive(Clone, Debug)]
pub struct MoveTaskRequest<'a> {
    /// The note the task leaves.
    pub path: &'a str,
    /// 1-based line of the task, or its trailing block id.
    pub line: Option<usize>,
    pub task_id: Option<&'a str>,
    /// The note it goes to, which must exist; `None` moves it inside `path`.
    pub target_path: Option<&'a str>,
    /// Put it at the end of what stands directly under this heading, not at
    /// the end of the note.
    pub heading: Option<&'a str>,
    pub expected_revision: &'a str,
    /// When given, the other note must still be at this revision.
    pub expected_target_revision: Option<&'a str>,
    pub reason: Option<&'a str>,
    /// Plan only.
    pub dry_run: bool,
}

#[derive(Debug, Serialize)]
pub struct MoveTaskReceipt {
    pub path: String,
    pub target_path: String,
    /// Tasks that moved (or would move): the one asked for and those under it.
    pub moved: usize,
    /// Whether anything was written.
    pub changed: bool,
    pub dry_run: bool,
    /// The lines that moved, as they are in their new place.
    pub text: String,
    /// The task's 1-based line in the target afterwards.
    pub line: usize,
    /// The note's revision afterwards.
    pub revision: String,
    pub target_revision: String,
}

fn refused(code: &'static str, message: String) -> VaultError {
    VaultError::Attachment { code, message }
}

fn insertion(plan: &MoveOne) -> Patch {
    Patch {
        start_byte: plan.at,
        end_byte: plan.at,
        replacement: plan.text.clone(),
    }
}

fn removal(plan: &MoveOne) -> Patch {
    Patch {
        start_byte: plan.removal.0,
        end_byte: plan.removal.1,
        replacement: String::new(),
    }
}

/// The 1-based line of the byte `at`.
fn line_of(text: &str, at: usize) -> usize {
    text[..at].matches('\n').count() + 1
}

impl Vault {
    /// Takes one task out of a note, with everything indented under it, and
    /// puts it at the end of another note or under a heading. The vault's
    /// task filter says which checkboxes are tasks, as for
    /// [`Vault::edit_task`].
    pub fn move_task(&self, request: MoveTaskRequest<'_>) -> Result<MoveTaskReceipt, VaultError> {
        self.move_task_with(request, || {})
    }

    /// [`Vault::move_task`], with a step between its two writes for tests.
    fn move_task_with(
        &self,
        request: MoveTaskRequest<'_>,
        between: impl FnOnce(),
    ) -> Result<MoveTaskReceipt, VaultError> {
        let MoveTaskRequest {
            path,
            line,
            task_id,
            target_path,
            heading,
            expected_revision,
            expected_target_revision,
            reason,
            dry_run,
        } = request;
        crate::audit::valid_reason(reason)?;
        let target_path = target_path.unwrap_or(path);
        for path in [path, target_path] {
            if !path.to_ascii_lowercase().ends_with(".md") {
                return Err(refused(
                    "not_a_note",
                    format!("{path:?} is not a note path: both are .md files"),
                ));
            }
        }
        let same = path == target_path;
        if !same && pkm_core::paths::path_key(path) == pkm_core::paths::path_key(target_path) {
            return Err(refused(
                "invalid_request",
                format!(
                    "{path} and {target_path} are the same note; to move the task inside it, \
                     leave target_path out"
                ),
            ));
        }
        let note = self.read_note(path)?;
        if expected_revision != note.revision().to_string() {
            return Err(VaultError::Edit(EditError::StaleRevision {
                actual: note.revision(),
            }));
        }
        // Both are checked before the first write: a copy without the
        // removal would leave the task twice.
        if !dry_run {
            self.check_write(Path::new(path))?;
            self.check_write(Path::new(target_path))?;
        }
        let other = if same {
            None
        } else {
            Some(self.read_note(target_path).map_err(|error| {
                if error.code() == "note_not_found" {
                    refused(
                        "note_not_found",
                        format!(
                            "there is no note at {target_path}; create it first or name another \
                             note. Nothing was written."
                        ),
                    )
                } else {
                    error
                }
            })?)
        };
        let target = other.as_ref().unwrap_or(&note);
        if let Some(expected) = expected_target_revision
            && expected != target.revision().to_string()
        {
            return Err(refused(
                "conflict",
                format!(
                    "{target_path} changed since revision {expected}; it is now {}. \
                     Nothing was written.",
                    target.revision()
                ),
            ));
        }
        let filter = self.task_filter()?;
        let tasks = metadata::tasks_filtered(
            note.source(),
            (!filter.is_empty()).then_some(filter.as_str()),
        );
        let task = crate::digest::find_task(&tasks, line, task_id).ok_or_else(|| {
            VaultError::InvalidTaskText(
                if filter.is_empty() {
"no such task line or id in this note; list_tasks gives the lines".to_owned() } else { format!("no such task line or id in this note; list_tasks gives the lines. In this vault only a checkbox tagged {filter} is a task") },
            )
        })?;
        let plan = plan_move_one(
            note.source(),
            task.start_byte,
            other.as_ref().map(Note::source),
            heading,
        )
        .map_err(|code| not_planned(code, target_path, heading))?;

        let mut patches = vec![insertion(&plan)];
        if same {
            patches.push(removal(&plan));
            patches.sort_by_key(|patch| (patch.start_byte, patch.end_byte));
        }
        // The first moved byte in the target as planned, after the line
        // break that may lead the inserted text.
        let text = plan.text.trim_start_matches(['\r', '\n']);
        let mut first = plan.at + plan.text.len() - text.len();
        if same && plan.at >= plan.removal.1 {
            first -= plan.removal.1 - plan.removal.0;
        }
        let mut receipt = MoveTaskReceipt {
            path: path.to_owned(),
            target_path: target_path.to_owned(),
            // Counted without the old indent: four columns of it would read
            // as code.
            moved: metadata::tasks(text).len(),
            changed: false,
            dry_run,
            text: text.to_owned(),
            line: 0,
            revision: note.revision().to_string(),
            target_revision: target.revision().to_string(),
        };
        if dry_run {
            let planned = pkm_core::transaction::apply_patches(target.source(), &patches)
                .map_err(|error| refused("invalid_range", format!("{error:?}")))?;
            receipt.line = line_of(&planned, first);
            return Ok(receipt);
        }
        let filled = self
            .edit_note_patches(target_path, target.revision(), &patches, reason)
            .map_err(|error| {
                if same || !error.is_sync_failed() {
                    return error;
                }
                refused(
                    "task_copied_not_removed",
                    format!(
                        "the task was added to {target_path}, but that could not be confirmed on \
                         disk, so it was not removed from {path}. It is now in both notes and \
                         nothing is lost."
                    ),
                )
            })?;
        receipt.changed = true;
        receipt.line = line_of(filled.note.source(), filled.saved_at(first));
        receipt.target_revision = filled.note.revision().to_string();
        if same {
            receipt.revision.clone_from(&receipt.target_revision);
            return Ok(receipt);
        }
        between();
        match self.edit_note_patches(path, note.revision(), &[removal(&plan)], reason) {
            Ok(left) => {
                receipt.revision = left.note.revision().to_string();
                Ok(receipt)
            }
            // The removal is visible: the task moved, but a crash now could
            // bring its old line back. The copy must stay.
            Err(error) if error.is_sync_failed() => Err(error),
            Err(error) => {
                Err(self.not_removed(path, &note, target_path, &filled, &plan, reason, &error))
            }
        }
    }

    /// What to say when the task was added to the target but not removed from
    /// its note, after trying to take the copy back. The copy is taken back
    /// only when the task is still in its note for certain.
    #[allow(clippy::too_many_arguments)]
    fn not_removed(
        &self,
        path: &str,
        note: &Note,
        target_path: &str,
        filled: &EditReceipt,
        plan: &MoveOne,
        reason: Option<&str>,
        error: &VaultError,
    ) -> VaultError {
        let lines = &note.source()[plan.removal.0..plan.removal.1];
        let count = |text: &str| text.matches(lines).count();
        let still_there = !matches!(error, VaultError::RecoveryRequired { .. })
            && self
                .read_note(path)
                .is_ok_and(|now| count(now.source()) >= count(note.source()));
        if !still_there {
            return refused(
                "task_copied_not_removed",
                format!(
                    "the task was added to {target_path}, but it could not be removed from \
                     {path}: {error}. The copy in {target_path} stays, so nothing is lost; read \
                     both notes and remove the task from {path} if it is still there."
                ),
            );
        }
        let start = filled.saved_at(plan.at);
        let end = start + plan.text.len();
        let taken_back = filled.note.source().get(start..end) == Some(plan.text.as_str())
            && match self.edit_note_patches(
                target_path,
                filled.note.revision(),
                &[Patch {
                    start_byte: start,
                    end_byte: end,
                    replacement: String::new(),
                }],
                reason,
            ) {
                Ok(_) => true,
                Err(error) => error.is_sync_failed(),
            };
        if taken_back {
            let code = match error {
                VaultError::Edit(EditError::StaleRevision { .. }) => "conflict",
                error => error.code(),
            };
            return refused(
                code,
                format!(
                    "the task could not be removed from {path}: {error}. It was not moved: it is \
                     still in {path}, and its copy was taken out of {target_path} again. Read \
                     both notes and retry with their current revisions."
                ),
            );
        }
        refused(
            "task_copied_not_removed",
            format!(
                "the task was added to {target_path} but not removed from {path}: {error}. It is \
                 now in both notes and nothing is lost; read both and remove the one that is not \
                 wanted."
            ),
        )
    }
}

/// The planner's refusal in words.
fn not_planned(code: &'static str, target_path: &str, heading: Option<&str>) -> VaultError {
    let message = match code {
        "task_not_a_list_line" => {
            "this task is not a plain list line (it may stand in a quote or a callout), so it \
             cannot be moved with what is under it; move it with edit_note"
                .to_owned()
        }
        "heading_not_found" => format!(
            "{target_path} has no heading {:?}; read the note and give the heading's text as it \
             is there, or leave heading out for the end of the note",
            heading.unwrap_or_default()
        ),
        "task_already_there" => format!(
            "the task is already at that place in {target_path}; name another heading or another \
             note"
        ),
        "task_place_unfit" => format!(
            "at that place in {target_path} the lines would not be a task any more, for instance \
             because a code block above is not closed; correct the note or name another heading"
        ),
        code => format!("the task cannot be moved ({code})"),
    };
    refused(code, format!("{message}. Nothing was written."))
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;

    const FROM: &str = "# From\n- [ ] Sand\n  - 80 grit\n- [ ] Paint\n";
    const TO: &str = "# To\n\nend";

    fn vault() -> (tempfile::TempDir, Vault) {
        let root = tempfile::tempdir().unwrap();
        fs::write(root.path().join("From.md"), FROM).unwrap();
        fs::write(root.path().join("To.md"), TO).unwrap();
        fs::create_dir(root.path().join(".frostflake")).unwrap();
        fs::write(
            root.path().join(".frostflake/tasks.json"),
            r#"{"filter":""}"#,
        )
        .unwrap();
        let vault = Vault::open(root.path()).unwrap();
        (root, vault)
    }

    fn revision(text: &str) -> String {
        Note::from_source(text.to_owned()).revision().to_string()
    }

    /// Moves "Sand" while `between` happens after the first write.
    fn interrupted(vault: &Vault, between: impl FnOnce()) -> (&'static str, String) {
        let error = vault
            .move_task_with(
                MoveTaskRequest {
                    path: "From.md",
                    line: Some(2),
                    task_id: None,
                    target_path: Some("To.md"),
                    heading: None,
                    expected_revision: &revision(FROM),
                    expected_target_revision: None,
                    reason: None,
                    dry_run: false,
                },
                between,
            )
            .unwrap_err();
        (error.code(), error.to_string())
    }

    #[test]
    fn a_copy_is_taken_back_when_the_note_changed_meanwhile() {
        let (root, vault) = vault();
        let (from, to) = (root.path().join("From.md"), root.path().join("To.md"));
        let changed = format!("{FROM}more\n");
        let (code, message) = interrupted(&vault, || {
            assert!(fs::read_to_string(&to).unwrap().contains("Sand"));
            fs::write(&from, &changed).unwrap();
        });
        assert_eq!(code, "conflict");
        assert!(message.contains("was not moved"), "{message}");
        assert_eq!(fs::read_to_string(&from).unwrap(), changed);
        assert_eq!(fs::read_to_string(&to).unwrap(), TO);
    }

    #[test]
    fn a_copy_stays_when_the_target_changed_too() {
        let (root, vault) = vault();
        let (from, to) = (root.path().join("From.md"), root.path().join("To.md"));
        let changed = format!("{FROM}more\n");
        let theirs = format!("{TO}\n- [ ] Sand\n  - 80 grit\ntheirs\n");
        let (code, message) = interrupted(&vault, || {
            fs::write(&from, &changed).unwrap();
            fs::write(&to, &theirs).unwrap();
        });
        assert_eq!(code, "task_copied_not_removed");
        assert!(message.contains("in both notes"), "{message}");
        assert!(message.contains("nothing is lost"), "{message}");
        assert_eq!(fs::read_to_string(&from).unwrap(), changed);
        assert_eq!(fs::read_to_string(&to).unwrap(), theirs);
    }

    /// Someone took the task out meanwhile: the copy is the only one left.
    #[test]
    fn a_copy_stays_when_the_task_is_gone_from_its_note() {
        let (root, vault) = vault();
        let (from, to) = (root.path().join("From.md"), root.path().join("To.md"));
        for gone in [true, false] {
            fs::write(&from, FROM).unwrap();
            fs::write(&to, TO).unwrap();
            let (code, message) = interrupted(&vault, || {
                if gone {
                    fs::remove_file(&from).unwrap();
                } else {
                    fs::write(&from, "# From\n- [ ] Paint\n").unwrap();
                }
            });
            assert_eq!(code, "task_copied_not_removed");
            assert!(message.contains("nothing is lost"), "{message}");
            assert_eq!(
                fs::read_to_string(&to).unwrap(),
                format!("{TO}\n- [ ] Sand\n  - 80 grit\n")
            );
        }
    }
}
