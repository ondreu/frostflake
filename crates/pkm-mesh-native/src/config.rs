//! The mesh settings file that `--mesh` names (JSON), shared by
//! `pkm-mcp` and the desktop app.

use std::{
    fs::{self, OpenOptions},
    io::Write,
    net::SocketAddr,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize, Serializer, ser::SerializeMap};

#[cfg(unix)]
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

use crate::service::LanSettings;
use crate::setup::DISCOVERY_PORT;

/// The settings file `--mesh` names (JSON).
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MeshConfig {
    /// The device's private state folder (`pkm-mesh create` or `join`);
    /// a relative path is taken from the settings file's folder.
    pub state: PathBuf,
    /// `HOST:PORT` to accept sessions on.
    pub listen: String,
    /// Peers to dial every interval, as `HOST:PORT`.
    #[serde(default)]
    pub peers: Vec<String>,
    /// The UDP port for discovery on the local network, when on.
    #[serde(default)]
    pub discover: Option<u16>,
    /// Where announcements go, by default the broadcast address.
    #[serde(default)]
    pub announce: Option<SocketAddr>,
    /// Seconds between rounds.
    #[serde(default = "default_interval")]
    pub interval: u64,
    /// The path as the file wrote it, so saving keeps a relative path
    /// relative and an absolute path absolute. Never part of the JSON.
    #[serde(skip)]
    state_as_written: Option<PathBuf>,
}

impl Serialize for MeshConfig {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let mut map = serializer.serialize_map(None)?;
        let state = self
            .state_as_written
            .as_deref()
            .unwrap_or(self.state.as_path());
        map.serialize_entry("state", state)?;
        map.serialize_entry("listen", &self.listen)?;
        if !self.peers.is_empty() {
            map.serialize_entry("peers", &self.peers)?;
        }
        if let Some(discover) = self.discover {
            map.serialize_entry("discover", &discover)?;
        }
        if let Some(announce) = self.announce {
            map.serialize_entry("announce", &announce)?;
        }
        map.serialize_entry("interval", &self.interval)?;
        map.end()
    }
}

fn default_interval() -> u64 {
    30
}

fn parent_of(file: &Path) -> &Path {
    file.parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or(Path::new("."))
}

impl MeshConfig {
    /// The settings an app writes for a vault it sets up.
    pub fn for_app() -> Self {
        let state = PathBuf::from("mesh");
        Self {
            state: state.clone(),
            state_as_written: Some(state),
            listen: "0.0.0.0:0".into(),
            peers: Vec::new(),
            discover: Some(DISCOVERY_PORT),
            announce: None,
            interval: 30,
        }
    }

    /// Writes the settings file privately: a temporary file next to it, then
    /// a rename, so a reader never sees half a file. Unix modes 0600 for the
    /// file and 0700 for a folder this creates.
    pub fn save(&self, file: &Path) -> std::io::Result<()> {
        let parent = parent_of(file);
        #[cfg(unix)]
        let existed = parent.exists();
        fs::create_dir_all(parent)?;
        #[cfg(unix)]
        if !existed {
            fs::set_permissions(parent, fs::Permissions::from_mode(0o700))?;
        }

        let bytes = serde_json::to_vec(self).map_err(std::io::Error::other)?;
        let name = file
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("mesh.json");
        let temp = parent.join(format!(".{name}.{}.tmp", std::process::id()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        let mut handle = options.open(&temp)?;
        let result = (|| {
            handle.write_all(&bytes)?;
            handle.write_all(b"\n")?;
            handle.sync_all()?;
            drop(handle);
            // `fs::rename` replaces an existing file on Windows too (one
            // `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` or POSIX rename);
            // removing the old file first would leave none after a crash.
            fs::rename(&temp, file)?;
            #[cfg(unix)]
            fs::File::open(parent)?.sync_all()?;
            Ok(())
        })();
        if result.is_err() {
            let _ = fs::remove_file(&temp);
        }
        result
    }

    pub fn load(file: &Path) -> Result<Self, String> {
        let bytes = std::fs::read(file).map_err(|error| format!("mesh settings: {error}"))?;
        let mut config: Self =
            serde_json::from_slice(&bytes).map_err(|error| format!("mesh settings: {error}"))?;
        let written = config.state.clone();
        config.state = parent_of(file).join(&written);
        config.state_as_written = Some(written);
        if config.interval == 0 {
            return Err("mesh settings: interval must be at least 1 second".into());
        }
        Ok(config)
    }

    pub fn settings(&self) -> LanSettings {
        LanSettings {
            listen: self.listen.clone(),
            peers: self.peers.clone(),
            discover: self.discover,
            announce: self.announce,
            interval: self.interval,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_state_folder_is_found_from_the_settings_file() {
        let folder = std::env::temp_dir().join(format!("pkm-mesh-config-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("mesh.json");
        std::fs::write(
            &file,
            r#"{"state": "desktop.mesh", "listen": "127.0.0.1:0"}"#,
        )
        .unwrap();
        assert_eq!(
            MeshConfig::load(&file).unwrap().state,
            folder.join("desktop.mesh")
        );
        // Absolute on this platform (`/srv` is drive-relative on Windows).
        let absolute = if cfg!(windows) {
            r"C:\srv\a.mesh"
        } else {
            "/srv/a.mesh"
        };
        std::fs::write(
            &file,
            serde_json::json!({"state": absolute, "listen": "127.0.0.1:0"}).to_string(),
        )
        .unwrap();
        assert_eq!(
            MeshConfig::load(&file).unwrap().state,
            PathBuf::from(absolute)
        );
        std::fs::write(&file, r#"{"state": "a", "listen": "x", "interval": 0}"#).unwrap();
        assert!(MeshConfig::load(&file).is_err());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
