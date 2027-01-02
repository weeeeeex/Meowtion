use super::*;
use std::collections::HashSet;
use std::io::{Cursor, Read};

const MB: usize = 1024 * 1024;
const MAX_FILES: usize = 10000;

// A preview keeps the selected bytes in host memory. Archive names are only
// metadata: no entry is ever extracted at a path supplied by the archive.
#[derive(Default)]
pub struct Archive {
    session: String,
    blobs: Vec<Vec<u8>>,
    total: usize,
    text: usize,
}

fn existing_ids(vault: &Vault, rows: &[PageNode], ids: &mut Vec<String>) {
    for node in rows {
        if let Some(raw) = page_header(vault, &node.file) {
            if let Some(id) = split(&raw)
                .0
                .lines()
                .find_map(|line| line.strip_prefix("notion_id:"))
            {
                ids.push(id.trim().trim_matches('"').replace('-', "").to_lowercase());
            }
        }
        existing_ids(vault, &node.children, ids);
    }
}

pub fn info(vault: &Vault) -> Result<Value, String> {
    let _lock = STORE.lock().map_err(|_| "Store lock failed")?;
    check(&vault.root, true)?;
    let mut ids = vec![];
    existing_ids(vault, &tree(vault, "pages", false)?, &mut ids);
    let mut taken = vec![];
    for dir in [&vault.pages_dir, &vault.assets_dir] {
        check(dir, true)?;
        for file in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
            taken.push(file.file_name().to_string_lossy().into_owned());
        }
    }
    Ok(json!({"taken":taken,"ids":ids}))
}

impl Archive {
    pub fn discard(&mut self, session: &str) {
        if self.session == session {
            *self = Self::default();
        }
    }

    pub fn inspect(&mut self, session: &str, data: &[u8]) -> Result<Value, String> {
        if session.is_empty() || session.len() > 80 || data.len() > 128 * MB {
            return Err("Select an export up to 128 MB per ZIP.".into());
        }
        if self.session != session {
            *self = Self {
                session: session.into(),
                ..Default::default()
            };
        }
        let mut archive = zip::ZipArchive::new(Cursor::new(data))
            .map_err(|_| "Couldn’t read this ZIP. Try exporting from Notion again.")?;
        if archive.len() + self.blobs.len() > MAX_FILES {
            return Err("Choose a smaller export (up to 10,000 entries).".into());
        }
        let mut result = vec![];
        for i in 0..archive.len() {
            let entry = archive
                .by_index(i)
                .map_err(|_| "The ZIP has an encrypted or unsupported file.")?;
            let path = entry.name().to_owned();
            if entry.enclosed_name().is_none()
                || entry.is_symlink()
                || path.contains(['\\', ':', '\0'])
                || path.split('/').any(|s| s == "..")
            {
                return Err("The ZIP contains an unsafe path or a symbolic link.".into());
            }
            if entry.is_dir() || path.starts_with("__MACOSX/") || path.ends_with(".DS_Store") {
                continue;
            }
            let len = entry.size();
            if len > 64 * MB as u64 || self.total + len as usize > 256 * MB {
                return Err(
                    "Export too large: 64 MB per file, 256 MB uncompressed in total.".into(),
                );
            }
            let crc = entry.crc32();
            let mut bytes = Vec::with_capacity(len as usize);
            entry
                .take(len + 1)
                .read_to_end(&mut bytes)
                .map_err(|_| "Damaged ZIP entry. Export the workspace again.")?;
            if bytes.len() != len as usize {
                return Err("Incomplete ZIP entry.".into());
            }
            self.total += bytes.len();
            let mut item = json!({"path":path,"index":self.blobs.len(),"size":len,"crc":crc});
            if matches!(
                path.rsplit('.')
                    .next()
                    .unwrap_or_default()
                    .to_ascii_lowercase()
                    .as_str(),
                "md" | "html" | "htm" | "csv" | "url"
            ) {
                self.text += bytes.len();
                if self.text > 64 * MB {
                    return Err("Split this export into smaller groups of pages (64 MB of text per import).".into());
                }
                if let Ok(text) = std::str::from_utf8(&bytes) {
                    item["text"] = json!(text.trim_start_matches('\u{feff}'));
                }
            }
            self.blobs.push(bytes);
            result.push(item);
        }
        // Keep a single original archive attachment on the generated import
        // index. It must never be appended to every imported subpage.
        self.total+=data.len();
        if self.total>384*MB {return Err("Import archives and extracted files exceed 384 MB.".into());}
        result.push(json!({"path":format!("__source__/export-{}.zip",self.blobs.len()),"sourceArchive":true,"index":self.blobs.len(),"size":data.len(),"crc":0}));
        self.blobs.push(data.to_vec());
        Ok(Value::Array(result))
    }

