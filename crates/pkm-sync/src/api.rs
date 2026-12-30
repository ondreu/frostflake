//! The sync server's HTTP API as a [`Transport`], over any HTTP client.
//!
//! Native clients and the web app share the paths, JSON bodies, and error
//! mapping here; each supplies only an [`Http`] that sends one request.

use std::collections::BTreeMap;

use crate::{
    BlobId, ChainOp, Changes, Checkpoint, ConflictPublish, ConflictResolve, EpochPublish,
    EpochPublishResult, Epochs, FileId, FileVersions, GcReport, Heads, KeyEpoch, Push, PushResult,
    Sequenced, VaultId, VersionId, WrappingKeys,
    engine::{SyncError, Transport},
};

/// `GET /v1/vaults/{vault}/chain` answer.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize)]
pub struct ChainResponse {
    pub ops: Vec<ChainOp>,
    #[serde(default)]
    pub owner_signing_public: Option<String>,
}

/// Responses larger than this are refused (blobs are at most a few MiB).
pub const MAX_RESPONSE_BYTES: usize = 8 << 20;

/// One HTTP request. Implementations add nothing but the transport: the
/// path already holds the query, and the headers are the ones given.
#[allow(async_fn_in_trait)]
pub trait Http {
    /// Sends `method url` with the headers and body, and returns the status
    /// and the body. A failure to connect or read is a
    /// [`SyncError::Transport`]; an HTTP error status is not an error here.
    async fn request(
        &self,
        method: &str,
        url: &str,
        headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<(u16, Vec<u8>), SyncError>;
}

/// The vault's API on one server, authenticated with a device token.
pub struct ApiTransport<H> {
    http: H,
    base: String,
    authorization: String,
}

impl<H: Http> ApiTransport<H> {
    /// `server` is the base URL, such as `https://sync.example.internal`.
    pub fn new(http: H, server: &str, vault: VaultId, token: &str) -> Self {
        Self {
            http,
            base: format!("{}/v1/vaults/{vault}", server.trim_end_matches('/')),
            authorization: format!("Bearer {token}"),
        }
    }

    pub fn http(&self) -> &H {
        &self.http
    }

    async fn call(
        &self,
        method: &str,
        path: &str,
        content_type: Option<&str>,
        body: Option<&[u8]>,
    ) -> Result<Vec<u8>, SyncError> {
        let mut headers = vec![("Authorization", self.authorization.as_str())];
        if let Some(content_type) = content_type {
            headers.push(("Content-Type", content_type));
        }
        let url = format!("{}{path}", self.base);
        let (status, body) = self.http.request(method, &url, &headers, body).await?;
        if body.len() > MAX_RESPONSE_BYTES {
            return Err(SyncError::Transport("the response is too large".into()));
        }
        if !(200..300).contains(&status) {
            return Err(SyncError::Transport(status_error(status, &body)));
        }
        Ok(body)
    }

    async fn get(&self, path: &str) -> Result<Vec<u8>, SyncError> {
        self.call("GET", path, None, None).await
    }

    async fn post<T: serde::Serialize>(&self, path: &str, body: &T) -> Result<Vec<u8>, SyncError> {
        let body = serde_json::to_vec(body).map_err(failed)?;
        self.call("POST", path, Some("application/json"), Some(&body))
            .await
    }

    /// The canonical epochs visible to this device, each with this device's
    /// own wrapped key when one exists.
    pub async fn epochs(&self) -> Result<Epochs, SyncError> {
        let body = self.get("/epochs").await?;
        serde_json::from_slice(&body).map_err(failed)
    }

    /// Active devices and their registered wrapping public keys.
    pub async fn wrapping_keys(&self) -> Result<WrappingKeys, SyncError> {
        json(&self.get("/devices/wrapping-keys").await?)
    }

    /// Publishes a candidate epoch. The server's tie-break may return a
    /// different canonical epoch.
    pub async fn publish_epoch(
        &self,
        publish: &EpochPublish,
    ) -> Result<EpochPublishResult, SyncError> {
        json(&self.post("/epochs", publish).await?)
    }

    /// Asks the server to collect orphaned blobs older than its grace
    /// period, but only if `epoch` is canonical and every head uses it.
    pub async fn collect_blobs(&self, epoch: KeyEpoch) -> Result<GcReport, SyncError> {
        let body = serde_json::to_vec(&serde_json::json!({ "epoch": epoch })).map_err(failed)?;
        json(
            &self
                .call(
                    "POST",
                    "/blobs/collect",
                    Some("application/json"),
                    Some(&body),
                )
                .await?,
        )
    }

