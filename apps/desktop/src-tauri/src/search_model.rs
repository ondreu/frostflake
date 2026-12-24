//! Search by meaning on this device: the model's download, asked for once,
//! its removal, and reading the open vault in the background.
//!
//! The network is used for one thing, fetching the two pinned files after the
//! user said yes. Notes and queries stay in this process.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use pkm_embed::{EmbedError, Embedder, InstallError, MODEL, SNOWFLAKE_ARCTIC_EMBED_XS as BEFORE};
use pkm_retrieval::PassageEmbedder;
use pkm_vault_fs::{Reading, Vault};
use serde::Serialize;

use crate::{CommandError, Session, command_task};

/// How long the model works on notes before it lets other work run, and how
/// long it rests then: reading a large vault must not be felt.
const WORK: Duration = Duration::from_millis(200);
const REST: Duration = Duration::from_millis(50);
/// How soon a note that was written is read. Looking costs a walk of the files.
#[cfg(not(test))]
const AGAIN: Duration = Duration::from_secs(20);
#[cfg(test)]
const AGAIN: Duration = Duration::from_millis(20);

/// What the UI says about the model; the same words as the browser's host.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ModelState {
    /// Search by meaning is switched off for this process (`PKM_SEARCH=bm25`).
    Off,
    /// Not on this device: offer it.
    #[default]
    Missing,
    Downloading,
    /// On the disk, being loaded.
    Opening,
    Ready,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct ModelStatus {
    pub state: ModelState,
    /// Size of the download, and how much of it is here.
    pub bytes: u64,
    pub done: u64,
    /// Where it comes from, to say so before it is fetched.
    pub from: &'static str,
    /// How many notes of the open vault the model has read.
    pub read: Option<Reading>,
    /// Why the last download or load failed: `network`, `wrong_file` or `disk`.
    pub error: Option<&'static str>,
}

#[derive(Default)]
struct Held {
    state: ModelState,
    error: Option<&'static str>,
    model: Option<Arc<dyn PassageEmbedder>>,
    /// Stops the download that runs.
    stop: Arc<AtomicBool>,
    /// The open vault and its folder.
    vault: Option<(Weak<Vault>, PathBuf)>,
    reading: bool,
    read: Option<Reading>,
}

#[derive(Default)]
pub struct SearchModel {
    held: Mutex<Held>,
    done: AtomicU64,
}

/// One per process: a model is loaded once, whatever vault is open.
pub static SHARED: std::sync::LazyLock<Arc<SearchModel>> = std::sync::LazyLock::new(Arc::default);

fn cache() -> Option<PathBuf> {
    pkm_embed::default_cache()
}

impl SearchModel {
    fn held(&self) -> MutexGuard<'_, Held> {
        self.held.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn status(&self) -> ModelStatus {
        let held = self.held();
        ModelStatus {
            state: if pkm_embed::switched_off() {
                ModelState::Off
            } else {
                held.state
            },
            bytes: MODEL.bytes(),
            done: self.done.load(Ordering::Relaxed),
            from: "huggingface.co",
            read: held.read,
            error: held.error,
        }
    }

    /// Makes `vault` the one that is searched. The model loads in the
    /// background: a vault opens as fast with it as without it.
    pub fn attach(self: &Arc<Self>, vault: &Arc<Vault>, path: &Path) {
        {
            let mut held = self.held();
            held.vault = Some((Arc::downgrade(vault), path.to_path_buf()));
            held.read = None;
        }
        if pkm_embed::switched_off() {
            return;
        }
        let this = Arc::clone(self);
        let open = Arc::downgrade(vault);
        std::thread::spawn(move || {
            this.load();
            // Notes written from now on, here or by another app, are read soon
            // after, not only when somebody searches.
            while open.strong_count() > 0 && this.is_open(&open) {
                this.read_vault();
                std::thread::sleep(AGAIN);
            }
        });
    }

    fn is_open(&self, vault: &Weak<Vault>) -> bool {
        self.held()
            .vault
            .as_ref()
            .is_some_and(|(now, _)| now.ptr_eq(vault))
    }

    /// Loads the model when it is on the disk and no one did yet.
    fn load(&self) {
        {
            let mut held = self.held();
            if held.model.is_some() || held.state != ModelState::Missing {
                return;
            }
            held.state = ModelState::Opening;
        }
        let opened = cache().map(|cache| Embedder::open(&MODEL, &cache));
        let mut held = self.held();
        held.state = ModelState::Missing;
        match opened {
            Some(Ok(model)) => {
                held.model = Some(Arc::new(model));
                give_back();
                held.state = ModelState::Ready;
                held.error = None;
            }
            None | Some(Err(EmbedError::Missing(_))) => {}
            Some(Err(error)) => {
                log_line!("pkm-desktop: the search model did not load: {error}");
                held.error = Some(match error {
                    EmbedError::Checksum { .. } => "wrong_file",
                    _ => "disk",
                });
            }
        }
    }

