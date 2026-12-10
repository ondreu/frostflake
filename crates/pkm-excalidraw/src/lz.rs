//! LZ-String 1.5's `compressToBase64` and `decompressFromBase64`, which the
//! Obsidian Excalidraw plugin uses for `compressed-json` blocks. Strings are
//! handled as UTF-16 code units, as JavaScript does, so the output matches
//! the JavaScript library byte for byte.

use std::collections::{HashMap, HashSet};

const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Prefix code of a single character in the compressor's dictionary.
const NO_PREFIX: u32 = u32::MAX;

/// Widest code the decoder accepts; real drawings stay far below it.
const MAX_BITS: u32 = 30;

/// Longest output, in UTF-16 units, the decoder produces. Guards against
/// inputs that expand far beyond what a drawing needs.
const MAX_OUTPUT_UNITS: usize = 1 << 26;

/// LZ-String `compressToBase64` of `input` (UTF-16 code units as in JS).
pub fn compress_to_base64(input: &str) -> String {
    let mut encoder = Encoder::new();
    let mut current: Option<(u32, Option<u16>)> = None;

    for unit in input.encode_utf16() {
        let unit_code = encoder.char_code(unit);
        let Some((current_code, current_char)) = current else {
            current = Some((unit_code, Some(unit)));
            continue;
        };
        if let Some(&code) = encoder.dictionary.get(&(current_code, unit)) {
            current = Some((code, None));
        } else {
            encoder.put_current(current_code, current_char);
            encoder.grow();
            let next = encoder.dict_size;
            encoder.dictionary.insert((current_code, unit), next);
            encoder.dict_size += 1;
            current = Some((unit_code, Some(unit)));
        }
    }

    if let Some((code, single)) = current {
        encoder.put_current(code, single);
        encoder.grow();
    }
    encoder.put_bits(2, encoder.num_bits);
    encoder.flush();

    let mut out = encoder.out;
    match out.len() % 4 {
        1 => out.push_str("==="),
        2 => out.push_str("=="),
        3 => out.push('='),
        _ => {}
    }
    out
}

/// LZ-String `decompressFromBase64`; whitespace (the plugin's line breaks)
/// is ignored. `None` on input that is not valid LZ-String Base64.
pub fn decompress_from_base64(input: &str) -> Option<String> {
    let compact: String = input.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    let body = compact.trim_end_matches('=');
    let mut digits = Vec::with_capacity(body.len());
    for byte in body.bytes() {
        digits.push(u32::try_from(ALPHABET.iter().position(|&a| a == byte)?).ok()?);
    }
    if digits.is_empty() {
        return None;
    }

    let mut reader = Reader::new(&digits);
    let mut dictionary: Vec<Option<Node>> = vec![None, None, None];
    let mut enlarge: u32 = 4;
    let mut num_bits: u32 = 3;

    let first = match reader.read(2) {
        0 => reader.read(8),
        1 => reader.read(16),
        2 => return Some(String::new()),
        _ => return None,
    } as u16;
    dictionary.push(Some(Node::single(first)));
    let mut out = vec![first];
    let mut w = 3_usize;

    loop {
        if reader.index > digits.len() {
            return None;
        }
        let mut code = reader.read(num_bits) as usize;
        match code {
            0 => {
                let unit = reader.read(8) as u16;
                dictionary.push(Some(Node::single(unit)));
                code = dictionary.len() - 1;
                enlarge -= 1;
            }
            1 => {
                let unit = reader.read(16) as u16;
                dictionary.push(Some(Node::single(unit)));
                code = dictionary.len() - 1;
                enlarge -= 1;
            }
            2 => return String::from_utf16(&out).ok(),
            _ => {}
        }
        if enlarge == 0 {
            enlarge = 1 << num_bits;
            num_bits += 1;
            if num_bits > MAX_BITS {
                return None;
            }
        }

        // `code` names an existing entry, or is the next free slot (the
        // entry is w plus its own first character).
        let self_referencing = code == dictionary.len();
        if code > dictionary.len() {
            return None;
        }
        let w_first = dictionary.get(w)?.as_ref()?.first;
        if self_referencing {
            dictionary.push(Some(Node {
                prefix: w as u32,
                ch: w_first,
                first: w_first,
            }));
        }
        let entry_first = dictionary.get(code)?.as_ref()?.first;
        append_entry(&dictionary, code, &mut out)?;
        if !self_referencing {
            dictionary.push(Some(Node {
                prefix: w as u32,
                ch: entry_first,
                first: w_first,
            }));
        }
        enlarge -= 1;
        if enlarge == 0 {
            enlarge = 1 << num_bits;
            num_bits += 1;
            if num_bits > MAX_BITS {
                return None;
            }
        }
        w = code;
    }
}

