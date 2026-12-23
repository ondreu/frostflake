//! Attachment import planning (T5b): where an imported file goes and what
//! the note inserts for it. One rule for every host: an external Obsidian
//! vault's `attachmentFolderPath` decides the folder, otherwise our default
//! folder (`Attachments/`). The name is made unique without ever
//! overwriting, and traversal or separator names are refused.
//!
//! Nothing here touches the file system: the hosts pass the vault's
//! `.obsidian/app.json` text (or `None`), the note the file is pasted into,
//! and the names already in use in the target folder.

use serde::Serialize;

use crate::file_kind::FileKind;

/// Our attachment folder when a vault names none of its own.
pub const DEFAULT_FOLDER: &str = "Attachments";

/// Where imports go when neither the explorer drop target nor the vault
/// names a place: the shared folder rule behind every host. An external
/// Obsidian vault's `attachmentFolderPath` maps onto the same forms
/// ([`obsidian_folder_setting`]); our own vaults use the device setting the
/// hosts pass in ([`folder_setting`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FolderSetting {
    /// [`DEFAULT_FOLDER`].
    Default,
    /// The vault root (`/` in Obsidian).
    VaultRoot,
    /// Beside the note (`./` in Obsidian); the root without a note.
    BesideNote,
    /// A subfolder of the note's folder (`./sub` in Obsidian).
    BesideNoteSubfolder(String),
    /// A named vault-relative folder.
    Named(String),
}

/// The folder setting a host-side word names: `None` (no setting) is
/// [`FolderSetting::Default`]; the Obsidian spellings `/`, `./`, `./sub`
/// name their forms; anything else is a named vault-relative folder. A
/// value that would escape the vault, name a hidden folder, or is empty is
/// refused by every host with the same code, so the web, desktop and MCP
/// can never disagree about where a file is going.
pub fn folder_setting(setting: Option<&str>) -> Result<FolderSetting, AttachmentError> {
    let Some(raw) = setting else {
        return Ok(FolderSetting::Default);
    };
    let raw = raw.trim();
    if raw.is_empty() {
        return Err(AttachmentError::InvalidName);
    }
    if raw == "/" {
        return Ok(FolderSetting::VaultRoot);
    }
    if raw == "./" {
        return Ok(FolderSetting::BesideNote);
    }
    if let Some(rest) = raw.strip_prefix("./") {
        let sub = rest.trim_end_matches('/');
        validate_path_segments(sub)?;
        return Ok(FolderSetting::BesideNoteSubfolder(sub.to_owned()));
    }
    let named = raw.trim_matches('/');
    if named.is_empty() {
        // Only slashes: the root, spelled as a named folder never is.
        return Ok(FolderSetting::VaultRoot);
    }
    validate_path_segments(named)?;
    Ok(FolderSetting::Named(named.to_owned()))
}

/// The folder a [`FolderSetting`] names for an import: `""` is the vault
/// root. A `./` setting without a note goes to the root, as Obsidian has no
/// note folder then.
pub fn resolve_folder_setting(
    setting: &FolderSetting,
    note_path: Option<&str>,
) -> Result<String, AttachmentError> {
    match setting {
        FolderSetting::Default => Ok(DEFAULT_FOLDER.to_owned()),
        FolderSetting::VaultRoot => Ok(String::new()),
        FolderSetting::BesideNote => Ok(note_folder(note_path)),
        FolderSetting::BesideNoteSubfolder(sub) => {
            let base = note_folder(note_path);
            if base.is_empty() {
                let folder = validate_folder(sub)?;
                return Ok(folder);
            }
            validate_folder(&format!("{base}/{sub}"))
        }
        FolderSetting::Named(folder) => validate_folder(folder),
    }
}

