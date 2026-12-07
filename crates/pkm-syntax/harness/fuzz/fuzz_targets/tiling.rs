#![no_main]

use libfuzzer_sys::fuzz_target;
use pkm_syntax_harness::fuzz_input;

#[path = "../../support/smoke.rs"]
mod smoke;

fuzz_target!(|bytes: &[u8]| {
    fuzz_input(&smoke::FixtureAdapter, bytes);
});
