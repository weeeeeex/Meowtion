//! User-selected data roots and offline, verified relocation.
//! The old root is retained as a recovery copy; Setup never owns notebook data.
use serde::{Deserialize, Serialize};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}};

pub fn control_root() -> Result<PathBuf, String> {
    let root = if let Some(profile) = crate::profile::test_profile() {
        profile.parent().ok_or("Invalid test profile")?.join("location-control")
    } else {
        PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("Local AppData is unavailable")?).join("Meowtion-Location")
    };
    // A plain record inside a junction still targets another folder. Apply the
    // same non-following boundary to controls before reading, locking or reset.
    unlinked(&root)?;
    Ok(root)
}

#[cfg(windows)]
pub fn selected_root() -> Result<Option<PathBuf>, String> {
    if crate::profile::test_profile().is_some() { return test_selection(); }
    registry_path(r"Software\weex\Meowtion", "DataRoot")
}

#[cfg(windows)]
fn registry_path(key: &str, name: &str) -> Result<Option<PathBuf>, String> {
    use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
    let key = wide(key);
    let name = wide(name);
    let mut size = 0;
    // SAFETY: buffers are bounded, aligned and null-terminated; HKCU is borrowed.
    unsafe {
        let result = RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_SZ,
            std::ptr::null_mut(), std::ptr::null_mut(), &mut size);
        if result == 2 { return Ok(None); }
        if result != 0 || size > 65536 || size < 2 { return Err("Cannot read the data location".into()); }
        let mut value = vec![0u16; (size as usize + 1) / 2];
        if RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_SZ,
            std::ptr::null_mut(), value.as_mut_ptr().cast(), &mut size) != 0 { return Err("Cannot read the data location".into()); }
        let end = value.iter().position(|v| *v == 0).unwrap_or(value.len());
        let path = PathBuf::from(String::from_utf16(&value[..end]).map_err(|_| "Invalid data location")?);
        if !path.is_absolute() || path.as_os_str().is_empty() { return Err("The data location must be an absolute folder".into()); }
        Ok(Some(path))
    }
}

fn test_selection() -> Result<Option<PathBuf>, String> {
    match fs::read(control_root()?.join("location.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|_| "Invalid test location".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("Cannot read test location".into()),
    }
}

#[cfg(not(windows))]
pub fn selected_root() -> Result<Option<PathBuf>, String> { test_selection() }

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> { value.encode_utf16().chain(Some(0)).collect() }

pub fn persist_root(path: &Path) -> Result<(), String> {
    let clean = display_path(path);
    let path = Path::new(&clean);
    if crate::profile::test_profile().is_some() {
        let root = control_root()?; fs::create_dir_all(&root).map_err(|_| "Cannot create location settings")?;
        return fs::write(root.join("location.json"), serde_json::to_vec(path).unwrap()).map_err(|_| "Cannot save location".into());
    }
    #[cfg(windows)] {
        use windows_sys::Win32::System::Registry::*;
        let name = wide("DataRoot"); let key = wide(r"Software\weex\Meowtion");
        let value = wide(&path.to_string_lossy()); let mut handle = std::ptr::null_mut();
        // SAFETY: valid nul-terminated UTF-16 strings; close only our owned key.
        unsafe {
            if RegCreateKeyExW(HKEY_CURRENT_USER, key.as_ptr(), 0, std::ptr::null(), 0, KEY_SET_VALUE,
                std::ptr::null(), &mut handle, std::ptr::null_mut()) != 0 { return Err("Cannot save data location".into()); }
            let result = RegSetValueExW(handle, name.as_ptr(), 0, REG_SZ, value.as_ptr().cast(), (value.len()*2) as u32);
            RegCloseKey(handle);
            if result != 0 { return Err("Cannot save data location".into()); }
        }
    }
    Ok(())
}

pub fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") { format!(r"\\{}",rest) }
    else { text.strip_prefix(r"\\?\").unwrap_or(&text).to_owned() }
}

/// Fixed, exclusive lock prevents a second app from writing during relocation.
pub fn claim() -> Result<fs::File, String> {
    let root = control_root()?;
    fs::create_dir_all(&root).map_err(|_| "Cannot create data-location controls")?;
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(windows)] { use std::os::windows::fs::OpenOptionsExt; options.share_mode(0); }
    options.open(root.join("active.lock")).map_err(|_| "Meowtion is already running or moving data".into())
}

