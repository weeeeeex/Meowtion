#![windows_subsystem = "windows"]
#![allow(dead_code)]
mod data_location;
mod folder_picker;
mod install_files;
mod install_store;
mod install_transaction;
mod profile;
mod setup_identity;
mod setup_window;
use install_files::{PROGRAMS, Result};
use install_store::{KEY, Registry, User};
use setup_window::Setup;
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const VERSION: &str = env!("CARGO_PKG_VERSION");
fn claim(wait: bool) -> Result<fs::File> {
    let start = Instant::now();
    loop {
        match data_location::claim(){
            Ok(file)=>return Ok(file),
            Err(_) if wait && start.elapsed()<Duration::from_secs(30)=>std::thread::sleep(Duration::from_millis(200)),
            Err(_)=>return Err("Quit Meowtion from the system tray. Wait for any data move or installation to finish, then try again.".into()),
        }
    }
}
fn target_version(current: &str) -> Result<bool> {
    let v =
        semver::Version::parse(current).map_err(|_| "Cannot determine the installed version.")?;
    let target = semver::Version::parse(VERSION).unwrap();
    if v > target {
        return Err("A newer version of Meowtion is already installed.".into());
    }
    Ok(v < target)
}
fn handoff(path: &Path, control: &Path) -> bool {
    path == control
        .join("Updates")
        .join(format!("Meowtion-{VERSION}-x64.exe"))
}
fn run() -> Result<bool> {
    let path = env::current_exe().map_err(|_| "Cannot locate Setup.")?;
    let args: Vec<_> = env::args_os().skip(1).collect();
    let update = args.len() == 1 && args[0] == "--update";
    if !args.is_empty() && !update {
        return Err("Open the Meowtion installer directly.".into());
    }
    if profile::test_profile().is_some() {
        return Err("Setup is unavailable in a test profile.".into());
    }
    // An in-app launch can inherit the installed directory as its working
    // directory. Release that handle before trying to rename it.
    env::set_current_dir(path.parent().ok_or("Cannot locate Setup.")?)
        .map_err(|_| "Cannot access the installer folder.")?;
    let file = setup_identity::verify(&path, VERSION)
        .map_err(|_| "This installer is damaged or incomplete. Download another copy.")?;
    let context = install_transaction::desktop()?;
    if update && !handoff(&path, &context.control) {
        return Err("Start the update from Meowtion, or open this installer normally.".into());
    }
    if context.pending()? {
        if update {
            return Err("Open Setup manually to recover an interrupted installation.".into());
        }
        let _guard = claim(false)?;
        context.recover()?;
        Setup::information(
            "Setup recovered",
            "An interrupted installation was recovered. Check Windows Settings → Apps, then open Setup again if needed.",
        )?;
        return Ok(true);
    }
    // Preserve the MSI's choices in memory while the user runs the existing
    // app-only uninstaller. Never edit its registration or start msiexec.
    let selected = data_location::selected_root()?;
    let mut app =
        PathBuf::from(env::var_os("LOCALAPPDATA").ok_or("Local AppData is unavailable.")?)
            .join("Programs")
            .join("Meowtion");
    let mut data = selected.clone().unwrap_or(profile::default_root()?);
    if User.legacy()? {
        if update {
            return Err(install_store::LEGACY.into());
        }
        app = User
            .read(KEY, "InstallDirectory")?
            .map(PathBuf::from)
            .ok_or("Cannot read the MSI application folder.")?;
        if selected.is_none() {
            data = User
                .read(KEY, "InitialDataRoot")?
                .map(PathBuf::from)
                .ok_or("Cannot read the MSI data folder.")?;
        }
        if !Setup::migration().accepted()? {
            return Ok(false);
        }
        if User.legacy()? {
            return Err(install_store::LEGACY.into());
        }
        if selected != data_location::selected_root()? {
            return Err("The data location changed. Review your folders and restart Setup.".into());
        }
    }
    let old = User.checked()?;
    let mut launch = false;
    if let Some(record) = &old {
        if !target_version(&record.version)? {
            Setup::information(
                "Already installed",
                "This version of Meowtion is already installed. Open it from Start.",
            )?;
            return Ok(true);
        }
        if !update && !Setup::update(Some(&record.version), VERSION).accepted()? {
            return Ok(false);
        }
        app = record.app.clone();
        if selected.is_none() {
            data = User
                .read(KEY, "InitialDataRoot")?
                .map(PathBuf::from)
                .unwrap_or(profile::default_root()?);
        }
    } else {
        if update {
            return Err(
                "No EXE installation found. Open Setup normally to install Meowtion.".into(),
            );
        }
        let mut dialog = Setup::new([app, data], selected.is_some());
        if !dialog.accepted()? {
            return Ok(false);
        }
        [app, data] = dialog.paths.clone();
        launch = dialog.launch;
        if selected.is_none() && data != profile::default_root()? && !install_files::empty(&data)? {
            return Err(
                "Choose an empty folder for new notebook data. Existing files were kept.".into(),
            );
        }
    }
    let target = app.join(PROGRAMS[0]);
    Setup::working(move |progress| {
        let _guard = claim(update)?;
        if selected != data_location::selected_root()? {
            return Err("The data location changed. Restart Setup.".into());
        }
        if selected.is_some() && !data.is_dir() {
            return Err("Reconnect your existing data drive before continuing.".into());
        }
        let ctx = install_transaction::desktop()?;
        if ctx
            .control
            .join("relocation.json")
            .try_exists()
            .map_err(|_| "Cannot check pending data moves.")?
        {
            return Err("Reopen Meowtion to finish data recovery before installing.".into());
        }
        ctx.install(old, &app, &data, VERSION, file, |n| {
            progress.store(n, std::sync::atomic::Ordering::Release)
        })
    })?;
    if launch {
        if std::process::Command::new(&target)
            .current_dir(target.parent().unwrap())
            .spawn()
            .is_err()
        {
            Setup::information(
                "Meowtion is installed",
                "Meowtion could not open automatically. Start it from the Start menu.",
            )?;
        }
    } else {
        Setup::information(
            "Meowtion is installed",
            &format!(
                "Version {VERSION} is ready. Open Meowtion from the Start menu.\n\nYou can remove it later in Windows Settings → Apps → Installed apps."
            ),
        )?;
    }
    Ok(true)
}
fn main() {
    // Explicit read-only packaging smoke test. No dialog, lock, registry,
    // extraction or application launch is reachable from this branch.
    if env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--verify-package")) {
        let valid = env::current_exe()
            .and_then(|path| setup_identity::verify(&path, VERSION))
            .ok()
            .and_then(|file| zip::ZipArchive::new(file).ok())
            .is_some_and(|mut archive| {
                [
                    "FILES.json",
                    PROGRAMS[0],
                    PROGRAMS[1],
                    "tools/opencode/opencode.exe",
                ]
                .iter()
                .all(|name| archive.by_name(name).is_ok())
            });
        std::process::exit(if valid { 0 } else { 1 });
    }
    unsafe {
        use windows_sys::Win32::UI::Controls::*;
        InitCommonControlsEx(&INITCOMMONCONTROLSEX {
            dwSize: size_of::<INITCOMMONCONTROLSEX>() as u32,
            dwICC: ICC_PROGRESS_CLASS | ICC_STANDARD_CLASSES,
        });
    }
    match run() {
        Ok(true) => (),
        Ok(false) => std::process::exit(1602),
        Err(e) => {
            let _ = Setup::information("Setup could not finish", &e);
            std::process::exit(1)
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn version_and_cache_boundaries() {
        assert!(target_version("0.2.9").unwrap());
        assert!(!target_version(VERSION).unwrap());
        let mut next = semver::Version::parse(VERSION).unwrap();
        next.patch += 1;
        assert!(target_version(&next.to_string()).is_err());
        let root = Path::new(r"D:\test");
        assert!(!handoff(Path::new(r"D:\Downloads\setup.exe"), root));
        assert!(handoff(
            &root
                .join("Updates")
                .join(format!("Meowtion-{VERSION}-x64.exe")),
            root
        ));
    }
}
