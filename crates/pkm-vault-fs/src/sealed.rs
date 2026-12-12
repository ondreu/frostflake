//! Durable state files with a format version and a checksum, so a damaged
//! or hand-edited batch journal or recovery intent is refused instead of
//! being trusted. Files written before sealing (a bare value) are still read.

use std::io;

use pkm_core::Note;
use serde::{Deserialize, Serialize, de::DeserializeOwned};

/// The current sealed format.
const FORMAT: u32 = 2;

#[derive(Serialize)]
struct SealedRef<'a, T> {
    format: u32,
    /// SHA-256 of the compact JSON of `body`.
    sha256: String,
    body: &'a T,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sealed<T> {
    format: u32,
    sha256: String,
    body: T,
}

fn digest<T: Serialize>(value: &T) -> io::Result<String> {
    let json = serde_json::to_string(value).map_err(io::Error::other)?;
    Ok(Note::from_source(json).revision().to_string())
}

pub(crate) fn seal<T: Serialize>(value: &T) -> io::Result<Vec<u8>> {
    serde_json::to_vec(&SealedRef {
        format: FORMAT,
        sha256: digest(value)?,
        body: value,
    })
    .map_err(io::Error::other)
}

/// Marks an error as damaged state rather than a damaged note.
#[derive(Debug)]
struct Damaged(String);

impl std::fmt::Display for Damaged {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for Damaged {}

fn damaged(what: &str, detail: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        Damaged(format!("damaged {what}: {detail}")),
    )
}

pub(crate) fn is_damaged(error: &io::Error) -> bool {
    error.get_ref().is_some_and(|inner| inner.is::<Damaged>())
}

/// Reads a sealed value, or a bare value written before sealing.
pub(crate) fn unseal<T: Serialize + DeserializeOwned>(bytes: &[u8], what: &str) -> io::Result<T> {
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|error| damaged(what, &error.to_string()))?;
    if value.get("sha256").is_none() || value.get("format").is_none() {
        return serde_json::from_value(value).map_err(|error| damaged(what, &error.to_string()));
    }
    let sealed: Sealed<T> =
        serde_json::from_value(value).map_err(|error| damaged(what, &error.to_string()))?;
    if sealed.format != FORMAT {
        return Err(damaged(what, &format!("unknown format {}", sealed.format)));
    }
    if digest(&sealed.body)? != sealed.sha256 {
        return Err(damaged(what, "checksum mismatch"));
    }
    Ok(sealed.body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug, Deserialize, PartialEq, Serialize)]
    struct Sample {
        path: String,
        entries: Vec<Option<u32>>,
    }

    #[test]
    fn seals_reads_legacy_and_refuses_damage() {
        let sample = Sample {
            path: "Notes/Résumé.md".into(),
            entries: vec![Some(1), None],
        };
        let bytes = seal(&sample).unwrap();
        assert_eq!(unseal::<Sample>(&bytes, "test").unwrap(), sample);
        let legacy = serde_json::to_vec(&sample).unwrap();
        assert_eq!(unseal::<Sample>(&legacy, "test").unwrap(), sample);

        let text = String::from_utf8(bytes).unwrap();
        let edited = text.replace("Résumé", "Resume");
        let error = unseal::<Sample>(edited.as_bytes(), "test").unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(error.to_string().contains("checksum mismatch"), "{error}");
        assert_eq!(crate::VaultError::from(error).code(), "damaged_state");
        let future = text.replace("\"format\":2", "\"format\":3");
        assert!(unseal::<Sample>(future.as_bytes(), "test").is_err());
        let torn = &text.as_bytes()[..text.len() / 2];
        assert!(unseal::<Sample>(torn, "test").is_err());
    }
}
