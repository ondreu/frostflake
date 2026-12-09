//! Where server credentials live: the OS keyring on desktop, the Android
//! Keystore under an app-private encrypted file on Android. Values never
//! leave this module through an error or a log message.

#[cfg(not(target_os = "android"))]
use std::path::{Path, PathBuf};

/// The service name used by every saved desktop server credential.
#[cfg(not(target_os = "android"))]
pub const KEYRING_SERVICE: &str = "frostflake";
/// A safe message for the UI when the platform backend cannot be used.
pub const UNAVAILABLE: &str = "The secret store is unavailable.";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecretError {
    Unavailable,
}

impl std::fmt::Display for SecretError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(UNAVAILABLE)
    }
}

impl std::error::Error for SecretError {}

/// The small seam `sync_setup` uses. A test backend can be swapped in
/// without a keyring, a JVM, or an Android device.
pub trait SecretStore: Send + Sync {
    fn get(&self, vault: &str, name: &str) -> Result<Option<String>, SecretError>;
    fn set(&self, vault: &str, name: &str, value: &str) -> Result<(), SecretError>;
    #[allow(dead_code)] // Used by the in-memory test and by future credential removal.
    fn delete(&self, vault: &str, name: &str) -> Result<(), SecretError>;
}

pub fn secret_get(vault: &str, name: &str) -> Result<Option<String>, SecretError> {
    backend().get(vault, name)
}

pub fn secret_set(vault: &str, name: &str, value: &str) -> Result<(), SecretError> {
    backend().set(vault, name, value)
}

#[cfg(not(target_os = "android"))]
fn keyring_account(vault: &str, name: &str) -> String {
    format!("{vault}:{name}")
}

#[cfg(not(target_os = "android"))]
fn safe_account(vault: &str, name: &str) -> String {
    keyring_account(vault, name)
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || character == '-' || character == ':' {
                character
            } else {
                '_'
            }
        })
        .collect()
}

#[cfg(not(target_os = "android"))]
fn backend() -> &'static dyn SecretStore {
    static STORE: KeyringStore = KeyringStore;
    &STORE
}

#[cfg(target_os = "android")]
fn backend() -> &'static dyn SecretStore {
    static STORE: AndroidSecretStore = AndroidSecretStore;
    &STORE
}

#[cfg(not(target_os = "android"))]
struct KeyringStore;

#[cfg(not(target_os = "android"))]
fn keyring_test_dir() -> Option<PathBuf> {
    std::env::var_os("PKM_TEST_KEYRING_DIR").map(PathBuf::from)
}

#[cfg(not(target_os = "android"))]
fn secret_path(vault: &str, name: &str) -> Option<PathBuf> {
    Some(keyring_test_dir()?.join(safe_account(vault, name)))
}

#[cfg(not(target_os = "android"))]
fn write_private(path: &Path, value: &str) -> std::io::Result<()> {
    let parent = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))?;
    }
    let temp = parent.join(format!(
        ".{}.{}.tmp",
        path.file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("secret"),
        std::process::id()
    ));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temp)?;
    use std::io::Write as _;
    file.write_all(value.as_bytes())?;
    file.sync_all()?;
    drop(file);
    std::fs::rename(&temp, path)?;
    Ok(())
}

#[cfg(not(target_os = "android"))]
impl SecretStore for KeyringStore {
    fn get(&self, vault: &str, name: &str) -> Result<Option<String>, SecretError> {
        if let Some(path) = secret_path(vault, name) {
            return match std::fs::read_to_string(&path) {
                Ok(value) => Ok(Some(value)),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(_) => Err(SecretError::Unavailable),
            };
        }
        let entry = keyring::Entry::new(KEYRING_SERVICE, &keyring_account(vault, name))
            .map_err(|_| SecretError::Unavailable)?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(SecretError::Unavailable),
        }
    }

    fn set(&self, vault: &str, name: &str, value: &str) -> Result<(), SecretError> {
        if let Some(path) = secret_path(vault, name) {
            return write_private(&path, value).map_err(|_| SecretError::Unavailable);
        }
        let entry = keyring::Entry::new(KEYRING_SERVICE, &keyring_account(vault, name))
            .map_err(|_| SecretError::Unavailable)?;
        entry
            .set_password(value)
            .map_err(|_| SecretError::Unavailable)
    }

    fn delete(&self, vault: &str, name: &str) -> Result<(), SecretError> {
        if let Some(path) = secret_path(vault, name) {
            return match std::fs::remove_file(&path) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(_) => Err(SecretError::Unavailable),
            };
        }
        let entry = keyring::Entry::new(KEYRING_SERVICE, &keyring_account(vault, name))
            .map_err(|_| SecretError::Unavailable)?;
        entry
            .delete_credential()
            .map_err(|_| SecretError::Unavailable)
    }
}

#[cfg(target_os = "android")]
mod android {
    use super::{SecretError, SecretStore};
    use jni::{
        JNIEnv, JavaVM,
        objects::{JObject, JString, JValue, JValueOwned},
    };

    /// Keep this in sync with the package the Android helper script derives
    /// from `MainActivity.kt` and the app identifier `tauri.conf.json`.
    const CLASS: &str = "cz/frostflake/desktop/FrostflakeSecretStore";

    pub(super) struct AndroidSecretStore;

