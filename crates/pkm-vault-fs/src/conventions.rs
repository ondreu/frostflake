//! Read-only detection of an external vault's own conventions.
//!
//! One walk collects note names, `.base` paths, and a bounded prefix of up to
//! [`MAX_NOTES`] notes; configuration files are read directly by path before
//! the walk. Nothing here creates, changes, or deletes a file, not even inside
//! `.frostflake/`. All interpretation lives in [`pkm_core::conventions`].
//!
//! Obsidian configuration files are read by path and are global to the vault:
//! they are reported even when the client's read scope covers only part of the
//! vault, while notes and `.base` paths in the result obey that scope.

use std::io::Read;

use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::OpenOptions;
use pkm_core::conventions::{
    MAX_BYTES_PER_NOTE, MAX_CONFIG_BYTES, MAX_NOTES, NoteFacts, ObjectCandidate, SkippedFile,
    daily_from_configs, infer_daily, object_candidates, parse_note_prefix, template_path,
    templates_from_configs,
};

use crate::{Vault, search::visit_files};

const DAILY_NOTES: &str = ".obsidian/daily-notes.json";
const PERIODIC_NOTES: &str = ".obsidian/plugins/periodic-notes/data.json";
const TEMPLATES: &str = ".obsidian/templates.json";
const TEMPLATER: &str = ".obsidian/plugins/templater-obsidian/data.json";

impl Vault {
    /// Detects the conventions already present in this vault.
    ///
    /// Read-only and bounded: see the limits in [`pkm_core::conventions`].
    /// Missing, malformed, oversized, or unreadable configuration files are
    /// skipped and named in `skipped_files`; they never fail detection. The
    /// result's `read_files` says which files were actually read.
    pub fn detect_conventions(&self) -> pkm_core::conventions::Conventions {
        let mut found = pkm_core::conventions::Conventions::default();

        let daily_config = self.read_detection_config(DAILY_NOTES, &mut found);
        let periodic_config = self.read_detection_config(PERIODIC_NOTES, &mut found);
        let templates_config = self.read_detection_config(TEMPLATES, &mut found);
        let templater_config = self.read_detection_config(TEMPLATER, &mut found);
        found.daily = daily_from_configs(daily_config.as_deref(), periodic_config.as_deref());
        found.templates_folder =
            templates_from_configs(templates_config.as_deref(), templater_config.as_deref());

        let mut names: Vec<String> = Vec::new();
        let mut sampled: Vec<NoteFacts> = Vec::new();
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
                    found.bases.push(path.to_owned());
                    return Ok(());
                }
                if !std::path::Path::new(name)
                    .extension()
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("md"))
                {
                    return Ok(());
                }
                names.push(path.to_owned());
                if sampled.len() >= MAX_NOTES {
                    return Ok(());
                }
                match read_prefix(directory, name) {
                    Ok(prefix) => {
                        found.read_files.push(path.to_owned());
                        let mut facts = parse_note_prefix(&prefix);
                        facts.path = path.to_owned();
                        sampled.push(facts);
                    }
                    Err(reason) => found.skipped_files.push(SkippedFile {
                        path: path.to_owned(),
                        reason,
                    }),
                }
                Ok(())
            },
        ) {
            found.skipped_files.push(SkippedFile {
                path: ".".to_owned(),
                reason: format!("walk_error: {error}"),
            });
        }

        if found.daily.is_none() {
            found.daily = infer_daily(&names);
        }
        for facts in &sampled {
            found.tasks.merge(&facts.tasks);
        }
        found.object_candidates = object_candidates(&sampled, found.templates_folder.as_deref())
            .into_iter()
            .map(|candidate| {
                let template = found
                    .templates_folder
                    .as_deref()
                    .and_then(|folder| template_path(Some(folder), &candidate.name))
                    .filter(|path| self.root.symlink_metadata(path).is_ok());
                ObjectCandidate {
                    template,
                    ..candidate
                }
            })
            .collect();
        found.bases.sort();
        found.read_files.sort();
        found.read_files.dedup();
        found
            .skipped_files
            .sort_by(|a, b| a.path.cmp(&b.path).then_with(|| a.reason.cmp(&b.reason)));
        found
    }

    /// Reads one small configuration file, recording it whether or not it parses.
    fn read_detection_config(
        &self,
        path: &str,
        found: &mut pkm_core::conventions::Conventions,
    ) -> Option<String> {
        let metadata = match self.root.symlink_metadata(path) {
            Ok(metadata) if metadata.is_file() => metadata,
            Ok(_) => {
                found.skipped_files.push(SkippedFile {
                    path: path.to_owned(),
                    reason: "unreadable: not a regular file".to_owned(),
                });
                return None;
            }
            Err(_) => return None,
        };
        if metadata.len() > MAX_CONFIG_BYTES {
            found.skipped_files.push(SkippedFile {
                path: path.to_owned(),
                reason: format!("too_large: {} bytes", metadata.len()),
            });
            return None;
        }
        match self.root.read_to_string(path) {
            Ok(contents) => {
                found.read_files.push(path.to_owned());
                // Unknown or malformed configuration is skipped, never an error.
                if serde_json::from_str::<serde_json::Value>(&contents).is_err() {
                    found.skipped_files.push(SkippedFile {
                        path: path.to_owned(),
                        reason: "invalid_json".to_owned(),
                    });
                    return None;
                }
                Some(contents)
            }
            Err(error) => {
                found.skipped_files.push(SkippedFile {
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