/// A dictionary entry of the decoder: the string of `prefix` followed by
/// `ch`; `first` is the entry's first character.
#[derive(Clone, Copy)]
struct Node {
    prefix: u32,
    ch: u16,
    first: u16,
}

impl Node {
    fn single(ch: u16) -> Self {
        Self {
            prefix: NO_PREFIX,
            ch,
            first: ch,
        }
    }
}

/// Appends the string of dictionary entry `index` to `out`.
fn append_entry(dictionary: &[Option<Node>], index: usize, out: &mut Vec<u16>) -> Option<()> {
    let mut reversed = Vec::new();
    let mut current = index;
    loop {
        let node = dictionary.get(current)?.as_ref()?;
        reversed.push(node.ch);
        if node.prefix == NO_PREFIX {
            break;
        }
        current = node.prefix as usize;
    }
    if out.len() + reversed.len() > MAX_OUTPUT_UNITS {
        return None;
    }
    out.extend(reversed.iter().rev());
    Some(())
}

/// Reads LZ-String's packed bits, most significant of each 6-bit character
/// first, as the JavaScript reference does (including its look-ahead load).
struct Reader<'a> {
    digits: &'a [u32],
    value: u32,
    position: u32,
    index: usize,
}

const RESET_POSITION: u32 = 32;

impl<'a> Reader<'a> {
    fn new(digits: &'a [u32]) -> Self {
        Self {
            digits,
            value: digits[0],
            position: RESET_POSITION,
            index: 1,
        }
    }

    fn load(&mut self) {
        self.value = self.digits.get(self.index).copied().unwrap_or(0);
        self.index += 1;
    }

    fn read(&mut self, count: u32) -> u32 {
        let mut bits = 0;
        let mut power = 1;
        for _ in 0..count {
            let bit = self.value & self.position;
            self.position >>= 1;
            if self.position == 0 {
                self.position = RESET_POSITION;
                self.load();
            }
            if bit != 0 {
                bits |= power;
            }
            power <<= 1;
        }
        bits
    }
}

/// The compressor's state: packed output and the LZW dictionary.
struct Encoder {
    out: String,
    value: u32,
    position: u32,
    num_bits: u32,
    enlarge: u32,
    dict_size: u32,
    /// (prefix code or `NO_PREFIX` for one character, character) to code.
    dictionary: HashMap<(u32, u16), u32>,
    /// Single characters not yet written in full.
    to_create: HashSet<u16>,
}

impl Encoder {
    fn new() -> Self {
        Self {
            out: String::new(),
            value: 0,
            position: 0,
            num_bits: 2,
            enlarge: 2,
            dict_size: 3,
            dictionary: HashMap::new(),
            to_create: HashSet::new(),
        }
    }

    /// The code of a single character, added to the dictionary on first use.
    fn char_code(&mut self, unit: u16) -> u32 {
        if let Some(&code) = self.dictionary.get(&(NO_PREFIX, unit)) {
            return code;
        }
        let code = self.dict_size;
        self.dict_size += 1;
        self.dictionary.insert((NO_PREFIX, unit), code);
        self.to_create.insert(unit);
        code
    }

    fn put_bit(&mut self, bit: u32) {
        self.value = (self.value << 1) | bit;
        if self.position == 5 {
            self.position = 0;
            self.out.push(char::from(ALPHABET[self.value as usize]));
            self.value = 0;
        } else {
            self.position += 1;
        }
    }

    /// The low `count` bits of `value`, least significant first.
    fn put_bits(&mut self, value: u32, count: u32) {
        let mut rest = value;
        for _ in 0..count {
            self.put_bit(rest & 1);
            rest >>= 1;
        }
    }

    fn flush(&mut self) {
        loop {
            self.value <<= 1;
            if self.position == 5 {
                self.out.push(char::from(ALPHABET[self.value as usize]));
                break;
            }
            self.position += 1;
        }
    }

    fn grow(&mut self) {
        self.enlarge -= 1;
        if self.enlarge == 0 {
            self.enlarge = 1 << self.num_bits;
            self.num_bits += 1;
        }
    }

    /// Writes the current string: a literal when it is a character that is
    /// not written in full yet, otherwise its dictionary code.
    fn put_current(&mut self, code: u32, single: Option<u16>) {
        match single {
            Some(unit) if self.to_create.contains(&unit) => {
                if unit < 256 {
                    self.put_bits(0, self.num_bits);
                    self.put_bits(u32::from(unit), 8);
                } else {
                    self.put_bits(1, self.num_bits);
                    self.put_bits(u32::from(unit), 16);
                }
                self.grow();
                self.to_create.remove(&unit);
            }
            _ => self.put_bits(code, self.num_bits),
        }
    }
}
