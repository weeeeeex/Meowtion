//! Bounded, non-following removal of recognized Meowtion data only.
use std::{fs, path::{Path, PathBuf}, time::SystemTime};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Choice { AppOnly, AppAndData, DataOnly }
impl Choice {
    pub fn removes_app(self) -> bool { self != Self::DataOnly }
    pub fn removes_data(self) -> bool { self != Self::AppOnly }
}
pub const OPTIONS: [&str;3] = [
    "Uninstall app only — keep pages, chats, settings and API keys",
    "Uninstall app and delete data — permanently remove both",
    "Delete data only — keep Meowtion installed and reset its data",
];

pub fn run_actions(choice: Choice, remove_app: impl FnOnce() -> Result<(),String>, remove_data: impl FnOnce() -> Result<(),String>) -> Result<(),String> {
    // Never destroy the notebook when application removal was cancelled/failed.
    if choice.removes_app() { remove_app()?; }
    if choice.removes_data() { remove_data()?; }
    Ok(())
}

fn plain(path: &Path) -> Result<(),String> {
    for parent in path.ancestors() {
        match fs::symlink_metadata(parent) {
            Ok(meta) => {
                #[cfg(windows)] {
                    use std::os::windows::fs::MetadataExt;
                    if meta.file_attributes() & 0x400 != 0 { return Err("Linked folders/files are not deleted. Remove the link manually instead.".into()); }
                }
                if meta.file_type().is_symlink() { return Err("Symbolic links are not deleted.".into()); }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(_) => return Err("Cannot inspect a data path safely.".into()),
        }
    }
    Ok(())
}
#[cfg(windows)]
fn directory_delete_guard(path: &Path) -> Result<fs::File,String> {
    use std::os::windows::fs::OpenOptionsExt;
    const DELETE_ACCESS: u32 = 0x0001_0000;
    const SHARE_READ_WRITE_DELETE: u32 = 7;
    const BACKUP_SEMANTICS: u32 = 0x0200_0000;
    fs::OpenOptions::new().access_mode(DELETE_ACCESS).share_mode(SHARE_READ_WRITE_DELETE)
        .custom_flags(BACKUP_SEMANTICS).open(path)
        .map_err(|_|"A data folder is still in use or cannot be removed. Close other tools and retry; no data was deleted.".into())
}
fn comparison_key(path: &Path) -> PathBuf {
    PathBuf::from(crate::data_location::display_path(path).to_lowercase())
}