/// The vault-relative segments of a folder spelling must each be a plain,
/// visible, portable segment (no empty, `.`, `..`, or hidden segment).
fn validate_path_segments(path: &str) -> Result<(), AttachmentError> {
    if path
        .split('/')
        .any(|seg| seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.'))
    {
        return Err(AttachmentError::InvalidName);
    }
    crate::portable::check_relative_path(path).map_err(|_| AttachmentError::InvalidName)
}

/// The [`FolderSetting`] an external Obsidian vault names in the text of
/// its `.obsidian/app.json`: the setting there, or the default when the
/// file is missing, invalid JSON, or carries no usable value. An unusable
/// value (a folder that would escape the vault) is the one refusal, so the
/// caller reports it instead of silently importing elsewhere.
pub fn obsidian_folder_setting(app_json: Option<&str>) -> Result<FolderSetting, AttachmentError> {
    let Some(text) = app_json else {
        return Ok(FolderSetting::Default);
    };
    let value: serde_json::Value = match serde_json::from_str(text) {
        Ok(value) => value,
        Err(_) => return Ok(FolderSetting::Default),
    };
    match value.get("attachmentFolderPath").and_then(|v| v.as_str()) {
        None => Ok(FolderSetting::Default),
        Some(raw) if raw.trim().is_empty() => Ok(FolderSetting::Default),
        Some(raw) => folder_setting(Some(raw)),
    }
}

/// The plan for importing a whole folder (the "bring my notes over" flow):
/// where each source file lands in [`FolderPlan::copied`], verbatim bytes
/// included by the caller, and why the rest were [`FolderPlan::skipped`]
/// (`hidden` for a hidden segment anywhere, `invalid_path` for a path that
/// is not a plain relative path). Nothing is ever overwritten: a taken or
/// already-planned final path gains ` 1`, ` 2`, … like an attachment.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FolderPlan {
    pub copied: Vec<String>,
    pub skipped: Vec<(String, String)>,
}

/// Plans one folder import: `taken` is every path already in the vault,
/// `sources` the folder's files as paths relative to its root. The shape
/// is kept; hidden entries (any segment starting with `.`, which is also
/// how `.obsidian/` and `.frostflake/` arrive) are skipped, as is any path
/// that is not a plain relative path. The caller writes the bytes for
/// [`FolderPlan::copied`] under the same names.
pub fn plan_folder_import(taken: &[String], sources: &[String]) -> FolderPlan {
    use std::collections::HashSet;
    let mut used: HashSet<String> = taken.iter().cloned().collect();
    let mut plan = FolderPlan::default();
    for source in sources {
        if source.is_empty()
            || source.contains('\\')
            || crate::portable::check_relative_path(source).is_err()
            || source
                .split('/')
                .any(|seg| seg.is_empty() || seg == "." || seg == "..")
        {
            plan.skipped
                .push((source.clone(), "invalid_path".to_owned()));
            continue;
        }
        if source.split('/').any(|seg| seg.starts_with('.')) {
            plan.skipped.push((source.clone(), "hidden".to_owned()));
            continue;
        }
        let mut path = source.clone();
        if used.contains(&path) {
            // The same unique-name rule as one attachment, against every
            // path already in the vault and every path planned so far.
            let (folder, name) = match path.rfind('/') {
                Some(index) => (path[..index].to_owned(), path[index + 1..].to_owned()),
                None => (String::new(), path.clone()),
            };
            let names: Vec<String> = used
                .iter()
                .filter_map(|candidate| {
                    let rest = if folder.is_empty() {
                        candidate.as_str()
                    } else {
                        candidate.strip_prefix(&folder)?.strip_prefix('/')?
                    };
                    (!rest.is_empty() && !rest.contains('/')).then(|| rest.to_owned())
                })
                .collect();
            path = unique_attachment_path(&folder, &name, &names);
        }
        used.insert(path.clone());
        plan.copied.push(path);
    }
    plan
}

/// The error codes an attachment plan refuses with; hosts return them as is.
pub const ERR_INVALID_NAME: &str = "invalid_attachment_name";
/// The imported bytes are larger than the caller's limit.
pub const ERR_TOO_LARGE: &str = "too_large";