    /// Registers this device's X25519 wrapping public key, signed by
    /// the device's signing key (docs 4.9). Repeating it is idempotent.
    /// The signature is mandatory: unsigned registrations are refused.
    pub async fn register_wrapping(
        &self,
        public_hex: &str,
        signature_b64: &str,
    ) -> Result<(), SyncError> {
        let value = serde_json::json!({ "public": public_hex, "signature": signature_b64 });
        let body = serde_json::to_vec(&value).map_err(failed)?;
        self.call(
            "PUT",
            "/devices/self/wrapping-key",
            Some("application/json"),
            Some(&body),
        )
        .await
        .map(|_| ())
    }

    /// The vault's stored key-chain ops and owner public key.
    pub async fn chain(&self) -> Result<ChainResponse, SyncError> {
        json(&self.get("/chain").await?)
    }

    /// Appends one signed chain op (membership change, docs 4.9).
    pub async fn append_chain(&self, op: &ChainOp) -> Result<(), SyncError> {
        self.post("/chain", op).await.map(|_| ())
    }

    /// The latest member-signed history checkpoint from every signer.
    pub async fn checkpoints(&self) -> Result<Vec<Checkpoint>, SyncError> {
        let body = self.get("/checkpoints").await?;
        let value: serde_json::Value = json(&body)?;
        serde_json::from_value(value["checkpoints"].clone()).map_err(failed)
    }

    /// Publishes one signed history checkpoint after an accepted push.
    pub async fn publish_checkpoint(&self, checkpoint: &Checkpoint) -> Result<(), SyncError> {
        self.post("/checkpoints", checkpoint).await.map(|_| ())
    }

    pub async fn conflicts(&self) -> Result<Vec<ConflictPublish>, SyncError> {
        let body = self.get("/conflicts").await?;
        let value: serde_json::Value = json(&body)?;
        serde_json::from_value(value["conflicts"].clone()).map_err(failed)
    }
    pub async fn publish_conflict(&self, publish: &ConflictPublish) -> Result<(), SyncError> {
        self.post("/conflicts", publish).await.map(|_| ())
    }
    pub async fn resolve_conflict(
        &self,
        file: FileId,
        pending: VersionId,
    ) -> Result<(), SyncError> {
        let resolve = ConflictResolve {
            pending_revision: pending,
        };
        self.call(
            "DELETE",
            &format!("/conflicts/{file}"),
            Some("application/json"),
            Some(&serde_json::to_vec(&resolve).map_err(failed)?),
        )
        .await
        .map(|_| ())
    }

    /// Waits up to `seconds` (the server caps it at 25) for versions after
    /// `after`, and tells whether there are any, or the server's history
    /// was rewound. A cheap way to learn when to sync.
    pub async fn wait_for_changes(&self, after: u64, seconds: u64) -> Result<bool, SyncError> {
        let page: serde_json::Value = json(
            &self
                .get(&format!("/changes?after={after}&limit=1&wait={seconds}"))
                .await?,
        )?;
        Ok(page["rewound"].as_bool() == Some(true)
            || page["versions"]
                .as_array()
                .is_some_and(|versions| !versions.is_empty()))
    }
}

/// `HTTP 404 not_found`: the status and the server's error code, never the
/// rest of the body.
fn status_error(status: u16, body: &[u8]) -> String {
    let code = serde_json::from_slice::<serde_json::Value>(body)
        .ok()
        .and_then(|value| value["error"].as_str().map(str::to_owned))
        .filter(|code| {
            code.len() <= 64
                && code
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        })
        .unwrap_or_default();
    format!("HTTP {status} {code}").trim_end().to_owned()
}

fn failed(error: impl std::fmt::Display) -> SyncError {
    SyncError::Transport(error.to_string())
}

fn json<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T, SyncError> {
    serde_json::from_slice(bytes).map_err(failed)
}

impl<H: Http> Transport for ApiTransport<H> {
    /// Every head, exactly as the vault was at the last page's sequence.
    /// Pages are read by sequence, so a file that another device changes
    /// meanwhile comes again, further on, with its new version: the later one
    /// counts. A list that lacked such a file would not match what a device
    /// signed for that sequence, and would look like a file the server lost.
    /// A server that is set back to a backup meanwhile is read from the start.
    async fn heads(&self) -> Result<Heads, SyncError> {
        let mut after = 0;
        let mut reached = 0;
        let mut restarts = 0;
        let mut newest = BTreeMap::new();
        loop {
            let page: Heads = json(&self.get(&format!("/heads?after={after}&limit=200")).await?)?;
            let sequence = page.sequence;
            if sequence < reached {
                restarts += 1;
                if restarts > 3 {
                    return Err(SyncError::Transport(
                        "the server's history keeps going back".into(),
                    ));
                }
                (after, reached) = (0, 0);
                newest.clear();
                continue;
            }
            reached = sequence;
            let last = page.heads.last().map(|head| head.seq);
            for head in page.heads {
                if head.seq <= sequence {
                    newest.insert(head.version.file_id, head);
                }
            }
            match last {
                Some(last) if page.more && last > after && last < sequence => after = last,
                _ => {
                    let mut heads: Vec<_> = newest.into_values().collect();
                    heads.sort_by_key(|head| head.seq);
                    return Ok(Heads {
                        sequence,
                        heads,
                        more: false,
                    });
                }
            }
        }
    }

