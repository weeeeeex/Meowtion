//! Standalone headless check of the existing native seed seam. No real profile.
//! Compile with rustc --test qa/welcomeSeed.rs; pass --test-threads=1.
#![allow(dead_code)]

use std::{env, fs, path::PathBuf};

mod data_location {
    pub fn selected_root() -> Result<Option<std::path::PathBuf>, String> { Ok(None) }
}
#[path = "../src/profile.rs"]
mod profile;

#[test]
fn welcome_seed_is_fresh_only_and_existing_notes_stay_byte_identical() {
    let root = PathBuf::from(env::var_os("MEOWTION_QA_OUTPUT").expect("Set MEOWTION_QA_OUTPUT to a task-local QA folder"))
        .join(format!("welcome-seed-{}", std::process::id()));
    fs::create_dir_all(&root).unwrap();
    env::set_var("NOTIONIFY_TEST_HIDDEN", "1");
    env::set_var("NOTIONIFY_TEST_PROFILE", root.join("profile"));
    env::set_var("NOTIONIFY_TEST_DATA_ROOT", root.join("data"));
    env::set_var("NOTIONIFY_TEST_INIT", "1");

    let fresh = root.join("fresh");
    profile::initialize(&root.join("runtime-fresh"), &fresh).unwrap();
    let seeded = fs::read_to_string(fresh.join("pages/Welcome.md")).unwrap();
    assert_eq!(fs::read(fresh.join("AGENTS.md")).unwrap(), include_bytes!("../resources/AGENTS.md"));
    assert_eq!(seeded, include_str!("../resources/Welcome.md"));
    assert!(seeded.contains("[Import your notes](#meowtion-settings-import)"));
    assert_eq!(seeded.matches("# Welcome to Meowtion").count(), 1);

    let custom = b"# My own Welcome\r\n\r\nKeep my notes, icons and formatting.\r\n";
    fs::write(fresh.join("pages/Welcome.md"), custom).unwrap();
    profile::initialize(&root.join("runtime-fresh"), &fresh).unwrap();
    assert_eq!(fs::read(fresh.join("pages/Welcome.md")).unwrap(), custom);

    // A pre-marker notebook must also keep its pre-existing Welcome intact.
    let old = root.join("existing");
    fs::create_dir_all(old.join("pages")).unwrap();
    fs::write(old.join("pages/Welcome.md"), custom).unwrap();
    fs::write(old.join("AGENTS.md"), b"Existing notebook instructions\n").unwrap();
    profile::initialize(&root.join("runtime-existing"), &old).unwrap();
    assert_eq!(fs::read(old.join("pages/Welcome.md")).unwrap(), custom);
    assert_eq!(fs::read(old.join("AGENTS.md")).unwrap(), b"Existing notebook instructions\n");

    // Removing Welcome in an initialized notebook must not resurrect it on update.
    fs::remove_file(fresh.join("pages/Welcome.md")).unwrap();
    profile::initialize(&root.join("runtime-fresh"), &fresh).unwrap();
    assert!(!fresh.join("pages/Welcome.md").exists());

    // Only the disposable directory created above is removed.
    fs::remove_dir_all(root).unwrap();
}
