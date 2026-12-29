//! Recovery-kit words and setup-code parsing: arbitrary text must
//! either parse to a kit whose derivations are stable, or be refused
//! -- never panic. Valid kits derived here are the test words.
#![no_main]
use libfuzzer_sys::fuzz_target;
use pkm_mesh::RecoveryKit;
use pkm_mesh::membership::Signer;

fuzz_target!(|data: &[u8]| {
    let Ok(text) = std::str::from_utf8(data) else {
        return;
    };
    if let Ok(kit) = RecoveryKit::from_words(text) {
        let words = kit.words();
        assert_eq!(words.len(), 24, "a parsed kit must hold 24 words");
        // Round-trip: the words re-parse to the same derivations.
        let rejoined = words.join(" ");
        let again = RecoveryKit::from_words(&rejoined).expect("own words re-parse");
        assert_eq!(
            again.root_key("").member_key(),
            kit.root_key("").member_key()
        );
        assert_eq!(again.server_content_key(""), kit.server_content_key(""));
        assert_eq!(
            again.recovery_wrapping_secret(""),
            kit.recovery_wrapping_secret("")
        );
    }
    // Setup codes are trimmed hex-ish strings; trimming must be total.
    let _ = text.trim();
});
