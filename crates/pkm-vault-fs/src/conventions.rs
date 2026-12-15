//! Read-only detection of an external vault's own conventions.
//!
//! One walk collects note names, `.base` paths, and a bounded prefix of up to
//! [`MAX_NOTES`] notes; configuration files are read directly by path before
//! the walk. Nothing here creates, changes, or deletes a file, not even inside
//! `.frostflake/`. All interpretation lives in [`pkm_core::conventions`], so a
//! browser host can feed the same rules from its own store.
//!
//! Obsidian configuration files are read by path and are global to the vault:
//! they are reported even when the client's read scope covers only part of the
//! vault, while notes and `.base` paths in the result obey that scope.

use std::io::Read;

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::OpenOptions;
use pkm_core::conventions::{
    DAILY_NOTES, DetectionFiles, MAX_BYTES_PER_NOTE, MAX_CONFIG_BYTES, MAX_NOTES, PERIODIC_NOTES,
    SkippedFile, TEMPLATER, TEMPLATES, detect_from_files, templates_from_configs,
};

use crate::{Vault, search::visit_files};

impl Vault {
    /// Only the configured templates folder, without a full vault walk.
    /// Bases evaluates every note on each call, so using detect_conventions
    /// here would re-walk and re-sample the whole vault on every query.
    pub fn templates_folder(&self) -> Option<String> {
        let mut input = DetectionFiles::default();
        let templates = self.read_detection_config(TEMPLATES, &mut input);
        let templater = self.read_detection_config(TEMPLATER, &mut input);
        templates_from_configs(templates.as_deref(), templater.as_deref())
    }

    /// Detects the conventions already present in this vault.
    ///
    /// Read-only and bounded: see the limits in [`pkm_core::conventions`].
    /// Missing, malformed, oversized, or unreadable configuration files are
    /// skipped and named in `skipped_files`; they never fail detection. The
    /// result's `read_files` says which files were actually read.
    pub fn detect_conventions(&self) -> pkm_core::conventions::Conventions {
        let mut input = DetectionFiles::default();

        for path in [DAILY_NOTES, PERIODIC_NOTES, TEMPLATES, TEMPLATER] {
            if let Some(text) = self.read_detection_config(path, &mut input) {
                input.files.push((path.to_owned(), text));
            }
        }

        let mut sampled_notes = 0;
        if let Err(error) = visit_files(
            &self.root,
            "",
            &self.access,
            false,
            &mut |directory, name, path| {
                if std::path::Path::new(name)
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("base"))
                {
                    input.files.push((path.to_owned(), String::new()));
                    return Ok(());
                }
                if !std::path::Path::new(name)
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
                {
                    return Ok(());
                }
                input.note_names.push(path.to_owned());
                if sampled_notes >= MAX_NOTES {
                    return Ok(());
                }
                match read_prefix(directory, name) {
                    Ok(prefix) => {
                        sampled_notes += 1;
                        input.files.push((path.to_owned(), prefix));
                    }
                    Err(reason) => input.skipped.push(SkippedFile {
                        path: path.to_owned(),
                        reason,
                    }),
                }
                Ok(())
            },
        ) {
            input.skipped.push(SkippedFile {
                path: ".".to_owned(),
                reason: format!("walk_error: {error}"),
            });
        }

        detect_from_files(input)
    }

    /// Reads one small configuration file, recording it when it cannot be used.
    fn read_detection_config(&self, path: &str, input: &mut DetectionFiles) -> Option<String> {
        let metadata = match self.root.symlink_metadata(path) {
            Ok(metadata) if metadata.is_file() => metadata,
            Ok(_) => {
                input.skipped.push(SkippedFile {
                    path: path.to_owned(),
                    reason: "unreadable: not a regular file".to_owned(),
                });
                return None;
            }
            Err(_) => return None,
        };
        if metadata.len() > MAX_CONFIG_BYTES {
            input.skipped.push(SkippedFile {
                path: path.to_owned(),
                reason: format!("too_large: {} bytes", metadata.len()),
            });
            return None;
        }
        match self.root.read_to_string(path) {
            Ok(contents) => Some(contents),
            Err(error) => {
                input.skipped.push(SkippedFile {
                    path: path.to_owned(),
                    reason: format!("unreadable: {error}"),
                });
                None
            }
        }
    }
}

/// Reads at most [`MAX_BYTES_PER_NOTE`] bytes without following symlinks, and
/// cuts a partial last line so task counts see whole lines only.
fn read_prefix(directory: &cap_std::fs::Dir, name: &str) -> Result<String, String> {
    let mut file = directory
        .open_with(
            name,
            OpenOptions::new().read(true).follow(FollowSymlinks::No),
        )
        .map_err(|error| format!("unreadable: {error}"))?;
    if !file
        .metadata()
        .map_err(|error| format!("unreadable: {error}"))?
        .is_file()
    {
        return Err("unreadable: not a regular file".to_owned());
    }
    let mut bytes = Vec::new();
    file.by_ref()
        .take(MAX_BYTES_PER_NOTE as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("unreadable: {error}"))?;
    if bytes.len() == MAX_BYTES_PER_NOTE
        && let Some(last_newline) = bytes.iter().rposition(|byte| *byte == b'\n')
    {
        bytes.truncate(last_newline + 1);
    }
    String::from_utf8(bytes).map_err(|_| "unreadable: invalid utf8 prefix".to_owned())
}
