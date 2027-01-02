//! What the page gives: the vault's files and the device's private storage.

use std::{
    borrow::Cow,
    cell::RefCell,
    collections::{HashMap, HashSet},
};

use js_sys::{Array, Uint8Array};
use pkm_mesh::{
    ask::Question,
    disk::{AsyncDisk, View, stays_here},
};
use pkm_sync::excludes::{
    DeviceSettings, SyncRules, SyncSettings, decided_by, syncable, text_from,
};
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
  /** What is not wanted in this browser, or null. */
  deviceSettings(): Promise<Uint8Array | null>;
  read(path: string): Promise<Uint8Array>;
  /** `expected` is the revision to replace, null for a new file. */
  write(path: string, bytes: Uint8Array, expected: string | null): Promise<void>;
  rename(from: string, to: string, expected: string): Promise<void>;
  remove(path: string, expected: string): Promise<void>;
  /** Takes a file out of this browser that the other devices keep: nothing of
   * it stays in the history here, and it is not listed as deleted. */
  hide(path: string, expected: string): Promise<void>;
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
    #[wasm_bindgen(method, catch, js_name = deviceSettings)]
    async fn device_settings(this: &MeshHost) -> Result<JsValue, JsValue>;
    #[wasm_bindgen(method, catch)]
    async fn hide(this: &MeshHost, path: &str, expected: &str) -> Result<JsValue, JsValue>;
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
                let list = self.local_versions(path).await.ok()?.as_string()?;
                let rules = disk.rules().await.ok()?;
                if !rules.looks_inside() {
                    return Some(list.into_bytes());
                }
                // Not one written while the note was to stay here.
                let told = Array::new();
                for version in Array::from(&js_sys::JSON::parse(&list).ok()?) {
                    let revision = js_sys::Reflect::get(&version, &"revision".into()).ok()?;
                    let revision = revision.as_string().unwrap_or_default();
                    if self.may_tell(&rules, path, &revision).await.is_some() {
                        told.push(&version);
                    }
                }
                let told = js_sys::JSON::stringify(&told).ok()?;
                Some(String::from(told).into_bytes())
            }
            Question::Version { revision, .. } => {
                let rules = disk.rules().await.ok()?;
                self.may_tell(&rules, path, revision).await
            }
        }
    }
    /// The bytes of an earlier version kept here, unless a rule kept the note
    /// on this device when it was written.
    async fn may_tell(&self, rules: &SyncRules, path: &str, revision: &str) -> Option<Vec<u8>> {
        let bytes = self.local_version(path, revision).await.ok()?;
        let bytes = (!bytes.is_null() && !bytes.is_undefined())
            .then(|| Uint8Array::unchecked_from_js(bytes).to_vec())?;
        let kept = rules.looks_inside()
            && decided_by(path).as_deref() == Some(path)
            && rules.excluded_with(path, Some(&text_from(&bytes)));
        (!kept).then_some(bytes)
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

/// What the patterns that look into a note said of the files of the last
/// list, so that a note is read for them only when it changed. One vault runs
/// in a worker.
#[derive(Default)]
struct Insides {
    /// The patterns this is the answer of.
    rules: Option<SyncSettings>,
    /// By path: the revision of the text that decides, and whether the file
    /// is kept here.
    known: HashMap<String, (Option<String>, bool)>,
    /// The files that were there, and those kept here for what is in them.
    here: HashSet<String>,
    left_out: HashSet<String>,
}
thread_local! {
    static INSIDES: RefCell<Insides> = RefCell::default();
}

impl WebDisk<'_> {
    async fn rules(&self) -> Result<SyncRules, String> {
        let bytes = |read: Result<JsValue, JsValue>| -> Result<Option<Vec<u8>>, String> {
            let bytes = read.map_err(|error| message(&error))?;
            Ok((!bytes.is_null() && !bytes.is_undefined())
                .then(|| Uint8Array::unchecked_from_js(bytes).to_vec()))
        };
        let vault = bytes(self.host.settings().await)?;
        let device = bytes(self.host.device_settings().await)?;
        Ok(SyncRules::new(SyncSettings::parse(vault.as_deref()))
            .on_device(DeviceSettings::parse(device.as_deref())))
    }

    /// Whether a file is kept here, by the text that decides for it as it is
    /// now, and the revision of that text. Kept too while it cannot be read.
    async fn asked_now(&self, rules: &SyncRules, path: &str, decides: &str) -> (bool, String) {
        match self.read(decides).await {
            Ok(bytes) => (
                rules.excluded_with(path, Some(&text_from(&bytes))),
                revision(&bytes),
            ),
            Err(_) => (true, String::new()),
        }
    }

    /// Leaves out what is kept here for what is in it.
    async fn look_inside(&self, files: &mut Vec<(String, String)>, rules: &SyncRules) {
        let asked = Some(rules.settings());
        let revisions: HashMap<String, String> = files.iter().cloned().collect();
        let mut known = INSIDES.with_borrow_mut(|insides| {
            if insides.rules.as_ref() != asked {
                insides.known.clear();
            }
            std::mem::take(&mut insides.known)
        });
        let mut next = HashMap::new();
        let mut left_out = HashSet::new();
        for path in revisions.keys() {
            let Some(decides) = decided_by(path) else {
                if rules.excluded(path) {
                    left_out.insert(path.clone());
                }
                continue;
            };
            let listed = revisions.get(&decides).cloned();
            let kept = match (known.remove(path), &listed) {
                (Some((was, kept)), _) if was == listed => kept,
                (_, None) => rules.excluded_with(path, None),
                (_, Some(revision)) => {
                    let (kept, now) = self.asked_now(rules, path, &decides).await;
                    if now != *revision {
                        // Another text than the one that was listed: nothing
                        // is known of that one, and it stays this time.
                        left_out.insert(path.clone());
                        continue;
                    }
                    kept
                }
            };
            if kept {
                left_out.insert(path.clone());
            }
            next.insert(path.clone(), (listed, kept));
        }
        files.retain(|(path, _)| !left_out.contains(path));
        INSIDES.set(Insides {
            rules: asked.cloned(),
            known: next,
            here: revisions.into_keys().collect(),
            left_out,
        });
    }

    /// Whether a file is kept here, where patterns look inside; `None` when it
    /// is not in this browser.
    fn said(path: &str) -> Option<bool> {
        INSIDES.with_borrow(|insides| {
            insides
                .here
                .contains(path)
                .then(|| insides.left_out.contains(path))
        })
    }
}