pub fn result() -> serde_json::Value {
    control_root().ok().and_then(|r| fs::read(r.join("move-result.json")).ok())
        .and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(serde_json::Value::Null)
}

fn record(value: serde_json::Value) {
    if let Ok(root) = control_root() {
        let _ = fs::write(root.join("move-result.json"), serde_json::to_vec(&value).unwrap());
    }
}

/// Consume installer preferences once; upgrades never replace the live root.
pub fn bootstrap(application: &Path) -> Result<(), String> {
    if crate::profile::test_profile().is_some() || selected_root()?.is_some() { return Ok(()); }
    let default = crate::profile::default_root()?;
    #[cfg(windows)]
    let requested = registry_path(r"Software\weex\Meowtion\Installer", "InitialDataRoot")?.unwrap_or_else(|| default.clone());
    #[cfg(not(windows))]
    let requested = default.clone();
    fs::create_dir_all(&default).map_err(|_| "Cannot access the default data folder")?;
    if requested.to_string_lossy().trim_end_matches('\\').eq_ignore_ascii_case(default.to_string_lossy().trim_end_matches('\\')) {
        return persist_root(&default);
    }
    match relocate(&default, &requested, application) {
        Ok(()) => Ok(()),
        Err(error) => {
            persist_root(&default)?;
            record(serde_json::json!({"ok":false,"error":error}));
            Ok(())
        }
    }
}

/// Recover a power-loss/crashed helper without retrying a move or deleting data.
/// Caller owns the fixed location lock before examining this control file.
pub fn recover_interrupted() -> Result<(),String> {
    let path = control_root()?.join("relocation.json");
    if !path.exists() { return Ok(()); }
    let job = fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Job>(&bytes).ok());
    let committed = job.as_ref().is_some_and(|job| was_committed(job,selected_root().ok().flatten()));
    if committed {
        if let Some(job) = job { record(serde_json::json!({"ok":true,"backup":display_path(&job.source),"destination":display_path(&job.destination)})); }
    } else { record(serde_json::json!({"ok":false,"error":"A data move was interrupted. The original folder is still active; choose Move data again to retry."})); }
    fs::remove_file(path).map_err(|_| "Cannot clear an interrupted move request".into())
}

fn was_committed(job: &Job, selected: Option<PathBuf>) -> bool {
    matches!((selected.and_then(|root|root.canonicalize().ok()),job.destination.canonicalize().ok()),
        (Some(live),Some(destination)) if live == destination)
}

pub(crate) fn unlinked(path: &Path) -> Result<(), String> {
    for parent in path.ancestors() {
        if let Ok(meta) = fs::symlink_metadata(parent) {
            #[cfg(windows)] {
                use std::os::windows::fs::MetadataExt;
                if meta.file_attributes() & 0x400 != 0 { return Err("Choose a folder without symbolic links or junctions".into()); }
            }
            if meta.file_type().is_symlink() { return Err("Linked data folders are not supported".into()); }
        }
    }
    Ok(())
}

