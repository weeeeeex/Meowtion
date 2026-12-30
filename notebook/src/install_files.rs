//! The installation owns a complete, separate tree. Only a manifest whose
//! digest matches the install record can authorize removal of program files.
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeSet,
    fs,
    io::{self, Read, Write},
    os::windows::fs::{MetadataExt, OpenOptionsExt},
    path::{Component, Path, PathBuf, Prefix},
};
pub type Result<T> = std::result::Result<T, String>;
const INVALID: &str = "The Meowtion package is incomplete or damaged. Download a fresh installer.";
const CHANGED: &str = "The application folder contains extra or changed files. Keep a backup and review this folder before trying again. Setup will not replace unknown files.";
const BUSY: &str = "Cannot access application files. Quit Meowtion from the tray, close programs using these files and retry.";
pub const MANIFEST: &str = "FILES.json";
pub const PROGRAMS: [&str; 2] = ["Meowtion.exe", "Uninstall Meowtion.exe"];
const MAX_MANIFEST: u64 = 4 * 1024 * 1024;

pub fn plain(path: &Path) -> Result<()> {
    for part in path.ancestors() {
        match fs::symlink_metadata(part) {
            Ok(m) if m.file_attributes() & 0x400 != 0 => {
                return Err("Setup cannot use a link or junction. Choose a local folder.".into());
            }
            Ok(_) => (),
            Err(e) if e.kind() == io::ErrorKind::NotFound => (),
            Err(_) => return Err(BUSY.into()),
        }
    }
    Ok(())
}
fn segment(s: &str) -> bool {
    let name = s
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_ascii_lowercase();
    !s.is_empty()
        && !s.ends_with([' ', '.'])
        && !s
            .chars()
            .any(|c| c.is_control() || "<>:\"/\\|?*".contains(c))
        && !matches!(
            name.as_str(),
            "aux" | "con" | "prn" | "nul" | "conin$" | "conout$"
        )
        && !["com", "lpt"].iter().any(|p| {
            name.strip_prefix(p)
                .is_some_and(|v| v.chars().count() == 1 && "0123456789¹²³".contains(v))
        })
}
fn key(path: &Path) -> Result<PathBuf> {
    if !path.is_absolute()
        || path.file_name().is_none()
        || !matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),Prefix::Disk(_)))
        || !path
            .components()
            .skip(2)
            .all(|c| matches!(c,Component::Normal(n) if n.to_str().is_some_and(segment)))
    {
        return Err("Choose a dedicated folder on a local drive, without special names or parent references.".into());
    }
    plain(path)?;
    let parent = path.ancestors().find(|p| p.exists()).ok_or(BUSY)?;
    let absolute = parent
        .canonicalize()
        .map_err(|_| BUSY)?
        .join(path.strip_prefix(parent).map_err(|_| BUSY)?);
    Ok(PathBuf::from(absolute.to_string_lossy().to_lowercase()))
}
pub fn separated(application: &Path, others: &[&Path]) -> Result<()> {
    let app = key(application)?;
    for path in others {
        let other = key(path)?;
        if app.starts_with(&other) || other.starts_with(&app) {
            return Err("Keep the application, notebook, shortcuts and location settings in separate folders.".into());
        }
    }
    Ok(())
}
pub fn empty(path: &Path) -> Result<bool> {
    plain(path)?;
    if !path.try_exists().map_err(|_| BUSY)? {
        return Ok(true);
    }
    Ok(fs::read_dir(path).map_err(|_| BUSY)?.next().is_none())
}
pub fn digest<R: Read>(mut stream: R) -> Result<String> {
    let mut hash = Sha256::new();
    io::copy(&mut stream, &mut hash).map_err(|_| BUSY)?;
    Ok(format!("{:x}", hash.finalize()))
}
pub fn locked(path: &Path) -> Result<fs::File> {
    plain(path)?;
    fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(path)
        .map_err(|_| BUSY.into())
}
pub fn create(path: &Path, contents: &[u8]) -> Result<()> {
    plain(path)?;
    let mut f = fs::File::create_new(path).map_err(|_| BUSY)?;
    f.write_all(contents)
        .and_then(|_| f.sync_all())
        .map_err(|_| BUSY.into())
}