/// The text that decides for a file of the mesh where a pattern looks inside.
fn text_of<'a>(view: &'a View, path: &str) -> Option<Cow<'a, str>> {
    let bytes = view.get(&decided_by(path)?)?;
    Some(text_from(bytes))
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
        if rules.looks_inside() {
            files
                .retain(|(path, _)| syncable(path, &SyncRules::default()) || !rules.excluded(path));
            self.look_inside(&mut files, &rules).await;
        } else {
            files.retain(|(path, _)| syncable(path, &rules));
        }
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
        let inside = rules.looks_inside();
        let asked = Some(rules.settings());
        if inside && INSIDES.with_borrow(|insides| insides.rules.as_ref() != asked) {
            self.list().await?;
        }
        let mut apart = Vec::new();
        for path in paths {
            let kept = if left_out.iter().any(|other| other == path) {
                true
            } else if !inside {
                !syncable(path, &rules)
            } else {
                match Self::said(path) {
                    // One file asked for is looked at as it is now; what the
                    // last list left out was not deleted in any case.
                    Some(false) if paths.len() < 3 => {
                        let decides = decided_by(path).unwrap_or_default();
                        let there = INSIDES.with_borrow(|insides| insides.here.contains(&decides));
                        if there {
                            self.asked_now(&rules, path, &decides).await.0
                        } else {
                            rules.excluded_with(path, None)
                        }
                    }
                    Some(kept) => kept,
                    None => !syncable(path, &rules),
                }
            };
            if kept {
                apart.push(*path);
            }
        }
        Ok(apart)
    }

    async fn kept_apart_of(&self, view: &View) -> Result<Vec<String>, String> {
        let rules = self.rules().await?;
        let paths: Vec<&str> = view.keys().map(String::as_str).collect();
        let apart = self.kept_apart(&paths).await?;
        if !rules.looks_inside() {
            return Ok(apart.into_iter().map(str::to_owned).collect());
        }
        let refused = self.host.left_out().await;
        let refused: HashSet<String> = Array::from(&refused.map_err(|error| message(&error))?)
            .iter()
            .filter_map(|path| path.as_string())
            .collect();
        let apart: HashSet<&str> = apart.into_iter().collect();
        let kept = |path: &&str| {
            if Self::said(path).is_some() || refused.contains(*path) {
                apart.contains(path)
            } else {
                rules.excluded_with(path, text_of(view, path).as_deref())
            }
        };
        Ok(paths.into_iter().filter(kept).map(str::to_owned).collect())
    }

    async fn hides_any(&self) -> Result<bool, String> {
        Ok(self.rules().await?.hides_any())
    }

    async fn hidden(&self, view: &View) -> Result<Vec<String>, String> {
        let rules = self.rules().await?;
        let hidden = |path: &&String| rules.hidden(path, text_of(view, path).as_deref());
        Ok(view.keys().filter(hidden).cloned().collect())
    }

    async fn hide(&self, path: &str, expected: &str) -> Result<(), String> {
        let gone = self.host.hide(path, expected).await;
        gone.map(|_| ()).map_err(|error| message(&error))
    }
}
