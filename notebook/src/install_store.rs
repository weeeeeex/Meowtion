//! Per-user Windows integration. The transaction engine takes a Registry
//! implementation so tests can use an isolated in-memory registration.
use crate::install_files::{self as files, PROGRAMS, Result};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    ptr::null_mut,
};
use windows_sys::Win32::System::Registry::*;

pub const KEY: &str = r"Software\weex\Meowtion\Installer";
pub const APPS: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\Meowtion";
const RECEIPT: &str = "ExeInstall";
const ERROR: &str = "Cannot access Meowtion’s registration for this Windows account.";
const BAD: &str =
    "The installation record is incomplete. Check your existing app before continuing.";
pub const LEGACY: &str = "The old MSI is still registered. Quit Meowtion from the tray. Open Windows Settings → Apps → Installed apps → Meowtion → Uninstall. Choose Uninstall app only to keep your data. Then return to Setup.";
fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain([0]).collect()
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Installed {
    pub app: PathBuf,
    pub initial: PathBuf,
    pub version: String,
    pub manifest: String,
    pub links: [String; 2],
}
impl Installed {
    pub fn validate(&self) -> Result<()> {
        if semver::Version::parse(&self.version).is_err()
            || !self.app.is_absolute()
            || !self.initial.is_absolute()
            || self
                .links
                .iter()
                .chain([&self.manifest])
                .any(|s| s.len() != 64 || !s.bytes().all(|c| c.is_ascii_hexdigit()))
        {
            return Err(BAD.into());
        }
        Ok(())
    }
}
pub trait Registry {
    fn read(&self, key: &str, name: &str) -> Result<Option<String>>;
    fn set(&self, key: &str, name: &str, value: Option<&str>, dword: bool) -> Result<()>;
    fn legacy(&self) -> Result<bool> {
        Ok(self.read(KEY, "ProductCode")?.is_some())
    }
    fn current(&self) -> Result<Option<Installed>> {
        if self.legacy()? {
            return Err(LEGACY.into());
        }
        self.read(KEY, RECEIPT)?
            .map(|s| {
                let item: Installed = serde_json::from_str(&s).map_err(|_| BAD)?;
                item.validate()?;
                Ok(item)
            })
            .transpose()
    }
    fn checked(&self) -> Result<Option<Installed>> {
        let current = self.current()?;
        let directory = self.read(KEY, "InstallDirectory")?.map(PathBuf::from);
        let display = self.read(APPS, "DisplayName")?;
        let version = self.read(APPS, "DisplayVersion")?;
        let uninstall = self.read(APPS, "UninstallString")?;
        if directory.as_ref() != current.as_ref().map(|r| &r.app)
            || version.as_ref() != current.as_ref().map(|r| &r.version)
            || display.as_deref() != current.as_ref().map(|_| "Meowtion")
            || uninstall
                != current
                    .as_ref()
                    .map(|x| format!("\"{}\"", x.app.join(PROGRAMS[1]).display()))
        {
            return Err(BAD.into());
        }
        Ok(current)
    }
    fn register(&self, next: Option<&Installed>) -> Result<()> {
        if self.legacy()? {
            return Err(LEGACY.into());
        }
        let path = next.map(|r| r.app.as_path()).unwrap_or(Path::new(""));
        let base = path.to_str().ok_or(BAD)?;
        let version = next.map(|r| r.version.as_str()).unwrap_or_default();
        let initial = next
            .map(|r| r.initial.to_str().ok_or(BAD))
            .transpose()?
            .unwrap_or_default();
        for (key, name, value) in [
            (KEY, "InstallDirectory", base),
            (KEY, "InitialDataRoot", initial),
            (APPS, "DisplayVersion", version),
            (APPS, "Publisher", "weex"),
            (APPS, "InstallLocation", base),
            (
                APPS,
                "DisplayIcon",
                &format!("{},0", path.join(PROGRAMS[0]).display()),
            ),
            (
                APPS,
                "UninstallString",
                &format!("\"{}\"", path.join(PROGRAMS[1]).display()),
            ),
            (APPS, "NoModify", "1"),
            (APPS, "NoRepair", "1"),
            (APPS, "DisplayName", "Meowtion"),
        ] {
            self.set(
                key,
                name,
                next.map(|_| value),
                matches!(name, "NoModify" | "NoRepair"),
            )?;
        }
        // Last write commits the transaction. On recovery this one value
        // distinguishes a completed swap from an interrupted registration.
        let value = next
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| BAD)?;
        self.set(KEY, RECEIPT, value.as_deref(), false)
    }
}
pub struct User;
impl Registry for User {
    fn read(&self, key: &str, name: &str) -> Result<Option<String>> {
        let mut buf = vec![0u16; 32768];
        let mut size = (buf.len() * 2) as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                wide(key).as_ptr(),
                wide(name).as_ptr(),
                RRF_RT_REG_SZ,
                null_mut(),
                buf.as_mut_ptr().cast(),
                &mut size,
            )
        };
        if status == 2 {
            return Ok(None);
        }
        if status != 0 || size < 2 || size % 2 != 0 {
            return Err(ERROR.into());
        }
        let slice = &buf[..size as usize / 2 - 1];
        if slice.contains(&0) {
            return Err(BAD.into());
        }
        String::from_utf16(slice).map(Some).map_err(|_| BAD.into())
    }
    fn set(&self, key: &str, name: &str, value: Option<&str>, dword: bool) -> Result<()> {
        let mut handle = null_mut();
        let key = wide(key);
        let name = wide(name);
        unsafe {
            if let Some(value) = value {
                let words = wide(value);
                if words.len() > 32768 {
                    return Err(BAD.into());
                }
                if RegCreateKeyExW(
                    HKEY_CURRENT_USER,
                    key.as_ptr(),
                    0,
                    null_mut(),
                    0,
                    KEY_SET_VALUE,
                    null_mut(),
                    &mut handle,
                    null_mut(),
                ) != 0
                {
                    return Err(ERROR.into());
                }
                let status = if dword {
                    RegSetValueExW(
                        handle,
                        name.as_ptr(),
                        0,
                        REG_DWORD,
                        1u32.to_le_bytes().as_ptr(),
                        4,
                    )
                } else {
                    RegSetValueExW(
                        handle,
                        name.as_ptr(),
                        0,
                        REG_SZ,
                        words.as_ptr().cast(),
                        (words.len() * 2) as u32,
                    )
                };
                RegCloseKey(handle);
                if status != 0 {
                    return Err(ERROR.into());
                }
            } else {
                let status = RegOpenKeyExW(
                    HKEY_CURRENT_USER,
                    key.as_ptr(),
                    0,
                    KEY_SET_VALUE,
                    &mut handle,
                );
                if status == 2 {
                    return Ok(());
                }
                if status != 0 {
                    return Err(ERROR.into());
                }
                let status = RegDeleteValueW(handle, name.as_ptr());
                RegCloseKey(handle);
                if status != 0 && status != 2 {
                    return Err(ERROR.into());
                }
            }
        }
        Ok(())
    }
}
pub fn menu() -> Result<PathBuf> {
    use windows::Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_Programs, KF_FLAG_DEFAULT, SHGetKnownFolderPath},
    };
    unsafe {
        let raw = SHGetKnownFolderPath(&FOLDERID_Programs, KF_FLAG_DEFAULT, None)
            .map_err(|_| "Cannot locate the Start menu.")?;
        let path = raw.to_string();
        CoTaskMemFree(Some(raw.0.cast()));
        Ok(PathBuf::from(path.map_err(|_| BAD)?).join("Meowtion"))
    }
}
pub fn link(menu: &Path, index: usize) -> PathBuf {
    menu.join(PROGRAMS[index]).with_extension("lnk")
}
pub fn shortcuts(app: &Path, work: &Path) -> Result<[Vec<u8>; 2]> {
    use windows::{
        Win32::{
            System::Com::{
                CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
                CoUninitialize, IPersistFile,
            },
            UI::Shell::{IShellLinkW, ShellLink},
        },
        core::{HSTRING, Interface},
    };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    let error = "Cannot prepare Start menu shortcuts.";
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|_| error)?;
        let _com = Apartment;
        let mut output = [Vec::new(), Vec::new()];
        for (i, item) in output.iter_mut().enumerate() {
            let shortcut: IShellLinkW =
                CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(|_| error)?;
            shortcut
                .SetPath(&HSTRING::from(app.join(PROGRAMS[i]).as_os_str()))
                .map_err(|_| error)?;
            shortcut
                .SetWorkingDirectory(&HSTRING::from(app.as_os_str()))
                .map_err(|_| error)?;
            shortcut
                .SetIconLocation(&HSTRING::from(app.join(PROGRAMS[0]).as_os_str()), 0)
                .map_err(|_| error)?;
            let file: IPersistFile = shortcut.cast().map_err(|_| error)?;
            let temp = link(work, i);
            files::plain(&temp)?;
            if temp.try_exists().map_err(|_| error)? {
                return Err(error.into());
            }
            file.Save(&HSTRING::from(temp.as_os_str()), true)
                .map_err(|_| error)?;
            *item = fs::read(&temp).map_err(|_| error)?;
            fs::remove_file(temp).map_err(|_| error)?;
        }
        Ok(output)
    }
}