    fn with_env<T>(
        work: impl FnOnce(&mut JNIEnv<'_>, &JObject<'_>) -> Result<T, SecretError>,
    ) -> Result<T, SecretError> {
        let raw = ndk_context::android_context();
        let vm =
            unsafe { JavaVM::from_raw(raw.vm().cast()) }.map_err(|_| SecretError::Unavailable)?;
        let mut env = vm
            .attach_current_thread()
            .map_err(|_| SecretError::Unavailable)?;
        let context = unsafe { JObject::from_raw(raw.context().cast()) };
        let result = work(&mut env, &context);
        if env.exception_check().unwrap_or(true) {
            let _ = env.exception_clear();
            Err(SecretError::Unavailable)
        } else {
            result
        }
    }

    fn check(env: &mut JNIEnv<'_>) -> Result<(), SecretError> {
        if env.exception_check().unwrap_or(true) {
            let _ = env.exception_clear();
            Err(SecretError::Unavailable)
        } else {
            Ok(())
        }
    }

    fn class<'local>(
        env: &mut JNIEnv<'local>,
    ) -> Result<jni::objects::JClass<'local>, SecretError> {
        let class = env
            .find_class(CLASS)
            .map_err(|_| SecretError::Unavailable)?;
        check(env)?;
        Ok(class)
    }

    impl SecretStore for AndroidSecretStore {
        fn get(&self, vault: &str, name: &str) -> Result<Option<String>, SecretError> {
            with_env(|env, context| {
                let key = env
                    .new_string(format!("{vault}:{name}"))
                    .map_err(|_| SecretError::Unavailable)?;
                let class = class(env)?;
                let value = env
                    .call_static_method(
                        class,
                        "get",
                        "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
                        &[JValue::Object(context), JValue::Object(&key)],
                    )
                    .map_err(|_| SecretError::Unavailable)?;
                check(env)?;
                match value {
                    JValueOwned::Object(object) if !object.is_null() => {
                        let string = JString::from(object);
                        let value = env
                            .get_string(&string)
                            .map_err(|_| SecretError::Unavailable)?;
                        Ok(Some(value.into()))
                    }
                    _ => Ok(None),
                }
            })
        }

        fn set(&self, vault: &str, name: &str, value: &str) -> Result<(), SecretError> {
            with_env(|env, context| {
                let key = env
                    .new_string(format!("{vault}:{name}"))
                    .map_err(|_| SecretError::Unavailable)?;
                let value = env
                    .new_string(value)
                    .map_err(|_| SecretError::Unavailable)?;
                let class = class(env)?;
                env.call_static_method(
                    class,
                    "set",
                    "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)V",
                    &[
                        JValue::Object(context),
                        JValue::Object(&key),
                        JValue::Object(&value),
                    ],
                )
                .map_err(|_| SecretError::Unavailable)?;
                check(env)
            })
        }

        fn delete(&self, vault: &str, name: &str) -> Result<(), SecretError> {
            with_env(|env, context| {
                let key = env
                    .new_string(format!("{vault}:{name}"))
                    .map_err(|_| SecretError::Unavailable)?;
                let class = class(env)?;
                env.call_static_method(
                    class,
                    "delete",
                    "(Landroid/content/Context;Ljava/lang/String;)V",
                    &[JValue::Object(context), JValue::Object(&key)],
                )
                .map_err(|_| SecretError::Unavailable)?;
                check(env)
            })
        }
    }
}

#[cfg(target_os = "android")]
use android::AndroidSecretStore;

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use super::{SecretError, SecretStore};

    #[derive(Default)]
    struct MemoryStore {
        values: Mutex<HashMap<String, String>>,
    }

    impl SecretStore for MemoryStore {
        fn get(&self, vault: &str, name: &str) -> Result<Option<String>, SecretError> {
            Ok(self
                .values
                .lock()
                .unwrap()
                .get(&format!("{vault}:{name}"))
                .cloned())
        }

        fn set(&self, vault: &str, name: &str, value: &str) -> Result<(), SecretError> {
            self.values
                .lock()
                .unwrap()
                .insert(format!("{vault}:{name}"), value.to_owned());
            Ok(())
        }

        fn delete(&self, vault: &str, name: &str) -> Result<(), SecretError> {
            self.values
                .lock()
                .unwrap()
                .remove(&format!("{vault}:{name}"));
            Ok(())
        }
    }

    #[test]
    fn a_secret_can_be_set_read_overwritten_and_deleted() {
        let store = MemoryStore::default();
        assert_eq!(store.get("vault", "token").unwrap(), None);
        store.set("vault", "token", "first").unwrap();
        assert_eq!(
            store.get("vault", "token").unwrap().as_deref(),
            Some("first")
        );
        store.set("vault", "token", "second").unwrap();
        assert_eq!(
            store.get("vault", "token").unwrap().as_deref(),
            Some("second")
        );
        store.delete("vault", "token").unwrap();
        assert_eq!(store.get("vault", "token").unwrap(), None);
    }

    #[test]
    fn accounts_are_scoped_by_vault() {
        let store = MemoryStore::default();
        store.set("one", "key", "secret-one").unwrap();
        store.set("two", "key", "secret-two").unwrap();
        assert_eq!(
            store.get("one", "key").unwrap().as_deref(),
            Some("secret-one")
        );
        assert_eq!(
            store.get("two", "key").unwrap().as_deref(),
            Some("secret-two")
        );
    }
}
