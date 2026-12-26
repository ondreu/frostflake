//! The binary format of persisted passage vectors, without I/O, so desktop,
//! mobile, and web hosts share one codec and only differ in storage.
//!
//! Header: the magic `PKMVEC\0\0`, format major and minor (`u16` each), the
//! element type (`2` = `i8` times a factor), three reserved bytes, the
//! dimension (`u32`), the length of the model identity (`u32`), a number
//! (`u64`) that tells this file from the one it replaced, the identity in
//! UTF-8, and a CRC-32 of everything before it. Records follow, each a
//! 16-byte key (the start of the SHA-256 of the chunk text), the factor
//! (`f32`), the vector, and a CRC-32 of all three. A reader rejects an unknown
//! major version, a different identity, or a damaged header, skips records
//! whose CRC fails, and ignores a torn record at the end.
//!
//! A byte per element is a quarter of an `f32` and changes a cosine by about
//! 0.0005, far less than what makes two texts alike.

/// Readers reject files with another major version.
pub const FORMAT_MAJOR: u16 = 3;
/// Minor versions add only what older readers of the same major can ignore.
pub const FORMAT_MINOR: u16 = 0;

const MAGIC: &[u8; 8] = b"PKMVEC\0\0";
const DTYPE_I8: u8 = 2;
/// Bytes before the vector: the key and the factor.
const BEFORE: usize = KEY_BYTES + 4;
pub const KEY_BYTES: usize = 16;
/// Bytes before the identity.
const FIXED_HEADER: usize = 8 + 2 + 2 + 1 + 3 + 4 + 4 + 8;

/// Tells one chunk text from another.
pub type Key = [u8; KEY_BYTES];

/// Why a header cannot be used. Every case means: start a new file.
#[derive(Debug, PartialEq, Eq)]
pub enum HeaderError {
    /// Too short, wrong magic, or a failed checksum.
    Damaged,
    UnknownMajor(u16),
    UnsupportedType(u8),
    /// Written for another model, revision, or pooling.
    OtherModel,
}

/// A decoded header.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Header {
    pub dim: usize,
    /// Header length in bytes; records start here.
    pub length: usize,
    /// Another one for each file that replaces this one.
    pub file: u64,
}

const TABLE: [u32; 256] = {
    let mut table = [0; 256];
    let mut byte = 0;
    while byte < 256 {
        let mut crc = byte as u32;
        let mut bit = 0;
        while bit < 8 {
            crc = (crc >> 1) ^ (0xEDB8_8320 & (crc & 1).wrapping_neg());
            bit += 1;
        }
        table[byte] = crc;
        byte += 1;
    }
    table
};

/// CRC-32 (IEEE 802.3, reflected), as used by zlib and PNG.
pub fn crc32(bytes: &[u8]) -> u32 {
    !bytes.iter().fold(!0u32, |crc, byte| {
        (crc >> 8) ^ TABLE[usize::from(crc as u8 ^ byte)]
    })
}

/// Bytes per record for vectors of `dim` elements.
pub fn record_size(dim: usize) -> usize {
    BEFORE + dim + 4
}

pub fn encode_header(identity: &str, dim: usize, file: u64) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(FIXED_HEADER + identity.len() + 4);
    bytes.extend_from_slice(MAGIC);
    bytes.extend_from_slice(&FORMAT_MAJOR.to_le_bytes());
    bytes.extend_from_slice(&FORMAT_MINOR.to_le_bytes());
    bytes.push(DTYPE_I8);
    bytes.extend_from_slice(&[0; 3]);
    bytes.extend_from_slice(&(dim as u32).to_le_bytes());
    bytes.extend_from_slice(&(identity.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&file.to_le_bytes());
    bytes.extend_from_slice(identity.as_bytes());
    let crc = crc32(&bytes);
    bytes.extend_from_slice(&crc.to_le_bytes());
    bytes
}

/// Adds one record to `out`.
pub fn encode_record(key: &Key, vector: &[f32], out: &mut Vec<u8>) {
    let at = out.len();
    let most = vector
        .iter()
        .fold(0.0_f32, |most, value| most.max(value.abs()));
    let factor = if most.is_finite() { most / 127.0 } else { 0.0 };
    out.extend_from_slice(key);
    out.extend_from_slice(&factor.to_le_bytes());
    out.extend(vector.iter().map(|value| {
        let step = if factor > 0.0 { value / factor } else { 0.0 };
        step.round() as i8 as u8
    }));
    let crc = crc32(&out[at..]);
    out.extend_from_slice(&crc.to_le_bytes());
}

/// The key of a whole record; None when it is damaged.
pub fn record_key(record: &[u8]) -> Option<Key> {
    let (data, crc) = record.split_at_checked(record.len().checked_sub(4)?)?;
    (crc32(data) == u32_at(crc, 0))
        .then(|| data.first_chunk().copied())
        .flatten()
}

