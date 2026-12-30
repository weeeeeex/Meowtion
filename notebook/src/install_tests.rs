//! Windows filesystem, ZIP, Shell link and failure recovery tests. The
//! registration here exists only in memory. Never launch a packaged program.
use super::*;
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
    io::Write,
};
use store::{APPS, KEY};

#[derive(Default)]
struct Memory {
    values: RefCell<BTreeMap<(String, String), String>>,
    fail_once: Cell<bool>,
}
impl Registry for Memory {
    fn read(&self, key: &str, name: &str) -> Result<Option<String>> {
        Ok(self
            .values
            .borrow()
            .get(&(key.into(), name.into()))
            .cloned())
    }
    fn set(&self, key: &str, name: &str, value: Option<&str>, dword: bool) -> Result<()> {
        assert!(matches!(key, KEY | APPS));
        assert_eq!(dword, matches!(name, "NoModify" | "NoRepair"));
        if name == "DisplayIcon" && self.fail_once.replace(false) {
            return Err("simulated registration failure".into());
        }
        let key = (key.to_string(), name.to_string());
        if let Some(v) = value {
            self.values.borrow_mut().insert(key, v.into());
        } else {
            self.values.borrow_mut().remove(&key);
        }
        Ok(())
    }
}
struct Fixture {
    root: PathBuf,
    db: Memory,
    app: PathBuf,
}
impl Fixture {
    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "meowtion-setup-{label}-{}-{}",
            std::process::id(),
            identifier()
        ));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("control")).unwrap();
        fs::create_dir(root.join("notebook")).unwrap();
        fs::write(root.join("notebook/sentinel.txt"), "preserve").unwrap();
        Self {
            app: root.join("App with spaces 猫"),
            root,
            db: Memory::default(),
        }
    }
    fn context(&self) -> Context<'_> {
        Context {
            registry: &self.db,
            control: self.root.join("control"),
            menu: self.root.join("menu"),
            data: self.root.join("notebook"),
            default_data: self.root.join("default"),
        }
    }
    fn package(&self, tag: &str) -> fs::File {
        let path = self.root.join(format!("{tag}-{}.zip", identifier()));
        let mut zip = zip::ZipWriter::new(fs::File::create_new(&path).unwrap());
        let mut list = Vec::new();
        let options = zip::write::SimpleFileOptions::default();
        for name in [
            "LICENSE",
            "Meowtion.exe",
            "Uninstall Meowtion.exe",
            "tools/opencode/opencode.exe",
            "docs/UNINSTALL.md",
            "licenses/example/LICENSE",
        ] {
            zip.start_file(name, options).unwrap();
            zip.write_all(tag.as_bytes()).unwrap();
            list.push(serde_json::json!({"path":name,"bytes":tag.len(),"sha256":files::digest(tag.as_bytes()).unwrap()}));
        }
        zip.start_file("FILES.json", options).unwrap();
        serde_json::to_writer(&mut zip, &list).unwrap();
        drop(zip.finish().unwrap());
        fs::File::open(path).unwrap()
    }
    fn install(&self, version: &str) -> Result<()> {
        let ctx = self.context();
        ctx.install(
            self.db.checked()?,
            &self.app,
            &ctx.data,
            version,
            self.package(version),
            |_| {},
        )
    }
    fn verify(&self, version: &str) {
        let state = self.db.checked().unwrap().unwrap();
        assert_eq!(state.version, version);
        assert_eq!(state.app, self.app);
        assert_eq!(
            fs::read_to_string(self.app.join("Meowtion.exe")).unwrap(),
            version
        );
        assert_eq!(
            self.db.read(APPS, "UninstallString").unwrap().unwrap(),
            format!("\"{}\"", self.app.join(files::PROGRAMS[1]).display())
        );
        assert!(!self.context().pending().unwrap());
        files::verify(&self.app, &state.manifest).unwrap();
        for i in 0..2 {
            let link = store::link(&self.context().menu, i);
            assert_eq!(
                files::digest(files::locked(&link).unwrap()).unwrap(),
                state.links[i]
            );
            assert_eq!(fs::read(link).unwrap()[..4], [76, 0, 0, 0]);
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        if !std::thread::panicking() {
            assert_eq!(
                fs::read(self.root.join("notebook/sentinel.txt")).unwrap(),
                b"preserve"
            );
            fs::remove_dir_all(&self.root).unwrap();
        }
    }
}
#[test]
fn per_user_install_upgrade_downgrade_and_app_only_removal() {
    let f = Fixture::new("lifecycle");
    fs::create_dir(&f.app).unwrap();
    f.install("0.2.9").unwrap();
    f.verify("0.2.9");
    assert!(f.install("0.2.9").is_err());
    assert!(f.install("0.2.8").is_err());
    f.verify("0.2.9");
    f.install(crate::VERSION).unwrap();
    f.verify(crate::VERSION);
    assert!(f.install("0.2.9").is_err());
    f.context()
        .remove(f.db.checked().unwrap().unwrap())
        .unwrap();
    assert!(!f.app.exists());
    assert!(f.db.values.borrow().is_empty());
    assert!(!f.context().menu.exists());
}
#[test]
fn legacy_and_unrelated_files_refuse_changes() {
    let f = Fixture::new("legacy");
    f.db.set(KEY, "ProductCode", Some("old"), false).unwrap();
    assert_eq!(f.install("0.2.9").unwrap_err(), store::LEGACY);
    assert!(!f.app.exists());
    f.db.set(KEY, "ProductCode", None, false).unwrap();
    fs::create_dir(&f.app).unwrap();
    let extra = f.app.join("personal.txt");
    fs::write(&extra, b"keep").unwrap();
    assert!(f.install("0.2.9").is_err());
    assert_eq!(fs::read(&extra).unwrap(), b"keep");
    fs::remove_file(&extra).unwrap();
    f.install("0.2.9").unwrap();
    fs::write(&extra, b"keep").unwrap();
    assert!(f.install("0.2.10").is_err());
    assert!(
        f.context()
            .remove(f.db.checked().unwrap().unwrap())
            .is_err()
    );
    assert_eq!(fs::read(&extra).unwrap(), b"keep");
    fs::remove_file(&extra).unwrap();
    f.verify("0.2.9");
    fs::write(f.app.join("LICENSE"), b"edited").unwrap();
    assert!(f.install("0.2.10").is_err());
    assert_eq!(fs::read(f.app.join("LICENSE")).unwrap(), b"edited");
}
#[test]
fn registration_failures_roll_back_install_upgrade_and_removal() {
    let f = Fixture::new("rollback");
    f.db.fail_once.set(true);
    assert!(f.install("0.2.9").is_err());
    assert!(!f.app.exists());
    assert!(!f.context().menu.exists());
    assert!(f.db.values.borrow().is_empty());
    f.install("0.2.9").unwrap();
    f.db.fail_once.set(true);
    assert!(f.install("0.2.10").is_err());
    f.verify("0.2.9");
    f.db.fail_once.set(true);
    assert!(
        f.context()
            .remove(f.db.checked().unwrap().unwrap())
            .is_err()
    );
    f.verify("0.2.9");
}
#[test]
fn interrupted_swaps_recover_on_either_side_of_commit() {
    for step in 0..3 {
        let f = Fixture::new("recovery");
        f.install("0.2.9").unwrap();
        let ctx = f.context();
        let old = f.db.checked().unwrap().unwrap();
        let id = identifier();
        let base = work(&f.app, id).unwrap();
        fs::create_dir(&base).unwrap();
        let pending = base.join("pending");
        let manifest = files::extract(f.package("0.2.10"), &pending, &|_| {}).unwrap();
        let next = Installed {
            version: "0.2.10".into(),
            manifest,
            ..old.clone()
        };
        let tx = Change {
            old: Some(old),
            next: Some(next.clone()),
            was_empty: false,
            id,
        };
        files::create(&ctx.journal(), &serde_json::to_vec(&tx).unwrap()).unwrap();
        fs::rename(&f.app, base.join("previous")).unwrap();
        if step >= 1 {
            fs::rename(&pending, &f.app).unwrap();
        }
        if step == 2 {
            f.db.register(Some(&next)).unwrap();
        }
        ctx.recover().unwrap();
        ctx.recover().unwrap();
        f.verify(if step == 2 { "0.2.10" } else { "0.2.9" });
        assert!(!base.exists());
    }
}
#[test]
fn refuses_internal_data_and_preserves_conflicting_shortcuts() {
    let f = Fixture::new("separation");
    let ctx = f.context();
    assert!(
        ctx.install(
            None,
            &f.app,
            &f.app.join("sub"),
            "0.2.9",
            f.package("test"),
            |_| {}
        )
        .is_err()
    );
    fs::create_dir(&ctx.menu).unwrap();
    let path = store::link(&ctx.menu, 0);
    fs::write(&path, "user").unwrap();
    assert!(f.install("0.2.9").is_err());
    assert_eq!(fs::read_to_string(path).unwrap(), "user");
    assert!(!f.app.exists());
}
#[test]
fn locked_file_and_changed_manifest_stop_update() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = Fixture::new("locked");
    f.install("0.2.9").unwrap();
    let locked = fs::OpenOptions::new()
        .write(true)
        .share_mode(0)
        .open(f.app.join("LICENSE"))
        .unwrap();
    assert!(f.install("0.2.10").is_err());
    drop(locked);
    f.verify("0.2.9");
    fs::write(f.app.join(files::MANIFEST), "[]").unwrap();
    assert!(f.install("0.2.10").is_err());
    assert!(f.app.join("Meowtion.exe").exists());
}
#[test]
fn final_exe_payload_round_trip() {
    let Some(path) = std::env::var_os("MEOWTION_TEST_EXE") else {
        return;
    };
    let f = Fixture::new("full");
    let ctx = f.context();
    if let Some(previous) = std::env::var_os("MEOWTION_TEST_PREVIOUS") {
        let file = crate::setup_identity::verify(Path::new(&previous), "0.2.9").unwrap();
        ctx.install(None, &f.app, &ctx.data, "0.2.9", file, |_| {})
            .unwrap();
        let old = f.db.checked().unwrap().unwrap();
        files::verify(&f.app, &old.manifest).unwrap();
        assert_eq!(old.version, "0.2.9");
    }
    let previous = f.db.checked().unwrap();
    let file = crate::setup_identity::verify(Path::new(&path), crate::VERSION).unwrap();
    ctx.install(
        previous.clone(),
        &f.app,
        &ctx.data,
        crate::VERSION,
        file,
        |_| {},
    )
    .unwrap();
    let current = f.db.checked().unwrap().unwrap();
    assert_eq!(current.version, crate::VERSION);
    if let Some(old) = previous {
        assert_eq!(current.app, old.app);
        assert_eq!(current.initial, old.initial);
        assert_eq!(current.links, old.links);
    }
    files::verify(&f.app, &current.manifest).unwrap();
    assert!(
        f.app
            .join("tools/opencode/opencode.exe")
            .metadata()
            .unwrap()
            .len()
            > 100_000_000
    );
    if let Some(next) = std::env::var_os("MEOWTION_TEST_FORWARD") {
        let file = crate::setup_identity::verify(Path::new(&next), "1.0.1").unwrap();
        ctx.install(Some(current), &f.app, &ctx.data, "1.0.1", file, |_| {})
            .unwrap();
        assert_eq!(f.db.checked().unwrap().unwrap().version, "1.0.1");
    }
    ctx.remove(f.db.checked().unwrap().unwrap()).unwrap();
    assert!(!f.app.exists());
    assert!(f.db.values.borrow().is_empty());
}
