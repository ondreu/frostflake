//! The mesh settings file that `--mesh` names (JSON), shared by
//! `pkm-mcp` and the desktop app.

use std::{
    net::SocketAddr,
    path::{Path, PathBuf},
};

use serde::Deserialize;

use crate::service::LanSettings;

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
}

fn default_interval() -> u64 {
    30
}

impl MeshConfig {
    pub fn load(file: &Path) -> Result<Self, String> {
        let bytes = std::fs::read(file).map_err(|error| format!("mesh settings: {error}"))?;
        let mut config: Self =
            serde_json::from_slice(&bytes).map_err(|error| format!("mesh settings: {error}"))?;
        config.state = file.parent().unwrap_or(Path::new(".")).join(&config.state);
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
        std::fs::write(
            &file,
            r#"{"state": "/srv/a.mesh", "listen": "127.0.0.1:0"}"#,
        )
        .unwrap();
        assert_eq!(
            MeshConfig::load(&file).unwrap().state,
            PathBuf::from("/srv/a.mesh")
        );
        std::fs::write(&file, r#"{"state": "a", "listen": "x", "interval": 0}"#).unwrap();
        assert!(MeshConfig::load(&file).is_err());
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
