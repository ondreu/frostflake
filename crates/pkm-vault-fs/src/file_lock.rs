//! Whole-file locks between processes, on every platform the app runs on.
//!
//! `std::fs::File::lock` and its siblings answer "unsupported" on Android,
//! so everything behind a lock file (batches, folder operations, sync and
//! mesh state) failed there. On Unix this makes the same `flock` call the
//! standard library makes on Linux; `clippy.toml` keeps the standard methods
//! out of the rest of the code.

use std::{
    fs::{File, TryLockError},
    io,
};

/// Waits until this file is locked for its holder alone. Closing the file
/// lets go of the lock.
pub fn lock(file: &File) -> io::Result<()> {
    system::lock(file)
}

/// Waits until nobody holds this file alone. Any number may hold it so.
pub fn lock_shared(file: &File) -> io::Result<()> {
    system::lock_shared(file)
}

/// Like [`lock`], but answers `WouldBlock` when somebody else holds it.
pub fn try_lock(file: &File) -> Result<(), TryLockError> {
    system::try_lock(file)
}

pub fn unlock(file: &File) -> io::Result<()> {
    system::unlock(file)
}

#[cfg(any(target_os = "linux", target_os = "android", target_vendor = "apple"))]
mod system {
    use super::*;
    use rustix::{
        fs::{FlockOperation, flock},
        io::{Errno, retry_on_intr},
    };

    pub fn lock(file: &File) -> io::Result<()> {
        Ok(retry_on_intr(|| {
            flock(file, FlockOperation::LockExclusive)
        })?)
    }

    pub fn lock_shared(file: &File) -> io::Result<()> {
        Ok(retry_on_intr(|| flock(file, FlockOperation::LockShared))?)
    }

    pub fn try_lock(file: &File) -> Result<(), TryLockError> {
        match retry_on_intr(|| flock(file, FlockOperation::NonBlockingLockExclusive)) {
            Ok(()) => Ok(()),
            Err(Errno::WOULDBLOCK) => Err(TryLockError::WouldBlock),
            Err(error) => Err(TryLockError::Error(error.into())),
        }
    }

    pub fn unlock(file: &File) -> io::Result<()> {
        Ok(retry_on_intr(|| flock(file, FlockOperation::Unlock))?)
    }
}

#[cfg(not(any(target_os = "linux", target_os = "android", target_vendor = "apple")))]
#[allow(clippy::disallowed_methods)]
mod system {
    use super::*;

    pub fn lock(file: &File) -> io::Result<()> {
        file.lock()
    }

    pub fn lock_shared(file: &File) -> io::Result<()> {
        file.lock_shared()
    }

    pub fn try_lock(file: &File) -> Result<(), TryLockError> {
        file.try_lock()
    }

    pub fn unlock(file: &File) -> io::Result<()> {
        file.unlock()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_holder_at_a_time() {
        let dir = tempfile::tempdir().unwrap();
        let open = || File::create(dir.path().join("a.lock")).unwrap();
        let (first, second) = (open(), open());
        lock(&first).unwrap();
        assert!(matches!(try_lock(&second), Err(TryLockError::WouldBlock)));
        unlock(&first).unwrap();
        try_lock(&second).unwrap();
        assert!(matches!(try_lock(&first), Err(TryLockError::WouldBlock)));
        drop(second);
        lock(&first).unwrap();
    }

    #[test]
    fn those_who_share_it_keep_out_the_one_who_wants_it_alone() {
        let dir = tempfile::tempdir().unwrap();
        let open = || File::create(dir.path().join("a.lock")).unwrap();
        let (first, second, alone) = (open(), open(), open());
        lock_shared(&first).unwrap();
        lock_shared(&second).unwrap();
        assert!(matches!(try_lock(&alone), Err(TryLockError::WouldBlock)));
        drop((first, second));
        try_lock(&alone).unwrap();
    }

    /// The desktop app and the MCP server of an earlier version lock the same
    /// files through the standard library.
    #[test]
    #[allow(clippy::disallowed_methods)]
    fn it_is_the_lock_the_standard_library_takes() {
        let dir = tempfile::tempdir().unwrap();
        let open = || File::create(dir.path().join("a.lock")).unwrap();
        let (ours, theirs) = (open(), open());
        lock(&ours).unwrap();
        assert!(matches!(theirs.try_lock(), Err(TryLockError::WouldBlock)));
        unlock(&ours).unwrap();
        theirs.lock().unwrap();
        assert!(matches!(try_lock(&ours), Err(TryLockError::WouldBlock)));
    }
}