    /// Reads the open vault with the model until all of it is read, in one
    /// thread at a time. Does nothing without a model.
    pub fn read_vault(self: &Arc<Self>) {
        let (model, vault, path) = {
            let mut held = self.held();
            let Some(model) = held.model.clone() else {
                return;
            };
            let Some((vault, path)) = held.vault.clone() else {
                return;
            };
            let Some(vault) = vault.upgrade() else {
                return;
            };
            if held.reading {
                return;
            }
            held.reading = true;
            (model, vault, path)
        };
        let this = Arc::clone(self);
        std::thread::spawn(move || {
            if !vault.has_embedder() {
                vault.set_embedder(model);
                if let Some(dir) = pkm_vault_fs::default_index_dir(&path) {
                    match vault.persist_vectors(&dir) {
                        Ok(loaded) => {
                            log_line!("pkm-desktop: loaded {loaded} cached passage vectors");
                        }
                        Err(error) => log_line!("pkm-desktop: vectors stay in memory: {error}"),
                    }
                }
            }
            let vault = {
                let weak = Arc::downgrade(&vault);
                drop(vault);
                weak
            };
            loop {
                // A closed vault is let go; a removed model stops the work.
                let Some(open) = vault.upgrade().filter(|open| open.has_embedder()) else {
                    break;
                };
                let step = open.meaning_step(WORK);
                drop(open);
                let mut held = this.held();
                if !held
                    .vault
                    .as_ref()
                    .is_some_and(|(now, _)| now.ptr_eq(&vault))
                {
                    break;
                }
                match step {
                    Ok(read) => {
                        held.read = Some(read).filter(|_| held.model.is_some());
                        if read.done >= read.total {
                            break;
                        }
                    }
                    Err(error) => {
                        log_line!("pkm-desktop: the model stopped reading: {error}");
                        break;
                    }
                }
                drop(held);
                std::thread::sleep(REST);
            }
            let moved_on = {
                let mut held = this.held();
                held.reading = false;
                held.vault
                    .as_ref()
                    .is_some_and(|(now, _)| !now.ptr_eq(&vault))
            };
            // Another vault was opened meanwhile, and its turn was refused.
            if moved_on {
                this.read_vault();
            }
        });
    }

    /// Fetches the model with `fetch` and loads it. Returns at once when a
    /// download runs or the model is here.
    fn install(
        self: &Arc<Self>,
        cache: &Path,
        fetch: impl FnMut(&str, &mut dyn FnMut(&[u8]) -> bool) -> Result<(), String>,
    ) {
        let stop = {
            let mut held = self.held();
            if held.state != ModelState::Missing {
                return;
            }
            held.state = ModelState::Downloading;
            held.error = None;
            held.stop = Arc::default();
            Arc::clone(&held.stop)
        };
        self.done.store(0, Ordering::Relaxed);
        let mut result = pkm_embed::install(&MODEL, cache, fetch, |done| {
            self.done.store(done, Ordering::Relaxed);
            !stop.load(Ordering::Relaxed)
        });
        {
            let mut held = self.held();
            held.state = ModelState::Missing;
            // Cancelled after the last file got its name: it goes again, and is not loaded.
            if result.is_ok() && stop.load(Ordering::Relaxed) {
                result = pkm_embed::uninstall(&MODEL, cache)
                    .map_err(InstallError::Io)
                    .and(Err(InstallError::Stopped));
            }
            held.error = match &result {
                Ok(()) | Err(InstallError::Stopped) => None,
                Err(InstallError::WrongFile(_)) => Some("wrong_file"),
                Err(InstallError::Network(_)) => Some("network"),
                Err(InstallError::Io(_)) => Some("disk"),
            };
        }
        match result {
            Ok(()) => {
                // The model it replaces, and what that one computed, have no use left.
                let old = pkm_embed::uninstall(&BEFORE, cache)
                    .and_then(|()| pkm_vault_fs::remove_vectors(&BEFORE.version()));
                if let Err(error) = old {
                    log_line!("pkm-desktop: the old search model stays: {error}");
                }
                self.load();
                self.read_vault();
            }
            Err(error) => log_line!("pkm-desktop: the search model was not installed: {error:?}"),
        }
    }

    fn stop(&self) {
        self.held().stop.store(true, Ordering::Relaxed);
    }

    /// Takes the model and everything computed with it off this device.
    fn remove(&self, cache: &Path) -> std::io::Result<()> {
        let vault = {
            let mut held = self.held();
            held.stop.store(true, Ordering::Relaxed);
            held.model = None;
            held.read = None;
            held.error = None;
            if held.state == ModelState::Ready {
                held.state = ModelState::Missing;
            }
            held.vault.as_ref().and_then(|(vault, _)| vault.upgrade())
        };
        if let Some(vault) = vault {
            vault.clear_embedder();
        }
        pkm_embed::uninstall(&MODEL, cache)?;
        pkm_vault_fs::remove_vectors(&MODEL.version())
    }
}

