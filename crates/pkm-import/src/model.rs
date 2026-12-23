//! The public, serializable contract of an import probe, plan and report.
//!
//! The same shapes go over MCP (`preview_import`) and into the report note,
//! so a count in the wizard and a count in the saved report cannot disagree.

use std::fmt;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// What the source turned out to be. Detection is content-based: a folder
/// name is never trusted, and an Obsidian vault is recognised by its
/// `.obsidian` directory, not by where it lives.
#[derive(Clone, Copy, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceKind {
    ObsidianVault,
    PlainMarkdown,
    NotionFolder,
    NotionZip,
    BearMarkdown,
    Empty,
}

/// Counts shown in the preview. `links_resolved` counts links whose target
/// is one of the notes the plan will write; `links_broken` counts the rest.
#[derive(Clone, Debug, Default, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Counts {
    pub notes: usize,
    pub attachments: usize,
    pub folders: usize,
    pub frontmatter: usize,
    pub links_resolved: usize,
    pub links_broken: usize,
    pub skipped: usize,
}

/// One file that was not imported, with the exact reason. Reports name
/// every one of them; nothing is silently dropped.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Skip {
    pub path: String,
    pub reason: String,
}

/// The read-only result of probing a source.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct Probe {
    pub source: String,
    pub kind: SourceKind,
    pub counts: Counts,
    pub skipped: Vec<Skip>,
    pub limits: Vec<String>,
}

/// A file the run will write. `source` and `destination` are relative to
/// the source and destination roots. `changes` names every byte that was
/// intentionally rewritten; an empty list means a byte-exact copy.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct PlannedFile {
    pub source: String,
    pub destination: String,
    pub kind: String,
    pub changed: bool,
    pub changes: Vec<String>,
    /// The type a note gets when notes become objects.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub object_type: Option<String>,
}

/// A complete import plan. Nothing is written until `run_import` is called
/// with this plan, and no destination is ever overwritten.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct ImportPlan {
    pub source: String,
    pub destination: String,
    pub kind: SourceKind,
    pub counts: Counts,
    pub skipped: Vec<Skip>,
    pub limits: Vec<String>,
    pub files: Vec<PlannedFile>,
    /// Link targets that will not resolve in the destination, named in the
    /// report. They stay as written; an import never invents a note.
    pub broken_links: Vec<String>,
    /// Links that cannot follow what they point at, named with the file and
    /// the link as written. They stay as written.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub link_problems: Vec<String>,
    pub report_path: String,
    /// What the person chose, when notes become objects. The run plans again
    /// from the same choices, so it writes what was shown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choices: Option<crate::objects::Choices>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub objects: Option<crate::objects::ObjectsPlan>,
    /// The destination holds part of an earlier import that stopped, so
    /// running this plan finishes it. Never set by the browser planner.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub resume: bool,
}

/// What actually landed, including any file that failed during the run.
#[derive(Clone, Debug, Deserialize, Eq, JsonSchema, PartialEq, Serialize)]
pub struct RunResult {
    pub destination: String,
    pub notes_written: usize,
    pub attachments_written: usize,
    pub skipped: Vec<Skip>,
    pub report_path: String,
    pub report_text: String,
    /// The table of every file and change, beside the report of an object
    /// notebook; its path is in the plan.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changes_text: Option<String>,
}

/// A refusal or a planning failure. The message is a sentence for a user,
/// never a path the caller should act on automatically.
#[derive(Debug)]
pub struct ImportError(pub String);

impl fmt::Display for ImportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ImportError {}
