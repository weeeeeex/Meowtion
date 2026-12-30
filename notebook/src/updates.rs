//! Windows release channel. No URLs, filenames or executables come from IPC.
use reqwest::{Client, Url, redirect};
use semver::Version;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    os::windows::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::Duration,
};

// Only the publisher can override the channel at compile time.
const DEFAULT_RELEASES: &str = "https://github.com/weeeeeex/Meowtion/releases";
const RELEASES: &str = match option_env!("MEOWTION_RELEASES_URL") {
    Some(url) => url,
    None => DEFAULT_RELEASES,
};
const LIMIT: u64 = 512 * 1024 * 1024;
const CHECK: &str = "Could not check GitHub Releases. Try again later.";
const DOWNLOAD: &str = "Download interrupted. Try downloading the update again.";
const INVALID: &str = "This update could not be verified. Nothing was installed.";
const VERSION: &str = env!("CARGO_PKG_VERSION");

fn repository(link: &str) -> Option<&str> {
    let repo = link
        .strip_prefix("https://github.com/")?
        .trim_end_matches('/')
        .strip_suffix("/releases")?;
    let (owner, name) = repo.split_once('/')?;
    [owner, name]
        .iter()
        .all(|s| {
            !matches!(*s, "" | "." | "..")
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        })
        .then_some(repo)
}

pub fn open_releases() -> Result<(), String> {
    if crate::profile::test_profile().is_some() {
        return Err("External links disabled in tests".into());
    }
    if repository(RELEASES).is_none() {
        return Err(CHECK.into());
    }
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let link: Vec<u16> = RELEASES.encode_utf16().chain([0]).collect();
    let null = std::ptr::null();
    let result = unsafe { ShellExecuteW(std::ptr::null_mut(), null, link.as_ptr(), null, null, 1) };
    if result as isize <= 32 {
        return Err("Could not open the default browser.".into());
    }
    Ok(())
}

