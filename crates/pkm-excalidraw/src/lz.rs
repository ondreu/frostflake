//! LZ-String 1.5's `compressToBase64` and `decompressFromBase64`, which the
//! Obsidian Excalidraw plugin uses for `compressed-json` blocks. Strings are
//! handled as UTF-16 code units, as JavaScript does, so the output matches
//! the JavaScript library byte for byte.

/// LZ-String `compressToBase64` of `input` (UTF-16 code units as in JS).
pub fn compress_to_base64(input: &str) -> String {
    let _ = input;
    todo!("A1")
}

/// LZ-String `decompressFromBase64`; whitespace (the plugin's line breaks)
/// is ignored. `None` on input that is not valid LZ-String Base64.
pub fn decompress_from_base64(input: &str) -> Option<String> {
    let _ = input;
    todo!("A1")
}