    pub fn commit(&mut self, vault: &Vault, args: &Value) -> Result<Value, String> {
        let _lock = STORE.lock().map_err(|_| "Store lock failed")?;
        let _process=cross_lock(vault)?;
        let name = arg(args, "name")?;
        let session = arg(args, "session")?;
        let files = args["files"].as_array().ok_or("No pages selected.")?;
        if !component(name)
            || name.len() > 240
            || files.is_empty()
            || files.len() > MAX_FILES * 2 + 1
        {
            return Err("Invalid destination or file count.".into());
        }
        let pages = vault.pages_dir.join(name);
        let assets = vault.assets_dir.join(name);
        let check_free = || -> Result<(), String> {
            for dir in [&vault.root, &vault.pages_dir, &vault.assets_dir] {
                check(dir, true)?;
            }
            if occupied(&pages)?
                || occupied(&assets)?
                || occupied(&vault.pages_dir.join(format!("{name}.md")))?
            {
                return Err("That name is already in use. Choose another import name.".into());
            }
            Ok(())
        };
        check_free()?;
        let stage = vault.root.join(format!(
            ".import-{}-{}",
            std::process::id(),
            SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&stage).map_err(|e| e.to_string())?;
        let save = || -> Result<Value, String> {
            let mut seen = HashSet::new();
            let mut total = 0;
            let mut used = HashSet::new();
            let mut has_assets = false;
            for record in files {
                let relative = arg(record, "path")?;
                if !relative.split('/').all(component)
                    || !seen.insert(relative.to_lowercase())
                    || relative.split('/').count() > 48
                {
                    return Err("Invalid or duplicate file in the import.".into());
                }
                let data = if relative.starts_with("pages/") && relative.ends_with(".md") {
                    arg(record, "text")?.as_bytes()
                } else if relative.starts_with("assets/") {
                    let index = record["index"].as_u64().ok_or("Missing attachment")? as usize;
                    if session != self.session || !used.insert(index) {
                        return Err("Please select the export again.".into());
                    }
                    has_assets = true;
                    self.blobs
                        .get(index)
                        .ok_or("Attachment unavailable")?
                        .as_slice()
                } else {
                    return Err("Invalid import path.".into());
                };
                total += data.len();
                if total > 320 * MB {
                    return Err("Please import a smaller set of pages.".into());
                }
                let path = stage.join(relative);
                let mut folder = stage.clone();
                for part in relative.rsplit_once('/').unwrap().0.split('/') {
                    folder.push(part);
                    if !occupied(&folder)? {
                        fs::create_dir(&folder).map_err(|e| e.to_string())?;
                    }
                    check(&folder, true)?;
                }
                let mut f =
                    fs::File::create_new(path).map_err(|e| format!("Create imported file: {e}"))?;
                f.write_all(data).map_err(|e| e.to_string())?;
                f.sync_data().map_err(|e| e.to_string())?;
            }
            check(&stage.join(format!("pages/{name}.md")), false)?;
            check_free()?;
            if has_assets {
                fs::rename(stage.join("assets"), &assets).map_err(|e| e.to_string())?;
            }
            if let Err(error) = fs::rename(stage.join("pages"), &pages) {
                if has_assets {
                    fs::rename(&assets, stage.join("assets"))
                        .map_err(|_| "Could not roll back attachments. Check the assets folder.")?;
                }
                return Err(error.to_string());
            }
            Ok(json!(format!("pages/{name}/{name}.md")))
        };
        let result = save();
        let _ = fs::remove_dir_all(&stage);
        if result.is_ok() {
            self.discard(session);
        }
        result
    }
}
