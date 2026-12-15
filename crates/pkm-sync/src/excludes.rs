//! The one rule that decides which vault paths sync, shared by server sync,
//! the mesh, and the web app. Every device reads the same
//! `.frostflake/sync.json` from the vault, so a path that syncs on one device
//! syncs on all of them.
//!
//! Patterns are vault-relative and case and Unicode folded like other paths
//! ([`pkm_core::paths::path_key`]). A pattern without a slash matches any
//! path component; a pattern with a slash is anchored at the vault root; a
//! trailing slash means that folder and everything below it. `*` matches any
//! run of characters and `?` one character. An include always wins over an
//! exclude, so a user can bring back a default exclusion.

use pkm_core::paths::path_key;
use serde::Deserialize;

/// Vault settings for sync, synced like any other file. It is never
/// excluded, so devices always agree on the rule.
pub const SETTINGS_PATH: &str = ".frostflake/sync.json";

/// Largest config file the vault reads into memory; larger files use defaults.
pub const MAX_SETTINGS_BYTES: u64 = 1 << 20;

/// Default exclusions (proposed December 10, pending the user's confirmation).
/// Obsidian settings, Obsidian plugins, and the trash sync unless a toggle
/// or a user pattern says otherwise.
pub const DEFAULT_EXCLUDES: &[&str] = &[
    ".git/",
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini",
    ".obsidian/workspace.json",
    ".obsidian/workspace-mobile.json",
    ".obsidian/workspaces.json",
    ".pkm-staging-*",
    "*.tmp",
    "~$*",
];

/// The per-vault settings written by Settings → Sync.
#[derive(Clone, Debug, Deserialize)]
#[serde(default)]
pub struct SyncSettings {
    pub sync_obsidian: bool,
    pub sync_obsidian_plugins: bool,
    pub sync_trash: bool,
    pub exclude: Vec<String>,
    pub include: Vec<String>,
}

impl Default for SyncSettings {
    fn default() -> Self {
        Self {
            sync_obsidian: true,
            sync_obsidian_plugins: true,
            sync_trash: true,
            exclude: Vec::new(),
            include: Vec::new(),
        }
    }
}

impl SyncSettings {
    /// Reads the settings from the vault file. A missing, unreadable, or
    /// invalid file means the defaults; it never stops a sync round.
    pub fn parse(bytes: Option<&[u8]>) -> Self {
        let Some(bytes) = bytes else {
            return Self::default();
        };
        serde_json::from_slice(bytes).unwrap_or_default()
    }
}

/// The compiled rule for one vault.
#[derive(Clone, Debug)]
pub struct SyncRules {
    settings: SyncSettings,
}

impl Default for SyncRules {
    fn default() -> Self {
        Self::new(SyncSettings::default())
    }
}

impl SyncRules {
    pub fn new(settings: SyncSettings) -> Self {
        Self { settings }
    }

    /// The settings this rule came from, for hosts that show them.
    pub fn settings(&self) -> &SyncSettings {
        &self.settings
    }

    /// Whether `path` is kept on its device instead of syncing.
    pub fn excluded(&self, path: &str) -> bool {
        if path.is_empty() || path_key(path) == path_key(SETTINGS_PATH) {
            return false;
        }
        if self.settings.include.iter().any(|p| glob(p, path)) {
            return false;
        }
        if DEFAULT_EXCLUDES.iter().any(|p| glob(p, path)) {
            return true;
        }
        let key = path_key(path);
        let plugins = ".obsidian/plugins";
        let obsidian_folder = key == ".obsidian" || key.starts_with(".obsidian/");
        if !self.settings.sync_obsidian && obsidian_folder {
            let keep_plugins = self.settings.sync_obsidian_plugins
                && (key == ".obsidian"
                    || key == plugins
                    || key.starts_with(&format!("{plugins}/")));
            if !keep_plugins {
                return true;
            }
        }
        if !self.settings.sync_obsidian_plugins && under(&key, plugins) {
            return true;
        }
        if !self.settings.sync_trash && under(&key, ".trash") {
            return true;
        }
        self.settings.exclude.iter().any(|p| glob(p, path))
    }
}

fn under(path: &str, folder: &str) -> bool {
    path == folder || path.starts_with(&format!("{folder}/"))
}

/// Whether a vault-relative path may be synced: one identity for every
/// platform, and not excluded by rule.
pub fn syncable(path: &str, rules: &SyncRules) -> bool {
    !path.is_empty()
        && path
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..")
        && !rules.excluded(path)
}

/// One simple glob against a folded vault-relative path.
fn glob(pattern: &str, path: &str) -> bool {
    let (pattern, anchored) = match path_key(pattern).strip_suffix('/') {
        Some(folder) => (folder.to_owned(), true),
        None => (path_key(pattern), pattern.contains('/')),
    };
    let path = path_key(path);
    if anchored {
        // A folder pattern covers the folder itself and its descendants.
        if path == pattern || path.starts_with(&format!("{pattern}/")) {
            return true;
        }
    } else if path.split('/').any(|part| wild(&pattern, part)) {
        return true;
    }
    // An anchored file pattern still matches its exact path.
    anchored && wild(&pattern, &path)
}