pub fn validate_destination(source: &Path, destination: &Path, application: &Path) -> Result<PathBuf, String> {
    use std::path::Component;
    if !destination.is_absolute() || destination.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err("Choose an absolute folder path without '..'".into());
    }
    for part in destination.components() {
        if let Component::Normal(name) = part {
            let name=name.to_string_lossy();
            let stem=name.split('.').next().unwrap_or_default().to_ascii_lowercase();
            if name.ends_with([' ','.']) || name.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c))
                || matches!(stem.as_str(),"con"|"prn"|"aux"|"nul")
                || (stem.len()==4 && (stem.starts_with("com") || stem.starts_with("lpt")) && matches!(stem.as_bytes()[3],b'1'..=b'9')) {
                return Err("Choose ordinary Windows folder names without reserved device names or trailing dots/spaces".into());
            }
        }
    }
    // Existing parent is resolved before any comparison; avoids case/path aliases.
    unlinked(source)?; unlinked(destination)?;
    let source = source.canonicalize().map_err(|_| "Cannot access current data")?;
    let parent = destination.parent().ok_or("Choose a dedicated folder, not a drive root")?;
    let parent = parent.canonicalize().map_err(|_| "Create or choose the parent folder first")?;
    let name = destination.file_name().ok_or("Choose a dedicated data folder")?;
    let destination = if destination.exists() {
        destination.canonicalize().map_err(|_| "Cannot resolve destination")?
    } else { parent.join(name) };
    let lower = |p: &Path| p.to_string_lossy().trim_end_matches(['\\','/']).to_lowercase();
    let s = lower(&source); let d = lower(&destination);
    let a = application.canonicalize().map(|p| lower(&p)).unwrap_or_else(|_| lower(application));
    let nested = |x: &str, y: &str| x == y || x.starts_with(&(y.to_owned()+"\\")) || x.starts_with(&(y.to_owned()+"/"));
    if nested(&d,&s) || nested(&s,&d) || nested(&d,&a) || nested(&a,&d) {
        return Err("Keep data separate from the current data folder and application files".into());
    }
    let control = control_root()?;
    let c = lower(&control.canonicalize().unwrap_or(control));
    if nested(&d,&c) || nested(&c,&d) { return Err("Keep data separate from Meowtion's location settings".into()); }
    if destination.exists() && (!destination.is_dir() || fs::read_dir(&destination).map_err(|_| "Cannot inspect destination")?.next().is_some()) {
        return Err("Choose an empty folder. Existing files will never be merged or overwritten".into());
    }
    // Writability probe in parent; no user files are replaced.
    let probe = destination.parent().unwrap().join(format!(".meowtion-write-test-{}",std::process::id()));
    let file = fs::OpenOptions::new().write(true).create_new(true).open(&probe).map_err(|_| "This folder is not writable without administrator rights")?;
    drop(file); fs::remove_file(probe).map_err(|_| "Cannot finish the folder check")?;
    Ok(destination)
}

#[derive(Serialize, Deserialize)]
struct Job { source: PathBuf, destination: PathBuf, application: PathBuf, parent: u32, #[serde(default)] browser: u32 }

pub fn schedule(source: &Path, destination: &Path, application: &Path, browser: u32) -> Result<(), String> {
    let destination = validate_destination(source,destination,application)?;
    let executable = std::env::current_exe().map_err(|_| "Cannot locate Meowtion")?;
    let root = control_root()?; fs::create_dir_all(&root).map_err(|_| "Cannot create location settings")?;
    let path = root.join("relocation.json");
    let job = Job { source: source.into(), destination, application: application.into(), parent: std::process::id(), browser };
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|_| "Another data move is pending. Restart Meowtion before retrying")?;
    if file.write_all(&serde_json::to_vec(&job).unwrap()).and_then(|_| file.sync_all()).is_err() {
        drop(file); let _ = fs::remove_file(path); return Err("Cannot prepare the move; original data is unchanged".into());
    }
    drop(file);
    let mut command = std::process::Command::new(executable);
    command.arg("--complete-data-move");
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    if command.spawn().is_err() { let _ = fs::remove_file(path); return Err("Cannot start the data mover".into()); }
    Ok(())
}

fn copy_tree(source: &Path, target: &Path) -> Result<(), String> {
    unlinked(source)?; unlinked(target)?;
    for entry in fs::read_dir(source).map_err(|_| "Cannot read source folder")? {
        let entry = entry.map_err(|_| "Cannot read a source entry")?;
        let from = entry.path(); let to = target.join(entry.file_name());
        unlinked(&from)?;
        if from.is_dir() {
            fs::create_dir(&to).map_err(|_| "Cannot create a destination folder")?;
            copy_tree(&from,&to)?;
        }
        else {
            let mut input = read_closed_file(&from)?;
            let modified = input.metadata().ok().and_then(|m| m.modified().ok());
            let mut output = fs::OpenOptions::new().create_new(true).write(true).open(&to).map_err(|_| "Cannot create a destination file")?;
            std::io::copy(&mut input,&mut output).and_then(|_| output.sync_all()).map_err(|_| "Copy failed. The original data is unchanged")?;
            if let Some(time) = modified { output.set_modified(time).map_err(|_| "Cannot preserve file timestamps")?; }
        }
    }
    Ok(())
}

