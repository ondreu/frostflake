//! Whose messages may start a program here.
//!
//! Everybody who syncs a vault can write files into it, so a message file
//! says nothing about who wrote it. Each device signs its messages with a key
//! that never leaves it. A signature counts when this computer knows the
//! device: it was allowed here, or a device known here answered for it.

use std::collections::BTreeMap;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use pkm_core::{
    Revision,
    ai_files::{self, DEVICES_FOLDER, DeviceFile, Event},
};
use pkm_vault_fs::Vault;
use ring::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};

use crate::{Error, Registry, now_ms, registry::Device};

fn key_bytes(key: &str) -> Option<Vec<u8>> {
    // An uncompressed P-256 point.
    URL_SAFE_NO_PAD
        .decode(key)
        .ok()
        .filter(|raw| raw.len() == 65 && raw[0] == 4)
}

/// The ID of a device's public key, as its file is named.
pub fn device_id(key: &str) -> Result<String, Error> {
    let raw = key_bytes(key).ok_or(Error::Key)?;
    Ok(Revision::of(&raw).to_string()[..16].to_owned())
}

fn signed(key: &str, message: &[u8], sig: &str) -> bool {
    let (Some(raw), Ok(sig)) = (key_bytes(key), URL_SAFE_NO_PAD.decode(sig)) else {
        return false;
    };
    UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, raw)
        .verify(message, &sig)
        .is_ok()
}

/// The device that signed a message, or `None` when the signature is not
/// there or belongs to another message.
pub(crate) fn signer(chat: &str, id: &str, event: &Event) -> Option<String> {
    let (key, sig) = (event.key.as_deref()?, event.sig.as_deref()?);
    signed(key, &ai_files::signed_message(chat, id, event), sig)
        .then(|| device_id(key).ok())
        .flatten()
}

fn files(vault: &Vault) -> Result<Vec<(String, DeviceFile)>, Error> {
    let paths = vault.list_ai_files(DEVICES_FOLDER)?;
    let texts = vault.read_ai_files(&paths)?;
    Ok(texts
        .into_iter()
        .flatten()
        .filter_map(|(text, _)| serde_json::from_str::<DeviceFile>(&text).ok())
        // The key names the device, not the file.
        .filter_map(|file| Some((device_id(&file.key).ok()?, file)))
        .collect())
}

/// The devices known here, by ID.
pub fn known(vault: &Vault, registry: &Registry) -> Result<BTreeMap<String, Device>, Error> {
    let settings = registry.read()?;
    let files = files(vault)?;
    let mut known = settings.devices.clone();
    // One known device answers for the next.
    loop {
        let before = known.len();
        for (id, file) in &files {
            let Some(by) = file.by.as_ref().filter(|_| !file.off) else {
                continue;
            };
            let newer = settings.revoked.get(id).is_none_or(|at| by.at > *at);
            let voucher = device_id(&by.key).ok();
            if newer
                && !known.contains_key(id)
                && voucher.is_some_and(|voucher| voucher != *id && known.contains_key(&voucher))
                && signed(
                    &by.key,
                    &ai_files::signed_vouch(&file.key, &file.name, by.at),
                    &by.sig,
                )
            {
                known.insert(
                    id.clone(),
                    Device {
                        key: file.key.clone(),
                        name: file.name.clone(),
                    },
                );
            }
        }
        if known.len() == before {
            return Ok(known);
        }
    }
}

/// Remembers devices that were taken back in the vault, so that an old word
/// for one of them does not count when it comes back.
pub(crate) fn take_back(vault: &Vault, registry: &Registry) -> Result<(), Error> {
    let settings = registry.read()?;
    for (id, file) in files(vault)? {
        let word = file.by.as_ref().map(|by| by.at);
        let newer = settings
            .revoked
            .get(&id)
            .is_none_or(|at| word.is_some_and(|word| word > *at));
        if file.off && (settings.devices.contains_key(&id) || newer) {
            forget_device(registry, &id, word)?;
        }
    }
    Ok(())
}

/// Stops knowing a device. `newest`: when the last word for it was given.
pub(crate) fn forget_device(
    registry: &Registry,
    id: &str,
    newest: Option<i64>,
) -> Result<(), Error> {
    registry.change(|settings| {
        settings.devices.remove(id);
        settings
            .revoked
            .insert(id.to_owned(), newest.unwrap_or_else(now_ms).max(0));
        Ok(())
    })
}
