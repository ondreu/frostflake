//! A persistent, private panic log for the desktop app.
//!
//! Launchers such as Gear Lever discard stderr, so a panic in a worker
//! thread used to be invisible. The installed hook keeps the default hook's
//! stderr output and also appends one line per panic here; the `JoinError`
//! path records the step that failed in the same file. Only developer panic
//! text, thread names, locations and timestamps are written — never note
//! contents, tokens or vault paths beyond the log location.

use std::env;
use std::fmt::Display;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::panic;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

/// Rotate before a single write would take the log past roughly 1 MB.
pub const MAX_BYTES: u64 = 1_000_000;
const MAX_ENTRY_CHARS: usize = 2_000;
const LOG_NAME: &str = "panic.log";
const ROTATED_NAME: &str = "panic.log.1";
static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Tests point the log at a private temp folder through this variable; the
/// app itself never sets it. It is read once, when the hook is installed.
fn test_dir() -> Option<PathBuf> {
    env::var_os("PKM_TEST_PANIC_LOG_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
}

/// Remembers where the log lives. The first call wins, so both entry points
/// may call it without replacing a hook that is already installed.
pub fn set_dir(app_data: &Path) {
    let dir = test_dir().unwrap_or_else(|| app_data.join("logs"));
    let _ = LOG_DIR.set(dir);
}

/// Installs the hook alongside the default one, so stderr still receives
/// the usual panic report when a terminal is attached.
pub fn install(app_data: &Path) {
    set_dir(app_data);
    let previous = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        previous(info);
        let Some(dir) = LOG_DIR.get() else { return };
        // The hook runs on the panicking thread itself.
        let thread = std::thread::current()
            .name()
            .unwrap_or("<unnamed>")
            .to_string();
        let location = info
            .location()
            .map(|at| format!("{}:{}:{}", at.file(), at.line(), at.column()))
            .unwrap_or_else(|| "unknown".into());
        let payload = payload(info);
        let line = format!(
            "{}\tpanic\t{}\t{}\t{}\n",
            utc_stamp(),
            thread,
            location,
            sanitize(&payload)
        );
        append_entry(dir, &line);
    }));
}

fn payload(info: &panic::PanicHookInfo<'_>) -> String {
    if let Some(text) = info.payload().downcast_ref::<&str>() {
        (*text).to_string()
    } else if let Some(text) = info.payload().downcast_ref::<String>() {
        text.clone()
    } else {
        "non-string panic payload".to_string()
    }
}

/// Adds the `JoinError` and the failing step to the same log. The step is
/// what the UI shows; the JoinError explains why the worker never returned.
pub fn record_worker_failure(step: &str, error: &impl Display) {
    if let Some(dir) = LOG_DIR.get() {
        let thread = std::thread::current()
            .name()
            .unwrap_or("<unnamed>")
            .to_string();
        let line = format!(
            "{}\tworker_failed\t{}\t{}\t{}\n",
            utc_stamp(),
            thread,
            step,
            sanitize(&error.to_string())
        );
        append_entry(dir, &line);
    }
    eprintln!("pkm-desktop: worker step {step} failed: {error}");
}

/// Appends one line, rotating once to `panic.log.1` when the size cap is
/// reached. Errors are deliberately ignored: a panic hook must never panic.
pub fn append_entry(dir: &Path, line: &str) {
    let _ = fs::create_dir_all(dir);
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o700));
    }
    let path = dir.join(LOG_NAME);
    let length = fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0);
    if length > 0 && length + line.len() as u64 > MAX_BYTES {
        let rotated = dir.join(ROTATED_NAME);
        // Windows cannot rename over an existing file.
        let _ = fs::remove_file(&rotated);
        let _ = fs::rename(&path, rotated);
    }
    let mut options = OpenOptions::new();
    options.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    if let Ok(mut file) = options.open(&path) {
        let _ = file.write_all(line.as_bytes());
        let _ = file.flush();
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
}

/// One physical line, bounded so a large runtime payload cannot fill the
/// disk or forge extra log records with embedded newlines.
pub fn sanitize(text: &str) -> String {
    text.chars()
        .take(MAX_ENTRY_CHARS)
        .map(|c| {
            if c == '\n' || c == '\r' || c == '\t' {
                ' '
            } else {
                c
            }
        })
        .collect()
}

/// UTC timestamp with second precision, without pulling a date crate into
/// the desktop workspace (which would need two lockfile updates).
pub fn utc_stamp() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|time| time.as_secs())
        .unwrap_or(0);
    let days = (seconds / 86_400) as i64;
    let within = seconds % 86_400;
    let (year, month, day) = civil_from_days(days);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        within / 3_600,
        (within % 3_600) / 60,
        within % 60
    )
}

/// Howard Hinnant's civil-from-days conversion: days from 1970-01-01 to
/// (year, month, day) in the proleptic Gregorian calendar.
fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let year = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = mp + if mp < 10 { 3 } else { -9 };
    (year + if month <= 2 { 1 } else { 0 }, month, day)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timestamps_are_utc_and_wrap_into_real_dates() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(20_799), (2026, 12, 12));
        let stamp = utc_stamp();
        assert_eq!(stamp.len(), 20);
        assert!(stamp.ends_with('Z'));
        assert!(
            stamp[..19]
                .chars()
                .all(|c| c.is_ascii_digit() || c == '-' || c == 'T' || c == ':')
        );
    }

    #[test]
    fn sanitize_keeps_one_bounded_physical_line() {
        let text = format!("first\nsecond\t{}", "x".repeat(3_000));
        let clean = sanitize(&text);
        assert!(!clean.contains('\n') && !clean.contains('\t'));
        assert!(clean.chars().count() <= MAX_ENTRY_CHARS);
        assert!(clean.starts_with("first second "));
    }
}