fn verify_tree(source: &Path, target: &Path) -> Result<(), String> {
    let names = |path: &Path| -> Result<std::collections::BTreeSet<std::ffi::OsString>,String> {
        fs::read_dir(path).map_err(|_| "Cannot verify folder entries")?
            .map(|e| e.map(|e| e.file_name()).map_err(|_| "Cannot verify folder entry".into())).collect()
    };
    if names(source)? != names(target)? { return Err("Folder contents changed during the move; original data retained".into()); }
    for entry in fs::read_dir(source).map_err(|_| "Cannot verify source")? {
        let entry = entry.map_err(|_| "Cannot verify source entry")?;
        let from = entry.path(); let to = target.join(entry.file_name()); unlinked(&from)?; unlinked(&to)?;
        if from.is_dir() { verify_tree(&from,&to)?; }
        else {
            let mut a = read_closed_file(&from)?;
            let mut b = fs::File::open(to).map_err(|_| "Cannot verify copied file")?;
            // Keep buffers off the recursive stack: WebView and notebook trees
            // can be deep enough to exhaust Windows' default thread stack.
            let mut x = vec![0u8;65536]; let mut y = vec![0u8;65536];
            loop {
                let n = a.read(&mut x).map_err(|_| "Cannot read source during verification")?;
                b.read_exact(&mut y[..n]).map_err(|_| "Destination verification failed")?;
                if x[..n] != y[..n] { return Err("Destination verification failed; original data retained".into()); }
                if n == 0 { if b.read(&mut y[..1]).map_err(|_| "Cannot finish verification")? != 0 { return Err("Copied file has unexpected bytes".into()); } break; }
            }
        }
    }
    Ok(())
}

fn read_closed_file(path: &Path) -> Result<fs::File,String> {
    let mut options = fs::OpenOptions::new(); options.read(true);
    #[cfg(windows)] { use std::os::windows::fs::OpenOptionsExt; options.share_mode(1); }
    let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
    loop {
        match options.open(path) {
            Ok(file) => return Ok(file),
            // WebView child processes release their files asynchronously after
            // the native window closes. Wait, never force-close another process
            // or relax sharing protection on a still-writable source file.
            Err(error) if cfg!(windows) && matches!(error.raw_os_error(),Some(32|33)) && std::time::Instant::now() < until =>
                std::thread::sleep(std::time::Duration::from_millis(100)),
            Err(error) => return Err(format!("Cannot read data file '{}' (Windows error {}). Close other tools using the notebook, then retry. Original data is unchanged",
                path.file_name().unwrap_or_default().to_string_lossy(),error.raw_os_error().unwrap_or(0))),
        }
    }
}

fn relocate(source: &Path, destination: &Path, application: &Path) -> Result<(),String> {
    let destination = validate_destination(source,destination,application)?;
    let staging = destination.with_file_name(format!(".meowtion-moving-{}-{}",std::process::id(),
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_nanos()));
    fs::create_dir(&staging).map_err(|_| "Cannot create a staging folder")?;
    // On failure retain staging, never recursively delete potentially replaced
    // paths. The live source is untouched and the pointer has not changed.
    copy_tree(source,&staging)?;
    verify_tree(source,&staging)?;
    validate_destination(source,&destination,application)?;
    if destination.exists() { fs::remove_dir(&destination).map_err(|_| "Destination is no longer empty; original data retained")?; }
    fs::rename(&staging,&destination).map_err(|_| "Cannot commit the copied folder; original data retained")?;
    persist_root(&destination)?;
    record(serde_json::json!({"ok":true,"backup":display_path(source),"destination":display_path(&destination)}));
    Ok(())
}