/// The Obsidian `attachmentFolderPath` of a vault, read from its
/// `.obsidian/app.json` text: `"/"` (the vault root), `"./"` (beside the
/// note), `"./sub"` (a subfolder of the note's folder), or a named
/// vault-relative folder. Anything else (missing file, invalid JSON, a
/// non-string or unusable value) names no folder, and the caller uses
/// [`DEFAULT_FOLDER`].
///
/// The returned folder is the normalized target: `None` for the vault root,
/// `"./sub"` style values resolved against the note by the caller only for
/// the `./` forms; a named folder is returned as written (trimmed of
/// slashes). A value that would escape the vault, or names a hidden folder,
/// is refused (no folder), never followed.
pub fn obsidian_attachment_folder(app_json: &str) -> Result<Option<String>, AttachmentError> {
    // Invalid JSON names no folder: the caller uses our default folder.
    let value: serde_json::Value = match serde_json::from_str(app_json) {
        Ok(value) => value,
        Err(_) => return Ok(None),
    };
    let Some(raw) = value.get("attachmentFolderPath").and_then(|v| v.as_str()) else {
        return Ok(None);
    };
    let raw = raw.trim();
    if raw.is_empty() {
        return Ok(None);
    }
    if raw == "/" || raw == "./" {
        return Ok(Some(raw.to_owned()));
    }
    if let Some(rest) = raw.strip_prefix("./") {
        // "./sub": every segment must be a plain vault segment.
        let sub = rest.trim_end_matches('/');
        if sub.split('/').all(|seg| {
            !seg.is_empty()
                && seg != "."
                && seg != ".."
                && !seg.starts_with('.')
                && crate::portable::check_segment(seg).is_ok()
        }) {
            return Ok(Some(format!("./{sub}")));
        }
        return Err(AttachmentError::InvalidName);
    }
    let named = raw.trim_matches('/');
    if named.is_empty() {
        return Ok(None);
    }
    if named.split('/').any(|seg| seg.starts_with('.')) {
        return Err(AttachmentError::InvalidName);
    }
    crate::portable::check_relative_path(named).map_err(|_| AttachmentError::InvalidName)?;
    Ok(Some(named.to_owned()))
}

/// Why an attachment import cannot be planned.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AttachmentError {
    /// The file name is empty, hidden, or carries a separator or traversal.
    InvalidName,
    /// The bytes exceed the caller's size limit.
    TooLarge { size: u64, limit: u64 },
}

impl AttachmentError {
    /// The stable error code hosts report.
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidName => ERR_INVALID_NAME,
            Self::TooLarge { .. } => ERR_TOO_LARGE,
        }
    }
}

impl std::fmt::Display for AttachmentError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidName => formatter.write_str(
                "the file name must be one plain name: no path, no separators, not hidden",
            ),
            Self::TooLarge { size, limit } => write!(
                formatter,
                "the file is {size} bytes, more than the {limit}-byte limit"
            ),
        }
    }
}

impl std::error::Error for AttachmentError {}

/// The planned import: the vault path to write and the text the note
/// inserts for it at the cursor.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AttachmentPlan {
    pub path: String,
    pub embed: String,
}

/// Checks one import file name: a single plain name, never a path. A name
/// with a separator, a traversal segment, or a leading dot (hidden) is
/// refused by every host, so no caller can write outside the chosen folder.
pub fn check_attachment_name(name: &str) -> Result<(), AttachmentError> {
    if name.is_empty()
        || name.contains('/')
        || name.contains('\\')
        || name.contains('\0')
        || name == "."
        || name == ".."
        || name.starts_with('.')
        || name.trim() != name
        || name.ends_with('.')
    {
        return Err(AttachmentError::InvalidName);
    }
    crate::portable::check_segment(name).map_err(|_| AttachmentError::InvalidName)
}

/// The folder an import goes to: an explicit folder (the explorer drop
/// target) wins; otherwise the Obsidian setting against `note_path`;
/// otherwise our default folder. `""` is the vault root. A `./` setting
/// without a note goes to the root, as Obsidian has no note folder then.
pub fn attachment_folder(
    explicit: Option<&str>,
    obsidian: Option<&str>,
    note_path: Option<&str>,
) -> Result<String, AttachmentError> {
    if let Some(folder) = explicit {
        return validate_folder(folder);
    }
    match obsidian {
        None => Ok(DEFAULT_FOLDER.to_owned()),
        Some("/") => Ok(String::new()),
        Some("./") => Ok(note_folder(note_path)),
        Some(setting) if let Some(sub) = setting.strip_prefix("./") => {
            let base = note_folder(note_path);
            let sub = sub.trim_matches('/');
            if base.is_empty() {
                let folder = validate_folder(sub)?;
                return Ok(folder);
            }
            validate_folder(&format!("{base}/{sub}"))
        }
        Some(named) => validate_folder(named),
    }
}

fn note_folder(note_path: Option<&str>) -> String {
    match note_path.and_then(|path| path.rfind('/')) {
        Some(index) => note_path.unwrap()[..index].to_owned(),
        None => String::new(),
    }
}

fn validate_folder(folder: &str) -> Result<String, AttachmentError> {
    let folder = folder.trim_matches('/');
    if folder.is_empty() {
        return Ok(String::new());
    }
    if folder.split('/').any(|seg| seg.starts_with('.')) {
        return Err(AttachmentError::InvalidName);
    }
    crate::portable::check_relative_path(folder).map_err(|_| AttachmentError::InvalidName)?;
    Ok(folder.to_owned())
}

