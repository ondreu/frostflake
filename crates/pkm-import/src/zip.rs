//! A small, strict reader for the ZIP files that Notion exports produce.
//! Only stored and deflated entries are accepted; every name is checked as
//! a vault-relative path before it reaches the planner, so an archive can
//! never write outside the destination.

use std::{
    fs,
    io::{Cursor, Read},
    path::Path,
};

use flate2::read::DeflateDecoder;

use crate::ImportError;
use crate::source::MAX_FILE_BYTES;

fn u16at(bytes: &[u8], at: usize) -> Result<u16, ImportError> {
    let slice = bytes
        .get(at..at + 2)
        .ok_or_else(|| ImportError("malformed zip: truncated header".to_owned()))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn u32at(bytes: &[u8], at: usize) -> Result<u32, ImportError> {
    let slice = bytes
        .get(at..at + 4)
        .ok_or_else(|| ImportError("malformed zip: truncated header".to_owned()))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// Reject `..`, absolute paths, Windows separators and NULs. The returned
/// name always uses `/` and has no leading `./`.
pub fn safe_name(raw: &[u8]) -> Result<String, ImportError> {
    let name = std::str::from_utf8(raw)
        .map_err(|_| ImportError("malformed zip: a file name is not UTF-8".to_owned()))?;
    if name.contains('\\') || name.contains('\0') || name.starts_with('/') {
        return Err(ImportError("malformed zip: unsafe file name".to_owned()));
    }
    let trimmed = name.strip_prefix("./").unwrap_or(name);
    if trimmed.is_empty()
        || trimmed
            .split('/')
            .any(|part| part == ".." || part.is_empty() && trimmed.len() > 1)
    {
        return Err(ImportError("malformed zip: unsafe file name".to_owned()));
    }
    Ok(trimmed.to_owned())
}

/// Read every file entry of a stored or deflated ZIP into memory, bounded
/// by the same per-file limit as a folder source.
pub fn read_zip(path: &Path) -> Result<Vec<(String, Vec<u8>)>, ImportError> {
    let bytes =
        fs::read(path).map_err(|error| ImportError(format!("could not read the zip: {error}")))?;
    if bytes.len() < 22 {
        return Err(ImportError("malformed zip: too short".to_owned()));
    }
    let start = bytes.len().saturating_sub(65_557);
    let mut eocd = None;
    for at in (start..=bytes.len() - 4).rev() {
        if u32at(&bytes, at)? == 0x0605_4b50 {
            eocd = Some(at);
            break;
        }
    }
    let eocd = eocd.ok_or_else(|| ImportError("malformed zip: no end record".to_owned()))?;
    let count = u16at(&bytes, eocd + 10)? as usize;
    let mut cursor = u32at(&bytes, eocd + 16)? as usize;
    let mut entries = Vec::with_capacity(count.min(10_000));
    for _ in 0..count {
        if u32at(&bytes, cursor)? != 0x0201_4b50 {
            return Err(ImportError(
                "malformed zip: bad central directory".to_owned(),
            ));
        }
        let flags = u16at(&bytes, cursor + 8)?;
        let method = u16at(&bytes, cursor + 10)?;
        let compressed = u32at(&bytes, cursor + 20)? as usize;
        let unpacked = u32at(&bytes, cursor + 24)? as usize;
        let name_len = u16at(&bytes, cursor + 28)? as usize;
        let extra_len = u16at(&bytes, cursor + 30)? as usize;
        let comment_len = u16at(&bytes, cursor + 32)? as usize;
        let local = u32at(&bytes, cursor + 42)? as usize;
        let name = safe_name(
            bytes
                .get(cursor + 46..cursor + 46 + name_len)
                .ok_or_else(|| ImportError("malformed zip: truncated name".to_owned()))?,
        )?;
        if flags & 1 != 0 {
            return Err(ImportError(
                "malformed zip: encrypted entries are not supported".to_owned(),
            ));
        }
        if method != 0 && method != 8 {
            return Err(ImportError(format!(
                "malformed zip: unsupported compression method {method}"
            )));
        }
        cursor = cursor + 46 + name_len + extra_len + comment_len;

        if name.ends_with('/') {
            continue;
        }
        if unpacked > MAX_FILE_BYTES {
            entries.push((name, Vec::new())); // the planner records the reason
            continue;
        }
        if u32at(&bytes, local)? != 0x0403_4b50 {
            return Err(ImportError("malformed zip: bad local header".to_owned()));
        }
        let local_name = u16at(&bytes, local + 26)? as usize;
        let local_extra = u16at(&bytes, local + 28)? as usize;
        let from = local + 30 + local_name + local_extra;
        let compressed_bytes = bytes
            .get(from..from + compressed)
            .ok_or_else(|| ImportError("malformed zip: truncated data".to_owned()))?;
        let content = if method == 0 {
            compressed_bytes.to_vec()
        } else {
            let mut decoder = DeflateDecoder::new(Cursor::new(compressed_bytes));
            let mut out = Vec::with_capacity(unpacked);
            decoder
                .read_to_end(&mut out)
                .map_err(|error| ImportError(format!("malformed zip: {error}")))?;
            out
        };
        entries.push((name, content));
    }
    Ok(entries)
}
