//! What the page gives: the vault's files and the device's private storage.

use std::{cell::RefCell, collections::HashMap};

use js_sys::{Array, Uint8Array};
use pkm_mesh::{
    ask::Question,
    disk::{AsyncDisk, stays_here},
};
use pkm_sync::excludes::{SyncRules, SyncSettings, syncable};
use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(typescript_custom_section)]
const HOSTS: &str = r#"
/** The vault and this device's private storage. Every method rejects on
 * failure. */
export interface MeshHost {
  /** Every file with the SHA-256 (hex) of its bytes and when it was written
   * (milliseconds; null where a finished write is never lost). Rejects when
   * the vault is not the one this device last synced, or its storage is gone. */
  list(): Promise<[string, string, number | null][]>;
  /** Files the last list() left out: too large, or with a name this
   * browser's storage does not take. */
  leftOut(): Promise<string[]>;
  /** The vault's sync settings file, or null. */
  settings(): Promise<Uint8Array | null>;
  read(path: string): Promise<Uint8Array>;
  /** `expected` is the revision to replace, null for a new file. */
  write(path: string, bytes: Uint8Array, expected: string | null): Promise<void>;
  rename(from: string, to: string, expected: string): Promise<void>;
  remove(path: string, expected: string): Promise<void>;
  /** Puts `bytes` at `offset` of the device's log, dropping what is there
   * and after it; resolves once they survive a power cut. */
  append(offset: number, bytes: Uint8Array): Promise<void>;
  /** Replaces the whole log at once. */
  rewrite(bytes: Uint8Array): Promise<void>;
  saveApplied(applied: Uint8Array, unsettled: string): Promise<void>;
  saveContacts(text: string): Promise<void>;
  /** Keeps the user's own server, or forgets it (""). */
  saveMailbox(text: string): Promise<void>;
  /** Keeps which private sessions were let in and which were ended; resolves
   * once that survives a power cut. */
  saveGuests(bytes: Uint8Array): Promise<void>;
  /** One request to the user's own server: the status and the body. Rejects
   * when no answer came. */
  askServer(method: string, url: string, token: string | undefined,
    contentType: string | undefined, body: Uint8Array | undefined): Promise<[number, Uint8Array]>;
  /** As in JoinStore. */
  countTry(code: string, change: number): Promise<boolean>;
  /** The versions of a note kept in this browser, newest first, as JSON; for
   * a member of the group that asks (`mesh-worker.ts`). */
  localVersions(path: string): Promise<string>;
  /** One of them, or null. */
  localVersion(path: string, revision: string): Promise<Uint8Array | null>;
  /** The device map or what it shows changed; `written` are the files the
   * mesh just changed. */
  changed(written: string[]): void;
}

/** Private storage while a new device joins. */
export interface JoinStore {
  /** Changes how many proofs of this code were sent (1, -1, or 0 to ask),
   * durably; false when none is left. */
  countTry(code: string, change: number): Promise<boolean>;
  /** Keeps the new device; resolves once it survives a power cut. */
  keep(secret: Uint8Array, log: Uint8Array, relay: string, notebook: string): Promise<void>;
  append(offset: number, bytes: Uint8Array): Promise<void>;
  saveContacts(text: string): Promise<void>;
}
"#;

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "MeshHost")]
    pub type MeshHost;

    #[wasm_bindgen(method, catch)]
    async fn list(this: &MeshHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = leftOut)]
    async fn left_out(this: &MeshHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn settings(this: &MeshHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn read(this: &MeshHost, path: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn write(
        this: &MeshHost,
        path: &str,
        bytes: Uint8Array,
        expected: Option<String>,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn rename(
        this: &MeshHost,
        from: &str,
        to: &str,
        expected: &str,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn remove(this: &MeshHost, path: &str, expected: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn append(this: &MeshHost, offset: f64, bytes: Uint8Array) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn rewrite(this: &MeshHost, bytes: Uint8Array) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveApplied)]
    async fn save_applied(
        this: &MeshHost,
        applied: Uint8Array,
        unsettled: &str,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveContacts)]
    async fn save_contacts(this: &MeshHost, text: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveMailbox)]
    pub async fn save_mailbox(this: &MeshHost, text: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveGuests)]
    async fn save_guests(this: &MeshHost, bytes: Uint8Array) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = askServer)]
    pub async fn ask_server(
        this: &MeshHost,
        method: &str,
        url: &str,
        token: Option<String>,
        content_type: Option<String>,
        body: Option<Uint8Array>,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = countTry)]
    pub async fn count_try(this: &MeshHost, code: &str, change: i32) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = localVersions)]
    async fn local_versions(this: &MeshHost, path: &str) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = localVersion)]
    async fn local_version(this: &MeshHost, path: &str, revision: &str)
    -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method)]
    pub fn changed(this: &MeshHost, written: Vec<String>);

    #[wasm_bindgen(typescript_type = "JoinStore")]
    pub type JoinStore;

    #[wasm_bindgen(method, catch, js_name = countTry)]
    pub async fn count_try(this: &JoinStore, code: &str, change: i32) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    pub async fn keep(
        this: &JoinStore,
        secret: Uint8Array,
        log: Uint8Array,
        relay: &str,
        notebook: &str,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = append)]
    pub async fn append_log(
        this: &JoinStore,
        offset: f64,
        bytes: Uint8Array,
    ) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch, js_name = saveContacts)]
    pub async fn save_first_contact(this: &JoinStore, text: &str) -> Result<JsValue, JsValue>;
}