/// The name and its ending. `.artifact.html` and `.excalidraw.md` say what a
/// file is, so a number goes before the whole ending.
fn split_ending(name: &str) -> Option<(&str, &str)> {
    for ending in [".artifact.html", ".excalidraw.md"] {
        let at = name.len().checked_sub(ending.len()).filter(|at| *at > 0);
        if let Some(at) = at.filter(|at| name.is_char_boundary(*at))
            && name[at..].eq_ignore_ascii_case(ending)
        {
            return Some((&name[..at], &name[at + 1..]));
        }
    }
    name.rsplit_once('.')
}

/// The unique vault path for `name` in `folder`, given the names already in
/// use there (file names only): `name`, then `name 1.ext`, `name 2.ext`, ….
/// A name without an extension gains the suffix at the end. Comparison is
/// by the portable key (case and Unicode form), so a variant that would be
/// the same file on a case-insensitive disk is skipped too.
pub fn unique_attachment_path(folder: &str, name: &str, taken: &[String]) -> String {
    let key = |candidate: &str| crate::paths::path_key(candidate);
    let mut candidate = name.to_owned();
    let mut n = 0u32;
    while taken.iter().any(|other| key(other) == key(&candidate)) {
        n += 1;
        let suffix = n.to_string();
        candidate = match split_ending(name) {
            Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => {
                // Keep the whole segment within the portable length
                // limit: the suffix must fit too, or the write fails on
                // every filesystem. Truncate the stem at a char
                // boundary (and never leave a trailing dot or space).
                let tail = format!(" {suffix}.{ext}");
                let budget =
                    crate::portable::MAX_SEGMENT_UTF16.saturating_sub(tail.encode_utf16().count());
                let stem = truncate_utf16(stem, budget);
                format!("{stem}{tail}")
            }
            _ => {
                let tail = format!(" {suffix}");
                let budget =
                    crate::portable::MAX_SEGMENT_UTF16.saturating_sub(tail.encode_utf16().count());
                format!("{}{tail}", truncate_utf16(name, budget))
            }
        };
    }
    if folder.is_empty() {
        candidate
    } else {
        format!("{folder}/{candidate}")
    }
}

/// `text` shortened to at most `max_units` UTF-16 code units, cut at a
/// char boundary and without a trailing dot or space.
fn truncate_utf16(text: &str, max_units: usize) -> String {
    let mut units = 0usize;
    let mut end = text.len();
    for (index, character) in text.char_indices() {
        let width = character.len_utf16();
        if units + width > max_units {
            end = index;
            break;
        }
        units += width;
    }
    text[..end].trim_end_matches(['.', ' ']).to_owned()
}

/// The text a note inserts for an imported file: an embed for images and
/// other embeddable kinds (PDF, audio, video), and a plain vault link for
/// everything else. The path is written as the vault path, the style
/// Obsidian uses for wiki links.
pub fn attachment_embed(path: &str, kind: &FileKind) -> String {
    match kind {
        FileKind::Image { .. } | FileKind::Pdf | FileKind::Media { .. } => {
            format!("![[{path}]]")
        }
        _ => format!("[[{path}]]"),
    }
}

