#![windows_subsystem = "windows"]
#![allow(dead_code)]
mod data_location;
mod folder_picker;
mod install_files;
mod install_store;
mod install_transaction;
mod profile;
mod setup_window;
mod uninstall;

#[cfg(windows)]
mod windows {
    use crate::install_store::{KEY, Registry, User};
    use crate::setup_window::Setup;
    use crate::uninstall::{Choice, DataPlan, OPTIONS, run_actions};
    use std::{
        env, fs,
        path::{Path, PathBuf},
        process::Command,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    fn read(key: &str, name: &str) -> Result<Option<String>, String> {
        User.read(key, name)
    }
    fn clear(key: &str, name: &str) -> Result<(), String> {
        User.set(key, name, None, false)
    }
    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }
    fn same(a: &Path, b: &Path) -> bool {
        a.canonicalize()
            .ok()
            .zip(b.canonicalize().ok())
            .is_some_and(|(a, b)| a == b)
    }
    pub fn describe() -> serde_json::Value {
        serde_json::json!({"name":"Uninstall Meowtion","choices":OPTIONS,"default":"app only",
            "dataDeletionRequiresConfirmation":true,"dataOnlyKeepsApplication":true,
            "applicationRemoval":"verified EXE installation and per-user registration",
            "notebookDeletion":"recognized roots only; links/unrelated top-level files refused"})
    }
    pub fn show_error(error: &str) {
        if Setup::message("Could not complete removal", error).is_ok() {
            return;
        }
        let error = wide(error);
        let title = wide("Meowtion Uninstaller");
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                error.as_ptr(),
                title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
    fn roots() -> Result<Vec<PathBuf>, String> {
        let mut roots = vec![
            crate::profile::data_root()?,
            crate::profile::default_root()?,
        ];
        if let Some(initial) = read(KEY, "InitialDataRoot")? {
            roots.push(PathBuf::from(initial));
        }
        if let Some(backup) = crate::data_location::result()["backup"].as_str() {
            roots.push(PathBuf::from(backup));
        }
        for root in &roots {
            if let Some(volume) = root.ancestors().last() {
                if !volume.exists() {
                    return Err("A data drive is unavailable. Reconnect it before choosing an option that deletes data.".into());
                }
            }
        }
        Ok(roots)
    }
    fn protected() -> Vec<PathBuf> {
        [
            "USERPROFILE",
            "LOCALAPPDATA",
            "APPDATA",
            "SystemRoot",
            "ProgramFiles",
            "ProgramFiles(x86)",
        ]
        .into_iter()
        .filter_map(env::var_os)
        .map(PathBuf::from)
        .collect()
    }
    fn reset_location() -> Result<(), String> {
        clear(r"Software\weex\Meowtion", "DataRoot")?;
        clear(KEY, "InitialDataRoot")?;
        let root = crate::data_location::control_root()?;
        for name in [
            "move-result.json",
            "relocation.json",
            "startup-error.txt",
            "location.json",
        ] {
            let file = root.join(name);
            if file.exists() {
                use std::os::windows::fs::MetadataExt;
                if fs::symlink_metadata(&file)
                    .map_err(|_| "Cannot inspect a location record")?
                    .file_attributes()
                    & 0x400
                    != 0
                {
                    return Err("A linked location record was retained; remove it manually.".into());
                }
                fs::remove_file(file)
                    .map_err(|_| "Data removed, but a location record could not be cleared")?;
            }
        }
        // Keep the currently locked, empty active.lock. It contains no user data
        // and prevents a restart from racing pointer/profile cleanup.
        Ok(())
    }
    pub fn run() -> Result<(), String> {
        if env::args().nth(1).as_deref() == Some("--describe") {
            println!("{}", describe());
            return Ok(());
        }
        let executable = env::current_exe().map_err(|_| "Cannot locate the uninstaller")?;
        let arguments: Vec<_> = env::args_os().skip(1).collect();
        if arguments.is_empty() {
            let original = executable
                .parent()
                .ok_or("Cannot find the application folder")?;
            let temp = env::temp_dir().join(format!(
                "Meowtion-Uninstall-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            fs::create_dir(&temp).map_err(|_| "Cannot prepare a temporary uninstaller")?;
            let helper = temp.join("Uninstall Meowtion.exe");
            fs::copy(&executable, &helper).map_err(|_| "Cannot prepare the uninstaller helper")?;
            // Leave the installed EXE before removing files so it is never locked
            // by its own uninstaller. No scripts, elevation or downloaded code.
            Command::new(&helper)
                .current_dir(&temp)
                .arg("--staged-from")
                .arg(original)
                .spawn()
                .map_err(|_| "Cannot start the uninstaller helper")?;
            return Ok(());
        }
        if arguments.len() != 2 || arguments[0] != "--staged-from" {
            return Err(
                "Unsupported uninstaller arguments. Open Uninstall Meowtion normally.".into(),
            );
        }
        let application = PathBuf::from(&arguments[1]);
        if !application.is_absolute()
            || same(&application, executable.parent().unwrap_or(Path::new("")))
        {
            return Err("Invalid application location.".into());
        }
        if crate::profile::test_profile().is_some() {
            return Err("Removal unavailable in a test profile.".into());
        }
        let installed = User.checked()?;
        if installed
            .as_ref()
            .is_some_and(|reg| !same(&reg.app, &application))
        {
            return Err("This copy does not match your installation. Use Windows Settings → Apps → Meowtion.".into());
        }
        let choice = match Setup::choose_removal(OPTIONS)? {
            Some(0) => Choice::AppOnly,
            Some(1) => Choice::AppAndData,
            Some(2) => Choice::DataOnly,
            _ => return Ok(()),
        };
        if choice.removes_app() && installed.is_none() {
            return Err("This copy is unregistered. Choose Delete data only, or remove the extracted program folder manually.".into());
        }
        let _exclusive=crate::data_location::claim().map_err(|_|"Close Meowtion and wait for any data move to finish, then run the uninstaller again. No processes will be forced closed.")?;
        let ctx = crate::install_transaction::desktop()?;
        if ctx.pending()? || User.checked()? != installed {
            return Err("Run Setup to complete recovery before uninstalling.".into());
        }
        let plan = if choice.removes_data() {
            Some(DataPlan::prepare(&roots()?, &application, &protected())?)
        } else {
            None
        };
        let details = if let Some(plan) = &plan {
            format!(
                "Permanently delete {} files ({:.1} MiB) from:\n{}\n\nBack up first. This removes pages, attachments, chats, settings, saved API keys and local AI history. Keys remain valid with providers. Manual backups and cloud Notion are unaffected.",
                plan.file_count(),
                plan.bytes as f64 / 1048576.0,
                if plan.roots.is_empty() {
                    "No existing recognized data folders found.".into()
                } else {
                    plan.roots
                        .iter()
                        .map(|p| crate::data_location::display_path(p))
                        .collect::<Vec<_>>()
                        .join("\n")
                },
            )
        } else {
            "Meowtion will be uninstalled. All notebook pages, chats, settings and saved API credentials will be kept for a later reinstall.".into()
        };
        let label = match choice {
            Choice::AppOnly => "Uninstall Meowtion",
            Choice::AppAndData => "Uninstall Meowtion and permanently delete data",
            Choice::DataOnly => "Permanently delete data and keep the app",
        };
        if !Setup::confirm(label, &details, choice.removes_data())? {
            return Ok(());
        }
        run_actions(
            choice,
            || ctx.remove(installed.ok_or("Missing installation record")?),
            || {
                plan.as_ref().ok_or("Missing data plan")?.delete()?;
                reset_location()
            },
        )?;
        let success = if choice == Choice::DataOnly {
            "Data deleted. Meowtion remains installed and will create a fresh notebook next time."
        } else if choice == Choice::AppOnly {
            "Meowtion was uninstalled. Your data has been kept."
        } else {
            "Meowtion was uninstalled and the confirmed data folders were deleted."
        };
        Setup::message("Finished", success)?;
        Ok(())
    }
}

fn main() {
    #[cfg(windows)]
    if let Err(error) = windows::run() {
        windows::show_error(&error);
        std::process::exit(1)
    }
}
