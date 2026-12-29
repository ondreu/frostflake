//! Files a page hands over piece by piece: one chosen or pasted in the web
//! view has no path the app could read, and a long one does not fit into one
//! message. The pieces go straight into the vault's own copy; nothing holds
//! the whole file.

use std::{
    collections::HashMap,
    io::{self, Read},
    sync::{
        Mutex, PoisonError,
        atomic::{AtomicU64, Ordering},
        mpsc::{Receiver, SyncSender, sync_channel},
    },
    time::{Duration, Instant},
};

use pkm_vault_fs::{AttachmentReceipt, VaultError};

/// A page that went away sends no more; its half of a file goes with the next upload.
const FORGOTTEN: Duration = Duration::from_secs(120);

type Outcome = Result<AttachmentReceipt, VaultError>;

struct Upload {
    pieces: SyncSender<Vec<u8>>,
    done: Receiver<Outcome>,
    used: Instant,
}

#[derive(Default)]
pub struct Uploads {
    last: AtomicU64,
    open: Mutex<HashMap<u64, Upload>>,
}

/// The pieces as one file, which ends when the sender is dropped.
struct Pieces {
    from: Receiver<Vec<u8>>,
    piece: Vec<u8>,
    at: usize,
}

impl Read for Pieces {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        while self.at == self.piece.len() {
            match self.from.recv() {
                Ok(piece) => (self.piece, self.at) = (piece, 0),
                Err(_) => return Ok(0),
            }
        }
        let length = buffer.len().min(self.piece.len() - self.at);
        buffer[..length].copy_from_slice(&self.piece[self.at..self.at + length]);
        self.at += length;
        Ok(length)
    }
}

impl Uploads {
    /// Starts `import`, which reads the file from what [`Uploads::piece`] brings.
    pub fn start(
        &self,
        import: impl FnOnce(&mut dyn Read) -> Outcome + Send + 'static,
    ) -> io::Result<u64> {
        let (pieces, from) = sync_channel(2);
        let (tell, done) = sync_channel(1);
        std::thread::Builder::new()
            .name("upload".into())
            .spawn(move || {
                let mut file = Pieces {
                    from,
                    piece: Vec::new(),
                    at: 0,
                };
                let _ = tell.send(import(&mut file));
            })?;
        let id = self.last.fetch_add(1, Ordering::Relaxed) + 1;
        let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
        open.retain(|_, upload| upload.used.elapsed() < FORGOTTEN);
        open.insert(
            id,
            Upload {
                pieces,
                done,
                used: Instant::now(),
            },
        );
        Ok(id)
    }

    /// Hands over the next piece, waiting for the disk. False when the copy
    /// has already stopped: [`Uploads::finish`] says why.
    pub fn piece(&self, id: u64, bytes: Vec<u8>) -> bool {
        let pieces = {
            let mut open = self.open.lock().unwrap_or_else(PoisonError::into_inner);
            let Some(upload) = open.get_mut(&id) else {
                return false;
            };
            upload.used = Instant::now();
            upload.pieces.clone()
        };
        pieces.send(bytes).is_ok()
    }

    /// The file is complete, or the page gave up: what became of it.
    pub fn finish(&self, id: u64) -> Option<Outcome> {
        let upload = self
            .open
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id)?;
        drop(upload.pieces);
        upload.done.recv().ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pieces_become_one_file_and_a_missing_one_leaves_none() {
        let root = tempfile::tempdir().unwrap();
        let vault = std::sync::Arc::new(pkm_vault_fs::Vault::open(root.path()).unwrap());
        let uploads = Uploads::default();
        let bring = |pieces: &[&[u8]]| {
            let vault = std::sync::Arc::clone(&vault);
            let id = uploads
                .start(move |file| {
                    vault.import_attachment_from(file, 7, "a.bin", Some(""), None, None)
                })
                .unwrap();
            for piece in pieces {
                uploads.piece(id, piece.to_vec());
            }
            uploads.finish(id).unwrap()
        };
        assert_eq!(
            bring(&[b"abc", b"de"]).unwrap_err().code(),
            "copy_incomplete"
        );
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
        assert_eq!(bring(&[b"abc", b"", b"defg"]).unwrap().path, "a.bin");
        assert_eq!(
            std::fs::read(root.path().join("a.bin")).unwrap(),
            b"abcdefg"
        );
        assert!(!uploads.piece(99, vec![1]) && uploads.finish(99).is_none());
    }
}
