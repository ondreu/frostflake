//! Fixed vectors for the two keys derived from one recovery kit. The mesh
//! root vector must not change: existing groups use that key.

use pkm_mesh::{RecoveryKit, Signer};

const WORDS: &str = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";

#[test]
fn the_kit_derives_the_existing_mesh_root_and_the_server_content_key() {
    let kit = RecoveryKit::from_words(WORDS).unwrap();
    assert_eq!(
        kit.root_key("").member_key().hex(),
        "0a2f4f5557bf89a1e0d75e6d1f98798c790cdebcec300e5992d0d97b6aca8224"
    );
    let server: String = kit
        .server_content_key("")
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    assert_eq!(
        server,
        "748407e9fb823425a2fa1e5533c2966be73cb43bc8c2c2adeb4d9ed118fb11d6"
    );
    assert_ne!(kit.server_content_key("pass"), kit.server_content_key(""));
}
