//! Starting the system's own programs, such as the browser.
//!
//! An AppImage runs with its own libraries first in the search paths. A
//! program of the system that inherits them loads the wrong ones and stops at
//! once (`gio`, which opens links on GNOME, does), and nothing opens. So the
//! system's programs start without what points into the AppImage.

#[cfg(any(target_os = "linux", test))]
use std::path::Path;

use tauri_plugin_opener::OpenerExt;

/// Opens a file or a web address with the system's default program.
pub fn open(app: &tauri::AppHandle, target: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    if std::env::var_os("APPDIR").is_some_and(|folder| !folder.is_empty()) {
        return from_appimage(target).map_err(|error| error.to_string());
    }
    if target.starts_with("http://") || target.starts_with("https://") {
        app.opener().open_url(target, None::<&str>)
    } else {
        app.opener().open_path(target, None::<&str>)
    }
    .map_err(|error| error.to_string())
}

/// A program with the environment the system had before the AppImage started.
#[cfg(target_os = "linux")]
pub fn system_command(program: &Path) -> std::process::Command {
    let mut command = std::process::Command::new(program);
    let Some(folder) = std::env::var_os("APPDIR").filter(|folder| !folder.is_empty()) else {
        return command;
    };
    for (name, value) in std::env::vars_os() {
        match without(
            Path::new(&folder),
            &name.to_string_lossy(),
            &value.to_string_lossy(),
        ) {
            Kept::Same => {}
            Kept::Changed(value) => {
                command.env(name, value);
            }
            Kept::Nothing => {
                command.env_remove(name);
            }
        }
    }
    command
}

/// Paths come absolute and addresses with their scheme, so `xdg-open` can read
/// neither as an option.
#[cfg(target_os = "linux")]
fn from_appimage(target: &str) -> std::io::Result<()> {
    use std::process::Stdio;

    let mut child = system_command(Path::new("xdg-open"))
        .arg(target)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    // It may live as long as the browser does.
    std::thread::spawn(move || child.wait());
    Ok(())
}

#[cfg(any(target_os = "linux", test))]
#[derive(Debug, PartialEq, Eq)]
enum Kept {
    Same,
    Changed(String),
    Nothing,
}

/// One variable without its parts that lead into `folder`.
#[cfg(any(target_os = "linux", test))]
fn without(folder: &Path, name: &str, value: &str) -> Kept {
    // Set by the AppImage's start script to go with its own GTK and Python.
    if matches!(
        name,
        "APPDIR" | "APPIMAGE" | "ARGV0" | "OWD" | "GTK_THEME" | "PYTHONDONTWRITEBYTECODE"
    ) {
        return Kept::Nothing;
    }
    if !value
        .split(':')
        .any(|part| Path::new(part).starts_with(folder))
    {
        return Kept::Same;
    }
    let left: Vec<&str> = value
        .split(':')
        .filter(|part| !part.is_empty() && !Path::new(part).starts_with(folder))
        .collect();
    if left.is_empty() {
        Kept::Nothing
    } else {
        Kept::Changed(left.join(":"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kept(name: &str, value: &str) -> Kept {
        without(Path::new("/tmp/.mount_Frost"), name, value)
    }

    #[test]
    fn a_system_program_gets_nothing_of_the_appimage() {
        assert_eq!(
            kept(
                "LD_LIBRARY_PATH",
                "/tmp/.mount_Frost/usr/lib/:/tmp/.mount_Frost/lib64/:"
            ),
            Kept::Nothing
        );
        assert_eq!(
            kept("PATH", "/tmp/.mount_Frost/usr/bin/:/usr/local/bin:/usr/bin"),
            Kept::Changed("/usr/local/bin:/usr/bin".into())
        );
        assert_eq!(
            kept("GIO_MODULE_DIR", "/tmp/.mount_Frost//usr/lib/gio/modules"),
            Kept::Nothing
        );
        assert_eq!(kept("GTK_THEME", "Adwaita:dark"), Kept::Nothing);
    }

    #[test]
    fn what_the_user_set_stays() {
        assert_eq!(kept("LD_LIBRARY_PATH", "/opt/mine/lib"), Kept::Same);
        assert_eq!(kept("DISPLAY", ":0"), Kept::Same);
        // A folder whose name only begins the same is another folder.
        assert_eq!(kept("PATH", "/tmp/.mount_Frosty/bin"), Kept::Same);
    }
}