#[derive(Deserialize)]
struct Entry {
    path: String,
    bytes: u64,
    sha256: String,
}
struct Plan {
    entries: Vec<Entry>,
    dirs: BTreeSet<PathBuf>,
}
fn plan(bytes: &[u8]) -> Result<Plan> {
    if bytes.len() as u64 > MAX_MANIFEST {
        return Err(INVALID.into());
    }
    let entries: Vec<Entry> =
        serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
            .map_err(|_| INVALID)?;
    let mut names = BTreeSet::new();
    let mut dirs = BTreeSet::new();
    let mut size = 0u64;
    for item in &entries {
        let p = item.path.as_str();
        if !p.is_ascii()
            || !p.split('/').all(segment)
            || !names.insert(p.to_ascii_lowercase())
            || !(matches!(
                p,
                "Meowtion.exe"
                    | "Uninstall Meowtion.exe"
                    | "tools/opencode/opencode.exe"
                    | "LICENSE"
                    | "NOTICE"
                    | "README.md"
                    | "PRIVACY.md"
                    | "THIRD-PARTY-NOTICES.md"
            ) || p.starts_with("docs/")
                || p.starts_with("licenses/"))
            || item.sha256.len() != 64
            || !item.sha256.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(INVALID.into());
        }
        for dir in Path::new(p)
            .ancestors()
            .skip(1)
            .filter(|p| !p.as_os_str().is_empty())
        {
            dirs.insert(dir.to_owned());
        }
        size = size.checked_add(item.bytes).ok_or(INVALID)?;
    }
    if entries.len() > 10000
        || size > 1024 * 1024 * 1024
        || [
            "meowtion.exe",
            "uninstall meowtion.exe",
            "tools/opencode/opencode.exe",
            "license",
        ]
        .iter()
        .any(|k| !names.contains(*k))
    {
        return Err(INVALID.into());
    }
    Ok(Plan { entries, dirs })
}

pub fn extract(file: fs::File, destination: &Path, progress: &impl Fn(u32)) -> Result<String> {
    let mut zip = zip::ZipArchive::new(file).map_err(|_| INVALID)?;
    let mut bytes = Vec::new();
    zip.by_name(MANIFEST)
        .map_err(|_| INVALID)?
        .take(MAX_MANIFEST + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID)?;
    let plan = plan(&bytes)?;
    if zip.len() != plan.entries.len() + 1 {
        return Err(INVALID.into());
    }
    let total = plan.entries.iter().map(|i| i.bytes).sum::<u64>().max(1);
    let mut copied = 0;
    fs::create_dir(destination).map_err(|_| BUSY)?;
    let mut write = || -> Result<String> {
        for dir in &plan.dirs {
            fs::create_dir(destination.join(dir)).map_err(|_| BUSY)?;
        }
        for item in &plan.entries {
            let mut input = zip.by_name(&item.path).map_err(|_| INVALID)?;
            if !input.is_file()
                || input.size() != item.bytes
                || input.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000)
            {
                return Err(INVALID.into());
            }
            let path = destination.join(&item.path);
            plain(&path)?;
            let mut output = fs::File::create_new(&path).map_err(|_| BUSY)?;
            let mut hash = Sha256::new();
            let mut buf = [0u8; 65536];
            let mut left = item.bytes;
            loop {
                let n = input.read(&mut buf).map_err(|_| INVALID)?;
                if n == 0 {
                    break;
                }
                left = left.checked_sub(n as u64).ok_or(INVALID)?;
                output
                    .write_all(&buf[..n])
                    .map_err(|_| "Cannot write setup files. Check available disk space.")?;
                hash.update(&buf[..n]);
                copied += n as u64;
                progress((copied * 85 / total) as u32);
            }
            if left != 0 || format!("{:x}", hash.finalize()) != item.sha256 {
                return Err(INVALID.into());
            }
            output.sync_all().map_err(|_| BUSY)?;
        }
        create(&destination.join(MANIFEST), &bytes)?;
        let sum = digest(bytes.as_slice())?;
        verify(destination, &sum)?;
        Ok(sum)
    };
    let result = write();
    // This directory was created exclusively for this extraction and has never
    // been an installed app. Never do this for user-selected directories.
    if result.is_err() {
        let _ = fs::remove_dir_all(destination);
    }
    result
}