/// `*` matches any run of characters, `?` exactly one.
fn wild(pattern: &str, text: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let text: Vec<char> = text.chars().collect();
    fn step(pattern: &[char], text: &[char]) -> bool {
        match pattern.first() {
            None => text.is_empty(),
            Some('*') => {
                step(&pattern[1..], text) || (!text.is_empty() && step(pattern, &text[1..]))
            }
            Some('?') => !text.is_empty() && step(&pattern[1..], &text[1..]),
            Some(character) => {
                !text.is_empty() && *character == text[0] && step(&pattern[1..], &text[1..])
            }
        }
    }
    step(&pattern, &text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_folders_sync_except_the_default_exclusions() {
        let rules = SyncRules::default();
        for path in [
            "Note.md",
            ".obsidian/app.json",
            ".obsidian/plugins/my-plugin/main.js",
            ".trash/old note.md",
            ".frostflake/types.json",
            SETTINGS_PATH,
            "Notes/plan.md",
        ] {
            assert!(syncable(path, &rules), "{path}");
        }
        for path in [
            ".obsidian/workspace.json",
            ".obsidian/workspace-mobile.json",
            ".obsidian/workspaces.json",
            ".git/HEAD",
            ".DS_Store",
            "Notes/Thumbs.db",
            "desktop.ini",
            "Notes/.pkm-staging-0.tmp",
            "Notes/.pkm-staging-00000000000000ff.tmp",
            "Notes/draft.tmp",
            "Notes/~$draft.md",
            // Case and Unicode folding applies to exclusions too.
            ".GIT/HEAD",
        ] {
            assert!(!syncable(path, &rules), "{path}");
        }
    }

    #[test]
    fn toggles_off_exclude_their_folders() {
        let rules = SyncRules::new(SyncSettings {
            sync_obsidian: false,
            ..SyncSettings::default()
        });
        assert!(!syncable(".obsidian/app.json", &rules));
        assert!(
            syncable(".obsidian", &rules),
            "folder stays walkable for plugins"
        );
        // Plugins keep syncing on their own toggle.
        assert!(syncable(".obsidian/plugins/p/main.js", &rules));
        assert!(
            syncable(".obsidian/plugins", &rules),
            "folder stays walkable"
        );

        let rules = SyncRules::new(SyncSettings {
            sync_obsidian_plugins: false,
            ..SyncSettings::default()
        });
        assert!(syncable(".obsidian/app.json", &rules));
        assert!(!syncable(".obsidian/plugins/p/main.js", &rules));

        let rules = SyncRules::new(SyncSettings {
            sync_trash: false,
            ..SyncSettings::default()
        });
        assert!(!syncable(".trash/old.md", &rules));
        assert!(!syncable(".trash", &rules));
        assert!(syncable("Note.md", &rules));
    }

    #[test]
    fn user_patterns_exclude_and_include() {
        let settings = SyncSettings {
            exclude: vec!["Private/*.md".into(), ".obsidian/app.json".into()],
            include: vec![".obsidian/workspace.json".into(), "Private/keep.md".into()],
            ..SyncSettings::default()
        };
        let rules = SyncRules::new(settings);
        assert!(!syncable("Private/note.md", &rules));
        assert!(syncable("Private/keep.md", &rules));
        assert!(!syncable(".obsidian/app.json", &rules));
        // An include brings back a default exclusion.
        assert!(syncable(".obsidian/workspace.json", &rules));
        assert!(!syncable(".git/HEAD", &rules));
    }

    #[test]
    fn settings_file_is_read_and_always_syncs() {
        let bytes =
            br#"{"sync_obsidian":false,"sync_trash":false,"exclude":["Private/"],"include":[]}"#;
        let rules = SyncRules::new(SyncSettings::parse(Some(bytes)));
        assert!(!syncable(".obsidian/app.json", &rules));
        assert!(!syncable(".trash/x.md", &rules));
        assert!(!syncable("Private/note.md", &rules));
        assert!(syncable(SETTINGS_PATH, &rules));
        assert!(
            SyncRules::new(SyncSettings::parse(None))
                .settings()
                .sync_obsidian
        );
        assert!(
            SyncRules::new(SyncSettings::parse(Some(b"{oops")))
                .settings()
                .sync_trash
        );
    }

    #[test]
    fn settings_json_keeps_plugins_when_obsidian_is_off() {
        let bytes = br#"{"sync_obsidian": false, "sync_obsidian_plugins": true, "sync_trash": false, "exclude": ["Private/"], "include": []}"#;
        let rules = SyncRules::new(SyncSettings::parse(Some(bytes)));
        assert!(syncable(".obsidian/plugins/demo/main.js", &rules));
        assert!(!syncable(".obsidian/app.json", &rules));
        assert!(!syncable("Private/secret.md", &rules));
    }
}
