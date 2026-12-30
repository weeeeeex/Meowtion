//! Shared Windows Explorer folder picker. Each invocation uses a fresh STA;
//! neither a WebView worker nor the background installation worker owns COM here.
use std::{ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf};
use windows::{
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoTaskMemFree, CoUninitialize,
        },
        UI::Shell::{
            FOS_DONTADDTORECENT, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS,
            FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName,
            SIGDN_FILESYSPATH,
        },
    },
    core::{HSTRING, Result},
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() }
    }
}

// All references are dropped on the same thread before CoUninitialize.
pub(crate) fn open(owner: isize, title: &str, initial: Option<PathBuf>) -> Result<Option<PathBuf>> {
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let _com = Apartment;
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(
            dialog.GetOptions()?
                | FOS_PICKFOLDERS
                | FOS_FORCEFILESYSTEM
                | FOS_PATHMUSTEXIST
                | FOS_DONTADDTORECENT,
        )?;
        dialog.SetTitle(&HSTRING::from(title))?;
        dialog.SetOkButtonLabel(&HSTRING::from("Select folder"))?;
        if let Some(path) = initial {
            // A new install path may not exist yet. Start in its closest existing parent.
            if let Some(dir) = path.ancestors().find(|p| p.is_dir()) {
                let item: Result<IShellItem> =
                    SHCreateItemFromParsingName(&HSTRING::from(dir.as_os_str()), None);
                if let Ok(item) = item {
                    let _ = dialog.SetFolder(&item);
                }
            }
        }
        if let Err(error) = dialog.Show((owner != 0).then_some(HWND(owner as _))) {
            if error.code() == ERROR_CANCELLED.to_hresult() {
                return Ok(None);
            }
            return Err(error);
        }
        let name = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let path = OsString::from_wide(name.as_wide());
        CoTaskMemFree(Some(name.0.cast()));
        Ok(Some(PathBuf::from(path)))
    }
}

#[allow(dead_code)] // The Setup dialog already runs in its own STA.
pub fn choose(
    owner: isize,
    title: &'static str,
    initial: Option<PathBuf>,
) -> std::result::Result<Option<PathBuf>, String> {
    let worker = std::thread::Builder::new()
        .spawn(move || open(owner, title, initial))
        .map_err(|_| "Cannot start folder chooser")?;
    worker
        .join()
        .map_err(|_| "Folder chooser stopped")?
        .map_err(|_| "Cannot open the Windows folder chooser. Enter a folder path instead.".into())
}