    async fn changes(
        &self,
        after: u64,
        checkpoint: Option<(u64, VersionId)>,
    ) -> Result<Changes, SyncError> {
        let at = checkpoint
            .map(|(seq, version)| format!("&at_seq={seq}&at={version}"))
            .unwrap_or_default();
        json(
            &self
                .get(&format!("/changes?after={after}{at}&limit=200"))
                .await?,
        )
    }

    async fn missing_blobs(
        &self,
        blobs: &[(BlobId, KeyEpoch)],
    ) -> Result<Vec<(BlobId, KeyEpoch)>, SyncError> {
        if blobs.is_empty() {
            return Ok(Vec::new());
        }
        let body: Vec<_> = blobs
            .iter()
            .map(|(blob, epoch)| serde_json::json!({ "blob": blob, "epoch": epoch }))
            .collect();
        let value: serde_json::Value = json(
            &self
                .post("/blobs/missing", &serde_json::json!({ "blobs": body }))
                .await?,
        )?;
        serde_json::from_value(value["missing"].clone()).map_err(failed)
    }

    async fn put_blob(&self, blob: BlobId, epoch: KeyEpoch, bytes: &[u8]) -> Result<(), SyncError> {
        self.call(
            "PUT",
            &format!("/blobs/{blob}?epoch={epoch}"),
            Some("application/octet-stream"),
            Some(bytes),
        )
        .await
        .map(|_| ())
    }

    async fn get_blob(&self, blob: BlobId, epoch: KeyEpoch) -> Result<Vec<u8>, SyncError> {
        self.get(&format!("/blobs/{blob}?epoch={epoch}")).await
    }

    async fn push(&self, push: &Push) -> Result<PushResult, SyncError> {
        json(&self.post("/versions", push).await?)
    }

    async fn file_versions(&self, file: FileId) -> Result<Vec<Sequenced>, SyncError> {
        let page: FileVersions = json(&self.get(&format!("/files/{file}/versions")).await?)?;
        Ok(page.versions)
    }

    async fn checkpoints(&self) -> Result<Vec<Checkpoint>, SyncError> {
        ApiTransport::checkpoints(self).await
    }

    async fn publish_checkpoint(&self, checkpoint: &Checkpoint) -> Result<(), SyncError> {
        ApiTransport::publish_checkpoint(self, checkpoint).await
    }
    async fn conflicts(&self) -> Result<Vec<ConflictPublish>, SyncError> {
        ApiTransport::conflicts(self).await
    }
    async fn publish_conflict(&self, publish: &ConflictPublish) -> Result<(), SyncError> {
        ApiTransport::publish_conflict(self, publish).await
    }
    async fn resolve_conflict(&self, file: FileId, pending: VersionId) -> Result<(), SyncError> {
        ApiTransport::resolve_conflict(self, file, pending).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn errors_carry_only_the_status_and_a_plain_code() {
        assert_eq!(
            status_error(404, br#"{"error":"not_found"}"#),
            "HTTP 404 not_found"
        );
        assert_eq!(status_error(502, b"<html>Bad gateway</html>"), "HTTP 502");
        assert_eq!(
            status_error(400, br#"{"error":"token abc def"}"#),
            "HTTP 400"
        );
    }
}