/// Plans one import: validates the name and size, picks the folder, makes
/// the name unique among `taken` (file names in the folder), and returns
/// the path with its embed text. `app_json` is the vault's
/// `.obsidian/app.json` text, or `None` for our own vaults; `note_path` is
/// the note the file goes into, when the import happens inside one.
pub fn plan_attachment(
    name: &str,
    size: u64,
    limit: u64,
    app_json: Option<&str>,
    explicit_folder: Option<&str>,
    note_path: Option<&str>,
    taken: &[String],
) -> Result<AttachmentPlan, AttachmentError> {
    check_attachment_name(name)?;
    if size > limit {
        return Err(AttachmentError::TooLarge { size, limit });
    }
    let obsidian = match app_json {
        Some(text) => obsidian_attachment_folder(text)?,
        None => None,
    };
    let folder = attachment_folder(explicit_folder, obsidian.as_deref(), note_path)?;
    let path = unique_attachment_path(&folder, name, taken);
    let kind = crate::file_kind::classify_name(&path);
    let embed = attachment_embed(&path, &kind);
    Ok(AttachmentPlan { path, embed })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn obsidian_folder_values() {
        assert_eq!(
            obsidian_attachment_folder("{\"attachmentFolderPath\": \"/\"}").unwrap(),
            Some("/".into())
        );
        assert_eq!(
            obsidian_attachment_folder("{\"attachmentFolderPath\": \"./\"}").unwrap(),
            Some("./".into())
        );
        assert_eq!(
            obsidian_attachment_folder("{\"attachmentFolderPath\": \"./sub\"}").unwrap(),
            Some("./sub".into())
        );
        assert_eq!(
            obsidian_attachment_folder("{\"attachmentFolderPath\": \"Assets\"}").unwrap(),
            Some("Assets".into())
        );
        assert_eq!(obsidian_attachment_folder("{}").unwrap(), None);
        assert_eq!(obsidian_attachment_folder("not json").unwrap(), None);
        assert_eq!(
            obsidian_attachment_folder("{\"attachmentFolderPath\": \"../x\"}").unwrap_err(),
            AttachmentError::InvalidName
        );
    }

    #[test]
    fn folders_resolve_against_the_note() {
        assert_eq!(
            attachment_folder(None, Some("./"), Some("Research/N.md")).unwrap(),
            "Research"
        );
        assert_eq!(attachment_folder(None, Some("./"), None).unwrap(), "");
        assert_eq!(
            attachment_folder(None, Some("./sub"), Some("Research/N.md")).unwrap(),
            "Research/sub"
        );
        assert_eq!(
            attachment_folder(None, Some("/"), Some("Research/N.md")).unwrap(),
            ""
        );
        assert_eq!(attachment_folder(None, None, None).unwrap(), "Attachments");
        assert_eq!(
            attachment_folder(Some("Research"), Some("Assets"), Some("N.md")).unwrap(),
            "Research"
        );
    }

    #[test]
    fn a_number_goes_before_the_whole_ending() {
        let taken = vec![
            "Game.artifact.html".to_owned(),
            "Map.excalidraw.md".to_owned(),
        ];
        for (name, unique) in [
            ("Game.artifact.html", "A/Game 1.artifact.html"),
            ("Map.excalidraw.md", "A/Map 1.excalidraw.md"),
            ("\u{e9}.artifact.html", "A/\u{e9}.artifact.html"),
        ] {
            assert_eq!(unique_attachment_path("A", name, &taken), unique);
        }
    }

    #[test]
    fn unique_names_never_collide() {
        let taken = vec!["pixel.png".to_owned(), "pixel 1.png".to_owned()];
        assert_eq!(
            unique_attachment_path("Attachments", "pixel.png", &taken),
            "Attachments/pixel 2.png"
        );
        assert_eq!(
            unique_attachment_path("", "pixel.png", &taken),
            "pixel 2.png"
        );
        assert_eq!(
            unique_attachment_path("A", "README", &["README".to_owned()]),
            "A/README 1"
        );
    }

    #[test]
    fn names_are_refused() {
        for name in [
            "../evil.png",
            "a/b.png",
            "a\\b.png",
            "",
            ".hidden.png",
            "..",
        ] {
            assert_eq!(
                check_attachment_name(name).unwrap_err(),
                AttachmentError::InvalidName,
                "{name:?}"
            );
        }
        assert!(check_attachment_name("my file (1).png").is_ok());
    }

    #[test]
    fn a_folder_setting_names_the_default() {
        assert_eq!(folder_setting(None).unwrap(), FolderSetting::Default);
        assert_eq!(folder_setting(Some("/")).unwrap(), FolderSetting::VaultRoot);
        assert_eq!(
            folder_setting(Some("./")).unwrap(),
            FolderSetting::BesideNote
        );
        assert_eq!(
            folder_setting(Some("./assets")).unwrap(),
            FolderSetting::BesideNoteSubfolder("assets".into())
        );
        assert_eq!(
            folder_setting(Some("Media")).unwrap(),
            FolderSetting::Named("Media".into())
        );
        assert_eq!(
            folder_setting(Some("Deep/Nested")).unwrap(),
            FolderSetting::Named("Deep/Nested".into())
        );
        // A trailing slash on a named folder is spelling, not meaning.
        assert_eq!(
            folder_setting(Some("Media/")).unwrap(),
            FolderSetting::Named("Media".into())
        );
    }

    #[test]
    fn a_folder_setting_refuses_what_it_cannot_name() {
        for setting in ["", "../x", "./../x", ".hidden", "a//b", "a/./b", "a/../b"] {
            assert_eq!(
                folder_setting(Some(setting)).unwrap_err(),
                AttachmentError::InvalidName,
                "{setting:?}"
            );
        }
    }

    #[test]
    fn a_folder_setting_resolves_against_the_note() {
        let note = Some("Research/N.md");
        assert_eq!(
            resolve_folder_setting(&FolderSetting::Default, note).unwrap(),
            "Attachments"
        );
        assert_eq!(
            resolve_folder_setting(&FolderSetting::VaultRoot, note).unwrap(),
            ""
        );
        assert_eq!(
            resolve_folder_setting(&FolderSetting::BesideNote, note).unwrap(),
            "Research"
        );
        assert_eq!(
            resolve_folder_setting(&FolderSetting::BesideNote, None).unwrap(),
            ""
        );
        assert_eq!(
            resolve_folder_setting(&FolderSetting::BesideNoteSubfolder("assets".into()), note)
                .unwrap(),
            "Research/assets"
        );
        assert_eq!(
            resolve_folder_setting(&FolderSetting::BesideNoteSubfolder("assets".into()), None)
                .unwrap(),
            "assets"
        );
        assert_eq!(
            resolve_folder_setting(&FolderSetting::Named("Media".into()), note).unwrap(),
            "Media"
        );
    }

    #[test]
    fn the_obsidian_setting_maps_onto_a_folder_setting() {
        let setting = |app_json: &str| obsidian_folder_setting(Some(app_json)).unwrap();
        assert_eq!(setting("{}"), FolderSetting::Default);
        assert_eq!(
            setting("{\"attachmentFolderPath\": \"/\"}"),
            FolderSetting::VaultRoot
        );
        assert_eq!(
            setting("{\"attachmentFolderPath\": \"./\"}"),
            FolderSetting::BesideNote
        );
        assert_eq!(
            setting("{\"attachmentFolderPath\": \"./sub\"}"),
            FolderSetting::BesideNoteSubfolder("sub".into())
        );
        assert_eq!(
            setting("{\"attachmentFolderPath\": \"Assets\"}"),
            FolderSetting::Named("Assets".into())
        );
        assert_eq!(setting("not json"), FolderSetting::Default);
        assert_eq!(
            obsidian_folder_setting(Some("{\"attachmentFolderPath\": \"../x\"}")).unwrap_err(),
            AttachmentError::InvalidName
        );
    }

    #[test]
    fn a_folder_import_plan_keeps_shape_and_never_overwrites() {
        // `taken` holds the paths already in the vault; `files` is one
        // imported file's source-relative path. A taken final path gains
        // ` 1`, ` 2`, … like an attachment; another file in the same import
        // that would land on it is planned after it, so two planned files
        // never share a path either.
        let taken = ["a.md".to_owned(), "a 1.md".to_owned()];
        let plan = plan_folder_import(
            &taken,
            &[
                "a.md".to_owned(),
                "sub/b.png".to_owned(),
                ".obsidian/app.json".to_owned(),
                "sub/../evil.md".to_owned(),
                "deep/deeper/c.md".to_owned(),
            ],
        );
        assert_eq!(plan.copied, vec!["a 2.md", "sub/b.png", "deep/deeper/c.md"]);
        assert_eq!(
            plan.skipped,
            vec![
                (".obsidian/app.json".to_owned(), "hidden".to_owned()),
                ("sub/../evil.md".to_owned(), "invalid_path".to_owned()),
            ]
        );
        // A duplicate delivery of one source path plans the second copy
        // beside the first, never on top of it.
        let plan = plan_folder_import(&[], &["x.md".to_owned(), "x.md".to_owned()]);
        assert_eq!(plan.copied, vec!["x.md", "x 1.md"]);
        assert!(plan.skipped.is_empty());
    }

    #[test]
    fn embeds_follow_kind() {
        assert_eq!(
            attachment_embed(
                "Attachments/a.png",
                &FileKind::Image {
                    mime: "image/png".into()
                }
            ),
            "![[Attachments/a.png]]"
        );
        assert_eq!(
            attachment_embed("Attachments/a.pdf", &FileKind::Pdf),
            "![[Attachments/a.pdf]]"
        );
        assert_eq!(
            attachment_embed(
                "Attachments/a.zip",
                &FileKind::Other {
                    mime: "application/zip".into()
                }
            ),
            "[[Attachments/a.zip]]"
        );
    }
}
