//! The device mesh in a browser, built with wasm-bindgen: the same records,
//! sessions, pairing and merge as `pkm-mesh-native`, over iroh through a
//! relay. It runs in a worker (`apps/web/src/mesh-worker.ts`), which gives it
//! the vault and the device's private storage, and lets one tab at a time
//! run a vault's device.
//!
//! Errors that reach the page name no key, token, code or link.

// Only a browser runs this. The workspace still builds elsewhere without it.
#![cfg(target_arch = "wasm32")]

mod host;
mod join;
mod mesh;
mod net;

use pkm_mesh::{invite::Invite, relay::RelayLink};
use wasm_bindgen::prelude::*;

pub use host::{JoinStore, MeshHost};
pub use join::Join;
pub use mesh::Mesh;

/// Whether a relay answers and takes this link: `connected`, `refused` or
/// `unreachable`; `invalid` for something that is no link.
#[wasm_bindgen]
pub async fn check_relay(link: &str) -> String {
    let Some(link) = RelayLink::parse(link) else {
        return "invalid".into();
    };
    net::check(&link)
        .await
        .map_or("unreachable", net::Standing::word)
        .into()
}

/// A relay link as it is saved (white space gone, `public` spelled out), or
/// nothing when it is none.
#[wasm_bindgen]
pub fn relay_text(link: &str) -> Option<String> {
    RelayLink::parse(link).map(|link| link.text())
}

/// The host of a relay link, which may be shown.
#[wasm_bindgen]
pub fn relay_host(link: &str) -> Option<String> {
    RelayLink::parse(link).map(|link| link.host().to_owned())
}

/// Looks for a pairing code in one camera picture (a byte for each pixel):
/// the code, an empty text for another QR code, or nothing.
#[wasm_bindgen]
pub fn read_code(width: usize, grey: &[u8]) -> Option<String> {
    let text = pkm_pairing::camera::read_qr(width, grey)?;
    Some(if Invite::parse(&text).is_ok() {
        text
    } else {
        String::new()
    })
}

/// getrandom's custom backend (see `.cargo/config.toml`), which its versions
/// 0.3 and 0.4 share: `crypto.getRandomValues`, at most 65536 bytes a call.
#[cfg(target_os = "unknown")]
#[unsafe(no_mangle)]
unsafe extern "Rust" fn __getrandom_v03_custom(
    dest: *mut u8,
    len: usize,
) -> Result<(), getrandom::Error> {
    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(js_namespace = crypto, js_name = getRandomValues, catch)]
        fn get_random_values(buffer: &js_sys::Uint8Array) -> Result<JsValue, JsValue>;
    }
    // SAFETY: getrandom passes a valid, writable buffer of `len` bytes.
    let dest = unsafe { std::slice::from_raw_parts_mut(dest, len) };
    for chunk in dest.chunks_mut(65536) {
        let buffer = js_sys::Uint8Array::new_with_length(chunk.len() as u32);
        get_random_values(&buffer).map_err(|_| getrandom::Error::UNSUPPORTED)?;
        buffer.copy_to(chunk);
    }
    Ok(())
}