fn inspect(root: &Path, expected: &str, partial: bool) -> Result<Plan> {
    plain(root)?;
    let mut bytes = Vec::new();
    locked(&root.join(MANIFEST))?
        .take(MAX_MANIFEST + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| BUSY)?;
    if digest(bytes.as_slice())? != expected {
        return Err(CHANGED.into());
    }
    let plan = plan(&bytes)?;
    let mut allowed: BTreeSet<_> = plan
        .entries
        .iter()
        .map(|i| PathBuf::from(&i.path))
        .collect();
    allowed.insert(MANIFEST.into());
    allowed.extend(plan.dirs.iter().cloned());
    for dir in std::iter::once(Path::new("")).chain(plan.dirs.iter().map(PathBuf::as_path)) {
        let dir = root.join(dir);
        plain(&dir)?;
        if partial && !dir.try_exists().map_err(|_| BUSY)? {
            continue;
        }
        for child in fs::read_dir(dir).map_err(|_| BUSY)? {
            let path = child.map_err(|_| BUSY)?.path();
            plain(&path)?;
            if !allowed.remove(path.strip_prefix(root).map_err(|_| CHANGED)?) {
                return Err(CHANGED.into());
            }
        }
    }
    if !partial && !allowed.is_empty() {
        return Err(CHANGED.into());
    }
    for item in &plan.entries {
        let path = root.join(&item.path);
        if partial && !path.try_exists().map_err(|_| BUSY)? {
            continue;
        }
        let input = locked(&path)?;
        let meta = input.metadata().map_err(|_| BUSY)?;
        if !meta.is_file() || meta.len() != item.bytes || digest(input)? != item.sha256 {
            return Err(CHANGED.into());
        }
    }
    Ok(plan)
}
pub fn verify(root: &Path, expected: &str) -> Result<()> {
    inspect(root, expected, false).map(|_| ())
}
pub fn discard_backup(root: &Path, expected: &str) -> Result<()> {
    if !root.try_exists().map_err(|_| BUSY)? {
        return Ok(());
    }
    if !empty(root)? {
        let plan = inspect(root, expected, true)?;
        for item in plan.entries {
            let p = root.join(item.path);
            plain(&p)?;
            if p.try_exists().map_err(|_| BUSY)? {
                fs::remove_file(&p).map_err(|_| BUSY)?;
            }
        }
        for dir in plan.dirs.iter().rev() {
            let p = root.join(dir);
            if p.try_exists().map_err(|_| BUSY)? {
                fs::remove_dir(p).map_err(|_| BUSY)?;
            }
        }
        fs::remove_file(root.join(MANIFEST)).map_err(|_| BUSY)?;
    }
    fs::remove_dir(root).map_err(|_| BUSY.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuse_unsafe_segments() {
        for name in [
            ".", "..", "a:b", "x/y", "\\x", "a.", "a ", "NUL.txt", "com1", "con", "lpt9.exe",
        ] {
            assert!(!segment(name), "{name}");
        }
    }
    #[test]
    fn refuses_parent_and_overlapping_roots() {
        let a = std::env::temp_dir();
        assert!(separated(&a, &[&a.join("test")]).is_err());
        assert!(separated(&a.join("test/../a"), &[]).is_err());
    }
}
