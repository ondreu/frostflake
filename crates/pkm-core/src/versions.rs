//! Note version history: the shared shape every source reports.
//!
//! A sync server and a mesh both keep a note's earlier versions. This
//! module only names what a version listing carries; each source fills it
//! in from its own store (sealed sync metadata, mesh log entries). The
//! `revision` is always the SHA-256 of the version's plaintext bytes, the
//! same revision `read_note` reports for the current file, so a listing
//! entry names its bytes exactly. History is newest first; order inside
//! one source is that source's own (server sequence, mesh topology), which
//! is deterministic on every device holding the same history.

use serde::{Deserialize, Serialize};

/// One earlier (or current) version of a note, as listed by
/// `list_note_versions`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct NoteVersion {
    /// SHA-256 hex of this version's bytes; pass it to `read_note_version`.
    pub revision: String,
    /// When the version was written, for display only: an ISO-like
    /// `YYYY-MM-DD HH.MM` clock reading, or empty when the source keeps
    /// no clock (mesh log entries carry none). Never used for ordering.
    pub time: String,
    /// The writing device's name when the source records one (sync
    /// metadata does; mesh entries name their author by device key, and
    /// hosts resolve the roster name or leave this empty).
    pub device: String,
    /// The version's byte length.
    pub size: u64,
}