// Keep the original location guarded too. Windows can expand short names when
// resolving a data root, and the application or protected leaf may be absent.
fn guard_paths(path: &Path) -> Result<[PathBuf; 2], String> {
    const ERROR: &str = "Cannot safely resolve an application or protected folder.";
    if !path.is_absolute() || path.components().any(|c| c == std::path::Component::ParentDir) {
        return Err(ERROR.into());
    }
    for parent in path.ancestors() {
        match parent.canonicalize() {
            Ok(base) => {
                let tail = path.strip_prefix(parent).map_err(|_| ERROR)?;
                return Ok([comparison_key(path), comparison_key(&base.join(tail))]);
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return Err(ERROR.into()),
        }
    }
    Err(ERROR.into())
}

fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

#[derive(Debug)]
struct Entry { path: PathBuf, len: u64, modified: SystemTime }
#[derive(Debug)]
pub struct DataPlan { pub roots: Vec<PathBuf>, files: Vec<Entry>, directories: Vec<PathBuf>, pub bytes: u64 }

impl DataPlan {
    pub fn file_count(&self) -> usize { self.files.len() }
    pub fn prepare(candidates: &[PathBuf], application: &Path, protected: &[PathBuf]) -> Result<Self,String> {
        let application = guard_paths(application)?;
        let protected = protected.iter().map(|p| guard_paths(p)).collect::<Result<Vec<_>, _>>()?;
        let mut plan=Self { roots:Vec::new(), files:Vec::new(), directories:Vec::new(), bytes:0 };
        for root in candidates {
            if !root.is_absolute() || root.components().any(|part| matches!(part,std::path::Component::ParentDir|std::path::Component::CurDir)) {
                return Err("The registered data folder is not a safe absolute path.".into());
            }
            plain(root)?;
            let metadata=match fs::symlink_metadata(root) {
                Ok(meta)=>meta,
                Err(e) if e.kind()==std::io::ErrorKind::NotFound=>continue,
                Err(_)=>return Err("The data folder is unavailable. Reconnect its drive before deleting data.".into()),
            };
            let root=root.canonicalize().map_err(|_|"Cannot resolve the data folder")?;
            let key = comparison_key(&root);
            if !metadata.is_dir() || root.parent().is_none()
                || application.iter().any(|app| overlaps(&key, app))
                || protected.iter().flatten().any(|path| path.starts_with(&key)) {
                return Err("Refusing to delete a system, application, profile or shared parent folder.".into());
            }
            if plan.roots.iter().any(|p| comparison_key(p) == key) { continue; }
            if plan.roots.iter().any(|p| overlaps(&comparison_key(p), &key)) { return Err("Overlapping data folders need manual review.".into()); }
            // Bootstrap can retain an empty original folder before the first
            // notebook initialization. An empty folder contains no user data;
            // leave it alone rather than treating it as an owned notebook.
            if fs::read_dir(&root).map_err(|_|"Cannot inspect the data folder")?.next().is_none() { continue; }
            // A live/old notebook marker is required; a registry string alone
            // never authorizes recursively deleting an arbitrary directory.
            plain(&root.join("notebook/.meowtion-initialized"))?;
            if fs::read(root.join("notebook/.meowtion-initialized")).ok().as_deref()!=Some(b"1\n") {
                return Err("This folder is not a recognized Meowtion notebook. No data was deleted.".into());
            }
            for entry in fs::read_dir(&root).map_err(|_|"Cannot inspect the data folder")? {
                let entry=entry.map_err(|_|"Cannot inspect a data entry")?;
                if !matches!(entry.file_name().to_str(),Some("notebook"|"desktop"|"config")) {
                    return Err("The data folder contains unrelated files. Move those files or remove Meowtion data manually; nothing was deleted.".into());
                }
            }
            plan.walk(&root)?;
            plan.roots.push(root);
        }
        Ok(plan)
    }
    fn walk(&mut self, path: &Path) -> Result<(),String> {
        plain(path)?;
        let meta=fs::symlink_metadata(path).map_err(|_|"Cannot inspect a data item")?;
        if meta.is_dir() {
            for entry in fs::read_dir(path).map_err(|_|"Cannot inspect notebook contents")? {
                self.walk(&entry.map_err(|_|"Cannot inspect a notebook entry")?.path())?;
            }
            self.directories.push(path.into());
        } else if meta.is_file() {
            let mut options=fs::OpenOptions::new();options.read(true);
            #[cfg(windows)] { use std::os::windows::fs::OpenOptionsExt; options.share_mode(1); }
            let file=options.open(path).map_err(|_|"A data file is still in use. Close Meowtion and any tools using its data, then retry.")?;
            let meta=file.metadata().map_err(|_|"Cannot check a data file")?;
            self.bytes=self.bytes.saturating_add(meta.len());
            self.files.push(Entry { path:path.into(), len:meta.len(), modified:meta.modified().map_err(|_|"Cannot check a data timestamp")? });
        } else { return Err("Unsupported data item; delete manually after backing up.".into()); }
        Ok(())
    }
    pub fn delete(&self) -> Result<(),String> {
        // Re-enumerate every path before deleting the first byte. Unexpected
        // additions/links/changes refuse the whole operation at this stage.
        let mut check=Self { roots:Vec::new(),files:Vec::new(),directories:Vec::new(),bytes:0 };
        for root in &self.roots { check.walk(root)?; }
        let entries=|files:&[Entry]|files.iter().map(|e|(e.path.clone(),e.len,e.modified)).collect::<std::collections::BTreeSet<_>>();
        if entries(&self.files)!=entries(&check.files)
            || self.directories.iter().collect::<std::collections::BTreeSet<_>>()!=check.directories.iter().collect() {
            return Err("Data changed after confirmation. Nothing was deleted; review the folders again.".into());
        }
        // Check every directory before deleting files or ownership markers.
        // Keep DELETE access until removal, preventing new incompatible handles
        // from turning a directory-lock failure into an unrecognized retry.
        #[cfg(windows)]
        let mut directory_guards=self.directories.iter().map(|path|directory_delete_guard(path))
            .collect::<Result<Vec<_>,_>>()?.into_iter();
        // Keep ownership markers until other files have been removed, so a
        // partial file-removal failure can still be recognized on a retry.
        let marker=|entry: &&Entry|entry.path.file_name().is_some_and(|name|name==".meowtion-initialized");
        for entry in self.files.iter().filter(|e|!marker(e)).chain(self.files.iter().filter(marker)) {
            plain(&entry.path)?;
            let meta=fs::metadata(&entry.path).map_err(|_|"Cannot inspect a file before deletion")?;
            if meta.len()!=entry.len || meta.modified().ok()!=Some(entry.modified) { return Err("Data changed during deletion. Some data may remain; no other folders will be touched.".into()); }
            if meta.permissions().readonly() {
                #[cfg(windows)] { let mut permissions=meta.permissions();permissions.set_readonly(false);fs::set_permissions(&entry.path,permissions).map_err(|_|"Cannot remove a read-only data file")?; }
            }
            fs::remove_file(&entry.path).map_err(|_|"Cannot remove a data file. Some data may remain; close other tools and retry.")?;
        }
        for directory in &self.directories {
            plain(directory)?;
            fs::remove_dir(directory).map_err(|_|"A data folder is not empty or still in use. Some data remains; no unrelated files were deleted.")?;
            // Release delete-pending children before removing their parents.
            #[cfg(windows)] drop(directory_guards.next());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture(tag:&str)->PathBuf {
        let root=std::env::temp_dir().join(format!("meowtion-remove-{}-{tag}",std::process::id()));
        fs::create_dir_all(root.join("data/notebook/pages")).unwrap();
        fs::create_dir_all(root.join("app")).unwrap();
        fs::write(root.join("data/notebook/.meowtion-initialized"),b"1\n").unwrap();
        fs::write(root.join("data/notebook/pages/Note.md"),b"generic fixture").unwrap();root
    }
    #[test]
    fn three_modes_are_distinct_and_failed_app_removal_preserves_data() {
        assert_eq!(OPTIONS.len(),3);
        for mode in [Choice::AppOnly,Choice::AppAndData,Choice::DataOnly] {
            let app=std::cell::Cell::new(0);let data=std::cell::Cell::new(0);
            run_actions(mode,||{app.set(1);Ok(())},||{data.set(1);Ok(())}).unwrap();
            assert_eq!(app.get()==1,mode.removes_app());assert_eq!(data.get()==1,mode.removes_data());
        }
        run_actions(Choice::AppAndData,||Err("cancelled".into()),||panic!("must preserve data")).unwrap_err();
    }
    #[test]
    fn only_recognized_data_is_removed_and_unexpected_files_refuse_preflight() {
        let root=fixture("bounded");let data=root.join("data");let app=root.join("app");
        fs::write(root.join("keep.txt"),b"outside").unwrap();fs::write(data.join("unrelated.txt"),b"keep").unwrap();
        assert!(DataPlan::prepare(&[data.clone()],&app,&[]).is_err());
        fs::remove_file(data.join("unrelated.txt")).unwrap();
        let plan=DataPlan::prepare(&[data.clone()],&app,&[]).unwrap();assert_eq!(plan.file_count(),2);
        plan.delete().unwrap();assert!(!data.exists());assert!(app.is_dir());assert!(root.join("keep.txt").exists());
    }
    #[test]
    #[cfg(windows)]
    fn equivalent_paths_guard_missing_children_and_allow_siblings() {
        let root = fixture("aliases");
        let data = root.join("data");
        let alias = root.join("data.");
        assert_eq!(alias.canonicalize().unwrap(), data.canonicalize().unwrap());
        let candidates = std::slice::from_ref(&data);
        let sibling = root.join("data-backup");
        let child = alias.join("missing").join("child");
        assert!(DataPlan::prepare(candidates, &child, &[]).is_err());
        assert!(DataPlan::prepare(candidates, &sibling, &[child]).is_err());
        assert!(DataPlan::prepare(candidates, &sibling, &[root.clone()]).is_ok());
        assert!(data.join("notebook/pages/Note.md").is_file());
    }
    #[test]
    fn changed_tree_app_overlap_and_protected_parents_are_never_deleted() {
        let root=fixture("changed");let data=root.join("data");let app=root.join("app");
        assert!(DataPlan::prepare(&[data.clone()],&data.join("app"),&[]).is_err());
        assert!(DataPlan::prepare(&[data.clone()],&app,&[data.join("protected")]).is_err());
        let plan=DataPlan::prepare(&[data.clone()],&app,&[]).unwrap();
        fs::write(data.join("notebook/new.md"),b"new").unwrap();assert!(plan.delete().is_err());
        assert!(data.join("notebook/pages/Note.md").exists());
        assert!(DataPlan::prepare(&[root],&app,&[]).is_err());
    }
    #[test]
    #[cfg(windows)]
    fn writable_data_file_refuses_deletion_without_touching_anything() {
        let root=fixture("writer");let file=root.join("data/notebook/pages/Note.md");
        let held=fs::OpenOptions::new().write(true).open(&file).unwrap();
        assert!(DataPlan::prepare(&[root.join("data")],&root.join("app"),&[]).is_err());
        assert!(file.exists());drop(held);
    }
    #[test]
    #[cfg(windows)]
    fn locked_directory_preserves_all_data_and_ownership_for_retry() {
        use std::os::windows::fs::OpenOptionsExt;
        let root=fixture("directory-lock");let data=root.join("data");let app=root.join("app");
        let held=fs::OpenOptions::new().read(true).share_mode(3).custom_flags(0x02000000)
            .open(data.join("notebook/pages")).unwrap();
        let plan=DataPlan::prepare(&[data.clone()],&app,&[]).unwrap();
        assert!(plan.delete().is_err());
        assert!(data.join("notebook/.meowtion-initialized").is_file(),"Directory-lock refusal must retain ownership for a retry");
        assert!(data.join("notebook/pages/Note.md").is_file(),"Directory-lock preflight must precede all deletion");
        drop(held);
        DataPlan::prepare(&[data.clone()],&app,&[]).unwrap().delete().unwrap();
        assert!(!data.exists());fs::remove_dir(&app).unwrap();fs::remove_dir(root).unwrap();
    }
    #[test]
    #[cfg(windows)]
    fn delete_shared_directory_handle_cannot_strand_an_unrecognized_tree() {
        use std::os::windows::fs::OpenOptionsExt;
        let root=fixture("directory-delete-sharing");let data=root.join("data");let app=root.join("app");
        let held=fs::OpenOptions::new().read(true).share_mode(7).custom_flags(0x02000000)
            .open(data.join("notebook/pages")).unwrap();
        let result=DataPlan::prepare(&[data.clone()],&app,&[]).unwrap().delete();
        assert!(result.is_ok() || data.join("notebook/.meowtion-initialized").is_file(),
            "A delete-sharing directory handle must allow complete removal or retain recognition for retry");
        drop(held);
        DataPlan::prepare(&[data.clone()],&app,&[]).unwrap().delete().unwrap();
        assert!(!data.exists());fs::remove_dir(&app).unwrap();fs::remove_dir(root).unwrap();
    }
    #[test]
    fn missing_marker_and_links_refuse_the_entire_plan_but_empty_bootstrap_roots_are_ignored() {
        let root=fixture("identity");let data=root.join("data");let app=root.join("app");
        let empty=root.join("empty");fs::create_dir(&empty).unwrap();
        let plan=DataPlan::prepare(&[data.clone(),empty.clone()],&app,&[]).unwrap();
        assert_eq!(plan.roots.len(),1);assert!(empty.is_dir());
        fs::remove_file(data.join("notebook/.meowtion-initialized")).unwrap();
        assert!(DataPlan::prepare(&[data.clone()],&app,&[]).is_err());
        assert!(data.join("notebook/pages/Note.md").exists());
        #[cfg(windows)] {
            fs::write(data.join("notebook/.meowtion-initialized"),b"1\n").unwrap();
            let outside=root.join("outside");fs::create_dir(&outside).unwrap();fs::write(outside.join("keep.txt"),b"outside").unwrap();
            use std::os::windows::process::CommandExt;
            let linked=std::process::Command::new("cmd.exe").args(["/d","/c","mklink","/J"]).arg(data.join("notebook").join("linked")).arg(&outside).creation_flags(0x08000000).output().unwrap();
            assert!(linked.status.success(),"Cannot create disposable junction: {}",String::from_utf8_lossy(&linked.stderr));
            assert!(DataPlan::prepare(&[data],&app,&[]).is_err());
            assert!(outside.join("keep.txt").exists());
        }
    }
}
