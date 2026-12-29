//! Moves one folder to the trash of the computer, with what the system itself
//! offers for that. It never deletes: where the system cannot keep the
//! folder, it stays where it is.

use std::path::Path;

#[cfg(target_os = "linux")]
pub fn trash(folder: &Path) -> Result<(), String> {
    use gtk::{gio, prelude::FileExt};
    gio::File::for_path(folder)
        .trash(gio::Cancellable::NONE)
        .map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
pub fn trash(folder: &Path) -> Result<(), String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    let path = folder.to_str().ok_or("the path is not text")?;
    let url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(path), true);
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|error| error.localizedDescription().to_string())
}

#[cfg(windows)]
pub fn trash(folder: &Path) -> Result<(), String> {
    let folder = folder.to_owned();
    // The shell wants a thread of its own kind, and this one may be another.
    std::thread::spawn(move || windows_bin::recycle(&folder))
        .join()
        .map_err(|_| "the shell did not answer".to_owned())?
        .map_err(|error| error.to_string())
}

#[cfg(windows)]
mod windows_bin {
    use std::{os::windows::ffi::OsStrExt, path::Path};

    use windows::{
        Win32::{
            Foundation::{E_ABORT, E_FAIL},
            System::Com::{
                CLSCTX_ALL, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoCreateInstance,
                CoInitializeEx, CoUninitialize,
            },
            UI::Shell::{
                FILEOPERATION_FLAGS, FOF_NO_UI, FOFX_EARLYFAILURE, FOFX_RECYCLEONDELETE,
                FileOperation, IFileOperation, IFileOperationProgressSink,
                IFileOperationProgressSink_Impl, IShellItem, SHCreateItemFromParsingName,
                TSF_DELETE_RECYCLE_IF_POSSIBLE,
            },
        },
        core::{HRESULT, PCWSTR, Ref, Result, implement},
    };

    /// `C:\Notes` for `\\?\C:\Notes`, which the shell does not read. Other
    /// long forms stay: the shell then refuses them, and nothing happens.
    pub fn plain(path: &Path) -> Vec<u16> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
        let long: Vec<u16> = r"\\?\".encode_utf16().collect();
        let plain = match wide.strip_prefix(long.as_slice()) {
            Some(rest) if rest.get(1) == Some(&u16::from(b':')) => rest.to_vec(),
            _ => wide,
        };
        plain.into_iter().chain([0]).collect()
    }

    pub fn recycle(folder: &Path) -> Result<()> {
        struct Com;
        impl Drop for Com {
            fn drop(&mut self) {
                // SAFETY: goes with the successful call below.
                unsafe { CoUninitialize() }
            }
        }
        let path = plain(folder);
        // SAFETY: COM is ready on this thread until `_com` is dropped, after
        // everything made below; `path` ends with a zero and outlives its use.
        unsafe {
            CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok()?;
            let _com = Com;
            let operation: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL)?;
            operation.SetOperationFlags(FILEOPERATION_FLAGS(
                FOF_NO_UI.0 | FOFX_RECYCLEONDELETE.0 | FOFX_EARLYFAILURE.0,
            ))?;
            let item: IShellItem = SHCreateItemFromParsingName(PCWSTR(path.as_ptr()), None)?;
            let sink: IFileOperationProgressSink = OnlyRecycle.into();
            operation.DeleteItem(&item, &sink)?;
            operation.PerformOperations()?;
            if operation.GetAnyOperationsAborted()?.as_bool() {
                return Err(E_ABORT.into());
            }
        }
        if folder.exists() {
            return Err(E_FAIL.into());
        }
        Ok(())
    }

    /// Without a recycle bin (a network drive, a stick, a folder too large
    /// for it) the shell would delete for good and, as it asks nothing here,
    /// not even say so. This stops it first.
    #[implement(IFileOperationProgressSink)]
    struct OnlyRecycle;

    #[allow(non_snake_case)]
    impl IFileOperationProgressSink_Impl for OnlyRecycle_Impl {
        fn PreDeleteItem(&self, flags: u32, _: Ref<IShellItem>) -> Result<()> {
            if flags & TSF_DELETE_RECYCLE_IF_POSSIBLE.0 as u32 == 0 {
                return Err(E_ABORT.into());
            }
            Ok(())
        }
        fn PostDeleteItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn StartOperations(&self) -> Result<()> {
            Ok(())
        }
        fn FinishOperations(&self, _: HRESULT) -> Result<()> {
            Ok(())
        }
        fn PreRenameItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
            Ok(())
        }
        fn PostRenameItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn PreMoveItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
        ) -> Result<()> {
            Ok(())
        }
        fn PostMoveItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn PreCopyItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
        ) -> Result<()> {
            Ok(())
        }
        fn PostCopyItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn PreNewItem(&self, _: u32, _: Ref<IShellItem>, _: &PCWSTR) -> Result<()> {
            Ok(())
        }
        fn PostNewItem(
            &self,
            _: u32,
            _: Ref<IShellItem>,
            _: &PCWSTR,
            _: &PCWSTR,
            _: u32,
            _: HRESULT,
            _: Ref<IShellItem>,
        ) -> Result<()> {
            Ok(())
        }
        fn UpdateProgress(&self, _: u32, _: u32) -> Result<()> {
            Ok(())
        }
        fn ResetTimer(&self) -> Result<()> {
            Ok(())
        }
        fn PauseTimer(&self) -> Result<()> {
            Ok(())
        }
        fn ResumeTimer(&self) -> Result<()> {
            Ok(())
        }
    }
}
