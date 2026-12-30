//! The app's own folder under the identifier it had until December 30, 2026
//! (`cz.frostflake.desktop`; an identifier must not end in `.desktop` and has
//! to be of a domain we have). The older versions of all notes are in there,
//! so it goes along: moved as a whole, not copied, because it may hold
//! gigabytes and must never be there half.

use std::path::{Path, PathBuf};

const FORMER: &str = "cz.frostflake.desktop";

/// Gives the folders of the former identifier their name of today. `folders`
/// are where the system keeps the data of apps. A place that has a folder of
/// today keeps both as they are: nothing is ever put over anything.
///
/// Returns the identifier to run with: the former one while a folder cannot be
/// moved (Windows, when the old app still ends), so that the app never starts
/// without its data. The next start tries again.
pub fn take_over(folders: &[PathBuf], identifier: &str) -> String {
    let mut moved: Vec<&PathBuf> = Vec::new();
    for folder in folders {
        match take_over_in(folder, identifier) {
            Ok(true) => moved.push(folder),
            Ok(false) => {}
            Err(error) => {
                log_line!("former folder: not moved yet ({})", error.kind());
                for folder in moved {
                    let former = folder.join(FORMER);
                    let _ = std::fs::rename(folder.join(identifier), former);
                }
                return FORMER.into();
            }
        }
    }
    for folder in moved {
        // An older version of the app finds its data still.
        #[cfg(unix)]
        let _ = std::os::unix::fs::symlink(identifier, folder.join(FORMER));
        #[cfg(not(unix))]
        let _ = folder;
    }
    identifier.into()
}

fn take_over_in(folder: &Path, identifier: &str) -> std::io::Result<bool> {
    let (former, now) = (folder.join(FORMER), folder.join(identifier));
    // A link is what this left behind once, or somebody's own arrangement.
    if !former.symlink_metadata().is_ok_and(|found| found.is_dir())
        || now.symlink_metadata().is_ok()
    {
        return Ok(false);
    }
    // An updated app starts while the last programs of the old one end.
    let mut tries = 0;
    loop {
        match std::fs::rename(&former, &now) {
            Ok(()) => return Ok(true),
            Err(_) if tries < 20 => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const NOW: &str = "dev.frostflake.Frostflake";

    #[test]
    fn the_former_folder_goes_along_once() {
        let home = tempfile::tempdir().unwrap();
        let former = home.path().join(FORMER);
        fs::create_dir_all(former.join("snapshots/a")).unwrap();
        fs::write(former.join("snapshots/a/one"), "older words").unwrap();
        // The second start, and one more folder without anything.
        for _ in 0..2 {
            let places = [home.path().into(), home.path().join("none")];
            assert_eq!(take_over(&places, NOW), NOW);
            let now = home.path().join(NOW).join("snapshots/a/one");
            assert_eq!(fs::read_to_string(now).unwrap(), "older words");
        }
        #[cfg(unix)]
        assert_eq!(
            fs::read_to_string(former.join("snapshots/a/one")).unwrap(),
            "older words",
            "for an older version of the app"
        );
    }

    #[test]
    fn a_folder_of_today_is_never_replaced() {
        let home = tempfile::tempdir().unwrap();
        for (name, text) in [(FORMER, "former"), (NOW, "now")] {
            fs::create_dir(home.path().join(name)).unwrap();
            fs::write(home.path().join(name).join("kept"), text).unwrap();
        }
        assert_eq!(take_over(&[home.path().into()], NOW), NOW);
        for (name, text) in [(FORMER, "former"), (NOW, "now")] {
            assert_eq!(
                fs::read_to_string(home.path().join(name).join("kept")).unwrap(),
                text
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_cannot_be_moved_keeps_the_app_at_its_data() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let places = ["first", "second"].map(|name| home.path().join(name));
        for place in &places {
            fs::create_dir_all(place.join(FORMER)).unwrap();
            fs::write(place.join(FORMER).join("kept"), "words").unwrap();
        }
        fs::set_permissions(&places[1], fs::Permissions::from_mode(0o500)).unwrap();
        let ran_with = take_over(&places, NOW);
        fs::set_permissions(&places[1], fs::Permissions::from_mode(0o700)).unwrap();
        if fs::metadata("/proc/self")
            .is_ok_and(|own| std::os::unix::fs::MetadataExt::uid(&own) == 0)
        {
            return; // root may move everything
        }
        assert_eq!(ran_with, FORMER);
        for place in &places {
            assert_eq!(
                fs::read_to_string(place.join(FORMER).join("kept")).unwrap(),
                "words"
            );
            assert!(!place.join(NOW).exists());
        }
        assert_eq!(take_over(&places, NOW), NOW, "the next start");
    }
}
