//! The binary format of persisted passage vectors, without I/O, so desktop,
//! mobile, and web hosts share one codec and only differ in storage.
//!
//! Header: the magic `PKMVEC\0\0`, format major and minor (`u16` each), the
//! element type (`1` = little-endian `f32`), three reserved bytes, the
//! dimension (`u32`), the length of the model identity (`u32`), the identity
//! in UTF-8, and a CRC-32 of everything before it. Records follow, each a
//! 64-byte lowercase hex key (the SHA-256 of the chunk text), the vector, and
//! a CRC-32 of key and vector. A reader rejects an unknown major version, a
//! different identity, or a damaged header, skips records whose CRC fails,
//! and ignores a torn record at the end.

/// Readers reject files with another major version.
pub const FORMAT_MAJOR: u16 = 2;
/// Minor versions add only what older readers of the same major can ignore.
pub const FORMAT_MINOR: u16 = 0;

const MAGIC: &[u8; 8] = b"PKMVEC\0\0";
const DTYPE_F32_LE: u8 = 1;
const KEY_BYTES: usize = 64;
/// Bytes before the identity.
const FIXED_HEADER: usize = 8 + 2 + 2 + 1 + 3 + 4 + 4;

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
#[derive(Debug, PartialEq, Eq)]
pub struct Header {
    pub dim: usize,
    /// Header length in bytes; records start here.
    pub length: usize,
}

/// Decoded records.
#[derive(Debug, Default)]
pub struct Records {
    pub entries: Vec<(String, Vec<f32>)>,
    /// Records skipped because their checksum or key failed.
    pub damaged: usize,
    /// Bytes from the start of the file to the end of the last whole record.
    pub aligned_length: usize,
}

/// CRC-32 (IEEE 802.3, reflected), as used by zlib and PNG.
pub fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in bytes {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

/// Bytes per record for vectors of `dim` elements.
pub fn record_size(dim: usize) -> usize {
    KEY_BYTES + 4 * dim + 4
}

pub fn encode_header(identity: &str, dim: usize) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(FIXED_HEADER + identity.len() + 4);
    bytes.extend_from_slice(MAGIC);
    bytes.extend_from_slice(&FORMAT_MAJOR.to_le_bytes());
    bytes.extend_from_slice(&FORMAT_MINOR.to_le_bytes());
    bytes.push(DTYPE_F32_LE);
    bytes.extend_from_slice(&[0; 3]);
    bytes.extend_from_slice(&(dim as u32).to_le_bytes());
    bytes.extend_from_slice(&(identity.len() as u32).to_le_bytes());
    bytes.extend_from_slice(identity.as_bytes());
    let crc = crc32(&bytes);
    bytes.extend_from_slice(&crc.to_le_bytes());
    bytes
}

fn is_key(key: &[u8]) -> bool {
    key.len() == KEY_BYTES
        && key
            .iter()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Encodes one record, or `None` for a malformed key or a wrong dimension.
pub fn encode_record(key: &str, vector: &[f32], dim: usize) -> Option<Vec<u8>> {
    if !is_key(key.as_bytes()) || vector.len() != dim {
        return None;
    }
    let mut bytes = Vec::with_capacity(record_size(dim));
    bytes.extend_from_slice(key.as_bytes());
    for value in vector {
        bytes.extend_from_slice(&value.to_le_bytes());
    }
    let crc = crc32(&bytes);
    bytes.extend_from_slice(&crc.to_le_bytes());
    Some(bytes)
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
    let identity_length = u32_at(bytes, 20) as usize;
    let length = FIXED_HEADER + identity_length + 4;
    if bytes.len() < length {
        return Err(HeaderError::Damaged);
    }
    let body = &bytes[..length - 4];
    if crc32(body) != u32_at(bytes, length - 4) {
        return Err(HeaderError::Damaged);
    }
    let major = u16_at(bytes, 8);
    if major != FORMAT_MAJOR {
        return Err(HeaderError::UnknownMajor(major));
    }
    if bytes[12] != DTYPE_F32_LE {
        return Err(HeaderError::UnsupportedType(bytes[12]));
    }
    let dim = u32_at(bytes, 16) as usize;
    if dim == 0 {
        return Err(HeaderError::Damaged);
    }
    if &bytes[FIXED_HEADER..FIXED_HEADER + identity_length] != identity.as_bytes() {
        return Err(HeaderError::OtherModel);
    }
    Ok(Header { dim, length })
}

/// Decodes the records after `header`.
pub fn decode_records(bytes: &[u8], header: &Header) -> Records {
    let size = record_size(header.dim);
    let body = bytes.get(header.length..).unwrap_or_default();
    let mut records = Records {
        aligned_length: header.length + body.len() / size * size,
        ..Records::default()
    };
    for chunk in body.chunks_exact(size) {
        let (data, crc) = chunk.split_at(size - 4);
        if crc32(data) != u32_at(crc, 0) || !is_key(&data[..KEY_BYTES]) {
            records.damaged += 1;
            continue;
        }
        let key = String::from_utf8(data[..KEY_BYTES].to_vec()).expect("hex is UTF-8");
        let vector = data[KEY_BYTES..]
            .as_chunks::<4>()
            .0
            .iter()
            .map(|value| f32::from_le_bytes(*value))
            .collect();
        records.entries.push((key, vector));
    }
    records
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(n: u8) -> String {
        format!("{n:064x}")
    }

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn round_trips_and_skips_damaged_and_torn_records() {
        let mut file = encode_header("model@rev", 2);
        file.extend(encode_record(&key(1), &[1.0, -2.0], 2).unwrap());
        file.extend(encode_record(&key(2), &[3.0, 4.0], 2).unwrap());
        file.extend(encode_record(&key(3), &[5.0, 6.0], 2).unwrap());
        let header = decode_header(&file, "model@rev").unwrap();
        // Flip one vector byte of the second record; length stays the same.
        let second = header.length + record_size(2) + KEY_BYTES + 1;
        file[second] ^= 0x40;
        file.extend_from_slice(&[9; 7]);
        let records = decode_records(&file, &header);
        let keys: Vec<_> = records.entries.iter().map(|(key, _)| key.clone()).collect();
        assert_eq!(keys, [key(1), key(3)]);
        assert_eq!(records.entries[0].1, [1.0, -2.0]);
        assert_eq!(records.damaged, 1);
        assert_eq!(records.aligned_length, file.len() - 7);
    }

    #[test]
    fn rejects_other_models_versions_and_damaged_headers() {
        let file = encode_header("model@rev", 4);
        assert_eq!(
            decode_header(&file, "model@other"),
            Err(HeaderError::OtherModel)
        );
        let mut major = file.clone();
        major[8] = 9;
        assert_eq!(
            decode_header(&major, "model@rev"),
            Err(HeaderError::Damaged)
        );
        let mut resealed = major[..major.len() - 4].to_vec();
        let crc = crc32(&resealed);
        resealed.extend_from_slice(&crc.to_le_bytes());
        assert_eq!(
            decode_header(&resealed, "model@rev"),
            Err(HeaderError::UnknownMajor(9))
        );
        assert_eq!(
            decode_header(b"PKMVEC", "model@rev"),
            Err(HeaderError::Damaged)
        );
        assert!(encode_record("ABC", &[1.0; 4], 4).is_none());
        assert!(encode_record(&key(1), &[1.0; 3], 4).is_none());
    }
}