/// The message of what a host method rejected with.
pub fn message(error: &JsValue) -> String {
    let text = js_sys::Reflect::get(error, &"message".into()).ok();
    text.and_then(|text| text.as_string())
        .or_else(|| error.as_string())
        .unwrap_or_else(|| "the browser's storage failed".into())
}

fn done(result: Result<JsValue, JsValue>) -> Result<(), String> {
    result.map(|_| ()).map_err(|error| message(&error))
}

impl MeshHost {
    pub async fn log_at(&self, offset: usize, bytes: &[u8]) -> Result<(), String> {
        done(self.append(offset as f64, bytes.into()).await)
    }
    pub async fn log_anew(&self, bytes: &[u8]) -> Result<(), String> {
        done(self.rewrite(bytes.into()).await)
    }
    pub async fn keep_applied(&self, applied: &[u8], unsettled: &str) -> Result<(), String> {
        done(self.save_applied(applied.into(), unsettled).await)
    }
    /// The answer to another device's question, from this browser's own
    /// versions; nothing about a file that does not sync.
    pub async fn find(&self, question: &Question) -> Option<Vec<u8>> {
        let path = question.path();
        let disk = WebDisk {
            host: self,
            written: RefCell::default(),
        };
        let apart = disk.kept_apart(&[path]).await.ok()?;
        if stays_here(path) || !apart.is_empty() {
            return None;
        }
        match question {
            Question::Versions { .. } => {
                let list = self.local_versions(path).await.ok()?;
                list.as_string().map(String::into_bytes)
            }
            Question::Version { revision, .. } => {
                let bytes = self.local_version(path, revision).await.ok()?;
                (!bytes.is_null() && !bytes.is_undefined())
                    .then(|| Uint8Array::unchecked_from_js(bytes).to_vec())
            }
        }
    }
    pub async fn keep_guests(&self, bytes: &[u8]) -> Result<(), String> {
        done(self.save_guests(bytes.into()).await)
    }
    pub async fn keep_contacts(&self, text: &str) -> Result<(), String> {
        done(self.save_contacts(text).await)
    }
}

/// The vault as the mesh sees it. One that holds no file is a vault whose
/// user deleted every note; storage that was lost makes `list` fail instead.
pub struct WebDisk<'a> {
    pub host: &'a MeshHost,
    /// When each file of the last list was written, where that is known.
    pub written: RefCell<HashMap<String, u64>>,
}

impl WebDisk<'_> {
    async fn rules(&self) -> Result<SyncRules, String> {
        let bytes = self
            .host
            .settings()
            .await
            .map_err(|error| message(&error))?;
        let bytes = (!bytes.is_null() && !bytes.is_undefined())
            .then(|| Uint8Array::unchecked_from_js(bytes).to_vec());
        Ok(SyncRules::new(SyncSettings::parse(bytes.as_deref())))
    }
}

pub fn revision(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

impl AsyncDisk for WebDisk<'_> {
    type Error = String;

    async fn list(&self) -> Result<Vec<(String, String)>, String> {
        let listed = self.host.list().await.map_err(|error| message(&error))?;
        let mut files = Vec::new();
        let mut written = HashMap::new();
        for file in Array::from(&listed).iter() {
            let file = Array::from(&file);
            match (file.get(0).as_string(), file.get(1).as_string()) {
                (Some(path), Some(revision)) => {
                    if let Some(at) = file.get(2).as_f64() {
                        written.insert(path.clone(), at as u64);
                    }
                    files.push((path, revision));
                }
                _ => return Err("the file list does not read".into()),
            }
        }
        *self.written.borrow_mut() = written;
        let rules = self.rules().await?;
        files.retain(|(path, _)| syncable(path, &rules));
        Ok(files)
    }

    async fn read(&self, path: &str) -> Result<Vec<u8>, String> {
        let bytes = self
            .host
            .read(path)
            .await
            .map_err(|error| message(&error))?;
        Ok(Uint8Array::unchecked_from_js(bytes).to_vec())
    }

    async fn write(&self, path: &str, bytes: &[u8], expected: Option<&str>) -> Result<(), String> {
        let expected = expected.map(str::to_owned);
        let written = self.host.write(path, bytes.into(), expected).await;
        written.map(|_| ()).map_err(|error| message(&error))
    }

    async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), String> {
        let renamed = self.host.rename(from, to, expected).await;
        renamed.map(|_| ()).map_err(|error| message(&error))
    }

    async fn delete(&self, path: &str, expected: &str) -> Result<(), String> {
        let removed = self.host.remove(path, expected).await;
        removed.map(|_| ()).map_err(|error| message(&error))
    }

    fn revision(&self, bytes: &[u8]) -> String {
        revision(bytes)
    }

    async fn kept_apart<'a>(&self, paths: &[&'a str]) -> Result<Vec<&'a str>, String> {
        let rules = self.rules().await?;
        let left_out = self
            .host
            .left_out()
            .await
            .map_err(|error| message(&error))?;
        let left_out: Vec<String> = Array::from(&left_out)
            .iter()
            .filter_map(|path| path.as_string())
            .collect();
        let apart =
            |path: &&&str| !syncable(path, &rules) || left_out.iter().any(|other| other == **path);
        Ok(paths.iter().filter(apart).copied().collect())
    }
}