#[cfg(windows)]
fn wait_parent(id: u32) -> Result<(), String> {
    use windows_sys::Win32::{Foundation::CloseHandle, System::Threading::{OpenProcess,WaitForSingleObject,PROCESS_SYNCHRONIZE}};
    // SAFETY: wait on an owned process handle, never send input or terminate it.
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE,0,id);
        if handle.is_null() {
            return if windows_sys::Win32::Foundation::GetLastError() == 87 { Ok(()) }
                else { Err("Cannot wait for Meowtion to close; original data retained".into()) };
        }
        let result = WaitForSingleObject(handle,120000); CloseHandle(handle);
        if result != 0 { return Err("Meowtion did not close; no data was moved".into()); }
    }
    Ok(())
}

pub fn complete_if_requested() -> bool {
    if !std::env::args_os().any(|a| a == "--complete-data-move") { return false; }
    let mut exclusive = None;
    let result = (|| -> Result<(),String> {
        let root = control_root()?;
        let job: Job = serde_json::from_slice(&fs::read(root.join("relocation.json")).map_err(|_| "Move request unavailable")?).map_err(|_| "Invalid move request")?;
        #[cfg(windows)] wait_parent(job.parent)?;
        // Browser shutdown may finish after the native app exits. Waiting on
        // this app's exact WebView browser avoids copying a changing profile or
        // racing its removal of transient lock files. No processes are killed.
        #[cfg(windows)] if job.browser != 0 { wait_parent(job.browser)?; }
        exclusive = Some(claim()?);
        let live = crate::profile::data_root()?.canonicalize().map_err(|_| "Cannot access current data")?;
        if job.source.canonicalize().ok().as_ref() != Some(&live) { return Err("The current data folder changed; move cancelled".into()); }
        relocate(&job.source,&job.destination,&job.application)?;
        Ok(())
    })();
    if let Ok(root) = control_root() {
        if let Err(error) = &result { record(serde_json::json!({"ok":false,"error":error})); }
        let _ = fs::remove_file(root.join("relocation.json"));
    }
    drop(exclusive);
    if let Ok(executable) = std::env::current_exe() {
        let mut command = std::process::Command::new(executable);
        #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
        let _ = command.spawn();
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[cfg(windows)]
    fn location_controls_refuse_junction_parents_before_locking_or_cleanup() {
        use std::os::windows::process::CommandExt;
        if std::env::var_os("MEOWTION_QA_LINKED_CONTROL").is_some() {
            assert!(control_root().is_err(),"The control path must reject a junction before any record or lock is accessed");
            return;
        }
        let root=std::env::temp_dir().join(format!("meowtion-control-link-{}",std::process::id()));
        fs::create_dir_all(root.join("outside")).unwrap();
        let outside=root.join("outside");
        for name in ["move-result.json","relocation.json","startup-error.txt","location.json"] {
            fs::write(outside.join(name),b"unrelated sentinel").unwrap();
        }
        let link=root.join("location-control");
        let linked=std::process::Command::new("cmd.exe").args(["/d","/c","mklink","/J"])
            .arg(&link).arg(&outside).creation_flags(0x08000000).output().unwrap();
        assert!(linked.status.success(),"Cannot create disposable junction: {}",String::from_utf8_lossy(&linked.stderr));
        // A child test process isolates the test-only profile environment from
        // parallel Rust tests. Neither case reads the real profile or registry.
        for profile in [root.join("profile"),link.join("nested/profile")] {
            let result=std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact","data_location::tests::location_controls_refuse_junction_parents_before_locking_or_cleanup","--nocapture"])
                .env("MEOWTION_QA_LINKED_CONTROL","1").env("NOTIONIFY_TEST_HIDDEN","1")
                .env("NOTIONIFY_TEST_PROFILE",profile).creation_flags(0x08000000).output().unwrap();
            assert!(result.status.success(),"Linked control path was accepted: {}",String::from_utf8_lossy(&result.stdout));
        }
        for name in ["move-result.json","relocation.json","startup-error.txt","location.json"] {
            assert_eq!(fs::read(outside.join(name)).unwrap(),b"unrelated sentinel");
        }
        assert!(!outside.join("active.lock").exists());
        fs::remove_dir(&link).unwrap();fs::remove_dir_all(&root).unwrap();
    }
    #[test]
    #[cfg(windows)]
    fn copying_waits_for_a_closing_writer_without_relaxing_file_sharing() {
        let path=std::env::temp_dir().join(format!("meowtion-closing-writer-{}.txt",std::process::id()));
        fs::write(&path,b"retained bytes").unwrap();
        let writer=fs::OpenOptions::new().read(true).write(true).open(&path).unwrap();
        let closing=std::thread::spawn(move||{std::thread::sleep(std::time::Duration::from_millis(150));drop(writer)});
        let mut content=Vec::new();read_closed_file(&path).unwrap().read_to_end(&mut content).unwrap();
        closing.join().unwrap();assert_eq!(content,b"retained bytes");fs::remove_file(path).unwrap();
    }
    #[test]
    fn display_paths_remove_only_windows_verbatim_prefixes() {
        assert_eq!(display_path(Path::new(r"\\?\D:\Meowtion Data")),r"D:\Meowtion Data");
        assert_eq!(display_path(Path::new(r"\\?\UNC\server\share\data")),r"\\server\share\data");
        assert_eq!(display_path(Path::new(r"D:\Meowtion Data")),r"D:\Meowtion Data");
    }

    #[test]
    fn interrupted_move_is_committed_only_when_existing_live_root_matches() {
        let root=std::env::temp_dir().join(format!("meowtion-recovery-{}",std::process::id()));
        let source=root.join("source"); let destination=root.join("destination");
        fs::create_dir_all(&source).unwrap();
        let job=Job{source:source.clone(),destination:destination.clone(),application:root.join("app"),parent:0,browser:0};
        assert!(!was_committed(&job,None));
        assert!(!was_committed(&job,Some(source.clone())));
        assert!(!was_committed(&job,Some(destination.clone())));
        fs::create_dir(&destination).unwrap();
        assert!(!was_committed(&job,Some(source)));
        assert!(was_committed(&job,Some(destination)));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn verified_copy_preserves_source_and_rejects_bad_destinations() {
        let root=std::env::temp_dir().join(format!("meowtion-move-{}",std::process::id()));
        fs::create_dir_all(root.join("source/notebook/pages")).unwrap();fs::create_dir_all(root.join("app")).unwrap();
        let source=root.join("source");let target=root.join("new-data");let app=root.join("app");
        fs::write(source.join("notebook/pages/Generic.md"),b"Unicode and generic data").unwrap();
        fs::write(source.join("providers.dpapi"),[0u8,1,2,3]).unwrap();
        let deep=source.join("notebook").join((0..24).map(|_|"n").collect::<Vec<_>>().join("/"));
        fs::create_dir_all(&deep).unwrap();fs::write(deep.join("deep-note.md"),b"Deep generic content").unwrap();
        validate_destination(&source,&target,&app).unwrap();
        assert!(validate_destination(&source,&source,&app).is_err());
        assert!(validate_destination(&source,&source.join("nested"),&app).is_err());
        assert!(validate_destination(&source,&app.join("data"),&app).is_err());
        assert!(validate_destination(&source,&root,&app).is_err());
        assert!(validate_destination(&source,&root.join("missing-parent/data"),&app).is_err());
        assert!(validate_destination(&source,Path::new("relative-data"),&app).is_err());
        assert!(validate_destination(&source,&root.join("app/../data"),&app).is_err());
        for name in ["data.","data ","CON","NUL.txt","COM1","bad:name"] {
            assert!(validate_destination(&source,&root.join(name),&app).is_err(),"{name}");
        }
        fs::create_dir(&target).unwrap(); copy_tree(&source,&target).unwrap(); verify_tree(&source,&target).unwrap();
        assert!(source.join("providers.dpapi").exists());
        assert!(validate_destination(&source,&target,&app).is_err());
        fs::write(target.join("providers.dpapi"),[9u8]).unwrap();assert!(verify_tree(&source,&target).is_err());
        fs::write(target.join("providers.dpapi"),[0u8,1,2,3]).unwrap();
        fs::write(target.join("unexpected.txt"),b"extra").unwrap();assert!(verify_tree(&source,&target).is_err());
        assert!(copy_tree(&source,&target).is_err());
        assert_eq!(fs::read(target.join("unexpected.txt")).unwrap(),b"extra");
        fs::remove_dir_all(root).unwrap();
    }
}
