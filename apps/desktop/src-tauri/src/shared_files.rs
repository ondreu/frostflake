//! Notebooks in the storage a phone shares between its apps
//! (`SharedFiles.kt`). Without the user's word Android does not refuse such a
//! folder: it shows it with most of its files missing. A notebook opened then
//! would look like one whose user deleted them, and sync would carry that on.
//! So nothing opens until Android said yes.

use std::path::Path;
#[cfg(target_os = "android")]
use std::sync::atomic::{AtomicBool, Ordering};

const REFUSED: &str = "This notebook is in a folder of the phone, and Android does not let the app in. \
     Choose Open a folder and allow it again.";

/// No until Kotlin says otherwise; it does before every call into the core.
#[cfg(target_os = "android")]
static ALLOWED: AtomicBool = AtomicBool::new(false);

/// Whether the vault at `path` may be opened now.
pub fn check(path: &Path) -> Result<(), &'static str> {
    #[cfg(target_os = "android")]
    let allowed = ALLOWED.load(Ordering::Relaxed);
    #[cfg(not(target_os = "android"))]
    let allowed = true;
    if allowed || !pkm_vault_fs::is_shared_storage(path) {
        Ok(())
    } else {
        Err(REFUSED)
    }
}

#[cfg(target_os = "android")]
#[unsafe(no_mangle)]
extern "system" fn Java_dev_frostflake_Frostflake_FrostflakeCore_files(
    _env: jni::JNIEnv<'_>,
    _class: jni::objects::JClass<'_>,
    allowed: jni::sys::jboolean,
) {
    ALLOWED.store(allowed != 0, Ordering::Relaxed);
}
