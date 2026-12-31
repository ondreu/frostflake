//! Looks at every file of a vault on several threads: in a large one, asking
//! the system about each file takes longer than anything else at a start.

use std::ffi::OsString;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};

use cap_fs_ext::DirExt;
use cap_std::fs::Dir;

use crate::VaultError;
use crate::search::is_gone;

/// Files one thread takes at a time; a vault with fewer needs no other thread.
const PIECE: usize = 512;

/// A folder that is open, with its path (`Notes/`, or nothing for the vault).
type Folder = Arc<(Dir, String)>;

enum Job {
    /// Opened when its turn comes, so that few folders are open at once.
    Folder(Option<Folder>, String),
    Files(Folder, Vec<String>),
}

struct Queue {
    jobs: Vec<Job>,
    /// Threads that may still add jobs.
    working: usize,
    failed: Option<VaultError>,
}

/// Counts a thread out when its job ends, also by a panic.
struct Done<'a>(&'a Mutex<Queue>, &'a Condvar);

impl Drop for Done<'_> {
    fn drop(&mut self) {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .working -= 1;
        self.1.notify_all();
    }
}

/// What `look` says about each regular file outside hidden folders, in no
/// order. It is given the file's folder, name and path. `enter` is asked about
/// each folder. The first error of `look` ends the walk.
pub(crate) fn walk<T: Send>(
    root: &Dir,
    enter: impl Fn(&str) -> bool + Sync,
    look: impl Fn(&Dir, &str, &str) -> Result<Option<T>, VaultError> + Sync,
) -> Result<Vec<T>, VaultError> {
    let queue = Mutex::new(Queue {
        jobs: vec![Job::Folder(None, String::new())],
        working: 0,
        failed: None,
    });
    let changed = Condvar::new();
    let lock = || -> MutexGuard<'_, Queue> {
        queue
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    };
    let look_at = |folder: &Folder, names: &[String], found: &mut Vec<T>| {
        for name in names {
            let path = format!("{}{name}", folder.1);
            found.extend(look(&folder.0, name, &path)?);
        }
        Ok::<_, VaultError>(())
    };
    let open = |above: Option<Folder>, name: String, found: &mut Vec<T>| {
        let folder: Folder = Arc::new(match above {
            None => (root.try_clone()?, String::new()),
            Some(above) => (
                match above.0.open_dir_nofollow(&name) {
                    Err(error) if is_gone(&error) => return Ok(()),
                    folder => folder?,
                },
                format!("{}{name}/", above.1),
            ),
        });
        let mut files = Vec::new();
        let below = !folder.1.is_empty();
        let entries = match folder.0.entries() {
            Err(error) if below && is_gone(&error) => return Ok(()),
            entries => entries?,
        };
        for entry in entries {
            let entry = match entry {
                Err(error) if below && is_gone(&error) => break,
                entry => entry?,
            };
            let name: OsString = entry.file_name();
            let Some(name) = name.to_str().filter(|name| !name.starts_with('.')) else {
                continue;
            };
            let kind = match entry.file_type() {
                Err(error) if is_gone(&error) => continue,
                kind => kind?,
            };
            if kind.is_dir() {
                if !enter(&format!("{}{name}", folder.1)) {
                    continue;
                }
                let job = Job::Folder(Some(Arc::clone(&folder)), name.to_owned());
                lock().jobs.push(job);
                changed.notify_one();
            } else if kind.is_file() {
                files.push(name.to_owned());
                if files.len() == 2 * PIECE {
                    let job = Job::Files(Arc::clone(&folder), files.split_off(PIECE));
                    lock().jobs.push(job);
                    changed.notify_one();
                }
            }
        }
        look_at(&folder, &files, found)
    };
    // One thread's work, until there is none or `enough` is found.
    let work = |enough: usize| {
        let mut found = Vec::new();
        let mut waiting = lock();
        while found.len() < enough && waiting.failed.is_none() {
            let Some(job) = waiting.jobs.pop() else {
                if waiting.working == 0 {
                    break;
                }
                waiting = changed
                    .wait(waiting)
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                continue;
            };
            waiting.working += 1;
            drop(waiting);
            let done = Done(&queue, &changed);
            let result = match job {
                Job::Folder(above, name) => open(above, name, &mut found),
                Job::Files(folder, names) => look_at(&folder, &names, &mut found),
            };
            if let Err(error) = result {
                lock().failed.get_or_insert(error);
            }
            drop(done);
            waiting = lock();
        }
        found
    };
    let mut found = work(2 * PIECE);
    let more = !lock().jobs.is_empty();
    if more {
        let others = std::thread::available_parallelism()
            .map_or(1, |cores| cores.get())
            .clamp(2, 8)
            - 1;
        std::thread::scope(|scope| {
            let threads: Vec<_> = (0..others)
                .map(|_| scope.spawn(|| work(usize::MAX)))
                .collect();
            found.append(&mut work(usize::MAX));
            for thread in threads {
                match thread.join() {
                    Ok(mut part) => found.append(&mut part),
                    Err(panic) => std::panic::resume_unwind(panic),
                }
            }
        });
    }
    let failed = lock().failed.take();
    failed.map_or(Ok(found), Err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use cap_std::ambient_authority;

    #[test]
    fn every_file_is_looked_at_once() {
        let vault = tempfile::tempdir().unwrap();
        let mut made = Vec::new();
        for folder in ["", "A/", "A/B/", "C/", ".hidden/"] {
            std::fs::create_dir_all(vault.path().join(folder)).unwrap();
            let count = if folder == "C/" { 3000 } else { 40 };
            for index in 0..count {
                let path = format!("{folder}{index}.md");
                std::fs::write(vault.path().join(&path), "").unwrap();
                if !folder.starts_with('.') {
                    made.push(path);
                }
            }
        }
        std::fs::write(vault.path().join("A/.secret.md"), "").unwrap();
        let root = Dir::open_ambient_dir(vault.path(), ambient_authority()).unwrap();
        let mut found = walk(
            &root,
            |_| true,
            |folder, name, path| {
                assert!(folder.symlink_metadata(name)?.is_file());
                Ok(Some(path.to_owned()))
            },
        )
        .unwrap();
        found.sort();
        made.sort();
        assert_eq!(found, made);
        let failed = walk(
            &root,
            |folder| folder != "A",
            |_, _, path| match path {
                "C/2999.md" => Err(VaultError::NotRegularFile),
                _ => Ok(Some(())),
            },
        );
        assert!(matches!(failed, Err(VaultError::NotRegularFile)));
    }
}