/// Opening the model takes twice the memory it keeps. glibc holds on to the
/// rest unless it is told not to; elsewhere it goes back by itself.
fn give_back() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        unsafe extern "C" {
            fn malloc_trim(pad: usize) -> std::ffi::c_int;
        }
        // SAFETY: a glibc call that takes a number and may be made at any time.
        unsafe { malloc_trim(0) };
    }
}

/// Reads one pinned URL. Hugging Face answers with a redirect to its store.
fn download(url: &str, send: &mut dyn FnMut(&[u8]) -> bool) -> Result<(), String> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .https_only(true)
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_recv_response(Some(Duration::from_secs(30)))
        .timeout_recv_body(Some(Duration::from_secs(3600)))
        .user_agent("Frostflake")
        .build()
        .into();
    let mut response = agent.get(url).call().map_err(|error| error.to_string())?;
    let mut body = response.body_mut().as_reader();
    let mut buffer = vec![0; 64 << 10];
    loop {
        match body.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(read) if send(&buffer[..read]) => {}
            Ok(_) => return Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error.to_string()),
        }
    }
}

fn no_folder() -> CommandError {
    CommandError::Failed {
        code: "search_model",
        message: "This device has no folder for the search model.".into(),
    }
}

#[tauri::command]
pub fn search_model_status(session: tauri::State<'_, Session>) -> ModelStatus {
    // Notes changed since the model last read: it reads on.
    let status = SHARED.status();
    if status.state == ModelState::Ready
        && session
            .get()
            .is_some_and(|open| !open.vault.meaning_ready())
    {
        SHARED.read_vault();
    }
    status
}

/// Starts the download and returns; `search_model_status` tells how far it is.
#[tauri::command]
pub fn search_model_download() -> Result<(), CommandError> {
    let cache = cache().ok_or_else(no_folder)?;
    let shared = Arc::clone(&SHARED);
    std::thread::spawn(move || shared.install(&cache, download));
    Ok(())
}

#[tauri::command]
pub fn search_model_cancel() {
    SHARED.stop();
}

#[tauri::command]
pub async fn search_model_remove() -> Result<(), CommandError> {
    command_task(|| {
        let cache = cache().ok_or_else(no_folder)?;
        SHARED.remove(&cache).map_err(|error| CommandError::Failed {
            code: "search_model",
            message: format!("The search model could not be removed: {error}"),
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_download_shows_progress_stops_when_asked_and_refuses_an_altered_file() {
        let cache = tempfile::tempdir().unwrap();
        let model = Arc::new(SearchModel::default());
        assert_eq!(model.status().state, ModelState::Missing);
        assert_eq!(model.status().bytes, 164_462_521);

        // Stopped from outside after the first piece.
        let other = Arc::clone(&model);
        let mut pieces = 0;
        model.install(cache.path(), |_, send| {
            while send(&[0; 1000]) {
                pieces += 1;
                assert_eq!(other.status().state, ModelState::Downloading);
                assert_eq!(other.status().done, 1000 * pieces);
                other.stop();
            }
            Ok(())
        });
        assert_eq!(pieces, 1);
        let status = model.status();
        assert_eq!((status.state, status.error), (ModelState::Missing, None));

        model.install(cache.path(), |_, send| {
            send(b"altered");
            Ok(())
        });
        assert_eq!(model.status().error, Some("wrong_file"));
        model.install(cache.path(), |_, _| Err("no network".into()));
        let status = model.status();
        assert_eq!(
            (status.state, status.error),
            (ModelState::Missing, Some("network"))
        );
        let left: Vec<_> = walk(cache.path());
        assert!(left.is_empty(), "left behind: {left:?}");
    }

    struct Same;
    impl PassageEmbedder for Same {
        fn version(&self) -> String {
            "same".into()
        }
        fn embed_query(&self, _: &str) -> Result<Vec<f32>, String> {
            Ok(vec![1.0])
        }
        fn embed_document(&self, _: &str) -> Result<Vec<f32>, String> {
            Ok(vec![1.0])
        }
    }

    #[test]
    fn a_note_written_later_is_read_without_a_search() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("First.md"), "One.\n").unwrap();
        let vault = Arc::new(Vault::open(dir.path()).unwrap());
        vault.set_embedder(Arc::new(Same));
        let model = Arc::new(SearchModel::default());
        {
            let mut held = model.held();
            held.model = Some(Arc::new(Same));
            held.state = ModelState::Ready;
        }
        model.attach(&vault, dir.path());
        let until = |notes: usize| {
            let end = std::time::Instant::now() + Duration::from_secs(20);
            while model.status().read.is_none_or(|read| read.done != notes) {
                assert!(
                    std::time::Instant::now() < end,
                    "{notes} notes were not read"
                );
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        until(1);
        std::fs::write(dir.path().join("Second.md"), "Two.\n").unwrap();
        until(2);
    }

    fn walk(dir: &Path) -> Vec<PathBuf> {
        let mut files = Vec::new();
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                files.extend(walk(&path));
            } else {
                files.push(path);
            }
        }
        files
    }
}
