//! Public-edition storage is independent of the executable and other apps.
use std::{env, fs, path::{Path, PathBuf}};

pub fn test_profile() -> Option<PathBuf> {
    (env::var("NOTIONIFY_TEST_HIDDEN").as_deref() == Ok("1"))
        .then(|| env::var_os("NOTIONIFY_TEST_PROFILE").map(PathBuf::from))
        .flatten()
}

pub fn data_root() -> Result<PathBuf, String> {
    if test_profile().is_some() {
        return crate::data_location::selected_root()?.or_else(|| env::var_os("NOTIONIFY_TEST_DATA_ROOT").map(PathBuf::from))
            .ok_or("Missing test data root".into());
    }
    Ok(crate::data_location::selected_root()?.unwrap_or(default_root()?))
}

pub fn default_root() -> Result<PathBuf, String> {
    let base = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or("Windows Local AppData is unavailable")?;
    Ok(base.join("Meowtion"))
}

pub fn provider_config_path() -> Result<PathBuf, String> {
    if let Some(profile) = test_profile().filter(|_| env::var_os("NOTIONIFY_TEST_DATA_ROOT").is_none()) {
        return Ok(profile.join(".config/opencode/opencode.json"));
    }
    Ok(data_root()?.join("config/opencode.json"))
}

pub fn locations(base: &Path) -> Result<(PathBuf, PathBuf, PathBuf), String> {
    if test_profile().is_some() && env::var_os("NOTIONIFY_TEST_DATA_ROOT").is_none() {
        let home = env::var_os("NOTIONIFY_HOME").map(PathBuf::from).unwrap_or_else(|| base.into());
        let runtime = env::var_os("NOTIONIFY_DATA").map(PathBuf::from).ok_or("Missing test data path")?;
        let vault = env::var_os("NOTIONIFY_VAULT").map(PathBuf::from).ok_or("Missing test notebook path")?;
        return Ok((home, runtime, vault));
    }
    let data = data_root()?;
    if crate::data_location::selected_root()?.is_some() && !data.is_dir() {
        return Err("The selected data folder is unavailable. Reconnect its drive or restore the folder before opening Meowtion. No empty replacement notebook was created.".into());
    }
    let home = if test_profile().is_some() { env::var_os("NOTIONIFY_HOME").map(PathBuf::from).unwrap_or_else(||base.into()) } else { base.into() };
    Ok((home, data.join("desktop"), data.join("notebook")))
}

pub fn initialize(runtime: &Path, vault: &Path) -> Result<(), String> {
    fs::create_dir_all(runtime).map_err(|_| "Cannot create the Meowtion profile")?;
    if test_profile().is_some() && env::var("NOTIONIFY_TEST_INIT").as_deref() != Ok("1") {
        return Ok(());
    }
    let config = provider_config_path()?;
    fs::create_dir_all(config.parent().ok_or("Invalid config path")?)
        .map_err(|_| "Cannot create Meowtion settings")?;
    fs::create_dir_all(vault.join("pages")).map_err(|_| "Cannot create the notebook")?;
    fs::create_dir_all(vault.join("assets")).map_err(|_| "Cannot create notebook attachments")?;
    if !vault.join(".meowtion-initialized").exists() {
        create_once(&vault.join("pages/Welcome.md"), include_bytes!("../resources/Welcome.md"))?;
        create_once(&vault.join("AGENTS.md"), include_bytes!("../resources/AGENTS.md"))?;
        create_once(&vault.join(".meowtion-initialized"), b"1\n")?;
    }
    Ok(())
}

fn create_once(path: &Path, content: &[u8]) -> Result<(), String> {
    use std::io::Write;
    match fs::OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => file.write_all(content).map_err(|_| "Cannot initialize the notebook".into()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(()),
        Err(_) => Err("Cannot initialize the notebook".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn starter_documents_are_generic_and_credentials_are_not_seeded() {
        let welcome = include_str!("../resources/Welcome.md");
        let instructions = include_str!("../resources/AGENTS.md");
        assert!(welcome.contains("Welcome to Meowtion"));
        assert!(instructions.contains("## Use evidence, not previews"));
        assert!(instructions.contains("## Local format and app boundaries"));
        assert!(instructions.contains("unless the user configured the MCP for this"));
        assert!(!welcome.contains("apiKey"));
        assert!(!instructions.contains("apiKey"));
    }

    #[test]
    fn initialization_never_overwrites_existing_content() {
        let root = env::temp_dir().join(format!("meowtion-create-once-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let target = root.join("note.md");
        create_once(&target, b"original").unwrap();
        create_once(&target, b"replacement").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"original");
        fs::remove_file(target).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