fn client() -> Result<Client, String> {
    Client::builder()
        .https_only(true)
        .user_agent(concat!("Meowtion/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(12))
        .timeout(Duration::from_secs(900))
        .redirect(redirect::Policy::custom(|entry| {
            let url = entry.url();
            if entry.previous().len() < 5
                && url.scheme() == "https"
                && url.port().is_none()
                && matches!(
                    url.host_str(),
                    Some(
                        "github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                    )
                )
            {
                entry.follow()
            } else {
                entry.stop()
            }
        }))
        .build()
        .map_err(|_| CHECK.into())
}

#[derive(Debug, Clone)]
struct Release {
    version: String,
    url: Url,
    digest: String,
    size: u64,
}

fn parse(repo: &str, data: &Value) -> Result<Option<Release>, String> {
    if data["draft"] != false || data["prerelease"] != false {
        return Err(CHECK.into());
    }
    let tag = data["tag_name"].as_str().ok_or(CHECK)?;
    let version = Version::parse(tag.strip_prefix('v').unwrap_or(tag)).map_err(|_| CHECK)?;
    if !version.pre.is_empty() || !version.build.is_empty() {
        return Err(CHECK.into());
    }
    if version <= Version::parse(VERSION).map_err(|_| CHECK)? {
        return Ok(None);
    }
    let name = format!("Meowtion-{version}-x64.exe");
    let asset = data["assets"]
        .as_array()
        .and_then(|items| items.iter().find(|a| a["name"] == name))
        .ok_or("This release has no Windows x64 installer yet.")?;
    let url = format!("https://github.com/{repo}/releases/download/{tag}/{name}");
    if asset["browser_download_url"] != url {
        return Err(INVALID.into());
    }
    let size = asset["size"]
        .as_u64()
        .filter(|n| (1..=LIMIT).contains(n))
        .ok_or(INVALID)?;
    let digest = asset["digest"]
        .as_str()
        .and_then(|s| s.strip_prefix("sha256:"))
        .filter(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        .ok_or(INVALID)?;
    Ok(Some(Release {
        version: version.to_string(),
        url: Url::parse(&url).map_err(|_| INVALID)?,
        size,
        digest: digest.to_ascii_lowercase(),
    }))
}

#[derive(Default)]
pub struct Updates {
    offer: Option<Release>,
    ready: Option<PathBuf>,
}
impl Updates {
    pub async fn check(&mut self) -> Result<Value, String> {
        self.ready = None;
        self.offer = None;
        let Some(repo) = repository(RELEASES) else {
            return Ok(json!({"status":"unconfigured"}));
        };
        if crate::profile::test_profile().is_some() {
            return Ok(json!({"status":"unconfigured"}));
        }
        let mut response = client()?
            .get(format!(
                "https://api.github.com/repos/{repo}/releases/latest"
            ))
            .timeout(Duration::from_secs(25))
            .send()
            .await
            .map_err(|_| CHECK)?;
        // GitHub masks private repositories and missing stable releases with the same status.
        if response.status() == reqwest::StatusCode::NOT_FOUND {
            return Err("No public release found. The repository may be private or have no stable releases yet.".into());
        }
        if !response.status().is_success() {
            return Err(CHECK.into());
        }
        let mut body = Vec::new();
        while let Some(bytes) = response.chunk().await.map_err(|_| CHECK)? {
            if body.len() + bytes.len() > 2 * 1024 * 1024 {
                return Err(CHECK.into());
            }
            body.extend_from_slice(&bytes);
        }
        let offer = parse(repo, &serde_json::from_slice(&body).map_err(|_| CHECK)?)?;
        self.offer = offer;
        Ok(match &self.offer {
            Some(r) => json!({"status":"available","version":r.version,"size":r.size}),
            None => json!({"status":"current"}),
        })
    }

    pub async fn download(&mut self, progress: tauri::ipc::Channel<u64>) -> Result<(), String> {
        let release = self.offer.as_ref().ok_or("Check for updates first.")?;
        let location = crate::data_location::control_root()?.join("Updates");
        crate::data_location::unlinked(&location)?;
        fs::create_dir_all(&location).map_err(|_| DOWNLOAD)?;
        let target = location.join(format!("Meowtion-{}-x64.exe", release.version));
        crate::data_location::unlinked(&target)?;
        if !matches_hash(&target, release) {
            let client = client()?;
            let temp = location.join(format!("{}.{}.part", release.version, std::process::id()));
            let file = fs::File::create_new(&temp).map_err(|_| DOWNLOAD)?;
            let result = transfer(client, release, file, |n| {
                let _ = progress.send(n);
            })
            .await
            .and_then(|_| fs::rename(&temp, &target).map_err(|_| DOWNLOAD.to_owned()));
            if result.is_err() {
                let _ = fs::remove_file(temp);
            }
            result?;
        }
        if !matches_product(&target, &release.version) {
            return Err(INVALID.into());
        }
        self.ready = Some(target);
        Ok(())
    }

    pub fn install(&self) -> Result<(), String> {
        let (Some(target), Some(release)) = (&self.ready, &self.offer) else {
            return Err(INVALID.into());
        };
        crate::data_location::unlinked(target)?;
        // Deny writes and renames through the verification and process launch.
        let _guard = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(target)
            .map_err(|_| INVALID)?;
        if crate::profile::test_profile().is_some()
            || !matches_hash(target, release)
            || !matches_product(target, &release.version)
        {
            return Err(INVALID.into());
        }
        std::process::Command::new(target)
            .arg("--update")
            .spawn()
            .map_err(|_| "Could not start Meowtion Setup.")?;
        Ok(())
    }
}

async fn transfer(
    client: Client,
    release: &Release,
    mut file: fs::File,
    progress: impl Fn(u64),
) -> Result<(), String> {
    let mut response = client
        .get(release.url.clone())
        .send()
        .await
        .map_err(|_| DOWNLOAD)?;
    if response.status() != reqwest::StatusCode::OK
        || response.content_length().is_some_and(|n| n != release.size)
    {
        return Err(DOWNLOAD.into());
    }
    let mut hash = Sha256::new();
    let mut count = 0;
    let mut sent = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| DOWNLOAD)? {
        count += chunk.len() as u64;
        if count > release.size {
            return Err(INVALID.into());
        }
        file.write_all(&chunk).map_err(|_| DOWNLOAD)?;
        hash.update(&chunk);
        if count - sent >= 512 * 1024 || count == release.size {
            progress(count);
            sent = count;
        }
    }
    if count != release.size || format!("{:x}", hash.finalize()) != release.digest {
        return Err(INVALID.into());
    }
    file.sync_all().map_err(|_| DOWNLOAD.into())
}

fn matches_hash(path: &Path, release: &Release) -> bool {
    let Ok(mut file) = fs::OpenOptions::new().read(true).share_mode(1).open(path) else {
        return false;
    };
    if !file.metadata().is_ok_and(|m| m.len() == release.size) {
        return false;
    }
    let mut hash = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        match file.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => hash.update(&buf[..n]),
            Err(_) => return false,
        }
    }
    format!("{:x}", hash.finalize()) == release.digest
}

fn matches_product(path: &Path, version: &str) -> bool {
    crate::setup_identity::verify(path, version).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn package_identity_is_read_only_and_version_bound() {
        if let Some(path) = std::env::var_os("MEOWTION_TEST_EXE") {
            assert!(matches_product(Path::new(&path), VERSION));
            assert!(!matches_product(Path::new(&path), "0.0.0"));
        }
        assert!(!matches_product(Path::new("resources/Welcome.md"), VERSION));
    }
    #[test]
    fn trusted_repository_and_stable_newer_installer_only() {
        assert_eq!(repository(DEFAULT_RELEASES), Some("weeeeeex/Meowtion"));
        assert!(repository("https://example.com").is_none());
        assert!(repository("https://github.com/owner/../releases").is_none());
        assert_eq!(
            repository("https://github.com/acme/app/releases"),
            Some("acme/app")
        );
        let mut next = Version::parse(VERSION).unwrap();
        next.patch += 1;
        let name = format!("Meowtion-{next}-x64.exe");
        let mut data = json!({
            "draft": false, "prerelease": false, "tag_name": format!("v{next}"),
            "assets": [{
                "name": name, "size": 12, "digest": format!("sha256:{}", "a".repeat(64)),
                "browser_download_url": format!("https://github.com/acme/app/releases/download/v{next}/{name}")
            }]
        });
        assert_eq!(parse("acme/app", &data).unwrap().unwrap().version, next.to_string());
        assert!(parse("other/repo", &data).is_err());
        data["assets"][0]["digest"] = Value::Null;
        assert!(parse("acme/app", &data).is_err());
        data["tag_name"] = json!(VERSION);
        assert!(parse("acme/app", &data).unwrap().is_none());
        data["tag_name"] = json!("v0.2.6");
        assert!(parse("acme/app", &data).unwrap().is_none());
        data["tag_name"] = json!("v8.0.0-beta");
        assert!(parse("acme/app", &data).is_err());
    }
    #[tokio::test]
    async fn loopback_stream_verifies_every_byte_before_completion() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let body = vec![23u8; 1_234_567];
        let digest = format!("{:x}", Sha256::digest(&body));
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut release = Release {
            version: "test".into(),
            digest,
            size: body.len() as u64,
            url: Url::parse(&format!("http://{}/fixture", server.local_addr().unwrap())).unwrap(),
        };
        tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = server.accept().await.unwrap();
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf).await;
                stream
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                stream.write_all(&body).await.unwrap();
            }
        });
        let path =
            std::env::temp_dir().join(format!("meowtion-transfer-{}.tmp", std::process::id()));
        for valid in [true, false] {
            let progress = std::cell::Cell::new(0);
            let result = transfer(
                Client::builder().no_proxy().build().unwrap(),
                &release,
                fs::File::create_new(&path).unwrap(),
                |n| progress.set(n),
            )
            .await;
            assert_eq!(result.is_ok(), valid);
            assert_eq!(matches_hash(&path, &release), valid);
            assert_eq!(progress.get(), release.size);
            fs::remove_file(&path).unwrap();
            release.digest = "0".repeat(64);
        }
    }
}
