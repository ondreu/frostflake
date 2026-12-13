//! CMR-04: the optional recovery-kit passphrase (all keys are synthetic).

use pkm_mesh::{Argon2Params, RecoveryKit, Signer};

const PASS: &str = "synthetic-passphrase-not-a-real-secret";

#[test]
fn a_passphrase_kit_cannot_be_restored_without_the_passphrase() {
    let kit = RecoveryKit::generate_with_params(PASS, Argon2Params::for_test());
    let words = kit.words().join(" ");
    let without = RecoveryKit::from_words(&words).expect("24 words still parse");
    assert_ne!(kit.server_content_key(""), without.server_content_key(""));
    assert_ne!(kit.recovery_public(""), without.recovery_public(""));
    assert_ne!(
        kit.owner_signing_secret(""),
        without.owner_signing_secret("")
    );
    assert_ne!(
        kit.root_key("").member_key(),
        without.root_key("").member_key()
    );
}

#[test]
fn a_missing_passphrase_is_refused() {
    let kit = RecoveryKit::generate_with_params(PASS, Argon2Params::for_test());
    let words = kit.words().join(" ");
    assert!(RecoveryKit::from_words_with_params(&words, "", Argon2Params::for_test()).is_err());
}

#[test]
fn a_wrong_passphrase_is_refused() {
    let kit = RecoveryKit::generate_with_params(PASS, Argon2Params::for_test());
    let words = kit.words().join(" ");
    let wrong = RecoveryKit::from_words_with_params(
        &words,
        "synthetic-wrong-passphrase",
        Argon2Params::for_test(),
    )
    .expect("a wrong passphrase is still a valid 24-word kit");
    assert_ne!(kit.server_content_key(""), wrong.server_content_key(""));
    assert_ne!(kit.recovery_public(""), wrong.recovery_public(""));
}

#[test]
fn the_correct_passphrase_restores_every_derived_key() {
    let kit = RecoveryKit::generate_with_params(PASS, Argon2Params::for_test());
    let words = kit.words().join(" ");
    let restored =
        RecoveryKit::from_words_with_params(&words, PASS, Argon2Params::for_test()).unwrap();
    assert_eq!(kit.server_content_key(""), restored.server_content_key(""));
    assert_eq!(kit.recovery_public(""), restored.recovery_public(""));
    assert_eq!(
        kit.owner_signing_secret(""),
        restored.owner_signing_secret("")
    );
    assert_eq!(
        kit.root_key("").member_key(),
        restored.root_key("").member_key()
    );
}

#[test]
fn a_no_passphrase_kit_is_unchanged() {
    let kit = RecoveryKit::generate();
    let words = kit.words().join(" ");
    let restored = RecoveryKit::from_words(&words).unwrap();
    assert_eq!(kit.server_content_key(""), restored.server_content_key(""));
    assert_eq!(kit.recovery_public(""), restored.recovery_public(""));
    assert_eq!(kit.server_content_key(""), kit.server_content_key(""));
}

#[test]
fn production_argon2id_parameters_are_documented_in_code() {
    assert_eq!(Argon2Params::PRODUCTION.memory_kib, 64 * 1024);
    assert_eq!(Argon2Params::PRODUCTION.iterations, 3);
    assert_eq!(Argon2Params::PRODUCTION.parallelism, 1);
    assert!(Argon2Params::for_test().memory_kib < Argon2Params::PRODUCTION.memory_kib);
}