/// The vector of a record.
pub fn record_vector(record: &[u8]) -> Vec<f32> {
    let (factor, values) = parts(record);
    values
        .iter()
        .map(|value| f32::from(*value as i8) * factor)
        .collect()
}

fn parts(record: &[u8]) -> (f32, &[u8]) {
    let factor = f32::from_bits(u32_at(record, KEY_BYTES));
    (factor, &record[BEFORE..record.len() - 4])
}

/// The dot product of `query` and the vector of a record, which is as long.
pub fn record_dot(query: &[f32], record: &[u8]) -> f32 {
    let (factor, values) = parts(record);
    // Sixteen sums side by side, which the compiler turns into vector code.
    let mut sums = [0.0_f32; 16];
    let (left, left_rest) = query.as_chunks::<16>();
    let (right, right_rest) = values.as_chunks::<16>();
    for (a, b) in left.iter().zip(right) {
        for at in 0..16 {
            sums[at] += a[at] * f32::from(b[at] as i8);
        }
    }
    let rest: f32 = left_rest
        .iter()
        .zip(right_rest)
        .map(|(a, b)| a * f32::from(*b as i8))
        .sum();
    (sums.iter().sum::<f32>() + rest) * factor
}

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

/// Decodes the header at the start of `bytes` for the model `identity`.
pub fn decode_header(bytes: &[u8], identity: &str) -> Result<Header, HeaderError> {
    if bytes.len() < FIXED_HEADER || &bytes[..8] != MAGIC {
        return Err(HeaderError::Damaged);
    }
    // The parts before these are the same in every version.
    let major = u16_at(bytes, 8);
    if major != FORMAT_MAJOR {
        return Err(HeaderError::UnknownMajor(major));
    }
    let identity_length = u32_at(bytes, 20) as usize;
    let length = FIXED_HEADER
        .checked_add(identity_length)
        .and_then(|length| length.checked_add(4))
        .filter(|length| bytes.len() >= *length)
        .ok_or(HeaderError::Damaged)?;
    if crc32(&bytes[..length - 4]) != u32_at(bytes, length - 4) {
        return Err(HeaderError::Damaged);
    }
    if bytes[12] != DTYPE_I8 {
        return Err(HeaderError::UnsupportedType(bytes[12]));
    }
    let dim = u32_at(bytes, 16) as usize;
    if dim == 0 {
        return Err(HeaderError::Damaged);
    }
    if &bytes[FIXED_HEADER..FIXED_HEADER + identity_length] != identity.as_bytes() {
        return Err(HeaderError::OtherModel);
    }
    let file = u64::from_le_bytes(bytes[24..32].try_into().unwrap());
    Ok(Header { dim, length, file })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn a_record_keeps_its_key_and_almost_its_vector_and_shows_damage() {
        let vector: Vec<f32> = (0..384)
            .map(|at| ((at * 37 % 101) as f32 - 50.0) / 600.0)
            .collect();
        let query: Vec<f32> = (0..384)
            .map(|at| ((at * 53 % 97) as f32 - 48.0) / 600.0)
            .collect();
        let mut record = Vec::new();
        encode_record(&[7; 16], &vector, &mut record);
        assert_eq!(record.len(), record_size(384));
        assert_eq!(record_key(&record), Some([7; 16]));
        let near = |a: f32, b: f32| (a - b).abs() < 0.001;
        assert!(
            record_vector(&record)
                .iter()
                .zip(&vector)
                .all(|(a, b)| near(*a, *b))
        );
        let exact: f32 = query.iter().zip(&vector).map(|(a, b)| a * b).sum();
        assert!(near(record_dot(&query, &record), exact));
        record[100] ^= 0x40;
        assert_eq!(record_key(&record), None);
        assert_eq!(record_key(&[1, 2]), None);
        let mut nothing = Vec::new();
        encode_record(&[1; 16], &[0.0, f32::NAN], &mut nothing);
        assert_eq!(record_vector(&nothing), [0.0, 0.0]);
    }

    #[test]
    fn rejects_other_models_versions_and_damaged_headers() {
        let file = encode_header("model@rev", 4, 9);
        let header = decode_header(&file, "model@rev").unwrap();
        assert_eq!((header.dim, header.length, header.file), (4, file.len(), 9));
        assert_eq!(
            decode_header(&file, "model@other"),
            Err(HeaderError::OtherModel)
        );
        let mut major = file.clone();
        major[8] = 9;
        assert_eq!(
            decode_header(&major, "model@rev"),
            Err(HeaderError::UnknownMajor(9))
        );
        let mut flipped = file.clone();
        flipped[16] ^= 1;
        assert_eq!(
            decode_header(&flipped, "model@rev"),
            Err(HeaderError::Damaged)
        );
        assert_eq!(
            decode_header(b"PKMVEC", "model@rev"),
            Err(HeaderError::Damaged)
        );
    }
}
