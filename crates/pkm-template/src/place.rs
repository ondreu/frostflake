//! Where a template is filled in: the platform and the device's name, for
//! `{{platform}}` and `{{device}}`. A host that knows better says so once with
//! [`set_place`]; it is the same for everything one process writes.

use std::sync::RwLock;

#[derive(Clone, Debug, Default, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
pub struct Place {
    /// `Web`, `Linux`, `Android`, `Windows` or `macOS`.
    #[serde(default)]
    pub platform: String,
    /// The name a person gave the device, or the computer's own.
    #[serde(default)]
    pub device: String,
}

static PLACE: RwLock<Option<Place>> = RwLock::new(None);

/// Sets what `{{platform}}` and `{{device}}` say from now on. An empty field
/// keeps what this process finds out by itself.
pub fn set_place(place: Place) {
    if let Ok(mut current) = PLACE.write() {
        *current = Some(place);
    }
}

/// One line without the characters that would end a link or a tag of a template.
fn plain(text: &str) -> String {
    text.chars()
        .map(|character| {
            if character.is_control() || "{}[]|#^".contains(character) {
                ' '
            } else {
                character
            }
        })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(crate) fn place() -> Place {
    let given = PLACE
        .read()
        .ok()
        .and_then(|place| place.clone())
        .unwrap_or_default();
    let platform = match plain(&given.platform) {
        name if name.is_empty() => own_platform().to_owned(),
        name => name,
    };
    let device = match plain(&given.device) {
        name if name.is_empty() => own_device().unwrap_or_else(|| format!("{platform} device")),
        name => name,
    };
    Place { platform, device }
}

const fn own_platform() -> &'static str {
    if cfg!(target_arch = "wasm32") {
        "Web"
    } else if cfg!(target_os = "android") {
        "Android"
    } else if cfg!(target_os = "windows") {
        "Windows"
    } else if cfg!(target_os = "macos") {
        "macOS"
    } else {
        "Linux"
    }
}

#[cfg(target_arch = "wasm32")]
fn own_device() -> Option<String> {
    None
}

#[cfg(not(target_arch = "wasm32"))]
fn own_device() -> Option<String> {
    ["/proc/sys/kernel/hostname", "/etc/hostname"]
        .into_iter()
        .filter_map(|file| std::fs::read_to_string(file).ok())
        .chain(std::env::var("COMPUTERNAME").ok())
        .map(|name| plain(name.trim().split('.').next().unwrap_or_default()))
        .find(|name| !name.is_empty() && !name.eq_ignore_ascii_case("localhost"))
}
