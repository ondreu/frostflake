//! Starting a new group in a browser: the recovery kit, and this browser as
//! the first device. The counterpart of `KitDraft` in `pkm-mesh-native`.

use pkm_mesh::{Device, RecoveryKit, kit, relay::RelayLink};
use wasm_bindgen::prelude::*;

use crate::host::{JoinStore, message};

/// A recovery kit in memory until the group exists. Its words go to the
/// screen and to the file the user saves, and nowhere else.
#[wasm_bindgen]
pub struct Kit {
    kit: RecoveryKit,
    challenge: [usize; 3],
}

#[wasm_bindgen]
impl Kit {
    #[wasm_bindgen(constructor)]
    #[allow(clippy::new_without_default)]
    pub fn new() -> Kit {
        Self {
            kit: RecoveryKit::generate(),
            challenge: kit::random_challenge(),
        }
    }

    pub fn words(&self) -> Vec<String> {
        self.kit.words().into_iter().map(str::to_owned).collect()
    }

    /// Which words (from 0) the user types back when they did not save the
    /// file.
    pub fn challenge(&self) -> Vec<u32> {
        self.challenge.iter().map(|at| *at as u32).collect()
    }

    pub fn confirms(&self, answers: Vec<String>) -> bool {
        kit::confirms(&self.kit.words(), &self.challenge, &answers)
    }

    /// The bytes of the file, as the apps write it.
    pub fn file(&self) -> Vec<u8> {
        kit::file_bytes(&self.kit.words())
    }

    /// Makes this browser the first device of a new group. Rejects with
    /// `relay_link_invalid`, or when the browser could not keep it.
    pub async fn create(
        &self,
        store: JoinStore,
        name: String,
        relay: String,
        notebook: String,
    ) -> Result<(), JsError> {
        let link = RelayLink::parse(&relay).ok_or_else(|| JsError::new("relay_link_invalid"))?;
        let mut device = Device::first(&self.kit.root_key(""), &name);
        device.sync();
        let secret = device.key.secret();
        store
            .keep(
                secret.as_slice().into(),
                device.bytes().into(),
                &link.text(),
                &notebook,
            )
            .await
            .map(|_| ())
            .map_err(|error| JsError::new(&message(&error)))
    }
}

/// What the file is called on every platform.
#[wasm_bindgen]
pub fn kit_file_name() -> String {
    kit::FILE_NAME.into()
}
