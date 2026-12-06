//! Path identity shared by every sync path (server and mesh).

use unicode_normalization::UnicodeNormalization;

/// The identity of a path on every platform: Unicode NFC and case folded,
/// so `Note.md` and `note.md`, or a precomposed and a decomposed accent,
/// are one file, as Windows, Android shared storage, and macOS treat them.
pub fn path_key(path: &str) -> String {
    path.nfc().flat_map(char::to_lowercase).nfc().collect()
}
