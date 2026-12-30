//! A small, strict reader for the ZIP files that Notion exports produce.
//! Only stored and deflated entries are accepted; every name is checked as
//! a vault-relative path before it reaches the planner, so an archive can
//! never write outside the destination. Inflation is bounded by the shared
//! file, file-count and total-byte limits, which keeps a crafted archive
//! from exhausting memory on a phone.

use std::io::Read;

use flate2::read::DeflateDecoder;

use crate::{
    ImportError, Skip,
    source::{MAX_FILES, MAX_READ_BYTES, MAX_ZIP_FILE_BYTES},
};

/// The accepted files, the names used for detection, and the named skips.
pub struct ZipRead {
    pub entries: Vec<(String, Vec<u8>)>,
    pub names: Vec<String>,
    pub skipped: Vec<Skip>,
}

fn skip(path: &str, reason: &str, skipped: &mut Vec<Skip>) {
    skipped.push(Skip {
        path: path.to_owned(),
        reason: reason.to_owned(),
    });
}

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
    // A folder has an entry of its own in most archives, with a slash at the end.
    if trimmed
        .strip_suffix('/')
        .unwrap_or(trimmed)
        .split('/')
        .any(|part| part == ".." || part.is_empty())
    {
        return Err(ImportError("malformed zip: unsafe file name".to_owned()));
    }
    Ok(trimmed.to_owned())
}

/// Read every file entry of a stored or deflated ZIP, bounded by the shared
/// limits. Excess entries are named as skips instead of being allocated.
/// The whole archive is already in memory when this runs, both on desktop
/// and in wasm; the bounds protect the *expanded* bytes.
pub fn read_zip_bytes(bytes: &[u8]) -> Result<ZipRead, ImportError> {
    if bytes.len() < 22 {
        return Err(ImportError("malformed zip: too short".to_owned()));
    }
    let start = bytes.len().saturating_sub(65_557);
    let mut eocd = None;
    for at in (start..=bytes.len() - 4).rev() {
        if u32at(bytes, at)? == 0x0605_4b50 {
            eocd = Some(at);
            break;
        }
    }
    let eocd = eocd.ok_or_else(|| ImportError("malformed zip: no end record".to_owned()))?;
    let count = u16at(bytes, eocd + 10)? as usize;
    let mut cursor = u32at(bytes, eocd + 16)? as usize;
    let mut entries = Vec::with_capacity(count.min(10_000));
    let mut names = Vec::with_capacity(count.min(10_000));
    let mut skipped = Vec::new();
    let mut total = 0usize;
    for _ in 0..count {
        if u32at(bytes, cursor)? != 0x0201_4b50 {
            return Err(ImportError(
                "malformed zip: bad central directory".to_owned(),
            ));
        }
        let flags = u16at(bytes, cursor + 8)?;
        let method = u16at(bytes, cursor + 10)?;
        let compressed = u32at(bytes, cursor + 20)? as usize;
        let unpacked = u32at(bytes, cursor + 24)? as usize;
        let name_len = u16at(bytes, cursor + 28)? as usize;
        let extra_len = u16at(bytes, cursor + 30)? as usize;
        let comment_len = u16at(bytes, cursor + 32)? as usize;
        let local = u32at(bytes, cursor + 42)? as usize;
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

        names.push(name.clone());
        if name.ends_with('/') {
            continue;
        }
        if unpacked > MAX_ZIP_FILE_BYTES {
            skip(&name, "too_large", &mut skipped);
            continue;
        }
        // Properties stay with their file, also with the last one taken.
        let room = if pkm_core::companion::companion_owner(&name).is_some() {
            2 * MAX_FILES
        } else {
            MAX_FILES
        };
        if entries.len() >= room {
            skip(&name, "file_limit", &mut skipped);
            continue;
        }
        if total.saturating_add(unpacked) > MAX_READ_BYTES {
            skip(&name, "size_limit", &mut skipped);
            continue;
        }
        if u32at(bytes, local)? != 0x0403_4b50 {
            return Err(ImportError("malformed zip: bad local header".to_owned()));
        }
        let local_name = u16at(bytes, local + 26)? as usize;
        let local_extra = u16at(bytes, local + 28)? as usize;
        let from = local + 30 + local_name + local_extra;
        let compressed_bytes = bytes
            .get(from..from + compressed)
            .ok_or_else(|| ImportError("malformed zip: truncated data".to_owned()))?;
        let content = if method == 0 {
            compressed_bytes.to_vec()
        } else {
            let decoder = DeflateDecoder::new(compressed_bytes);
            // The declared size can lie, so the room left is what counts.
            let room = MAX_ZIP_FILE_BYTES.min(MAX_READ_BYTES - total);
            let mut out = Vec::with_capacity(unpacked.min(room));
            decoder
                .take(room as u64 + 1)
                .read_to_end(&mut out)
                .map_err(|error| ImportError(format!("malformed zip: {error}")))?;
            if out.len() > room {
                skip(&name, "too_large", &mut skipped);
                continue;
            }
            out
        };
        total += content.len();
        entries.push((name, content));
    }
    Ok(ZipRead {
        entries,
        names,
        skipped,
    })
}

/// Native convenience wrapper: read a ZIP file from disk, then use the same
/// bounded, pure reader as the browser module.
#[cfg(feature = "native")]
pub fn read_zip(path: &std::path::Path) -> Result<ZipRead, ImportError> {
    let bytes = std::fs::read(path)
        .map_err(|error| ImportError(format!("could not read the zip: {error}")))?;
    read_zip_bytes(&bytes)
}
