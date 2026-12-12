#![no_main]

use libfuzzer_sys::fuzz_target;
use pkm_syntax_harness::comrak::fuzz_projection;

fuzz_target!(|bytes: &[u8]| {
    fuzz_projection(bytes);
});
