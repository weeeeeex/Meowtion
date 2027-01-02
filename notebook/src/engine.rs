//! Optional, pinned AI runtime kept in user data, outside the update payload.
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
};
const URL: &str =
    "https://github.com/anomalyco/opencode/releases/download/v2.6.7/opencode-windows-x64.zip";
const SHA: &str = "f0714eb89b2dc8390b75f1a739f7ac6bd1a873b046db6673672dd9d8d939f1c2";
const LIMIT: usize = 512 * 1024 * 1024;
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
pub fn path(runtime: &Path) -> PathBuf {
    runtime.join("ai-engine/opencode.exe")
}
fn plain(path: &Path) -> Result<(), String> {
    for part in path.ancestors() {
        if let Ok(m) = fs::symlink_metadata(part) {
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if m.file_attributes() & 0x400 != 0 {
                    return Err("AI engine location cannot be a link or junction".into());
                }
            }
            if m.file_type().is_symlink() {
                return Err("AI engine location cannot be a link".into());
            }
        }
    }
    Ok(())
}
pub fn status(runtime: &Path) -> Value {
    let file = path(runtime);
    let installed = plain(&file).is_ok() && file.is_file();
    json!({"installed":installed,"version":"2.6.7","bytes":if installed {fs::metadata(&file).map(|m|m.len()).unwrap_or(0)}else{0}})
}
pub fn executable(runtime: &Path) -> Result<PathBuf, String> {
    let file = path(runtime);
    plain(&file)?;
    if !file.is_file() {
        return Err("Download the AI engine in Settings → AI to enable chat.".into());
    }
    Ok(file)
}
pub async fn install(runtime: &Path) -> Result<Value, String> {
    let _lock = INSTALL
        .try_lock()
        .map_err(|_| "An AI engine download is already running.")?;
    if status(runtime)["installed"] == true {
        return Ok(status(runtime));
    }
    let dest = path(runtime);
    plain(&dest)?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .build()
        .map_err(|_| "Cannot prepare AI download")?;
    let mut response = client
        .get(URL)
        .send()
        .await
        .map_err(|_| "AI engine download failed. Check your connection and retry.")?
        .error_for_status()
        .map_err(|_| "The AI engine download is unavailable. Retry later.")?;
    if response.content_length().is_some_and(|n| n > LIMIT as u64) {
        return Err("AI engine download is too large".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "AI engine download was interrupted. Retry.")?
    {
        if bytes.len() + chunk.len() > LIMIT {
            return Err("AI engine download is too large".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if format!("{:x}", Sha256::digest(&bytes)) != SHA {
        return Err("AI engine checksum did not match. Nothing was installed.".into());
    }
    let mut zip =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "Invalid AI engine archive")?;
    let mut found = None;
    for i in 0..zip.len() {
        let f = zip.by_index(i).map_err(|_| "Invalid engine entry")?;
        if f.name().rsplit('/').next() == Some("opencode.exe") && !f.is_dir() && !f.is_symlink() {
            if found.replace(i).is_some() {
                return Err("Ambiguous engine archive".into());
            }
        }
    }
    let mut entry = zip
        .by_index(found.ok_or("AI executable missing")?)
        .map_err(|_| "Cannot read AI engine")?;
    if entry.size() > LIMIT as u64 {
        return Err("AI engine is too large".into());
    }
    let mut program = Vec::new();
    entry
        .by_ref()
        .take(LIMIT as u64 + 1)
        .read_to_end(&mut program)
        .map_err(|_| "Cannot extract AI engine")?;
    if program.len() > LIMIT || !program.starts_with(b"MZ") {
        return Err("Invalid AI executable".into());
    }
    fs::create_dir_all(dest.parent().unwrap()).map_err(|_| "Cannot create AI engine folder")?;
    plain(&dest)?;
    let temp = dest.with_extension(format!(
        "download-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let result = (|| {
        let mut f = fs::File::create_new(&temp).map_err(|_| "Cannot stage AI engine")?;
        f.write_all(&program)
            .and_then(|_| f.sync_all())
            .map_err(|_| "Cannot save AI engine")?;
        drop(f);
        fs::rename(&temp, &dest).map_err(|_| "Cannot install AI engine")
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result?;
    Ok(status(runtime))
}
pub async fn remove(runtime: &Path) -> Result<Value, String> {
    let _lock = INSTALL
        .try_lock()
        .map_err(|_| "Wait for the engine download to finish.")?;
    let file = path(runtime);
    plain(&file)?;
    if file.try_exists().map_err(|_| "Cannot access AI engine")? {
        let mut removed = false;
        for _ in 0..30 {
            match fs::remove_file(&file) {
                Ok(()) => {
                    removed = true;
                    break;
                }
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    removed = true;
                    break;
                }
                Err(_) => tokio::time::sleep(std::time::Duration::from_millis(100)).await,
            }
        }
        if !removed {
            return Err(
                "The AI engine is still in use. Close and reopen Meowtion, then retry.".into(),
            );
        }
    }
    Ok(status(runtime))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Downloads the pinned official engine into a disposable fixture"]
    async fn official_engine_download_verifies_reuses_and_removes(){
        let root=std::env::temp_dir().join(format!("meowtion-engine-download-{}",std::process::id()));
        let result=install(&root).await;
        assert!(result.is_ok(),"Engine installation failed: {result:?}");
        assert_eq!(result.unwrap()["installed"],true);
        let initial=fs::metadata(path(&root)).unwrap().len();
        assert!(initial>1024*1024);
        assert_eq!(install(&root).await.unwrap()["bytes"],initial);
        assert_eq!(remove(&root).await.unwrap()["installed"],false);
        fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn installed_engine_is_reused_and_removal_keeps_other_data() {
        let root = std::env::temp_dir().join(format!(
            "meowtion-engine-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(path(&root).parent().unwrap()).unwrap();
        fs::write(root.join("keep.txt"), "notes and settings sentinel").unwrap();
        assert_eq!(status(&root)["installed"], false);
        fs::write(path(&root), b"MZ fixture; never executed").unwrap();
        assert_eq!(install(&root).await.unwrap()["installed"], true);
        assert_eq!(
            fs::read(path(&root)).unwrap(),
            b"MZ fixture; never executed"
        );
        assert_eq!(remove(&root).await.unwrap()["installed"], false);
        assert_eq!(
            fs::read_to_string(root.join("keep.txt")).unwrap(),
            "notes and settings sentinel"
        );
        fs::remove_dir_all(root).unwrap();
    }
}
